"use strict";

const crypto = require("node:crypto");
const { at, digest, fail, fields } = require("./condition-watch-protocol");
const { mailId } = require("./composio-gmail-watch");
const { serviceError } = require("./security");
const plan = require("./follow-up-sequence");
const { validSequenceRow } = require("./follow-up-protocol");
const { validRuntimeModelSelection } = require("./runtime-model-selection");
const { watchNoticeEventId } = require("./notice-delivery-controller");
const archive = require("./tracking-usage-archive");
const { retryableDraft } = require("./tracking-execution");
const { FollowUpEvents } = require("./follow-up-events");

const DAY = 86_400_000;
const RETAIN = 30 * DAY;
const END = ["completed", "canceled", "failed"];
const READY = ["waiting", "needs_attention", "awaiting_user"];
const WORKING = ["checking", "processing"];
const STATES = [...END, ...READY, ...WORKING, "setup", "paused", "executing"];
const ACTIVE = "state NOT IN ('completed','canceled','failed')";
const DUE = "state IN ('waiting','needs_attention','awaiting_user') AND next_at IS NOT NULL";
const OUTGOING =
  "delivery_at IS NOT NULL AND state NOT IN ('paused','canceled','checking','processing','executing')";
const DELIVERABLE =
  OUTGOING +
  " AND json_extract(data,'$.reason') IS NOT 'deferred'" +
  " AND (state='awaiting_user' OR json_extract(data,'$.outbox.kind') IS NOT 'draft')";
const TABLES = [
  "follow_ups",
  "follow_up_events",
  "follow_up_steps",
  "follow_up_actions",
  "follow_up_outbox",
  "follow_up_operations",
];
const SYSTEM_REASONS = new Set([
  "notifications_disabled",
  "foreground",
  "quiet_hours",
  "duplicate_fact",
  "coordination_shadow",
  "source_or_monitor_changed",
  "invalid_category",
  "chat_recovered",
]);

// The current draft, action and outbox live on the row for atomic compare-and-swap.
// Receipts outlive those snapshots. Never copy a draft or mail body to an audit table.
const SCHEMA = `
CREATE TABLE follow_ups(
  id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, state TEXT NOT NULL, next_at INTEGER, delivery_at INTEGER,
  data TEXT NOT NULL CHECK(json_valid(data)),
  CHECK(id IS json_extract(data,'$.id') AND profile_id IS json_extract(data,'$.target.profileId')
    AND state IS json_extract(data,'$.state') AND next_at IS json_extract(data,'$.nextDueAt')
    AND delivery_at IS CASE WHEN json_extract(data,'$.outbox.state')='pending'
      THEN coalesce(json_extract(data,'$.outbox.nextAt'),json_extract(data,'$.outbox.createdAt')) END)
);
CREATE INDEX follow_ups_profile ON follow_ups(profile_id,id);
CREATE INDEX follow_ups_due ON follow_ups(next_at,id) WHERE ${DUE};
CREATE INDEX follow_ups_delivery ON follow_ups(delivery_at,id) WHERE ${OUTGOING};
CREATE TABLE follow_up_operations(
  id TEXT PRIMARY KEY, follow_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE,
  fingerprint TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX follow_up_operations_age ON follow_up_operations(created_at);
CREATE INDEX follow_up_operations_owner ON follow_up_operations(follow_id);
CREATE TABLE follow_up_events(
  follow_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE, epoch INTEGER NOT NULL,
  event_key TEXT NOT NULL, received_at INTEGER NOT NULL, step_id TEXT,
  PRIMARY KEY(follow_id,epoch,event_key)
) WITHOUT ROWID;
CREATE INDEX follow_up_events_pending ON follow_up_events(follow_id,epoch) WHERE step_id IS NULL;
CREATE INDEX follow_up_events_age ON follow_up_events(follow_id,received_at DESC);
CREATE TABLE follow_up_steps(
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, follow_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL, version INTEGER NOT NULL, kind TEXT NOT NULL, started_at INTEGER NOT NULL,
  finished_at INTEGER, outcome TEXT, reason TEXT
);
CREATE UNIQUE INDEX follow_up_steps_active ON follow_up_steps(follow_id) WHERE finished_at IS NULL;
CREATE INDEX follow_up_steps_history ON follow_up_steps(follow_id,seq DESC);
CREATE TABLE follow_up_actions(
  follow_id TEXT PRIMARY KEY REFERENCES follow_ups(id) ON DELETE CASCADE,
  id TEXT NOT NULL UNIQUE, version INTEGER NOT NULL, draft_version INTEGER NOT NULL, digest TEXT NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('submitting','uncertain','sent')), submitted_at INTEGER NOT NULL
);
CREATE TABLE follow_up_outbox(
  id TEXT PRIMARY KEY, follow_id TEXT NOT NULL REFERENCES follow_ups(id) ON DELETE CASCADE,
  event_id TEXT, published_at INTEGER NOT NULL
);
CREATE INDEX follow_up_outbox_owner ON follow_up_outbox(follow_id);
PRAGMA user_version=6;`;

