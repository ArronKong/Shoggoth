"use strict";

// For the disposable HOME of shoggoth-memory-live-acceptance.cjs only.
// Use the actual native chat path, with the same read-only seat in each arm.
// Each --case starts a fresh Product and Runtime history. No live chat is copied.
const crypto = require("node:crypto");
const { AGENT_PROFILE_FIELDS } = require("../app/agent-service/product-store");
const { civilDay, iso } = require("../app/agent-service/shoggoth-memory/recall-calendar.cjs");
const cases = [
  "dates",
  "inline",
  "dates-off",
  "inline-off",
  "lifecycle",
  "relations",
  "insights",
  "candidate",
  "timing",
  "timing-off",
  "timing-paired",
];
const ordinary = "把下面三种水果按字母排序。Apple、Pear、Mango。";
const useInsights = (testCase) => ["insights", "candidate"].includes(testCase);
const PAIRS = 20;

// Transport success is independent of the latency target. Keep every pair,
// exclude only the two warm-ups, and compare integer milliseconds before rounding.
function ordinaryTiming(turns) {
  const rows = new Map(turns.map((t) => [t.name, t]));
  if (rows.size !== turns.length || rows.size !== 2 * (PAIRS + 1))
    throw new Error("INCOMPLETE_ORDINARY_PAIRS");
  const arm = (enabled) => {
    const samples = [];
    for (let i = 0; i <= PAIRS; i++) {
      const t = rows.get(`paired-${enabled ? "on" : "off"}-${i}`);
      if (
        t?.enabled !== enabled ||
        !Number.isSafeInteger(t.firstVisibleMs) ||
        t.firstVisibleMs <= 0
      ) {
        throw new Error("INCOMPLETE_ORDINARY_PAIRS");
      }
      if (i) samples.push(t.firstVisibleMs);
    }
    samples.sort((a, b) => a - b);
    const rank = (p) => samples[Math.ceil(samples.length * p) - 1];
    return { n: samples.length, p50Ms: rank(0.5), p95Ms: rank(0.95) };
  };
  const off = arm(false),
    on = arm(true);
  return {
    off,
    on,
    p95DeltaMs: on.p95Ms - off.p95Ms,
    limitPercent: 5,
    meetsGoal: on.p95Ms * 100 <= off.p95Ms * 105,
  };
}

function configure(config, testCase) {
  if (!cases.includes(testCase)) throw new Error("Unknown memory test case");
  const on = !testCase.endsWith("-off");
  config.memory = {
    temporal: on,
    relations: on,
    search: {
      provider: "shoggoth-e5",
      sources: ["memory"],
      ...(useInsights(testCase) ? {} : { rememberAcrossConversations: false }),
    },
  };
  config.plugins.entries["memory-core"] = {
    config: { dreaming: { timezone: "Asia/Shanghai", enabled: false } },
  };
}

