"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { ConditionWatchStore, WATCH_DB } = require("../app/agent-service/condition-watch-store");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { digest, normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");
const {
  createAuthorityBackup,
  restoreAuthorityBackup,
} = require("../app/agent-service/authority-backup");
const { transaction } = require("../app/agent-service/inspiration-database");
const { migrateFollowUps } = require("../app/agent-service/follow-up-store");
const {
  DATA_AUTHORITY_MANIFEST,
  validateDataAuthorityManifest,
} = require("../app/agent-service/data-authority-manifest");

const T = Date.UTC(2026, 11, 12, 10);
const id = (n) => "follow-" + digest(n);
const target = {
  kind: "chat",
  profileId: "profile",
  sessionKey: "session",
  sessionId: "original",
  messageId: "prompt",
};
const row = (n, changes) => ({
  id: id(n),
  target,
  state: "waiting",
  nextDueAt: T + 100,
  definition: { source: { kind: "composio_trigger" } },
  followUp: { name: "fixture", deadlineAt: T + 100 },
  binding: { scope: digest("owner"), triggerId: "trigger" },
  source: { messageId: "abc", historyId: "92" },
  ...changes,
});
const draft = { version: 1, sealed: "sealed-fixture", digest: digest("preview"), updatedAt: T };
const preview = (n) => ({
  state: "awaiting_user",
  draft,
  action: { id: "reply-" + n, state: "preview" },
});
const send = (n) => ({ state: "executing", action: { id: "reply-" + n, state: "submitting" } });
const outbox = (n) => ({
  id: "notice-" + n,
  kind: "remind",
  state: "pending",
  text: "Time to check",
  createdAt: T,
});

function fixture(t, options = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "follow-store-")));
  const paths = resolveServicePaths({
    trustedRoot: root,
    homeDir: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profiles"),
    cacheRoot: path.join(root, "cache"),
  });
  fs.mkdirSync(paths.stateDir, { mode: 0o700 });
  let now = T;
  const store = new ConditionWatchStore({ paths, now: () => now, ...options }).open();
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    paths,
    store,
    f: store.followUps,
    setTime: (value) => {
      now = value;
    },
  };
}

test("check durations follow the claimed signal and only count observed approval waits", (t) => {
  const { store, f, setTime } = fixture(t);
  const item = f.create(row(1), "create");
  const timing = () => store.trackingDetail(f.get(item.id)).usage.timing;
  assert.equal(timing(), undefined);
  const read = f.claim(item);
  setTime(T + 40);
  f.patch(read, preview(1));
  setTime(T + 100);
  assert.deepEqual(timing(), { onlineMs: 40, recoveryMs: null, userWaitMs: 60 });
  assert.ok(f.signal(item.id, item.epoch, "after-wake", T + 100, { recovery: true }));
  const resumed = f.claim(f.get(item.id));
  setTime(T + 120);
  assert.equal(timing().userWaitMs, 80, "checking the original draft doesn't restart its wait");
  const ready = f.patch(resumed, preview(1));
  setTime(T + 170);
  f.patch(ready, { state: "paused" });
  store.close();
  store.open();
  setTime(T + 250);
  assert.deepEqual(timing(), { onlineMs: 40, recoveryMs: 20, userWaitMs: 130 });
  setTime(T + 30 * 86400000 + 100);
  assert.deepEqual(timing(), { onlineMs: null, recoveryMs: 20, userWaitMs: 70 });
  store.purgeProfile(target.profileId);
  for (const table of ["tracking_read_modes", "tracking_user_waits"])
    assert.equal(store.db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
});

test("follow-up authority is part of the existing private backup boundary", () => {
  assert.equal(validateDataAuthorityManifest(DATA_AUTHORITY_MANIFEST), true);
  const owner = DATA_AUTHORITY_MANIFEST.stores.conditionWatch;
  assert.equal(owner.schemaVersion, 6);
  assert.equal(owner.backupRequired, true);
  assert.deepEqual(
    Object.keys(owner.records).filter((name) => name.startsWith("FollowUp")),
    [
      "FollowUp",
      "FollowUpEvent",
      "FollowUpStep",
      "FollowUpAction",
      "FollowUpOutbox",
      "FollowUpOperation",
    ],
  );
  for (const field of ["binding", "source", "fact", "draft", "outbox", "refs"])
    assert(owner.records.FollowUp.authority.includes(field));
});

test("disabled rollout leaves v5 readable, and still recovers existing v6 records", (t) => {
  const { store, paths } = fixture(t, { upgradeFollowUps: false });
  store.recover();
  store.pauseProfile(target.profileId);
  store.purgeProfile(target.profileId);
  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 5);
  store.close();
  const active = new ConditionWatchStore({ paths }).open();
  try {
    const record = active.followUps.create(row(1), "create");
    active.followUps.claim(record);
  } finally {
    active.close();
  }
  store.open();
  store.recover();
  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 6);
  assert.equal(store.followUps.get(id(1)).state, "waiting");
});