function oldFingerprint(db) {
  const hash = crypto.createHash("sha256");
  for (const table of [
    "watches",
    "checks",
    "events",
    "operations",
    "review_attempts",
    "composio_receipts",
    "watch_setups",
  ]) {
    let count = 0;
    for (const row of db.prepare(`SELECT * FROM ${table}`).iterate()) {
      hash.update(JSON.stringify(row));
      count++;
    }
    hash.update(table + count);
  }
  return hash.digest("hex");
}

// Called only inside the existing writer's BEGIN IMMEDIATE transaction.
function migrateFollowUps(db) {
  const before = oldFingerprint(db);
  db.exec(SCHEMA);
  if (
    before !== oldFingerprint(db) ||
    db.prepare("PRAGMA quick_check").get().quick_check !== "ok" ||
    db.prepare("PRAGMA foreign_key_check").get()
  )
    fail("WATCH_UNAVAILABLE");
}

const parse = (row) => (row ? JSON.parse(row.data) : null);
const positive = (value) => Number.isSafeInteger(value) && value > 0;
const text = (value) => typeof value === "string" && value.length > 0;
const object = (value) => value && typeof value === "object" && !Array.isArray(value);
const submitted = (row) => ["submitting", "sent", "uncertain"].includes(row.action?.state);
const deferred = (row) => row.state === "waiting" && row.reason === "deferred";
const conflict = () => {
  throw serviceError("REVISION_CONFLICT", "跟进已更新，请刷新后再操作");
};
const stale = () => {
  throw serviceError("APPROVAL_STALE", "此确认已失效，请重新核对");
};

function validate(row) {
  const { id, target, state, draft, action, outbox } = row;
  const group = target?.kind === "group" && plan.isSequence(row);
  if (
    !/^follow-[a-f0-9]{64}$/u.test(id) ||
    (!group && target?.kind !== "chat") ||
    ![target.profileId, target.messageId].every(text) ||
    (group
      ? ![target.ownerScope, target.groupId, target.memberId].every(text) ||
        !Array.isArray(target.sourceMessageIds) ||
        !target.sourceMessageIds.length ||
        target.sourceMessageIds.length > 32 ||
        !target.sourceMessageIds.every(text) ||
        Object.keys(target).some(
          (k) =>
            ![
              "kind",
              "profileId",
              "messageId",
              "sourceMessageIds",
              "ownerScope",
              "groupId",
              "memberId",
            ].includes(k),
        )
      : ![target.sessionKey, target.sessionId].every(text)) ||
    ((plan.isSequence(row) ||
      row.sequence != null ||
      row.definition?.source?.kind === "sequence") &&
      !validSequenceRow(row)) ||
    !object(row.definition) ||
    !object(row.followUp) ||
    !STATES.includes(state) ||
    (row.modelSelection != null && (group || !validRuntimeModelSelection(row.modelSelection))) ||
    ![row.epoch, row.version, row.revision].every(positive) ||
    !at(row.createdAt) ||
    !at(row.updatedAt) ||
    (row.nextDueAt !== null && !at(row.nextDueAt)) ||
    (row.reason === "deferred" &&
      (!deferred(row) ||
        row.force !== true ||
        !at(row.nextDueAt) ||
        !at(row.followUp.deadlineAt) ||
        row.nextDueAt > row.followUp.deadlineAt)) ||
    WORKING.includes(state) !== text(row.stepId) ||
    (draft != null &&
      (!positive(draft.version) ||
        !text(draft.sealed) ||
        !text(draft.digest) ||
        !at(draft.updatedAt) ||
        Object.keys(draft).some(
          (key) => !["version", "sealed", "digest", "updatedAt"].includes(key),
        ))) ||
    (action != null &&
      (!text(action.id) ||
        !["preview", "submitting", "sent", "uncertain"].includes(action.state) ||
        ["body", "text", "content"].some((key) => Object.hasOwn(action, key)))) ||
    (state === "executing") !== (action?.state === "submitting") ||
    (outbox != null &&
      (!text(outbox.id) ||
        !text(outbox.text) ||
        !at(outbox.createdAt) ||
        !["pending", "published", "blocked"].includes(outbox.state) ||
        (outbox.nextAt != null && !at(outbox.nextAt))))
  )
    fail("WATCH_INVALID");
}

class FollowUpStore {
  constructor({ database, write, now, reviewLimits, transition, markResume }) {
    this.transition = transition;
    this.markResume = markResume;
    this.database = database;
    this.events = new FollowUpEvents({ database });
    this.write = write;
    this.now = now;
    this.reviewLimits = reviewLimits;
  }

  get db() {
    return this.database();
  }

  verify(db) {
    for (const table of TABLES) db.prepare(`SELECT * FROM ${table} LIMIT 0`).all();
    for (const row of db
      .prepare(`SELECT data FROM follow_ups WHERE ${ACTIVE} OR delivery_at IS NOT NULL`)
      .iterate()) {
      validate(parse(row));
    }
  }

  get(id) {
    return parse(this.db.prepare("SELECT data FROM follow_ups WHERE id=?").get(id));
  }

