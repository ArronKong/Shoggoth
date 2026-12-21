"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { openDatabase } = require("../app/agent-service/inspiration-database");
const tracking = require("../app/agent-service/tracking-tasks");
const archive = require("../app/agent-service/tracking-usage-archive");

const T = Date.UTC(2026, 10, 10);
const NOW = T + 30 * 86400000;
const watch = { id: "watch-a", target: { profileId: "a" }, createdAt: T };
const follow = { ...watch, id: "follow-b", followUp: {} };

function fixture(t, followUps = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "usage-archive-"));
  const file = path.join(dir, "tracking.sqlite");
  let db = openDatabase(file);
  t.after(() => {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`
    CREATE TABLE watches(id TEXT PRIMARY KEY,profile_id,state,data);
    INSERT INTO watches VALUES('watch-a','a','enabled','{}');
    CREATE TABLE checks(seq INTEGER PRIMARY KEY,id,watch_id REFERENCES watches(id) ON DELETE CASCADE,created_at,state,data);
    CREATE TABLE events(seq INTEGER PRIMARY KEY,watch_id,created_at,data);
    CREATE TABLE review_attempts(watch_id,profile_id,started_at,input_tokens,output_tokens);
    ${
      followUps
        ? `CREATE TABLE follow_ups(id TEXT PRIMARY KEY,profile_id,state,data);
      INSERT INTO follow_ups VALUES('follow-b','a','waiting','{}');
      CREATE TABLE follow_up_steps(seq INTEGER PRIMARY KEY,id,follow_id REFERENCES follow_ups(id) ON DELETE CASCADE,
        kind,started_at,finished_at,outcome,reason);
      CREATE TABLE follow_up_outbox(follow_id,published_at);`
        : ""
    }
  `);
  tracking.installTracking(db, followUps);
  return {
    db,
    reopen() {
      db.close();
      db = openDatabase(file);
      tracking.installTracking(db, followUps);
      return db;
    },
  };
}

test("rolling task usage survives the history caps, rollback, reopen, expiry and cascading deletes", (t) => {
  const h = fixture(t);
  let db = h.db;
  const usage = (row, time) => tracking.trackingDetail(db, row, time).usage;
  db.exec("BEGIN");
  const mode = db.prepare("INSERT INTO tracking_read_modes VALUES(?,?)");
  const check = db.prepare("INSERT INTO checks VALUES(NULL,?,'watch-a',?,?,?)");
  const step = db.prepare("INSERT INTO follow_up_steps VALUES(NULL,?,'follow-b',?,?,?,?,NULL)");
  const wait = db.prepare("INSERT INTO tracking_user_waits VALUES(NULL,'follow-b',?,?)");
  for (let i = 0; i < 2010; i++) {
    const at = T + i * 60000;
    const state = ["ok", "ok", "interrupted", "canceled", "paused"][i] ?? "ok";
    check.run(
      "w" + i,
      at,
      state === "paused" ? "ok" : state,
      JSON.stringify({
        finishedAt: at + 7,
        additionalReads: i === 0 ? 1 : 0,
        private: "https://fixture.invalid/private",
      }),
    );
    step.run("s" + i, i === 5 ? "analysis" : "check", at, at + 9, state);
    if (i !== 6) {
      mode.run("w" + i, i % 2);
      mode.run("s" + i, i % 2);
    }
    if (i < 260) wait.run(at - 10, at + 15);
  }
  db.exec("COMMIT");
  const expected = [NOW, NOW + 1, NOW + 15, NOW + 60000, NOW + 60001].map((time) => [
    time,
    usage(watch, time),
    usage(follow, time),
  ]);
  assert.equal(expected[0][1].checks, 2011);
  assert.equal(expected[0][2].checks, 2009);
  assert.equal(expected[0][2].timing.userWaitMs, 259 * 25 + 15);
  const trim = `DELETE FROM checks WHERE seq<=10;
    DELETE FROM follow_up_steps WHERE seq<=10;
    DELETE FROM tracking_user_waits WHERE seq<=5;`;
  db.exec("BEGIN;" + trim + "ROLLBACK");
  assert.equal(db.prepare("SELECT count(*) n FROM tracking_usage_samples").get().n, 0);
  assert.deepEqual(usage(watch, NOW), expected[0][1]);
  db.exec("BEGIN;" + trim + "COMMIT");
  assert.equal(db.prepare("SELECT count(*) n FROM checks").get().n, 2000);
  assert.equal(db.prepare("SELECT count(*) n FROM tracking_read_modes WHERE id='w0'").get().n, 0);
  assert.ok(
    db
      .prepare("SELECT * FROM tracking_usage_samples")
      .all()
      .every((r) => Object.values(r).every(Number.isSafeInteger)),
  );
  db = h.reopen();
  db.exec(trim);
  for (const [time, a, b] of expected) {
    archive.prune(db, time, watch.id);
    archive.prune(db, time, follow.id);
    assert.deepEqual(usage(watch, time), a);
    assert.deepEqual(usage(follow, time), b);
  }
  db.exec("DELETE FROM watches");
  assert.equal(db.prepare("SELECT count(*) n FROM tracking_usage_owners").get().n, 1);
  assert.deepEqual(usage(follow, NOW + 60001), expected.at(-1)[2]);
  db.exec("DELETE FROM follow_ups");
  for (const table of ["tracking_usage_owners", "tracking_usage_samples"])
    assert.equal(db.prepare("SELECT count(*) n FROM " + table).get().n, 0);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
});