test("v5 upgrades preserve legacy data, rollback on disk full and reject unrecognized versions", (t) => {
  const { store, f } = fixture(t);
  const db = store.db;
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 6);
  assert.equal(f.nextWake(), null);
  const watchId = "watch-" + digest("old");
  const definition = normalizeDefinition({
    name: "ordinary",
    source: { kind: "public_json", url: "https://example.com/item", path: ["active"] },
    predicate: { op: "equals", value: true },
    intervalMs: 60_000,
    deadlineAt: T + 240_000,
  });
  const old = store.operation("legacy", watchId, definition, () =>
    store.create(watchId, definition, target),
  );
  db.exec(`DROP TABLE follow_up_operations; DROP TABLE follow_up_events; DROP TABLE follow_up_steps;
    DROP TABLE follow_up_actions; DROP TABLE follow_up_outbox; DROP TABLE follow_ups;
    PRAGMA user_version=5;
    WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<5000)
      INSERT INTO composio_receipts SELECT '${watchId}', 'mail-'||n, n FROM ids;
    VACUUM;`);
  db.exec("PRAGMA max_page_count=" + db.prepare("PRAGMA page_count").get().page_count);
  assert.throws(() => transaction(db, () => migrateFollowUps(db)), /full/i);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 5);
  assert.equal(
    db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name LIKE 'follow_%'").get().n,
    0,
  );
  assert.deepEqual(store.get(watchId), old);
  store.close();
  store.open();
  assert.deepEqual(store.get(watchId), old);
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM composio_receipts").get().n, 5000);
  assert.deepEqual(f.list(), []);
  store.db.exec("PRAGMA user_version=7");
  store.close();
  assert.throws(() => store.open(), { code: "WATCH_UNAVAILABLE" });
});

test("one writer, request identity, scoped listing, revision and epoch fences survive reopen", (t) => {
  const { paths, store, f } = fixture(t);
  assert.throws(() => new ConditionWatchStore({ paths }).open(), { code: "WRITER_LEASE_HELD" });
  const a = f.create(row(1), "create");
  assert.deepEqual(f.create(row(1), "create"), a);
  assert.throws(() => f.create(row(1, { source: {} }), "create"), {
    code: "FOLLOW_UP_OPERATION_CONFLICT",
  });
  assert.throws(() => f.create(row(1), "other"), { code: "REVISION_CONFLICT" });
  const b = f.create(row(2, { target: { ...target, sessionId: "replacement" } }), "create-b");
  const c = f.create(row(3, { target: { ...target, profileId: "other" } }), "create-c");
  assert.deepEqual(f.list({ scope: target }), [a]);
  assert.deepEqual(f.list({ profileId: "other" }), [c]);
  const page = f.list({ profileId: "profile", limit: 1 });
  assert.equal(f.list({ profileId: "profile", cursor: page[0].id }).length, 1);
  assert.deepEqual(store.list().watches, []);
  const checked = f.claim(a);
  assert.equal(f.claim(a), null);
  assert.throws(() => f.patch({ ...checked, stepId: "stale" }, {}), { code: "REVISION_CONFLICT" });
  const paused = f.patch(checked, { state: "paused" }, "pause", {
    expectedRevision: checked.revision,
  });
  assert.equal(paused.epoch, 2);
  assert.equal(f.signal(a.id, 1, "old"), false);
  assert.throws(() => f.patch(checked, { state: "completed" }), { code: "REVISION_CONFLICT" });
  f.patch(b, { state: "canceled" });
  assert.deepEqual(f.list({ profileId: "profile", activeOnly: true }), [paused]);
  store.close();
  store.open();
  assert.deepEqual(f.replay("pause", a.id, { expectedRevision: checked.revision }), paused);
  assert.deepEqual(
    f.patch(checked, { state: "paused" }, "pause", { expectedRevision: checked.revision }),
    paused,
  );
  assert.throws(() => f.replay("pause", a.id, {}), { code: "FOLLOW_UP_OPERATION_CONFLICT" });
  assert.equal(f.history(a.id).steps[0].outcome, "paused");
});

