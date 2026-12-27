"use strict";

// The local installation owns one identity. Only the product database chooses
// the directory. Agents, import files and model output never supply its name.
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { atomicWritePrivateFile, preparePrivateParent, readPrivateFile, recoverInterruptedPrivateFile } = require("../private-file");
const { serviceError } = require("../security");
const { sha256, renderMemoryEntry } = require("./migration.cjs");
const { splitEntries } = require("./file-store.cjs");
const { EMPTY_DOCUMENTS, defaultsFor } = require("./document-templates.cjs");
const { profileTags } = require("./recall-tags.cjs");
const { reconcile, FACET_PROTOCOL, facetsFor } = require("./profile-evidence.cjs");

const schema = [
  "CREATE TABLE IF NOT EXISTS profile_owner(singleton INTEGER PRIMARY KEY CHECK(singleton=1), user_id TEXT NOT NULL UNIQUE, format INTEGER NOT NULL, revision INTEGER NOT NULL, digest TEXT, metadata TEXT NOT NULL, pending TEXT) STRICT",
  "CREATE TABLE IF NOT EXISTS profile_receipts(user_id TEXT, operation TEXT, revision INTEGER, actor TEXT, reason TEXT, digest TEXT, at INTEGER, PRIMARY KEY(user_id,operation)) STRICT",
  "CREATE TABLE IF NOT EXISTS profile_facet_index(user_id TEXT, id TEXT, revision INTEGER, segment TEXT, facet TEXT, start INTEGER, end INTEGER, PRIMARY KEY(user_id,id,revision,segment,facet,start,end)) STRICT",
  "CREATE TABLE IF NOT EXISTS profile_recall_index(user_id TEXT, id TEXT, revision INTEGER, importance INTEGER NOT NULL CHECK(importance BETWEEN 1 AND 10), project_key TEXT, PRIMARY KEY(user_id,id)) STRICT",
  "CREATE TABLE IF NOT EXISTS profile_queue(user_id TEXT, id TEXT, revision INTEGER, segment TEXT, protocol INTEGER, state TEXT, turn INTEGER, attempts INTEGER, lease TEXT, expires INTEGER, PRIMARY KEY(user_id,id,revision,segment,protocol)) STRICT",
].join(";\n");
const conflict = () => { throw serviceError("MEMORY_REVISION_CONFLICT", "共享用户资料已变化，请重新读取"); };
const invalid = () => { throw serviceError("MEMORY_DOCUMENT_INVALID", "共享用户资料与收据不一致，已暂停使用，请核对原文件"); };
const MAX_BYTES = 16 * 1024 * 1024;
const RETIRED_USER = "# User\n\n";
// An independent watermark detects restoring just the product database or
// the state directory. It never stores profile text, actor ids or labels.
const watermarkPath = memory => path.join(memory.paths.profileDir, "user-memory", "committed.json");
function read(target) {
  try { return readPrivateFile(target, { maxBytes: MAX_BYTES }).toString("utf8"); }
  catch (error) { if (error.code === "ENOENT" && !fs.existsSync(target)) return null; throw error; }
}
const digest = text => text == null ? null : sha256(text);
const archivePath = (directory, profileId, hash) => path.join(directory, "archive", sha256(profileId) + "-" + hash + ".md");