test("v5 without follow-ups coalesces equal samples and keeps zero distinct from unknown", (t) => {
  const { db } = fixture(t, false);
  db.exec(`INSERT INTO checks VALUES(NULL,'one','watch-a',${T},'ok','{"finishedAt":${T}}'),
    (NULL,'two','watch-a',${T},'ok','{"finishedAt":${T},"additionalReads":1}');
    INSERT INTO tracking_read_modes VALUES('one',1),('two',1);
    DELETE FROM checks;`);
  assert.equal(db.prepare("SELECT count(*) n FROM tracking_usage_samples").get().n, 1);
  const timing = { onlineMs: null, recoveryMs: null, userWaitMs: null };
  assert.equal(archive.merge(db, watch.id, T, NOW, timing), 3);
  assert.deepEqual(timing, { onlineMs: null, recoveryMs: 0, userWaitMs: null });
  archive.prune(db, NOW + 1);
  assert.equal(db.prepare("SELECT count(*) n FROM tracking_usage_samples").get().n, 0);
});

test("one check per minute for 30 days keeps a compact numeric archive and bounded detail lookup", (t) => {
  const { db } = fixture(t);
  const used = () =>
    (db.prepare("PRAGMA page_count").get().page_count -
      db.prepare("PRAGMA freelist_count").get().freelist_count) *
    db.prepare("PRAGMA page_size").get().page_size;
  const baseline = used();
  db.exec(`BEGIN;
    WITH RECURSIVE ticks(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ticks WHERE i<43199)
    INSERT INTO checks SELECT NULL,'w'||i,'watch-a',${T}+60000*i,'ok',
      json_object('finishedAt',${T}+60000*i+i%500,'private','https://fixture.invalid/private') FROM ticks;
    INSERT INTO tracking_read_modes SELECT id,seq%2 FROM checks;
    DELETE FROM checks WHERE seq<=41200;
    COMMIT;`);
  const footprint = used() - baseline;
  assert.equal(db.prepare("SELECT count(*) n FROM tracking_usage_samples").get().n, 41200);
  assert.ok(footprint < 2 * 1024 * 1024, "archive plus retained history exceeds 2 MiB");
  const durations = [];
  for (let i = 0; i < 20; i++) {
    const start = performance.now();
    const { usage } = tracking.trackingDetail(db, watch, NOW);
    durations.push(performance.now() - start);
    assert.equal(usage.checks, 43200);
    assert.equal(usage.timing.onlineMs + usage.timing.recoveryMs, 86 * 499 * 250 + 199 * 100);
  }
  const p95 = durations.sort((a, b) => a - b)[18];
  t.diagnostic(
    `detail P95 ${p95.toFixed(2)} ms, additional SQLite pages in use ${footprint} bytes`,
  );
  assert.ok(p95 < 300);
});