test("push during due/read/model coalesces, preserves the checkpoint and never commits obsolete output", (t) => {
  const { f, store } = fixture(t);
  const a = f.create(row(1), "a");
  assert.equal(f.nextWake(), T + 100);
  assert.deepEqual(f.due(T), []);
  assert.ok(f.signal(a.id, 1, "account:mail1"));
  assert.equal(f.signal(a.id, 1, "account:mail1"), false);
  assert.equal(f.nextWake(), T);
  const checking = f.claim(f.due(T)[0]);
  assert.equal(f.nextWake(), null);
  assert.equal(f.signal(a.id, 1, "account:mail1"), false);
  assert.equal(f.hasPending(checking), false);
  assert.ok(f.signal(a.id, 1, "account:mail2"));
  assert.equal(f.submitModel(checking), null);
  assert.equal(f.get(a.id).state, "waiting");
  const next = f.claim(f.get(a.id));
  assert.ok(f.signal(a.id, 1, "account:mail3"));
  const obsolete = f.patch(next, {
    state: "completed",
    source: { historyId: "94" },
    outbox: outbox(1),
  });
  assert.equal(obsolete.state, "waiting");
  assert.deepEqual(obsolete.source, a.source);
  assert.deepEqual(f.outgoing(T), []);
  const processing = f.submitModel(f.claim(obsolete), "draft");
  for (let i = 0; i < 36; i++) f.signal(a.id, 1, "new-" + i);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM follow_up_events WHERE step_id IS NULL").get().n,
    32,
  );
  assert.ok(f.get(a.id).backlog);
  const retried = f.patch(processing, {
    ...preview(1),
    usage: { inputTokens: 22, outputTokens: 7 },
  });
  assert.equal(retried.state, "waiting");
  assert.equal(retried.draft, undefined);
  assert.equal(f.history(a.id, { limit: 1 }).steps[0].inputTokens, 22);
  const current = f.patch(f.claim(retried), preview(1));
  assert.ok(f.signal(a.id, 1, "new-reply"));
  assert.throws(() => f.patch(current, send(1), "send"), { code: "APPROVAL_STALE" });
  const recheck = f.claim(f.get(a.id));
  assert.equal(recheck.resumeState, "awaiting_user");
  const completed = f.patch(recheck, { state: "completed", fact: { messageId: "new-reply" } });
  assert.equal(completed.draft, null);
  assert.equal(completed.action, null);
  assert.equal(f.nextWake(), null);
});

test("deferred checks retain queued pushes across restart, become due exactly once, and keep the original deadline", (t) => {
  const { store, f, setTime } = fixture(t);
  const original = f.create(row(1, { outbox: outbox(1) }));
  assert.ok(f.signal(original.id, 1, "before"));
  const change = { reason: "deferred", nextDueAt: T + 50, force: true };
  const saved = f.patch(original, change, "defer");
  assert.equal(saved.epoch, original.epoch);
  assert.deepEqual(saved.followUp, original.followUp);
  assert.ok(f.hasPending(saved));
  assert.ok(f.signal(saved.id, 1, "during"));
  assert.equal(f.signal(saved.id, 1, "during"), false);
  store.close();
  store.open();
  store.recover();
  assert.deepEqual(f.patch(original, change, "defer"), saved);
  assert.ok(f.signal(saved.id, 1, "on-restart"));
  for (let n = 0; n < 35; n++) f.signal(saved.id, 1, "queued-" + n);
  assert.ok(f.get(saved.id).backlog);
  assert.equal(f.nextWake(), T + 50);
  setTime(T + 49);
  assert.deepEqual(f.due(T + 49), []);
  assert.deepEqual(f.outgoing(T + 49), []);
  assert.equal(f.claim({ ...saved, nextDueAt: T, reason: null }), null);
  assert.equal(f.claim(saved, T + 50), null);
  assert.deepEqual(f.history(saved.id).steps, []);
  setTime(T + 50);
  const due = f.due(T + 50);
  assert.equal(due.length, 1);
  const checking = f.claim(due[0]);
  assert.equal(checking.reason, null);
  assert.equal(checking.force, true);
  assert.equal(checking.backlog, false);
  assert.equal(f.hasPending(checking), false);
  assert.equal(f.claim(due[0]), null);
  assert.equal(f.nextWake(), null);
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM follow_up_events WHERE step_id=?").get(checking.stepId)
      .n,
    32,
  );
  assert.equal(f.history(saved.id).steps.length, 1);
  const waiting = f.patch(checking, { state: "waiting", nextDueAt: T + 100, force: false });
  assert.deepEqual(f.outgoing(T + 50), [waiting]);
  assert.ok(f.signal(saved.id, 1, "after"));
  assert.equal(f.due(T + 50).length, 1);
});