  activationForMessage(profileId, sessionId, messageId) {
    // Only the activation transaction is evidence. A preview, tool trace or
    // another follow-up in this conversation cannot confirm this message.
    const rows = this.db
      .prepare(`SELECT f.data FROM follow_ups f
      JOIN follow_up_operations o ON o.follow_id=f.id AND o.id='activate:'||f.id
      WHERE f.profile_id=? AND json_extract(f.data,'$.target.sessionId')=?
        AND json_extract(f.data,'$.target.messageId')=? LIMIT 2`)
      .all(profileId, sessionId, messageId);
    return rows.length === 1 ? parse(rows[0]) : null;
  }

  publishedNotice(noticeId) {
    const receipt = this.db
      .prepare("SELECT follow_id,event_id FROM follow_up_outbox WHERE id=?")
      .get(noticeId);
    return receipt && { row: this.get(receipt.follow_id), messageId: receipt.event_id };
  }

  // An optional result, never an instruction to retry. Keep the original v6
  // outbox layout readable by previous writers. A missing result is unknown,
  // including when the process exits after show() but before this transaction.
  recordSystemNotice(followId, noticeId, eventId, result) {
    let state = "needs_verification",
      reason = "submission_unknown";
    if (result?.state === "submitted") {
      state = "submitted";
      reason = null;
    } else if (result?.state === "suppressed") {
      state = "suppressed";
      reason = SYSTEM_REASONS.has(result.reason) ? result.reason : "other";
    } else if (result?.state === "failed") {
      state = "failed";
      reason = result.reason === "notification_host_unavailable" ? result.reason : "not_submitted";
    }
    return this.write(() => {
      const db = this.db;
      // A profile may have been removed while the OS was being queried.
      if (
        !db
          .prepare("SELECT 1 FROM follow_up_outbox WHERE id=? AND follow_id=? AND event_id=?")
          .get(noticeId, followId, eventId)
      )
        return false;
      db.exec(`CREATE TABLE IF NOT EXISTS follow_up_system_notices(
        notice_id TEXT PRIMARY KEY REFERENCES follow_up_outbox(id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK(state IN ('submitted','suppressed','failed','needs_verification')),
        reason TEXT, recorded_at INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS follow_up_system_age ON follow_up_system_notices(recorded_at)`);
      const now = this.now();
      const saved = db
        .prepare(`INSERT INTO follow_up_system_notices(notice_id,state,reason,recorded_at)
        VALUES(?,?,?,?) ON CONFLICT(notice_id) DO NOTHING`)
        .run(noticeId, state, reason, now);
      db.prepare("DELETE FROM follow_up_system_notices WHERE recorded_at<?").run(now - RETAIN);
      db.prepare(`DELETE FROM follow_up_system_notices WHERE notice_id IN (
        SELECT n.notice_id FROM follow_up_outbox o JOIN follow_up_system_notices n ON n.notice_id=o.id
        WHERE o.follow_id=? ORDER BY n.recorded_at DESC,o.rowid DESC LIMIT -1 OFFSET 2000)`).run(
        followId,
      );
      return saved.changes === 1;
    });
  }

  list({ profileId, scope, state, cursor, limit, activeOnly } = {}) {
    const where = ["id>?"];
    const values = [cursor ?? ""];
    if (profileId != null) {
      where.push("profile_id=?");
      values.push(profileId);
    }
    if (state != null) {
      where.push("state=?");
      values.push(state);
    }
    if (activeOnly) where.push(ACTIVE);
    if (scope?.kind === "group") {
      where.push(`profile_id=? AND json_extract(data,'$.target.kind')='group' AND json_extract(data,'$.target.ownerScope')=?
        AND json_extract(data,'$.target.groupId')=? AND json_extract(data,'$.target.memberId')=?`);
      values.push(scope.profileId, scope.ownerScope, scope.groupId, scope.memberId);
    } else if (scope) {
      where.push(
        "profile_id=? AND json_extract(data,'$.target.sessionKey')=? AND json_extract(data,'$.target.sessionId')=?",
      );
      values.push(scope.profileId, scope.sessionKey, scope.sessionId);
    }
    return this.db
      .prepare(`SELECT data FROM follow_ups WHERE ${where.join(" AND ")} ORDER BY id LIMIT ?`)
      .all(...values, limit ?? -1)
      .map(parse);
  }

