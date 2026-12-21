"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  atomicWritePrivateFile,
  readPrivateFile,
  validatePrivateStat,
  writeFully,
} = require("./private-file");
const {
  ensurePrivateDirectoryTree,
  lstatIfExists,
  serviceError,
} = require("./security");
const { deriveSessionTitleFromEvents } = require("./session-display-projection");
const { validateUsageRange } = require("./token-usage-protocol");
const { isPublishedNoticeEvent } = require("./notice-delivery-controller");
const { TranscriptWriter, executeTranscriptBatch } = require("./transcript-write-worker");

const TRANSCRIPT_SCHEMA_VERSION = 1;
const TRANSCRIPT_KINDS = Object.freeze([
  "user", "assistant", "tool_call", "tool_result", "approval", "input",
  "status", "artifact", "error",
]);
const TRANSCRIPT_KIND_SET = new Set(TRANSCRIPT_KINDS);
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const RUNTIME_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const RUNTIME_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;
const HASH_PATTERN = /^[a-f0-9]{64}$/u;
const MAX_EVENT_BYTES = 64 * 1024;
const { MESSAGE_BYTES, LARGE_RESULT_BYTES, MEDIA_BYTES, ENVELOPE_BYTES, fitsToolResult } = require("./runtime-capacity");
const MAX_CONTEXT_CONTENT_BYTES = MEDIA_BYTES + ENVELOPE_BYTES;
function fitsContextContent(content, bytes) {
  if (bytes <= MESSAGE_BYTES) return true;
  if (content?.transcriptType === "tool.result" && content.tool?.output !== undefined) {
    return fitsToolResult(bytes - ENVELOPE_BYTES, content.tool.output);
  }
  return bytes <= LARGE_RESULT_BYTES && typeof content?.text === "string" && Buffer.byteLength(content.text) <= MESSAGE_BYTES
    && Buffer.byteLength(JSON.stringify({ ...content, text: undefined })) <= ENVELOPE_BYTES;
}
const MAX_LOG_BYTES = 256 * 1024 * 1024;
// In-memory caches only; a dropped entry is read and verified again from disk.
const MAX_CACHED_JOURNAL_BYTES = 256 * 1024 * 1024;
const MAX_CACHED_CONTEXT_CONTENT_BYTES = 64 * 1024 * 1024;
const MAX_USAGE_TOOL_ROWS = 32;
const MAX_USAGE_ACTIVITY_ROWS = 240;
const { normalizeBorrowedMemoryRefs, isBorrowedMemoryDerived, extractBorrowedMemoryRefs, mergeBorrowedMemoryRefs,
  isReferentialMemoryRequest, sanitizeBorrowedToolContent } = require("./shoggoth-memory/borrowed-memory-provenance.cjs");