test("check now releases a deferral while cancellation, revocation and restore discard queued pushes", (t) => {
  const { store, f } = fixture(t);
  const change = { reason: "deferred", nextDueAt: T + 50, force: true };
  const a = f.create(row(1));
  for (const invalid of [
    { nextDueAt: T },
    { nextDueAt: T + 100 },
    { nextDueAt: null },
    { force: false },
  ]) {
    assert.throws(() => f.patch(a, { ...change, ...invalid }), { code: "WATCH_INVALID" });
    assert.deepEqual(f.get(a.id), a);
  }
  function defer(record) {
    const saved = f.patch(record, change);
    assert.ok(f.signal(record.id, saved.epoch, "queued"));
    return saved;
  }
  const later = f.patch(defer(a), { ...change, nextDueAt: T + 75 });
  assert.equal(f.nextWake(), T + 75);
  const released = f.patch(later, { reason: null, nextDueAt: T, force: true }, "check-now");
  assert.equal(released.epoch, 1);
  assert.ok(f.hasPending(released));
  const checking = f.claim(f.due(T)[0]);
  assert.equal(checking.id, a.id);
  assert.equal(f.hasPending(checking), false);
  assert.equal(f.claim(released), null);
  f.patch(checking, { state: "completed" });
  const canceled = defer(f.create(row(2)));
  assert.equal(f.patch(canceled, { state: "canceled" }).reason, null);
  const denied = defer(f.create(row(3)));
  const revoked = f.patch(denied, {
    state: "needs_attention",
    reason: "WATCH_SOURCE_DENIED",
    epoch: 2,
    nextDueAt: null,
  });
  assert.equal(revoked.reason, "WATCH_SOURCE_DENIED");
  for (const previous of [canceled, denied]) {
    assert.equal(f.hasPending(previous), false);
    assert.equal(f.signal(previous.id, 1, "obsolete"), false);
  }
  const paused = defer(f.create(row(4)));
  store.pauseProfile(target.profileId);
  assert.equal(f.get(paused.id).reason, "paused");
  assert.equal(f.hasPending(paused), false);
  const restored = defer(f.create(row(5)));
  store.recover({ restore: true });
  assert.equal(f.get(restored.id).reason, "authority_restored");
  assert.equal(f.hasPending(restored), false);
  assert.equal(f.nextWake(), null);
});

test("progress counts only retained completions and published receipts, scoped to the follow-up and UTC day", (t) => {
  const { store, f, setTime } = fixture(t);
  const zero = {
    checks: 0,
    analyses: 0,
    drafts: 0,
    notices: 0,
    lastNoticeAt: null,
    modelCallsToday: 0,
    modelLimit: 30,
  };
  const publish = (record, eventId) =>
    f.patch(record, { outbox: { ...record.outbox, state: "published", eventId } });
  const first = f.create(row(1));
  const unrelated = f.submitModel(f.claim(f.create(row(2))), "analysis");
  publish(
    f.patch(unrelated, { state: "completed", reason: "replied", outbox: outbox(3) }),
    "other",
  );
  assert.deepEqual(f.progress(first), zero);
  assert.throws(() => f.progress({ ...first, target: { ...target, sessionId: "other" } }), {
    code: "WATCH_NOT_FOUND",
  });
  const read = f.claim(first);
  assert.deepEqual(f.progress(read), zero);
  const retry = f.patch(read, {
    state: "waiting",
    reason: "WATCH_SOURCE_UNAVAILABLE",
    nextDueAt: T,
  });
  const more = f.patch(f.claim(retry), {
    state: "waiting",
    reason: null,
    nextDueAt: T,
    force: true,
    incompleteCheck: true,
  });
  assert.equal(Object.hasOwn(more, "incompleteCheck"), false);
  assert.equal(f.history(first.id).steps[0].outcome, "more");
  assert.deepEqual(f.progress(more), zero);
  const waiting = f.patch(f.claim(more), { state: "waiting", reason: null, nextDueAt: T });
  assert.deepEqual(f.progress(waiting), { ...zero, checks: 1 });
  const draftJob = f.submitModel(f.claim(waiting), "draft");
  assert.deepEqual(f.progress(draftJob), { ...zero, checks: 2, modelCallsToday: 1 });
  const ready = f.patch(draftJob, { ...preview(1), outbox: outbox(1) });
  const progress = { ...zero, checks: 2, drafts: 1, modelCallsToday: 1 };
  assert.deepEqual(f.progress(ready), progress);
  const delivered = publish(ready, "receipt-one");
  setTime(T + 1);
  const duplicate = f.patch(delivered, { outbox: outbox(1) });
  assert.deepEqual(f.progress(duplicate), { ...progress, notices: 1, lastNoticeAt: T });
  const analysis = f.submitModel(f.claim(duplicate), "analysis");
  const done = publish(
    f.patch(analysis, { state: "completed", reason: "late", outbox: outbox(2) }),
    "receipt-two",
  );
  const total = {
    ...progress,
    checks: 3,
    analyses: 1,
    modelCallsToday: 2,
    notices: 2,
    lastNoticeAt: T + 1,
  };
  store.close();
  store.open();
  store.recover();
  setTime(Date.UTC(2026, 11, 13) - 1);
  assert.deepEqual(f.progress(done), total);
  setTime(Date.UTC(2026, 11, 13));
  assert.deepEqual(f.progress(done), { ...total, modelCallsToday: 0 });
  setTime(T + 30 * 86_400_000 + 1);
  assert.deepEqual(f.progress(done), {
    ...zero,
    checks: 1,
    analyses: 1,
    notices: 1,
    lastNoticeAt: T + 1,
  });
  setTime(T + 30 * 86_400_000 + 2);
  assert.deepEqual(f.progress(done), zero);
});

