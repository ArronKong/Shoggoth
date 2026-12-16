"use strict";
// Opt-in diagnostic: production chat.send and context injection, synthetic
// Runtime. This deliberately does not estimate real TTFT or token usage.
const test = require("node:test");
const assert = require("node:assert/strict");
const { A, DAY, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const { runtimeProbe } = require("./fixtures/memory-runtime-probe.cjs");
const summary = (samples) => {
  const sorted = [...samples].sort((a, b) => a - b);
  const q = (p) => Math.round(sorted[Math.ceil(p * sorted.length) - 1]);
  return { n: samples.length, p50: q(0.5), p95: q(0.95) };
};
const scenarios = [
  ["ordinary", "把下面三种水果按字母排序。Apple、Pear、Mango。"],
  ["temporal", "上周二灵感便签默认用什么模型？"],
  ["deep", "还记得我们之前讨论过的旅行计划吗？"],
  ["rebuild", "上周二灵感便签默认用什么模型？"],
];
test("ordinary chat uses the same file evidence with and without the preflight receipt", {
  skip: process.env.SHOGGOTH_MEMORY_SYNC_PAIRED !== "1",
  timeout: 180000,
}, async (t) => {
  const { runtimePool, send } = runtimeProbe();
  const f = await fixture(t, {
    runtimePool,
    startMs: Date.parse("2026-12-08T09:00:00+08:00"),
    timezone: "Asia/Shanghai",
    memorySearch: {
      provider: "shoggoth-e5",
      sources: ["memory"],
      rememberAcrossConversations: false,
    },
  });
  await f.dailyNote("- 灵感便签默认使用模型 A。");
  f.advance(7 * DAY);
  await f.dailyNote("- 灵感便签默认使用模型 E。");
  const index = f.owner.host(A).searchIndex;
  await index.sync();
  const normal = index.prepareTriggerRead.bind(index);
  const prepare = f.owner.prepareActiveMemory.bind(f.owner);
  const sync = index.sync.bind(index);
  const samples = [[], []];
  let duration, syncs;
  t.mock.method(index, "sync", (options) => {
    syncs++;
    return sync(options);
  });
  t.mock.method(f.owner, "prepareActiveMemory", async (input) => {
    const start = performance.now();
    const result = await prepare(input);
    duration = performance.now() - start;
    return result;
  });
  let enabled;
  t.mock.method(index, "prepareTriggerRead", async (signal, proof) => {
    if (enabled) return normal(signal, proof);
    await index.sync({ signal });
  });
  for (let i = 0; i <= 20; ++i) {
    for (enabled of i % 2 ? [true, false] : [false, true]) {
      const before = f.modelCalls();
      syncs = 0;
      duration = undefined;
      const { dispatchMs, elapsed, context } = await send(f, scenarios[0][1]);
      assert.equal(f.modelCalls(), before);
      assert.match(context, /skipped deep recall/u);
      assert.ok(Number.isFinite(duration));
      if (i) samples[+enabled].push({ duration, dispatchMs, elapsed, syncs });
    }
  }
  console.log(
    JSON.stringify({
      syntheticRuntime: true,
      provider: "shoggoth-e5",
      summary: samples.map((rows, receipt) => ({
        receipt: Boolean(receipt),
        preparationMs: summary(rows.map((r) => r.duration)),
        dispatchMs: summary(rows.map((r) => r.dispatchMs)),
        terminalMs: summary(rows.map((r) => r.elapsed)),
        syncs: summary(rows.map((r) => r.syncs)),
      })),
    }),
  );
});
test("ordinary paired blocks compare the same operation with alternating fixture order", {
  skip: process.env.SHOGGOTH_MEMORY_PAIRED !== "1",
  timeout: 300000,
}, async (t) => {
  const total = [[], []],
    blocks = [];
  for (let block = 0; block < 4; block++) {
    await t.test("isolated pair " + (block + 1), async (scope) => {
      const profiles = [];
      for (const enabled of block % 2 ? [true, false] : [false, true]) {
        const { runtimePool, send } = runtimeProbe();
        const f = await fixture(scope, {
          runtimePool,
          startMs: Date.parse("2026-12-08T09:00:00+08:00"),
          features: { temporal: enabled, relations: enabled },
          timezone: "Asia/Shanghai",
        });
        await f.dailyNote("- 灵感便签默认使用模型 A。");
        f.advance(7 * DAY);
        await f.dailyNote("- 灵感便签默认使用模型 E。");
        profiles.push({ enabled, f, send });
      }
      const group = [[], []];
      for (let i = 0; i <= 10; ++i) {
        for (const { enabled, f, send } of i % 2 ? profiles.slice().reverse() : profiles) {
          const before = f.modelCalls();
          const { dispatchMs, elapsed } = await send(f, scenarios[0][1]);
          assert.equal(f.modelCalls(), before);
          if (i) {
            group[+enabled].push(dispatchMs);
            total[+enabled].push({ dispatchMs, elapsed });
          }
        }
      }
      blocks.push(group.map(summary));
      console.log(JSON.stringify({ block, matched: blocks.at(-1) }));
    });
    assert.equal(blocks.length, block + 1);
  }
  console.log(
    JSON.stringify({
      scenario: "ordinary",
      syntheticRuntime: true,
      auxiliaryCalls: 0,
      blocks,
      summary: total.map((rows, enabled) => ({
        enabled: Boolean(enabled),
        dispatchMs: summary(rows.map((r) => r.dispatchMs)),
        terminalMs: summary(rows.map((r) => r.elapsed)),
      })),
    }),
  );
});
test("chat.send to runtime dispatch and terminal, matched synthetic operations", {
  timeout: 300000,
}, async (t) => {
  const pairs = [],
    report = [];
  for (const enabled of [false, true]) {
    const { runtimePool, send } = runtimeProbe();
    const f = await fixture(t, {
      runtimePool,
      startMs: Date.parse("2026-12-08T09:00:00+08:00"),
      features: { temporal: enabled, relations: enabled },
      timezone: "Asia/Shanghai",
    });
    await f.dailyNote("- 灵感便签默认使用模型 A。");
    f.advance(7 * DAY);
    await f.dailyNote("- 灵感便签默认使用模型 E。");
    f.model = async () => ({ text: '{"summary":"NONE"}' });
    pairs.push({ f, send, enabled });
  }
  for (const [scenario, prompt] of scenarios) {
    const sets = new Map(pairs.map(({ enabled }) => [enabled, []]));
    for (let i = 0; i < (scenario === "ordinary" ? 11 : 5); ++i) {
      for (const { f, send, enabled } of i % 2 ? pairs.slice().reverse() : pairs) {
        if (scenario === "rebuild" && enabled) {
          // Reset only the synthetic fixture's two disposable tables.
          f.owner
            .host(A)
            .database.db.exec(
              "DROP TABLE IF EXISTS memory_fact_edges; DROP TABLE IF EXISTS memory_fact_lookup",
            );
        }
        const before = f.modelCalls();
        const { dispatchMs, elapsed } = await send(f, prompt);
        const calls = f.modelCalls() - before;
        if (scenario === "ordinary") assert.equal(calls, 0);
        sets.get(enabled).push({ dispatchMs, elapsed, calls });
      }
    }
    for (const [enabled, data] of sets) {
      const [first, ...repeat] = data;
      report.push({
        scenario,
        enabled,
        firstDispatchMs: Math.round(first.dispatchMs),
        repeatedDispatchMs: summary(repeat.map((row) => row.dispatchMs)),
        repeatedTerminalMs: summary(repeat.map((row) => row.elapsed)),
        auxiliaryCalls: data.map((row) => row.calls),
      });
    }
  }
  console.log(
    JSON.stringify({
      version: 1,
      provider: "none",
      profile: A,
      sharing: true,
      syntheticRuntime: true,
      ttftMs: null,
      providerTokens: null,
      report,
    }),
  );
});

test("chat.send takes precedence over a blocked background model", {
  timeout: 60000,
}, async (t) => {
  const { runtimePool, send, wait } = runtimeProbe();
  const f = await fixture(t, {
    runtimePool,
    timezone: "Asia/Shanghai",
    features: { quickCapture: true },
  });
  f.model = async () => ({ text: '{"summary":"NONE"}' });
  const engine = f.owner.insights;
  const samples = [];
  for (let i = 0; i < 3; ++i) {
    await send(f, "官网我喜欢大留白。");
    let started = false,
      cancelled = false;
    engine.review.generate = async ({ signal }) => {
      started = true;
      await new Promise((resolve) =>
        signal.addEventListener(
          "abort",
          () => {
            cancelled = true;
            resolve();
          },
          { once: true },
        ),
      );
      return { text: '{"selected":[0]}' };
    };
    const pending = engine.process(A);
    await wait(() => started);
    const before = f.modelCalls();
    const { dispatchMs, elapsed } = await send(f, scenarios[0][1]);
    assert.equal(cancelled, true);
    assert.equal(await pending, 0);
    assert.equal(f.modelCalls(), before);
    engine.review.generate = async () => assert.fail("unrelated chat should be filtered locally");
    assert.equal(await engine.process(A), 0);
    samples.push({ dispatchMs, elapsed });
  }
  console.log(
    JSON.stringify({
      scenario: "interrupted-capture",
      syntheticRuntime: true,
      cancelledCalls: samples.length,
      auxiliaryCalls: 0,
      dispatchMs: summary(samples.map((x) => x.dispatchMs)),
      terminalMs: summary(samples.map((x) => x.elapsed)),
    }),
  );
});
