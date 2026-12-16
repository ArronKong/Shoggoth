"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { FollowUpService } = require("../app/agent-service/follow-up-service");
const { validateResult } = require("../app/agent-service/follow-up-protocol");
const { compareTasks } = require("../app/agent-service/tracking-tasks");

async function backlog(t, count = 100) {
  const f = { time: 1790000000000, hidden: false };
  const seed = {
    state: "enabled",
    revision: 1,
    createdAt: f.time,
    updatedAt: f.time,
    definition: {
      name: "watch",
      intervalMs: 60000,
      deadlineAt: null,
      source: { kind: "public_json" },
      predicate: { op: "changed" },
    },
    target: { kind: "chat", sessionKey: "test-chat", profileId: "fixture-profile" },
  };
  const rows = Array.from({ length: count }, (_, i) => ({
    ...seed,
    id: "watch-" + i.toString(16).padStart(64, "0"),
    nextDueAt: f.time + i * 1000,
  }));
  const host = {
    running: true,
    now: () => f.time,
    groups: { store: { isInternalSessionKey: () => false } },
    products: {
      listAgentProfilesReadOnly: () => [
        { id: "fixture-profile", agentId: "fixture-agent", enabled: true },
        { id: "other", agentId: "agent-two", enabled: true },
      ],
    },
    store: { trackingProblem: () => null },
    sessions: {},
  };
  const service = new FollowUpService({ host, validate: () => {}, privateSession: () => f.hidden });
  t.after(() => service.close());
  host.store.trackingRows = (profile, history, session) =>
    rows.filter(
      (row) =>
        row.target.profileId === profile &&
        (row.state === "completed") === history &&
        (!session || session === row.target.sessionKey),
    );
  const list = async (params = {}) => {
    const args = { agentId: "fixture-agent", view: "all", limit: 50, ...params };
    return validateResult("followUp.list", await service.handle("followUp.list", args), args);
  };
  return { rows, f, list };
}

for (const direction of ["earlier", "later"])
  test("100 tasks remain unique across a cursor moved " + direction, async (t) => {
    const { rows, f, list } = await backlog(t);
    const first = await list();
    if (direction === "earlier") {
      for (const row of rows.slice(0, 40)) row.nextDueAt += 200000;
    } else rows[49].nextDueAt += 40000;
    rows[90].state = "paused";
    rows[91].nextDueAt = f.time;
    const second = await list({ cursor: first.nextCursor });
    const items = first.items.concat(second.items);
    assert.equal(second.nextCursor, null);
    assert.equal(items.length, 100);
    assert.deepEqual(new Set(items.map((row) => row.id)), new Set(rows.map((row) => row.id)));
    assert.deepEqual(second.items, [...second.items].sort(compareTasks));
    assert.equal(second.items[0].id, rows[91].id);
    assert.equal(second.items.at(-1).state, "paused");
  });

test("concurrent windows with the same last ID retain independent membership and current ordering", async (t) => {
  const { rows, f, list } = await backlog(t, 6);
  const a = await list({ limit: 2 });
  rows[0].nextDueAt += 9000;
  rows[2].nextDueAt = f.time;
  const b = await list({ limit: 2 });
  assert.equal(a.items[1].id, b.items[1].id);
  assert.notEqual(a.nextCursor, b.nextCursor);
  assert.match(a.nextCursor, /^page-[a-f0-9]{64}$/u);
  rows.push({ ...rows[0], id: "watch-" + "f".repeat(64), nextDueAt: f.time });
  rows[4].state = "blocked";
  rows[3].definition = { ...rows[3].definition, name: "edited" };
  const a2 = await list({ cursor: a.nextCursor });
  const b2 = await list({ cursor: b.nextCursor });
  const ids = (page) => page.items.map((row) => row.id);
  assert.deepEqual(
    ids(a2),
    [4, 2, 3, 5].map((i) => rows[i].id),
  );
  assert.deepEqual(
    ids(b2),
    [4, 3, 5, 0].map((i) => rows[i].id),
  );
  assert.equal(a2.items[2].name, "edited");
  assert.equal((await list()).items.length, 7);
});

test("scope changes, expired, evicted, unknown and reused cursors fail without granting access", async (t) => {
  const { f, list } = await backlog(t, 3);
  const { nextCursor: cursor } = await list({ limit: 1 });
  const invalid = { code: "WATCH_INVALID" };
  for (const extra of [
    { agentId: "agent-two" },
    { view: "history" },
    { sessionKey: "test-chat" },
    { state: "waiting" },
    { cursor: "page-" + "f".repeat(64) },
    { cursor: "watch-" + "f".repeat(64) },
  ]) {
    await assert.rejects(list({ cursor, ...extra }), invalid);
  }
  assert.equal((await list({ cursor })).items.length, 2);
  await assert.rejects(list({ cursor }), invalid);
  const expired = await list({ limit: 1 });
  f.time += 60000;
  await assert.rejects(list({ cursor: expired.nextCursor }), invalid);
  const oldest = await list({ limit: 1 });
  for (let n = 0; n < 64; n++) await list({ limit: 1 });
  await assert.rejects(list({ cursor: oldest.nextCursor }), invalid);
});

test("revocation, removal and changed filters are rechecked even after a cursor was issued", async (t) => {
  const { rows, f, list } = await backlog(t, 6);
  const { nextCursor } = await list({ limit: 1 });
  f.hidden = true;
  const hidden = await list({ cursor: nextCursor });
  assert.deepEqual(hidden.items, []);
  assert.equal(hidden.nextCursor, null);
  f.hidden = false;
  const query = { limit: 2, state: "waiting", sessionKey: "test-chat" };
  const first = await list(query);
  rows[1].state = "completed";
  rows[2].state = "paused";
  rows[3].state = "completed";
  rows[4].target = { ...rows[4].target, sessionKey: "other-chat" };
  const next = await list({ ...query, cursor: first.nextCursor });
  assert.deepEqual(
    next.items.map((row) => row.id),
    [rows[5].id],
  );
  assert.equal(next.nextCursor, null);
});

test("history reorders only unread tasks by latest update and excludes new completions", async (t) => {
  const { rows, list } = await backlog(t, 6);
  rows.slice(0, 5).forEach((row, i) => {
    row.state = "completed";
    row.updatedAt += i;
  });
  const query = { view: "history", limit: 2 };
  const first = await list(query);
  rows[0].updatedAt += 9;
  rows[5].state = "completed";
  const next = await list({ ...query, cursor: first.nextCursor });
  const last = await list({ ...query, cursor: next.nextCursor });
  assert.deepEqual(
    [...first.items, ...next.items, ...last.items].map((row) => row.id),
    [4, 3, 0, 2, 1].map((i) => rows[i].id),
  );
  assert.equal(last.nextCursor, null);
});