test("uncertain and canceled model attempts consume allowance without recording successful output", (t) => {
  const { store, f } = fixture(t);
  const read = f.claim(f.create(row(1)));
  assert.ok(f.signal(read.id, 1, "interrupt-read"));
  assert.equal(f.submitModel(read, "draft"), null);
  const drafting = f.submitModel(f.claim(f.get(read.id)), "draft");
  assert.ok(f.signal(read.id, 1, "interrupt-draft"));
  const interrupted = f.patch(drafting, preview(1));
  const failed = f.patch(f.submitModel(f.claim(interrupted), "analysis"), {
    state: "needs_attention",
    reason: "WATCH_REVIEW_UNAVAILABLE",
    nextDueAt: null,
  });
  f.submitModel(f.claim(failed), "analysis");
  store.recover();
  const uncertain = f.get(read.id);
  assert.equal(uncertain.reason, "WATCH_REVIEW_UNCERTAIN");
  const canceled = f.patch(f.submitModel(f.claim(uncertain), "draft"), { state: "canceled" });
  assert.deepEqual(f.progress(canceled), {
    checks: 4,
    analyses: 0,
    drafts: 0,
    notices: 0,
    lastNoticeAt: null,
    modelCallsToday: 4,
    modelLimit: 30,
  });
});

test("stable outbox survives crash before receipt, terminal repair never re-enters business processing", (t) => {
  const { store, f } = fixture(t);
  const completed = f.patch(f.claim(f.create(row(1))), { state: "completed", outbox: outbox(1) });
  assert.equal(f.nextWake(), T);
  assert.deepEqual(f.due(T), []);
  const deferred = f.patch(completed, { outbox: { ...completed.outbox, nextAt: T + 5 } });
  assert.equal(f.nextWake(), T + 5);
  assert.deepEqual(f.outgoing(T), []);
  store.close();
  store.open();
  store.recover();
  assert.deepEqual(f.outgoing(T + 5), [deferred]);
  const delivered = f.patch(deferred, {
    outbox: { ...deferred.outbox, state: "published", eventId: "receipt" },
  });
  assert.equal(f.nextWake(), null);
  assert.throws(() => f.patch(delivered, { state: "waiting" }), { code: "REVISION_CONFLICT" });
  assert.equal(f.claim(delivered), null);
  assert.equal(store.db.prepare("SELECT event_id FROM follow_up_outbox").get().event_id, "receipt");
});