function transcriptError(code, message) {
  return serviceError(code, message);
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

// The read projection now includes legacy published notices. Derived lexical
// and semantic indexes must not reuse an old prefix that omitted them.
const INDEX_CHAIN_SEED = sha256("shoggoth-transcript-index-v2-published-notices");

function fileIdentity(stat) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => (
      `${JSON.stringify(key)}:${stableJson(value[key])}`
    )).join(",")}}`;
  }
  return JSON.stringify(value);
}

// Journal events and saved context bodies are plain JSON trees.
function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

function cloneJson(value, code = "TRANSCRIPT_EVENT_INVALID") {
  let encoded;
  let parsed;
  try {
    encoded = JSON.stringify(value);
    parsed = JSON.parse(encoded);
  } catch {
    throw transcriptError(code, "Transcript value 不是稳定 JSON");
  }
  if (encoded === undefined || Buffer.byteLength(encoded, "utf8") > MAX_EVENT_BYTES) {
    throw transcriptError("TRANSCRIPT_EVENT_TOO_LARGE", "Transcript event 超过容量限制");
  }
  return parsed;
}

function assertId(value, field) {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw transcriptError("TRANSCRIPT_EVENT_INVALID", `${field} 无效`);
  }
  return value;
}

function usageRangeStart(range, now) {
  if (range === "all") return 0;
  const days = { today: 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 }[range];
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - Math.max(0, days - 1));
  return start.getTime();
}

function usageTimelineDate(timestamp, range) {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  if (range === "1y") {
    date.setDate(date.getDate() - ((date.getDay() + 6) % 7));
  } else if (range === "all") {
    date.setDate(1);
  }
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function usageToolName(event) {
  const values = [
    event.content?.tool?.name,
    event.content?.toolName,
    event.content?.name,
    event.content?.method,
  ];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const name = value.trim();
    if (name && name.isWellFormed() && !name.includes("\0")
      && Buffer.byteLength(name, "utf8") <= 512) return name;
  }
  return "unknown";
}

function exactKeys(value, fields) {
  return value && typeof value === "object" && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === fields.length
    && fields.every((field) => Object.hasOwn(value, field));
}

function assertRuntimeRef(value) {
  if (value === null) return;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    throw transcriptError("TRANSCRIPT_EVENT_INVALID", "runtimeRef 无效");
  }
  const turn = value.turnId !== undefined;
  const fields = turn
    ? ["runtime", "runtimeProfileId", "runtimeAccountId", "sessionId", "turnId"]
    : ["runtime", "runtimeProfileId", "runtimeAccountId", "sessionId"];
  if (!exactKeys(value, fields) || !RUNTIME_PATTERN.test(value.runtime)
    || !ID_PATTERN.test(value.runtimeProfileId)
    || typeof value.runtimeAccountId !== "string" || !RUNTIME_ACCOUNT_ID_PATTERN.test(value.runtimeAccountId)
    || typeof value.sessionId !== "string" || value.sessionId.length === 0
    || value.sessionId.length > 512 || !value.sessionId.isWellFormed()
    || (turn && (typeof value.turnId !== "string" || value.turnId.length === 0
      || value.turnId.length > 512 || !value.turnId.isWellFormed()))) {
    throw transcriptError("TRANSCRIPT_EVENT_INVALID", "runtimeRef 无效");
  }
}

function assertEventFields(input, expectedSessionId) {
  const fields = [
    "id", "sessionId", "runId", "seq", "kind", "content", "runtimeRef",
    "contextExcluded", "occurredAt",
  ];
  if (!exactKeys(input, fields)) {
    throw transcriptError("TRANSCRIPT_EVENT_INVALID", "Transcript event 字段无效");
  }
  assertId(input.id, "event.id");
  assertId(input.sessionId, "event.sessionId");
  if (expectedSessionId !== null && input.sessionId !== expectedSessionId) {
    throw transcriptError("TRANSCRIPT_EVENT_INVALID", "Transcript sessionId 不匹配");
  }
  if (input.runId !== null) assertId(input.runId, "event.runId");
  if (!Number.isSafeInteger(input.seq) || input.seq < 1 || !TRANSCRIPT_KIND_SET.has(input.kind)
    || typeof input.contextExcluded !== "boolean"
    || !Number.isSafeInteger(input.occurredAt) || input.occurredAt < 0) {
    throw transcriptError("TRANSCRIPT_EVENT_INVALID", "Transcript event 值无效");
  }
}

function validateEvent(input, expectedSessionId = null) {
  assertEventFields(input, expectedSessionId);
  const content = cloneJson(input.content);
  assertRuntimeRef(input.runtimeRef);
  const event = { ...input, content,
    runtimeRef: input.runtimeRef === null ? null : cloneJson(input.runtimeRef) };
  cloneJson(event);
  return event;
}

// The journal writer emits sorted object keys. V8 can serialize a parsed
// record directly when every object is already in that order. Imported
// records and integer-like property names still use the canonical sorter.
function hasSortedJsonKeys(value) {
  if (!value || typeof value !== "object") return true;
  if (Array.isArray(value)) return value.every(hasSortedJsonKeys);
  let previous;
  for (const key of Object.keys(value)) {
    if ((previous !== undefined && previous > key) || !hasSortedJsonKeys(value[key])) return false;
    previous = key;
  }
  return true;
}

function recordChecksum({ payload, schemaVersion, seq, type }) {
  const record = { payload, schemaVersion, seq, type };
  return sha256(hasSortedJsonKeys(payload) ? JSON.stringify(record) : stableJson(record));
}

function manifestChecksum(manifest) {
  const copy = { ...manifest };
  delete copy.checksum;
  return sha256(stableJson(copy));
}

function transcriptEventId(...parts) {
  return `tr-${sha256(stableJson(parts)).slice(0, 48)}`;
}

class TranscriptStore {
  constructor(options) {
    this.paths = options.paths;
    this.fs = options.fs || fs;
    this.now = options.now || Date.now;
    this.assertSecretSafe = options.assertSecretSafe || (() => true);
    this.maxLogBytes = options.maxLogBytes ?? MAX_LOG_BYTES;
    this.maxCachedJournalBytes = options.maxCachedJournalBytes ?? MAX_CACHED_JOURNAL_BYTES;
    this.maxCachedContextContentBytes = options.maxCachedContextContentBytes ?? MAX_CACHED_CONTEXT_CONTENT_BYTES;
    this.readOnly = options.readOnly === true;
    this.opened = false;
    // Least recently used first; see _load.
    this.sessions = new Map();
    // Aggregate scans still cover every opened session after its body is
    // evicted. Keep only identity here, never another copy of its events.
    this.sessionIdentities = new Map();
    this.contextContents = new Map();
    this.contextContentBytes = 0;
    this.changeRevisions = new Map();
    // Only records that can withdraw content already returned to a caller.
    this.invalidationRevisions = new Map();
    this.changeSubscriptions = new Set();
    this.poisonError = null;
    this.writerFactory = options.writerFactory || null;
    this.writer = options.writer || null;
    this.ownsWriter = !options.writer;
    this.closing = false;
    this.sessionQueues = new Map();
    this.pendingEventCommits = new Map();
    this.pendingContextContents = new Map();
  }

  _assertOpen(write = false) {
    if (!this.opened || (write && this.closing)) {
      throw transcriptError("TRANSCRIPT_STORE_CLOSED", "Transcript Store 未打开");
    }
    if (write && this.readOnly) throw transcriptError("TRANSCRIPT_READ_ONLY", "只读来源禁止写入");
    if (write && this.poisonError) throw this.poisonError;
  }

  _hasPendingWrites(key) {
    return this.sessionQueues.has(key);
  }

  _hasAnyPendingWrites() {
    return this.sessionQueues.size > 0;
  }

  hasPendingWrites(profileId, sessionId) {
    this._assertOpen();
    return this._hasPendingWrites(this._sessionKey(profileId, sessionId));
  }

  _getWriter() {
    if (!this.writer) {
      this.writer = this.writerFactory ? this.writerFactory() : new TranscriptWriter();
      this.ownsWriter = !this.writerFactory;
    }
    return this.writer;
  }

  _sessionKey(profileId, sessionId) {
    return `${assertId(profileId, "profileId")}\0${assertId(sessionId, "sessionId")}`;
  }

  _sessionDir(profileId, sessionId) {
    return path.join(this.paths.agentsDir, assertId(profileId, "profileId"), "transcripts", assertId(sessionId, "sessionId"));
  }

  _paths(profileId, sessionId) {
    const dir = this._sessionDir(profileId, sessionId);
    return { dir, log: path.join(dir, "events.jsonl"), manifest: path.join(dir, "manifest.json") };
  }

  _fileIdentity(target) {
    const stat = lstatIfExists(target);
    return stat ? fileIdentity(validatePrivateStat(stat, target)) : null;
  }

  _assertCachedFilesCurrent(state) {
    if (this._hasPendingWrites(this._sessionKey(state.profileId, state.sessionId))) return;
    // In-memory events are only a cache of the private journal. A removed or
    // modified journal must not keep supplying supposedly verified user text
    // to conversation recall, candidate review, or memory_explain.
    const targets = this._paths(state.profileId, state.sessionId);
    const journalIdentity = this._fileIdentity(targets.log);
    const manifestIdentity = this._fileIdentity(targets.manifest);
    if (journalIdentity === state.journalIdentity && manifestIdentity === state.manifestIdentity) return;
    const sameFileVersion = (before, after) => before === after || (typeof before === "string"
      && typeof after === "string" && before.slice(0, before.lastIndexOf(":")) === after.slice(0, after.lastIndexOf(":")));
    if (!sameFileVersion(state.journalIdentity, journalIdentity)
      || !sameFileVersion(state.manifestIdentity, manifestIdentity)) {
      throw transcriptError("TRANSCRIPT_SOURCE_CHANGED", "Transcript 原始记录在运行中发生变化");
    }
    // macOS provenance attributes and an unchanged chmod can advance ctime
    // without editing the journal. Revalidate the complete journal chain and
    // manifest before accepting that metadata change. Never repair a source
    // here, or accept a valid but different same-length journal with a restored
    // mtime. Ordinary cache reads retain the stat-only fast path.
    const verifier = new TranscriptStore({ paths: this.paths, fs: this.fs,
      maxLogBytes: this.maxLogBytes, readOnly: true });
    verifier.openReadOnly();
    try {
      const verified = verifier._load(state.profileId, state.sessionId);
      if (verified.indexDigests.at(-1) !== state.indexDigests.at(-1)
        || stableJson(verifier._manifest(verified)) !== stableJson(this._manifest(state))
        || verified.journalIdentity !== journalIdentity || verified.manifestIdentity !== manifestIdentity
        || this._fileIdentity(targets.log) !== journalIdentity || this._fileIdentity(targets.manifest) !== manifestIdentity) {
        throw new Error("Transcript source changed during metadata verification");
      }
      state.journalIdentity = journalIdentity;
      state.manifestIdentity = manifestIdentity;
    } catch {
      throw transcriptError("TRANSCRIPT_SOURCE_CHANGED", "Transcript 原始记录在运行中发生变化");
    } finally { verifier.close(); }
  }

  openReadOnly() {
    if (!this.readOnly) throw transcriptError("TRANSCRIPT_READ_ONLY_REQUIRED", "只读打开必须显式声明");
    if (this.opened) return this;
    this.sessions.clear(); this.sessionIdentities.clear();
    this.changeRevisions.clear(); this.invalidationRevisions.clear(); this.poisonError = null;
    this.closing = false;
    this.sessionQueues.clear();
    this.pendingEventCommits.clear();
    this.pendingContextContents.clear();
    this._clearContextContents();
    this.opened = true;
    return this;
  }

  open() {
    if (this.readOnly) return this.openReadOnly();
    if (this.opened) return;
    ensurePrivateDirectoryTree(this.paths.agentsDir, this.paths.trustedRoot);
    this.sessions.clear();
    this.sessionIdentities.clear();
    this._clearContextContents();
    this.changeRevisions.clear();
    this.invalidationRevisions.clear();
    this.poisonError = null;
    this.closing = false;
    this.sessionQueues.clear();
    this.pendingEventCommits.clear();
    this.pendingContextContents.clear();
    this.opened = true;
  }

  _teardownSync() {
    for (const subscription of this.changeSubscriptions) subscription.unsubscribe();
    this.sessions.clear();
    this.sessionIdentities.clear();
    this._clearContextContents();
    this.sessionQueues.clear();
    this.pendingEventCommits.clear();
    this.pendingContextContents.clear();
    this.changeRevisions.clear();
    this.invalidationRevisions.clear();
    this.poisonError = null;
    this.closing = false;
    this.opened = false;
  }

  close() {
    if (!this._hasAnyPendingWrites()) {
      const writer = this.ownsWriter ? this.writer : null;
      if (this.ownsWriter) this.writer = null;
      this._teardownSync();
      if (writer) return writer.close().catch(() => {});
      return;
    }
    this.closing = true;
    return (async () => {
      let flushError = null;
      try {
        if (this.opened && this._hasAnyPendingWrites() && !this.poisonError) {
          await this.flushAll();
        }
      } catch (error) {
        flushError = error;
      } finally {
        const writer = this.writer;
        if (this.ownsWriter) this.writer = null;
        if (writer && this.ownsWriter) {
          try { await writer.close(); } catch {}
        }
        this._teardownSync();
      }
      if (flushError) throw flushError;
    })();
  }

  subscribeChanges(listener, { signal } = {}) {
    this._assertOpen();
    if (typeof listener !== "function") throw new TypeError("Transcript change listener must be a function");
    if (signal !== undefined && !(signal instanceof AbortSignal)) {
      throw new TypeError("Transcript change signal must be an AbortSignal");
    }
    if (signal?.aborted) return () => {};
    const subscription = { listener, unsubscribe: null };
    const unsubscribe = () => {
      this.changeSubscriptions.delete(subscription);
      signal?.removeEventListener("abort", unsubscribe);
    };
    subscription.unsubscribe = unsubscribe;
    this.changeSubscriptions.add(subscription);
    signal?.addEventListener("abort", unsubscribe, { once: true });
    return unsubscribe;
  }

  _queueChange(state, record, meta = null) {
    if (this.changeSubscriptions.size === 0) return;
    const change = Object.freeze({
      type: record.type,
      profileId: state.profileId,
      sessionId: state.sessionId,
      eventId: record.type === "event.append" ? record.payload.id : record.payload.eventId,
      revision: meta ? meta.revision : record.seq,
      lastEventSeq: meta ? meta.lastEventSeq : (record.type === "event.append" ? record.payload.seq : state.lastEventSeq),
      sourceIdentity: meta ? meta.sourceIdentity : state.indexDigests[record.seq],
    });
    // Capture current subscriptions, rather than giving a later subscriber an
    // old commit. Membership checks also discard queued events after close,
    // unsubscribe or abort, including when the same listener subscribes again.
    const subscriptions = [...this.changeSubscriptions];
    queueMicrotask(() => {
      for (const subscription of subscriptions) {
        if (!this.opened || !this.changeSubscriptions.has(subscription)) continue;
        try {
          Promise.resolve(subscription.listener(change)).catch(() => {});
        } catch { /* A listener cannot roll back an already durable commit. */ }
      }
    });
  }

  forgetProfile(profileId) {
    this._assertOpen();
    this._bumpChangeRevision(profileId);
    this._bumpInvalidationRevision(profileId);
    for (const [key, session] of this.sessions) {
      if (session.profileId === profileId) this.sessions.delete(key);
    }
    for (const [key, session] of this.sessionIdentities) {
      if (session.profileId === profileId) this.sessionIdentities.delete(key);
    }
    this._clearContextContents();
  }

  _clearContextContents() {
    this.contextContents.clear();
    this.contextContentBytes = 0;
  }

  getChangeRevision(profileId) {
    this._assertOpen();
    assertId(profileId, "profileId");
    return this.changeRevisions.get(profileId) || 0;
  }

  // Ordinary appends never change what an in-flight read already returned;
  // context exclusion and forgetting can. Any record type other than a plain
  // append counts, so a future record kind fails safe.
  getInvalidationRevision(profileId) {
    this._assertOpen();
    assertId(profileId, "profileId");
    return this.invalidationRevisions.get(profileId) || 0;
  }

  assertJournalCurrent(profileId, sessionId) {
    // A caller may resolve a separate context-content object after obtaining
    // an event. Recheck the cached journal immediately before returning that
    // event as verified evidence; this costs metadata reads, not a replay.
    this._load(profileId, sessionId);
  }

  _bumpChangeRevision(profileId) {
    this.changeRevisions.set(profileId, (this.changeRevisions.get(profileId) || 0) + 1);
  }

  _bumpInvalidationRevision(profileId) {
    this.invalidationRevisions.set(profileId, (this.invalidationRevisions.get(profileId) || 0) + 1);
  }

  _emptyState(profileId, sessionId) {
    return {
      profileId,
      sessionId,
      revision: 0,
      lastEventSeq: 0,
      events: [],
      byId: new Map(),
      eventIdsByRun: new Map(),
      visibleUserEventsByRun: new Map(),
      visibleNoticeCount: 0, watchNoticeIds: [],
      indexDigests: [INDEX_CHAIN_SEED],
      derivedTitleRevision: -1,
      derivedTitle: null,
      contextTransferEvents: [],
    };
  }

  _manifest(state) {
    const manifest = {
      schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
      profileId: state.profileId,
      sessionId: state.sessionId,
      revision: state.revision,
      lastEventSeq: state.lastEventSeq,
      eventCount: state.events.length,
      updatedAt: state.events.at(-1)?.occurredAt ?? 0,
    };
    manifest.checksum = manifestChecksum(manifest);
    return manifest;
  }

  _writeManifest(state) {
    const targets = this._paths(state.profileId, state.sessionId);
    atomicWritePrivateFile(targets.manifest, `${stableJson(this._manifest(state))}\n`, {
      fs: this.fs,
      trustedRoot: this.paths.trustedRoot,
    });
  }

  _validateRecord(record, expectedSeq, state) {
    if (!exactKeys(record, ["schemaVersion", "seq", "type", "payload", "checksum"])
      || record.schemaVersion !== TRANSCRIPT_SCHEMA_VERSION || record.seq !== expectedSeq
      || !["event.append", "event.context.set"].includes(record.type)
      || typeof record.checksum !== "string" || !HASH_PATTERN.test(record.checksum)
      || recordChecksum(record) !== record.checksum) {
      throw transcriptError("TRANSCRIPT_LOG_CORRUPT", "Transcript journal record 无效");
    }
    if (record.type === "event.append") {
      const payload = record.payload;
      assertEventFields(payload, state.sessionId);
      assertRuntimeRef(payload.runtimeRef);
      // Parsed journal records already contain only JSON. One size-checked
      // round trip normalizes both nested fields just as a new append does.
      const copy = cloneJson(payload);
      const event = { ...payload, content: copy.content, runtimeRef: copy.runtimeRef };
      if (event.seq !== state.lastEventSeq + 1 || state.byId.has(event.id)) {
        throw transcriptError("TRANSCRIPT_LOG_CORRUPT", "Transcript event seq/id 冲突");
      }
      // Older deliveries excluded their public message along with the private
      // review. Project that initial flag without rewriting source records.
      // Later explicit context operations below retain their full authority.
      if (isPublishedNoticeEvent(event)) event.contextExcluded = false;
      // Cached events are shared with read-only views and never change in place.
      deepFreeze(event);
      state.events.push(event);
      state.byId.set(event.id, event);
      if (event.runId) {
        if (!state.eventIdsByRun.has(event.runId)) state.eventIdsByRun.set(event.runId, []);
        state.eventIdsByRun.get(event.runId).push(event.id);
      }
      state.lastEventSeq = event.seq;
      this._updateVisibleUserRun(state, event, 1);
      if (isPublishedNoticeEvent(event)) {
        state.visibleNoticeCount++;
        if (event.content.proactiveNotice?.kind === "condition_watch") state.watchNoticeIds.push(event.id);
      }
      if (event.kind === "status" && event.content?.transcriptType === "context.transfer") {
        state.contextTransferEvents.push(event);
      }
    } else {
      if (!exactKeys(record.payload, ["eventId", "contextExcluded"])
        || !ID_PATTERN.test(record.payload.eventId)
        || typeof record.payload.contextExcluded !== "boolean") {
        throw transcriptError("TRANSCRIPT_LOG_CORRUPT", "Transcript context operation 无效");
      }
      const previous = state.byId.get(record.payload.eventId);
      if (!previous) throw transcriptError("TRANSCRIPT_LOG_CORRUPT", "Transcript context event 不存在");
      this._updateVisibleUserRun(state, previous, -1);
      if (isPublishedNoticeEvent(previous) && !previous.contextExcluded) state.visibleNoticeCount--;
      // A view handed out earlier keeps the event it saw; the cache gets a new one.
      const event = Object.freeze({ ...previous, contextExcluded: record.payload.contextExcluded });
      state.events[event.seq - 1] = event;
      state.byId.set(event.id, event);
      this._updateVisibleUserRun(state, event, 1);
      if (isPublishedNoticeEvent(event) && !event.contextExcluded) state.visibleNoticeCount++;
      if (event.kind === "status" && event.content?.transcriptType === "context.transfer") {
        const idx = state.contextTransferEvents.findIndex(item => item.id === event.id);
        if (idx >= 0) state.contextTransferEvents[idx] = event;
      }
    }
    // A hash chain over validated journal records lets a derived index prove
    // that its old prefix is still present before taking the append fast path.
    // This also detects a same-revision backup restore, even when a copy
    // overwrites the original journal inode and appends more records later.
    state.indexDigests.push(sha256(`${state.indexDigests.at(-1)}:${record.checksum}`));
    state.revision = record.seq;
  }

  _updateVisibleUserRun(state, event, delta) {
    if (!event.runId || event.kind !== "user" || event.contextExcluded
      || typeof event.content?.text !== "string") return;
    const count = (state.visibleUserEventsByRun.get(event.runId) || 0) + delta;
    if (count < 0) throw transcriptError("TRANSCRIPT_LOG_CORRUPT", "Transcript user Run 计数无效");
    if (count === 0) state.visibleUserEventsByRun.delete(event.runId);
    else state.visibleUserEventsByRun.set(event.runId, count);
  }

  _repairPartialTail(target) {
    const stat = lstatIfExists(target);
    if (!stat) return Buffer.alloc(0);
    validatePrivateStat(stat, target);
    if (stat.size > this.maxLogBytes) {
      throw transcriptError("TRANSCRIPT_LOG_TOO_LARGE", "Transcript journal 超过容量限制");
    }
    const buffer = readPrivateFile(target, { fs: this.fs, maxBytes: this.maxLogBytes });
    if (buffer.length === 0 || buffer.at(-1) === 0x0a) return buffer;
    const lastNewline = buffer.lastIndexOf(0x0a);
    const committedBytes = lastNewline < 0 ? 0 : lastNewline + 1;
    const noFollow = this.fs.constants.O_NOFOLLOW || 0;
    const fd = this.fs.openSync(target, this.fs.constants.O_RDWR | noFollow);
    try {
      validatePrivateStat(this.fs.fstatSync(fd), target);
      this.fs.ftruncateSync(fd, committedBytes);
      this.fs.fsyncSync(fd);
    } finally { this.fs.closeSync(fd); }
    return buffer.subarray(0, committedBytes);
  }

  _validateManifest(value, state) {
    const fields = [
      "schemaVersion", "profileId", "sessionId", "revision", "lastEventSeq",
      "eventCount", "updatedAt", "checksum",
    ];
    if (!exactKeys(value, fields) || value.schemaVersion !== TRANSCRIPT_SCHEMA_VERSION
      || value.profileId !== state.profileId || value.sessionId !== state.sessionId
      || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !Number.isSafeInteger(value.lastEventSeq) || value.lastEventSeq < 0
      || !Number.isSafeInteger(value.eventCount) || value.eventCount < 0
      || !Number.isSafeInteger(value.updatedAt) || value.updatedAt < 0
      || !HASH_PATTERN.test(value.checksum) || manifestChecksum(value) !== value.checksum) {
      throw transcriptError("TRANSCRIPT_MANIFEST_CORRUPT", "Transcript manifest 无效");
    }
    if (value.revision > state.revision) {
      throw transcriptError("TRANSCRIPT_MANIFEST_CORRUPT", "Transcript manifest 超前于 journal");
    }
    if (value.revision === state.revision) {
      const expected = this._manifest(state);
      if (stableJson(value) !== stableJson(expected)) {
        throw transcriptError("TRANSCRIPT_MANIFEST_CORRUPT", "Transcript manifest 与 journal 不一致");
      }
      return true;
    }
    return false;
  }

  _load(profileId, sessionId) {
    this._assertOpen();
    const key = this._sessionKey(profileId, sessionId);
    const cached = this.sessions.get(key);
    if (cached) {
      this._assertCachedFilesCurrent(cached);
      if (this.sessions.size > 1) { this.sessions.delete(key); this.sessions.set(key, cached); }
      return cached;
    }
    const targets = this._paths(profileId, sessionId);
    if (!this.readOnly) ensurePrivateDirectoryTree(targets.dir, this.paths.trustedRoot);
    const state = this._emptyState(profileId, sessionId);
    const buffer = this.readOnly
      ? (lstatIfExists(targets.log) ? readPrivateFile(targets.log, { fs: this.fs, maxBytes: this.maxLogBytes }) : Buffer.alloc(0))
      : this._repairPartialTail(targets.log);
    if (this.readOnly && buffer.length && buffer.at(-1) !== 0x0a) {
      throw transcriptError("TRANSCRIPT_TRANSACTION_UNSETTLED", "只读来源拒绝未闭合尾部");
    }
    const text = buffer.toString("utf8");
    const lines = text.length === 0 ? [] : text.slice(0, -1).split("\n");
    for (let index = 0; index < lines.length; index += 1) {
      let record;
      try { record = JSON.parse(lines[index]); } catch {
        throw transcriptError("TRANSCRIPT_LOG_CORRUPT", "Transcript journal 中间记录损坏");
      }
      this._validateRecord(record, index + 1, state);
    }
    const manifestStat = lstatIfExists(targets.manifest);
    let manifestCurrent = state.revision === 0 && !manifestStat;
    if (manifestStat) {
      let value;
      try {
        value = JSON.parse(readPrivateFile(targets.manifest, {
          fs: this.fs, maxBytes: 16 * 1024,
        }).toString("utf8"));
      } catch (error) {
        if (error?.code) throw error;
        throw transcriptError("TRANSCRIPT_MANIFEST_CORRUPT", "Transcript manifest JSON 无效");
      }
      manifestCurrent = this._validateManifest(value, state);
    }
    if (!manifestCurrent) {
      if (this.readOnly) throw transcriptError("TRANSCRIPT_MANIFEST_CORRUPT", "只读来源 manifest 缺失或不一致");
      this._writeManifest(state);
    }
    state.journalIdentity = this._fileIdentity(targets.log);
    state.manifestIdentity = this._fileIdentity(targets.manifest);
    state.journalBytes = buffer.length;
    this.sessions.set(key, state);
    this.sessionIdentities.set(key, { profileId, sessionId });
    this._evictIdleSessions(key);
    return state;
  }

  // The journal on disk is the authority, so an idle session's cached events
  // can be dropped and loaded again. The session just loaded always stays.
  _evictIdleSessions(keepKey) {
    let total = 0;
    for (const session of this.sessions.values()) total += session.journalBytes;
    for (const [key, session] of this.sessions) {
      if (total <= this.maxCachedJournalBytes) break;
      if (key === keepKey || this._hasPendingWrites(key)) continue;
      this.sessions.delete(key);
      total -= session.journalBytes;
    }
  }

  ensureSession(input) {
    this._assertOpen(true);
    const state = this._load(input.profileId, input.sessionId);
    return this._manifest(state);
  }

  // Startup fast path: register an already-settled session's identity without
  // synchronously reading, parsing, SHA-256 hashing, and caching hundreds of MB
  // of historical events.jsonl into RAM before service.sock listens. Any
  // missing file, oversized file, or unsettled partial crash tail (missing
  // trailing LF) falls back immediately to full _load() + _repairPartialTail().
  // First actual read or write on the session still performs full _load() verification.
  registerExistingSession(input) {
    this._assertOpen(true);
    const profileId = assertId(input?.profileId, "profileId");
    const sessionId = assertId(input?.sessionId, "sessionId");
    const key = this._sessionKey(profileId, sessionId);
    if (this.sessions.has(key)) return;
    const targets = this._paths(profileId, sessionId);
    const dirStat = lstatIfExists(targets.dir);
    const logStat = lstatIfExists(targets.log);
    const manifestStat = lstatIfExists(targets.manifest);
    if (!dirStat || !dirStat.isDirectory() || dirStat.isSymbolicLink()
      || !logStat || !manifestStat) {
      this._load(profileId, sessionId);
      return;
    }
    validatePrivateStat(logStat, targets.log);
    validatePrivateStat(manifestStat, targets.manifest);
    if (logStat.size > this.maxLogBytes || manifestStat.size > 16 * 1024) {
      this._load(profileId, sessionId);
      return;
    }
    if (logStat.size > 0) {
      const noFollow = this.fs.constants.O_NOFOLLOW || 0;
      const fd = this.fs.openSync(targets.log, this.fs.constants.O_RDONLY | noFollow);
      let lastByte = 0;
      try {
        validatePrivateStat(this.fs.fstatSync(fd), targets.log);
        const tail = Buffer.alloc(1);
        const bytesRead = this.fs.readSync(fd, tail, 0, 1, logStat.size - 1);
        lastByte = bytesRead === 1 ? tail[0] : 0;
      } finally {
        this.fs.closeSync(fd);
      }
      if (lastByte !== 0x0a) {
        this._load(profileId, sessionId);
        return;
      }
    }
    this.sessionIdentities.set(key, { profileId, sessionId });
  }

  ensureAndReadEventsView(profileId, sessionId) {
    this._assertOpen(true);
    return this._load(profileId, sessionId).events;
  }

  _appendRecord(state, type, payload, following = null) {
    this._assertOpen(true);
    const targets = this._paths(state.profileId, state.sessionId);
    const record = {
      schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
      seq: state.revision + 1,
      type,
      payload,
    };
    record.checksum = recordChecksum(record);
    // An already completed dialogue can share one capacity check, journal
    // write and fsync. Keep the same individually checksummed records on disk.
    let line = `${stableJson(record)}\n`, second;
    if (following) {
      second = { schemaVersion: TRANSCRIPT_SCHEMA_VERSION, seq: record.seq + 1, type, payload: following };
      second.checksum = recordChecksum(second);
      line += `${stableJson(second)}\n`;
    }
    const currentSize = lstatIfExists(targets.log)?.size || 0;
    if (currentSize + Buffer.byteLength(line, "utf8") > this.maxLogBytes) {
      throw transcriptError("TRANSCRIPT_LOG_TOO_LARGE", "Transcript journal 超过容量限制");
    }
    const noFollow = this.fs.constants.O_NOFOLLOW || 0;
    const flags = this.fs.constants.O_CREAT | this.fs.constants.O_APPEND
      | this.fs.constants.O_WRONLY | noFollow;
    let fd;
    let failure = null;
    let writeAttempted = false;
    try {
      fd = this.fs.openSync(targets.log, flags, 0o600);
      const stat = validatePrivateStat(this.fs.fstatSync(fd), targets.log);
      if ((stat.mode & 0o077) !== 0) this.fs.fchmodSync(fd, 0o600);
      writeAttempted = true;
      writeFully(this.fs, fd, line, "TRANSCRIPT_WRITE_FAILED");
      this.fs.fsyncSync(fd);
    } catch (error) {
      failure = error;
    } finally {
      if (fd !== undefined) {
        try { this.fs.closeSync(fd); }
        catch (error) { failure ||= error; writeAttempted = true; }
      }
    }
    if (failure) {
      if (writeAttempted) {
        // The complete record may already be durable despite a write, fsync,
        // or close error. Do not retry at the same seq in this process; a cold
        // journal replay determines whether the record actually committed.
        const uncertain = transcriptError("TRANSCRIPT_COMMIT_UNCERTAIN",
          "Transcript journal 写入结果不确定，需重启后核实原事件");
        uncertain.cause = failure;
        uncertain.committedUncertain = true;
        this.poisonError = uncertain;
        throw uncertain;
      }
      if (failure.code === "ELOOP") {
        throw transcriptError("UNSAFE_SYMLINK", "拒绝 Transcript journal symlink");
      }
      throw failure;
    }
    this._validateRecord(record, state.revision + 1, state);
    if (second) this._validateRecord(second, state.revision + 1, state);
    state.journalBytes += Buffer.byteLength(line, "utf8");
    this._bumpChangeRevision(state.profileId);
    if (type !== "event.append") this._bumpInvalidationRevision(state.profileId);
    try {
      this._writeManifest(state);
      state.journalIdentity = this._fileIdentity(targets.log);
      state.manifestIdentity = this._fileIdentity(targets.manifest);
    } catch (cause) {
      const error = transcriptError(
        "TRANSCRIPT_COMMIT_UNCERTAIN",
        "Transcript journal 已同步但 manifest 提交不确定",
      );
      error.cause = cause;
      error.committedUncertain = true;
      this.poisonError = error;
      throw error;
    }
    this._evictIdleSessions(this._sessionKey(state.profileId, state.sessionId));
    this._queueChange(state, record);
    if (second) this._queueChange(state, second);
    return record;
  }

  // Borrowed provenance includes excluded events. Their bodies and sequence
  // numbers are immutable, even when a context flag is changed. Advance the
  // verified prefix on demand; a retry sees only its original prefix.
  _borrowedHistory(state, throughSeq) {
    const cached = state.borrowedHistory;
    if (cached?.throughSeq === throughSeq) return cached;
    const prefix = cached && cached.throughSeq < throughSeq ? cached : null;
    let refs = prefix?.refs ?? [], derived = prefix?.derived ?? false;
    for (let index = prefix?.throughSeq ?? 0; index < throughSeq; index++) {
      const event = state.events[index];
      const added = extractBorrowedMemoryRefs(event);
      if (added.length) refs = mergeBorrowedMemoryRefs(refs, added);
      if (event.content?.borrowedMemoryDerived === true) derived = true;
    }
    const history = { throughSeq, refs, derived };
    if (!cached || prefix) state.borrowedHistory = history;
    return history;
  }

  _makePoisonError(cause) {
    if (cause?.code === "TRANSCRIPT_COMMIT_UNCERTAIN" && cause.committedUncertain === true) {
      return cause;
    }
    const uncertain = transcriptError(
      "TRANSCRIPT_COMMIT_UNCERTAIN",
      cause?.message || "Transcript async write commit uncertain",
    );
    uncertain.cause = cause;
    uncertain.committedUncertain = true;
    return uncertain;
  }

  _poisonAsync(cause, failingItems = []) {
    const poison = this.poisonError || this._makePoisonError(cause);
    this.poisonError = poison;
    for (const item of failingItems) {
      if (item.eventKey) this.pendingEventCommits.delete(item.eventKey);
      this._releasePendingContextContents(item.contextEntries);
      item.reject(poison);
    }
    const queues = [...this.sessionQueues.values()];
    this.sessionQueues.clear();
    this.pendingEventCommits.clear();
    this.pendingContextContents.clear();
    for (const queue of queues) {
      for (const item of queue.pending) item.reject(poison);
      queue.pending.length = 0;
      for (const waiter of queue.waiters) waiter.reject(poison);
      queue.waiters.length = 0;
    }
    return poison;
  }

  _retainPendingContextContents(entries) {
    for (const entry of entries) {
      const existing = this.pendingContextContents.get(entry.file);
      if (existing) existing.refCount += 1;
      else this.pendingContextContents.set(entry.file, { ...entry, refCount: 1 });
    }
  }

  _releasePendingContextContents(entries) {
    for (const entry of entries) {
      const existing = this.pendingContextContents.get(entry.file);
      if (!existing) continue;
      existing.refCount -= 1;
      if (existing.refCount <= 0) this.pendingContextContents.delete(entry.file);
    }
  }

  _stageRecord(state, type, payload) {
    const record = {
      schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
      seq: state.revision + 1,
      type,
      payload,
    };
    record.checksum = recordChecksum(record);
    const line = `${stableJson(record)}\n`;
    const lineBytes = Buffer.byteLength(line, "utf8");
    if (state.journalBytes + lineBytes > this.maxLogBytes) {
      throw transcriptError("TRANSCRIPT_LOG_TOO_LARGE", "Transcript journal 超过容量限制");
    }
    this._validateRecord(record, state.revision + 1, state);
    state.journalBytes += lineBytes;
    this._bumpChangeRevision(state.profileId);
    if (type !== "event.append") this._bumpInvalidationRevision(state.profileId);
    const changeMeta = {
      revision: state.revision,
      lastEventSeq: state.lastEventSeq,
      sourceIdentity: state.indexDigests.at(-1),
    };
    return { record, line, lineBytes, changeMeta };
  }

  _enqueueRecord(state, type, payload, contextEntries = [], resultId = null) {
    const key = this._sessionKey(state.profileId, state.sessionId);
    const { record, line, changeMeta } = this._stageRecord(state, type, payload);
    this._retainPendingContextContents(contextEntries);
    let queue = this.sessionQueues.get(key);
    if (!queue) {
      queue = { state, pending: [], inFlight: null, scheduled: false, waiters: [] };
      this.sessionQueues.set(key, queue);
    }
    const { promise, resolve, reject } = Promise.withResolvers();
    const result = resultId ? state.byId.get(resultId) : record;
    const eventKey = type === "event.append" ? `${key}\0${payload.id}` : null;
    if (eventKey) this.pendingEventCommits.set(eventKey, promise);
    queue.pending.push({
      record,
      line,
      contextEntries,
      changeMeta,
      result,
      resolve,
      reject,
      eventKey,
    });
    if (!queue.inFlight && !queue.scheduled) {
      queue.scheduled = true;
      queueMicrotask(() => this._dispatchSessionQueue(key));
    }
    return { event: structuredClone(result), promise };
  }

  _dispatchSessionQueue(key) {
    const queue = this.sessionQueues.get(key);
    if (!queue || queue.inFlight || queue.pending.length === 0) return;
    queue.scheduled = false;
    if (!this.opened) return;
    if (this.poisonError) {
      this._poisonAsync(this.poisonError);
      return;
    }
    const state = queue.state;
    const items = queue.pending.splice(0);
    const targets = this._paths(state.profileId, state.sessionId);
    const contextContents = [];
    for (const item of items) {
      for (const entry of item.contextEntries) {
        contextContents.push({ file: entry.file, hash: entry.hash, encoded: entry.encoded });
      }
    }
    const batch = {
      trustedRoot: this.paths.trustedRoot,
      sessionDir: targets.dir,
      logPath: targets.log,
      manifestPath: targets.manifest,
      maxLogBytes: this.maxLogBytes,
      contextContentDir: contextContents.length > 0 ? path.join(targets.dir, "context-content") : null,
      contextContents,
      lines: items.map((item) => item.line).join(""),
      manifestContent: `${stableJson(this._manifest(state))}\n`,
    };
    const writePromise = (this.fs !== fs && !this.writer && !this.writerFactory)
      ? Promise.resolve().then(() => executeTranscriptBatch(batch, this.fs))
      : this._getWriter().writeBatch(batch);
    queue.inFlight = writePromise;
    writePromise.then((committed) => {
      if (this.sessionQueues.get(key) !== queue) return;
      queue.inFlight = null;
      for (const item of items) {
        if (item.eventKey && this.pendingEventCommits.get(item.eventKey) === item.promise) {
          this.pendingEventCommits.delete(item.eventKey);
        } else if (item.eventKey) {
          this.pendingEventCommits.delete(item.eventKey);
        }
        this._releasePendingContextContents(item.contextEntries);
      }
      if (!this.opened || this.poisonError) {
        const err = this.poisonError || transcriptError("TRANSCRIPT_STORE_CLOSED", "Transcript Store 已关闭");
        for (const item of items) item.reject(err);
        return;
      }
      state.journalIdentity = committed.journalIdentity;
      state.manifestIdentity = committed.manifestIdentity;
      for (const item of items) {
        this._queueChange(state, item.record, item.changeMeta);
        item.resolve(structuredClone(item.result));
      }
      if (queue.pending.length > 0) {
        this._dispatchSessionQueue(key);
      } else {
        this.sessionQueues.delete(key);
        this._evictIdleSessions(key);
        const waiters = queue.waiters.splice(0);
        for (const waiter of waiters) waiter.resolve();
      }
    }, (error) => {
      if (this.sessionQueues.get(key) !== queue) {
        for (const item of items) item.reject(this.poisonError || this._makePoisonError(error));
        return;
      }
      queue.inFlight = null;
      this._poisonAsync(error, items);
    });
  }

  async flush(profileId, sessionId) {
    this._assertOpen();
    const key = this._sessionKey(profileId, sessionId);
    if (this.poisonError) throw this.poisonError;
    while (this.sessionQueues.has(key)) {
      const queue = this.sessionQueues.get(key);
      if (!queue.inFlight && queue.pending.length > 0) {
        this._dispatchSessionQueue(key);
      }
      if (!this.sessionQueues.has(key)) break;
      const { promise, resolve, reject } = Promise.withResolvers();
      queue.waiters.push({ resolve, reject });
      await promise;
    }
    if (this.poisonError) throw this.poisonError;
  }

  async flushAll() {
    this._assertOpen();
    if (this.poisonError) throw this.poisonError;
    while (this.sessionQueues.size > 0) {
      const entries = [...this.sessionQueues.entries()];
      const promises = [];
      for (const [key, queue] of entries) {
        if (!queue.inFlight && queue.pending.length > 0) {
          this._dispatchSessionQueue(key);
        }
        if (this.sessionQueues.get(key) === queue) {
          const { promise, resolve, reject } = Promise.withResolvers();
          queue.waiters.push({ resolve, reject });
          promises.push(promise);
        }
      }
      if (promises.length > 0) await Promise.all(promises);
    }
    if (this.poisonError) throw this.poisonError;
  }

  _prepareAppend(state, input, { asyncContextContent = false, offset = 1 } = {}) {
    const existing = state.byId.get(input.id);
    let content = input.content;
    let contextContent = input.contextContent;
    const output = ["assistant", "tool_call", "tool_result", "artifact"].includes(input.kind);
    const independentWatch = input.independentWatchPublication === true && !input.borrowedMemoryProjection
      && isPublishedNoticeEvent(input) && content.proactiveNotice?.kind === "condition_watch"
      && (!existing || !isBorrowedMemoryDerived(existing));
    const history = (output && !independentWatch) || (input.kind === "user" && isReferentialMemoryRequest(content?.text))
      ? this._borrowedHistory(state, existing?.seq ?? state.lastEventSeq) : null;
    let inherited = history?.refs ?? [];
    let derived = content?.borrowedMemoryDerived === true;
    if (input.borrowedMemoryProjection !== undefined) {
      const projection = input.borrowedMemoryProjection;
      if (!output || !exactKeys(projection, ["refs", "derived"])
        || Object.values(Object.getOwnPropertyDescriptors(projection)).some(value => !Object.hasOwn(value, "value"))
        || typeof projection.derived !== "boolean") throw transcriptError("TRANSCRIPT_EVENT_INVALID", "借阅上下文投影无效");
      // Trusted coordinator projection describes the current safe context.
      // Invalid old sources remain in their original events, while a rebuilt
      // native session can record newly read versions without inheriting them.
      inherited = normalizeBorrowedMemoryRefs(projection.refs);
      derived ||= projection.derived || history.refs.length > 0 || history.derived;
    }
    const borrowedMemoryRefs = mergeBorrowedMemoryRefs(inherited, input.borrowedMemoryRefs,
      extractBorrowedMemoryRefs(content), extractBorrowedMemoryRefs(contextContent));
    derived ||= borrowedMemoryRefs.length > 0 && (output || input.kind === "user");
    if (borrowedMemoryRefs.length) {
      if (["tool_call", "tool_result"].includes(input.kind)) {
        content = sanitizeBorrowedToolContent(content, borrowedMemoryRefs);
        contextContent = undefined;
      } else {
        content = { ...content, borrowedMemoryRefs,
          ...(derived ? { borrowedMemoryDerived: true } : {}) };
        if (contextContent !== undefined) contextContent = { ...contextContent, borrowedMemoryRefs,
          ...(derived ? { borrowedMemoryDerived: true } : {}) };
      }
    }
    if (derived) {
      content = { ...content, borrowedMemoryDerived: true };
      if (contextContent !== undefined) contextContent = { ...contextContent, borrowedMemoryDerived: true };
    }
    const displayContent = content;
    const displayLarge = Buffer.byteLength(JSON.stringify(content) || "") > 44 * 1024;
    const contextEntries = [];
    const saveOrPrepareContext = (value) => {
      if (asyncContextContent) {
        const prepared = this._prepareContextContent(input.profileId, input.sessionId, value);
        contextEntries.push(prepared.entry);
        return prepared.ref;
      }
      return this.saveContextContent(input.profileId, input.sessionId, value);
    };
    const contextRef = contextContent !== undefined || displayLarge
      ? saveOrPrepareContext(contextContent ?? content) : null;
    if (displayLarge) {
      const displayRef = contextContent === undefined ? contextRef
        : saveOrPrepareContext(displayContent);
      // Keep authority/provenance metadata in the journal, and resolve the full
      // display object independently of the model-context projection. A sealed
      // prefix may be contextExcluded and still has complete readable history.
      content = {
        ...(typeof displayContent?.text === "string" ? { text: Buffer.from(displayContent.text).subarray(0, 20 * 1024)
          .toString("utf8").toWellFormed() } : {}),
        ...Object.fromEntries(["operationId", "cronOutputVersion", "cronWatch", "attachments", "pluginSelection", "pluginSelectionSnapshot",
          "transcriptType", "segmentId", "origin", "uiAction", "importedFrom", "ownMemoryProvenance"].filter(key => displayContent?.[key] !== undefined)
          .map(key => [key, displayContent[key]])),
        ...(borrowedMemoryRefs.length ? { borrowedMemoryRefs } : {}),
        ...(derived ? { borrowedMemoryDerived: true } : {}), contextRef, displayRef,
      };
    } else if (contextRef) content = { ...content, contextRef };
    const candidate = {
      id: input.id,
      sessionId: input.sessionId,
      runId: input.runId ?? null,
      seq: existing?.seq ?? state.lastEventSeq + offset,
      kind: input.kind,
      content,
      runtimeRef: input.runtimeRef ?? null,
      contextExcluded: input.contextExcluded === true,
      occurredAt: input.occurredAt ?? existing?.occurredAt ?? this.now(),
    };
    const event = validateEvent(candidate, input.sessionId);
    // This private store owns the user's conversation, including credentials
    // or verification codes they ask the Agent to read. Scan control metadata,
    // not the conversation body. Memory admission has its own secret policy.
    const safe = this.assertSecretSafe({ ...event, content: {} }, Object.freeze({
      kind: "validatedTranscriptMetadata",
      profileId: input.profileId,
      sessionId: input.sessionId,
      eventId: event.id,
    }));
    if (safe === false || safe?.then) {
      throw transcriptError("TRANSCRIPT_SECRET_REJECTED", "Transcript event 含敏感信息");
    }
    if (existing) {
      if (stableJson(existing) !== stableJson(event)) {
        throw transcriptError("TRANSCRIPT_EVENT_CONFLICT", "Transcript event id 输入冲突");
      }
      return { existing, event: existing, contextEntries: [] };
    }
    return { existing: null, event, contextEntries };
  }

  _enqueueEvent(input) {
    this._assertOpen(true);
    const state = this._load(input.profileId, input.sessionId);
    const { existing, event, contextEntries } = this._prepareAppend(state, input, { asyncContextContent: true });
    if (existing) {
      const key = this._sessionKey(input.profileId, input.sessionId);
      const pendingPromise = this.pendingEventCommits.get(`${key}\0${existing.id}`);
      const cloned = structuredClone(existing);
      return {
        event: cloned,
        promise: pendingPromise ? pendingPromise.then(() => structuredClone(existing)) : Promise.resolve(cloned),
      };
    }
    return this._enqueueRecord(state, "event.append", event, contextEntries, event.id);
  }

  appendEventAsync(input) {
    return this._enqueueEvent(input).promise;
  }

  appendEvent(input) {
    this._assertOpen(true);
    const key = this._sessionKey(input.profileId, input.sessionId);
    if (this._hasPendingWrites(key)) {
      const { event, promise } = this._enqueueEvent(input);
      promise.catch(() => {});
      return event;
    }
    const state = this._load(input.profileId, input.sessionId);
    const { existing, event } = this._prepareAppend(state, input, { asyncContextContent: false });
    if (existing) return structuredClone(existing);
    this._appendRecord(state, "event.append", event);
    return structuredClone(state.byId.get(event.id));
  }

  // Called only for two plain, already completed messages outside a WorkRun.
  // Validate both before writing either and never replay a partial/conflicting pair.
  appendDialogue({ profileId, sessionId, user, assistant }) {
    this._assertOpen(true);
    const key = this._sessionKey(profileId, sessionId);
    const pending = this._hasPendingWrites(key);
    const state = this._load(profileId, sessionId);
    const prepare = (kind, entry, offset) => this._prepareAppend(state, {
      profileId, sessionId, kind, id: entry.id, content: entry.content,
    }, { asyncContextContent: pending, offset });
    const questionPrepared = prepare("user", user, 1);
    const answerPrepared = prepare("assistant", assistant, 2);
    const question = questionPrepared.event;
    const answer = answerPrepared.event;
    if (answer.seq !== question.seq + 1 || question.id === answer.id
      || Boolean(questionPrepared.existing) !== Boolean(answerPrepared.existing)) {
      throw transcriptError("TRANSCRIPT_EVENT_CONFLICT", "Transcript dialogue 输入冲突");
    }
    if (!questionPrepared.existing) {
      if (pending) {
        const firstRecord = {
          schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
          seq: state.revision + 1,
          type: "event.append",
          payload: question,
        };
        firstRecord.checksum = recordChecksum(firstRecord);
        const secondRecord = {
          schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
          seq: state.revision + 2,
          type: "event.append",
          payload: answer,
        };
        secondRecord.checksum = recordChecksum(secondRecord);
        const combinedBytes = Buffer.byteLength(`${stableJson(firstRecord)}\n${stableJson(secondRecord)}\n`, "utf8");
        if (state.journalBytes + combinedBytes > this.maxLogBytes) {
          throw transcriptError("TRANSCRIPT_LOG_TOO_LARGE", "Transcript journal 超过容量限制");
        }
        const first = this._enqueueRecord(state, "event.append", question, questionPrepared.contextEntries, question.id);
        const second = this._enqueueRecord(state, "event.append", answer, answerPrepared.contextEntries, answer.id);
        first.promise.catch(() => {});
        second.promise.catch(() => {});
      } else {
        this._appendRecord(state, "event.append", question, answer);
      }
    }
  }

  setContextExcluded(input) {
    this._assertOpen(true);
    const key = this._sessionKey(input.profileId, input.sessionId);
    const state = this._load(input.profileId, input.sessionId);
    const event = state.byId.get(input.eventId);
    if (!event) throw transcriptError("TRANSCRIPT_EVENT_NOT_FOUND", "Transcript event 不存在");
    if (typeof input.contextExcluded !== "boolean") {
      throw transcriptError("TRANSCRIPT_EVENT_INVALID", "contextExcluded 无效");
    }
    if (event.contextExcluded === input.contextExcluded) return structuredClone(event);
    if (this._hasPendingWrites(key)) {
      const { event: updated, promise } = this._enqueueRecord(state, "event.context.set", {
        eventId: input.eventId,
        contextExcluded: input.contextExcluded,
      }, [], input.eventId);
      promise.catch(() => {});
      return updated;
    }
    this._appendRecord(state, "event.context.set", {
      eventId: input.eventId,
      contextExcluded: input.contextExcluded,
    });
    return structuredClone(state.byId.get(input.eventId));
  }

  listEvents(profileId, sessionId, options = {}) {
    this._assertOpen();
    const state = this._load(profileId, sessionId);
    const includeExcluded = options.includeContextExcluded !== false;
    return this._eventsForRun(state, options.runId)
      .filter((event) => (includeExcluded || !event.contextExcluded)
        && (options.afterSeq === undefined || event.seq > options.afterSeq)
        && (options.throughSeq === undefined || event.seq <= options.throughSeq))
      .map((event) => structuredClone(event));
  }

  _eventsForRun(state, runId) {
    if (runId === undefined) return state.events;
    if (runId === null) return state.events.filter(event => event.runId === null);
    return (state.eventIdsByRun.get(runId) || []).map(id => state.byId.get(id));
  }

  watchNoticesView(profileId, sessionId) {
    const state = this._load(profileId, sessionId);
    return state.watchNoticeIds.map(id => state.byId.get(id));
  }

  runEventsView(profileId, sessionId, runId) {
    return this._eventsForRun(this._load(profileId, sessionId), runId);
  }

  // History footers, replaced segments and prompt responses can refer to
  // either end of a Run. Include every event of each Run touching the page,
  // including any interleaved Runs reached while expanding its boundaries.
  historyWindow(profileId, sessionId, beforeSeq, count) {
    const state = this._load(profileId, sessionId);
    if (!Number.isSafeInteger(beforeSeq) || beforeSeq < 1 || !Number.isSafeInteger(count) || count < 1) {
      throw transcriptError("TRANSCRIPT_EVENT_INVALID", "Transcript history window 范围无效");
    }
    let end = Math.min(beforeSeq, state.events.length);
    let start = Math.max(0, end - count);
    const includeRuns = (from, to) => {
      for (let index = from; index < to; index++) {
        const ids = state.eventIdsByRun.get(state.events[index].runId);
        if (!ids) continue;
        start = Math.min(start, state.byId.get(ids[0]).seq - 1);
        end = Math.max(end, state.byId.get(ids.at(-1)).seq);
      }
    };
    let checkedStart = end, checkedEnd = end;
    while ((start > 0 || end < state.events.length) && (start < checkedStart || end > checkedEnd)) {
      const from = start, to = end;
      includeRuns(from, checkedStart);
      includeRuns(checkedEnd, to);
      checkedStart = from;
      checkedEnd = to;
    }
    return { start, end };
  }

  // Read-only snapshot of the whole session for hot paths (context compile,
  // compaction planning, per-turn scans). The frozen events are shared with
  // the cache, so nothing is copied; listEvents still returns private copies.
  eventsView(profileId, sessionId) {
    this._assertOpen();
    const state = this._load(profileId, sessionId);
    if (state.viewRevision !== state.revision) {
      state.view = Object.freeze(state.events.slice());
      state.viewRevision = state.revision;
    }
    return state.view;
  }

  listEventsPage(profileId, sessionId, afterSeq = 0, limit = 256) {
    this._assertOpen();
    if (!Number.isSafeInteger(afterSeq) || afterSeq < 0
      || !Number.isSafeInteger(limit) || limit < 1 || limit > 512) {
      throw transcriptError("TRANSCRIPT_EVENT_INVALID", "Transcript page 范围无效");
    }
    // Append-only event seq remains dense even when context flags change.
    return this._load(profileId, sessionId).events.slice(afterSeq, afterSeq + limit)
      .map((event) => structuredClone(event));
  }

  getEvent(profileId, sessionId, eventId) {
    this._assertOpen();
    assertId(eventId, "eventId");
    const event = this._load(profileId, sessionId).byId.get(eventId);
    return event ? structuredClone(event) : null;
  }

  // Policy refs may identify an event, a Run, both, or neither. The journal
  // remains authoritative, including a full validated load on a cache miss.
  matchRecallSourceRefs(profileId, sessionId, refs) {
    const { byId, eventIdsByRun } = this._load(profileId, sessionId);
    const events = [], runIds = [];
    for (const ref of refs) {
      const event = byId.get(ref);
      if (event) events.push(event);
      if (eventIdsByRun.has(ref)) runIds.push(ref);
    }
    return { events: events.sort((left, right) => left.seq - right.seq), runIds };
  }

  getCachedEvent(profileId, sessionId, eventId) {
    this._assertOpen();
    const key = this._sessionKey(profileId, sessionId);
    const state = this.sessions.get(key);
    if (!state) return undefined;
    if (this.poisonError || !this._hasPendingWrites(key)) {
      const source = this.cachedJournalIdentity(profileId, sessionId);
      if (!source) return undefined;
    }
    return state.byId.get(assertId(eventId, "eventId")) ?? null;
  }

  cachedJournalIdentity(profileId, sessionId) {
    const state = this.sessions.get(this._sessionKey(profileId, sessionId));
    if (!state) return null;
    const expected = { journal: state.journalIdentity, manifest: state.manifestIdentity };
    return this.hasJournalIdentity(profileId, sessionId, expected) ? expected : null;
  }

  hasJournalIdentity(profileId, sessionId, expected) {
    const targets = this._paths(profileId, sessionId);
    return !!expected && typeof expected.journal === "string" && typeof expected.manifest === "string"
      && this._fileIdentity(targets.log) === expected.journal && this._fileIdentity(targets.manifest) === expected.manifest;
  }

  hasUserEventForRun(profileId, sessionId, runId) {
    this._assertOpen();
    assertId(runId, "runId");
    return this._load(profileId, sessionId).visibleUserEventsByRun.has(runId);
  }

  hasPublishedNotice(profileId, sessionId) {
    this._assertOpen();
    return this._load(profileId, sessionId).visibleNoticeCount > 0;
  }

  listEventWindow(profileId, sessionId, eventId, radius = 0) {
    this._assertOpen();
    assertId(eventId, "eventId");
    if (!Number.isSafeInteger(radius) || radius < 0 || radius > 3) {
      throw transcriptError("TRANSCRIPT_EVENT_INVALID", "事件窗口无效");
    }
    const state = this._load(profileId, sessionId);
    const event = state.byId.get(eventId);
    if (!event) return null;
    const index = event.seq - 1;
    return state.events.slice(Math.max(0, index - radius), index + radius + 1)
      .map((item) => structuredClone(item));
  }

  _prepareContextContent(profileId, sessionId, content) {
    if (content?.tool && extractBorrowedMemoryRefs(content).length) {
      content = sanitizeBorrowedToolContent(content);
    }
    const encoded = JSON.stringify(content);
    if (!encoded || !fitsContextContent(content, Buffer.byteLength(encoded))) {
      throw transcriptError("TRANSCRIPT_EVENT_TOO_LARGE", "可迁移正文超过单个对象容量");
    }
    const hash = sha256(encoded);
    const bytes = Buffer.byteLength(encoded);
    const file = path.join(this._sessionDir(profileId, sessionId), "context-content", `${hash}.json`);
    return {
      ref: {
        version: 1,
        hash,
        bytes,
        characters: encoded.length,
        complete: content?.contextComplete !== false,
        estimatedTokens: require("./conversation-context-budget").estimateContextTokens(encoded),
      },
      entry: { file, hash, bytes, encoded },
    };
  }

  saveContextContent(profileId, sessionId, content) {
    this._assertOpen(true);
    const { ref, entry } = this._prepareContextContent(profileId, sessionId, content);
    // Preserve the original conversation for history and context replay. The
    // private-file, size and integrity checks still apply to every saved body.
    const dir = path.dirname(entry.file);
    ensurePrivateDirectoryTree(dir, this.paths.trustedRoot);
    if (lstatIfExists(entry.file)) {
      const saved = readPrivateFile(entry.file, { fs: this.fs, maxBytes: MAX_CONTEXT_CONTENT_BYTES });
      if (sha256(saved) !== entry.hash) throw transcriptError("CONTEXT_CONTENT_CORRUPT", "可迁移正文校验失败");
    } else {
      atomicWritePrivateFile(entry.file, entry.encoded, {
        fs: this.fs,
        trustedRoot: this.paths.trustedRoot,
        parentPrepared: true,
      });
    }
    return ref;
  }

  displayEvent(profileId, sessionId, event) {
    const display = this._contentEvent(profileId, sessionId, event, event.content?.displayRef, true);
    const tool = display.content?.tool;
    if (!["tool_call", "tool_result"].includes(display.kind) || display.contextExcluded
      || !["execute", "commandExecution"].includes(tool?.kind)
      || extractBorrowedMemoryRefs(display.content).length) return display;
    const args = tool.displayArgs;
    if (args && ["command", "cmd", "CommandLine", "command_line", "commandLine", "Command",
      "activityTitle", "nativeActivityTitle", "title", "description", "nativeToolKind"]
      .some(key => typeof args[key] === "string" && args[key].trim())) return display;
    const { legacyCommandActivity } = require("./tool-activity");
    let metadata = legacyCommandActivity(tool);
    if (!metadata) return display;
    // Resolve only a small, integrity-checked body belonging to this exact
    // event/call. Optional legacy metadata cannot make chat history unavailable.
    if (typeof display.content.toolCallId === "string" && display.content.toolCallId
      && display.content.contextRef?.bytes <= 64 * 1024) {
      try {
        const content = this.contextEventView(profileId, sessionId, display).content;
        if (content.toolCallId === display.content.toolCallId && content.tool?.name === tool.name
          && content.tool?.kind === tool.kind && !extractBorrowedMemoryRefs(content).length) {
          metadata = legacyCommandActivity(content.tool) || metadata;
        }
      } catch { /* Missing/corrupt context keeps only the known execution kind. */ }
    }
    return { ...display, content: { ...display.content,
      tool: { ...tool, displayArgs: { ...args, ...metadata } } } };
  }

  contextEvent(profileId, sessionId, event) {
    if (event.contextExcluded) return event;
    return this._contentEvent(profileId, sessionId, event, event.content?.contextRef);
  }

  // Read-only counterpart of contextEvent for hot paths. The body is frozen
  // and reused while its file is unchanged, instead of being read, hashed and
  // parsed on every call. A removed or modified file is read and verified again.
  contextEventView(profileId, sessionId, event) {
    if (event.contextExcluded) return event;
    return this._contentEvent(profileId, sessionId, event, event.content?.contextRef, true);
  }

  isContextContentCurrent(profileId, sessionId, ref) {
    if (!ref || ref.version !== 1 || !HASH_PATTERN.test(ref.hash)) return false;
    const file = path.join(this._sessionDir(profileId, sessionId), "context-content", `${ref.hash}.json`);
    const cached = this.contextContents.get(file);
    if (!cached || cached.bytes !== ref.bytes) return false;
    try {
      return this._fileIdentity(file) === cached.identity;
    } catch {
      return false;
    }
  }

  _contentEvent(profileId, sessionId, event, ref, shared = false) {
    if (!ref) return event;
    if (ref.version !== 1 || !HASH_PATTERN.test(ref.hash) || !Number.isSafeInteger(ref.bytes)
      || ref.bytes < 1 || ref.bytes > MAX_CONTEXT_CONTENT_BYTES) {
      throw transcriptError("CONTEXT_CONTENT_CORRUPT", "可迁移正文引用无效");
    }
    const file = path.join(this._sessionDir(profileId, sessionId), "context-content", `${ref.hash}.json`);
    const pending = this.pendingContextContents.get(file);
    if (pending) {
      if (pending.bytes !== ref.bytes || pending.hash !== ref.hash) {
        throw transcriptError("CONTEXT_CONTENT_CORRUPT", "可迁移正文校验失败");
      }
      const content = JSON.parse(pending.encoded);
      if (shared) deepFreeze(content);
      return { ...event, content };
    }
    let identity = null;
    if (shared) {
      try { identity = this._fileIdentity(file); } catch { /* the verified read below reports it */ }
      const cached = this.contextContents.get(file);
      if (cached && identity !== null && cached.identity === identity && cached.bytes === ref.bytes) {
        this.contextContents.delete(file); this.contextContents.set(file, cached);
        return { ...event, content: cached.content };
      }
    }
    let bytes;
    try { bytes = readPrivateFile(file, { fs: this.fs, maxBytes: MAX_CONTEXT_CONTENT_BYTES }); }
    catch { throw transcriptError("CONTEXT_CONTENT_UNAVAILABLE", "可迁移正文缺失，无法完整续接"); }
    if (bytes.length !== ref.bytes || sha256(bytes) !== ref.hash) {
      throw transcriptError("CONTEXT_CONTENT_CORRUPT", "可迁移正文校验失败");
    }
    const content = JSON.parse(bytes.toString("utf8"));
    if (!fitsContextContent(content, bytes.length)) throw transcriptError("CONTEXT_CONTENT_CORRUPT", "可迁移正文容量无效");
    if (shared) deepFreeze(content);
    if (shared && identity !== null && ref.bytes <= this.maxCachedContextContentBytes) {
      const previous = this.contextContents.get(file);
      if (previous) { this.contextContents.delete(file); this.contextContentBytes -= previous.bytes; }
      this.contextContents.set(file, { identity, bytes: ref.bytes, content });
      this.contextContentBytes += ref.bytes;
      for (const [key, entry] of this.contextContents) {
        if (this.contextContentBytes <= this.maxCachedContextContentBytes) break;
        this.contextContents.delete(key); this.contextContentBytes -= entry.bytes;
      }
    }
    return { ...event, content };
  }

  summarizeUsageActivity(rawRange = "30d", profileIds) {
    this._assertOpen();
    const range = validateUsageRange(rawRange);
    if (!(profileIds instanceof Set) || [...profileIds].some((profileId) => !ID_PATTERN.test(profileId))) {
      throw transcriptError("TRANSCRIPT_USAGE_SCOPE_INVALID", "Transcript usage Profile 范围无效");
    }
    const cutoff = usageRangeStart(range, this.now());
    const toolCounts = new Map();
    const daily = new Map();
    const messages = { total: 0, user: 0, assistant: 0, toolCalls: 0, errors: 0 };
    for (const { profileId, sessionId } of this.sessionIdentities.values()) {
      if (!profileIds.has(profileId)) continue;
      const state = this._load(profileId, sessionId);
      for (const event of state.events) {
        if (event.occurredAt < cutoff) continue;
        const date = usageTimelineDate(event.occurredAt, range);
        const day = daily.get(date) || { date, messages: 0, toolCalls: 0, errors: 0 };
        if (event.kind === "user" || event.kind === "assistant") {
          messages.total += 1;
          messages[event.kind] += 1;
          day.messages += 1;
        } else if (event.kind === "tool_call") {
          const name = usageToolName(event);
          messages.toolCalls += 1;
          day.toolCalls += 1;
          toolCounts.set(name, (toolCounts.get(name) || 0) + 1);
        } else if (event.kind === "error") {
          messages.errors += 1;
          day.errors += 1;
        }
        daily.set(date, day);
      }
    }
    const tools = [...toolCounts.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((left, right) => right.count - left.count || left.name.localeCompare(right.name));
    return {
      tools: {
        totalCalls: messages.toolCalls,
        uniqueTools: tools.length,
        tools: tools.slice(0, MAX_USAGE_TOOL_ROWS),
      },
      messages,
      dailyActivity: [...daily.values()]
        .filter((day) => day.messages > 0 || day.toolCalls > 0 || day.errors > 0)
        .sort((left, right) => left.date.localeCompare(right.date))
        .slice(-MAX_USAGE_ACTIVITY_ROWS),
    };
  }

  getSessionDerivedTitle(profileId, sessionId) {
    this._assertOpen();
    const state = this._load(profileId, sessionId);
    if (state.derivedTitleRevision !== state.revision) {
      state.derivedTitle = deriveSessionTitleFromEvents(state.events);
      state.derivedTitleRevision = state.revision;
    }
    return state.derivedTitle;
  }

  getLatestContextTransfer(profileId, sessionId) {
    this._assertOpen();
    const state = this._load(profileId, sessionId);
    const list = state.contextTransferEvents;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const event = list[i];
      if (event.contextExcluded) return event.content.transfer;
    }
    return null;
  }

  getRevision(profileId, sessionId) {
    return this._load(profileId, sessionId).revision;
  }

  getIndexSnapshot(profileId, sessionId) {
    const state = this._load(profileId, sessionId);
    return { revision: state.revision, lastSeq: state.lastEventSeq,
      sourceIdentity: state.indexDigests[state.revision] };
  }

  getIndexPrefixDigest(profileId, sessionId, revision) {
    const state = this._load(profileId, sessionId);
    if (!Number.isSafeInteger(revision) || revision < 0 || revision > state.revision) {
      throw transcriptError("TRANSCRIPT_EVENT_INVALID", "Transcript 索引前缀范围无效");
    }
    return state.indexDigests[revision];
  }

  getLastEventSeq(profileId, sessionId) {
    return this._load(profileId, sessionId).lastEventSeq;
  }

  _parseImportHistoryItems(input) {
    if (!Array.isArray(input.items)) {
      throw transcriptError("TRANSCRIPT_IMPORT_INVALID", "Transcript import items 无效");
    }
    const items = require("./chat-history-adapter").reassembleHistoryItems(input.items);
    const payloads = [];
    for (const item of items) {
      const encoded = JSON.stringify(item);
      if (Buffer.byteLength(encoded) > MESSAGE_BYTES) {
        throw transcriptError("TRANSCRIPT_IMPORT_INVALID", "Codex history item 超过容量");
      }
      const canonical = JSON.parse(encoded);
      if (!canonical || typeof canonical.id !== "string" || !ID_PATTERN.test(canonical.id)
        || !["user", "assistant", "toolResult", "system"].includes(canonical.role)
        || !["text", "thinking", "plan", "tool", "status", "prompt", "error"].includes(canonical.type)) {
        throw transcriptError("TRANSCRIPT_IMPORT_INVALID", "Codex history item 无效");
      }
      const kind = canonical.role === "user" ? "user"
        : canonical.role === "assistant" ? "assistant"
          : canonical.role === "toolResult" ? "tool_result"
            : canonical.type === "prompt" ? "input"
              : canonical.type === "error" ? "error" : "status";
      payloads.push({
        profileId: input.profileId,
        sessionId: input.sessionId,
        id: transcriptEventId("codex-import", canonical.id),
        runId: canonical.runId ?? null,
        kind,
        content: { historyItem: canonical, importedFrom: "codex" },
        runtimeRef: input.runtimeRef ?? null,
        contextExcluded: false,
        occurredAt: canonical.createdAt ?? this.now(),
      });
    }
    return payloads;
  }

  async importHistoryItemsAsync(input) {
    this._assertOpen(true);
    const payloads = this._parseImportHistoryItems(input);
    const imported = [];
    for (const payload of payloads) {
      const { event, promise } = this._enqueueEvent(payload);
      promise.catch(() => {});
      imported.push(event);
    }
    if (payloads.length > 0) {
      await this.flush(input.profileId, input.sessionId);
    }
    return imported;
  }

  importHistoryItems(input) {
    this._assertOpen(true);
    const payloads = this._parseImportHistoryItems(input);
    if (payloads.length === 0) return [];
    const key = this._sessionKey(input.profileId, input.sessionId);
    if (this._hasPendingWrites(key)) {
      const imported = [];
      for (const payload of payloads) {
        const { event, promise } = this._enqueueEvent(payload);
        promise.catch(() => {});
        imported.push(event);
      }
      return imported;
    }
    const state = this._load(input.profileId, input.sessionId);
    const imported = [];
    const staged = [];
    const contextContents = [];
    for (const payload of payloads) {
      const { existing, event, contextEntries } = this._prepareAppend(state, payload, { asyncContextContent: true });
      if (existing) {
        imported.push(structuredClone(existing));
        continue;
      }
      const recordInfo = this._stageRecord(state, "event.append", event);
      for (const entry of contextEntries) {
        contextContents.push({ file: entry.file, hash: entry.hash, encoded: entry.encoded });
      }
      staged.push(recordInfo);
      imported.push(structuredClone(state.byId.get(event.id)));
    }
    if (staged.length === 0) return imported;
    const targets = this._paths(state.profileId, state.sessionId);
    const batch = {
      trustedRoot: this.paths.trustedRoot,
      sessionDir: targets.dir,
      logPath: targets.log,
      manifestPath: targets.manifest,
      maxLogBytes: this.maxLogBytes,
      contextContentDir: contextContents.length > 0 ? path.join(targets.dir, "context-content") : null,
      contextContents,
      lines: staged.map((item) => item.line).join(""),
      manifestContent: `${stableJson(this._manifest(state))}\n`,
    };
    try {
      const committed = executeTranscriptBatch(batch, this.fs);
      state.journalIdentity = committed.journalIdentity;
      state.manifestIdentity = committed.manifestIdentity;
    } catch (cause) {
      const poison = this._makePoisonError(cause);
      this.poisonError = poison;
      throw poison;
    }
    this._evictIdleSessions(key);
    for (const item of staged) {
      this._queueChange(state, item.record, item.changeMeta);
    }
    return imported;
  }

  exportSession(profileId, sessionId) {
    const state = this._load(profileId, sessionId);
    return {
      format: "shoggoth-transcript-v1",
      schemaVersion: TRANSCRIPT_SCHEMA_VERSION,
      profileId,
      sessionId,
      revision: state.revision,
      events: state.events.map((event) => structuredClone(event)),
    };
  }
}

module.exports = {
  TRANSCRIPT_KINDS,
  TRANSCRIPT_SCHEMA_VERSION,
  TranscriptStore,
  transcriptEventId,
  validateEvent,
};