  #candidates(now, limit, afterProfile, delivery) {
    const time = delivery ? "delivery_at" : "next_at";
    // Rank before LIMIT so a single busy profile cannot hide other agents.
    // Only load the full (potentially large) records for the selected ids.
    const where = delivery ? `${DELIVERABLE} AND NOT (${DUE} AND next_at<=?)` : DUE;
    return this.db
      .prepare(`WITH ranked AS (
      SELECT id, profile_id, row_number() OVER (PARTITION BY profile_id ORDER BY ${time},id) AS turn
      FROM follow_ups WHERE ${where} AND ${time}<=?
    ) SELECT f.data FROM ranked r JOIN follow_ups f ON f.id=r.id
      ORDER BY r.turn, r.profile_id<=?, r.profile_id LIMIT ?`)
      .all(...(delivery ? [now] : []), now, afterProfile, Math.min(16, Math.max(0, limit)))
      .map(parse);
  }

  due(now, limit = 16, afterProfile = "") {
    return this.#candidates(now, limit, afterProfile, false);
  }

  outgoing(now, limit = 16, afterProfile = "") {
    return this.#candidates(now, limit, afterProfile, true);
  }

  nextWake() {
    return this.db
      .prepare(`SELECT min(due) AS at FROM (SELECT min(next_at) AS due FROM follow_ups WHERE ${DUE}
      UNION ALL SELECT min(delivery_at) FROM follow_ups WHERE ${DELIVERABLE})`)
      .get().at;
  }

  history(id, { cursor, limit = 10 } = {}) {
    const rows = this.db
      .prepare(`SELECT s.seq, s.id, s.epoch, s.version, s.kind, s.started_at AS startedAt,
      s.finished_at AS finishedAt, s.outcome, s.reason, r.input_tokens AS inputTokens, r.output_tokens AS outputTokens
      FROM follow_up_steps s LEFT JOIN review_attempts r ON r.operation_id=s.id
      WHERE s.follow_id=? AND s.seq<? ORDER BY s.seq DESC LIMIT ?`)
      .all(id, cursor ?? Number.MAX_SAFE_INTEGER, limit + 1);
    return {
      steps: rows.slice(0, limit),
      nextCursor: rows.length > limit ? rows[limit - 1].seq : null,
    };
  }

  progress(row) {
    const current = this.get(row.id);
    if (!current || digest(current.target) !== digest(row.target)) fail("WATCH_NOT_FOUND");
    const now = this.now();
    const day = now - (now % DAY);
    // A successful check may hand off to a model. Retried reads can also
    // end in waiting, but carry a failure reason and aren't completed checks.
    const steps = this.db
      .prepare(`SELECT
      count(*) FILTER (WHERE kind='check' AND outcome IN ('processing','waiting','awaiting_user','completed')) AS checks,
      count(*) FILTER (WHERE kind='analysis' AND outcome='completed') AS analyses,
      count(*) FILTER (WHERE kind='draft' AND outcome='awaiting_user') AS drafts
      FROM follow_up_steps WHERE follow_id=? AND finished_at BETWEEN ? AND ?
        AND (reason IS NULL OR reason IN ('replied','late','unanswered'))`)
      .get(row.id, now - RETAIN, now);
    // Outbox ids are unique receipts. Count actual publications, never attempts.
    const notices = this.db
      .prepare(`SELECT count(*) AS notices, max(published_at) AS lastNoticeAt
      FROM follow_up_outbox WHERE follow_id=? AND published_at BETWEEN ? AND ?`)
      .get(row.id, now - RETAIN, now);
    const quota = this.db
      .prepare(`SELECT count(*) AS modelCallsToday FROM review_attempts
      WHERE watch_id=? AND profile_id=? AND started_at>=? AND started_at<?`)
      .get(row.id, current.target.profileId, day, day + DAY);
    return { ...steps, ...notices, ...quota, modelLimit: this.reviewLimits.perWatch };
  }

  #put(row) {
    validate(row);
    this.transition?.(this.get(row.id), row);
    const deliveryAt =
      row.outbox?.state === "pending" ? (row.outbox.nextAt ?? row.outbox.createdAt) : null;
    this.db
      .prepare(`INSERT INTO follow_ups(id,profile_id,state,next_at,delivery_at,data) VALUES(?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET state=excluded.state,next_at=excluded.next_at,delivery_at=excluded.delivery_at,data=excluded.data`)
      .run(row.id, row.target.profileId, row.state, row.nextDueAt, deliveryAt, JSON.stringify(row));
    return row;
  }

  replay(operationId, id, input) {
    const prior = this.db
      .prepare("SELECT follow_id,fingerprint FROM follow_up_operations WHERE id=?")
      .get(operationId);
    if (!prior) return null;
    if (prior.follow_id !== id || prior.fingerprint !== digest(input)) {
      throw serviceError("FOLLOW_UP_OPERATION_CONFLICT", "重复操作的内容与原请求不同");
    }
    return this.get(id);
  }

  #operation(operationId, id, input, apply, oneShot = false) {
    return this.write(() => {
      if (operationId == null) return apply();
      if (!text(operationId) || operationId.length > 512) fail("WATCH_INVALID");
      const existing = this.replay(operationId, id, input);
      if (existing) {
        if (oneShot) stale();
        return existing;
      }
      const now = this.now();
      this.db.prepare("DELETE FROM follow_up_operations WHERE created_at<?").run(now - RETAIN);
      if (this.db.prepare("SELECT count(*) AS n FROM follow_up_operations").get().n >= 32768)
        fail("WATCH_CAPACITY");
      const result = apply();
      this.db
        .prepare("INSERT INTO follow_up_operations VALUES(?,?,?,?)")
        .run(operationId, id, digest(input), now);
      return result;
    });
  }

  create(record, operationId, input = record, completeSetup = null) {
    return this.#operation(operationId, record.id, input, () => {
      if (this.get(record.id)) conflict();
      if (
        !["setup", "waiting", "needs_attention"].includes(record.state) ||
        record.action ||
        record.draft
      )
        fail("WATCH_INVALID");
      const capacity = this.db
        .prepare(`SELECT count(*) AS n, count(CASE WHEN profile_id=? THEN 1 END) AS owned
        FROM follow_ups WHERE ${ACTIVE}`)
        .get(record.target.profileId);
      if (capacity.n >= 128 || capacity.owned >= 100) fail("WATCH_CAPACITY");
      const now = this.now();
      const created = this.#put({
        revision: 1,
        epoch: 1,
        version: 1,
        createdAt: now,
        updatedAt: now,
        nextDueAt: null,
        reason: null,
        ...record,
        stepId: null,
      });
      completeSetup?.(record.id);
      return created;
    });
  }

  sequenceWatermark() {
    return this.db.prepare("SELECT coalesce(max(seq),0) AS seq FROM events").get().seq;
  }

  // The original publication transaction also advances the dependent plan.
  // No delayed scan of chat history, synthetic timer event or receipt replay
  // may claim a step. A change of source generation requires a fresh binding.
  updateSequencesInTransaction(source, notice = null, now = this.now()) {
    if (plan.isSequence(source)) return;
    if ((this.db.isTransaction ?? this.db.inTransaction) === false) fail("WATCH_UNAVAILABLE");
    const sender = source.id.startsWith("watch-")
      ? source.id
      : "watch-" + digest(["follow-up", source.id]);
    if (
      notice &&
      (!at(notice.createdAt) ||
        notice.epoch !== source.epoch ||
        (source.target.kind === "group"
          ? !notice.proof || !text(notice.eventId)
          : notice.eventId !== watchNoticeEventId(sender, notice.id)))
    )
      return;
    const rows = this.db
      .prepare(`SELECT data FROM follow_ups WHERE profile_id=? AND state='waiting'
      AND json_extract(data,'$.followUp.kind')='sequence'`)
      .all(source.target.profileId);
    for (const record of rows) {
      const row = parse(record);
      if (
        !plan.sameConversation(row.target, source.target) ||
        !row.sequence.steps.some(
          (s) =>
            s.completedAt === null && plan.sources(s).some((item) => item.watchId === source.id),
        )
      )
        continue;
      const change = notice
        ? plan.advance(row, now, { ...notice, watchId: source.id })
        : {
            state: "needs_attention",
            epoch: row.epoch + 1,
            nextDueAt: null,
            reason: "WATCH_SOURCE_DENIED",
            outbox: null,
          };
      if (change) this.#put({ ...row, ...change, revision: row.revision + 1, updatedAt: now });
    }
  }

  // Push is a hint to re-read the bound thread from its durable checkpoint.
  // Keep revision unchanged so a hint cannot strand an in-flight step. A full
  // queue already guarantees another pass, without advancing the checkpoint.
  signal(id, epoch, eventKey, now = this.now(), { recovery = false } = {}) {
    return this.write(() => {
      const row = this.get(id);
      if (
        !row ||
        plan.isSequence(row) ||
        row.epoch !== epoch ||
        ![...READY, ...WORKING].includes(row.state) ||
        submitted(row)
      )
        return false;
      if (!text(eventKey) || !at(now)) fail("WATCH_INVALID");
      const { added, backlog } = this.events.signal(row, eventKey, now);
      if (recovery && (added || backlog)) this.markResume?.(row);
      if (backlog && !row.backlog) this.#put({ ...row, backlog: true });
      if (!added) return false;
      if (!row.stepId && !deferred(row))
        this.#put({ ...row, nextDueAt: Math.min(row.nextDueAt ?? now, now) });
      return true;
    });
  }

  hasPending(row) {
    return this.events.hasPending(row);
  }

  #trim(id, now) {
    this.events.trim(id, now);
    this.db
      .prepare(`DELETE FROM follow_up_steps WHERE follow_id=? AND finished_at IS NOT NULL
      AND (finished_at<? OR seq IN (SELECT seq FROM follow_up_steps WHERE follow_id=?
        AND finished_at IS NOT NULL ORDER BY seq DESC LIMIT -1 OFFSET 2000))`)
      .run(id, now - RETAIN, id);
    archive.prune(this.db, now, id);
  }

  #start(row, kind, now) {
    const id = "follow-step-" + crypto.randomUUID();
    this.db
      .prepare(`INSERT INTO follow_up_steps(id,follow_id,epoch,version,kind,started_at)
      VALUES(?,?,?,?,?,?)`)
      .run(id, row.id, row.epoch, row.version, kind, now);
    return id;
  }

  #finish(row, outcome, reason, now, usage = null) {
    const changed = this.db
      .prepare(`UPDATE follow_up_steps SET finished_at=?,outcome=?,reason=?
      WHERE id=? AND follow_id=? AND epoch=? AND version=? AND finished_at IS NULL`)
      .run(now, outcome, reason ?? null, row.stepId, row.id, row.epoch, row.version);
    if (!changed.changes) conflict();
    if (usage)
      this.db
        .prepare("UPDATE review_attempts SET input_tokens=?,output_tokens=? WHERE operation_id=?")
        .run(usage.inputTokens ?? null, usage.outputTokens ?? null, row.stepId);
    this.#trim(row.id, now);
  }

  claim(record, now = this.now()) {
    return this.write(() => {
      const row = this.get(record.id);
      if (
        !row ||
        plan.isSequence(row) ||
        record.revision !== row.revision ||
        record.epoch !== row.epoch ||
        !READY.includes(row.state) ||
        submitted(row)
      )
        return null;
      if (deferred(row) && (!at(now) || now < row.nextDueAt || this.now() < row.nextDueAt))
        return null;
      const stepId = this.#start(row, "check", now);
      this.events.claim(row, stepId);
      return this.#put({
        ...row,
        revision: row.revision + 1,
        state: "checking",
        stepId,
        resumeState: row.state,
        reason: deferred(row) ? null : row.reason,
        nextDueAt: null,
        updatedAt: now,
        backlog: false,
      });
    });
  }

  #current(record) {
    const row = this.get(record.id);
    if (!row) fail("WATCH_NOT_FOUND");
    if (
      row.revision !== record.revision ||
      row.epoch !== record.epoch ||
      row.version !== record.version ||
      row.stepId !== record.stepId
    )
      conflict();
    return row;
  }

  #reschedule(row, now, usage) {
    this.#finish(row, "interrupted", "new_signal", now, usage);
    return this.#put({
      ...row,
      state: row.resumeState ?? "waiting",
      stepId: null,
      resumeState: null,
      nextDueAt: now,
      revision: row.revision + 1,
      updatedAt: now,
    });
  }

  // Reservation and the "may already have submitted" marker commit before
  // invoking the model. The profile budget includes ordinary watch reviews.
  submitModel(record, kind = "review") {
    return this.write(() => {
      const row = this.#current(record);
      if (row.state !== "checking" || !["review", "analysis", "draft"].includes(kind))
        fail("WATCH_INVALID");
      const now = this.now();
      if (this.hasPending(row)) {
        this.#reschedule(row, now);
        return null;
      }
      const profile = row.target.profileId;
      const day = now - (now % DAY);
      const usage = this.db
        .prepare(`SELECT count(*) AS profile,count(CASE WHEN watch_id=? THEN 1 END) AS watch
        FROM review_attempts WHERE profile_id=? AND started_at>=? AND started_at<?`)
        .get(row.id, profile, day, day + DAY);
      if (
        usage.profile >= this.reviewLimits.perProfile ||
        usage.watch >= this.reviewLimits.perWatch
      )
        fail("WATCH_REVIEW_LIMITED");
      this.#finish(row, "processing", null, now);
      const stepId = this.#start(row, kind, now);
      this.db.prepare("DELETE FROM review_attempts WHERE started_at<?").run(now - RETAIN);
      this.db
        .prepare(
          "INSERT INTO review_attempts(operation_id,watch_id,profile_id,started_at) VALUES(?,?,?,?)",
        )
        .run(stepId, row.id, profile, now);
      return this.#put({
        ...row,
        revision: row.revision + 1,
        state: "processing",
        stepId,
        updatedAt: now,
      });
    });
  }

  // Record the POST evidence once while the action is still in flight. A crash
  // during the subsequent reads must recover it as uncertain, never runnable.
  acknowledgeSubmission(record, messageId, ack) {
    return this.write(() => {
      const row = this.#current(record);
      if (
        row.state !== "executing" ||
        row.action?.state !== "submitting" ||
        row.action.id !== record.action?.id ||
        row.action.messageId != null ||
        row.action.ack != null ||
        !mailId(messageId) ||
        messageId === row.source.messageId ||
        !fields(ack, ["bodyMac", "tag"]) ||
        !Object.values(ack).every(
          (value) => typeof value === "string" && /^[0-9a-f]{64}$/u.test(value),
        )
      )
        stale();
      const action = { ...row.action, messageId, ack: { bodyMac: ack.bodyMac, tag: ack.tag } };
      return this.#put({
        ...row,
        action,
        draft: null,
        revision: row.revision + 1,
        updatedAt: this.now(),
      });
    });
  }

  #action(row, next, operationId, now) {
    const action = next.action;
    if (action?.state === "submitting") {
      if (
        !operationId ||
        row.state !== "awaiting_user" ||
        row.action?.state !== "preview" ||
        row.action.id !== action.id ||
        row.epoch !== next.epoch ||
        !row.draft ||
        digest(row.draft) !== digest(next.draft) ||
        (row.action.expiresAt != null &&
          (!at(row.action.expiresAt) || row.action.expiresAt <= now)) ||
        this.hasPending(row) ||
        row.restored ||
        this.db
          .prepare("SELECT 1 FROM follow_up_actions WHERE follow_id=? OR id=?")
          .get(row.id, action.id)
      )
        stale();
      this.db
        .prepare("INSERT INTO follow_up_actions VALUES(?,?,?,?,?,?,?)")
        .run(
          row.id,
          action.id,
          row.version,
          row.draft.version,
          row.draft.digest,
          "submitting",
          now,
        );
    } else if (submitted(row)) {
      if (
        action?.id !== row.action.id ||
        !["sent", "uncertain"].includes(action.state) ||
        (row.action.ack &&
          (row.action.messageId !== action.messageId ||
            digest(row.action.ack) !== digest(action.ack ?? null))) ||
        (row.action.state === "sent" && action.state !== "sent")
      )
        stale();
      this.db
        .prepare("UPDATE follow_up_actions SET state=? WHERE follow_id=? AND id=?")
        .run(action.state, row.id, action.id);
    } else if (submitted(next)) stale();
  }

  // Cache wording before appending to the chat. No change to the task
  // revision or approval: this is part of the same outbox delivery.
  saveNoticeCopy(record, copy) {
    return this.write(() => {
      const row = this.#current(record);
      const { outbox } = row;
      if (
        !outbox ||
        outbox.state !== "pending" ||
        outbox.id !== record.outbox.id ||
        outbox.copy ||
        this.hasPending(row)
      )
        conflict();
      const { text, ...metadata } = copy;
      return this.#put({ ...row, outbox: { ...outbox, text, copy: metadata } });
    });
  }

  #receipt(row, next, now) {
    const box = next.outbox;
    if (
      !box ||
      (row.outbox?.id === box.id && row.outbox.state === "published" && box.state === "published")
    )
      return;
    const prior = this.db
      .prepare("SELECT follow_id,event_id FROM follow_up_outbox WHERE id=?")
      .get(box.id);
    if (prior) {
      if (prior.follow_id !== row.id) conflict();
      next.outbox = { ...box, state: "published", eventId: prior.event_id };
    } else if (box.state === "published") {
      if (row.outbox?.id !== box.id || row.outbox.state !== "pending") conflict();
      this.db
        .prepare("INSERT INTO follow_up_outbox VALUES(?,?,?,?)")
        .run(box.id, row.id, box.eventId ?? null, now);
    }
  }

  // A model edit is independent of the plan and its delivery. A normal
  // state transition can revoke a paused plan's epoch or discard its draft.
  setModel(record, modelSelection, operationId, input) {
    return this.#operation(operationId, record.id, input, () => {
      const row = this.#current(record);
      if (
        row.target.kind !== "chat" ||
        row.stepId ||
        submitted(row) ||
        END.includes(row.state) ||
        (modelSelection !== null && !validRuntimeModelSelection(modelSelection))
      )
        conflict();
      return this.#put({
        ...row,
        modelSelection,
        revision: row.revision + 1,
        updatedAt: this.now(),
      });
    });
  }

  patch(record, patch, operationId, input = { revision: record.revision, patch }) {
    return this.#operation(
      operationId,
      record.id,
      input,
      () => {
        const row = this.#current(record);
        const now = this.now();
        if (
          END.includes(row.state) &&
          (Object.keys(patch).some((key) => key !== "outbox") ||
            row.outbox?.state !== "pending" ||
            (patch.outbox && patch.outbox.id !== row.outbox.id))
        )
          conflict();
        const next = { ...row, ...patch, revision: row.revision + 1, updatedAt: now };
        delete next.incompleteCheck;
        if (
          next.id !== row.id ||
          digest(next.target) !== digest(row.target) ||
          next.createdAt !== row.createdAt ||
          next.stepId !== row.stepId ||
          next.epoch < row.epoch ||
          next.version < row.version ||
          (next.version !== row.version && next.epoch === row.epoch) ||
          next.restored !== row.restored ||
          (WORKING.includes(next.state) && next.state !== row.state)
        )
          conflict();
        const stop = ["paused", "canceled"].includes(next.state);
        if (stop && next.epoch === row.epoch) next.epoch++;
        const revoke = next.epoch !== row.epoch;
        if (patch.reason === "deferred") {
          const movedDeadline =
            deferred(row) &&
            revoke &&
            next.version === row.version + 1 &&
            next.nextDueAt === Math.min(row.nextDueAt, next.followUp.deadlineAt);
          if (
            row.state !== "waiting" ||
            next.nextDueAt <= now ||
            (!movedDeadline && (revoke || next.nextDueAt >= next.followUp.deadlineAt))
          )
            fail("WATCH_INVALID");
        } else if (
          deferred(row) &&
          (revoke || next.state !== "waiting") &&
          next.reason === "deferred"
        )
          next.reason = null;
        // A wake-up cannot authorize repeating a generation of unknown outcome.
        const manual =
          next.state === "needs_attention" && next.nextDueAt === null && !retryableDraft(next);
        if (row.stepId && next.state !== row.state) {
          if (!revoke && !manual && this.hasPending(row))
            return this.#reschedule(row, now, patch.usage);
          const outcome =
            row.state === "checking" && patch.incompleteCheck === true ? "more" : next.state;
          this.#finish(row, outcome, next.reason, now, patch.usage);
          if (outcome === "more") this.markResume?.(next);
          next.stepId = next.resumeState = null;
        }
        if (revoke || manual || END.includes(next.state)) {
          this.events.discard(row);
          next.draft = null;
          if (!submitted(next)) next.action = null;
          if (revoke) {
            next.outbox = null;
            if (row.action?.state === "submitting") {
              next.action = { ...row.action, state: "uncertain" };
              next.reason = "SEND_UNCERTAIN";
            }
          }
        }
        if (stop || END.includes(next.state) || next.state === "executing") next.nextDueAt = null;
        if (READY.includes(next.state) && !deferred(next) && this.hasPending(next))
          next.nextDueAt = Math.min(now, next.nextDueAt ?? now);
        this.#action(row, next, operationId, now);
        this.#receipt(row, next, now);
        if (!plan.isSequence(row)) {
          const reply =
            next.state === "completed" &&
            ["replied", "late"].includes(next.reason) &&
            next.fact?.messageId &&
            next.outbox?.kind === "reply";
          if (reply && next.outbox.state === "published" && row.outbox?.state === "pending") {
            // Reconciliation can publish a reply received during a plan's pause.
            // The verified Gmail timestamp, not delivery time, gates that reply.
            this.updateSequencesInTransaction(
              next,
              { ...next.outbox, epoch: next.epoch, createdAt: next.fact.receivedAt },
              now,
            );
          }
          if (
            revoke ||
            manual ||
            (END.includes(next.state) && !(reply && next.outbox.state === "pending"))
          )
            this.updateSequencesInTransaction(next, null, now);
        }
        return this.#put(next);
      },
      patch.action?.state === "submitting",
    );
  }

  #interrupt(row, now, pause, restore, withdraw = false) {
    const uncertain = ["submitting", "uncertain"].includes(row.action?.state);
    const next = {
      ...row,
      updatedAt: now,
      revision: row.revision + 1,
      stepId: null,
      resumeState: null,
      nextDueAt: null,
    };
    if (uncertain) {
      next.action = { ...row.action, state: "uncertain" };
      next.state = "needs_attention";
      next.reason = "SEND_UNCERTAIN";
      next.draft = null;
      if (row.action.state === "submitting") next.outbox = null;
    } else if (row.state === "processing") {
      next.state = "needs_attention";
      next.reason = "WATCH_REVIEW_UNCERTAIN";
      next.draft = null;
      next.outbox = null;
      this.events.discard(row);
    } else if (row.state === "checking") {
      next.state = row.resumeState ?? "waiting";
      next.nextDueAt = now;
      if (!pause) this.markResume?.(next);
    }
    if (pause) {
      next.epoch++;
      next.state = END.includes(row.state) ? row.state : "paused";
      if (!uncertain) next.reason = restore ? "authority_restored" : "paused";
      next.nextDueAt = null;
      next.binding = null;
      next.restoredScope = row.binding?.scope ?? row.restoredScope ?? null;
      next.draft = null;
      if (!submitted(next)) next.action = null;
      if (next.outbox?.state === "pending") next.outbox = null;
      if (withdraw && !uncertain && !END.includes(row.state)) {
        next.state = "canceled";
        next.reason = null;
      }
      if (restore) next.restored = true;
      this.events.discard(row);
    }
    if (row.stepId) this.#finish(row, "interrupted", next.reason ?? "service_restarted", now);
    this.#action(row, next, null, now);
    this.#put(next);
  }

  withdrawInTransaction(profileId, matches, now) {
    const ids = [];
    for (const record of this.db
      .prepare(
        `SELECT data FROM follow_ups WHERE profile_id=? AND (${ACTIVE} OR delivery_at IS NOT NULL)`,
      )
      .all(profileId)) {
      const row = parse(record);
      if (
        !matches(row.target) &&
        !row.sequence?.edits.some((messageId) => matches({ ...row.target, messageId }))
      )
        continue;
      if (row.reason === "SEND_UNCERTAIN" && row.state === "paused" && !row.binding) continue;
      this.#interrupt(row, now, true, false, true);
      ids.push(row.id);
    }
    for (const id of ids) this.updateSequencesInTransaction(this.get(id), null, now);
    return ids;
  }

  pauseProfileInTransaction(profileId) {
    const now = this.now();
    for (const row of this.db
      .prepare(
        `SELECT data FROM follow_ups WHERE profile_id=? AND (${ACTIVE} OR delivery_at IS NOT NULL)`,
      )
      .all(profileId))
      this.#interrupt(parse(row), now, true, false);
  }

  recoverInTransaction(restore, sequencesEnabled = true) {
    const now = this.now();
    if (!sequencesEnabled && !restore) {
      for (const record of this.db
        .prepare(`SELECT data FROM follow_ups WHERE json_extract(data,'$.followUp.kind')='sequence'
        AND (state IN ('waiting','needs_attention') OR delivery_at IS NOT NULL)`)
        .all()) {
        const row = parse(record);
        this.#put({
          ...row,
          epoch: row.epoch + 1,
          revision: row.revision + 1,
          updatedAt: now,
          outbox: null,
          state: END.includes(row.state) ? row.state : "paused",
          reason: "FOLLOW_UP_DISABLED",
          nextDueAt: null,
        });
      }
    }
    const filter = restore
      ? `${ACTIVE} OR delivery_at IS NOT NULL`
      : "state IN ('checking','processing','executing')";
    for (const row of this.db.prepare(`SELECT data FROM follow_ups WHERE ${filter}`).all()) {
      this.#interrupt(parse(row), now, restore, restore);
    }
    if (restore) this.db.exec("DELETE FROM follow_up_operations");
    this.db.prepare("DELETE FROM follow_up_steps WHERE finished_at<?").run(now - RETAIN);
    archive.prune(this.db, now);
    if (
      this.db
        .prepare(
          "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='follow_up_system_notices'",
        )
        .get()
    )
      this.db.prepare("DELETE FROM follow_up_system_notices WHERE recorded_at<?").run(now - RETAIN);
    this.events.trim(null, now);
  }
}

module.exports = { FollowUpStore, migrateFollowUps };