test("desktop outcomes bind the exact published event, expire independently and purge with the profile", (t) => {
  const { store, f, setTime } = fixture(t);
  const publish = (n) => {
    const pending = f.patch(f.claim(f.create(row(n))), { state: "completed", outbox: outbox(n) });
    const event = "message-" + n;
    f.patch(pending, { outbox: { ...pending.outbox, state: "published", eventId: event } });
    return [pending.id, pending.outbox.id, event];
  };
  const first = publish(1),
    other = publish(2);
  const result = { state: "suppressed", reason: "quiet_hours" };
  assert.equal(f.recordSystemNotice(other[0], first[1], first[2], result), false);
  assert.equal(f.recordSystemNotice(first[0], first[1], other[2], result), false);
  assert.equal(f.recordSystemNotice(...first, result), true);
  store.close();
  store.open();
  store.recover();
  assert.equal(f.recordSystemNotice(...first, { state: "submitted" }), false);
  const rows = () =>
    store.db
      .prepare("SELECT * FROM follow_up_system_notices")
      .all()
      .map((r) => ({ ...r }));
  assert.deepEqual(rows(), [
    { notice_id: first[1], state: "suppressed", reason: "quiet_hours", recorded_at: T },
  ]);
  assert.equal(f.nextWake(), null);
  setTime(T + 31 * 86_400_000);
  store.recover();
  assert.deepEqual(rows(), []);
  assert.equal(f.publishedNotice(first[1]).messageId, first[2]);
  const last = publish(3);
  assert.equal(
    f.recordSystemNotice(...last, { state: "suppressed", reason: "secret@example.org" }),
    true,
  );
  assert.deepEqual(rows(), [
    { notice_id: last[1], state: "suppressed", reason: "other", recorded_at: T + 31 * 86_400_000 },
  ]);
  store.purgeProfile(target.profileId);
  assert.deepEqual(rows(), []);
  assert.equal(f.recordSystemNotice(...last, result), false);
});

test("the 2000 desktop result cap does not discard chat receipts or another follow-up's results", (t) => {
  const { store, f } = fixture(t);
  const publish = (n) => {
    const pending = f.patch(f.claim(f.create(row(n))), { state: "completed", outbox: outbox(n) });
    f.patch(pending, { outbox: { ...pending.outbox, state: "published", eventId: "event-" + n } });
    return [pending.id, pending.outbox.id, "event-" + n];
  };
  const other = publish(1),
    subject = publish(2);
  f.recordSystemNotice(...other, { state: "submitted" });
  transaction(store.db, () => {
    const insert = store.db.prepare("INSERT INTO follow_up_outbox VALUES(?,?,?,?)");
    const capture = store.db.prepare("INSERT INTO follow_up_system_notices VALUES(?,?,?,?)");
    for (let i = 0; i < 2001; i++) {
      insert.run("synthetic-" + i, subject[0], "synthetic-event-" + i, T - 1);
      capture.run("synthetic-" + i, "submitted", null, T - 1);
    }
  });
  assert.equal(
    f.recordSystemNotice(...subject, { state: "suppressed", reason: "quiet_hours" }),
    true,
  );
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM follow_up_outbox").get().n, 2003);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM follow_up_system_notices").get().n,
    2001,
  );
  const result = store.db.prepare("SELECT state FROM follow_up_system_notices WHERE notice_id=?");
  assert.equal(result.get(other[1]).state, "submitted");
  assert.equal(result.get(subject[1]).state, "suppressed");
  assert.equal(result.get("synthetic-0"), undefined);
  assert.equal(result.get("synthetic-2000").state, "submitted");
});

