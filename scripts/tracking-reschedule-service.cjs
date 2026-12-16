"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/follow-up-watch.cjs");
const { probe } = require("../app/agent-service/condition-watch-probe");

const hour = 3600000;
const day = 24 * hour;
const start = Date.parse("2027-01-01T00:00:00Z");
const once = { op: "missing_at", value: "日报.md", at: start + hour / 2 };
const later = { ...once, at: start + 1.5 * hour };
const move = "把截止时间改到今天北京时间 09:30";
const denied = { code: /^WATCH_(?:INVALID|ACCESS_DENIED|CONFLICT|SETUP_CRITERIA)$/u };

function prepare(f, predicate, sourceQuote = move, extra = {}) {
  return f.turn(sourceQuote)("watch_prepare", { sourceQuote, amend: { predicate }, ...extra });
}

function confirm(f, { setupId, watchId, expectedRevision, definition }, sourceQuote = "确认") {
  return f.turn(sourceQuote)("watch_update", {
    sourceQuote,
    setupId,
    watchId,
    expectedRevision,
    definition,
  });
}

async function reschedule(f, predicate, quote) {
  const before = f.store.get(f.id);
  const history = f.store.history(f.id);
  const pending = await prepare(f, predicate, quote);
  assert.equal(pending.watchId, f.id);
  assert.equal(pending.expectedRevision, before.revision);
  assert.ok(pending.needsConfirmation && pending.confirmationQuestionId);
  assert.deepEqual(pending.changes, ["predicate"]);
  assert.deepEqual(pending.definition.predicate, predicate);
  assert.deepEqual(f.store.get(f.id), before);
  const { watch } = await confirm(f, pending);
  assert.equal(watch.id, f.id);
  const after = f.store.get(f.id);
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.epoch, before.epoch + 1);
  assert.equal(after.state, before.state);
  assert.equal(after.target.sessionId, before.target.sessionId);
  assert.deepEqual(after.binding, before.binding);
  assert.deepEqual(after.definition, { ...before.definition, predicate });
  assert.deepEqual(f.store.history(f.id), history);
  assert.deepEqual(
    (await f.list()).map((item) => item.id),
    [f.id],
  );
  return after;
}

async function create(t, f, definition, sourceQuote) {
  const { watch } = await f.turn(sourceQuote)("watch_create", { sourceQuote, definition });
  assert.equal(watch.state, "enabled");
  f.id = watch.id;
  t.after(() => {
    assert.deepEqual(f.reviews, []);
    assert.deepEqual(f.requests, []);
  });
  return () => f.events.filter((e) => e.kind === "assistant").map((e) => e.content.text);
}

async function reports(t, predicate = once) {
  const f = await fixture(t);
  f.time = start;
  fs.mkdirSync(path.join(f.root, "reports"));
  const when = predicate.op === "missing_daily" ? "每天北京时间 08:30" : "今天北京时间 08:30";
  const notices = await create(
    t,
    f,
    {
      name: "核对日报",
      source: { kind: "directory", path: "reports" },
      predicate,
      intervalMs: hour,
    },
    when + " 前 reports 未生成 " + predicate.value + " 就提醒我",
  );
  await f.tick(null, 0);
  assert.ok(f.store.history(f.id).checks.length);
  return { f, notices };
}

for (const present of [false, true]) {
  test(
    "one-off report cancels the old wake and checks the new deadline, present=" + present,
    async (t) => {
      const { f, notices } = await reports(t);
      assert.equal(f.store.get(f.id).nextDueAt, once.at);
      await reschedule(f, later, move);
      await f.tick(null, 0);
      const history = f.store.history(f.id);
      await f.tick(null, hour / 2);
      assert.deepEqual(f.store.history(f.id), history);
      assert.deepEqual(notices(), []);
      if (present) fs.writeFileSync(path.join(f.root, "reports", once.value), "synthetic");
      await f.tick(null, hour / 2);
      assert.deepEqual(notices(), []);
      await f.tick(null, hour / 2);
      await f.tick(null, hour);
      assert.equal(f.store.get(f.id).state, "completed");
      assert.equal(notices().length, present ? 0 : 1);
      if (!present) assert.match(notices()[0], /日报\.md/u);
    },
  );
}

