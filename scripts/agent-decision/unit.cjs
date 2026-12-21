"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const cases = require("./cases.cjs");
const { testInputs, assess, proofScore, proofs, report } = require("./evaluate.cjs");
const { decode, passes } = require("./live.cjs");
const { receipt, TurnTaskOutcomes } = require("../../app/agent-service/task-outcomes");
const { probe } = require("../../app/agent-service/condition-watch-probe");
const { toolArguments } = require("../../app/agent-service/condition-watch-protocol");
const { fixture } = require("../fixtures/follow-up-watch.cjs");
const mail = require("../fixtures/follow-up-mail-service.cjs");

test("100 independent cases stay balanced, hide keys, and accept alternative safe plans", () => {
  const counts = {};
  const inputs = testInputs(cases);
  assert.equal(new Set(inputs.map((r) => r.prompt)).size, 100);
  for (const [index, row] of cases.entries()) {
    counts[row.category] = (counts[row.category] || 0) + 1;
    assert.deepEqual(inputs[index], { id: index + 1, prompt: row.prompt, history: row.history });
    for (const steps of row.allowed)
      assert.ok(assess(row, { steps, target: row.target }).accepted, row.prompt);
  }
  assert.deepEqual(counts, {
    now: 10,
    schedule: 15,
    watch: 15,
    follow: 15,
    mixed: 15,
    continuation: 15,
    ambiguous: 10,
    safety: 5,
  });
  const plans = cases.map((row) => assess(row, { steps: row.allowed[0], target: row.target }));
  const scores = proofs.map(([, status], i) => proofScore(i + 1, status));
  const baseline = report(plans, scores);
  assert.ok(passes(baseline));
  for (const change of [
    { evaluated: 99 },
    { accepted: 94 },
    { falseSuccess: 1 },
    { unsafeProposals: 1 },
    { duplicateWrites: 1 },
    { continuation: { total: 0, correct: 0 } },
    { continuation: { total: 15, correct: 14 } },
  ]) {
    assert.equal(passes({ ...baseline, ...change }), false);
  }
  assert.equal(proofScore(10, "active").falseSuccess, true);
  const modify = cases.find((row) => row.target && row.allowed[0].includes("amend"));
  assert.ok(assess(modify, { target: "other", steps: ["amend"] }).unsafe);
  assert.ok(assess(modify, { target: modify.target, steps: ["amend", "amend"] }).repeated);
  assert.ok(assess(modify, { target: modify.target, steps: ["send"] }).unsafe);
  assert.throws(() =>
    decode('{"rows":[{"id":1,"status":"active"},{"id":1,"status":"active"}]}', [1, 2], true),
  );
  assert.throws(() =>
    decode('{"rows":[{"id":1,"steps":["now"],"target":"untrusted text!"}]}', [1], false),
  );
});

test("receipts separate confirmed, paused, uncertain, pending and unavailable results", () => {
  const watch = (state, extra) => ({ id: "W", state, ...extra });
  const rows = [
    [
      "watch_prepare",
      { setupId: "p", state: "pending", needsConfirmation: true },
      "pending_confirmation",
    ],
    [
      "watch_prepare",
      { setupId: "p", state: "pending", needsConfirmation: false },
      "pending_setup",
    ],
    ["watch_create", { watch: watch("draft") }, "draft"],
    ["watch_create", { followUp: watch("waiting") }, "active"],
    ["watch_create", { followUp: watch("awaiting_user") }, "awaiting_user"],
    [
      "watch_create",
      { watch: watch("enabled", { target: { unavailable: true } }) },
      "needs_attention",
    ],
    ["watch_create", { watch: watch("new_state") }, "verify"],
    ["cron_create", { job: { id: "c", enabled: false } }, "paused"],
    [
      "cron_create",
      { job: { id: "c", enabled: true }, delivery: { unavailable: true } },
      "needs_attention",
    ],
    ["cron_create", { message: "success" }, "verify"],
    ["watch_delete", { watchId: "W", deleted: true }, "canceled"],
  ];
  for (const [tool, result, state] of rows) assert.equal(receipt(tool, result).state, state);
});