test("offline diagnostics are aggregate only and never infer system success or missing token usage", (t) => {
  const { summarize } = require("./follow-up-diagnostics.cjs");
  const { store, f } = fixture(t);
  const pathToDb = store.filePath;
  const publish = (n, usage) => {
    const running = f.submitModel(f.claim(f.create(row(n))), "analysis");
    const pending = f.patch(running, {
      state: "completed",
      reason: "replied",
      outbox: outbox(n),
      usage,
    });
    f.patch(pending, { outbox: { ...pending.outbox, state: "published", eventId: "event-" + n } });
    return [running.id, pending.outbox.id, "event-" + n];
  };
  publish(1, { inputTokens: 20, outputTokens: 9 });
  assert.throws(() => summarize(pathToDb, T), /OFFLINE_SNAPSHOT_REQUIRED/);
  store.close();
  const before = fs.readFileSync(pathToDb);
  const legacy = summarize(pathToDb, T);
  assert.equal(legacy.notices.chats, 1);
  assert.equal(legacy.notices.unrecorded, 1);
  assert.equal(legacy.notices.submitted, 0);
  assert.deepEqual(fs.readFileSync(pathToDb), before);
  store.open();
  f.recordSystemNotice(...publish(2), { state: "suppressed", reason: "duplicate_fact" });
  f.recordSystemNotice(...publish(3), { state: "submitted" });
  store.close();
  const report = summarize(pathToDb, T);
  const command = spawnSync(
    process.execPath,
    [require.resolve("./follow-up-diagnostics.cjs"), pathToDb],
    { encoding: "utf8" },
  );
  assert.equal(command.status, 0, command.stderr);
  assert.deepEqual(Object.keys(JSON.parse(command.stdout)), ["retainedDays", "notices", "model"]);
  assert.doesNotMatch(command.stdout, /fixture|notice-|event-|follow-|Time to check/);
  assert.deepEqual(report.model, {
    reservations: 3,
    incompleteUsage: 2,
    reportedInputTokens: 20,
    reportedOutputTokens: 9,
  });
  assert.deepEqual(report.notices, {
    chats: 3,
    submitted: 1,
    suppressed: 1,
    failed: 0,
    uncertain: 0,
    unrecorded: 1,
    duplicatesPrevented: 1,
    foreground: 0,
    quietHours: 0,
    disabled: 0,
    stale: 0,
    recovered: 0,
  });
  assert.doesNotMatch(JSON.stringify(report), /fixture|notice-|event-|follow-|Time to check/);
  const later = summarize(pathToDb, T + 31 * 86_400_000);
  assert.equal(later.notices.chats, 0);
  assert.equal(later.model.reportedInputTokens, null);
  assert.equal(fs.existsSync(pathToDb + "-wal"), false);
  assert.equal(fs.existsSync(pathToDb + "-shm"), false);
});

test("kill the writer after committing read, model and send intents; reclaim only interrupted reads", (t) => {
  const { store, paths, f } = fixture(t);
  f.create(row(1));
  f.create(row(2));
  f.patch(f.create(row(3)), preview(3));
  const preserved = f.patch(f.create(row(4)), preview(4));
  store.close();
  const crash = spawnSync(
    process.execPath,
    [
      "-e",
      `
    const { ConditionWatchStore } = require(${JSON.stringify(require.resolve("../app/agent-service/condition-watch-store"))});
    const store = new ConditionWatchStore({ paths: ${JSON.stringify(paths)}, now: () => ${T} }).open();
    const f = store.followUps;
    f.claim(f.get("${id(1)}"));
    f.submitModel(f.claim(f.get("${id(2)}")), "analysis");
    f.patch(f.get("${id(3)}"), ${JSON.stringify(send(3))}, "submit");
    process.kill(process.pid, "SIGKILL");
  `,
    ],
    { encoding: "utf8", timeout: 10_000 },
  );
  assert.equal(crash.signal, "SIGKILL", crash.stderr);
  store.open();
  store.recover();
  store.recover();
  assert.deepEqual(
    f.due(T).map((item) => item.id),
    [id(1)],
  );
  assert.equal(f.get(id(2)).reason, "WATCH_REVIEW_UNCERTAIN");
  const unknown = f.get(id(3));
  assert.equal(unknown.reason, "SEND_UNCERTAIN");
  assert.equal(unknown.action.state, "uncertain");
  assert.equal(f.claim(unknown), null);
  assert.throws(() => f.patch(unknown, send(3), "another"), { code: "APPROVAL_STALE" });
  assert.deepEqual(f.get(id(4)), preserved);
  assert.equal(
    store.db.prepare("SELECT count(*) AS n FROM follow_up_steps WHERE finished_at IS NULL").get().n,
    0,
  );
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM review_attempts").get().n, 1);
});

test("send claim is single-use across operation IDs, versions and restarts", (t) => {
  const { f, store } = fixture(t);
  const awaiting = f.patch(f.create(row(1)), preview(1));
  assert.throws(() => f.patch(awaiting, send(2), "wrong"), { code: "APPROVAL_STALE" });
  const submitting = f.patch(awaiting, send(1), "one");
  assert.throws(() => f.patch(awaiting, send(1), "one"), { code: "APPROVAL_STALE" });
  assert.throws(() => f.patch(awaiting, send(1), "two"), { code: "REVISION_CONFLICT" });
  const canceled = f.patch(submitting, { state: "canceled" });
  assert.equal(canceled.reason, "SEND_UNCERTAIN");
  assert.equal(canceled.action.state, "uncertain");
  assert.equal(canceled.draft, null);
  const a = f.patch(f.create(row(2)), preview(2));
  const success = f.patch(f.patch(a, send(2), "submit"), {
    state: "completed",
    action: { id: "reply-2", state: "sent", receipt: "provider-id" },
  });
  assert.equal(success.action.receipt, "provider-id");
  assert.equal(success.draft, null);
  store.close();
  store.open();
  store.recover();
  assert.equal(f.get(a.id).action.receipt, "provider-id");
  assert.equal(store.db.prepare("SELECT count(*) AS n FROM follow_up_actions").get().n, 2);
});

