"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const { FollowUpRunner } = require("../app/agent-service/follow-up-runner");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { digest } = require("../app/agent-service/condition-watch-protocol");

const T = Date.UTC(2026, 11, 13);

function fixture(t, capacity = 3) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tracking-fairness-")));
  const paths = resolveServicePaths({
    trustedRoot: root,
    homeDir: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profiles"),
    cacheRoot: path.join(root, "cache"),
  });
  fs.mkdirSync(paths.stateDir, { mode: 0o700 });
  const database = new ConditionWatchStore({ paths, now: () => T }).open();
  const store = database.followUps;
  const published = [],
    errors = [],
    reads = [];
  const host = {
    now: () => T,
    running: true,
    generation: 1,
    wake() {},
    onError: (error) => errors.push(error),
    sanitize: (value) => value,
    projectText: (_target, value) => value,
    transcripts: { getEvent: () => null },
    mailReconcileIntervalMs: 60000,
    trackingCapacity: (profile) =>
      [...runner.jobs.values()].filter((job) => job.profileId === profile).length < capacity,
  };
  const runner = new FollowUpRunner({
    host,
    store,
    checkAccess() {},
    checkTarget() {},
    async verifyMailbox() {},
    reader: (row) => ({
      async check() {
        reads.push(row.id);
        return { status: "more", mail: row.source };
      },
    }),
    publish: (_target, _watch, id) => published.push(id),
  });
  t.after(async () => {
    await runner.close();
    database.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  function add(n, profileId, nextDueAt = T, notify = false) {
    const row = store.create({
      id: "follow-" + digest(n),
      state: "waiting",
      nextDueAt,
      target: {
        kind: "chat",
        profileId,
        sessionKey: "session",
        sessionId: "chat",
        messageId: "prompt",
      },
      definition: { source: { kind: "composio_trigger" } },
      followUp: { name: "fixture", deadlineAt: T + 1000 },
      source: { messageId: "abc", historyId: "92", email: "fixture@example.org" },
    });
    return notify
      ? store.patch(row, {
          state: nextDueAt == null ? "completed" : "waiting",
          outbox: {
            id: "notice-" + digest(n),
            kind: "remind",
            state: "pending",
            text: "Reminder",
            createdAt: T,
          },
        })
      : row;
  }
  const drain = () => Promise.all([...runner.jobs.values()].map((job) => job.promise));
  return { runner, store, add, drain, reads, published };
}

test("agent selection precedes the candidate limit and preserves foreground chat admission", async (t) => {
  const { runner, add, drain, reads } = fixture(t);
  for (let i = 0; i < 16; i++) add(i, "A", T - 1);
  const b = add(16, "B");
  runner.noteChat(100);
  runner.tick(T, 899);
  assert.equal(runner.jobs.size, 0);
  runner.tick(T, 900);
  assert.equal(runner.jobs.size, 4);
  assert.ok(runner.jobs.has(b.id));
  runner.tick(T, 901);
  await drain();
  assert.equal(new Set(reads).size, 4);
  assert.equal(reads.length, 4);
});

test("one available slot alternates repeated scans and a completed task's notification", async (t) => {
  const { runner, add, drain, published, reads, store } = fixture(t, 1);
  for (let i = 0; i < 4; i++) add(i, "A");
  const completed = add(4, "A", null, true);
  for (let i = 0; i < 3; i++) {
    runner.tick(T + i);
    await drain();
    if (i === 1) assert.deepEqual(published, [completed.outbox.id]);
  }
  assert.equal(reads.length, 2);
  assert.equal(store.get(completed.id).outbox.state, "published");
  assert.deepEqual(published, [completed.outbox.id]);
});

test("a due check beyond the first 16 rows still blocks that task's stale reminder", async (t) => {
  const { runner, add, store, drain, published } = fixture(t);
  for (let i = 0; i < 16; i++) add(i, "A", T - 1);
  const pending = add(16, "A", T, true);
  assert.ok(!store.due(T).some((row) => row.id === pending.id));
  runner.preferDelivery = true;
  runner.tick(T);
  await drain();
  assert.deepEqual(published, []);
  assert.equal(store.get(pending.id).outbox.state, "pending");
});

test("agents rotate across ticks even when every scan returns more", async (t) => {
  const { runner, add, drain, reads } = fixture(t);
  const ids = Array.from({ length: 20 }, (_, i) => add(i, "agent-" + i).id);
  for (let i = 0; i < 5; i++) {
    runner.tick(T);
    await drain();
  }
  assert.deepEqual(new Set(reads), new Set(ids));
});