// Observe the Service's published stream. Discard all payloads, and count
// each response's actual reported usage only once. No byte-to-token estimates.
function observe(coordinator, paired, memory) {
  const stream = require("../app/agent-service/chat-text-fragments");
  const append = stream.appendChatText;
  const store = coordinator.usageStore;
  const original = store?.record;
  const records = new Map();
  let current;
  // Existing production stages plus the number of authorized hits. Never
  // persist tool arguments, queries, telemetry payloads, or native IDs here.
  const record = coordinator.telemetry.record,
    search = memory.searchMemory;
  coordinator.telemetry.record = function (type, value) {
    if (current && type === "runtime.stage" && /^[a-z_]{1,64}$/u.test(value.stage)) {
      current.stages.push({
        stage: value.stage,
        ms: value.durationMs,
        at: value.startedAt - current.start,
      });
    }
    return record.apply(this, arguments);
  };
  memory.searchMemory = async function (...args) {
    const turn = current,
      at = Date.now();
    const result = await search.apply(this, args);
    if (turn && current === turn)
      turn.lookups.push({
        fast: args[0].lexicalOnly === true,
        count: result.results.length,
        at: at - turn.start,
        ms: Date.now() - at,
      });
    return result;
  };
  // Only the single-turn, no-tool paired benchmark measures this boundary.
  // No request arguments are captured. This host exists in the disposable worker.
  const host = require("../app/agent-service/codex-runtime-host").CodexRuntimeHost.prototype;
  const turnStart = host.turnStart,
    request = host._request;
  host._request = async function (name, ...args) {
    const turn = current,
      at = Date.now();
    let queuedMs;
    if (turn && name === "threadInjectItems") {
      const options = args[1];
      args[1] = {
        ...options,
        beforeSend(...values) {
          const checked = options?.beforeSend?.(...values);
          queuedMs = Date.now() - at;
          return checked;
        },
      };
    }
    try {
      return await request.call(this, name, ...args);
    } finally {
      if (turn && current === turn && /^[a-zA-Z]{1,64}$/u.test(name)) {
        turn.rpc.push({ name, at: at - turn.start, ms: Date.now() - at, queuedMs });
      }
    }
  };
  if (paired)
    host.turnStart = function (...args) {
      if (current) {
        current.dispatchMs ??= Date.now() - current.start;
        current.starts++;
      }
      return turnStart.apply(this, args);
    };
  stream.appendChatText = function (channel, type, value) {
    const result = append.apply(this, arguments);
    if (
      current &&
      (type === "text.delta" || type === "text") &&
      (value.text || value.delta)?.trim()
    ) {
      const elapsed = Date.now() - current.start;
      current.firstVisibleMs ??= elapsed;
      if (value.phase !== "commentary") current.firstAnswerMs ??= elapsed;
    }
    return result;
  };
  if (original)
    store.record = function (row) {
      const value = original.apply(this, arguments);
      if (row?.responseId && row.usage) {
        const { inputTokens, cachedInputTokens, outputTokens, reasoningOutputTokens, totalTokens } =
          row.usage;
        records.set([row.runId, row.responseId].join("/"), {
          runId: row.runId,
          model: row.model,
          source: row.source,
          inputTokens,
          cachedInputTokens,
          outputTokens,
          reasoningOutputTokens,
          totalTokens,
        });
      }
      return value;
    };
  return {
    start() {
      current = {
        start: Date.now(),
        starts: 0,
        firstVisibleMs: null,
        firstAnswerMs: null,
        stages: [],
        lookups: [],
        rpc: [],
      };
    },
    end(runId) {
      const { firstVisibleMs, firstAnswerMs, dispatchMs, starts, stages, lookups, rpc } = current;
      current = null;
      return {
        firstVisibleMs,
        firstAnswerMs,
        stages,
        lookups,
        rpc,
        ...(paired ? { dispatchMs, starts } : {}),
        usage: [...records.values()].filter((row) => row.runId === runId),
      };
    },
    close() {
      if (paired) host.turnStart = turnStart;
      host._request = request;
      coordinator.telemetry.record = record;
      memory.searchMemory = search;
      stream.appendChatText = append;
      if (original) store.record = original;
      return [...records.values()];
    },
  };
}
async function run(ctx) {
  const {
    service,
    profile,
    result,
    send,
    session,
    check,
    productCall,
    testCase,
    stage,
    memoryCoreConfig,
  } = ctx;
  const memory = service.memoryEngine,
    id = profile.id;
  const current = service.productStore.getAgentProfile(id);
  service.productStore.putAgentProfile({
    ...Object.fromEntries(AGENT_PROFILE_FIELDS.map((field) => [field, current[field]])),
    defaultModel: result.model,
  });
  if (useInsights(testCase)) {
    const { quick, preferences, cross } = memory.insights.options(id);
    check(quick && preferences && cross, "MEMORY_DEFAULTS_NOT_APPLIED");
  }
  const day = memory.sessionCapture.day(id, Date.now()).day;
  const date = (offset) => iso(civilDay(day) + offset);
  const enabled = !testCase.endsWith("-off");
  check(memory.memoryOptions(id).temporal === enabled, "FEATURE_MISMATCH");
  result.scenarios = { [testCase]: { status: "running" } };
  result.experiment = {
    testCase,
    day,
    enabled,
    timezone: "Asia/Shanghai",
    provider: "shoggoth-e5",
  };
  stage("next-" + testCase);
  await productCall("memory.sharing.config.apply", {
    revision: service.nativeMemorySharingConfig.read().revision + 1,
    config: { enabled: true, excludedProfiles: [] },
  });
  const write = (offset, content) =>
    memory.propose({
      profileId: id,
      workspace: profile.defaultCwd,
      scope: "agent",
      type: "episodic",
      content,
      classification: "explicit",
      sourceRefs: ["user-edit:" + crypto.randomUUID()],
      dailyNotePath: `memory/${date(offset)}.md`,
    });
  const sync = async () => {
    const index = memory.host(id).searchIndex;
    await index.sync();
    result.experiment.coverage = index.vectorCoverage();
  };
  const paired = testCase === "timing-paired";
  const meter = observe(service.workRunCoordinator, paired, memory);
  const measureModel = (target, name, route) => {
    const generate = target[name];
    target[name] = async function (...args) {
      const start = Date.now();
      const entry = { route };
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      (result.auxiliary ||= []).push(entry);
      try {
        const response = await generate.apply(this, args);
        entry.model = response.model || null;
        entry.input = response.usage?.inputTokens ?? null;
        entry.cached = response.usage?.cachedInputTokens ?? null;
        entry.output = response.usage?.outputTokens ?? null;
        entry.completed = true;
        return response;
      } catch (error) {
        entry.errorCode = /^[A-Z_0-9]{1,80}$/u.test(error?.code) ? error.code : "UNKNOWN";
        throw error;
      } finally {
        entry.elapsedMs = Date.now() - start;
      }
    };
    return () => {
      target[name] = generate;
    };
  };
  const restore = [
    measureModel(memory, "complete", "memory-text"),
    measureModel(memory.insights.review, "generate", "review"),
  ];
  const ask = async (name, prompt, target = session()) => {
    meter.start();
    const reply = await send(target, prompt, name);
    const row = result.turns.at(-1);
    Object.assign(row, meter.end(reply.run.id), { question: prompt });
    const blocks = reply.material.flatMap((item) => item.blocks || []);
    row.quoteIncluded = blocks.some((b) => b.id === "recent-preference" && !b.truncated);
    row.memoryFiles = [
      ...new Set([...reply.recall.matchAll(/memory\/\d{4}-\d\d-\d\d\.md#L\d+/gu)].map((m) => m[0])),
    ];
    return row;
  };
  try {
    if (/^(?:dates|inline)(?:-off)?$/u.test(testCase) || testCase.startsWith("timing")) {
      const inline = testCase.startsWith("inline");
      for (const [i, offset] of [-7, -5, -3, -2, 0].entries()) {
        await write(
          offset,
          `- ${inline ? date(offset) + " " : ""}灵感便签默认使用模型 ${"ABCDE"[i]}。`,
        );
      }
      await sync();
      const relative = new Intl.DateTimeFormat("zh-CN", {
        timeZone: "Asia/Shanghai",
        weekday: "long",
      })
        .format(new Date(day + "T12:00:00+08:00"))
        .replace("星期", "上周");
      if (paired) {
        // Warm each arm once, then run exactly 20 pairs, alternating order.
        // One Profile, a fresh conversation per question, no competing turns.
        result.experiment.pairs = PAIRS;
        for (let i = 0; i <= result.experiment.pairs; i++) {
          for (const on of i % 2 ? [true, false] : [false, true]) {
            Object.assign(memoryCoreConfig.memory, { temporal: on, relations: on });
            const effective = memory.memoryOptions(id);
            check(effective.temporal === on && effective.relations === on, "FEATURE_MISMATCH");
            const row = await ask(`paired-${on ? "on" : "off"}-${i}`, ordinary);
            row.enabled = on;
            check(
              row.starts === 1 &&
                row.dispatchMs <= row.firstVisibleMs &&
                row.firstVisibleMs > 0 &&
                row.usage.length === 1 &&
                !row.tools.length &&
                !row.recallModelCalls,
              "ORDINARY_ROUTE_CHANGED",
            );
          }
        }
        result.experiment.ordinaryTiming = ordinaryTiming(result.turns);
      } else if (testCase.startsWith("timing")) {
        for (let i = 0; i < 6; ++i) await ask("ordinary-" + i, ordinary);
        await ask("temporal", relative + "灵感便签默认用什么模型？");
        await ask("deep", "还记得我们之前讨论过的旅行计划吗？");
      } else {
        const past = session();
        await ask("absolute", date(-7) + (inline ? " " : "") + "灵感便签默认用什么模型？");
        await ask("relative", relative + "灵感便签默认用什么模型？", past);
        await ask("current", "现在灵感便签默认用什么模型？");
        if (enabled) await ask("followup", "那现在呢？", past);
      }
    } else {
      await require("./shoggoth-memory-next-live-scenarios.cjs").run({
        ...ctx,
        memory,
        id,
        date,
        write,
        sync,
        ask,
      });
    }
    // "completed" only attests to transport and source checks. Answers must
    // be scored separately, including missing or incorrect citations.
    result.scenarios[testCase] = { status: "completed", turns: result.turns.length };
  } finally {
    for (const fn of restore) fn();
    result.usage = meter.close();
  }
}
module.exports = { cases, configure, run, ordinaryTiming };