test("real staged backup restore pauses follow-ups, revokes pending notices and previews, retains uncertain sends", (t) => {
  const { root, paths, store, f } = fixture(t);
  f.claim(f.create(row(1)));
  f.patch(f.create(row(2)), { ...preview(2), outbox: outbox(2) });
  f.patch(f.patch(f.create(row(3)), preview(3)), send(3), "send");
  f.patch(f.create(row(4)), { state: "completed", outbox: outbox(4) });
  store.close();
  const backupId = "follow-up-restore";
  const backup = createAuthorityBackup({ paths, backupId });
  assert.ok(backup.manifest.entries.some((entry) => entry.path === WATCH_DB));
  const destinationStateDir = path.join(root, "restored");
  restoreAuthorityBackup({ paths, backupId, destinationStateDir });
  const restored = new ConditionWatchStore({
    paths: { ...paths, stateDir: destinationStateDir },
  }).open();
  try {
    const copy = restored.followUps;
    assert.equal(copy.nextWake(), null);
    assert.equal(copy.get(id(1)).binding, null);
    assert.equal(copy.get(id(1)).restoredScope, digest("owner"));
    assert.equal(copy.get(id(2)).draft, null);
    assert.equal(copy.get(id(2)).action, null);
    assert.equal(copy.get(id(3)).state, "paused");
    assert.equal(copy.get(id(3)).action.state, "uncertain");
    assert.equal(copy.get(id(4)).state, "completed");
    assert.equal(copy.get(id(4)).outbox, null);
    assert.equal(copy.replay("send", id(3), {}), null);
    const stale = copy.patch(copy.get(id(2)), preview(2));
    assert.throws(() => copy.patch(stale, send(2), "restored"), { code: "APPROVAL_STALE" });
  } finally {
    restored.close();
  }
});

test("atomic rollback, shared quota, expiration, profile revocation and cascading purge", (t) => {
  const { f, store, setTime } = fixture(t);
  const db = store.db;
  const a = f.create(row(1), "one");
  const b = f.create(row(2, { target: { ...target, profileId: "other" } }), "two");
  assert.throws(() => f.patch(a, { ...preview(1), draft: { ...draft, body: "private" } }), {
    code: "WATCH_INVALID",
  });
  const checking = f.claim(a);
  db.exec(
    `CREATE TRIGGER fail_update BEFORE UPDATE ON follow_ups BEGIN SELECT RAISE(ABORT,'fixture abort'); END;`,
  );
  assert.throws(() => f.submitModel(checking), /fixture abort/);
  assert.equal(f.history(a.id).steps.length, 1);
  assert.equal(f.history(a.id).steps[0].finishedAt, null);
  assert.equal(db.prepare("SELECT count(*) AS n FROM review_attempts").get().n, 0);
  db.exec(`DROP TRIGGER fail_update;
    WITH RECURSIVE ids(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM ids WHERE n<100)
      INSERT INTO review_attempts SELECT 'attempt-'||n,'ordinary-'||n,'profile',${T},null,null FROM ids`);
  assert.throws(() => f.submitModel(checking), { code: "WATCH_REVIEW_LIMITED" });
  f.patch(checking, { state: "waiting" });
  f.signal(a.id, 1, "event");
  setTime(T + 31 * 86_400_000);
  store.recover();
  assert.equal(f.history(a.id).steps.length, 0);
  assert.equal(f.hasPending(a), true);
  const processing = f.submitModel(f.claim(f.get(a.id)));
  store.pauseProfile("profile");
  assert.equal(f.get(a.id).state, "paused");
  assert.throws(() => f.patch(processing, { state: "completed" }), { code: "REVISION_CONFLICT" });
  store.purgeProfile("profile");
  assert.deepEqual(f.list(), [b]);
  for (const table of [
    "follow_up_events",
    "follow_up_steps",
    "follow_up_actions",
    "follow_up_operations",
    "follow_up_outbox",
  ]) {
    assert.equal(db.prepare(`SELECT count(*) AS n FROM ${table} WHERE follow_id=?`).get(a.id).n, 0);
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM review_attempts").get().n, 0);
});
