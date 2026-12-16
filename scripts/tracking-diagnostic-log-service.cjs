"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { fixture } = require("./fixtures/follow-up-watch.cjs");
const { normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");

const due = Date.parse("2026-12-13T01:00:00Z");
const intervalMs = 300_000;
const marker = "synthetic-log-line-8e7d";
const logLine = marker + " worker exited with status 2\n";
const log = "service.log";
const directive = "分析最近日志 " + log + " 并排查原因";
const heartbeat = {
  name: "服务心跳",
  source: { kind: "heartbeat_file", path: "beat" },
  predicate: { op: "stale_for", durationMs: 2 * intervalMs },
  intervalMs,
  action: "agent_review",
  diagnosticLog: { path: log },
};
const reports = { ...heartbeat, name: "核对日报", source: { kind: "directory", path: "reports" } };
const daily = {
  ...reports,
  predicate: {
    op: "missing_daily",
    value: "日报-{date}.md",
    localTime: "09:00",
    timeZone: "Asia/Shanghai",
  },
};
const once = { ...reports, predicate: { op: "missing_at", value: "日报.md", at: due } };

async function scenario(t, definition = heartbeat) {
  const f = await fixture(t);
  f.time = due - 2 * intervalMs;
  const target = path.join(f.root, log);
  const beat = path.join(f.root, "beat");
  const pulse = () => fs.utimesSync(beat, f.time / 1000, f.time / 1000);
  fs.mkdirSync(path.join(f.root, "reports"));
  fs.writeFileSync(target, logLine + "incomplete-last-line");
  fs.writeFileSync(beat, "");
  pulse();
  const condition =
    definition === heartbeat
      ? "服务 beat 十分钟没有心跳"
      : (definition === daily ? "每天北京时间九点" : "今天北京时间九点") +
        "前 reports 未生成 " +
        definition.predicate.value;
  const quote = condition + "，" + directive;
  const prepare = (sourceQuote = quote, message = sourceQuote) =>
    f.turn(message)("watch_prepare", { sourceQuote, definition });
  const confirm = (pending, proposal = definition) =>
    f.turn("确认")("watch_create", {
      setupId: pending.setupId,
      sourceQuote: "确认",
      definition: proposal,
    });
  const notices = () =>
    f.events.filter((event) => event.kind === "assistant").map((event) => event.content.text);
  const start = async () => {
    const pending = await prepare();
    assert.ok(pending.needsConfirmation && pending.confirmationQuestionId);
    assert.deepEqual(await f.list(), []);
    const { watch } = await confirm(pending);
    assert.equal(watch.state, "enabled");
    f.id = watch.id;
    await f.tick(null, 0);
    await f.tick(null, intervalMs);
    assert.deepEqual(f.reviews, []);
    assert.deepEqual(notices(), []);
  };
  const hit = () => f.tick(null, intervalMs);
  const checkPrivate = async () => {
    assert.deepEqual(f.requests, []);
    const visible = [
      f.events,
      await f.get(),
      await f.detail(),
      await f.list(),
      f.store.get(f.id),
      f.store.history(f.id),
    ];
    assert.ok(!JSON.stringify(visible).includes(marker));
    // Include the SQLite WAL as well as the durable database and projections.
    const state = path.join(f.root, "state");
    const files = fs
      .readdirSync(state, { recursive: true })
      .map((name) => path.join(state, name))
      .filter((name) => fs.statSync(name).isFile());
    assert.ok(files.length);
    for (const name of files) assert.ok(!fs.readFileSync(name).includes(marker));
  };
  return {
    f,
    start,
    hit,
    confirm,
    prepare,
    quote,
    condition,
    target,
    pulse,
    notices,
    checkPrivate,
  };
}

test("diagnostics are restricted to reviewed heartbeat or absent report events", () => {
  for (const definition of [heartbeat, once, daily])
    assert.deepEqual(normalizeDefinition(definition).diagnosticLog, { path: log });
  for (const change of [
    { action: "rule_notify" },
    { diagnosticLog: { path: "../other.log" } },
    { source: reports.source, predicate: { op: "new_entry" } },
    { source: { kind: "log_file", path: log }, predicate: { op: "new_line", contains: "error" } },
  ])
    assert.throws(() => normalizeDefinition({ ...heartbeat, ...change }));
});

test("no direct creation, substitution after confirmation or approval by a truncated quote", async (t) => {
  const { f, prepare, confirm, quote, condition } = await scenario(t);
  await assert.rejects(
    f.turn(quote)("watch_create", { sourceQuote: quote, definition: heartbeat }),
    { code: "WATCH_SETUP_CONFIRM" },
  );
  await assert.rejects(f.create(heartbeat), (error) =>
    ["WATCH_ACCESS_DENIED", "WATCH_SETUP_CONFIRM"].includes(error.code),
  );
  const pending = await prepare();
  await assert.rejects(confirm(pending, { ...heartbeat, diagnosticLog: { path: "other.log" } }), {
    code: "WATCH_SETUP_STALE",
  });
  for (const [part, message] of [
    [condition + "，" + log],
    [quote.replace(log, "other/" + log)],
    [quote.replace(log, "another.log")],
    [quote, "不要" + quote],
    [condition + "，分析日志 " + log, condition + "，分析日志 " + log + ".bak"],
  ]) {
    await assert.rejects(async () => confirm(await prepare(part, message)), {
      code: "WATCH_ACCESS_DENIED",
    });
  }
  assert.deepEqual(await f.list(), []);
  assert.deepEqual(f.reviews, []);
});

for (const definition of [heartbeat, once, daily]) {
  test(
    definition.predicate.op +
      " reads only complete log lines on a proven hit and retains no raw excerpt",
    async (t) => {
      const { f, start, hit, pulse, notices, checkPrivate } = await scenario(t, definition);
      await start();
      await hit();
      assert.equal(f.reviews.length, 1);
      assert.equal(f.reviews[0].observation.diagnostic.text, logLine);
      assert.equal(notices().length, 1);
      assert.match(notices()[0], /测试复核已完成/u);
      await f.tick(null, 0);
      if (definition === heartbeat) {
        pulse();
        await hit();
        assert.equal(notices().length, 2);
        assert.match(notices()[1], /恢复/u);
      } else {
        assert.equal(notices().length, 1);
        assert.equal(f.store.get(f.id).state, definition === once ? "completed" : "enabled");
      }
      assert.equal(f.reviews.length, 1);
      await checkPrivate();
    },
  );
}

for (const [reason, mutate] of [
  ["missing", (target) => fs.unlinkSync(target)],
  ["sensitive", (target) => fs.writeFileSync(target, "Authorization: Bearer " + marker + "\n")],
  [
    "replaced",
    (target) => {
      fs.renameSync(target, target + ".1");
      fs.writeFileSync(target, logLine);
    },
  ],
]) {
  test(
    reason + " log preserves the verified alert without model review or invented causes",
    async (t) => {
      const { f, start, hit, target, notices, checkPrivate } = await scenario(t);
      await start();
      mutate(target);
      await hit();
      assert.deepEqual(f.reviews, []);
      assert.equal(notices().length, 1);
      assert.match(notices()[0], /心跳/u);
      assert.match(notices()[0], /(?:无法|未能|不能|不足以).*原因|原因.*(?:不明|未知|无法|未能)/u);
      await checkPrivate();
    },
  );
}

test("revoked workspace access prevents both evidence collection and publication", async (t) => {
  const { f, start, hit, notices } = await scenario(t, daily);
  await start();
  f.revoked = true;
  const detail = await f.detail();
  assert.equal(detail.tracking.access, "required");
  assert.equal(detail.tracking.diagnosticLog, undefined);
  assert.ok(!JSON.stringify(detail).includes(log));
  await hit();
  assert.deepEqual(f.reviews, []);
  assert.deepEqual(notices(), []);
  assert.equal(f.store.get(f.id).state, "blocked");
});

test("permission lost during generation invalidates the pending report", async (t) => {
  const { f, start, hit, notices } = await scenario(t);
  await start();
  f.onReview = () => {
    f.revoked = true;
  };
  await hit();
  assert.equal(f.reviews.length, 1);
  assert.deepEqual(notices(), []);
});

test("in-flight log replacement discards generated diagnosis but keeps the verified alert", async (t) => {
  const { f, start, hit, target, notices, checkPrivate } = await scenario(t);
  await start();
  f.onReview = () => {
    fs.renameSync(target, target + ".1");
    fs.writeFileSync(target, "replacement\n");
  };
  await hit();
  await f.tick(null, 0);
  assert.equal(f.reviews.length, 1);
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /心跳/u);
  assert.match(notices()[0], /(?:无法|未能|不能|不足以).*原因|原因.*(?:不明|未知|无法|未能)/u);
  assert.doesNotMatch(notices()[0], /测试复核已完成/u);
  await checkPrivate();
});