// A first conversion can lose power while retiring one Agent's USER.md.
// Its backup link prevents even a read-only scan. Resolve only the interrupted
// filesystem replacement here. The ledger still owns publication and replay.
function recoverUserRetirement(store, profileId) {
  const db = store.database.db;
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='profile_owner'").get()) return;
  const row = db.prepare("SELECT * FROM profile_owner WHERE singleton=1 AND revision=0 AND pending IS NOT NULL").get();
  if (!row) return;
  const plan = JSON.parse(row.pending);
  if (row.format !== 1 || row.digest !== null || read(watermarkPath(store)) !== null || !/^[0-9a-f-]{36}$/u.test(row.user_id)
    || plan?.user !== row.user_id || plan.actor !== "host" || plan.reason !== "migration"
    || plan.revision !== 1 || plan.before !== null || !Array.isArray(plan.retire)) invalid();
  const sources = plan.retire.filter(s => s.profileId === profileId);
  if (!sources.length) return;
  const hash = sources[0].digest;
  if (sources.length !== 1 || !/^[a-f0-9]{64}$/u.test(hash)) invalid();
  const archive = archivePath(path.join(store.paths.stateDir, "users", row.user_id), profileId, hash);
  if (fs.realpathSync.native(archive) !== archive || digest(read(archive)) !== hash) invalid();
  const target = path.join(store.workspace(profileId), "USER.md");
  const status = recoverInterruptedPrivateFile(target, {
    trustedRoot: store.paths.trustedRoot, maxBytes: MAX_BYTES,
    replacement: { beforeHashes: new Set([hash]), after: RETIRED_USER },
  });
  if (status === "uncertain") conflict();
  const actual = read(target);
  if (actual !== RETIRED_USER && digest(actual) !== hash) conflict();
}
const active = item => item.status === "active";
function render(records, templateLocale) {
  const entries = records.filter(active).map(r => renderMemoryEntry({ ...r, id: r.entryId })).join("\n");
  if (!templateLocale) return EMPTY_DOCUMENTS["USER.md"] + entries;
  return defaultsFor(templateLocale)["USER.md"] + (entries ? "\n" + entries : "");
}

