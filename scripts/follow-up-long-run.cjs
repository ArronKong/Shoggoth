"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { deliveryFixture } = require("./fixtures/follow-up-mail-service.cjs");

const day = 86_400_000;
const offline = "WATCH_SOURCE_UNAVAILABLE";
const samples = [
  {
    name: "lost push, reply one minute before deadline",
    offset: -60_000,
    reason: "replied",
    kinds: ["reply"],
  },
  {
    name: "reply exactly at deadline, duplicate push",
    offset: 0,
    reason: "replied",
    kinds: ["reply"],
    pushed: true,
  },
  { name: "reply one millisecond after deadline", offset: 1, reason: "late", kinds: ["reply"] },
  {
    name: "silent reply during outage",
    offset: -60_000,
    reason: "replied",
    kinds: [],
    quiet: true,
  },
  { name: "no reply after a complete recovery check", kinds: ["draft"] },
];

function receipts(h) {
  return {
    chat: h.notices().map((event) => event.id),
    desktop: h.desktop.map((notice) => notice.noticeId),
  };
}

function record(h, id, count, latestKind = null) {
  const saved = h.f.get(id);
  const { chat, desktop } = receipts(h);
  assert.equal(chat.length, count);
  assert.equal(desktop.length, count);
  assert.equal(new Set(chat).size, chat.length);
  assert.equal(new Set(desktop).size, desktop.length);
  if (latestKind) {
    assert.equal(saved.outbox.kind, latestKind);
    assert.equal(saved.outbox.state, "published");
    assert.equal(saved.outbox.eventId, chat.at(-1));
    assert.equal(desktop.at(-1), "condition-watch-" + saved.outbox.id.slice(7));
  } else {
    assert.equal(saved.outbox ?? null, null);
  }
  assert.deepEqual(h.calls, []);
  return { chat, desktop };
}

async function replay(h) {
  h.push("replay");
  h.push("replay");
  await h.tick();
  await h.tick();
}

for (const sample of samples) {
  test("F13 virtual 10-day run: " + sample.name, { timeout: 20_000 }, async (t) => {
    const h = await deliveryFixture(t, true);
    const start = h.rule.deadlineAt - 180_000;
    const deadline = start + 3 * day;
    Object.assign(h.rule, {
      deadlineAt: deadline,
      onReply: sample.quiet ? "close_quietly" : "notify",
    });
    const id = await h.create();
    let clock = start;
    let modelCalls = 0;
    const generateReview = h.service.generateReview.bind(h.service);
    h.service.generateReview = (...args) => {
      modelCalls++;
      return generateReview(...args);
    };
    const trace = [];
    const snapshot = (stage) => {
      const row = h.f.get(id);
      trace.push({
        stage,
        at: clock,
        state: row.state,
        reason: row.reason,
        reads: h.seen.length,
        modelCalls,
        sendRequests: h.calls.length,
        ...receipts(h),
      });
    };
    // Advance the real Service's injected clock, keeping its on-disk SQLite store.
    function move(to) {
      h.advance(to - clock);
      clock = to;
    }
    await h.tick();
    snapshot("created");
    for (const at of [start + day, start + 2 * day]) {
      move(at);
      await h.tick();
      assert.equal(h.f.get(id).state, "waiting");
      record(h, id, 0);
    }
    assert.deepEqual(h.observed, []);
    snapshot("before sleep");

    // No tick for three virtual days. Mailbox activity can occur during sleep.
    h.state.fault = offline;
    if (sample.offset !== undefined) h.reply(deadline + sample.offset);
    move(start + 5 * day);
    if (sample.pushed) await replay(h);
    await h.restart();
    await h.tick();
    const during = h.f.get(id);
    assert.equal(during.state, "needs_attention");
    assert.equal(during.reason, offline);
    assert.equal(during.lastVerifiedAt, start + 2 * day);
    assert.equal(during.draft, null);
    assert.deepEqual(h.observed, []);
    const attention = record(h, id, 1, "attention");
    snapshot("offline wake");

    // Repeated scheduler wakes and a storage reopen while still offline.
    move(start + 6 * day);
    await h.restart();
    await h.tick();
    await h.tick();
    assert.deepEqual(record(h, id, 1, "attention"), attention);
    assert.deepEqual(h.observed, []);
    snapshot("offline restart");

    h.state.fault = null;
    move(start + 7 * day);
    const beforeReads = h.seen.length;
    await h.tick(); // recovery without relying on a push
    assert.ok(h.seen.length > beforeReads);
    const recovered = h.f.get(id);
    assert.equal(recovered.lastVerifiedAt, clock);
    if (sample.reason) {
      assert.equal(recovered.state, "completed");
      assert.equal(recovered.reason, sample.reason);
      assert.equal(recovered.fact.receivedAt, deadline + sample.offset);
      assert.equal(recovered.draft, null);
      assert.deepEqual(h.observed, []);
    } else {
      assert.equal(recovered.state, "awaiting_user");
      assert.ok(recovered.draft);
      assert.deepEqual(h.observed, ["aa"]);
    }
    const expectedCount = 1 + sample.kinds.length;
    const latestKind = sample.kinds.at(-1);
    const published = record(h, id, expectedCount, latestKind);
    snapshot("recovered");

    move(start + 8 * day);
    await replay(h);
    await h.restart();
    await replay(h);
    move(start + 10 * day);
    await replay(h);
    const final = h.f.get(id);
    assert.equal(final.state, recovered.state);
    assert.equal(final.reason, recovered.reason);
    assert.deepEqual(final.fact, recovered.fact);
    assert.deepEqual(final.draft, recovered.draft);
    assert.deepEqual(record(h, id, expectedCount, latestKind), published);
    assert.deepEqual(h.observed, sample.reason ? [] : ["aa"]);
    assert.equal(
      h.notices().filter((event) => event.content.text.includes("尚未收到")).length,
      sample.reason ? 0 : 1,
    );
    assert.equal(modelCalls, expectedCount + (sample.reason ? 0 : 1));
    assert.equal(h.noticesAuthored.length, expectedCount);
    snapshot("after final replay");
    t.diagnostic(
      JSON.stringify({
        virtualDays: 10,
        deadline,
        receivedAt: recovered.fact?.receivedAt ?? null,
        initialPush: Boolean(sample.pushed),
        trace,
      }),
    );
  });
}