test("daily report changes zone and clock and derives filenames from the new local date", async (t) => {
  const daily = {
    op: "missing_daily",
    value: "日报-{date}.md",
    localTime: "08:30",
    timeZone: "Asia/Shanghai",
  };
  const { f, notices } = await reports(t, daily);
  await assert.rejects(
    prepare(f, { ...daily, value: "周报-{date}.md", localTime: "09:30" }),
    denied,
  );
  await reschedule(
    f,
    { ...daily, localTime: "17:00", timeZone: "America/Los_Angeles" },
    "每天检查时间改到洛杉矶时间 17:00",
  );
  await f.tick(null, 0);
  assert.equal(f.store.get(f.id).checkpoint.dueAt, start + hour);
  await f.tick(null, hour / 2);
  assert.deepEqual(notices(), []);
  await f.tick(null, hour / 2);
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /America\/Los\\?_Angeles.*日报-2026-12-31\.md/u);
  for (let i = 0; i < 24; i++) await f.tick(null, hour);
  assert.equal(notices().length, 2);
  assert.match(notices()[1], /日报-2027-01-01\.md/u);
});

test("pausing and moving a settled morning report to the afternoon keeps tomorrow's window", async (t) => {
  const daily = {
    op: "missing_daily",
    value: "日报-{date}.md",
    localTime: "08:30",
    timeZone: "Asia/Shanghai",
  };
  const { f, notices } = await reports(t, daily);
  await f.tick(null, hour / 2);
  assert.equal(notices().length, 1);
  assert.ok(f.store.history(f.id).checks.some((c) => c.event?.state === "published"));
  assert.equal(f.store.get(f.id).checkpoint.dueAt, start + day + hour / 2);
  await f.change("watch.setEnabled", { enabled: false });
  const updated = await reschedule(
    f,
    { ...daily, localTime: "14:30" },
    "检查时间改到每天北京时间 14:30",
  );
  const tomorrow = start + day + 6.5 * hour;
  assert.equal(updated.nextDueAt, null);
  assert.equal(updated.checkpoint.dueAt, tomorrow);
  await f.change("watch.setEnabled", { enabled: true });
  await f.tick(null, 0);
  assert.equal(f.store.get(f.id).checkpoint.dueAt, tomorrow);
  for (let i = 0; i < 29; i++) await f.tick(null, hour);
  assert.equal(notices().length, 1);
  await f.tick(null, hour);
  assert.equal(notices().length, 2);
  assert.match(notices()[1], /日报-2027-01-02\.md/u);
});

test("rescheduling needs a private chat, explicit instruction and separate confirmation", async (t) => {
  const { f } = await reports(t);
  const before = f.store.get(f.id);
  const message = {
    groupId: "group",
    id: "question",
    seq: 1,
    body: move,
    author: { kind: "user" },
    originKey: "user:fixture",
  };
  f.service.groups.bindWatchDelivery = () => ({ groupId: message.groupId, messageId: message.id });
  Object.assign(f.service.groups.store, {
    getMessage: () => message,
    latestUserMessage: () => message,
    cronDeliveryGroup: () => ({ id: message.groupId, name: "fixture" }),
  });
  await assert.rejects(
    f.service.tool(
      "watch_prepare",
      { sourceQuote: move, amend: { predicate: later } },
      {
        run: {
          source: "chat",
          profileId: "fixture-profile",
          status: "running",
          idempotencyKey: "shoggoth:chat-send:group-turn-fixture",
        },
        assertCurrent() {},
      },
    ),
    { code: "WATCH_ACCESS_DENIED" },
  );
  await assert.rejects(prepare(f, later, "现在的截止时间是什么时候？"), denied);
  await assert.rejects(
    f.turn("不要" + move)("watch_prepare", { sourceQuote: move, amend: { predicate: later } }),
    denied,
  );
  await assert.rejects(prepare(f, { ...later, value: "周报.md" }), denied);
  await assert.rejects(prepare(f, { ...later, at: f.time }), denied);
  const pending = await prepare(f, later);
  await assert.rejects(confirm(f, pending, "先看看"), { code: "WATCH_SETUP_CONFIRM" });
  const replacement = await prepare(
    f,
    { ...later, at: start + 2 * hour },
    "截止时间改到北京时间 10:00",
    { setupId: pending.setupId },
  );
  await assert.rejects(confirm(f, pending), { code: "WATCH_SETUP_STALE" });
  assert.equal(replacement.setupId, pending.setupId);
  assert.notEqual(replacement.confirmationQuestionId, pending.confirmationQuestionId);
  assert.deepEqual(f.store.get(f.id), before);
});

