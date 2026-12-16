"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/follow-up-watch.cjs");
const { validateParams, validateResult } = require("../app/agent-service/follow-up-protocol");

const hour = 3600000;
const day = 24 * hour;
// Local January 1 in Tokyo is still December 31 in UTC at the cutoff.
const due = Date.parse("2026-12-31T23:00:00Z");
const template = "日报-{date}.md";
async function setup(t, value = template) {
  const f = await fixture(t);
  f.time = due - 2 * hour;
  const directory = path.join(f.root, "reports");
  fs.mkdirSync(directory);
  const definition = {
    name: "核对日报",
    source: { kind: "directory", path: "reports" },
    intervalMs: hour,
    predicate: { op: "missing_daily", value, localTime: "08:00", timeZone: "Asia/Tokyo" },
  };
  const quote = "每天东京时间 08:00 检查 reports 里的 " + value + "，未生成或未更新就提醒我";
  const create = async (text = quote) => {
    const { watch } = await f.turn(text)("watch_create", { sourceQuote: text, definition });
    f.id = watch.id;
    assert.equal(watch.state, "enabled", JSON.stringify(watch.preview));
    await f.tick(null, 0);
    assert.equal(f.store.get(f.id).checkpoint.dueAt, due);
    assert.ok(f.store.get(f.id).checkpoint.directoryStamp);
  };
  const write = (name, time) => {
    const file = path.join(directory, name);
    fs.writeFileSync(file, "private report content");
    fs.utimesSync(file, time / 1000, time / 1000);
  };
  const command = async (action, extra = {}) => {
    const args = validateParams("followUp.command", {
      action,
      id: f.id,
      agentId: "fixture-agent",
      expectedRevision: f.store.get(f.id).revision,
      operationId: randomUUID(),
      ...extra,
    });
    return validateResult(
      "followUp.command",
      await f.service.followUps.handle("followUp.command", args),
      args,
    );
  };
  const advance = async (hours) => {
    for (let i = 0; i < hours; i++) await f.tick(null, hour);
  };
  const notices = () => f.events.filter((e) => e.kind === "assistant").map((e) => e.content.text);
  t.after(() => {
    assert.deepEqual(f.reviews, []);
    assert.deepEqual(f.requests, []);
    assert.ok(notices().every((text) => !text.includes("private report content")));
  });
  return { f, create, command, notices, write, advance };
}

test("chat authorization requires both the folder and exact template", async (t) => {
  const { create, f } = await setup(t);
  for (const text of [
    "每天检查 reports 里的日报",
    "每天检查 " + template,
    "检查 reports/" + template,
    "每天检查 reports-old 里的 " + template,
    "每天检查 reports 里的 总" + template,
  ]) {
    await assert.rejects(create(text), { code: "WATCH_ACCESS_DENIED" });
  }
  assert.deepEqual(await f.list(), []);
});

test("two local cutoffs deliver distinct missing names once each in the original chat", async (t) => {
  const { f, create, notices, advance } = await setup(t);
  await create();
  assert.equal((await f.detail()).tracking.condition.op, "missing_daily");
  await advance(1);
  assert.deepEqual(notices(), []);
  await advance(1);
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /Asia\/Tokyo.*日报-2027-01-01\.md/u);
  await f.tick(null, 0);
  await advance(23);
  assert.equal(notices().length, 1);
  await advance(1);
  assert.equal(notices().length, 2);
  assert.match(notices()[1], /日报-2027-01-02\.md/u);
  assert.equal(f.store.get(f.id).checkpoint.dueAt, due + 2 * day);
  assert.equal(f.store.get(f.id).state, "enabled");
});

for (const value of [template, "日报.md"]) {
  test(value + " on time is silent, next day requires a new report", async (t) => {
    const { f, create, write, notices, advance } = await setup(t, value);
    if (value !== template) write(value, f.time - day);
    await create();
    write(value.replace("{date}", "2027-01-01"), f.time + hour);
    await advance(2);
    assert.equal(f.store.get(f.id).reason, "file_present");
    assert.deepEqual(notices(), []);
    await advance(24);
    assert.equal(notices().length, 1);
    assert.match(
      notices()[0],
      value === template ? /未在指定目录发现「日报-2027-01-02\.md」/u : /「日报\.md」当天没有更新/u,
    );
  });
}

test("cold restart blocks absence until explicit resume starts the next window", async (t) => {
  const { f, create, command, notices, advance } = await setup(t);
  await create();
  await advance(1);
  await f.restart("B");
  await advance(1);
  assert.deepEqual(notices(), []);
  const item = await f.detail();
  assert.equal(item.reason, "coverage_gap");
  assert.ok(item.tracking.actions.includes("watch_resume"));
  await command("watch_resume");
  await assert.rejects(command("watch_pause", { expectedRevision: item.revision }), {
    code: "REVISION_CONFLICT",
  });
  await f.tick(null, 0);
  assert.equal(f.store.get(f.id).checkpoint.dueAt, due + day);
  await advance(23);
  assert.deepEqual(notices(), []);
  await advance(1);
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /日报-2027-01-02\.md/u);
  await command("watch_cancel");
  await advance(24);
  assert.equal(f.store.get(f.id).state, "completed");
  assert.equal(notices().length, 1);
});

test("revoked directory permission never implies a missing report", async (t) => {
  const { f, create, notices, advance } = await setup(t);
  await create();
  f.revoked = true;
  await advance(2);
  assert.deepEqual(notices(), []);
  assert.equal(f.store.get(f.id).state, "blocked");
});

test("a skipped hourly sample at the exact two-interval boundary prevents a notice", async (t) => {
  const { f, create, notices } = await setup(t);
  await create();
  await f.tick(null, 2 * hour);
  assert.equal(f.store.get(f.id).reason, "coverage_gap");
  assert.deepEqual(notices(), []);
});

for (const present of [true, false]) {
  test("same-day pause preserves " + (present ? "positive evidence" : "uncertainty"), async (t) => {
    const { f, create, notices, write, command, advance } = await setup(t);
    const name = "日报-2027-01-01.md";
    if (present) write(name, f.time);
    await create();
    await command("watch_pause");
    if (present) fs.unlinkSync(path.join(f.root, "reports", name));
    await advance(1);
    await command("watch_resume");
    await f.tick(null, 0);
    await advance(1);
    assert.deepEqual(notices(), []);
    assert.equal(f.store.get(f.id).reason, present ? "file_present" : "coverage_gap");
  });
}

test("shortening the interval retains coverage from the previous hourly sample", async (t) => {
  const { f, create, notices, command } = await setup(t);
  await create();
  f.time += 30 * 60000;
  await command("watch_edit", { name: "改为每十分钟核对日报", intervalMs: 10 * 60000 });
  await f.tick(null, 0);
  for (let i = 0; i < 9; i++) await f.tick(null, 10 * 60000);
  assert.equal(notices().length, 1);
  assert.equal(f.store.get(f.id).checkpoint.dueAt, due + day);
});