test("in-flight heartbeat recovery supersedes the stale alert before publication", async (t) => {
  const { f, start, hit, pulse, notices, checkPrivate } = await scenario(t);
  await start();
  f.onReview = pulse;
  await hit();
  await f.tick(null, 0);
  assert.equal(f.reviews.length, 1);
  assert.deepEqual(notices(), []);
  await hit();
  assert.ok(notices().every((text) => /恢复/u.test(text) && !text.includes("测试复核已完成")));
  assert.equal(f.reviews.length, 1);
  await checkPrivate();
});

test("in-place amendment binds the diagnostic identity only after confirmation", async (t) => {
  const { f, hit, condition, notices, checkPrivate } = await scenario(t);
  const { diagnosticLog, ...plain } = heartbeat;
  const sourceQuote = condition + "就提醒我";
  const created = await f.turn(sourceQuote)("watch_create", {
    sourceQuote,
    definition: { ...plain, action: "rule_notify" },
  });
  f.id = created.watch.id;
  await f.tick(null, 0);
  const original = f.store.get(f.id);
  const request = f.turn(directive);
  const pending = await request("watch_prepare", {
    sourceQuote: directive,
    amend: { diagnosticLog },
  });
  const { setupId, watchId, expectedRevision, definition } = pending;
  assert.equal(watchId, f.id);
  assert.equal(expectedRevision, original.revision);
  assert.equal(definition.action, "agent_review");
  assert.equal(f.store.get(f.id).binding.diagnosticIdentity, undefined);
  const updated = await f.turn("确认")("watch_update", {
    sourceQuote: "确认",
    setupId,
    watchId,
    expectedRevision,
    definition,
  });
  assert.equal(updated.watch.id, f.id);
  const current = f.store.get(f.id);
  assert.match(current.binding.diagnosticIdentity, /^[a-f0-9]{64}$/u);
  assert.equal(current.revision, expectedRevision + 1);
  assert.equal(current.checkpoint.heartbeatAt, original.checkpoint.heartbeatAt);
  await hit();
  await hit();
  assert.equal(f.reviews.length, 1);
  assert.equal(f.reviews[0].observation.diagnostic.text, logLine);
  assert.equal(notices().length, 1);
  await checkPrivate();
});

