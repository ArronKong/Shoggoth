"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { fixture, deliveryFixture } = require("./fixtures/follow-up-mail-service.cjs");
const { runService } = require("./follow-up-boundary-mailbox.cjs");

test("U16 a status without a post-deadline timestamp cannot start model work", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.advance(180001);
  const read = h.api.gmail.check;
  h.api.gmail.check = async (input) => ({ ...(await read(input)), checkedAt: undefined });
  await h.tick();
  assert.equal(h.f.get(id).reason, "WATCH_EVIDENCE_INCOMPLETE");
  assert.equal(h.f.get(id).draft, null);
  assert.deepEqual(h.observed, []);
});

test("U16 a post-generation mailbox mismatch invalidates the unsent draft", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.advance(180001);
  const read = h.api.gmail.check;
  h.state.inFlight = () => {
    h.api.gmail.check = async (input) => ({
      ...(await read(input)),
      mail: { ...input.mail, threadId: "bad" },
    });
  };
  await h.tick();
  assert.equal(h.f.get(id).reason, "WATCH_EVIDENCE_INCOMPLETE");
  assert.equal(h.f.get(id).draft, null);
  assert.equal(h.f.get(id).source.threadId, "ff");
  assert.deepEqual(h.observed, ["aa"]);
});

for (const change of ["cursor", "future", "credentials", "gap", "unfinished"]) {
  test("U21 rejects stale or incomplete final verification: " + change, async (t) => {
    const h = await deliveryFixture(t);
    const read = h.api.gmail.check;
    h.api.gmail.check = async (input) => {
      const result = await read(input);
      const mail = { ...result.mail };
      if (change === "cursor") mail.historyId = "1";
      if (change === "future") result.checkedAt++;
      if (change === "credentials") mail.scope = "other";
      if (change === "gap") mail.gap = "history_expired";
      if (change === "unfinished") mail.progress = { phase: "history" };
      return { ...result, mail };
    };
    await assert.rejects(h.approve(h.identity(h.item)), { code: "REVISION_CONFLICT" });
    assert.equal(h.calls.length, 0);
    assert.equal(h.f.db.prepare("SELECT count(*) AS n FROM follow_up_actions").get().n, 0);
  });
}

test("U42 1000 alternating interactions across two agents sharing a mailbox", {
  timeout: 120000,
}, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-agent-pairs-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const now = Date.now();
  const state = {
    now,
    indices: [1, 2],
    sentAt: now - 120000,
    replies: [],
    forbidden: [],
    reads: [],
    manualTimers: true,
  };
  await runService(root, state, async ({ commands }) => {
    const rows = await commands.seed({
      multiple: true,
      records: [0, 1].map((owner) => ({ index: owner + 1, owner, deadlineAt: now + 60000 })),
    });
    assert.notEqual(rows[0].agentId, rows[1].agentId);
    await commands.drive({ rows, now, replies: [] });
    for (let round = 0; round < 1000; round++) {
      const { id, agentId } = rows[round % 2];
      const other = rows[1 - (round % 2)];
      const [list, detail] = await Promise.all([
        commands.list(agentId),
        commands.detail({ id, agentId }),
        assert.rejects(commands.detail({ id: other.id, agentId }), { code: "WATCH_NOT_FOUND" }),
        assert.rejects(
          commands.change({ id: other.id, agentId, expectedRevision: 3, action: "cancel" }),
          { code: "WATCH_NOT_FOUND" },
        ),
      ]);
      assert.deepEqual(
        list.items.map((row) => row.id),
        [id],
      );
      assert.equal(detail.item.id, id);
      assert.equal(detail.item.agentId, agentId);
      assert.equal(detail.item.state, "waiting");
    }
    const snapshot = await commands.drive({
      rows,
      now: now + 60000,
      replies: [{ index: 2, at: now + 59999 }],
      hints: [2, 2],
    });
    assert.deepEqual(
      snapshot.map((row) => row.item.reason),
      ["unanswered", "replied"],
    );
    assert.deepEqual(
      snapshot.map((row) => row.eventIds.length),
      [1, 1],
    );
    assert.deepEqual(state.forbidden, []);
  });
});

test("U43–44 50 simulated lifecycle recoveries preserve one approval and one transport dispatch", {
  timeout: 120000,
}, async (t) => {
  let recovered = 0;
  for (let i = 0; i < 50; i++) {
    const cleanup = [];
    try {
      const h = await deliveryFixture({ after: (task) => cleanup.push(task) });
      const approval = h.identity(h.item);
      h.transport.mode = i % 2 ? "timeout" : "missing";
      const results = await Promise.allSettled([
        h.approve(approval),
        h.approve(approval),
        h.approve(h.identity(h.item)),
      ]);
      assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
      assert.equal(h.f.get(h.id).reason, "SEND_UNCERTAIN");
      await h.tick();
      const before = h.notices().length;
      await h.restart();
      h.push("late");
      h.push("late");
      await h.tick();
      assert.equal(h.notices().length, before);
      await assert.rejects(h.approve(approval));
      const item = await h.detail(h.id);
      assert.equal(item.sendReview, undefined);
      h.transport.mode = "ok";
      const reconciled = await Promise.allSettled([h.reconcile(item), h.reconcile(item)]);
      assert.equal(
        reconciled.filter((r) => r.status === "fulfilled" && r.value.reason === "sent").length,
        1,
      );
      await h.tick();
      assert.equal(h.notices().length, before + 1);
      assert.equal(h.calls.length, 1);
      assert.equal(h.calls[0].retries, 0);
      assert.equal(
        h.f.db.prepare("SELECT count(*) AS n FROM follow_up_actions WHERE state='sent'").get().n,
        1,
      );
      recovered++;
    } finally {
      for (const task of cleanup.reverse()) await task();
    }
  }
  t.diagnostic(JSON.stringify({ recovered, simulated: true, realSends: 0 }));
});
