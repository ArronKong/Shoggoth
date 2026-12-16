"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { digest } = require("../app/agent-service/condition-watch-protocol");
const { FollowUpStore, migrateFollowUps } = require("../app/agent-service/follow-up-store");
const {
  FollowUpEvents,
  matchGmailSignal,
  NATIVE_SLUG,
} = require("../app/agent-service/follow-up-events");
const { transaction } = require("../app/agent-service/inspiration-database");
const { installTracking } = require("../app/agent-service/tracking-tasks");
const { SLUG } = require("../app/agent-service/composio-gmail-watch");

const t0 = Date.UTC(2026, 11, 12);
const source = { kind: "connector_event", slug: NATIVE_SLUG, account: "mail" };
const route = {
  userId: "p",
  triggerId: "verified",
  accountId: "google",
  provider: "google-workspace",
};
const incoming = { ...route, slug: NATIVE_SLUG, id: "aa", data: { body: "not evidence" } };

function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  // Use the actual v6 tables and writer transactions without a second queue.
  for (const table of [
    "watches",
    "checks",
    "events",
    "operations",
    "composio_receipts",
    "watch_setups",
  ])
    db.exec("CREATE TABLE " + table + "(id TEXT)");
  db.exec(
    "CREATE TABLE review_attempts(operation_id TEXT,watch_id TEXT,profile_id TEXT,started_at INTEGER,input_tokens INTEGER,output_tokens INTEGER)",
  );
  const write = (task) => transaction(db, task);
  write(() => {
    migrateFollowUps(db);
    installTracking(db, true);
  });
  const database = () => db;
  const open = () =>
    new FollowUpStore({
      database,
      write,
      now: () => t0,
      reviewLimits: { perWatch: 30, perProfile: 100 },
    });
  const f = open();
  const events = new FollowUpEvents({ database });
  const create = (sessionId) =>
    f.create({
      id: "follow-" + digest(sessionId),
      target: {
        kind: "chat",
        profileId: "p",
        sessionKey: "session",
        sessionId,
        messageId: "prompt",
      },
      state: "waiting",
      binding: route,
      definition: { source },
      followUp: { deadlineAt: t0 + 10 },
      nextDueAt: t0 + 10,
    });
  return { f, events, db, open, write, create };
}

test("route matching binds the connector, trigger, profile and account; payloads have no authority", (t) => {
  const { create } = fixture(t);
  const a = create("a");
  assert.equal(matchGmailSignal(a, source.kind, incoming), "aa");
  assert.equal(matchGmailSignal(a, "composio_trigger", incoming), null);
  for (const change of [
    { id: "other" },
    { slug: SLUG },
    { accountId: "other" },
    { triggerId: "other" },
    { userId: "other" },
    { id: null, data: { id: "aa" } },
  ])
    assert.equal(matchGmailSignal(a, source.kind, { ...incoming, ...change }), null);
  const composio = { ...a, definition: { source: { kind: "composio_trigger", slug: SLUG } } };
  const push = { ...incoming, slug: SLUG, id: undefined, eventId: "legacy-id" };
  assert.equal(matchGmailSignal(composio, "composio_trigger", push), "legacy-id");
  assert.equal(matchGmailSignal(composio, source.kind, push), null);
});

test("deployed keys and new hints coalesce once under the existing transaction, isolated by follow-up and epoch", (t) => {
  const { db, events, f, create, write } = fixture(t);
  const a = create("a"),
    b = create("b");
  db.prepare("INSERT INTO follow_up_events VALUES(?,?,?,?,NULL)").run(
    a.id,
    1,
    digest(incoming.id),
    t0,
  );
  assert.equal(f.signal(a.id, 1, matchGmailSignal(a, source.kind, incoming)), false);
  assert.equal(f.signal(a.id, 1, "bb", t0 - 1), true);
  assert.ok(f.signal(b.id, 1, "aa"));
  assert.throws(() => write(() => events.claim(a, "unknown")), { code: "WATCH_CONFLICT" });
  const first = f.claim(a);
  assert.equal(f.claim(a), null);
  assert.equal(
    db.prepare("SELECT count(*) n FROM follow_up_events WHERE step_id=?").get(first.stepId).n,
    2,
  );
  assert.ok(!events.hasPending(a));
  assert.ok(events.hasPending(b));
  assert.equal(f.signal(a.id, 1, "aa"), false);
  assert.ok(f.signal(a.id, 1, "cc"));
  assert.throws(() => write(() => events.claim(a, first.stepId)), { code: "WATCH_CONFLICT" });
  assert.throws(() => write(() => events.claim(b, first.stepId)), { code: "WATCH_CONFLICT" });
  assert.equal(f.submitModel(first), null);
  const replacement = f.claim(f.get(a.id));
  assert.equal(
    db.prepare("SELECT count(*) n FROM follow_up_events WHERE step_id=?").get(replacement.stepId).n,
    1,
  );
  const paused = f.patch(replacement, { state: "paused" });
  assert.equal(f.signal(a.id, 1, "cc"), false);
  const resumed = f.patch(paused, { state: "waiting", nextDueAt: t0 });
  assert.ok(f.signal(a.id, resumed.epoch, "cc"));
  assert.equal(
    db.prepare("SELECT count(*) n FROM follow_up_events WHERE event_key='aa'").get().n,
    0,
  );
});

test("writer interruption rolls back a partial claim; committed reads resume, submitted model work never repeats", (t) => {
  const { f, db, open, write, create } = fixture(t);
  const a = create("a");
  assert.ok(f.signal(a.id, 1, "mail-1"));
  db.exec(
    "CREATE TRIGGER abort_claim BEFORE UPDATE ON follow_ups BEGIN SELECT RAISE(ABORT,'rollback'); END",
  );
  assert.throws(() => f.claim(a), /rollback/);
  assert.ok(f.hasPending(a));
  assert.equal(f.history(a.id).steps.length, 0);
  db.exec("DROP TRIGGER abort_claim");
  const claimed = f.claim(a);
  const restarted = open();
  write(() => restarted.recoverInTransaction(false));
  assert.equal(restarted.signal(a.id, 1, "mail-1"), false);
  assert.equal(restarted.claim(claimed), null);
  const retry = restarted.claim(restarted.get(a.id));
  assert.ok(restarted.submitModel(retry, "analysis"));
  write(() => restarted.recoverInTransaction(false));
  assert.equal(restarted.get(a.id).reason, "WATCH_REVIEW_UNCERTAIN");
  assert.equal(restarted.due(t0 + 100).length, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM review_attempts").get().n, 1);
  assert.equal(db.prepare("SELECT step_id s FROM follow_up_events").get().s, claimed.stepId);
});

test("queue cap, deferred delivery and age trimming never drop the pending wake-up", (t) => {
  const { f, db, events, create, write } = fixture(t);
  const deferred = f.patch(create("a"), { reason: "deferred", force: true, nextDueAt: t0 + 5 });
  for (let i = 0; i < 35; i++) f.signal(deferred.id, 1, "e" + i);
  assert.equal(f.nextWake(), t0 + 5);
  assert.ok(f.get(deferred.id).backlog);
  assert.equal(db.prepare("SELECT count(*) n FROM follow_up_events").get().n, 32);
  write(() => events.trim(null, t0 + 31 * 86_400_000));
  assert.ok(f.hasPending(deferred));
  const now = f.patch(deferred, { reason: null, nextDueAt: t0 });
  f.claim(now);
  assert.equal(
    write(() => events.trim(deferred.id, t0 + 31 * 86_400_000)),
    32,
  );
  assert.equal(f.hasPending(now), false);
});