for (const rule of [once, daily]) {
  test(
    rule.predicate.op + " retires the pending report when the file arrives during diagnosis",
    async (t) => {
      const { f, start, hit, notices } = await scenario(t, rule);
      await start();
      f.onReview = () => {
        const name = rule.predicate.value.replace(
          "{date}",
          new Date(due).toISOString().slice(0, 10),
        );
        fs.writeFileSync(path.join(f.root, "reports", name), "late");
      };
      await hit();
      assert.equal(f.reviews.length, 1);
      assert.deepEqual(notices(), []);
      const current = f.store.get(f.id);
      assert.equal(current.state, rule === once ? "completed" : "enabled");
      if (rule === once) assert.equal(current.reason, "file_present");
      assert.equal(f.store.history(f.id).checks[0].event.state, "canceled");
    },
  );
}

test("detail discloses only a bound path and the heartbeat timeout, and removing diagnosis survives restart", async (t) => {
  const { f, start, hit, notices } = await scenario(t);
  await start();
  const detail = await f.detail();
  assert.deepEqual(detail.tracking.diagnosticLog, heartbeat.diagnosticLog);
  assert.equal(detail.tracking.condition.durationMs, heartbeat.predicate.durationMs);
  assert.equal((await f.list())[0].tracking.diagnosticLog, undefined);
  await f.restart("B");
  assert.ok(f.store.get(f.id).binding.diagnosticIdentity);
  const sourceQuote = "不再分析日志，只提醒我";
  const pending = await f.turn(sourceQuote)("watch_prepare", {
    sourceQuote,
    amend: { diagnosticLog: null },
  });
  const { setupId, watchId, expectedRevision, definition } = pending;
  assert.equal(definition.action, "rule_notify");
  await f.turn("确认")("watch_update", {
    setupId,
    watchId,
    expectedRevision,
    definition,
    sourceQuote: "确认",
  });
  assert.equal(f.store.get(f.id).binding.diagnosticIdentity, undefined);
  await f.restart("B");
  assert.equal((await f.detail()).tracking.diagnosticLog, undefined);
  await hit();
  assert.equal(f.reviews.length, 0);
  assert.equal(notices().length, 1);
});

test("a model echo cannot copy a complete log line into task history or the message", async (t) => {
  const { f, start, hit, notices, checkPrivate } = await scenario(t);
  await start();
  const generate = f.service.generateReview;
  f.service.generateReview = async (input) => {
    const output = await generate(input);
    return {
      ...output,
      text: JSON.stringify({ ...JSON.parse(output.text), note: logLine.trim() }),
    };
  };
  await hit();
  await checkPrivate();
  assert.equal(notices().length, 1);
  assert.match(notices()[0], /无法判断原因/u);
  assert.match(notices()[0], /模型暂时不可用，本条由程序自动发送。$/u);
  const progress = f.events.find((event) => event.kind === "assistant").content.watchProgress;
  assert.deepEqual(progress.pending, ["diagnose_from_authorized_log"]);
  assert.equal(progress.fallbackReason, "invalid_output");
  assert.equal(f.reviews.length, 1);
  assert.deepEqual(f.noticesAuthored, []);
});

test("retesting an active watch cannot silently change the approved log file", async (t) => {
  const { f, start, target, hit, notices } = await scenario(t);
  await start();
  const identity = f.store.get(f.id).binding.diagnosticIdentity;
  fs.renameSync(target, target + ".1");
  fs.writeFileSync(target, "another log\n");
  const tested = await f.change("watch.test");
  assert.equal(tested.preview.ok, false);
  assert.equal(tested.preview.reason, "WATCH_SOURCE_DENIED");
  assert.equal(f.store.get(f.id).binding.diagnosticIdentity, identity);
  await hit();
  assert.equal(f.reviews.length, 0);
  assert.equal(notices().length, 1);
});