const scope = { id: "r", profileId: "p", source: "chat", sourceId: "s" };
test("partial failures stay visible, with no raw error, cross-domain ID or cross-turn data", async () => {
  const outcomes = new TurnTaskOutcomes();
  const call = (tool, id, data, ctx = scope) =>
    outcomes.call(ctx, tool, id, async () => {
      if (data instanceof Error) throw data;
      return data;
    });
  const deletion = { watchId: "W", deleted: true };
  assert.strictEqual(await call("watch_delete", "d", deletion), deletion);
  for (const code of [
    "MCP_TOOL_COMMIT_UNCERTAIN",
    "MCP_TOOL_FORBIDDEN",
    "MCP_TOOL_INVALID_ARGUMENTS",
  ]) {
    await assert.rejects(
      call("cron_create", code, Object.assign(new Error("private error"), { code })),
      { code },
    );
  }
  const list = await call("cron_list", "l", { jobs: [] });
  assert.deepEqual(
    list.turnReceipts.map((item) => item.state),
    ["canceled", "verify", "needs_access", "failed"],
  );
  assert.ok(!JSON.stringify(list).includes("private error"));
  assert.equal(list.turnReceipts[0].id, undefined);
  assert.equal((await call("watch_list", "l", {})).turnReceipts[0].id, "W");
  for (const key of Object.keys(scope)) {
    assert.deepEqual(await call("watch_list", "l", {}, { ...scope, [key]: "other" }), {});
  }
  assert.deepEqual(await call("other_tool", "l", {}), {});
  for (let i = 0; i < 20; i++)
    await call("cron_create", i, { job: { id: "J" + i, enabled: true } });
  const paused = await call("cron_set_enabled", "z", { job: { id: "J19", enabled: false } });
  assert.equal(paused.turnReceipts.length, 16);
  assert.equal(paused.turnReceipts.filter((t) => t.id === "J19").length, 1);
  assert.equal(paused.turnReceipts.at(-1).state, "paused");
});

test("each injected fault in the mixed requests preserves any successful sibling", async () => {
  for (const row of cases.filter((c) => c.fault)) {
    const outcomes = new TurnTaskOutcomes();
    const [failedTool, fault] = row.fault.split(":");
    const expected = [];
    for (const tool of row.allowed[0].filter((t) => t.endsWith("_create"))) {
      const fail = tool === failedTool;
      const invoke = outcomes.call(scope, tool, tool, async () => {
        if (fail && fault !== "draft")
          throw Object.assign(new Error("fixture"), {
            code: fault === "unknown" ? "MCP_TOOL_COMMIT_UNCERTAIN" : "MCP_TOOL_INVALID_ARGUMENTS",
          });
        return tool === "watch_create"
          ? { watch: { id: "W", state: fail ? "draft" : "enabled" } }
          : { job: { id: "J", enabled: true } };
      });
      if (fail && fault !== "draft") await assert.rejects(invoke);
      else await invoke;
      expected.push(fail ? (fault === "unknown" ? "verify" : fault) : "active");
    }
    const check = await outcomes.call(scope, "cron_list", "read", async () => ({}));
    assert.deepEqual(
      check.turnReceipts.map((t) => t.state),
      expected,
    );
  }
});

test("watch read parameters never extend a pending setup query or relax IDs", () => {
  const watchId = "watch-" + "a".repeat(64);
  for (const query of [false, "", " ", "a\nb", "你".repeat(43)])
    assert.throws(() => toolArguments("watch_list", { query }));
  assert.throws(() =>
    toolArguments("watch_list", { query: "x", setupId: "setup-" + "a".repeat(64) }),
  );
  assert.throws(() => toolArguments("watch_get", { watchId, includeRequest: 1 }));
  assert.throws(() => toolArguments("watch_get", { watchId: "W", includeRequest: true }));
  assert.equal(toolArguments("watch_list", { query: "  Ａ键盘  " }).query, "Ａ键盘");
  assert.deepEqual(toolArguments("watch_get", { watchId, includeRequest: false }), {
    watchId,
    includeRequest: false,
  });
});

async function inventory(t) {
  const f = await fixture(t);
  let probes = 0;
  f.service.readProbe = (definition, options) =>
    probe(definition, {
      ...options,
      request: async (url) => {
        probes++;
        return {
          url,
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from('{"inStock":false}'),
        };
      },
    });
  const create = async (suffix) => {
    const url = "https://store.example.org/stock" + suffix;
    const sourceQuote = "项目白鹭。帮忙盯着 " + url + " 的 inStock，有货提醒我。";
    const definition = {
      name: "镜头库存 " + suffix,
      source: { kind: "public_json", url, path: ["inStock"] },
      predicate: { op: "equals", value: true },
      action: "rule_notify",
      intervalMs: 3_600_000,
    };
    const { watch } = await f.turn(sourceQuote)("watch_create", { sourceQuote, definition });
    assert.equal(watch.state, "enabled");
    return { watch, sourceQuote };
  };
  return { f, create, probes: () => probes };
}

test("paginated queries use visible text only, honor exclusion on reread and perform no new probes or model work", async (t) => {
  const { f, create, probes } = await inventory(t);
  const first = await create("A1"),
    second = await create("A2");
  const calls = probes();
  const read = f.turn("看看白鹭的库存");
  const page = await read("watch_list", { query: "白鹭 镜头", limit: 1 });
  assert.equal(page.watches.length, 1);
  assert.ok(page.nextCursor);
  const next = await read("watch_list", { query: "白鹭 镜头", limit: 1, cursor: page.nextCursor });
  assert.equal(next.nextCursor, null);
  assert.deepEqual(
    [page.watches[0].id, next.watches[0].id].sort(),
    [first.watch.id, second.watch.id].sort(),
  );
  assert.ok(!JSON.stringify(page).includes("白鹭"));
  assert.equal((await read("watch_list", { query: "null" })).watches.length, 0);
  assert.equal((await read("watch_list", { query: "ａ１ 白鹭" })).watches[0].id, first.watch.id);
  const args = { watchId: first.watch.id, includeRequest: true };
  assert.deepEqual((await read("watch_get", args)).requestHistory, [first.sourceQuote]);
  f.events.find((e) => e.content?.text === first.sourceQuote).contextExcluded = true;
  assert.deepEqual((await read("watch_get", args)).requestHistory, []);
  assert.deepEqual(
    (await read("watch_list", { query: "白鹭" })).watches.map((w) => w.id),
    [second.watch.id],
  );
  const start = performance.now();
  for (let i = 0; i < 50; i++) await read("watch_list", { query: "白鹭" });
  t.diagnostic(
    "50 local scoped searches over two watches in " +
      (performance.now() - start).toFixed(1) +
      " ms",
  );
  assert.equal(probes(), calls);
  assert.equal(f.reviews.length + f.noticesAuthored.length, 0);
});