test("pausing invalidates a prepared deadline change without re-enabling the task", async (t) => {
  const { f } = await reports(t);
  const pending = await prepare(f, later);
  await f.change("watch.setEnabled", { enabled: false });
  const paused = f.store.get(f.id);
  assert.equal(paused.state, "paused");
  await assert.rejects(confirm(f, pending), { code: "WATCH_CONFLICT" });
  assert.deepEqual(f.store.get(f.id), paused);
});

test("an unprocessed deadline cannot be moved even with a previously prepared proposal", async (t) => {
  const { f } = await reports(t);
  f.time = once.at - 1;
  const pending = await prepare(f, later);
  f.time++;
  await assert.rejects(confirm(f, pending), denied);
  await assert.rejects(prepare(f, later), denied);
  assert.deepEqual(f.store.get(f.id).definition.predicate, once);
});

for (const op of ["no_commits", "no_releases"]) {
  test(
    op + " keeps the bound repository and window length across rescheduling and restart",
    async (t) => {
      const f = await fixture(t);
      f.time = start;
      const commits = op === "no_commits";
      const source = {
        kind: "github_activity",
        owner: "octo",
        repo: "app",
        ...(commits && { branch: "main" }),
      };
      const predicate = { op, durationMs: 2 * day, at: start + 2 * day };
      const calls = [];
      const request = async (url) => {
        const { pathname } = new URL(url);
        calls.push(pathname);
        const data =
          pathname === "/repos/octo/app"
            ? { id: 61, full_name: "octo/app", private: false }
            : pathname === "/repos/octo/app/branches/main"
              ? { name: "main", commit: { sha: "a".repeat(40) } }
              : [];
        return {
          url,
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify(data)),
        };
      };
      const inject = () => {
        f.service.readProbe = (definition, options) => probe(definition, { ...options, request });
      };
      inject();
      const notices = await create(
        t,
        f,
        { name: "检查进度", source, predicate },
        commits
          ? "盯着 octo/app 的 main 分支，两天没提交提醒我"
          : "盯着 octo/app，两天没发版提醒我",
      );
      const quote = "时间改到下周五北京时间 08:00";
      const next = { ...predicate, at: start + 7 * day };
      await assert.rejects(prepare(f, { ...next, durationMs: day }, quote), denied);
      if (commits) {
        await assert.rejects(
          prepare(f, next, quote, {
            amend: { predicate: next, source: { ...source, branch: "dev" } },
          }),
          denied,
        );
        await f.change("watch.setEnabled", { enabled: false });
      }
      const count = calls.length;
      const updated = await reschedule(f, next, quote);
      assert.equal(updated.nextDueAt, commits ? null : next.at);
      await f.restart("B");
      inject();
      if (commits) await f.change("watch.setEnabled", { enabled: true });
      assert.equal(f.store.get(f.id).nextDueAt, next.at);
      assert.equal((await f.detail()).tracking.condition.fromAt, next.at - next.durationMs);
      await f.tick(null, 2 * day);
      assert.equal(calls.length, count);
      assert.deepEqual(notices(), []);
      await f.tick(null, 5 * day);
      assert.ok(
        calls.slice(count).includes("/repos/octo/app/" + (commits ? "commits" : "releases")),
      );
      assert.equal(f.store.get(f.id).state, "completed");
      assert.equal(notices().length, 1);
    },
  );
}