// Split only at paragraph boundaries. A conditional or exception stays in
// the same unit as its premise. The model can mark several spans per unit.
function segments(content) {
  const parts = content.split(/\n{2,}/u);
  if (parts.length === 1 || /例外|除非|但|仅|except|unless|\bbut\b/iu.test(content)) return [{ start: 0, end: content.length, id: "0" }];
  let offset = 0;
  return parts.map((part, i) => {
    const start = content.indexOf(part, offset);
    offset = start + part.length;
    return { start, end: offset, id: String(i) };
  }).filter(s => s.end > s.start);
}
class ProfileLedger {
  constructor(memory) {
    this.memory = memory;
    this.database = memory.database;
    this.options = { trustedRoot: memory.paths.trustedRoot };
    this.metrics = { batches: 0, additionalInputTokens: 0, additionalOutputTokens: 0 };
    this.count = (key, n = 1) => {
      if (Number.isSafeInteger(n) && n >= 0) this.metrics[key] = (this.metrics[key] ?? 0) + n;
    };
  }
  get db() { return this.database.db; }
  owner() { return this.db.prepare("SELECT * FROM profile_owner WHERE singleton=1").get(); }
  open() {
    this.watermark = watermarkPath(this.memory);
    recoverInterruptedPrivateFile(this.watermark, this.options);
    const marker = read(this.watermark);
    const floor = marker === null ? null : JSON.parse(marker);
    this.db.exec(schema);
    if (floor && !this.owner()) invalid();
    this.db.prepare("INSERT OR IGNORE INTO profile_owner VALUES(1,?,1,0,NULL,'{}',NULL)").run(randomUUID());
    let row = this.owner();
    if (!/^[0-9a-f-]{36}$/u.test(row.user_id) || row.format !== 1) invalid();
    this.user = row.user_id;
    if (floor && (floor.user !== this.user || !Number.isSafeInteger(floor.revision) || floor.revision < 1 ||
      row.revision < floor.revision || row.revision === floor.revision && row.digest !== floor.digest)) invalid();
    this.directory = path.join(this.memory.paths.stateDir, "users", this.user);
    this.file = path.join(this.directory, "USER.md");
    this.recoveryFile = path.join(this.directory, "archive", "committed.md");
    recoverInterruptedPrivateFile(this.recoveryFile, this.options);
    let pending = row.pending ? JSON.parse(row.pending) : null;
    if (row.pending && !pending) invalid();
    let recoveryOptions = this.options;
    if (pending?.reason === "document-template") {
      const before = EMPTY_DOCUMENTS["USER.md"];
      const locale = pending.metadata?.templateLocale;
      if (pending.actor !== "host" || pending.user !== this.user || pending.revision !== row.revision + 1 ||
          pending.before !== row.digest || row.digest !== sha256(before) || !["en", "zh-CN"].includes(locale) ||
          pending.body !== defaultsFor(locale)["USER.md"] || !Array.isArray(pending.retire) || pending.retire.length ||
          Object.hasOwn(JSON.parse(row.metadata), "templateLocale") || !Array.isArray(pending.metadata.records) ||
          pending.metadata.records.some(active)) invalid();
      recoveryOptions = { ...this.options, replacement: { before, after: pending.body } };
    }
    const recovery = recoverInterruptedPrivateFile(this.file, recoveryOptions);
    if (recoveryOptions.replacement) {
      if (recovery === "uncertain") conflict();
      const current = read(this.file);
      // An editor won the race. Only this host-owned, empty replacement
      // can be abandoned. Reconcile the user's edit normally below.
      if (current !== null && current !== recoveryOptions.replacement.before && current !== pending.body) {
        if (this.wasCommitted(digest(current))) conflict();
        const cancelled = this.db.prepare("UPDATE profile_owner SET pending=NULL WHERE user_id=? AND revision=? AND digest=? AND pending=?")
          .run(this.user, row.revision, row.digest, row.pending);
        if (!cancelled.changes) conflict();
        pending = null;
      }
    }
    if (pending) {
      this.count("recoveredIntents");
      this.finish(pending);
      row = this.owner();
    }
    this.revision = row.revision;
    this.digest = row.digest;
    this.records = [];
    if (!row.revision) {
      if (read(this.file) !== null) invalid();
      return false;
    }
    const metadata = JSON.parse(row.metadata);
    this.templateLocale = metadata.templateLocale;
    let body = read(this.file);
    if (body === null || !Array.isArray(metadata.records)) invalid();
    // Negative results are specific to a classification contract. The queue
    // keeps its retry count across restarts even before the next checkpoint.
    if ((metadata.facetProtocol ?? 1) < FACET_PROTOCOL) {
      for (const r of metadata.records) if (active(r)) r.insufficient = [];
    }
    if (digest(body) !== row.digest && this.wasCommitted(digest(body))) {
      body = this.restoreVerified(body, row.digest);
    }
    this.migration = metadata.migration;
    if (digest(body) !== row.digest) {
      // The caller reconciles independently edited blocks against their old
      // per-entry hashes. Never treat a missing/partial file as empty input.
      this.records = metadata.records;
      this.external = body;
    } else {
      this.load(metadata, body);
      this.checkpoint(row.revision, body);
    }
    return true;
  }
  wasCommitted(hash) {
    return !!this.db.prepare("SELECT 1 FROM profile_receipts WHERE user_id=? AND digest=? LIMIT 1").get(this.user, hash);
  }
  restoreVerified(before, hash) {
    // A recognized old image is never reinterpreted as a manual edit.
    // Restore only the exact current receipt, never an arbitrary backup.
    const current = read(this.recoveryFile);
    if (current == null || digest(current) !== hash || read(this.file) !== before) invalid();
    atomicWritePrivateFile(this.file, current, this.options);
    if (read(this.file) !== current) invalid();
    this.count("recoveredFiles");
    return current;
  }
  checkpoint(revision, body) {
    const marker = JSON.stringify({ user: this.user, revision, digest: digest(body) });
    if (read(this.recoveryFile) !== body) atomicWritePrivateFile(this.recoveryFile, body, this.options);
    if (read(this.watermark) !== marker) atomicWritePrivateFile(this.watermark, marker, this.options);
  }
  load(metadata, body) {
    const blocks = splitEntries(body), entries = metadata.records.filter(active);
    if (entries.length !== blocks.length || new Set(entries.map(r => r.id)).size !== entries.length ||
      new Set(entries.map(r => r.entryId)).size !== entries.length) invalid();
    for (const [index, r] of entries.entries()) {
      const b = blocks[index];
      if (b.id !== r.entryId || sha256(b.content) !== r.hash) invalid();
      Object.assign(r, { content: b.content, startLine: b.startLine, endLine: b.endLine });
      if ((metadata.facetProtocol ?? 1) < FACET_PROTOCOL && r.labels.length) {
        r.labels = facetsFor(r.labels, r.content);
      }
    }
    // Derived keys are disposable. Restore them from the validated canonical
    // text on upgrades without changing occurrence or confirmation times.
    if (entries.some(r => r.time.version !== 3)) reconcile(metadata.records);
    this.recallTags = new Map(entries.map(r => [r.id, profileTags(r)]));
    this.records = metadata.records;
    this.migration = metadata.migration;
    this.text = body;
    this.templateLocale = metadata.templateLocale;
    this.digest = sha256(body);
    this.external = undefined;
    const previous = this.ineligible;
    this.ineligible = new Set();
    for (const r of entries) {
      const known = this.byId?.get(r.id);
      if (known?.hash === r.hash ? previous?.has(r.id) : !require("./profile-evidence.cjs").eligibleText(r.content)) this.ineligible.add(r.id);
    }
    this.terms = new Map(this.records.filter(active).map(r => [r.id, require("../memory-content").lexicalTerms(r.content)]));
    this.byId = new Map(this.records.map(r => [r.id, r]));
    this.byContent = new Map(this.records.map(r => [r.normalized, r]));
    this.normalizedText = new Map(this.records.filter(active).map(r => [r.id, require("../memory-content").normalizeContent(r.content)]));
    this.retiredSources = new Map();
    this.retiredExternal = new Set();
    this.retainedConversation = new Map();
    for (const r of this.records) if (!active(r)) for (const o of r.origins) {
      if (o.directHash) this.retiredExternal.add(o.directHash);
      if (!o.event) continue;
      if (!this.retiredSources.has(o.profileId)) this.retiredSources.set(o.profileId, new Set());
      this.retiredSources.get(o.profileId).add(o.event);
      if (r.removal === "memory_removed") {
        if (!this.retainedConversation.has(o.profileId)) this.retainedConversation.set(o.profileId, new Set());
        this.retainedConversation.get(o.profileId).add(o.event);
      }
    }
    this.stamp = this.fileStamp();
  }
  fileStamp() {
    const s = fs.lstatSync(this.file, { bigint: true });
    if (!s.isFile() || s.nlink !== 1n) invalid();
    return [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].join("/");
  }
  assertCurrent(revision = this.revision) {
    if (this.fenced || revision !== this.revision || this.external !== undefined) {
      this.count("staleView"); conflict();
    }
    if (this.fileStamp() !== this.stamp) {
      const body = read(this.file);
      if (body == null) invalid();
      if (sha256(body) !== this.digest) {
        if (this.wasCommitted(digest(body))) this.restoreVerified(body, this.digest);
        else this.edit(null, body, this.digest, true);
        conflict(); // The caller must acquire a new projection for the edited file.
      }
      this.stamp = this.fileStamp();
    }
  }
  backup(profileId, body) {
    const file = archivePath(this.directory, profileId, sha256(body));
    preparePrivateParent(file, this.options.trustedRoot);
    if (read(file) === null) atomicWritePrivateFile(file, body, this.options);
    if (read(file) !== body) invalid();
  }
  syncIndex(records = this.records) {
    // Facets and reservations can be regenerated from verified metadata.
    // Never serve a partial projection of either table on a failed rebuild.
    this.db.exec("SAVEPOINT profile_derivatives");
    try {
      this.rebuild(records);
      this.db.exec("RELEASE profile_derivatives");
      this.indexLag = false;
    } catch {
      this.db.exec("ROLLBACK TO profile_derivatives; RELEASE profile_derivatives");
      this.indexLag = true;
      this.count("indexFailures");
    }
  }
  rebuild(records = this.records) {
    const user = this.user;
    this.db.prepare("DELETE FROM profile_facet_index WHERE user_id=?").run(user);
    this.db.prepare("DELETE FROM profile_recall_index WHERE user_id=?").run(user);
    const tag = this.db.prepare("INSERT INTO profile_recall_index VALUES(?,?,?,?,?)");
    const facet = this.db.prepare("INSERT OR IGNORE INTO profile_facet_index VALUES(?,?,?,?,?,?,?)");
    const add = this.db.prepare("INSERT OR IGNORE INTO profile_queue VALUES(?,?,?,?,?,'pending',?,0,NULL,0)");
    const remove = this.db.prepare("DELETE FROM profile_queue WHERE user_id=? AND id=? AND revision=? AND segment=? AND protocol=?");
    const pending = new Set();
    for (const r of records) if (active(r)) {
      const { importance, projectKey } = profileTags(r);
      tag.run(user, r.id, r.revision, importance, projectKey);
      for (const segment of r.segments) {
        const labels = r.labels.filter(x => x.span[0] >= segment.start && x.span[1] <= segment.end);
        for (const label of labels) facet.run(user, r.id, r.revision, segment.id, label.facet, ...label.span);
        if (labels.length || r.insufficient.includes(segment.id)) continue;
        pending.add(JSON.stringify([r.id, r.revision, segment.id, FACET_PROTOCOL]));
        add.run(user, r.id, r.revision, segment.id, FACET_PROTOCOL, r.createdAt);
      }
    }
    for (const row of this.db.prepare("SELECT id,revision,segment,protocol FROM profile_queue WHERE user_id=?").all(user)) {
      const key = [row.id, row.revision, row.segment, row.protocol];
      if (!pending.has(JSON.stringify(key))) remove.run(user, ...key);
    }
  }
  // Reserve the entire user revision in SQLite before touching a file. On
  // restart either exact preimage or exact postimage is safe to roll forward.
  commit(records, { actor, reason, operation = randomUUID(), before = this.digest, migration = this.migration, check, retire = [],
    templateLocale = this.templateLocale ?? null }) {
    if (this.fenced) conflict();
    if (new Set(records.map(r => r.id)).size !== records.length) invalid();
    reconcile(records);
    const body = render(records, templateLocale);
    if (Buffer.byteLength(body) > MAX_BYTES) invalid();
    const metadata = { migration, templateLocale, facetProtocol: FACET_PROTOCOL, records: records.map(({ content, startLine, endLine, ...record }) => record) };
    const plan = { user: this.user, revision: this.revision + 1, operation, actor, reason, before, body, metadata, retire, at: this.memory.now() };
    const encoded = JSON.stringify(plan);
    check?.();
    if (digest(read(this.file)) !== before) conflict();
    this.database.transact(() => {
      if (this.db.prepare("SELECT 1 FROM profile_receipts WHERE user_id=? AND operation=?").get(this.user, operation)) conflict();
      const changed = this.db.prepare("UPDATE profile_owner SET pending=? WHERE user_id=? AND revision=? AND pending IS NULL")
        .run(encoded, this.user, this.revision);
      if (!changed.changes) conflict();
    });
    this.fenced = true;
    this.finish(plan);
    this.revision = plan.revision;
    this.load(metadata, body);
    this.fenced = false;
  }
  finish(plan) {
    if (plan.user !== this.user || !Number.isSafeInteger(plan.revision)) invalid();
    const options = plan.reason === "document-template"
      ? { ...this.options, expectedIdentity: fs.lstatSync(this.file) } : this.options;
    const after = sha256(plan.body), current = digest(read(this.file));
    if (current !== after) {
      if (current !== plan.before) conflict();
      atomicWritePrivateFile(this.file, plan.body, options);
    }
    if (digest(read(this.file)) !== after) invalid();
    for (const source of plan.retire) {
      const file = path.join(this.memory.store.workspace(source.profileId), "USER.md");
      const expectedIdentity = fs.lstatSync(file);
      const body = read(file);
      if (body === RETIRED_USER) continue;
      if (digest(body) !== source.digest) conflict();
      this.backup(source.profileId, body);
      atomicWritePrivateFile(file, RETIRED_USER, { ...this.options, expectedIdentity });
      this.memory.store.snapshots.delete(source.profileId);
    }
    this.database.transact(() => {
      const result = this.db.prepare("UPDATE profile_owner SET revision=?,digest=?,metadata=?,pending=NULL WHERE user_id=? AND revision=? AND pending=?")
        .run(plan.revision, after, JSON.stringify(plan.metadata), this.user, plan.revision - 1, JSON.stringify(plan));
      if (!result.changes) conflict();
      this.db.prepare("INSERT INTO profile_receipts VALUES(?,?,?,?,?,?,?)")
        .run(this.user, plan.operation, plan.revision, plan.actor, plan.reason, after, plan.at);
      // Ranking uses the verified text, which is never stored in the ledger.
      const blocks = new Map(splitEntries(plan.body).map(b => [b.id, b.content]));
      this.syncIndex(plan.metadata.records.map(r => active(r) ? { ...r, content: blocks.get(r.entryId) } : r));
      // Existing session, provider, tool and read-view proofs all carry
      // these owner revisions. A change invalidates every participant.
      this.db.exec("UPDATE memory_file_profiles SET revision=revision+1; UPDATE memory_file_invalidation SET revision=(SELECT revision FROM memory_file_profiles p WHERE p.profile_id=memory_file_invalidation.profile_id)");
    });
    this.checkpoint(plan.revision, plan.body);
  }
}
module.exports = { ProfileLedger, active, conflict, invalid, segments, read, watermarkPath, recoverUserRetirement };