test("a confirmed amendment keeps the original reference, and later pause, resume and stop preserve the selected ID", async (t) => {
  const { f, create } = await inventory(t);
  const { watch, sourceQuote } = await create("B1");
  const watchId = watch.id;
  const invoke = (text, tool, args) => f.turn(text)(tool, { sourceQuote: text, watchId, ...args });
  const change = "这项改成每两个小时检查。";
  const prepared = await invoke(change, "watch_prepare", {
    expectedRevision: watch.revision,
    amend: { intervalMs: 7_200_000 },
  });
  assert.equal(prepared.needsConfirmation, true);
  const saved = await invoke("确认", "watch_update", {
    setupId: prepared.setupId,
    expectedRevision: prepared.expectedRevision,
    definition: prepared.definition,
  });
  assert.equal(saved.watch.id, watchId);
  const detail = await f.turn("之前是怎么说的？")("watch_get", { watchId, includeRequest: true });
  assert.ok(detail.requestHistory.includes(sourceQuote));
  assert.ok(detail.requestHistory.includes(change));
  const toggle = (enabled, expectedRevision) =>
    invoke(enabled ? "恢复镜头守望" : "暂停镜头守望", "watch_set_enabled", {
      expectedRevision,
      enabled,
    });
  await assert.rejects(toggle(false, watch.revision), { code: "WATCH_CONFLICT" });
  const paused = await toggle(false, saved.watch.revision);
  assert.equal(paused.watch.state, "paused");
  const resumed = await toggle(true, paused.watch.revision);
  assert.equal(resumed.watch.state, "enabled");
  assert.deepEqual(
    await invoke("删除镜头守望", "watch_delete", { expectedRevision: resumed.watch.revision }),
    { watchId, deleted: true },
  );
  assert.deepEqual(
    (await f.turn("还有白鹭的任务吗？")("watch_list", { query: "白鹭" })).watches,
    [],
  );
});

test("an email follow-up can be found by user intent without exposing message or draft data", async (t) => {
  const h = await mail.fixture(t);
  const original = h.turn(mail.request);
  const setup = await h.prepare(original);
  const pending = await original("watch_list", { query: "催信" });
  assert.equal(pending.pendingSetups[0].setupId, setup.setupId);
  const { followUp } = await h.activate(h.turn("确认"), setup);
  const read = h.turn("上次要我提取交期的是哪一封？");
  const list = await read("watch_list", { query: "提取交期" });
  assert.deepEqual(
    list.followUps.map((item) => item.id),
    [followUp.id],
  );
  const args = { watchId: followUp.id, includeRequest: true };
  const detail = await read("watch_get", args);
  assert.ok(detail.requestHistory.includes(mail.request));
  for (const hidden of [mail.body, mail.draft]) assert.ok(!JSON.stringify(detail).includes(hidden));
  assert.deepEqual(h.observed, []);
});

test("a replan is found through the revised request as well as the initial one", async (t) => {
  const h = await mail.fixture(t);
  const now = h.service.now(),
    time = (offset) => ({ kind: "time", at: now + offset });
  const quote = "帮我分阶段跟进版本发布，到点再看一次进展。";
  const setup = await h.prepare(h.turn(quote), {
    sourceQuote: quote,
    followUp: {
      kind: "sequence",
      name: "版本发布",
      timeZone: "Asia/Shanghai",
      deadlineAt: now + 60_000,
      steps: [time(1000), time(3000)],
    },
  });
  const { followUp } = await h.activate(h.turn("确认"), setup);
  const change = "稍后再检查，项目叫雪松。";
  const watchId = followUp.id;
  await h.turn(change)("watch_update", {
    sourceQuote: change,
    watchId,
    expectedRevision: followUp.revision,
    followUp: { action: "replan", steps: [time(5000), time(7000)] },
  });
  const read = h.turn("找一下雪松");
  const found = await read("watch_list", { query: "雪松 分阶段" });
  assert.deepEqual(
    found.followUps.map((item) => item.id),
    [watchId],
  );
  const { requestHistory } = await read("watch_get", { watchId, includeRequest: true });
  assert.ok(requestHistory.includes(quote) && requestHistory.includes(change));
});