test("the changed deadline stays with its own chat, survives restart, and is deleted with the task", async (t) => {
  const { validateParams, validateResult } = require("../app/agent-service/follow-up-protocol");
  const { f } = await reports(t, { ...once, timeZone: "Asia/Shanghai" });
  const changed = { ...later, timeZone: "Asia/Tokyo" };
  const updated = await reschedule(f, changed, "请把截止时间改到今天东京时间 10:30");
  const expected = {
    before: { at: once.at, timeZone: "Asia/Shanghai" },
    after: { at: later.at, timeZone: "Asia/Tokyo" },
  };
  const card = async (sessionKey) => {
    const args = validateParams("followUp.list", { agentId: "fixture-agent", sessionKey });
    const result = await f.service.followUps.handle("followUp.list", args);
    return validateResult("followUp.list", result, args);
  };
  assert.deepEqual((await card("another-chat")).items, []);
  assert.equal((await f.list())[0].tracking.scheduleChange, undefined);
  const key = updated.target.sessionKey;
  const result = await card(key);
  const [item] = result.items;
  assert.deepEqual(item.tracking.changes, ["deadlineAt", "timeZone"]);
  assert.deepEqual(item.tracking.scheduleChange, expected);
  for (const wrong of [
    { ...expected, log: "outside" },
    { ...expected, before: { at: -1 } },
    { ...expected, after: { at: later.at, timeZone: "No/Such_Zone" } },
    { ...expected, after: expected.before },
  ]) {
    assert.throws(
      () =>
        validateResult(
          "followUp.list",
          {
            ...result,
            items: [{ ...item, tracking: { ...item.tracking, scheduleChange: wrong } }],
          },
          { agentId: "fixture-agent", sessionKey: key },
        ),
      { code: "WATCH_UNAVAILABLE" },
    );
  }
  await f.restart("B");
  const detail = await f.detail();
  assert.equal(detail.tracking.condition.timeZone, "Asia/Tokyo");
  assert.deepEqual(
    detail.tracking.timeline.find((e) => e.kind === "updated").scheduleChange,
    expected,
  );
  assert.deepEqual((await card(key)).items[0].tracking.scheduleChange, expected);
  const saved = () =>
    f.store.db
      .prepare("SELECT data FROM tracking_schedule_changes")
      .all()
      .map((row) => JSON.parse(row.data));
  assert.deepEqual(saved(), [expected]);
  f.store.delete(f.store.get(f.id));
  assert.deepEqual(saved(), []);
});

test("a daily clock change and an absolute date are different contracts", async (t) => {
  const rule = {
    op: "missing_daily",
    value: "日报.md",
    localTime: "08:30",
    timeZone: "Asia/Shanghai",
  };
  const { f } = await reports(t, rule);
  const next = { ...rule, localTime: "09:30" };
  await assert.rejects(prepare(f, next, "把截止时间改到 12:15"), denied);
  await assert.rejects(
    prepare(f, { ...next, timeZone: "Asia/Tokyo" }, "改到每天北京时间 09:30"),
    denied,
  );
  await assert.rejects(prepare(f, next, "能不能改到每天 09:30？"), denied);
  await reschedule(f, next, "把截止时间改为每天 09:30");
  const update = (await f.detail()).tracking.timeline.find((e) => e.kind === "updated");
  assert.equal(update.summary, "deadlineAt");
  assert.deepEqual(update.scheduleChange, {
    before: { localTime: rule.localTime, timeZone: rule.timeZone },
    after: { localTime: next.localTime, timeZone: next.timeZone },
  });
});

for (const crossed of ["new", "previous"]) {
  test(
    "daily confirmation does not roll into another day after the " + crossed + " cutoff",
    async (t) => {
      const previous = {
        op: "missing_daily",
        value: "日报.md",
        localTime: "08:30",
        timeZone: "Asia/Shanghai",
      };
      const { f } = await reports(t, previous);
      const at = start + (crossed === "previous" ? 30 : 25) * 60000;
      const next = { ...previous, localTime: crossed === "previous" ? "08:35" : "08:25" };
      f.time = at - 1000;
      const proposal = await prepare(f, next, "把每日截止时间改为 " + next.localTime);
      assert.equal(proposal.cutoffChange.before, start + 30 * 60000);
      assert.equal(proposal.cutoffChange.after, start + (crossed === "previous" ? 35 : 25) * 60000);
      await f.tick(null, 1000);
      await assert.rejects(confirm(f, proposal), { code: "WATCH_SETUP_STALE" });
      assert.deepEqual(f.store.get(f.id).definition.predicate, previous);
    },
  );
}
