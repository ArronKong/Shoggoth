const crypto = require("node:crypto");
const path = require("node:path");
const { HistoricalMemoryAnnotations } = require("./historical-memory-annotations");
const {
  atomicWritePrivateFile,
  readPrivateFile,
  recoverInterruptedPrivateFile,
} = require("./private-file");
const { ensurePrivateDirectoryTree, lstatIfExists, serviceError } = require("./security");
const { hasSecret } = require("./memory-engine");
const { readEvents, contextReader } = require("./transcript-read");
const {
  normalizeBorrowedMemoryRefs,
  mergeBorrowedMemoryRefs,
  refsFromEvents,
  extractBorrowedMemoryRefs,
  borrowedMemoryPlaceholder,
} = require("./shoggoth-memory/borrowed-memory-provenance.cjs");

const CHECKPOINT_VERSION = 2;
// Version 1 did not capture pre-admission recall on resumed sessions. Retire
// it once: missing historical dependencies cannot be reconstructed reliably.
// Version 3 adds memoryInvalidationRevision; version 2 is still accepted.
const NATIVE_MEMORY_ANCHOR_VERSION = 3;
const CHECKPOINT_MEMORY_ANCHOR_VERSION = 2;
// Written only for a Profile that has a forget or deletion: also records the
// recall policy's visibility state the summary was made under.
const CHECKPOINT_REVOCATION_ANCHOR_VERSION = 3;
const MAX_CHECKPOINT_BYTES = 32 * 1024;
const SUMMARY_FIELDS = Object.freeze([
  "goal",
  "state",
  "decisions",
  "constraints",
  "rejectedApproaches",
  "files",
  "commands",
  "tests",
  "openQuestions",
  "nextActions",
]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const HASH = /^[a-f0-9]{64}$/u;
const validId = (value) => typeof value === "string" && ID.test(value);
const validNativeSessionId = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  value.length <= 512 &&
  value.isWellFormed() &&
  !value.includes("\0");
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
const MAX_SUMMARY_BYTES = 16 * 1024;
const MAX_SUMMARY_RAW_BYTES = 32 * 1024;
const MAX_SUMMARY_ITEMS_PER_FIELD = 64;
const MAX_SUMMARY_ITEM_BYTES = 4096;
const SUMMARY_SECRET_PATTERNS = Object.freeze([
  /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/giu,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/giu,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/gu,
  /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu,
]);
const SUMMARY_OTP_PATTERN =
  /\b\d{6}\b.*(?:验证码|verification code|otp)|(?:验证码|verification code|otp).*\b\d{6}\b/iu;
const SUMMARY_ASSIGNED_SECRET =
  /(\b(?:token|api[_-]?key|secret|password|authorization)\s*[:=]\s*)([^\r\n]{8,})/giu;
function fail(code = "CHECKPOINT_INVALID", reason = null) {
  const error = serviceError(
    code,
    reason ? `会话摘要无效或原文已变化: ${reason}` : "会话摘要无效或原文已变化",
  );
  if (reason) error.validationReason = reason;
  throw error;
}
function truncateUtf8(text, maxBytes) {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  if (maxBytes <= 3) return "";
  const ellipsis = "…";
  const target = maxBytes - Buffer.byteLength(ellipsis);
  let out = "",
    bytes = 0;
  for (const ch of text) {
    const chBytes = Buffer.byteLength(ch);
    if (bytes + chBytes > target) break;
    out += ch;
    bytes += chBytes;
  }
  return out.trimEnd() ? `${out.trimEnd()}${ellipsis}` : ellipsis;
}
function scrubSummarySecrets(text) {
  if (!hasSecret(text)) return text;
  let scrubbed = text;
  for (const pattern of SUMMARY_SECRET_PATTERNS) {
    scrubbed = scrubbed.replace(pattern, "<redacted>");
  }
  if (SUMMARY_OTP_PATTERN.test(scrubbed)) {
    scrubbed = scrubbed.replace(/\b\d{6}\b/gu, "<redacted>");
  }
  if (hasSecret(scrubbed)) {
    scrubbed = scrubbed.replace(SUMMARY_ASSIGNED_SECRET, (full, prefix) =>
      hasSecret(full) ? `${prefix}<redacted>` : full,
    );
  }
  if (hasSecret(scrubbed)) return "<redacted>";
  return scrubbed;
}
// A new memory item reaches a continuing native session through the current
// memory block, so it does not invalidate earlier context. Only an edit,
// removal or retirement of an existing item does. Records written before
// memoryInvalidationRevision existed keep the stricter full-revision check.
function memoryRevisionCurrent(record, revision, invalidationRevision) {
  return Object.hasOwn(record, "memoryInvalidationRevision")
    ? record.memoryInvalidationRevision === invalidationRevision
    : record.memoryRevision === revision;
}
const validRevision = (value) => Number.isSafeInteger(value) && value >= 0;
function exact(value, fields) {
  return (
    value &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
function truncateAndScrub(text, maxBytes) {
  let result = truncateUtf8(text, maxBytes);
  if (!hasSecret(result)) return result;
  result = scrubSummarySecrets(result);
  if (Buffer.byteLength(result) <= maxBytes) return result;
  // Re-scrubbing can add a few bytes if truncation cut through a placeholder
  // (e.g. "<redac" -> "<redacted>"). Trim slightly shorter and re-scrub.
  for (const margin of [16, 32, 64]) {
    if (maxBytes <= margin) break;
    const shorter = scrubSummarySecrets(truncateUtf8(text, maxBytes - margin));
    if (Buffer.byteLength(shorter) <= maxBytes && !hasSecret(shorter)) return shorter;
  }
  return maxBytes >= Buffer.byteLength("<redacted>") ? "<redacted>" : "";
}
function trimSummaryToBudget(summary, maxBytes = MAX_SUMMARY_BYTES) {
  if (Buffer.byteLength(stable(summary)) <= maxBytes) return summary;
  // Pass 1: Deterministically shorten verbose entries down to progressively smaller caps.
  for (const cap of [2048, 1024, 512, 256, 128, 64]) {
    let changed = false;
    for (const field of SUMMARY_FIELDS) {
      summary[field] = summary[field].map((item) => {
        if (Buffer.byteLength(item) <= cap) return item;
        changed = true;
        return truncateAndScrub(item, cap);
      });
    }
    if (changed && Buffer.byteLength(stable(summary)) <= maxBytes) return summary;
  }
  // Pass 2: If still slightly over budget, drop tail entries from the largest arrays
  // deterministically (keeping at least 1 entry per non-empty field while possible).
  while (Buffer.byteLength(stable(summary)) > maxBytes) {
    let targetField = null,
      maxLen = 1;
    for (const field of SUMMARY_FIELDS) {
      if (summary[field].length > maxLen) {
        maxLen = summary[field].length;
        targetField = field;
      }
    }
    if (!targetField) {
      for (const field of SUMMARY_FIELDS) {
        if (summary[field].length > 0) {
          targetField = field;
          break;
        }
      }
    }
    if (!targetField) break;
    summary[targetField].pop();
  }
  return summary;
}
function normalizeSummary(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    fail("CHECKPOINT_INVALID", "summary must be a plain JSON object");
  }
  if (!SUMMARY_FIELDS.some((field) => Object.hasOwn(value, field))) {
    fail(
      "CHECKPOINT_INVALID",
      `summary object must contain at least one required field (${SUMMARY_FIELDS.join(", ")})`,
    );
  }
  const normalized = {};
  for (const field of SUMMARY_FIELDS) {
    const raw = Object.hasOwn(value, field) ? value[field] : undefined;
    if (raw === undefined || raw === null) {
      normalized[field] = [];
      continue;
    }
    let items;
    if (typeof raw === "string") {
      items = [raw];
    } else if (Array.isArray(raw)) {
      items = raw;
    } else {
      fail("CHECKPOINT_INVALID", `field "${field}" must be an array of strings`);
    }
    const cleaned = [];
    for (const entry of items) {
      if (entry === null || entry === undefined) continue;
      if (typeof entry !== "string") {
        fail("CHECKPOINT_INVALID", `field "${field}" must only contain strings`);
      }
      let text = entry.replace(/\0/gu, "");
      if (typeof text.toWellFormed === "function") text = text.toWellFormed();
      text = text.trim();
      if (!text) continue;
      text = scrubSummarySecrets(text);
      text = truncateAndScrub(text, MAX_SUMMARY_ITEM_BYTES);
      if (!text.trim()) continue;
      cleaned.push(text);
      if (cleaned.length >= MAX_SUMMARY_ITEMS_PER_FIELD) break;
    }
    normalized[field] = cleaned;
  }
  const rawBytes = Buffer.byteLength(stable(normalized));
  if (rawBytes > MAX_SUMMARY_BYTES && rawBytes <= MAX_SUMMARY_RAW_BYTES) {
    trimSummaryToBudget(normalized, MAX_SUMMARY_BYTES);
  }
  return validateSummary(normalized);
}
function validateSummary(value) {
  if (!exact(value, SUMMARY_FIELDS)) {
    fail(
      "CHECKPOINT_INVALID",
      `summary must be a plain object with exact fields: ${SUMMARY_FIELDS.join(", ")}`,
    );
  }
  for (const field of SUMMARY_FIELDS) {
    if (!Array.isArray(value[field]))
      fail("CHECKPOINT_INVALID", `field "${field}" must be an array`);
    if (value[field].length > MAX_SUMMARY_ITEMS_PER_FIELD) {
      fail("CHECKPOINT_INVALID", `field "${field}" exceeds ${MAX_SUMMARY_ITEMS_PER_FIELD} items`);
    }
    for (const text of value[field]) {
      if (
        typeof text !== "string" ||
        !text.trim() ||
        !text.isWellFormed() ||
        text.includes("\0") ||
        Buffer.byteLength(text) > MAX_SUMMARY_ITEM_BYTES ||
        hasSecret(text)
      ) {
        fail("CHECKPOINT_INVALID", `field "${field}" contains an invalid or disallowed entry`);
      }
    }
  }
  if (Buffer.byteLength(stable(value)) > MAX_SUMMARY_BYTES) {
    fail("CHECKPOINT_SUMMARY_TOO_LARGE", `serialized summary exceeds ${MAX_SUMMARY_BYTES} bytes`);
  }
  return structuredClone(value);
}

// Hash the exact covered prefix, including exclusion flags and tool results.
// Later appends are compatible; an edit/exclusion within coverage invalidates it.
function coveredTranscript(events, throughSeq) {
  if (!Array.isArray(events) || !Number.isSafeInteger(throughSeq) || throughSeq < 1) fail();
  const prefix = events.filter((event) => event.seq <= throughSeq);
  if (!prefix.length || prefix.at(-1).seq !== throughSeq) fail("CHECKPOINT_SOURCE_MISSING");
  return { events: prefix, hash: sha256(stable(prefix)) };
}

// null: this Profile has no forget or deletion. false: the store cannot tell
// which messages are still visible, so no summary may be made or used.
// Otherwise the recall policy's visibility state; see the store method.
function revocationVisibility(checkpointStore, profileId) {
  if (typeof checkpointStore?.revocationVisibility === "function")
    return checkpointStore.revocationVisibility(profileId);
  return checkpointStore?.hasRevocations?.(profileId) ? false : null;
}

function validateCheckpoint(record) {
  const fields = [
    "version",
    "id",
    "profileId",
    "sessionId",
    "coveredThroughSeq",
    "coveredHash",
    "transcriptRevision",
    "previousId",
    "summary",
    "provenance",
    "createdAt",
    "contentHash",
  ];
  if (record?.version === 2) fields.push("partial");
  if (Object.hasOwn(record || {}, "borrowedMemoryRefs")) fields.push("borrowedMemoryRefs");
  if (
    !exact(record, fields) ||
    ![1, CHECKPOINT_VERSION].includes(record.version) ||
    !validId(record.profileId) ||
    !validId(record.sessionId) ||
    !Number.isSafeInteger(record.coveredThroughSeq) ||
    record.coveredThroughSeq < (record.partial ? 0 : 1) ||
    !Number.isSafeInteger(record.transcriptRevision) ||
    record.transcriptRevision < 1 ||
    !HASH.test(record.coveredHash) ||
    !HASH.test(record.contentHash) ||
    record.id !== `checkpoint-${record.contentHash}` ||
    !(record.previousId === null || /^checkpoint-[a-f0-9]{64}$/u.test(record.previousId)) ||
    !Number.isSafeInteger(record.createdAt) ||
    record.createdAt < 0
  )
    fail();
  if (
    record.partial != null &&
    (!exact(record.partial, ["seq", "offset", "length", "hash"]) ||
      !Number.isSafeInteger(record.partial.seq) ||
      record.partial.seq <= record.coveredThroughSeq ||
      !Number.isSafeInteger(record.partial.offset) ||
      record.partial.offset < 1 ||
      !Number.isSafeInteger(record.partial.length) ||
      record.partial.offset >= record.partial.length ||
      !HASH.test(record.partial.hash))
  )
    fail();
  const p = record.provenance;
  if (
    !exact(p, [
      "runId",
      "bindingId",
      "runtime",
      "model",
      "method",
      ...(Object.hasOwn(p || {}, "sourceNativeSessionId")
        ? ["sourceNativeSessionId", "sourceBindingId"]
        : []),
      ...(Object.hasOwn(p || {}, "contextWindow") ? ["contextWindow"] : []),
    ]) ||
    !validId(p.runId) ||
    !validId(p.bindingId) ||
    typeof p.runtime !== "string" ||
    !/^[a-z][a-z0-9-]{0,63}$/u.test(p.runtime) ||
    typeof p.model !== "string" ||
    !p.model ||
    p.model.length > 512 ||
    !p.model.isWellFormed() ||
    p.model.includes("\0") ||
    hasSecret(p.model) ||
    (Object.hasOwn(p, "sourceNativeSessionId") &&
      (!validId(p.sourceBindingId) ||
        !(
          p.sourceNativeSessionId === null ||
          (typeof p.sourceNativeSessionId === "string" &&
            p.sourceNativeSessionId.length > 0 &&
            p.sourceNativeSessionId.length <= 512 &&
            !p.sourceNativeSessionId.includes("\0"))
        ))) ||
    (p.contextWindow !== undefined &&
      (!Number.isSafeInteger(p.contextWindow) || p.contextWindow < 1)) ||
    p.method !== "model"
  )
    fail();
  validateSummary(record.summary);
  if (record.borrowedMemoryRefs !== undefined)
    normalizeBorrowedMemoryRefs(record.borrowedMemoryRefs);
  const { id: _id, contentHash, ...material } = record;
  if (
    sha256(stable(material)) !== contentHash ||
    Buffer.byteLength(stable(record)) > MAX_CHECKPOINT_BYTES
  )
    fail();
  return structuredClone(record);
}

class ConversationCheckpointStore {
  constructor({
    paths,
    transcriptStore,
    memoryStore = null,
    recallPolicy = null,
    borrowedMemoryDependenciesCurrent = null,
    now = Date.now,
  }) {
    if (
      !paths?.agentsDir ||
      !paths?.trustedRoot ||
      !transcriptStore?.listEvents ||
      !transcriptStore?.getRevision
    ) {
      throw new TypeError("ConversationCheckpointStore needs Service paths and TranscriptStore");
    }
    if (memoryStore !== null && (!memoryStore.getRevision || !memoryStore.list)) {
      throw new TypeError("ConversationCheckpointStore needs MemoryStore revision and list");
    }
    if (recallPolicy !== null && (!recallPolicy.getRevision || !recallPolicy.hasRevocations)) {
      throw new TypeError(
        "ConversationCheckpointStore needs RecallPolicy revision and revocation status",
      );
    }
    this.paths = paths;
    this.transcriptStore = transcriptStore;
    this.memoryStore = memoryStore;
    this.recallPolicy = recallPolicy;
    this.borrowedMemoryDependenciesCurrent = borrowedMemoryDependenciesCurrent;
    this.historicalMemory =
      memoryStore && recallPolicy?.getMemoryReason
        ? new HistoricalMemoryAnnotations({ memoryStore, recallPolicy, now })
        : null;
    this.now = now;
    this.opened = false;
    this.memoryStates = new Map();
    this.checkpointCache = new Map();
    this.coveredHashCache = new Map();
  }
  open() {
    ensurePrivateDirectoryTree(this.paths.agentsDir, this.paths.trustedRoot);
    this.opened = true;
  }
  close() {
    this.opened = false;
    this.memoryStates.clear();
    this.historicalMemory?.clear();
    this.checkpointCache.clear();
    this.coveredHashCache.clear();
  }
  get supportsAsyncMemoryView() {
    return typeof this.memoryStore?.withAsyncReadView === "function";
  }
  withFreshMemory(profileId, read, signal) {
    let readStarted = false;
    const complete = (view) => {
      signal?.throwIfAborted();
      view?.assertFilesCurrent?.();
      readStarted = true;
      return read(view);
    };
    if (!this.supportsAsyncMemoryView) return complete();
    const acquire = async () => {
      signal?.throwIfAborted();
      return this.memoryStore.withAsyncReadView(profileId, signal, complete);
    };
    return acquire().catch((error) => {
      // The caller can publish checkpoint changes once its callback starts.
      if (readStarted || error?.code !== "MEMORY_REVISION_CONFLICT") throw error;
      return acquire();
    });
  }
  hasRevocations(profileId) {
    return this.recallPolicy?.hasRevocations(profileId) === true;
  }
  // A summary has no per-fact provenance, so it is tied to the recall policy's
  // complete visibility state instead: made from the messages visible in one
  // state, it is usable only while exactly that state holds. Any later forget,
  // deletion or reauthorization retires it and the session is summarized again
  // from what is then visible.
  revocationVisibility(profileId) {
    if (!this.hasRevocations(profileId)) return null;
    const policy = this.recallPolicy;
    return this.memoryStore &&
      typeof policy.getHistoricalVisibilityRevision === "function" &&
      typeof policy.snapshot === "function"
      ? String(policy.getHistoricalVisibilityRevision(profileId))
      : false;
  }
  // The summary uses the same visible events as replay. A historical output
  // can lose its own-memory evidence even without a forget or deletion.
  compactionSourceFilter(profileId, sessionId) {
    const revoked = this.revocationVisibility(profileId) !== null;
    if (!revoked && !this.recallPolicy?.requireOwnMemoryProvenance) return () => true;
    const recall = this.recallPolicy.snapshot(profileId),
      read = contextReader(this.transcriptStore),
      decided = new Map();
    const allowed = (event) => {
      // After a revocation, these payloads have no per-field provenance.
      if (revoked && ["tool_call", "tool_result"].includes(event.kind)) return false;
      let resolved = event;
      try {
        if (event.content?.contextRef && read) resolved = read(profileId, sessionId, event);
      } catch (error) {
        // A revoked source is left out without its body; a visible message
        // with a damaged body must stop the summary instead of vanishing.
        if (!recall.isEventVisible(event)) return false;
        throw error;
      }
      return !(revoked && resolved.content?.attachments?.length) && recall.isEventVisible(resolved);
    };
    return (event) => {
      if (!decided.has(event.id)) decided.set(event.id, allowed(event));
      return decided.get(event.id);
    };
  }
  coverageHash(profileId, sessionId, events, throughSeq, sourceFilter) {
    const { events: prefix, hash } = coveredTranscript(events, throughSeq);
    // The revocation anchor already binds that projection's visibility.
    if (!this.recallPolicy?.requireOwnMemoryProvenance || this.hasRevocations(profileId))
      return hash;
    const allowed = sourceFilter ?? this.compactionSourceFilter(profileId, sessionId);
    const omitted = prefix
      .filter(
        (event) =>
          !event.contextExcluded &&
          ["user", "assistant", "tool_call", "tool_result"].includes(event.kind) &&
          !allowed(event),
      )
      .map((event) => event.seq);
    // Keep existing hashes when the whole prefix is eligible. A legacy summary
    // that could contain an omitted event must be rebuilt from today's sources.
    return omitted.length ? sha256(stable([hash, omitted])) : hash;
  }
  hasHistoricalSource(profileId, events, range = {}) {
    return this.historicalSourceSeqs(profileId, events, range).size > 0;
  }
  // Originals of superseded or expired memory, and same-Run replies echoing
  // them. A summary has no per-claim provenance, so these never enter one.
  historicalSourceSeqs(profileId, events, { fromSeq = 0, throughSeq = Infinity } = {}) {
    if (!this.historicalMemory) return new Set();
    const view = this.historicalMemory.view(profileId);
    if (!view.hasHistorical) return new Set();
    const userSeqs = new Map(
      events
        .filter((event) => event.kind === "user")
        .map((event) => [event.id, { runId: event.runId, seq: event.seq }]),
    );
    const sourceSeq = (eventId, runId) => {
      const source = userSeqs.get(eventId);
      return source?.runId === runId ? source.seq : null;
    };
    return new Set(
      events
        .filter(
          (event) =>
            event.seq > fromSeq &&
            event.seq <= throughSeq &&
            !event.contextExcluded &&
            ["user", "assistant"].includes(event.kind) &&
            (view.forEvent(event) || view.forAssistant(event, sourceSeq)),
        )
        .map((event) => event.seq),
    );
  }
  memoryState(profileId) {
    if (!this.memoryStore) return { revision: null, invalidationRevision: null, freshUntil: null };
    // Read both counters from one memory state. A store without invalidation
    // tracking treats every change as an invalidation.
    const revisions = this.memoryStore.getRevisions?.(profileId);
    const revision = revisions ? revisions.revision : this.memoryStore.getRevision(profileId);
    const invalidationRevision = revisions ? revisions.invalidationRevision : revision;
    const cached = this.memoryStates.get(profileId);
    if (
      cached?.revision === revision &&
      cached.invalidationRevision === invalidationRevision &&
      (cached.freshUntil === null || this.now() < cached.freshUntil)
    )
      return cached;
    const now = this.now();
    let freshUntil = this.memoryStore.cognition?.nextBoundary(now) ?? null;
    for (const item of this.memoryStore.list(profileId, { status: "active" })) {
      if (item.validUntil !== null && item.validUntil > now)
        freshUntil = freshUntil === null ? item.validUntil : Math.min(freshUntil, item.validUntil);
    }
    const state = { revision, invalidationRevision, freshUntil };
    this.memoryStates.set(profileId, state);
    return state;
  }
  summaryMemoryCurrent(plan, memory) {
    const sameRevision =
      plan.sourceProjection && Number.isSafeInteger(plan.expectedMemoryInvalidationRevision)
        ? plan.expectedMemoryInvalidationRevision === memory.invalidationRevision
        : plan.expectedMemoryRevision === memory.revision;
    return sameRevision && plan.expectedMemoryFreshUntil === memory.freshUntil;
  }
  borrowedDependenciesCurrent(profileId, sessionId, refs) {
    const normalized = normalizeBorrowedMemoryRefs(refs || []);
    if (!normalized.length) return true;
    if (normalized.some((ref) => ref.requesterProfileId !== profileId)) return false;
    try {
      return this.borrowedMemoryDependenciesCurrent?.(profileId, sessionId, normalized) === true;
    } catch {
      return false;
    }
  }
  projectCompactionEvent(profileId, sessionId, event, historical = null) {
    // The summary sees only that a historical source existed here, never its text.
    if (historical?.has(event.seq)) {
      return {
        seq: event.seq,
        kind: event.kind,
        content: { omitted: "historical_memory_source", id: event.id },
      };
    }
    const refs = extractBorrowedMemoryRefs(event);
    if (refs.length && !this.borrowedDependenciesCurrent(profileId, sessionId, refs)) {
      return {
        seq: event.seq,
        kind: event.kind,
        content: {
          text: borrowedMemoryPlaceholder(refs, "invalid"),
          persistPolicy: "reference_only",
        },
      };
    }
    return {
      seq: event.seq,
      kind: event.kind,
      content:
        contextReader(this.transcriptStore)?.(profileId, sessionId, event)?.content ??
        event.content,
      ...(refs.length ? { borrowedMemoryRefs: refs } : {}),
    };
  }
  #projectCompactionSource(profileId, sessionId, events, descriptor) {
    const allowed = this.compactionSourceFilter(profileId, sessionId);
    const historical = this.historicalSourceSeqs(profileId, events);
    const projected = events
      .filter(
        (event) =>
          event.seq > descriptor.fromSeq &&
          event.seq <= descriptor.throughSeq &&
          !event.contextExcluded &&
          ["user", "assistant", "tool_call", "tool_result"].includes(event.kind) &&
          allowed(event),
      )
      .map((event) => this.projectCompactionEvent(profileId, sessionId, event, historical));
    const refs = mergeBorrowedMemoryRefs(...projected.map(extractBorrowedMemoryRefs));
    if (!descriptor.fragment) return { source: projected, refs };
    const fragment = descriptor.fragment;
    if (
      !exact(fragment, ["seq", "offset", "end", "length", "hash"]) ||
      projected.length !== 1 ||
      fragment.seq !== projected[0].seq ||
      !Number.isSafeInteger(fragment.offset) ||
      fragment.offset < 0 ||
      !Number.isSafeInteger(fragment.end) ||
      fragment.end <= fragment.offset ||
      !Number.isSafeInteger(fragment.length) ||
      fragment.end > fragment.length ||
      !HASH.test(fragment.hash)
    )
      fail("CHECKPOINT_STALE");
    const encoded = JSON.stringify(projected[0]);
    if (encoded.length !== fragment.length || sha256(encoded) !== fragment.hash)
      fail("CHECKPOINT_STALE");
    return {
      refs,
      source: [
        {
          seq: fragment.seq,
          kind: projected[0].kind,
          fragment: {
            text: encoded.slice(fragment.offset, fragment.end),
            offset: fragment.offset,
            length: fragment.length,
            hash: fragment.hash,
            encoding: "json",
          },
        },
      ],
    };
  }
  createSourceProjection({ profileId, sessionId, events, previous, throughSeq, partial, source }) {
    const fragment = source.find((event) => event.fragment)?.fragment;
    const descriptor = {
      version: 1,
      fromSeq: previous?.coveredThroughSeq ?? 0,
      throughSeq: partial?.seq ?? throughSeq,
      fragment: fragment
        ? {
            seq: source[0].seq,
            offset: fragment.offset,
            end: fragment.offset + fragment.text.length,
            length: fragment.length,
            hash: fragment.hash,
          }
        : null,
      sourceHash: sha256(stable(source)),
      borrowedMemoryRefs: [],
    };
    const projected = this.#projectCompactionSource(profileId, sessionId, events, descriptor);
    if (sha256(stable(projected.source)) !== descriptor.sourceHash) fail("CHECKPOINT_STALE");
    descriptor.borrowedMemoryRefs = mergeBorrowedMemoryRefs(
      previous?.borrowedMemoryRefs,
      projected.refs,
    );
    return descriptor;
  }
  assertSourceProjectionCurrent(plan) {
    const {
      profileId,
      sessionId,
      throughSeq,
      partial,
      coveredHash,
      previousId = null,
      sourceProjection,
    } = plan;
    const events = readEvents(this.transcriptStore, profileId, sessionId);
    if (this.coverageHash(profileId, sessionId, events, partial?.seq ?? throughSeq) !== coveredHash)
      fail("CHECKPOINT_STALE");
    // Older persisted commands and direct commits cannot drop provenance.
    if (!sourceProjection) {
      const refs = refsFromEvents(events, { throughSeq: partial?.seq ?? throughSeq });
      if (!this.borrowedDependenciesCurrent(profileId, sessionId, refs)) fail("CHECKPOINT_STALE");
      return refs;
    }
    if (
      !exact(sourceProjection, [
        "version",
        "fromSeq",
        "throughSeq",
        "fragment",
        "sourceHash",
        "borrowedMemoryRefs",
      ]) ||
      sourceProjection.version !== 1 ||
      !Number.isSafeInteger(sourceProjection.fromSeq) ||
      sourceProjection.fromSeq < 0 ||
      sourceProjection.throughSeq !== (partial?.seq ?? throughSeq) ||
      !HASH.test(sourceProjection.sourceHash)
    )
      fail("CHECKPOINT_STALE");
    const previous = this.compatible(profileId, sessionId, events);
    if (
      (previous?.id ?? null) !== previousId ||
      sourceProjection.fromSeq !== (previous?.coveredThroughSeq ?? 0)
    )
      fail("CHECKPOINT_STALE");
    const projected = this.#projectCompactionSource(profileId, sessionId, events, sourceProjection);
    const refs = mergeBorrowedMemoryRefs(previous?.borrowedMemoryRefs, projected.refs);
    if (
      sha256(stable(projected.source)) !== sourceProjection.sourceHash ||
      stable(normalizeBorrowedMemoryRefs(sourceProjection.borrowedMemoryRefs)) !== stable(refs) ||
      !this.borrowedDependenciesCurrent(profileId, sessionId, refs)
    )
      fail("CHECKPOINT_STALE");
    return refs;
  }
  sessionBorrowedMemoryRefs(profileId, sessionId) {
    return refsFromEvents(readEvents(this.transcriptStore, profileId, sessionId));
  }
  #memoryCompatible(profileId, record) {
    if (!this.borrowedDependenciesCurrent(profileId, record.sessionId, record.borrowedMemoryRefs))
      return false;
    // Compaction has no per-fact provenance, so a summary made before the
    // latest forget, deletion or reauthorization cannot carry a forgotten
    // utterance forward: its anchor must name the current visibility state.
    const visibility = this.revocationVisibility(profileId);
    if (visibility === false) return false;
    if (!this.memoryStore) return true;
    const current = this.memoryState(profileId);
    if (current.freshUntil !== null && this.now() >= current.freshUntil) return false;
    const file = this.#memoryAnchorFile(profileId, record.sessionId, record.id);
    if (!lstatIfExists(file)) return false;
    let anchor;
    try {
      anchor = JSON.parse(readPrivateFile(file, { maxBytes: 4096 }));
    } catch {
      fail("CHECKPOINT_STORE_CORRUPT");
    }
    const { checksum: anchorChecksum, ...anchorBody } = anchor || {};
    const anchored = anchor?.version === CHECKPOINT_REVOCATION_ANCHOR_VERSION;
    const tracked = anchored || anchor?.version === CHECKPOINT_MEMORY_ANCHOR_VERSION;
    if (
      !exact(anchor, [
        "version",
        "profileId",
        "checkpointId",
        "memoryRevision",
        ...(tracked ? ["memoryInvalidationRevision"] : []),
        "memoryFreshUntil",
        ...(anchored ? ["revocationVisibility"] : []),
        "checksum",
      ]) ||
      ![1, CHECKPOINT_MEMORY_ANCHOR_VERSION, CHECKPOINT_REVOCATION_ANCHOR_VERSION].includes(
        anchor.version,
      ) ||
      anchor.profileId !== profileId ||
      (anchored ? anchor.revocationVisibility : null) !== visibility ||
      (tracked && !validRevision(anchor.memoryInvalidationRevision)) ||
      anchor.checkpointId !== record.id ||
      !memoryRevisionCurrent(anchor, current.revision, current.invalidationRevision) ||
      anchor.memoryFreshUntil !== current.freshUntil ||
      anchorChecksum !== sha256(stable(anchorBody))
    )
      return false;
    return true;
  }
  #memoryAnchorFile(profileId, sessionId, checkpointId) {
    return path.join(
      path.dirname(this.#file(profileId, sessionId)),
      `${checkpointId}.memory-anchor.json`,
    );
  }
  #nativeMemoryAnchorFile(profileId, sessionId) {
    return path.join(
      path.dirname(this.#file(profileId, sessionId)),
      `${sha256(sessionId)}.native-memory-anchor.json`,
    );
  }
  nativeMemoryVersion(profileId, sessionId = null) {
    // A native Runtime retains its own conversation history. This version is
    // independent of product checkpoints, which may never have existed.
    if (!this.memoryStore || !this.recallPolicy) return null;
    const memory = this.memoryState(profileId);
    return {
      memoryRevision: memory.revision,
      memoryInvalidationRevision: memory.invalidationRevision,
      memoryFreshUntil: memory.freshUntil,
      policyRevision: this.recallPolicy.getRevision(profileId),
      ...(sessionId
        ? { borrowedMemoryRefs: this.sessionBorrowedMemoryRefs(profileId, sessionId) }
        : {}),
    };
  }
  #nativeMemoryAnchor(profileId, sessionId) {
    const file = this.#nativeMemoryAnchorFile(profileId, sessionId);
    if (
      recoverInterruptedPrivateFile(file, { trustedRoot: this.paths.trustedRoot }) === "uncertain"
    ) {
      fail("CHECKPOINT_COMMIT_UNCERTAIN");
    }
    if (!lstatIfExists(file)) return null;
    let anchor;
    try {
      anchor = JSON.parse(readPrivateFile(file, { maxBytes: 256 * 1024 }));
    } catch {
      fail("CHECKPOINT_STORE_CORRUPT");
    }
    const { checksum, ...body } = anchor || {};
    const tracked = anchor?.version === NATIVE_MEMORY_ANCHOR_VERSION;
    if (
      !exact(anchor, [
        "version",
        "profileId",
        "sessionId",
        "nativeSessionId",
        "bindingId",
        "memoryRevision",
        ...(tracked ? ["memoryInvalidationRevision"] : []),
        "memoryFreshUntil",
        "policyRevision",
        "checksum",
        ...(Object.hasOwn(anchor || {}, "borrowedMemoryRefs") ? ["borrowedMemoryRefs"] : []),
      ]) ||
      ![1, 2, NATIVE_MEMORY_ANCHOR_VERSION].includes(anchor.version) ||
      anchor.profileId !== profileId ||
      anchor.sessionId !== sessionId ||
      !validNativeSessionId(anchor.nativeSessionId) ||
      !validId(anchor.bindingId) ||
      !validRevision(anchor.memoryRevision) ||
      (tracked && !validRevision(anchor.memoryInvalidationRevision)) ||
      !(
        anchor.memoryFreshUntil === null ||
        (Number.isSafeInteger(anchor.memoryFreshUntil) && anchor.memoryFreshUntil >= 0)
      ) ||
      !Number.isSafeInteger(anchor.policyRevision) ||
      anchor.policyRevision < 1 ||
      !HASH.test(checksum) ||
      sha256(stable(body)) !== checksum
    )
      fail("CHECKPOINT_STORE_CORRUPT");
    if (anchor.borrowedMemoryRefs !== undefined)
      normalizeBorrowedMemoryRefs(anchor.borrowedMemoryRefs);
    return anchor;
  }
  nativeSessionBorrowedMemoryRefs(profileId, sessionId, nativeSessionId, bindingId) {
    if (!validNativeSessionId(nativeSessionId) || !validId(bindingId)) fail();
    const anchor = this.#nativeMemoryAnchor(profileId, sessionId);
    if (!anchor || anchor.nativeSessionId !== nativeSessionId || anchor.bindingId !== bindingId)
      return [];
    const refs = normalizeBorrowedMemoryRefs(anchor.borrowedMemoryRefs || []);
    if (refs.some((ref) => ref.requesterProfileId !== profileId)) fail("CHECKPOINT_STORE_CORRUPT");
    // Recovery uses only verified dependency metadata. Current authorization
    // must still be checked by the caller; an old anchor never grants body access.
    return refs;
  }
  // Version 1 anchors are always stale (see NATIVE_MEMORY_ANCHOR_VERSION).
  #nativeMemoryCurrent(anchor, current) {
    return (
      anchor.version !== 1 &&
      memoryRevisionCurrent(anchor, current.memoryRevision, current.memoryInvalidationRevision) &&
      anchor.memoryFreshUntil === current.memoryFreshUntil &&
      anchor.policyRevision === current.policyRevision
    );
  }
  nativeSessionStale(profileId, sessionId, nativeSessionId, bindingId) {
    if (!nativeSessionId || !this.memoryStore || !this.recallPolicy) return false;
    const anchor = this.#nativeMemoryAnchor(profileId, sessionId);
    const current = this.nativeMemoryVersion(profileId);
    return (
      !anchor ||
      !this.borrowedDependenciesCurrent(profileId, sessionId, anchor.borrowedMemoryRefs) ||
      anchor.nativeSessionId !== nativeSessionId ||
      anchor.bindingId !== bindingId ||
      !this.#nativeMemoryCurrent(anchor, current)
    );
  }
  recordNativeSession(profileId, sessionId, nativeSessionId, bindingId, expected) {
    if (!this.memoryStore || !this.recallPolicy) return false;
    if (!validNativeSessionId(nativeSessionId) || !validId(bindingId)) fail();
    const current = this.nativeMemoryVersion(profileId);
    if (
      !expected ||
      expected.memoryRevision !== current.memoryRevision ||
      (expected.memoryInvalidationRevision !== undefined &&
        expected.memoryInvalidationRevision !== current.memoryInvalidationRevision) ||
      expected.memoryFreshUntil !== current.memoryFreshUntil ||
      expected.policyRevision !== current.policyRevision
    )
      return false;
    const prior = this.#nativeMemoryAnchor(profileId, sessionId);
    const continuing = prior?.nativeSessionId === nativeSessionId && prior.bindingId === bindingId;
    // A resumed Runtime still holds every previously accepted borrowed fact,
    // even when the current Product snapshot contains fewer dependencies.
    const borrowedMemoryRefs = mergeBorrowedMemoryRefs(
      continuing ? prior.borrowedMemoryRefs || [] : [],
      expected.borrowedMemoryRefs !== undefined
        ? normalizeBorrowedMemoryRefs(expected.borrowedMemoryRefs)
        : this.sessionBorrowedMemoryRefs(profileId, sessionId),
    );
    if (continuing && !this.#nativeMemoryCurrent(prior, current)) return false;
    if (!this.borrowedDependenciesCurrent(profileId, sessionId, borrowedMemoryRefs)) return false;
    const body = {
      version: NATIVE_MEMORY_ANCHOR_VERSION,
      profileId,
      sessionId,
      nativeSessionId,
      bindingId,
      ...current,
      ...(borrowedMemoryRefs.length ? { borrowedMemoryRefs } : {}),
    };
    const anchor = { ...body, checksum: sha256(stable(body)) };
    atomicWritePrivateFile(
      this.#nativeMemoryAnchorFile(profileId, sessionId),
      `${stable(anchor)}\n`,
      { trustedRoot: this.paths.trustedRoot },
    );
    return true;
  }
  #filePath(profileId, sessionId) {
    if (!this.opened) fail("CHECKPOINT_STORE_CLOSED");
    if (
      typeof profileId !== "string" ||
      !ID.test(profileId) ||
      typeof sessionId !== "string" ||
      !ID.test(sessionId)
    )
      fail();
    const directory = path.join(this.paths.agentsDir, profileId, "conversation-checkpoints");
    return { directory, file: path.join(directory, `${sha256(sessionId)}.json`) };
  }
  #file(profileId, sessionId) {
    const { directory, file } = this.#filePath(profileId, sessionId);
    ensurePrivateDirectoryTree(directory, this.paths.trustedRoot);
    return file;
  }
  #statIdentity(stat) {
    return stat
      ? `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
      : "missing";
  }
  get(profileId, sessionId) {
    const { directory, file } = this.#filePath(profileId, sessionId);
    const dirStatBefore = lstatIfExists(directory);
    if (!dirStatBefore) return null;
    const fileStatBefore = lstatIfExists(file);
    const dirIdBefore = this.#statIdentity(dirStatBefore);
    const fileIdBefore = this.#statIdentity(fileStatBefore);
    const cached = this.checkpointCache.get(file);
    if (cached && cached.dirIdentity === dirIdBefore && cached.fileIdentity === fileIdBefore) {
      return cached.record ? structuredClone(cached.record) : null;
    }
    ensurePrivateDirectoryTree(directory, this.paths.trustedRoot);
    if (
      recoverInterruptedPrivateFile(file, { trustedRoot: this.paths.trustedRoot }) === "uncertain"
    )
      fail("CHECKPOINT_COMMIT_UNCERTAIN");
    const fileStatAfter = lstatIfExists(file);
    const dirIdAfter = this.#statIdentity(lstatIfExists(directory));
    const fileIdAfter = this.#statIdentity(fileStatAfter);
    if (!fileStatAfter) {
      this.checkpointCache.set(file, {
        dirIdentity: dirIdAfter,
        fileIdentity: fileIdAfter,
        record: null,
      });
      if (this.checkpointCache.size > 512)
        this.checkpointCache.delete(this.checkpointCache.keys().next().value);
      return null;
    }
    let record;
    try {
      record = validateCheckpoint(
        JSON.parse(readPrivateFile(file, { maxBytes: MAX_CHECKPOINT_BYTES })),
      );
    } catch {
      fail("CHECKPOINT_STORE_CORRUPT");
    }
    if (record.profileId !== profileId || record.sessionId !== sessionId)
      fail("CHECKPOINT_STORE_CORRUPT");
    this.checkpointCache.set(file, { dirIdentity: dirIdAfter, fileIdentity: fileIdAfter, record });
    if (this.checkpointCache.size > 512)
      this.checkpointCache.delete(this.checkpointCache.keys().next().value);
    return structuredClone(record);
  }
  compatible(profileId, sessionId, events, preloadedRecord) {
    const record = preloadedRecord !== undefined ? preloadedRecord : this.get(profileId, sessionId);
    if (!record || !this.#memoryCompatible(profileId, record)) return null;
    const throughSeq = record.partial?.seq ?? record.coveredThroughSeq;
    // Historical sources were omitted when it was made. A source that became
    // historical later changed the memory anchor, failing #memoryCompatible.
    if (events === undefined && typeof this.transcriptStore.getIndexSnapshot === "function") {
      try {
        const snapshot = this.transcriptStore.getIndexSnapshot(profileId, sessionId);
        const cacheKey = `${profileId}\0${sessionId}\0${throughSeq}`;
        const memoryRevision =
          this.recallPolicy?.requireOwnMemoryProvenance && !this.hasRevocations(profileId)
            ? this.memoryState(profileId).revision
            : null;
        const cached = this.coveredHashCache.get(cacheKey);
        if (
          cached &&
          cached.sourceIdentity === snapshot.sourceIdentity &&
          cached.memoryRevision === memoryRevision
        ) {
          return cached.hash === record.coveredHash ? record : null;
        }
        const loadedEvents = readEvents(this.transcriptStore, profileId, sessionId);
        const hash = this.coverageHash(profileId, sessionId, loadedEvents, throughSeq);
        this.coveredHashCache.set(cacheKey, {
          sourceIdentity: snapshot.sourceIdentity,
          memoryRevision,
          hash,
        });
        if (this.coveredHashCache.size > 512)
          this.coveredHashCache.delete(this.coveredHashCache.keys().next().value);
        return hash === record.coveredHash ? record : null;
      } catch {
        return null;
      }
    }
    const targetEvents =
      events !== undefined ? events : readEvents(this.transcriptStore, profileId, sessionId);
    try {
      return this.coverageHash(profileId, sessionId, targetEvents, throughSeq) ===
        record.coveredHash
        ? record
        : null;
    } catch {
      return null;
    }
  }
  generations(
    profileId,
    sessionId,
    events = readEvents(this.transcriptStore, profileId, sessionId),
  ) {
    const records = [];
    let record = this.compatible(profileId, sessionId, events);
    while (record && records.length < 512) {
      records.push(record);
      if (!record.previousId) break;
      const file = path.join(
        path.dirname(this.#file(profileId, sessionId)),
        `${record.previousId}.json`,
      );
      if (!lstatIfExists(file)) break;
      const previous = validateCheckpoint(
        JSON.parse(readPrivateFile(file, { maxBytes: MAX_CHECKPOINT_BYTES })),
      );
      if (
        previous.id !== record.previousId ||
        previous.profileId !== profileId ||
        previous.sessionId !== sessionId ||
        !this.#memoryCompatible(profileId, previous) ||
        this.coverageHash(
          profileId,
          sessionId,
          events,
          previous.partial?.seq ?? previous.coveredThroughSeq,
        ) !== previous.coveredHash
      )
        break;
      record = previous;
    }
    return records;
  }
  portable(profileId, sessionId, events) {
    const current = this.compatible(profileId, sessionId, events);
    if (!current?.partial) return current;
    return this.generations(profileId, sessionId, events).find((record) => !record.partial) ?? null;
  }
  invalidation(profileId, sessionId, nativeSessionId, bindingId, assertFilesCurrent) {
    const checkpoint = this.get(profileId, sessionId);
    if (!checkpoint || this.compatible(profileId, sessionId)) return null;
    const events = readEvents(this.transcriptStore, profileId, sessionId);
    const coverageHash = this.coverageHash(
      profileId,
      sessionId,
      events,
      checkpoint.partial?.seq ?? checkpoint.coveredThroughSeq,
    );
    const guarded = Boolean(this.memoryStore || this.recallPolicy);
    const memory = this.memoryState(profileId);
    const policyRevision = this.recallPolicy?.getRevision(profileId) ?? null;
    const file = `${this.#file(profileId, sessionId)}.${guarded ? "memory-invalidation" : "invalidation"}`;
    if (
      recoverInterruptedPrivateFile(file, { trustedRoot: this.paths.trustedRoot }) === "uncertain"
    )
      fail("CHECKPOINT_COMMIT_UNCERTAIN");
    if (lstatIfExists(file)) {
      const saved = JSON.parse(readPrivateFile(file, { maxBytes: 4096 }));
      const tracked = guarded && saved?.version === 3;
      if (
        !exact(
          saved,
          guarded
            ? [
                "version",
                "checkpointId",
                "coverageHash",
                "nativeSessionId",
                "bindingId",
                "memoryRevision",
                ...(tracked ? ["memoryInvalidationRevision"] : []),
                "memoryFreshUntil",
                "policyRevision",
              ]
            : ["version", "checkpointId", "coverageHash", "nativeSessionId", "bindingId"],
        ) ||
        !(guarded ? [2, 3] : [1]).includes(saved.version) ||
        (tracked &&
          saved.memoryInvalidationRevision !== null &&
          !validRevision(saved.memoryInvalidationRevision)) ||
        typeof saved.nativeSessionId !== "string" ||
        typeof saved.bindingId !== "string"
      )
        fail("CHECKPOINT_STORE_CORRUPT");
      if (
        saved.checkpointId === checkpoint.id &&
        saved.coverageHash === coverageHash &&
        (!guarded ||
          (memoryRevisionCurrent(saved, memory.revision, memory.invalidationRevision) &&
            saved.memoryFreshUntil === memory.freshUntil &&
            saved.policyRevision === policyRevision))
      )
        return saved;
    }
    if (!nativeSessionId) return null;
    const record = {
      version: guarded ? 3 : 1,
      checkpointId: checkpoint.id,
      coverageHash,
      nativeSessionId,
      bindingId,
      ...(guarded
        ? {
            memoryRevision: memory.revision,
            memoryInvalidationRevision: memory.invalidationRevision,
            memoryFreshUntil: memory.freshUntil,
            policyRevision,
          }
        : {}),
    };
    assertFilesCurrent?.();
    atomicWritePrivateFile(file, `${JSON.stringify(record)}\n`, {
      trustedRoot: this.paths.trustedRoot,
    });
    return record;
  }
  commit({
    profileId,
    sessionId,
    expectedRevision,
    expectedMemoryRevision = null,
    expectedMemoryInvalidationRevision,
    expectedMemoryFreshUntil = null,
    throughSeq,
    coveredHash,
    previousId = null,
    partial = null,
    summary,
    provenance,
    borrowedMemoryRefs = [],
    sourceProjection = null,
    expectedRevocationVisibility = null,
  }) {
    const file = this.#file(profileId, sessionId);
    // The source was selected under the planned visibility state; a forget or
    // deletion since then may have withdrawn part of it.
    const visibility = this.revocationVisibility(profileId);
    if (visibility === false || visibility !== expectedRevocationVisibility)
      fail("CHECKPOINT_STALE");
    const memory = this.memoryState(profileId);
    if (
      this.memoryStore &&
      !this.summaryMemoryCurrent(
        {
          sourceProjection,
          expectedMemoryRevision,
          expectedMemoryInvalidationRevision,
          expectedMemoryFreshUntil,
        },
        memory,
      )
    )
      fail("CHECKPOINT_STALE");
    const events = readEvents(this.transcriptStore, profileId, sessionId);
    // A projected source replaced historical originals with placeholders and is
    // re-proved below. Older commands without one may have summarized them.
    if (
      !sourceProjection &&
      this.hasHistoricalSource(profileId, events, { throughSeq: partial?.seq ?? throughSeq })
    )
      fail("CHECKPOINT_STALE");
    const current = this.compatible(profileId, sessionId, events);
    if (
      current?.coveredThroughSeq === throughSeq &&
      current.coveredHash === coveredHash &&
      stable(current.partial ?? null) === stable(partial) &&
      current.provenance.runId === provenance?.runId
    )
      return current;
    const borrowedRefs = mergeBorrowedMemoryRefs(
      borrowedMemoryRefs,
      this.assertSourceProjectionCurrent({
        profileId,
        sessionId,
        throughSeq,
        partial,
        coveredHash,
        previousId,
        sourceProjection,
      }),
    );
    if (!this.borrowedDependenciesCurrent(profileId, sessionId, borrowedRefs))
      fail("CHECKPOINT_STALE");
    const revision = this.transcriptStore.getRevision(profileId, sessionId);
    if (
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 1 ||
      revision < expectedRevision
    )
      fail("CHECKPOINT_STALE");
    const advances =
      !current ||
      throughSeq > (current.partial?.seq ?? current.coveredThroughSeq) ||
      (throughSeq === current.partial?.seq && !partial) ||
      (throughSeq > current.coveredThroughSeq &&
        (!current.partial || partial?.seq >= current.partial.seq)) ||
      (throughSeq === current.coveredThroughSeq &&
        partial &&
        (!current.partial ||
          (partial.seq === current.partial.seq &&
            partial.hash === current.partial.hash &&
            partial.offset > current.partial.offset)));
    if ((current?.id ?? null) !== previousId || !advances) fail("CHECKPOINT_STALE");
    const material = {
      version: CHECKPOINT_VERSION,
      profileId,
      sessionId,
      coveredThroughSeq: throughSeq,
      coveredHash,
      transcriptRevision: expectedRevision,
      previousId,
      partial,
      summary: validateSummary(summary),
      provenance: structuredClone(provenance),
      createdAt: this.now(),
      ...(borrowedRefs.length ? { borrowedMemoryRefs: borrowedRefs } : {}),
    };
    const contentHash = sha256(stable(material));
    const record = validateCheckpoint({
      ...material,
      id: `checkpoint-${contentHash}`,
      contentHash,
    });
    const historyFile = path.join(path.dirname(file), `${record.id}.json`);
    // Immutable generations remain available for audit/restore even after the
    // latest pointer advances. An interrupted pointer commit cannot erase one.
    if (!lstatIfExists(historyFile))
      atomicWritePrivateFile(historyFile, `${stable(record)}\n`, {
        trustedRoot: this.paths.trustedRoot,
      });
    if (this.memoryStore) {
      const anchorFile = this.#memoryAnchorFile(profileId, sessionId, record.id);
      const anchor = {
        version:
          visibility === null
            ? CHECKPOINT_MEMORY_ANCHOR_VERSION
            : CHECKPOINT_REVOCATION_ANCHOR_VERSION,
        profileId,
        checkpointId: record.id,
        memoryRevision: memory.revision,
        memoryInvalidationRevision: memory.invalidationRevision,
        memoryFreshUntil: memory.freshUntil,
        ...(visibility === null ? {} : { revocationVisibility: visibility }),
      };
      anchor.checksum = sha256(stable(anchor));
      if (lstatIfExists(anchorFile)) {
        let saved;
        try {
          saved = JSON.parse(readPrivateFile(anchorFile, { maxBytes: 4096 }));
        } catch {
          fail("CHECKPOINT_STORE_CORRUPT");
        }
        if (stable(saved) !== stable(anchor)) fail("CHECKPOINT_STALE");
      } else
        atomicWritePrivateFile(anchorFile, `${stable(anchor)}\n`, {
          trustedRoot: this.paths.trustedRoot,
        });
    }
    atomicWritePrivateFile(file, `${stable(record)}\n`, { trustedRoot: this.paths.trustedRoot });
    this.checkpointCache.delete(file);
    return record;
  }
}

module.exports = {
  ConversationCheckpointStore,
  CHECKPOINT_VERSION,
  SUMMARY_FIELDS,
  MAX_CHECKPOINT_BYTES,
  normalizeSummary,
  scrubSummarySecrets,
  validateSummary,
  validateCheckpoint,
  coveredTranscript,
  revocationVisibility,
};
