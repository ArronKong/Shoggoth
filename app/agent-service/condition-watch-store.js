const path = require("node:path");
const { openDatabase, transaction } = require("./inspiration-database");
const { preparePrivateParent, fsyncPrivateParent } = require("./private-file");
const { acquirePrivateWriterLease } = require("./private-writer-lease");
const {
  fail,
  digest,
  normalizeDefinition,
  fields,
  isWatchId,
  at,
  watchUrl,
  isEventSource,
  validText,
  MESSAGES,
} = require("./condition-watch-protocol");

const { absenceReschedule, dailyRescheduleCheckpoint } = require("./tracking-reschedule");
const { dailyCutoff, aggregate } = require("./tracking-plan-digest");
const { ruleReceipt } = require("./tracking-execution");
const { isGmail } = require("./composio-gmail-watch");
const { FollowUpStore, migrateFollowUps } = require("./follow-up-store");
const { isInvestigation, LIMITS } = require("./follow-up-investigation");

const tracking = require("./tracking-tasks");
const { validRuntimeModelSelection } = require("./runtime-model-selection");
const archive = require("./tracking-usage-archive");

const WATCH_DB = "condition-watches.sqlite";
const WATCH_LOCK = "condition-watches.writer.lock";
const RETAIN_MS = 30 * 86_400_000;
const MAX_HISTORY = 2000;
const MAX_PENDING = 32;
const MAX_OPERATIONS = 32_768;
const DAY_MS = 86_400_000;
const REVIEW_LIMITS = Object.freeze({
  perWatch: 30,
  perProfile: 100,
  timeoutMs: 60_000,
  maxEvidenceBytes: 8192,
});
const REVIEW_RETRYABLE = ["review_failed", "review_uncertain"];
const PENDING_STATES =
  "'pending','writing','needs_verification','blocked','review_queued','reviewing','waiting_for_prior_hit','digest_report','digest_member'";
const PENDING = `(${PENDING_STATES})`;
const REVOCABLE = `(${PENDING_STATES},'review_failed','review_uncertain')`;
const REVIEW_SCHEMA = `
CREATE TABLE review_attempts(
  operation_id TEXT PRIMARY KEY, watch_id TEXT NOT NULL, profile_id TEXT NOT NULL,
  started_at INTEGER NOT NULL, input_tokens INTEGER, output_tokens INTEGER
);
CREATE INDEX review_attempts_day ON review_attempts(profile_id,started_at,watch_id);
CREATE INDEX review_attempts_age ON review_attempts(started_at);
PRAGMA user_version=2;`;
const PUSH_SCHEMA = `
CREATE TABLE composio_receipts(
  watch_id TEXT NOT NULL REFERENCES watches(id) ON DELETE CASCADE, event_key TEXT NOT NULL, occurred_at INTEGER NOT NULL,
  PRIMARY KEY(watch_id,event_key)
) WITHOUT ROWID;
CREATE INDEX composio_receipts_age ON composio_receipts(occurred_at);
PRAGMA user_version=3;`;
const SCHEMA = `
CREATE TABLE watches(
  id TEXT PRIMARY KEY, profile_id TEXT NOT NULL, destination_key TEXT NOT NULL, spec_key TEXT NOT NULL,
  state TEXT NOT NULL, next_at INTEGER, data TEXT NOT NULL CHECK(json_valid(data)),
  CHECK(id=json_extract(data,'$.id') AND state=json_extract(data,'$.state')
    AND profile_id=json_extract(data,'$.target.profileId') AND next_at IS json_extract(data,'$.nextDueAt'))
);
CREATE INDEX watches_due ON watches(state,next_at);
CREATE INDEX watches_scope ON watches(profile_id,destination_key,id);
CREATE INDEX watches_spec ON watches(destination_key,spec_key);
CREATE TABLE checks(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  watch_id TEXT NOT NULL REFERENCES watches(id) ON DELETE CASCADE, epoch INTEGER NOT NULL,
  slot_at INTEGER, created_at INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)),
  UNIQUE(watch_id,epoch,slot_at),
  CHECK(id=json_extract(data,'$.id') AND watch_id=json_extract(data,'$.watchId')
    AND epoch=json_extract(data,'$.epoch') AND state=json_extract(data,'$.outcome'))
);
CREATE UNIQUE INDEX checks_inflight ON checks(watch_id) WHERE state='reading';
CREATE INDEX checks_history ON checks(watch_id,seq DESC);
CREATE TABLE events(
  seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
  watch_id TEXT NOT NULL REFERENCES watches(id) ON DELETE CASCADE, created_at INTEGER NOT NULL,
  state TEXT NOT NULL, next_at INTEGER, data TEXT NOT NULL CHECK(json_valid(data)),
  CHECK(id=json_extract(data,'$.id') AND watch_id=json_extract(data,'$.watchId')
    AND state=json_extract(data,'$.state') AND next_at IS json_extract(data,'$.nextAt'))
);
CREATE INDEX events_due ON events(state,next_at);
CREATE INDEX events_history ON events(watch_id,seq DESC);
CREATE TABLE operations(id TEXT PRIMARY KEY, watch_id TEXT NOT NULL, fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)));
CREATE INDEX operations_age ON operations(created_at);
CREATE INDEX operations_watch ON operations(watch_id);
${REVIEW_SCHEMA}`;

const parse = (row) => (row ? JSON.parse(row.data) : null);
function destinationKey(target) {
  return digest(
    target.kind === "group"
      ? [target.kind, target.ownerScope, target.groupId, target.memberId, target.profileId]
      : [target.kind, target.profileId, target.sessionKey],
  );
}
function definitionKey(definition) {
  const { name, intervalMs, ...condition } = definition;
  return digest(condition);
}

function resetPending(checkpoint) {
  return {
    ...checkpoint,
    pending: null,
    validator: null,
    ...(checkpoint.additional && {
      additional: { ...checkpoint.additional, pending: null, validator: null },
    }),
  };
}

function bindingMatchesPage(binding, page) {
  return !!binding?.url && binding.url === page.url;
}

function validBinding(definition, binding) {
  if (binding === null) return true;
  if (isEventSource(definition.source))
    return (
      fields(binding, [
        "scope",
        "accountId",
        "userId",
        "triggerId",
        ...(definition.source.kind === "connector_event" ? ["provider", "mode"] : []),
      ]) &&
      (definition.source.kind !== "connector_event" ||
        (validText(binding.provider, 60) &&
          ["webhook", "long_poll", "event_stream"].includes(binding.mode))) &&
      /^[a-f0-9]{64}$/u.test(binding.scope) &&
      [binding.accountId, binding.userId, binding.triggerId].every((value) => validText(value, 200))
    );
  const localKey = ["log_file", "heartbeat_file", "workspace_file"].includes(definition.source.kind)
    ? "parent"
    : definition.source.kind === "directory"
      ? "directory"
      : null;
  if (localKey)
    return (
      fields(binding, [
        "workspace",
        localKey,
        ...(definition.diagnosticLog ? ["diagnosticIdentity"] : []),
      ]) &&
      (!definition.diagnosticLog ||
        (typeof binding.diagnosticIdentity === "string" &&
          /^[a-f0-9]{64}$/u.test(binding.diagnosticIdentity))) &&
      [binding.workspace, binding[localKey]].every(
        (identity) =>
          Array.isArray(identity) &&
          identity.length === 2 &&
          identity.every((part) => typeof part === "string" && /^\d+$/u.test(part)),
      )
    );
  if (definition.source.comparePath)
    return (
      fields(binding, ["url", "document"]) &&
      binding.url === require("./follow-up-github").pullUrl(definition.source) &&
      !!binding.document &&
      validBinding({ source: { kind: "workspace_file" } }, binding.document)
    );
  if (definition.source.kind === "github_activity")
    return (
      fields(binding, ["url", "repoId"]) &&
      Number.isSafeInteger(binding.repoId) &&
      binding.repoId > 0 &&
      binding.url === require("./tracking-github-activity").activityUrl(definition.source)
    );
  if (!fields(binding, ["url"]) || typeof binding.url !== "string") return false;
  if (definition.source.kind === "github_pr")
    return binding.url === require("./follow-up-github").pullUrl(definition.source);
  return watchUrl(binding.url).origin === watchUrl(definition.source.url).origin;
}

function validLogCursor(cursor) {
  return (
    fields(cursor, ["file", "offset", "anchor", "discard"]) &&
    Array.isArray(cursor.file) &&
    cursor.file.length === 3 &&
    cursor.file.every((part) => typeof part === "string" && /^-?\d+$/u.test(part)) &&
    Number.isSafeInteger(cursor.offset) &&
    cursor.offset >= 0 &&
    /^[a-f0-9]{64}$/u.test(cursor.anchor) &&
    typeof cursor.discard === "boolean"
  );
}

function nextSlot(watch, now) {
  if (isEventSource(watch.definition.source)) return watch.definition.deadlineAt;
  // While the due read is in flight, reserve a fresh slot for recovery.
  if (watch.definition.source.kind === "github_activity")
    return Math.max(now + 60_000, watch.definition.predicate.at);
  const interval = watch.definition.intervalMs;
  const nextAt =
    now < watch.anchorAt ? watch.anchorAt : now + interval - ((now - watch.anchorAt) % interval);
  return Math.min(nextAt, watch.definition.deadlineAt ?? Infinity);
}

function verifyWatchRows(db) {
  for (const row of db.prepare("SELECT * FROM watches LIMIT 129").all()) {
    const watch = parse(row);
    const { target, definition } = watch;
    const group = target?.kind === "group";
    const scopeFields = group
      ? ["kind", "profileId", "ownerScope", "groupId", "memberId", "messageId"]
      : ["kind", "profileId", "sessionKey", "sessionId", "messageId"];
    if (group && definition.source.compareHistory) scopeFields.push("groupProof");
    if (
      !isWatchId(watch.id) ||
      !fields(target, scopeFields, ["sourceMessageIds", "updateMessageId"]) ||
      !["group", "chat"].includes(target.kind) ||
      (watch.modelSelection != null &&
        (group || !validRuntimeModelSelection(watch.modelSelection))) ||
      (definition.additionalPage &&
        (group ||
          !target.updateMessageId ||
          !target.sourceMessageIds?.length ||
          bindingMatchesPage(watch.binding, definition.additionalPage))) ||
      (group && definition.source.compareHistory && !/^[a-f0-9]{64}$/u.test(target.groupProof)) ||
      (target.updateMessageId !== undefined && !validText(target.updateMessageId, 256)) ||
      (target.sourceMessageIds !== undefined &&
        (!Array.isArray(target.sourceMessageIds) ||
          target.sourceMessageIds.length > 32 ||
          target.sourceMessageIds.some((id) => !validText(id, 256)))) ||
      scopeFields.some(
        (key) => key !== "messageId" && (typeof target[key] !== "string" || !target[key].length),
      ) ||
      (target.messageId !== null &&
        (typeof target.messageId !== "string" || !target.messageId.length)) ||
      row.destination_key !== destinationKey(target) ||
      row.spec_key !== definitionKey(normalizeDefinition(definition)) ||
      !["draft", "enabled", "paused", "finishing", "completed", "blocked"].includes(watch.state) ||
      [watch.revision, watch.version, watch.epoch].some(
        (value) => !Number.isSafeInteger(value) || value < 1,
      ) ||
      !validBinding(definition, watch.binding) ||
      (definition.source.kind === "log_file" &&
        ((watch.checkpoint && !validLogCursor(watch.checkpoint.logCursor)) ||
          (watch.test?.ok && !validLogCursor(watch.test.logCursor)))) ||
      (watch.state === "enabled" &&
        (!at(watch.anchorAt) ||
          !watch.binding ||
          (isEventSource(definition.source)
            ? watch.nextDueAt !== definition.deadlineAt
            : !at(watch.nextDueAt))))
    )
      fail("WATCH_UNAVAILABLE");
  }
}

function migrateAgentReview(db) {
  const rewrite = db.prepare("UPDATE watches SET spec_key=?,data=? WHERE id=?");
  for (const row of db.prepare("SELECT id,spec_key,data FROM watches").all()) {
    const watch = parse(row);
    if (watch.definition.action !== "notify" && watch.definition.action !== undefined) continue;
    const definition = normalizeDefinition(watch.definition);
    const oldKey = definitionKey({ ...definition, action: "notify" });
    if (row.spec_key !== oldKey && row.spec_key !== definitionKey(watch.definition))
      fail("WATCH_UNAVAILABLE");
    rewrite.run(definitionKey(definition), JSON.stringify({ ...watch, definition }), row.id);
  }
  db.exec("PRAGMA user_version=4");
}

class ConditionWatchStore {
  constructor({ paths, now = Date.now, upgradeFollowUps = true }) {
    this.paths = paths;
    this.upgradeFollowUps = upgradeFollowUps;
    this.hasFollowUps = false;
    this.now = now;
    this.filePath = path.join(paths.stateDir, WATCH_DB);
    this.db = null;
    this.poisoned = false;
    this.followUps = new FollowUpStore({
      database: () => {
        this.#ready();
        return this.db;
      },
      write: (action) => this.#write(action),
      now,
      reviewLimits: REVIEW_LIMITS,
      markResume: (row) => tracking.markResume(this.db, row),
      transition: (prior, row) => tracking.recordTransition(this.db, prior, row, this.now()),
    });
  }

  open() {
    if (this.db) return this;
    preparePrivateParent(this.filePath, this.paths.trustedRoot);
    const lease = acquirePrivateWriterLease({
      lockPath: path.join(this.paths.stateDir, WATCH_LOCK),
      trustedRoot: this.paths.trustedRoot,
    });
    try {
      this.db = openDatabase(this.filePath);
      const { user_version: version } = this.db.prepare("PRAGMA user_version").get();
      if (version === 0) {
        transaction(this.db, () => this.db.exec(SCHEMA));
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        fsyncPrivateParent(this.paths.stateDir);
      }
      if (version === 1) transaction(this.db, () => this.db.exec(REVIEW_SCHEMA));
      if ([0, 1, 2].includes(version)) transaction(this.db, () => this.db.exec(PUSH_SCHEMA));
      if ([0, 1, 2, 3].includes(version)) transaction(this.db, () => migrateAgentReview(this.db));
      if ([0, 1, 2, 3, 4].includes(version))
        transaction(this.db, () =>
          this.db.exec(
            "CREATE TABLE watch_setups(id TEXT PRIMARY KEY, destination_key TEXT NOT NULL, updated_at INTEGER NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)));" +
              "CREATE INDEX watch_setups_scope ON watch_setups(destination_key,updated_at); PRAGMA user_version=5;",
          ),
        );
      if (
        ![0, 1, 2, 3, 4, 5, 6].includes(version) ||
        this.db.prepare("PRAGMA quick_check").get().quick_check !== "ok"
      )
        fail("WATCH_UNAVAILABLE");
      if (this.db.prepare("SELECT count(*) AS count FROM watches").get().count > 128)
        fail("WATCH_UNAVAILABLE");
      verifyWatchRows(this.db);
      // Leave v5 readable by older builds until the feature is opted in.
      this.hasFollowUps = version === 6 || this.upgradeFollowUps;
      if (version < 6 && this.upgradeFollowUps)
        transaction(this.db, () => migrateFollowUps(this.db));
      if (this.hasFollowUps) this.followUps.verify(this.db);
      this.db.exec("CREATE INDEX IF NOT EXISTS events_activity ON events(created_at DESC,id DESC)");
      transaction(this.db, () => {
        tracking.installTracking(this.db, this.hasFollowUps);
        archive.prune(this.db, this.now());
      });
      this.lease = lease;
      this.poisoned = false;
      return this;
    } catch (error) {
      this.db?.close();
      this.db = null;
      lease.release();
      throw error;
    }
  }

  close() {
    try {
      if (this.db) {
        try {
          this.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
        } finally {
          this.db.close();
        }
      }
    } finally {
      this.db = null;
      this.lease?.release();
      this.lease = null;
    }
  }

  #ready() {
    if (!this.db || this.poisoned) fail("WATCH_UNAVAILABLE");
  }
  #write(action) {
    this.#ready();
    try {
      return transaction(this.db, action);
    } catch (error) {
      if (
        /^SQLITE_(?:IOERR|CORRUPT|NOTADB|FULL)/u.test(error.code || "") ||
        (error.code === "ERR_SQLITE_ERROR" && [10, 11, 13, 26].includes(error.errcode & 255))
      )
        this.poisoned = true;
      throw error;
    }
  }

  get(id) {
    this.#ready();
    return parse(this.db.prepare("SELECT data FROM watches WHERE id=?").get(id));
  }

  githubQuota() {
    this.#ready();
    const row = this.db
      .prepare("SELECT resume_at AS resumeAt,calls FROM tracking_github_quota WHERE id=1")
      .get();
    if (!row) return { resumeAt: 0, calls: [] };
    const calls = JSON.parse(row.calls);
    if (
      !Number.isSafeInteger(row.resumeAt) ||
      row.resumeAt < 0 ||
      !Array.isArray(calls) ||
      calls.length > LIMITS.hourlyGithub ||
      calls.some((time) => !Number.isSafeInteger(time) || time < 0)
    )
      fail("WATCH_UNAVAILABLE");
    return { resumeAt: row.resumeAt, calls };
  }

  saveGithubQuota(resumeAt, calls) {
    // Shared anonymous allowance. No account, repository, URL or response.
    this.#write(() =>
      this.db
        .prepare("INSERT OR REPLACE INTO tracking_github_quota(id,resume_at,calls) VALUES(1,?,?)")
        .run(resumeAt, JSON.stringify(calls)),
    );
  }

  getSetup(target, id) {
    this.#ready();
    return parse(
      this.db
        .prepare("SELECT data FROM watch_setups WHERE id=? AND destination_key=?")
        .get(id, destinationKey(target)),
    );
  }

  setupForConfirmation(target, questionId) {
    this.#ready();
    return parse(
      this.db
        .prepare(
          "SELECT data FROM watch_setups WHERE destination_key=? AND json_extract(data,'$.confirmationQuestionId')=?",
        )
        .get(destinationKey(target), questionId),
    );
  }

  setupsForMessage(target, messageId) {
    this.#ready();
    return this.db
      .prepare(
        "SELECT data FROM watch_setups WHERE destination_key=? AND json_extract(data,'$.refs[#-1].id')=? LIMIT 2",
      )
      .all(destinationKey(target), messageId)
      .map(parse);
  }

  pendingSetups(target) {
    this.#ready();
    return this.db
      .prepare(
        "SELECT data FROM watch_setups WHERE destination_key=? AND json_extract(data,'$.state')='pending' ORDER BY updated_at",
      )
      .all(destinationKey(target))
      .map(parse);
  }

  saveSetup(target, setup) {
    return this.#write(() => {
      const now = this.now();
      this.db
        .prepare(
          "DELETE FROM watch_setups WHERE updated_at<? AND json_extract(data,'$.state')!='pending'",
        )
        .run(now - RETAIN_MS);
      if (
        !this.getSetup(target, setup.id) &&
        (this.pendingSetups(target).length >= 16 ||
          this.db.prepare("SELECT count(*) AS n FROM watch_setups").get().n >= MAX_OPERATIONS)
      )
        fail("WATCH_CAPACITY");
      this.db
        .prepare(
          "INSERT INTO watch_setups VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at,data=excluded.data WHERE destination_key=excluded.destination_key",
        )
        .run(setup.id, destinationKey(target), now, JSON.stringify(setup));
      return setup;
    });
  }

  // The enable transaction writes this receipt alongside the watch and its operation.
  // When a matching watch is already active, this statement alone reconciles the request.
  completeSetup(target, expected, watchId, definitionHash) {
    this.#ready();
    const completed = { ...expected, state: "created", watchId, definitionHash };
    const change = this.db
      .prepare(
        "UPDATE watch_setups SET updated_at=?,data=? WHERE id=? AND destination_key=? AND data=?",
      )
      .run(
        this.now(),
        JSON.stringify(completed),
        expected.id,
        destinationKey(target),
        JSON.stringify(expected),
      );
    if (!change.changes) fail("WATCH_SETUP_STALE");
  }

  require(id, scope = null, expectedRevision = null) {
    const watch = this.get(id);
    if (!watch || (scope && destinationKey(scope) !== destinationKey(watch.target)))
      fail("WATCH_NOT_FOUND");
    if (expectedRevision !== null && expectedRevision !== watch.revision) fail("WATCH_CONFLICT");
    return watch;
  }

  list({ scope = null, profileId = null, cursor = null, limit = 15 } = {}) {
    this.#ready();
    const key = scope ? destinationKey(scope) : null;
    const rows = this.db
      .prepare(`SELECT data FROM watches WHERE id>? AND (? IS NULL OR profile_id=?)
      AND (? IS NULL OR destination_key=?) ORDER BY id LIMIT ?`)
      .all(cursor ?? "", profileId, profileId, key, key, limit + 1)
      .map(parse);
    return {
      watches: rows.slice(0, limit),
      nextCursor: rows.length > limit ? rows[limit - 1].id : null,
    };
  }

  // Bounded by the existing per-profile alert limit. No second scheduler or
  // copy of a merchant URL, price series or conversation is needed.
  followUpWatches(profileId, includeOrdinary = false) {
    this.#ready();
    return this.db
      .prepare(`SELECT data FROM watches WHERE profile_id=? AND state NOT IN ('draft','completed')
      AND (?=1 OR json_extract(data,'$.definition.source.kind') IN ('github_pr','workspace_file') OR
        (json_extract(data,'$.definition.source.kind')='product_offer'
         AND json_extract(data,'$.definition.source.compareHistory')=1)) ORDER BY id`)
      .all(profileId, Number(includeOrdinary))
      .map(parse);
  }

  trackingRows(profileId, history, sessionKey = null) {
    this.#ready();
    return this.db
      .prepare(`SELECT data FROM tracking_tasks WHERE profile_id=? AND closed=?
      AND json_extract(data,'$.target.kind')='chat' AND (? IS NULL OR json_extract(data,'$.target.sessionKey')=?)`)
      .all(profileId, Number(history), sessionKey, sessionKey)
      .map(parse);
  }

  publishedFileReceipt(watch, version) {
    this.#ready();
    const current = this.db
      .prepare(`SELECT json_extract(data,'$.receipt.messageId') AS messageId
      FROM events WHERE watch_id=? AND state='published' AND json_extract(data,'$.epoch')=?
      AND json_extract(data,'$.evidence.version')=? AND json_extract(data,'$.evidence.stamp')=?
      ORDER BY seq DESC LIMIT 1`)
      .get(watch.id, watch.epoch, version, watch.checkpoint?.stamp ?? null);
    return current?.messageId;
  }

  trackingChatUpdate(id) {
    this.#ready();
    const receipt = this.db
      .prepare(`SELECT h.changes,d.data FROM tracking_history h
      LEFT JOIN tracking_schedule_changes d ON d.seq=h.seq
      WHERE h.task_id=? AND h.kind='chat_updated' ORDER BY h.seq DESC LIMIT 1`)
      .get(id);
    return {
      changes: receipt?.changes.split(",").filter((k) => tracking.CHANGES.has(k)) ?? [],
      ...(receipt?.data && { scheduleChange: JSON.parse(receipt.data) }),
    };
  }

  trackingChanges(id) {
    return this.trackingChatUpdate(id).changes;
  }

  trackingDetail(row) {
    this.#ready();
    return tracking.trackingDetail(this.db, row, this.now());
  }

  #put(watch, changes) {
    tracking.recordTransition(this.db, this.get(watch.id), watch, this.now(), changes);
    if (this.hasFollowUps && ["blocked", "paused", "completed", "draft"].includes(watch.state))
      this.followUps.updateSequencesInTransaction(watch);
    this.db
      .prepare(`INSERT INTO watches(id,profile_id,destination_key,spec_key,state,next_at,data) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET spec_key=excluded.spec_key,state=excluded.state,next_at=excluded.next_at,data=excluded.data`)
      .run(
        watch.id,
        watch.target.profileId,
        destinationKey(watch.target),
        definitionKey(watch.definition),
        watch.state,
        watch.nextDueAt,
        JSON.stringify(watch),
      );
    return watch;
  }

  operation(id, watchId, input, apply) {
    const fingerprint = digest(input);
    return this.#write(() => {
      const prior = this.db.prepare("SELECT fingerprint,data FROM operations WHERE id=?").get(id);
      if (prior) {
        if (prior.fingerprint !== fingerprint) fail("WATCH_CONFLICT");
        return parse(prior);
      }
      const now = this.now();
      this.#pruneOperations(now);
      const result = apply();
      this.db
        .prepare("INSERT INTO operations VALUES(?,?,?,?,?)")
        .run(id, result.watchId ?? watchId, fingerprint, now, JSON.stringify(result));
      return result;
    });
  }

  #pruneOperations(now) {
    this.db.prepare("DELETE FROM operations WHERE created_at<?").run(now - RETAIN_MS);
    if (this.db.prepare("SELECT count(*) AS count FROM operations").get().count >= MAX_OPERATIONS)
      fail("WATCH_CAPACITY");
  }

  // Public mutations normally run inside operation(). The offline importer
  // and direct store callers also need the source and its dependent plans
  // committed or rolled back together. Never nest BEGIN IMMEDIATE.
  #mutate(apply) {
    this.#ready();
    return (this.db.isTransaction ?? this.db.inTransaction) === false
      ? this.#write(apply)
      : apply();
  }

  create(id, definition, target) {
    return this.#mutate(() => this.#create(id, definition, target));
  }

  #create(id, definition, target) {
    const existing = this.db
      .prepare(`SELECT data FROM watches WHERE destination_key=? AND spec_key=?
      AND state IN ('draft','enabled','paused','blocked','finishing') ORDER BY id`)
      .all(destinationKey(target), definitionKey(definition))
      .map(parse);
    const prior = existing.find((item) => item.definition.intervalMs === definition.intervalMs);
    if (prior) return prior;
    const total = this.db.prepare("SELECT count(*) AS count FROM watches").get().count;
    const owned = this.db
      .prepare("SELECT count(*) AS count FROM watches WHERE profile_id=? AND state!='completed'")
      .get(target.profileId).count;
    if (total >= 128 || owned >= 100) fail("WATCH_CAPACITY");
    return this.#put({
      id,
      target,
      definition,
      ...(isGmail(definition.source) && {
        mailDelivery:
          definition.stopAfterDelivery || definition.action === "agent_run"
            ? "immediate"
            : (definition.source.mail?.delivery ?? "digest"),
      }),
      state: "draft",
      revision: 1,
      version: 1,
      epoch: 1,
      nextDueAt: null,
      anchorAt: null,
      test: null,
      binding: null,
      checkpoint: null,
      failure: null,
      reason: null,
      createdAt: this.now(),
      updatedAt: this.now(),
    });
  }

  saveTest(id, expectedRevision, epoch, result) {
    return this.#write(() => {
      const watch = this.require(id, null, expectedRevision);
      if (watch.epoch !== epoch) fail("WATCH_CONFLICT");
      return this.#put({
        ...watch,
        test: result,
        revision: watch.revision + 1,
        updatedAt: this.now(),
      });
    });
  }

  update(watch, definition, updateMessageId) {
    return this.#mutate(() => this.#update(watch, definition, updateMessageId));
  }

  setModel(watch, modelSelection) {
    return this.#mutate(() => {
      const live = this.require(watch.id, watch.target, watch.revision);
      if (
        live.target.kind !== "chat" ||
        ["draft", "completed"].includes(live.state) ||
        (modelSelection !== null && !validRuntimeModelSelection(modelSelection))
      )
        fail("WATCH_INVALID");
      return this.#put({
        ...live,
        modelSelection,
        revision: live.revision + 1,
        updatedAt: this.now(),
      });
    });
  }

  // A confirmed amendment cannot replace the source or implicitly bind a
  // different account. Fence in-flight work before installing the new plan.
  replan(watch, definition, updateMessageId, changes, confirmationId, diagnosticIdentity) {
    return this.#replan(
      watch,
      definition,
      updateMessageId,
      changes,
      confirmationId,
      false,
      diagnosticIdentity,
    );
  }

  editPrice(watch, definition) {
    if (
      watch.definition.source.kind !== "product_offer" ||
      !["lt", "lte"].includes(watch.definition.predicate.op) ||
      digest({ ...definition.predicate, value: watch.definition.predicate.value }) !==
        digest(watch.definition.predicate)
    )
      fail("WATCH_INVALID");
    return this.#replan(watch, definition, null, ["predicate", "name", "intervalMs"], null, true);
  }

  #replan(
    watch,
    definition,
    updateMessageId,
    changes,
    confirmationId,
    fromPanel = false,
    diagnosticIdentity,
  ) {
    return this.#mutate(() => {
      const live = this.require(watch.id, watch.target, watch.revision);
      const now = this.now();
      const prior = live.definition;
      const changed = (key) => digest(prior[key] ?? null) !== digest(definition[key] ?? null);
      const keys = [...new Set([...Object.keys(prior), ...Object.keys(definition)])].filter(
        changed,
      );
      if (
        !["enabled", "paused"].includes(live.state) ||
        !live.binding ||
        live.target.kind !== "chat" ||
        (!fromPanel && !validText(updateMessageId, 256)) ||
        !keys.length ||
        keys.some((k) => !tracking.CHANGES.has(k) || !changes.includes(k)) ||
        digest(normalizeDefinition(definition)) !== digest(definition) ||
        (definition.deadlineAt ?? Infinity) <= now
      )
        fail("WATCH_CONFLICT");
      const moved = absenceReschedule(prior, definition, now);
      const daily = definition.predicate.op === "missing_daily";
      const activity = definition.source.kind === "github_activity";
      if (
        moved &&
        (fromPanel ||
          !validText(confirmationId, 256) ||
          confirmationId === updateMessageId ||
          (daily && !(live.checkpoint?.dueAt > now)))
      )
        fail("WATCH_CONFLICT");
      const pageChange = changed("additionalPage");
      if (
        pageChange &&
        (fromPanel ||
          !validText(confirmationId, 256) ||
          confirmationId === updateMessageId ||
          (definition.additionalPage &&
            (prior.additionalPage || bindingMatchesPage(live.binding, definition.additionalPage))))
      )
        fail("WATCH_CONFLICT");
      const binding = { ...live.binding };
      if (changed("diagnosticLog")) {
        if (definition.diagnosticLog) binding.diagnosticIdentity = diagnosticIdentity;
        else delete binding.diagnosticIdentity;
        if (!validBinding(definition, binding)) fail("WATCH_SOURCE_DENIED");
      }
      const target = { ...live.target };
      if (!fromPanel) {
        target.updateMessageId = confirmationId ?? updateMessageId;
        target.sourceMessageIds = [
          ...new Set(
            [
              ...(target.sourceMessageIds ?? [target.messageId]),
              live.target.updateMessageId,
              updateMessageId,
            ].filter(Boolean),
          ),
        ];
        if (target.sourceMessageIds.length > 32 || !validText(target.updateMessageId, 256))
          fail("WATCH_CAPACITY");
      }
      const duplicate = this.db
        .prepare(`SELECT 1 FROM watches WHERE destination_key=? AND spec_key=? AND id<>?
        AND state NOT IN ('draft','completed') AND json_extract(data,'$.definition.intervalMs') IS ?`)
        .get(destinationKey(target), definitionKey(definition), live.id, definition.intervalMs);
      if (duplicate) fail("WATCH_CONFLICT");
      // Changing the label or cadence does not change the meaning of an
      // observation. Preserve in-flight work and the epoch bound by other plans.
      const dailyTiming = moved ? {} : this.#dailyTiming(live, definition, now);
      if (keys.every((k) => k === "name" || k === "intervalMs")) {
        const timing =
          changed("intervalMs") && live.state === "enabled" && !isEventSource(definition.source)
            ? {
                anchorAt: now,
                nextDueAt: Math.min(
                  Math.max(now + definition.intervalMs, live.failure?.until ?? 0),
                  definition.deadlineAt ?? Infinity,
                  definition.predicate.at ?? live.checkpoint?.dueAt ?? Infinity,
                ),
              }
            : {};
        return this.#put(
          {
            ...live,
            target,
            definition,
            ...timing,
            ...dailyTiming,
            updatedAt: now,
            revision: live.revision + 1,
          },
          keys,
        );
      }
      // Dependent plans refer to the previous epoch. Do not leave their
      // steps waiting for facts which that epoch can never publish again.
      if (this.hasFollowUps && live.state === "enabled")
        this.followUps.updateSequencesInTransaction(live);
      // An ingress receipt already owns each event ID. A delivery edit must
      // not strand an unclaimed hit behind its own duplicate protection.
      const carry =
        prior.action === "agent_run" &&
        isEventSource(prior.source) &&
        prior.delivery?.every &&
        definition.delivery?.every &&
        keys.every((k) => ["delivery", "name", "reviewFirst"].includes(k));
      this.#revoke(live, "definition_changed", carry ? { definition, target } : null);
      let checkpoint = live.checkpoint;
      if (moved && daily) checkpoint = dailyRescheduleCheckpoint(live, definition, now);
      else if (moved && !activity) {
        // The deadline moves, but evidence of a prior gap must survive.
        // Preserve the old directory stamp across cancellation of an in-flight read.
        if (!checkpoint?.directoryStamp || checkpoint.observedAt > now) fail("WATCH_CONFLICT");
        const previousIntervalMs = checkpoint.previousIntervalMs ?? prior.intervalMs;
        checkpoint = {
          ...checkpoint,
          previousIntervalMs,
          coverageGap:
            !!checkpoint.coverageGap || now - checkpoint.observedAt >= 2 * previousIntervalMs,
        };
      } else if (checkpoint && (changed("predicate") || changed("confirmation"))) {
        checkpoint = { ...checkpoint, pending: null, validator: null, suspect: null };
        if (
          changed("predicate") &&
          checkpoint.baseline &&
          Object.hasOwn(checkpoint.baseline, "matched")
        )
          checkpoint.baseline = { ...checkpoint.baseline, matched: false };
      }
      if (checkpoint?.additional && (pageChange || changed("confirmation"))) {
        checkpoint = { ...checkpoint };
        if (pageChange) delete checkpoint.additional;
        else checkpoint.additional = { ...checkpoint.additional, pending: null, validator: null };
      }
      const push = isEventSource(definition.source);
      // Public history has no polling interval. File sources re-sample now
      // to bridge the two schedules and cap every future slot at the new cutoff.
      const nextDueAt =
        live.state === "paused"
          ? null
          : push
            ? definition.deadlineAt
            : activity
              ? definition.predicate.at
              : moved || (pageChange && definition.additionalPage)
                ? now
                : Math.min(
                    definition.deadlineAt ?? Infinity,
                    definition.predicate.at ?? checkpoint?.dueAt ?? Infinity,
                    now + definition.intervalMs,
                    changed("intervalMs") ? Infinity : (live.nextDueAt ?? Infinity),
                  );
      return this.#put(
        {
          ...live,
          target,
          definition,
          binding,
          checkpoint,
          nextDueAt,
          ...dailyTiming,
          anchorAt: moved || changed("intervalMs") ? now : live.anchorAt,
          ...((moved || pageChange) && !live.failure && { reason: null }),
          ...(isGmail(definition.source) && {
            mailDelivery:
              definition.stopAfterDelivery || definition.action === "agent_run"
                ? "immediate"
                : (definition.source.mail?.delivery ?? "digest"),
          }),
          revision: live.revision + 1,
          version: live.version + 1,
          epoch: live.epoch + 1,
          test: null,
          updatedAt: now,
        },
        keys,
      );
    });
  }

  #dailyTiming(watch, definition, now) {
    if (
      watch.state !== "enabled" ||
      definition.predicate.op !== "missing_daily" ||
      !watch.checkpoint ||
      definition.intervalMs === watch.definition.intervalMs
    )
      return {};
    // Sample the transition using the interval in force at the previous read.
    const previousIntervalMs = watch.checkpoint.previousIntervalMs ?? watch.definition.intervalMs;
    return {
      checkpoint: { ...watch.checkpoint, previousIntervalMs },
      nextDueAt: Math.min(watch.checkpoint.dueAt, Math.max(now, watch.failure?.until ?? 0)),
    };
  }

  #update(watch, definition, updateMessageId) {
    const changed = definitionKey(definition) !== definitionKey(watch.definition);
    const intervalChanged = definition.intervalMs !== watch.definition.intervalMs;
    const now = this.now();
    const mailDelivery = isGmail(definition.source)
      ? definition.stopAfterDelivery || definition.action === "agent_run"
        ? "immediate"
        : (definition.source.mail?.delivery ??
          (isGmail(watch.definition.source) ? (watch.mailDelivery ?? "immediate") : "digest"))
      : null;
    const patch = { definition, mailDelivery, revision: watch.revision + 1, updatedAt: now };
    if (
      updateMessageId &&
      (changed || intervalChanged || definition.name !== watch.definition.name)
    ) {
      patch.target = { ...watch.target, updateMessageId };
    }
    if (changed) {
      this.#revoke(watch, "definition_changed");
      Object.assign(patch, {
        state: "draft",
        version: watch.version + 1,
        epoch: watch.epoch + 1,
        nextDueAt: null,
        anchorAt: null,
        checkpoint: null,
        mailSync: null,
        test: null,
        binding: null,
        failure: null,
        reason: null,
      });
    } else if (intervalChanged && watch.state === "enabled") {
      Object.assign(patch, {
        anchorAt: now,
        nextDueAt: Math.min(
          Math.max(now + definition.intervalMs, watch.failure?.until ?? 0),
          definition.predicate.at ?? watch.checkpoint?.dueAt ?? definition.deadlineAt ?? Infinity,
        ),
        ...this.#dailyTiming(watch, definition, now),
      });
    }
    return this.#put({ ...watch, ...patch });
  }

  setEnabled(watch, enabled, eventBinding = null, startedAt = null) {
    return this.#mutate(() => this.#setEnabled(watch, enabled, eventBinding, startedAt));
  }

  #setEnabled(watch, enabled, eventBinding, startedAt) {
    const now = this.now();
    if (enabled) {
      if (watch.state === "enabled" || watch.state === "finishing") return watch;
      if (
        watch.state === "completed" ||
        (watch.definition.deadlineAt ?? watch.definition.predicate.at ?? Infinity) <= now
      )
        fail("WATCH_CONFLICT");
      const reusable = tracking.canResumeWatch(watch, now);
      if (
        !reusable &&
        (watch.test?.ok !== true ||
          watch.test.expiresAt <= now ||
          watch.test.version !== watch.version ||
          watch.test.epoch !== watch.epoch)
      )
        fail("WATCH_TEST_REQUIRED");
      const mailbox = eventBinding?.mailbox;
      if (mailbox) {
        const { mailbox: _baseline, ...identity } = eventBinding;
        eventBinding = identity;
      }
      const binding = isEventSource(watch.definition.source)
        ? eventBinding
        : reusable
          ? watch.binding
          : watch.test.binding;
      if (!binding || !validBinding(watch.definition, binding)) fail("WATCH_TEST_REQUIRED");
      let checkpoint =
        watch.definition.source.kind === "log_file" && !reusable
          ? { logCursor: watch.test.logCursor, observedAt: null }
          : (reusable && !isEventSource(watch.definition.source)) ||
              digest(watch.binding) === digest(binding)
            ? watch.checkpoint
            : null;
      if (isInvestigation(watch.definition.source)) {
        checkpoint = {
          submitted: watch.checkpoint?.submitted ?? [],
          ...((watch.definition.source.kind === "workspace_file" ||
            watch.definition.source.comparePath) && {
            identity: (reusable ? watch.checkpoint : watch.test)?.identity ?? null,
          }),
        };
      }
      if (watch.definition.predicate.op === "missing_at") {
        if (watch.anchorAt !== null) checkpoint = { ...watch.checkpoint, coverageGap: true };
        else {
          if (!watch.test?.directoryStamp || watch.test.observedAt > now)
            fail("WATCH_TEST_REQUIRED");
          checkpoint = {
            directoryStamp: watch.test.directoryStamp,
            observedAt: now,
            fromAt: now,
            coverageGap: false,
          };
        }
      }
      if (watch.definition.predicate.op === "missing_daily") {
        // Explicit resumption begins a fresh window. Never backfill an
        // unverified day or infer absence from a period the user paused.
        const next = require("./tracking-daily-file").initialDailyFile(watch.definition, now);
        // An edit can move tomorrow's cutoff to a later local time.
        // Do not reopen today's completed report when resuming the task.
        if (checkpoint?.dueAt >= next.dueAt) {
          // If the new reporting period has not started yet, the user
          // resumed before its beginning. Otherwise the pause is a gap.
          next.coverageGap = checkpoint.dueAt === next.dueAt;
          next.dueAt = checkpoint.dueAt;
          next.seen = checkpoint.seen;
        }
        checkpoint = next;
      }
      const enabledWatch = this.#put({
        ...watch,
        state: "enabled",
        epoch: watch.epoch + 1,
        revision: watch.revision + 1,
        ...(watch.reason === "WATCH_BUDGET_EXHAUSTED" && { budget: null }),
        nextDueAt: isEventSource(watch.definition.source)
          ? watch.definition.deadlineAt
          : watch.definition.source.kind === "github_activity"
            ? watch.definition.predicate.at
            : now,
        anchorAt: startedAt ?? now,
        binding,
        checkpoint,
        ...(mailbox && {
          mailSync: { ...mailbox, fromAt: startedAt ?? now, retryAt: now, gap: null },
        }),
        failure: null,
        reason: null,
        updatedAt: now,
      });
      if (
        !reusable &&
        watch.definition.source.kind === "product_offer" &&
        !watch.definition.source.compareHistory &&
        watch.test.initialEvaluation &&
        now - watch.test.observedAt < Math.min(watch.definition.intervalMs, 60000)
      ) {
        const check = {
          id: digest([watch.id, enabledWatch.epoch, "initial_offer"]),
          watchId: watch.id,
          epoch: enabledWatch.epoch,
          version: watch.version,
          scheduledAt: now,
          startedAt: watch.test.observedAt,
          finishedAt: null,
          outcome: "reading",
          reason: null,
          eventId: null,
          coverageGap: false,
        };
        this.db
          .prepare(
            "INSERT INTO checks(id,watch_id,epoch,slot_at,created_at,state,data) VALUES(?,?,?,?,?,?,?)",
          )
          .run(check.id, watch.id, check.epoch, now, now, check.outcome, JSON.stringify(check));
        this.#recordOutcome(
          { ...enabledWatch, nextDueAt: nextSlot(enabledWatch, now) },
          check,
          watch.test.initialEvaluation,
          now,
        );
        return this.get(watch.id);
      }
      return enabledWatch;
    }
    if (watch.state === "paused" || watch.state === "completed") return watch;
    this.#revoke(watch, "paused");
    return this.#put({
      ...watch,
      state: "paused",
      epoch: watch.epoch + 1,
      revision: watch.revision + 1,
      nextDueAt: null,
      checkpoint: watch.checkpoint?.additional
        ? resetPending(watch.checkpoint)
        : watch.checkpoint
          ? {
              ...watch.checkpoint,
              pending: null,
              ...(watch.definition.source.compareHistory && { suspect: null, validator: null }),
            }
          : null,
      reason: "paused",
      updatedAt: now,
    });
  }

  // Ending an ordinary watch keeps its historical notices and operation receipts.
  finishWatch(watch) {
    return this.#mutate(() => {
      this.#revoke(watch, "canceled");
      return this.#put({
        ...watch,
        state: "completed",
        reason: "canceled",
        epoch: watch.epoch + 1,
        nextDueAt: null,
        revision: watch.revision + 1,
        updatedAt: this.now(),
      });
    });
  }

  delete(watch) {
    return this.#mutate(() => this.#delete(watch));
  }

  #delete(watch) {
    if (this.hasFollowUps) this.followUps.updateSequencesInTransaction(watch);
    // Keep the bounded idempotency receipts. A delayed replay must not recreate this ID.
    this.db.prepare("DELETE FROM operations WHERE watch_id=?").run(watch.id);
    this.db
      .prepare("INSERT INTO operations VALUES(?,?,?,?,?)")
      .run(`tombstone:${watch.id}`, watch.id, watch.id, this.now(), '{"deleted":true}');
    this.db.prepare("DELETE FROM watches WHERE id=?").run(watch.id);
    return { watchId: watch.id, deleted: true };
  }

  isDeleted(id) {
    this.#ready();
    return Boolean(this.db.prepare("SELECT 1 FROM operations WHERE id=?").get(`tombstone:${id}`));
  }

  hasOperation(id) {
    this.#ready();
    return !!this.db.prepare("SELECT 1 FROM operations WHERE id=?").get(id);
  }

  activationCandidates(target, messageId) {
    this.#ready();
    return this.db
      .prepare(`SELECT data FROM watches WHERE destination_key=? AND profile_id=?
      AND json_extract(data,'$.target.messageId')=? AND state IN ('enabled','finishing','completed')`)
      .all(destinationKey(target), target.profileId, messageId)
      .map(parse);
  }

  hasSetupActivation(id, runId, start, finish = null) {
    this.#ready();
    if (!isWatchId(id) || !validText(runId, 256) || !at(start) || (finish !== null && !at(finish)))
      return false;
    // A draft or a later manual activation must not mask the original turn's interruption.
    return (
      this.db
        .prepare(`SELECT count(*) AS n FROM operations
      WHERE watch_id=? AND id IN (?,?) AND created_at BETWEEN ? AND ? AND json_extract(data,'$.watchId')=?`)
        .get(id, "setup:" + id, "enable:" + digest([id, runId]), start, finish ?? this.now(), id)
        .n === 2
    );
  }

  #revoke(watch, reason, carry = null) {
    const now = this.now();
    const checks = this.db
      .prepare("SELECT data FROM checks WHERE watch_id=? AND state='reading'")
      .all(watch.id);
    for (const row of checks) this.#settleCheck(parse(row), "canceled", reason, now);
    const events = this.db
      .prepare(`SELECT data FROM events WHERE watch_id=? AND state IN ${REVOCABLE}`)
      .all(watch.id);
    for (const row of events) {
      const event = parse(row);
      if (
        carry &&
        event.epoch === watch.epoch &&
        event.version === watch.version &&
        event.state === "review_queued" &&
        !event.review &&
        !event.execution &&
        !event.supplementOf &&
        !event.reason &&
        !event.attempts &&
        !event.receipt
      ) {
        // An expanded grant is prospective. Let the original queue drain
        // before accepting such a change, never widen a prior event's access.
        if (
          ["original", "attachments"].some(
            (k) => carry.definition.delivery[k] && !watch.definition.delivery[k],
          )
        )
          fail("WATCH_CONFLICT");
        this.#putEvent({
          ...event,
          epoch: watch.epoch + 1,
          version: watch.version + 1,
          watchName: carry.definition.name,
          target: carry.target,
        });
        continue;
      }
      const reconcile = ["writing", "needs_verification"].includes(event.state);
      this.#putEvent({
        ...event,
        state: reconcile ? "needs_verification" : "canceled",
        reason,
        nextAt: reconcile ? now : null,
        reconcileOnly: reconcile,
        ...(event.state === "reviewing" ? { review: { ...event.review, finishedAt: now } } : {}),
      });
    }
  }

  withdrawSource({ profileId, sessionId, eventId }) {
    return this.#write(() => {
      const now = this.now();
      const matches = (target) =>
        target.kind === "chat" &&
        target.profileId === profileId &&
        target.sessionId === sessionId &&
        (target.messageId === eventId ||
          target.updateMessageId === eventId ||
          target.sourceMessageIds?.includes(eventId));
      const followIds = this.hasFollowUps
        ? this.followUps.withdrawInTransaction(profileId, matches, now)
        : [];
      this.db
        .prepare(`UPDATE watch_setups SET data=json_set(data,'$.state','canceled'),updated_at=?
        WHERE json_extract(data,'$.state')='pending' AND json_extract(data,'$.followUpOwner.profileId')=?
        AND json_extract(data,'$.followUpOwner.sessionId')=?
        AND EXISTS(SELECT 1 FROM json_each(watch_setups.data,'$.refs') ref WHERE json_extract(ref.value,'$.id')=?)`)
        .run(now, profileId, sessionId, eventId);
      const watchIds = [];
      for (const record of this.db
        .prepare("SELECT data FROM watches WHERE profile_id=? AND state IN ('enabled','finishing')")
        .all(profileId)) {
        const watch = parse(record);
        if (!matches(watch.target)) continue;
        this.#revoke(watch, "WATCH_TARGET_INVALID");
        this.#put({
          ...watch,
          state: "blocked",
          test: null,
          reason: "WATCH_TARGET_INVALID",
          nextDueAt: null,
          epoch: watch.epoch + 1,
          revision: watch.revision + 1,
          updatedAt: now,
        });
        watchIds.push(watch.id);
      }
      return { followIds, watchIds };
    });
  }

  pauseProfile(profileId) {
    this.#write(() => {
      if (this.hasFollowUps) this.followUps.pauseProfileInTransaction(profileId);
      for (const row of this.db
        .prepare(
          "SELECT data FROM watches WHERE profile_id=? AND state IN ('enabled','finishing','completed')",
        )
        .all(profileId)) {
        const watch = parse(row);
        if (watch.state === "completed") this.#revoke(watch, "paused");
        else this.setEnabled(watch, false);
      }
    });
  }

  purgeProfile(profileId) {
    this.#write(() => {
      this.db
        .prepare("DELETE FROM watch_setups WHERE json_extract(data,'$.followUpOwner.profileId')=?")
        .run(profileId);
      if (this.hasFollowUps)
        this.db.prepare("DELETE FROM follow_ups WHERE profile_id=?").run(profileId);
      this.db
        .prepare(
          "DELETE FROM operations WHERE watch_id IN (SELECT id FROM watches WHERE profile_id=?)",
        )
        .run(profileId);
      this.db.prepare("DELETE FROM watches WHERE profile_id=?").run(profileId);
      this.db.prepare("DELETE FROM review_attempts WHERE profile_id=?").run(profileId);
    });
  }

  recover({ restore = false, priceHistory = true } = {}) {
    this.#write(() => {
      if (this.hasFollowUps) this.followUps.recoverInTransaction(restore, priceHistory);
      if (!restore && !priceHistory) {
        for (const row of this.db
          .prepare(`SELECT data FROM watches WHERE state IN ('enabled','finishing','blocked')
          AND (json_extract(data,'$.definition.source.compareHistory')=1
            OR json_extract(data,'$.definition.source.kind') IN ('github_pr','workspace_file'))`)
          .all())
          this.setEnabled(parse(row), false);
      }
      const now = this.now();
      for (const row of this.db
        .prepare(`SELECT data FROM events WHERE state='published'
        AND json_extract(data,'$.systemState')='submitting'`)
        .all()) {
        this.#putEvent({ ...parse(row), systemState: "needs_verification" });
      }
      for (const row of this.db.prepare("SELECT data FROM events WHERE state='reviewing'").all()) {
        const event = parse(row);
        if (!restore && event.review?.mode === "agent_run") {
          // Keep the operation key and its budget receipt. The dispatcher owns
          // the terminal state even if the link back to this DB was interrupted.
          this.#putEvent({
            ...event,
            state: "review_queued",
            reason: "service_restarted",
            nextAt: now,
          });
          continue;
        }
        if (!restore && event.review?.preparingMail === true) {
          this.db
            .prepare("DELETE FROM review_attempts WHERE operation_id=?")
            .run(event.review.operationId);
          this.#putEvent({
            ...event,
            state: "review_queued",
            reason: "service_restarted",
            nextAt: now,
          });
          continue;
        }
        this.#putEvent({
          ...event,
          state: "review_uncertain",
          reason: "WATCH_REVIEW_UNCERTAIN",
          nextAt: null,
          review: { ...event.review, finishedAt: now },
        });
        if (!restore) this.#finalizeDigest(event);
      }
      for (const row of this.db.prepare("SELECT data FROM checks WHERE state='reading'").all()) {
        const check = parse(row);
        this.#settleCheck(check, "interrupted", "service_restarted", now);
        const watch = this.get(check.watchId);
        if (!restore && watch?.epoch === check.epoch && watch.state === "enabled") {
          tracking.markResume(this.db, watch);
          this.#put({
            ...watch,
            nextDueAt: Math.max(now, check.scheduledAt + 1),
            ...((watch.checkpoint?.pending || watch.checkpoint?.additional?.pending) && {
              checkpoint: resetPending(watch.checkpoint),
            }),
          });
        }
      }
      if (!restore) {
        for (const row of this.db
          .prepare(`SELECT data FROM watches WHERE state='enabled'
          AND json_extract(data,'$.definition.predicate.op') IN ('missing_at','missing_daily')`)
          .all()) {
          const watch = parse(row);
          this.#put({ ...watch, checkpoint: { ...watch.checkpoint, coverageGap: true } });
        }
        return;
      }
      this.db
        .prepare(
          "UPDATE watch_setups SET data=json_set(data,'$.state','canceled'),updated_at=? WHERE json_extract(data,'$.state')='pending'",
        )
        .run(now);
      for (const row of this.db.prepare("SELECT data FROM watches").all()) {
        const watch = parse(row);
        this.#revoke(watch, "authority_restored");
        this.#put({
          ...watch,
          state: watch.state === "completed" ? "completed" : "paused",
          nextDueAt: null,
          epoch: watch.epoch + 1,
          revision: watch.revision + 1,
          binding: null,
          test: null,
          checkpoint: null,
          mailSync: null,
          failure: null,
          reason: "authority_restored",
          updatedAt: now,
        });
      }
      for (const row of this.db
        .prepare("SELECT data FROM events WHERE state='needs_verification'")
        .all()) {
        this.#putEvent({
          ...parse(row),
          reconcileOnly: true,
          reason: "authority_restored",
          nextAt: now,
        });
      }
      this.db.prepare("DELETE FROM operations").run();
    });
  }

  due(now, limit = 16) {
    this.#ready();
    // Rank the small keys before loading full definitions. Taking the first
    // 16 records first would hide another agent behind a large overdue batch.
    return this.db
      .prepare(`WITH candidates AS (
      SELECT id, next_at, row_number() OVER (PARTITION BY profile_id ORDER BY next_at,id) AS turn
      FROM watches WHERE state='enabled' AND next_at<=?)
      SELECT w.data FROM candidates c JOIN watches w ON w.id=c.id
      ORDER BY c.turn,c.next_at,c.id LIMIT ?`)
      .all(now, limit)
      .map(parse);
  }

  nextWake(dispatchAgentRuns = true) {
    this.#ready();
    const paused = dispatchAgentRuns
      ? ""
      : `AND (state!='review_queued' OR watch_id NOT IN
      (SELECT id FROM watches WHERE json_extract(data,'$.definition.action')='agent_run'))`;
    return this.db
      .prepare(`SELECT min(next_at) AS due FROM (
      SELECT min(next_at) AS next_at FROM watches WHERE state='enabled'
      UNION ALL SELECT min(json_extract(data,'$.mailSync.retryAt')) FROM watches WHERE state IN ('enabled','finishing')
      UNION ALL SELECT min(next_at) FROM events WHERE state IN ('pending','writing','needs_verification','review_queued') ${paused}
    )`)
      .get().due;
  }

  defer(watch, nextDueAt, reason) {
    return this.#write(() => {
      const current = this.get(watch.id);
      if (current?.epoch === watch.epoch && current.state === "enabled")
        this.#put({
          ...current,
          nextDueAt: Math.min(nextDueAt, current.definition.deadlineAt ?? Infinity),
          reason,
        });
    });
  }

  block(id, reason) {
    return this.#write(() => this.#block(this.require(id), reason));
  }

  recheckActivity(watch) {
    return this.#mutate(() => {
      const row = this.require(watch.id, watch.target, watch.revision);
      const now = this.now();
      if (
        !tracking.canRecheckActivity(row, now) ||
        this.db
          .prepare(`SELECT 1 FROM events
        WHERE watch_id=? AND state IN ('published','writing','needs_verification') LIMIT 1`)
          .get(row.id)
      )
        fail("WATCH_CONFLICT");
      // Retry the original window, with the original repository binding. No
      // new target, permission, deadline or external action may be supplied.
      const next = {
        ...row,
        state: "enabled",
        reason: "activity_recheck_requested",
        failure: null,
        nextDueAt: now,
        epoch: row.epoch + 1,
        revision: row.revision + 1,
        updatedAt: now,
      };
      tracking.markResume(this.db, next);
      return this.#put(next);
    });
  }

  #block(watch, reason) {
    if (!["enabled", "finishing"].includes(watch.state)) return watch;
    this.#revoke(watch, reason);
    return this.#put({
      ...watch,
      state: "blocked",
      nextDueAt: null,
      reason,
      test: null,
      epoch: watch.epoch + 1,
      revision: watch.revision + 1,
      updatedAt: this.now(),
    });
  }

  expire(watch, now) {
    return this.#write(() => {
      const current = this.get(watch.id);
      if (current?.epoch !== watch.epoch || current.state !== "enabled") return;
      this.#put({
        ...current,
        state: "completed",
        nextDueAt: null,
        reason: "deadline",
        revision: current.revision + 1,
        updatedAt: now,
      });
    });
  }

  #backlog(watchId, daily = false) {
    if (!daily)
      return this.db
        .prepare(`SELECT count(*) AS count FROM events WHERE watch_id=? AND state IN ${PENDING}`)
        .get(watchId).count;
    // Members require no independent action. Bound retained evidence too,
    // including manual bursts and failed deliveries spanning several days.
    const { total, leaders } = this.db
      .prepare(`SELECT count(*) AS total, count(*) FILTER (WHERE state!='digest_member') AS leaders
      FROM events WHERE watch_id=? AND state IN ${PENDING}`)
      .get(watchId);
    return total >= MAX_HISTORY ? MAX_PENDING : leaders;
  }

  eventWatches(triggerId = null) {
    this.#ready();
    return this.db
      .prepare(`SELECT data FROM watches WHERE state IN ('enabled','finishing')
      AND json_extract(data,'$.definition.source.kind') IN ('composio_trigger','connector_event')
      AND (? IS NULL OR json_extract(data,'$.binding.triggerId')=?)`)
      .all(triggerId, triggerId)
      .map(parse);
  }

  seenMail(watch, id) {
    this.#ready();
    return !!this.db
      .prepare("SELECT 1 FROM composio_receipts WHERE watch_id=? AND event_key=?")
      .get(watch.id, digest([watch.id, watch.binding.scope, "gmail", id]));
  }

  updateMailSync(id, epoch, patch) {
    return this.#write(() => {
      const watch = this.get(id);
      if (watch?.epoch !== epoch || !["enabled", "finishing"].includes(watch.state)) return null;
      return this.#put({ ...watch, mailSync: { ...watch.mailSync, ...patch } });
    });
  }

  acceptEvent(watch, incoming, evidence) {
    const now = this.now();
    if (
      incoming.occurredAt < watch.anchorAt ||
      incoming.occurredAt < now - RETAIN_MS ||
      (watch.definition.deadlineAt ?? Infinity) <= now
    )
      return;
    const deliveryKey = digest([watch.id, watch.binding.scope, incoming.triggerId, incoming.id]);
    const key =
      isGmail(watch.definition.source) && incoming.data.gmailId
        ? digest([watch.id, watch.binding.scope, "gmail", incoming.data.gmailId])
        : evidence?.resource
          ? digest([
              watch.id,
              watch.binding.scope,
              evidence.resource.provider,
              evidence.resource.id,
            ])
          : deliveryKey;
    return this.#write(() => {
      if (
        this.db
          .prepare("SELECT 1 FROM composio_receipts WHERE watch_id=? AND event_key IN (?,?)")
          .get(watch.id, key, deliveryKey)
      ) {
        if (key !== deliveryKey)
          this.db
            .prepare("INSERT OR IGNORE INTO composio_receipts VALUES(?,?,?)")
            .run(watch.id, key, incoming.occurredAt);
        return;
      }
      if (evidence && this.#backlog(watch.id) >= MAX_PENDING) fail("WATCH_CAPACITY");
      this.db.prepare("DELETE FROM composio_receipts WHERE occurred_at<?").run(now - RETAIN_MS);
      this.db
        .prepare("INSERT INTO composio_receipts VALUES(?,?,?)")
        .run(watch.id, key, incoming.occurredAt);
      const check = {
        id: key,
        watchId: watch.id,
        epoch: watch.epoch,
        version: watch.version,
        scheduledAt: incoming.occurredAt,
        startedAt: now,
        finishedAt: now,
        outcome: evidence ? "hit" : "silent",
        reason: null,
        eventId: null,
        coverageGap: false,
      };
      this.db
        .prepare(
          "INSERT INTO checks(id,watch_id,epoch,slot_at,created_at,state,data) VALUES(?,?,?,NULL,?,?,?)",
        )
        .run(key, watch.id, watch.epoch, now, check.outcome, JSON.stringify(check));
      const saved = this.require(watch.id);
      if (watch.epoch !== saved.epoch || !["enabled", "finishing"].includes(saved.state))
        fail("WATCH_CANCELED");
      const event = this.#recordOutcome(
        saved,
        check,
        {
          outcome: check.outcome,
          reason: evidence ? "matched" : "filtered",
          checkpoint: { observedAt: now },
          evidence,
        },
        now,
      );
      this.#trim(watch.id, now);
      return event;
    });
  }

  signalPull(watch, id) {
    return this.#write(() => {
      const current = this.get(watch.id);
      const now = this.now();
      const key = digest([watch.id, watch.epoch, id]);
      if (
        current?.epoch !== watch.epoch ||
        current.state !== "enabled" ||
        current.definition.source.kind !== "github_pr" ||
        current.hints?.includes(key) ||
        (current.definition.deadlineAt ?? Infinity) <= now
      )
        return false;
      // Coalesce bursts and retain backoff. Do not reuse a scheduled slot
      // even if the wall clock has not advanced during webhook delivery.
      const due = Math.max(
        now,
        (current.checkpoint?.observedAt ?? current.anchorAt) + 60_000,
        current.failure?.until ?? 0,
      );
      this.#put({
        ...current,
        hints: [...(current.hints ?? []).slice(-63), key],
        nextDueAt: Math.min(current.nextDueAt, due),
      });
      return true;
    });
  }

  claim(id, now, manualId = null, operationId = null) {
    return this.#write(() => {
      const watch = this.require(id);
      const previous = manualId ? this.manualCheck(watch.id, operationId) : null;
      if (previous) return { check: previous, start: false };
      if (
        watch.state !== "enabled" ||
        (watch.definition.deadlineAt ?? Infinity) <= now ||
        (!manualId && (watch.nextDueAt === null || watch.nextDueAt > now))
      )
        return null;
      const inflight = parse(
        this.db.prepare("SELECT data FROM checks WHERE watch_id=? AND state='reading'").get(id),
      );
      if (inflight) {
        if (operationId) this.#recordCheckAlias(watch.id, operationId, inflight.id);
        return { check: inflight, start: false };
      }
      if (this.#backlog(id, !!watch.definition.dailyDigest) >= MAX_PENDING) {
        this.#put({ ...watch, nextDueAt: now + 60_000, reason: "delivery_backlog" });
        return null;
      }
      const slotAt = manualId ? null : watch.nextDueAt;
      const existing =
        slotAt === null
          ? null
          : this.db
              .prepare("SELECT id FROM checks WHERE watch_id=? AND epoch=? AND slot_at=?")
              .get(watch.id, watch.epoch, slotAt);
      if (!manualId) this.#put({ ...watch, nextDueAt: nextSlot(watch, now), reason: null });
      if (existing) return null;
      const check = {
        id: manualId ?? digest([watch.id, watch.epoch, slotAt]),
        watchId: watch.id,
        version: watch.version,
        epoch: watch.epoch,
        scheduledAt: slotAt ?? now,
        startedAt: now,
        finishedAt: null,
        outcome: "reading",
        reason: null,
        eventId: null,
        coverageGap:
          slotAt !== null &&
          watch.definition.intervalMs !== null &&
          now - slotAt >= watch.definition.intervalMs,
      };
      this.db
        .prepare(
          "INSERT INTO checks(id,watch_id,epoch,slot_at,created_at,state,data) VALUES(?,?,?,?,?,?,?)",
        )
        .run(check.id, watch.id, watch.epoch, slotAt, now, "reading", JSON.stringify(check));
      tracking.recordRead(this.db, watch, check.id, !manualId && !!watch.failure, !!manualId);
      if (operationId) this.#recordCheckAlias(watch.id, operationId, check.id);
      this.#trim(watch.id, now);
      return { check, watch, start: true };
    });
  }

  // Mark the secondary read before dispatch. If the process exits or the
  // task is revoked in flight, the check still accounts for both sources.
  startAdditionalRead(check) {
    this.#write(() => {
      const result = this.db
        .prepare(`UPDATE checks SET data=json_set(data,'$.additionalReads',1)
        WHERE id=? AND watch_id=? AND epoch=? AND state='reading' AND json_extract(data,'$.additionalReads') IS NULL`)
        .run(check.id, check.watchId, check.epoch);
      if (result.changes !== 1) fail("WATCH_CANCELED");
    });
    check.additionalReads = 1;
  }

  #settleCheck(check, outcome, reason, now, eventId = null) {
    this.db
      .prepare("UPDATE checks SET state=?,data=? WHERE id=?")
      .run(
        outcome,
        JSON.stringify({ ...check, outcome, reason, finishedAt: now, eventId }),
        check.id,
      );
  }

  getCheck(id) {
    this.#ready();
    return parse(this.db.prepare("SELECT data FROM checks WHERE id=?").get(id));
  }

  #checkAliasId(watchId, operationId) {
    return `check:${digest([watchId, operationId])}`;
  }

  manualCheck(watchId, operationId) {
    this.#ready();
    return parse(
      this.db
        .prepare("SELECT data FROM operations WHERE id=?")
        .get(this.#checkAliasId(watchId, operationId)),
    );
  }

  #recordCheckAlias(watchId, operationId, checkId) {
    const key = this.#checkAliasId(watchId, operationId);
    const now = this.now();
    this.#pruneOperations(now);
    this.db
      .prepare("INSERT INTO operations VALUES(?,?,?,?,?)")
      .run(key, watchId, checkId, now, JSON.stringify({ id: checkId }));
  }

  rememberCheck(watchId, operationId, checkId) {
    return this.#write(() => {
      const previous = this.manualCheck(watchId, operationId);
      if (previous) return previous.id;
      if (this.getCheck(checkId)?.watchId !== watchId) fail("WATCH_CONFLICT");
      this.#recordCheckAlias(watchId, operationId, checkId);
      return checkId;
    });
  }

  #trim(id, now) {
    this.db
      .prepare(`DELETE FROM checks WHERE watch_id=? AND state!='reading' AND
      NOT EXISTS (SELECT 1 FROM events WHERE events.id=json_extract(checks.data,'$.eventId') AND events.state IN ${PENDING}) AND
      (created_at<? OR seq <= (SELECT coalesce(max(seq),0) FROM (
        SELECT seq FROM checks WHERE watch_id=? ORDER BY seq DESC LIMIT 1 OFFSET ${MAX_HISTORY})))`)
      .run(id, now - RETAIN_MS, id);
    this.db
      .prepare(`DELETE FROM events WHERE watch_id=? AND state NOT IN ${PENDING} AND
      (created_at<? OR seq <= (SELECT coalesce(max(seq),0) FROM (
        SELECT seq FROM events WHERE watch_id=? ORDER BY seq DESC LIMIT 1 OFFSET ${MAX_HISTORY})))`)
      .run(id, now - RETAIN_MS, id);
    archive.prune(this.db, now, id);
  }

  // Reserve before each external read or model submission. An interruption
  // can lose a reservation but cannot replay the same model request.
  chargeInvestigation(watch, unit, evidence = null, eventId = null) {
    return this.#write(() => {
      const saved = this.require(watch.id);
      if (
        saved.epoch !== watch.epoch ||
        saved.version !== watch.version ||
        !isInvestigation(saved.definition.source) ||
        !["calls", "wakes", "reviews"].includes(unit)
      )
        fail("WATCH_CANCELED");
      if (eventId) {
        const event = this.event(eventId);
        if (
          unit !== "reviews" ||
          event?.state !== "reviewing" ||
          event.watchId !== watch.id ||
          event.review.mode !== "agent_run" ||
          event.evidence.version !== evidence.version
        )
          fail("WATCH_CANCELED");
        if (event.investigationReserved) return;
        this.#putEvent({ ...event, investigationReserved: true });
      }
      const budget = { calls: 0, wakes: 0, reviews: 0, ...saved.budget };
      if (!Number.isSafeInteger(budget[unit]) || budget[unit] < 0 || ++budget[unit] > LIMITS[unit])
        fail("WATCH_BUDGET_EXHAUSTED");
      let checkpoint = saved.checkpoint;
      if (unit === "reviews") {
        if (
          saved.state !== "enabled" ||
          !evidence ||
          checkpoint?.pendingVersion !== evidence.version ||
          checkpoint.submitted.includes(evidence.version)
        )
          fail("WATCH_VERSION_CHANGED");
        if (checkpoint.submitted.length >= LIMITS.versions) fail("WATCH_CAPACITY");
        checkpoint = { ...checkpoint, submitted: [...checkpoint.submitted, evidence.version] };
      }
      this.#put({ ...saved, budget, checkpoint });
    });
  }

  stopInvestigation(watch, reason) {
    this.#write(() => {
      const saved = this.get(watch.id);
      if (
        saved?.epoch !== watch.epoch ||
        saved.state !== "enabled" ||
        !isInvestigation(saved.definition.source)
      )
        return;
      this.#revoke(saved, reason);
      this.#put({
        ...saved,
        state: reason === "WATCH_BUDGET_EXHAUSTED" ? "paused" : "completed",
        nextDueAt: null,
        reason,
        epoch: saved.epoch + 1,
        revision: saved.revision + 1,
        updatedAt: this.now(),
      });
    });
  }

  settle(check, evaluation, { error = null, retryAt = null, budgetWait = false } = {}) {
    return this.#write(() => {
      const watch = this.get(check.watchId);
      if (
        watch?.state !== "enabled" ||
        watch.epoch !== check.epoch ||
        watch.version !== check.version ||
        this.db.prepare("SELECT state FROM checks WHERE id=?").get(check.id)?.state !== "reading"
      )
        return null;
      const now = this.now();
      if ((watch.definition.deadlineAt ?? Infinity) <= now) {
        this.#settleCheck(check, "canceled", "deadline", now);
        this.#put({
          ...watch,
          state: "completed",
          nextDueAt: null,
          reason: "deadline",
          revision: watch.revision + 1,
          updatedAt: now,
        });
        return null;
      }
      if (error) {
        const activity = watch.definition.source.kind === "github_activity";
        const waitingForBudget =
          activity && budgetWait && error === "WATCH_RATE_LIMITED" && retryAt > now;
        const count = (watch.failure?.count ?? 0) + Number(!waitingForBudget);
        const sameCode = watch.failure?.code === error ? (watch.failure.sameCode ?? 1) + 1 : 1;
        const daily = watch.definition.predicate.op === "missing_daily";
        const missing = daily || watch.definition.predicate.op === "missing_at";
        const cutoff = daily ? watch.checkpoint.dueAt : watch.definition.predicate.at;
        const incomplete = (missing || activity) && now >= cutoff;
        const blocked =
          (incomplete && (!activity || error === "WATCH_EVIDENCE_INCOMPLETE" || count >= 3)) ||
          ["WATCH_SOURCE_DENIED", "WATCH_TARGET_INVALID"].includes(error) ||
          (error === "WATCH_SOURCE_INVALID" && sameCode >= 3);
        const until = Math.max(
          retryAt ?? 0,
          now + Math.min(3_600_000, 60_000 * 2 ** Math.min(6, count - 1)),
        );
        this.#settleCheck(check, "error", error, now);
        if (error === "WATCH_TARGET_INVALID") this.#revoke(watch, error);
        this.#put({
          ...watch,
          state: blocked ? "blocked" : "enabled",
          nextDueAt: blocked
            ? null
            : Math.min(
                missing ? cutoff : (watch.definition.deadlineAt ?? Infinity),
                Math.max(watch.nextDueAt ?? 0, until),
              ),
          test: blocked ? null : watch.test,
          revision: watch.revision + Number(blocked),
          epoch: watch.epoch + Number(error === "WATCH_TARGET_INVALID"),
          reason:
            daily && incomplete && !["WATCH_TARGET_INVALID", "WATCH_SOURCE_DENIED"].includes(error)
              ? "coverage_gap"
              : error,
          checkpoint: watch.checkpoint
            ? {
                ...resetPending(watch.checkpoint),
                ...(missing && { coverageGap: true }),
                ...(watch.definition.source.compareHistory && { suspect: null }),
                ...((watch.definition.source.kind === "workspace_file" ||
                  watch.definition.source.comparePath) && { stamp: null, since: null }),
              }
            : null,
          failure: { count, sameCode, code: error, until },
        });
        return null;
      }
      return this.#recordOutcome(watch, check, evaluation, now);
    });
  }

  #recordOutcome(watch, check, evaluation, now) {
    if (isInvestigation(watch.definition.source) && watch.checkpoint) {
      // An asynchronous probe may predate a review reservation or failure.
      // Keep the latest transaction's deduplication state when it settles.
      const saved = watch.checkpoint;
      const checkpoint = { ...evaluation.checkpoint, submitted: saved.submitted ?? [] };
      if (
        evaluation.reason === "already_observed" &&
        checkpoint.pendingVersion !== saved.pendingVersion
      )
        checkpoint.pendingVersion = null;
      if (evaluation.evidence && checkpoint.submitted.includes(evaluation.evidence.version)) {
        evaluation = { outcome: "no_change", reason: "already_observed", checkpoint };
      } else evaluation = { ...evaluation, checkpoint };
    }
    const eventId = evaluation.outcome === "hit" ? digest([watch.id, check.id]) : null;
    const finishing = eventId && watch.definition.stopAfterDelivery && watch.state !== "finishing";
    this.#settleCheck(check, evaluation.outcome, evaluation.reason, now, eventId);
    if (
      isInvestigation(watch.definition.source) &&
      (evaluation.terminal ||
        watch.checkpoint?.sha !== evaluation.checkpoint.sha ||
        watch.checkpoint?.baseSha !== evaluation.checkpoint.baseSha ||
        watch.checkpoint?.stamp !== evaluation.checkpoint.stamp)
    ) {
      this.#revoke(watch, "WATCH_VERSION_CHANGED");
    }
    if (evaluation.blocked) {
      this.#put({
        ...watch,
        state: "blocked",
        nextDueAt: null,
        test: null,
        checkpoint: evaluation.checkpoint,
        reason: evaluation.reason,
        revision: watch.revision + 1,
        updatedAt: now,
        failure: null,
      });
      return null;
    }
    if (evaluation.terminal) {
      this.#put({
        ...watch,
        state: "completed",
        nextDueAt: null,
        checkpoint: evaluation.checkpoint,
        reason: evaluation.reason,
        epoch: watch.epoch + 1,
        revision: watch.revision + 1,
        updatedAt: now,
        failure: null,
      });
      return null;
    }
    let nextDueAt = watch.nextDueAt;
    if (watch.definition.predicate.op === "missing_daily") {
      nextDueAt = Math.min(nextDueAt, evaluation.checkpoint.dueAt);
    }
    if (
      (watch.definition.predicate.op === "missing_at" ||
        watch.definition.source.kind === "github_activity") &&
      !eventId
    ) {
      nextDueAt = Math.min(nextDueAt, watch.definition.predicate.at);
    }
    if (watch.definition.source.comparePath && evaluation.reason === "waiting_for_stability") {
      nextDueAt = Math.min(nextDueAt, now + 30_000);
    }
    if (
      watch.definition.source.kind === "heartbeat_file" &&
      evaluation.checkpoint.baseline.value === false
    ) {
      nextDueAt = Math.min(
        nextDueAt,
        evaluation.checkpoint.heartbeatAt + watch.definition.predicate.durationMs,
      );
    }
    this.#put({
      ...watch,
      checkpoint: evaluation.checkpoint,
      failure: null,
      reason: evaluation.reason,
      state: finishing ? "finishing" : watch.state,
      nextDueAt: finishing ? null : nextDueAt,
      revision: watch.revision + Number(Boolean(finishing)),
      updatedAt:
        finishing ||
        watch.definition.source.compareHistory ||
        isInvestigation(watch.definition.source)
          ? now
          : watch.updatedAt,
    });
    if (!eventId) return null;
    const held = watch.state === "finishing";
    let batch = null;
    if (
      watch.definition.action !== "agent_run" &&
      evaluation.evidence.mail &&
      watch.mailDelivery === "digest" &&
      !watch.definition.stopAfterDelivery
    ) {
      const open = parse(
        this.db
          .prepare(
            "SELECT data FROM events WHERE watch_id=? AND state='review_queued' AND json_extract(data,'$.epoch')=? AND json_extract(data,'$.batch.until')>? ORDER BY seq DESC LIMIT 1",
          )
          .get(watch.id, watch.epoch, now),
      );
      batch = open?.batch ?? { id: eventId, until: now + 60000 };
    }
    const rule =
      !held &&
      (watch.definition.action === "rule_notify" ||
        (watch.definition.action !== "agent_run" &&
          watch.definition.diagnosticLog &&
          evaluation.evidence.stale === false));
    const event = {
      id: eventId,
      watchId: watch.id,
      watchName: watch.definition.name,
      epoch: watch.epoch,
      version: watch.version,
      state: held ? "waiting_for_prior_hit" : rule ? "pending" : "review_queued",
      ...(rule && { review: ruleReceipt(watch.definition, evaluation.evidence, now) }),
      reason: null,
      attempts: 0,
      ...(batch && { batch }),
      nextAt: held ? null : (batch?.until ?? now),
      createdAt: now,
      evidence: evaluation.evidence,
      receipt: null,
      target: watch.target,
    };
    if (watch.definition.dailyDigest) {
      const leader = parse(
        this.db
          .prepare(`SELECT data FROM events WHERE watch_id=? AND state='pending' AND next_at>?
        AND json_extract(data,'$.epoch')=? AND json_extract(data,'$.batch.daily')=1
        AND json_extract(data,'$.batch.until')>? ORDER BY seq DESC LIMIT 1`)
          .get(watch.id, now, watch.epoch, now),
      );
      const stats = aggregate(
        leader?.dailyStats,
        event,
        check.coverageGap || evaluation.reason === "coverage_gap",
      );
      if (leader) {
        this.#putEvent({ ...leader, dailyStats: stats });
        Object.assign(event, {
          state: "digest_member",
          leaderId: leader.id,
          batch: leader.batch,
          nextAt: null,
        });
      } else {
        const until = dailyCutoff(watch.definition.dailyDigest, now);
        Object.assign(event, {
          batch: { id: eventId, until, daily: true },
          dailyStats: stats,
          nextAt: until,
        });
      }
    }
    this.db
      .prepare("INSERT INTO events(id,watch_id,created_at,state,next_at,data) VALUES(?,?,?,?,?,?)")
      .run(event.id, watch.id, now, event.state, event.nextAt, JSON.stringify(event));
    return event;
  }

  #putEvent(event) {
    this.db
      .prepare("UPDATE events SET state=?,next_at=?,data=? WHERE id=?")
      .run(event.state, event.nextAt, JSON.stringify(event), event.id);
    return event;
  }

  event(id) {
    this.#ready();
    return parse(this.db.prepare("SELECT data FROM events WHERE id=?").get(id));
  }

  // A terminal event failure needs attention even if the watch is still
  // finishing. Leave the receipt and the retryable evidence in place.
  trackingIssue(watch) {
    return this.trackingProblem(watch)?.reason ?? null;
  }

  #issueQueries = new WeakMap();

  trackingProblem(watch) {
    this.#ready();
    if (
      watch.definition.action === "agent_run" &&
      ["enabled", "finishing", "completed"].includes(watch.state)
    ) {
      const partial = parse(
        this.db
          .prepare(`SELECT data FROM events WHERE watch_id=? AND state='published' AND json_extract(data,'$.epoch')=?
        AND json_array_length(data,'$.execution.missing')>0 AND json_extract(data,'$.supplementId') IS NULL ORDER BY seq LIMIT 1`)
          .get(watch.id, watch.epoch),
      );
      const failed = parse(
        this.db
          .prepare(`SELECT data FROM events WHERE watch_id=? AND state='review_failed'
        AND json_extract(data,'$.epoch')=? AND json_extract(data,'$.supplementOf') IS NOT NULL ORDER BY seq LIMIT 1`)
          .get(watch.id, watch.epoch),
      );
      if (failed)
        return { reason: failed.reason ?? "WATCH_MAIL_EVIDENCE", retryEventId: failed.id };
      if (partial) return { reason: "WATCH_MAIL_EVIDENCE", retryEventId: partial.id };
    }
    if (!["enabled", "finishing"].includes(watch.state)) return null;
    let queries = this.#issueQueries.get(this.db);
    if (!queries) {
      queries = {
        current: this.db.prepare(`SELECT e.data
        FROM events e JOIN watches w ON w.id=e.watch_id
        WHERE e.watch_id=? AND w.state IN ('enabled','finishing') AND e.next_at IS NULL
          AND (e.state IN ('review_failed','review_uncertain','blocked','needs_verification')
            OR (w.state='finishing' AND e.state='canceled' AND json_extract(e.data,'$.reason')='WATCH_SOURCE_DENIED'))
          AND json_extract(w.data,'$.epoch')=? AND json_extract(e.data,'$.epoch')=?
          AND json_extract(e.data,'$.version')=?
        ORDER BY e.seq DESC LIMIT 1`),
      };
      this.#issueQueries.set(this.db, queries);
    }
    const issue = parse(queries.current.get(watch.id, watch.epoch, watch.epoch, watch.version));
    if (
      !issue &&
      watch.state === "finishing" &&
      watch.definition.source.kind === "github_activity"
    ) {
      queries.verification ??= this.db.prepare(`SELECT next_at AS nextCheckAt FROM events
        WHERE watch_id=? AND state='pending' AND next_at>? AND json_extract(data,'$.reason') IS NOT NULL
          AND json_extract(data,'$.epoch')=? AND json_extract(data,'$.version')=? ORDER BY seq DESC LIMIT 1`);
      return queries.verification.get(watch.id, this.now(), watch.epoch, watch.version) ?? null;
    }
    if (!issue) return null;
    const reason =
      issue.state === "review_uncertain"
        ? "WATCH_REVIEW_UNCERTAIN"
        : typeof issue.reason === "string" && Object.hasOwn(MESSAGES, issue.reason)
          ? issue.reason
          : issue.state === "review_failed"
            ? "WATCH_REVIEW_UNAVAILABLE"
            : "WATCH_DELIVERY_UNAVAILABLE";
    return {
      reason,
      ...(this.#canRetryTracking(watch, issue, queries) && { retryEventId: issue.id }),
    };
  }

  #canRetryTracking(watch, event, queries) {
    // A panel command must never start a second submission, replay an
    // ambiguous receipt, or use a different conversation's evidence.
    if (
      !watch.binding ||
      watch.target.kind !== "chat" ||
      !event?.target ||
      !event.evidence ||
      event.watchId !== watch.id ||
      event.version !== watch.version ||
      event.epoch !== watch.epoch ||
      digest(event.target) !== digest(watch.target) ||
      event.receipt !== null ||
      event.publishedAt != null ||
      event.reconcileOnly ||
      event.leaderId ||
      event.nextAt !== null ||
      (event.dailyStats && event.batch.until > this.now()) ||
      (isInvestigation(watch.definition.source) &&
        (!event.evidence.version ||
          watch.checkpoint?.pendingVersion !== event.evidence.version ||
          !Array.isArray(watch.checkpoint.submitted) ||
          watch.checkpoint.submitted.includes(event.evidence.version) ||
          watch.checkpoint.submitted.length >= LIMITS.versions ||
          (watch.budget?.reviews ?? 0) >= LIMITS.reviews ||
          (watch.budget?.calls ?? 0) >= LIMITS.calls))
    )
      return false;
    const review = event.review;
    if (watch.definition.action === "agent_run")
      return (
        (event.state === "blocked" && !!review?.decision) ||
        (event.state === "review_failed" && !event.execution?.runId)
      );
    if (!at(review?.finishedAt)) return false;
    if (event.state === "blocked") {
      if (
        event.reason !== "WATCH_DELIVERY_UNAVAILABLE" ||
        !(event.attempts >= 4) ||
        review.decision !== "report" ||
        !review.note
      )
        return false;
      if (
        watch.definition.action === "rule_notify" ||
        (watch.definition.diagnosticLog && review.mode === "rule_notify")
      )
        return review.mode === "rule_notify";
      if (!review.conversationHash) return false;
    } else if (
      event.state !== "review_failed" ||
      ![
        "WATCH_REVIEW_INVALID",
        "WATCH_REVIEW_CONTEXT_CHANGED",
        "WATCH_REVIEW_ROUTE_CHANGED",
      ].includes(event.reason) ||
      review.decision !== null ||
      !review.operationId
    )
      return false;
    // Delivery can require re-review when the conversation has changed.
    if (watch.definition.action !== "agent_review") return false;
    const day = Math.floor(this.now() / DAY_MS) * DAY_MS;
    queries.budget ??=
      this.db.prepare(`SELECT count(*) AS profile, count(CASE WHEN watch_id=? THEN 1 END) AS watch,
      (SELECT count(*) FROM events WHERE watch_id=? AND state IN ${PENDING}) AS pending
      FROM review_attempts WHERE profile_id=? AND started_at>=? AND started_at<?`);
    const usage = queries.budget.get(watch.id, watch.id, watch.target.profileId, day, day + DAY_MS);
    return (
      usage.profile < REVIEW_LIMITS.perProfile &&
      usage.watch < REVIEW_LIMITS.perWatch &&
      (event.state === "blocked" || usage.pending < MAX_PENDING)
    );
  }

  #pendingEvents(now, limit, review, dispatchAgentRuns = true) {
    this.#ready();
    // Apply rollback before ranking so queued Agent runs cannot displace
    // every eligible review on the same profile.
    const eligible = dispatchAgentRuns
      ? ""
      : "AND json_extract(w.data,'$.definition.action') IS NOT 'agent_run'";
    const ready = review
      ? "e.state='review_queued'"
      : "e.state IN ('pending','writing','needs_verification')";
    return this.db
      .prepare(`WITH candidates AS (
      SELECT e.seq,e.next_at,row_number() OVER (PARTITION BY w.profile_id ORDER BY e.next_at,e.seq) AS turn
      FROM events e JOIN watches w ON w.id=e.watch_id WHERE ${ready} ${eligible} AND e.next_at<=?)
      SELECT e.data FROM candidates c JOIN events e ON e.seq=c.seq
      ORDER BY c.turn,c.next_at,c.seq LIMIT ?`)
      .all(now, limit)
      .map(parse);
  }

  pendingReviews(now, limit, dispatchAgentRuns = true) {
    return this.#pendingEvents(now, limit, true, dispatchAgentRuns);
  }

  reviewGroup(event) {
    if (!event.batch) return [event];
    const rows = this.db
      .prepare(
        "SELECT data FROM events WHERE watch_id=? AND state='review_queued' AND json_extract(data,'$.batch.id')=? AND next_at<=? ORDER BY seq LIMIT 5",
      )
      .all(event.watchId, event.batch.id, this.now())
      .map(parse);
    const group = [];
    let bytes = 0;
    for (const row of rows) {
      const size = Buffer.byteLength(JSON.stringify(row.evidence)) + 250;
      if (group.length && bytes + size > REVIEW_LIMITS.maxEvidenceBytes - 900) break;
      bytes += size;
      group.push(row);
    }
    return group;
  }

  latestExecution(watch) {
    return parse(
      this.db
        .prepare(
          "SELECT data FROM events WHERE watch_id=? AND json_extract(data,'$.version')=? AND json_extract(data,'$.epoch')=? ORDER BY seq DESC LIMIT 1",
        )
        .get(watch.id, watch.version, watch.epoch),
    );
  }

  prepareExecutionRetry(eventId, operationId) {
    this.#write(() => {
      const row = this.event(eventId);
      const failures = row?.evidenceFailures ?? 0;
      const delay = [30000, 120000, 600000][failures];
      if (
        delay &&
        row?.state === "reviewing" &&
        row.review.operationId === operationId &&
        !row.execution?.runId
      )
        this.#putEvent({
          ...row,
          state: "review_queued",
          evidenceFailures: failures + 1,
          nextAt: this.now() + delay,
        });
    });
  }

  updateExecution(eventId, operationId, patch) {
    return this.#write(() => {
      const row = this.event(eventId);
      if (
        row?.state !== "reviewing" ||
        row.review.mode !== "agent_run" ||
        row.review.operationId !== operationId
      )
        fail("WATCH_CANCELED");
      return this.#putEvent({ ...row, execution: { ...row.execution, ...patch } });
    });
  }

  claimReview(eventId, route, unavailable = null, companions = []) {
    return this.#write(() => {
      const event = this.event(eventId);
      if (event?.state !== "review_queued") return null;
      const group = [event, ...companions.map((id) => this.event(id))];
      if (
        group.length > 5 ||
        group
          .slice(1)
          .some(
            (row) =>
              !event.batch ||
              row?.batch?.id !== event.batch.id ||
              row.watchId !== event.watchId ||
              row.epoch !== event.epoch ||
              row.state !== "review_queued",
          )
      )
        return null;
      const watch = this.get(event.watchId);
      if (
        !watch ||
        watch.epoch !== event.epoch ||
        watch.version !== event.version ||
        !["agent_run", "agent_review"].includes(watch.definition.action) ||
        !["enabled", "finishing", "completed"].includes(watch.state)
      ) {
        this.#putEvent({ ...event, state: "canceled", reason: "WATCH_CANCELED", nextAt: null });
        return null;
      }
      const full = watch.definition.action === "agent_run";
      if (full && event.supplementOf && !unavailable) {
        // A supplement resumes the original file import. It owns no model
        // reservation and can retry after a one-shot watch has completed.
        return this.#putEvent({
          ...event,
          state: "reviewing",
          nextAt: null,
          reason: null,
          review: {
            mode: "agent_run",
            operationId: "watch-event-" + event.id,
            startedAt: this.now(),
            decision: null,
            attempts: 0,
          },
        });
      }
      if (full && event.review?.mode === "agent_run" && !unavailable && route) {
        return this.#putEvent({ ...event, state: "reviewing", nextAt: null, reason: null });
      }
      const now = this.now();
      const day = now - (now % DAY_MS);
      const profileId = watch.target.profileId;
      const usage = this.db
        .prepare(`SELECT count(*) AS profile, count(CASE WHEN watch_id=? THEN 1 END) AS watch
        FROM review_attempts WHERE profile_id=? AND started_at>=? AND started_at<?`)
        .get(watch.id, profileId, day, day + DAY_MS);
      const reason =
        unavailable ??
        (!route
          ? "WATCH_REVIEW_UNAVAILABLE"
          : usage.profile >= REVIEW_LIMITS.perProfile || usage.watch >= REVIEW_LIMITS.perWatch
            ? "WATCH_REVIEW_LIMITED"
            : null);
      if (reason) {
        if (
          watch.definition.diagnosticLog &&
          ["WATCH_REVIEW_LIMITED", "WATCH_REVIEW_UNAVAILABLE"].includes(reason)
        ) {
          this.#diagnosticFact(
            event,
            watch,
            reason === "WATCH_REVIEW_LIMITED" ? "quota_exhausted" : "model_unavailable",
          );
          return null;
        }
        for (const row of group)
          this.#putEvent({ ...row, state: "review_failed", reason, nextAt: null });
        this.#finalizeDigest(event);
        return null;
      }
      const attempts = (event.review?.attempts ?? 0) + 1;
      const operationId = full ? "watch-event-" + event.id : `watch-review-${event.id}-${attempts}`;
      this.db.prepare("DELETE FROM review_attempts WHERE started_at<?").run(now - RETAIN_MS);
      this.db
        .prepare(
          "INSERT INTO review_attempts(operation_id,watch_id,profile_id,started_at) VALUES(?,?,?,?)",
        )
        .run(operationId, watch.id, profileId, now);
      const claimed = group.map((row) =>
        this.#putEvent({
          ...row,
          state: "reviewing",
          reason: null,
          nextAt: null,
          review: {
            ...(full && { mode: "agent_run" }),
            operationId,
            fingerprint: route.fingerprint,
            bindingId: route.bindingId,
            runtime: route.runtime,
            ...(!full && isGmail(watch.definition.source) && { preparingMail: true }),
            requestedModel: route.model,
            model: null,
            attempts: (row.review?.attempts ?? 0) + 1,
            startedAt: now,
            finishedAt: null,
            usage: null,
            decision: null,
            note: null,
          },
        }),
      );
      return claimed[0];
    });
  }

  // A notification is a model call, but never a second check, investigation
  // or mail action. Use the same per-Agent and per-task budget as reviews.
  claimNoticeModel(watchId, profileId, noticeId) {
    return this.#write(() => {
      const now = this.now(),
        day = now - (now % DAY_MS);
      const operationId = "watch-notice-" + digest([profileId, watchId, noticeId]);
      const usage = this.db
        .prepare(`SELECT count(*) AS profile, count(CASE WHEN watch_id=? THEN 1 END) AS watch
        FROM review_attempts WHERE profile_id=? AND started_at>=? AND started_at<?`)
        .get(watchId, profileId, day, day + DAY_MS);
      if (usage.profile >= REVIEW_LIMITS.perProfile || usage.watch >= REVIEW_LIMITS.perWatch)
        return { reason: "quota_exhausted" };
      // After a crash between dispatch and saving the copy, use the verified
      // fact. Do not submit the same generation again.
      this.db.prepare("DELETE FROM review_attempts WHERE started_at<?").run(now - RETAIN_MS);
      const inserted = this.db
        .prepare(
          "INSERT OR IGNORE INTO review_attempts(operation_id,watch_id,profile_id,started_at) VALUES(?,?,?,?)",
        )
        .run(operationId, watchId, profileId, now);
      return inserted.changes ? { operationId } : { reason: "outcome_unknown" };
    });
  }

  finishNoticeModel(operationId, usage) {
    const tokens = (n) => (Number.isSafeInteger(n) && n >= 0 ? n : null);
    this.#write(() =>
      this.db
        .prepare("UPDATE review_attempts SET input_tokens=?,output_tokens=? WHERE operation_id=?")
        .run(tokens(usage?.inputTokens), tokens(usage?.outputTokens), operationId),
    );
  }

  saveNoticeCopy(event, copy) {
    return this.#write(() => {
      const live = this.event(event.id);
      if (
        !live ||
        live.copy ||
        live.review?.mode !== "rule_notify" ||
        live.reconcileOnly ||
        digest(live) !== digest(event) ||
        this.get(event.watchId)?.epoch !== event.epoch
      )
        fail("WATCH_CANCELED");
      return this.#putEvent({ ...live, copy });
    });
  }

  recordReviewModel(eventId, operationId, model) {
    return this.#write(() => {
      const event = this.event(eventId);
      if (event?.state !== "reviewing" || event.review.operationId !== operationId)
        fail("WATCH_CANCELED");
      this.#putEvent({ ...event, review: { ...event.review, requestedModel: model } });
    });
  }

  markMailReviewSubmitted(group, operationId) {
    this.#write(() => {
      for (const row of group) {
        const current = this.event(row.id);
        if (current?.state !== "reviewing" || current.review.operationId !== operationId)
          fail("WATCH_CANCELED");
        this.#putEvent({ ...current, review: { ...current.review, preparingMail: false } });
      }
    });
  }

  #finalizeDigest(event) {
    if (!event.batch) return;
    const rows = this.db
      .prepare(
        "SELECT data FROM events WHERE watch_id=? AND json_extract(data,'$.batch.id')=? ORDER BY seq",
      )
      .all(event.watchId, event.batch.id)
      .map(parse);
    if (rows.some((row) => ["reviewing", "review_queued"].includes(row.state))) return;
    const approved = rows.filter((row) => row.state === "digest_report");
    if (!approved.length) return;
    const [leader, ...members] = approved;
    for (const row of members)
      this.#putEvent({ ...row, state: "digest_member", nextAt: null, leaderId: leader.id });
    this.#putEvent({
      ...leader,
      state: "pending",
      nextAt: this.now(),
      digestIds: approved.map((row) => row.id),
    });
  }

  settleReview(eventId, operationId, outcome) {
    return this.#write(() => this.#settleReview(eventId, operationId, outcome));
  }

  releaseReviewRows(rows, operationId) {
    this.#write(() => {
      for (const prior of rows) {
        const current = this.event(prior.id);
        if (current?.state === "reviewing" && current.review.operationId === operationId)
          this.#putEvent(prior);
      }
    });
  }

  settleReviewGroup(group, operationId, receipts, usage, generated) {
    return this.#write(() => {
      if (!generated)
        this.db.prepare("DELETE FROM review_attempts WHERE operation_id=?").run(operationId);
      group.forEach((event, index) => {
        const receipt = receipts[index];
        const current = !generated && this.event(event.id);
        if (
          current?.state === "reviewing" &&
          current.review.operationId === operationId &&
          (current.review.preparingMail ||
            (this.get(current.watchId)?.definition.comparePage && !receipt.uncertain))
        ) {
          const failures = current.evidenceFailures ?? 0;
          const backoff = (
            current.review.preparingMail ? [30000, 120000, 600000] : [30000, 120000]
          )[failures];
          if (
            receipt.uncertain ||
            (backoff &&
              ["WATCH_TIMEOUT", "WATCH_SOURCE_UNAVAILABLE", "WATCH_RATE_LIMITED"].includes(
                receipt.reason,
              ))
          ) {
            this.#putEvent({
              ...current,
              state: "review_queued",
              reason: receipt.reason,
              nextAt: this.now() + (receipt.uncertain ? 0 : backoff),
              evidenceFailures: failures + (receipt.uncertain ? 0 : 1),
            });
            return;
          }
        }
        this.#settleReview(event.id, operationId, {
          ...receipt,
          usage: index === 0 ? usage : null,
        });
      });
      return group.map((event) => this.event(event.id));
    });
  }

  #retireDiagnostic(event, now) {
    const watch = this.get(event.watchId);
    if (!watch?.definition.diagnosticLog || watch.epoch !== event.epoch) return;
    if (watch.state === "finishing") {
      const report = watch.definition.predicate.op === "missing_at";
      const expired = (watch.definition.deadlineAt ?? Infinity) <= now;
      const finished = report || expired;
      this.#put({
        ...watch,
        state: finished ? "completed" : "enabled",
        reason: report ? "file_present" : expired ? "deadline" : null,
        nextDueAt: finished ? null : now,
        revision: watch.revision + 1,
        updatedAt: now,
      });
    }
    return this.#putEvent({
      ...event,
      state: "canceled",
      reason: "WATCH_VERSION_CHANGED",
      review: null,
      nextAt: null,
    });
  }

  #diagnosticFact(event, watch, modelUnavailable = false) {
    const now = this.now();
    const review = ruleReceipt(watch.definition, event.evidence, now);
    review.note += "未能核实获准的日志，暂时无法判断原因。";
    return this.#putEvent({
      ...event,
      state: "pending",
      review,
      diagnosticUnavailable: true,
      ...(modelUnavailable && { modelUnavailable }),
      reason: null,
      nextAt: now,
    });
  }

  diagnosticFact(event) {
    return this.#write(() => {
      const live = this.event(event.id);
      const watch = this.get(event.watchId);
      if (
        !watch?.definition.diagnosticLog ||
        live?.state !== "pending" ||
        watch.epoch !== live.epoch ||
        live.review.diagnosticVersion !== event.review.diagnosticVersion ||
        !live.review.diagnosticVersion ||
        live.review.operationId !== event.review.operationId ||
        live.reconcileOnly
      )
        return null;
      return this.#diagnosticFact(live, watch);
    });
  }

  #settleReview(
    eventId,
    operationId,
    {
      diagnosticVersion,
      diagnosticUnavailable,
      modelUnavailable,
      decision = null,
      note = null,
      model = null,
      usage = null,
      reason = null,
      uncertain = false,
      conversationHash,
      comparisonHash,
      comparisons,
    },
  ) {
    if (usage)
      this.db
        .prepare("UPDATE review_attempts SET input_tokens=?,output_tokens=? WHERE operation_id=?")
        .run(usage.inputTokens, usage.outputTokens, operationId);
    const event = this.event(eventId);
    if (event?.state !== "reviewing" || event.review.operationId !== operationId) return null;
    const now = this.now();
    if (reason === "WATCH_VERSION_CHANGED" && this.get(event.watchId)?.definition.diagnosticLog)
      return this.#retireDiagnostic(event, now);
    if (diagnosticVersion !== undefined || diagnosticUnavailable) {
      const watch = this.get(event.watchId);
      if (!watch?.definition.diagnosticLog || event.epoch !== watch.epoch)
        fail("WATCH_REVIEW_INVALID");
      if (diagnosticUnavailable) return this.#diagnosticFact(event, watch, modelUnavailable);
      if (typeof diagnosticVersion !== "string" || !/^[0-9a-f]{64}$/u.test(diagnosticVersion))
        fail("WATCH_REVIEW_INVALID");
    }
    if (comparisonHash !== undefined || comparisons !== undefined) {
      const definition = this.get(event.watchId)?.definition;
      if (
        comparisonHash !== undefined &&
        (!definition?.comparePage ||
          typeof comparisonHash !== "string" ||
          !/^[0-9a-f]{64}$/u.test(comparisonHash))
      )
        fail("WATCH_REVIEW_INVALID");
      if (
        comparisons !== undefined &&
        (!Array.isArray(comparisons) ||
          comparisons.length !== definition?.compareOffers?.length ||
          !comparisons.every((row, index) => {
            const source = definition.compareOffers[index];
            return (
              fields(
                row,
                ["status", "seller", "url"],
                row?.status === "verified"
                  ? ["amount", "shipping", "difference", "currency", "freshAt"]
                  : [],
              ) &&
              row.seller === source.seller &&
              row.url === source.url &&
              (row.status === "unverified" ||
                (row.status === "verified" &&
                  Number.isSafeInteger(row.amount) &&
                  row.amount > 0 &&
                  row.currency === source.currency &&
                  row.difference === row.amount - event.evidence.offer?.amount &&
                  at(row.freshAt) &&
                  (row.shipping === null ||
                    (Number.isSafeInteger(row.shipping) && row.shipping >= 0))))
            );
          }))
      )
        fail("WATCH_REVIEW_INVALID");
    }
    const state =
      decision === "report"
        ? event.batch
          ? "digest_report"
          : "pending"
        : decision === "dismiss"
          ? "dismissed"
          : uncertain
            ? "review_uncertain"
            : "review_failed";
    if (state === "review_failed" && event.evidence?.version) {
      const watch = this.get(event.watchId);
      if (
        watch?.epoch === event.epoch &&
        isInvestigation(watch.definition.source) &&
        watch.checkpoint?.pendingVersion === event.evidence.version &&
        !watch.checkpoint.submitted.includes(event.evidence.version)
      ) {
        this.#put({ ...watch, checkpoint: { ...watch.checkpoint, pendingVersion: null }, reason });
      }
    }
    const result = this.#putEvent({
      ...event,
      state,
      reason,
      nextAt: state === "pending" ? now : null,
      review: {
        ...event.review,
        decision,
        note,
        model,
        usage,
        ...(conversationHash && { conversationHash }),
        ...(diagnosticVersion && { diagnosticVersion }),
        ...(comparisonHash && { comparisonHash }),
        ...(comparisons && { comparisons }),
        finishedAt: now,
      },
    });
    this.#finalizeDigest(event);
    if (state === "dismissed") {
      const watch = this.get(event.watchId);
      if (watch?.state === "finishing" && watch.epoch === event.epoch) {
        const next = parse(
          this.db
            .prepare(
              "SELECT data FROM events WHERE watch_id=? AND state='waiting_for_prior_hit' ORDER BY seq LIMIT 1",
            )
            .get(watch.id),
        );
        if (next) {
          this.#putEvent({ ...next, state: "review_queued", nextAt: now });
          return result;
        }
        // A fixed window is already decided, even if the Agent elects to
        // stay silent. Only open-ended one-shot subscriptions await a new hit.
        const expired =
          (watch.definition.predicate.at ?? watch.definition.deadlineAt ?? Infinity) <= now;
        this.#put({
          ...watch,
          state: expired ? "completed" : "enabled",
          reason: expired ? "deadline" : null,
          nextDueAt: expired ? null : nextSlot(watch, now),
          revision: watch.revision + 1,
          updatedAt: now,
        });
      }
    }
    return result;
  }

  pending(now, limit = 16) {
    return this.#pendingEvents(now, limit, false);
  }

  queueUnreviewedDelivery(id) {
    return this.#write(() => {
      const event = this.event(id);
      if (
        !event ||
        (event.review?.decision === "report" && event.review.note) ||
        event.reconcileOnly ||
        !["pending", "writing", "needs_verification"].includes(event.state)
      )
        return;
      return this.#putEvent({ ...event, state: "review_queued", nextAt: this.now(), reason: null });
    });
  }

  requeueReviewedReports(rows) {
    this.#write(() => {
      for (const row of rows) {
        const { leaderId, digestIds, ...event } = this.event(row.id);
        this.#putEvent({
          ...event,
          state: "review_queued",
          nextAt: this.now(),
          reason: null,
          review: { ...event.review, decision: null, note: null },
        });
      }
    });
  }

  markWriting(event) {
    return this.#write(() => this.#putEvent({ ...event, state: "writing" }));
  }

  // Only the unpublished answer has changed. Keep the exact execution,
  // source imports and operation receipt, including across delivery retries.
  revisePendingAnswer(event, { note, conversationHash, replyThroughSeq, files, usage }) {
    return this.#write(() => {
      const live = this.event(event.id);
      const watch = this.get(event.watchId);
      if (
        !live ||
        live.state !== event.state ||
        !["pending", "writing", "needs_verification"].includes(live.state) ||
        live.receipt ||
        live.reconcileOnly ||
        live.review?.mode !== "agent_run" ||
        live.review.decision !== "report" ||
        live.review.operationId !== event.review.operationId ||
        live.review.conversationHash !== event.review.conversationHash ||
        watch?.epoch !== live.epoch ||
        watch.version !== live.version ||
        live.execution?.replyVersion !== 1 ||
        !Number.isSafeInteger(replyThroughSeq) ||
        replyThroughSeq <= (live.execution.replyThroughSeq ?? live.execution.throughSeq) ||
        !note
      )
        fail("WATCH_CANCELED");
      if (usage)
        this.db
          .prepare("UPDATE review_attempts SET input_tokens=?,output_tokens=? WHERE operation_id=?")
          .run(usage.inputTokens, usage.outputTokens, live.review.operationId);
      return this.#putEvent({
        ...live,
        execution: { ...live.execution, files, replyThroughSeq },
        review: { ...live.review, note, conversationHash, ...(usage && { usage }) },
      });
    });
  }

  settleDelivery(
    event,
    {
      receipt = null,
      proof,
      reason = null,
      uncertain = false,
      canceled = false,
      retryAt,
      budgetWait = false,
    } = {},
  ) {
    return this.#write(() => {
      const current = this.event(event.id);
      if (!current || current.state === "published" || (current.state === "canceled" && !receipt))
        return current;
      const now = this.now();
      if (
        canceled &&
        !receipt &&
        reason === "WATCH_VERSION_CHANGED" &&
        current.state === "pending" &&
        this.get(current.watchId)?.definition.diagnosticLog
      )
        return this.#retireDiagnostic(current, now);
      if (
        budgetWait &&
        reason === "WATCH_RATE_LIMITED" &&
        Number.isSafeInteger(retryAt) &&
        retryAt > now &&
        !receipt &&
        !uncertain &&
        !canceled &&
        current.state === "pending" &&
        current.epoch === event.epoch
      ) {
        return this.#putEvent({ ...current, reason, nextAt: retryAt });
      }
      const attempts = current.attempts + 1;
      const delay = [30_000, 120_000, 600_000][attempts - 1];
      const state = receipt
        ? "published"
        : canceled
          ? "canceled"
          : uncertain
            ? "needs_verification"
            : delay
              ? "pending"
              : "blocked";
      const result = this.#putEvent({
        ...current,
        state,
        reason,
        attempts,
        receipt,
        ...(receipt && { publishedAt: now }),
        nextAt: receipt || canceled || !delay ? null : Math.max(now + delay, retryAt ?? 0),
      });
      if (current.dailyStats && (receipt || canceled)) {
        // One outbox identity for the whole period. Keep per-hit history and
        // settle its member receipts in the same transaction as publication.
        this.db
          .prepare(`UPDATE events SET state=?, data=json_set(data,'$.state',?,'$.receipt',json(?))
          WHERE watch_id=? AND state IN ('digest_member','canceled') AND json_extract(data,'$.leaderId')=?`)
          .run(state, state, JSON.stringify(receipt), current.watchId, current.id);
      }
      if (receipt && current.digestIds) {
        for (const id of current.digestIds.slice(1)) {
          const member = this.event(id);
          if (
            member?.leaderId === current.id &&
            ["digest_member", "canceled"].includes(member.state)
          )
            this.#putEvent({ ...member, state: "published", receipt, nextAt: null });
        }
      }
      const watch = this.get(event.watchId);
      if (
        state === "blocked" &&
        watch?.epoch === current.epoch &&
        watch.state === "finishing" &&
        watch.definition.source.kind === "github_activity" &&
        [
          "WATCH_TIMEOUT",
          "WATCH_RATE_LIMITED",
          "WATCH_SOURCE_UNAVAILABLE",
          "WATCH_SOURCE_INVALID",
        ].includes(reason)
      ) {
        // No publication was attempted. Retire this evidence before offering
        // a new check. Ambiguous writes must stay on the receipt recovery path.
        this.#block(watch, reason);
      }
      if (
        !receipt &&
        canceled &&
        watch?.epoch === current.epoch &&
        ["WATCH_TARGET_INVALID", "WATCH_SOURCE_DENIED"].includes(reason)
      )
        this.#block(watch, reason);
      if (
        this.hasFollowUps &&
        !current.supplementOf &&
        receipt?.kind === current.target.kind &&
        watch &&
        !current.leaderId &&
        !current.reconcileOnly &&
        current.review?.decision === "report" &&
        current.target.sessionId === watch.target.sessionId &&
        destinationKey(current.target) === destinationKey(watch.target)
      ) {
        this.followUps.updateSequencesInTransaction(
          watch,
          {
            id: "notice-" + current.id,
            eventId: receipt.messageId,
            epoch: current.epoch,
            createdAt: current.createdAt,
            proof,
            seq: this.db.prepare("SELECT seq FROM events WHERE id=?").get(current.id).seq,
          },
          now,
        );
      }
      if (receipt && watch?.state === "finishing" && watch.epoch === event.epoch) {
        for (const row of this.db
          .prepare("SELECT data FROM events WHERE watch_id=? AND state='waiting_for_prior_hit'")
          .all(watch.id)) {
          this.#putEvent({ ...parse(row), state: "canceled", reason: "delivered", nextAt: null });
        }
        this.#put({
          ...watch,
          state: "completed",
          nextDueAt: null,
          reason: "delivered",
          revision: watch.revision + 1,
          updatedAt: now,
        });
      }
      return result;
    });
  }

  retryTracking(watch, eventId) {
    // Called inside operation() after live source and transcript checks.
    if (this.trackingProblem(watch)?.retryEventId !== eventId) fail("WATCH_CONFLICT");
    this.retry(watch, eventId);
    this.#put({ ...watch, revision: watch.revision + 1, updatedAt: this.now() });
    return { watchId: watch.id, eventId };
  }

  retry(watch, eventId) {
    const event = this.event(eventId);
    if (!event || event.watchId !== watch.id) fail("WATCH_NOT_FOUND");
    if (event.dailyStats && event.batch.until > this.now()) fail("WATCH_CONFLICT");
    if (
      watch.definition.action === "agent_run" &&
      event.state === "published" &&
      event.execution?.missing?.length &&
      !event.supplementId &&
      watch.version === event.version &&
      watch.epoch === event.epoch &&
      ["enabled", "finishing", "completed"].includes(watch.state)
    ) {
      const now = this.now(),
        id = digest(["supplement", event.id]);
      const child = {
        id,
        watchId: event.watchId,
        watchName: event.watchName,
        epoch: event.epoch,
        version: event.version,
        target: event.target,
        state: "review_queued",
        nextAt: now,
        attempts: 0,
        createdAt: now,
        receipt: null,
        reason: null,
        evidence: event.evidence,
        supplementOf: event.supplementOf ?? event.id,
        remaining: event.execution.missing,
        ownerRunId: event.execution.runId,
      };
      this.#putEvent({ ...event, supplementId: id });
      this.db
        .prepare(
          "INSERT INTO events(id,watch_id,created_at,state,next_at,data) VALUES(?,?,?,?,?,?)",
        )
        .run(id, child.watchId, now, child.state, now, JSON.stringify(child));
      return child;
    }
    if (REVIEW_RETRYABLE.includes(event.state)) {
      if (
        watch.definition.action === "agent_run" &&
        (event.state === "review_uncertain" || event.execution?.runId)
      )
        fail("WATCH_CONFLICT");
      if (
        isInvestigation(watch.definition.source) &&
        watch.checkpoint?.submitted?.includes(event.evidence.version)
      )
        fail("WATCH_CONFLICT");
      if (
        event.epoch !== watch.epoch ||
        event.version !== watch.version ||
        !["agent_review", "agent_run"].includes(watch.definition.action) ||
        !["enabled", "finishing", "completed"].includes(watch.state)
      )
        fail("WATCH_CONFLICT");
      if (this.#backlog(watch.id) >= MAX_PENDING) fail("WATCH_CAPACITY");
      return this.#putEvent({ ...event, state: "review_queued", nextAt: this.now(), reason: null });
    }
    if (
      (!event.reconcileOnly && event.epoch !== watch.epoch) ||
      !["blocked", "needs_verification", "pending"].includes(event.state)
    )
      fail("WATCH_CONFLICT");
    return this.#putEvent({
      ...event,
      state: event.reconcileOnly ? "needs_verification" : "pending",
      nextAt: this.now(),
      attempts: 0,
      reason: null,
    });
  }

  claimSystemNotice(eventId) {
    return this.#write(() => {
      const event = this.event(eventId);
      if (!event || event.state !== "published" || event.systemState) return null;
      return this.#putEvent({ ...event, systemState: "submitting" });
    });
  }

  settleSystemNotice(eventId, systemState) {
    return this.#write(() => {
      const event = this.event(eventId);
      if (event?.systemState === "submitting") this.#putEvent({ ...event, systemState });
    });
  }

  latestObservation(watch) {
    this.#ready();
    const record = parse(
      this.db
        .prepare("SELECT data FROM checks WHERE watch_id=? AND epoch=? ORDER BY seq DESC LIMIT 1")
        .get(watch.id, watch.epoch),
    );
    if (!record) return null;
    const event = record.eventId ? this.event(record.eventId) : null;
    return {
      at: record.finishedAt ?? record.startedAt,
      outcome: record.outcome,
      reason: event?.reason ?? record.reason,
      reviewState: event?.state ?? null,
      decision: event?.review?.decision ?? null,
    };
  }

  activities({ sinceMs, cursor, limit }, readMessage) {
    this.#ready();
    // Keep the hit count available to the Task Board. Only delivered messages have text in the activity feed.
    // One verified incoming reply can create one activity. A timer, silent
    // completion, draft, approval, sent receipt or redelivery cannot.
    const replies = this.hasFollowUps
      ? `UNION ALL
      SELECT substr(json_extract(f.data,'$.outbox.id'),8), json_extract(f.data,'$.outbox.createdAt'),
        NULL, f.profile_id, json_extract(f.data,'$.target'), json_extract(f.data,'$.outbox.eventId'),
        json_extract(f.data,'$.followUp.name'), f.id
      FROM follow_ups f WHERE f.state='completed'
        AND json_extract(f.data,'$.reason') IN ('replied','late')
        AND json_extract(f.data,'$.fact.messageId') IS NOT NULL
        AND json_extract(f.data,'$.outbox.kind')='reply'
        AND json_extract(f.data,'$.outbox.state')='published'`
      : "";
    const before = cursor ? "AND (occurredAt, id) < (?, ?)" : "";
    const rows = this.db
      .prepare(`SELECT * FROM (SELECT e.id,
        CASE WHEN e.state='published' AND json_extract(e.data,'$.dailyStats') IS NOT NULL THEN json_extract(e.data,'$.batch.until') ELSE e.created_at END AS occurredAt,
        e.watch_id AS watchId, w.profile_id AS profileId,
        json_extract(e.data, '$.target') AS target,
        CASE WHEN e.state = 'published' AND json_extract(e.data, '$.leaderId') IS NULL
          THEN json_extract(e.data, '$.receipt.messageId') END AS messageId,
        coalesce(json_extract(e.data, '$.watchName'), json_extract(w.data, '$.definition.name')) AS title, NULL AS followId
      FROM events e JOIN watches w ON w.id = e.watch_id ${replies})
      WHERE occurredAt >= ? ${before} ORDER BY occurredAt DESC, id DESC LIMIT ?`)
      .all(sinceMs, ...(cursor ? [cursor.at, cursor.id] : []), limit + 1);
    const items = rows
      .slice(0, limit)
      .map(({ id, occurredAt, watchId, target, profileId, messageId, title, followId }) => {
        const destination = JSON.parse(target);
        const message = messageId
          ? readMessage({
              id,
              watchId,
              target: destination,
              messageId,
              ...(followId && { followId }),
            })
          : null;
        // Delivered hits carry their verified sources and where the notice was posted.
        const conversation =
          destination?.kind === "group"
            ? { kind: "group", groupId: destination.groupId, ownerScope: destination.ownerScope }
            : destination?.kind === "chat"
              ? { kind: "chat", sessionKey: destination.sessionKey }
              : null;
        return {
          id,
          occurredAt,
          profileId,
          title,
          ...(message && {
            summary: message.text,
            sources: message.sources,
            ...(conversation && { conversation }),
          }),
        };
      });
    const last = items.at(-1);
    return { items, nextCursor: rows.length > limit ? { at: last.occurredAt, id: last.id } : null };
  }

  history(id, { cursor = null, limit = 10 } = {}) {
    this.#ready();
    const rows = this.db
      .prepare("SELECT seq,data FROM checks WHERE watch_id=? AND seq<? ORDER BY seq DESC LIMIT ?")
      .all(id, cursor ?? Number.MAX_SAFE_INTEGER, limit + 1);
    const checks = rows.slice(0, limit).map(parse);
    return {
      checks: checks.map((check) => ({
        ...check,
        event: check.eventId ? this.event(check.eventId) : null,
      })),
      nextCursor: rows.length > limit ? rows[limit - 1].seq : null,
    };
  }
}

module.exports = {
  ConditionWatchStore,
  WATCH_DB,
  WATCH_LOCK,
  REVIEW_LIMITS,
  RETAIN_MS,
  destinationKey,
};
