"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { turn } = require("../fixtures/follow-up-chat.cjs");
const { startInspirationFixture } = require("../fixtures/inspiration-service-fixture.cjs");
const { probe } = require("../../app/agent-service/condition-watch-probe");

const schedule = {
  name: "库存月报",
  prompt: "整理本月库存变化",
  schedule: { kind: "cron", expr: "0 9 1 * *", tz: "Asia/Shanghai" },
};
const stock = (label, url) => ({
  name: label,
  source: { kind: "public_json", url, path: ["inStock"] },
  predicate: { op: "equals", value: true },
  action: "rule_notify",
  intervalMs: 3_600_000,
});
const item = stock("镜头库存", "https://store.example.org/stock");
const request =
  "项目白鹭。现在看看库存，盯着 https://store.example.org/stock 的 inStock 补货，再每月一号九点做库存月报。";

async function environment(t) {
  const f = await startInspirationFixture({
    tempDir: "/private/tmp",
    isolatedHome: true,
    nativeOnly: true,
    groupControlledRuntime: true,
    serviceOptions: {
      prewarmMcpAuth: false,
      autoSparkNotes: false,
      setConditionWatchTimer: () => 1,
      clearConditionWatchTimer() {},
      setCronTimer: () => 1,
      clearCronTimer() {},
      conditionWatchReadProbe: (definition, options) =>
        probe(definition, {
          ...options,
          request: async (url) => ({
            url,
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(url.includes("missing") ? '{"other":1}' : '{"inStock":false}'),
          }),
        }),
    },
  });
  t.after(() => f.close());
  const { profile } = await f.ipc("agent.create", {
    operationId: randomUUID(),
    backendId: "shoggoth",
    name: "任务决策隔离测试",
    defaultCwd: null,
    createdAt: Date.now(),
  });
  const session = async () =>
    (
      await f.ipc("chat.session.create", {
        operationId: randomUUID(),
        profileId: profile.id,
        workspace: null,
        createdAt: Date.now(),
      })
    ).session;
  const history = async (chat) =>
    (
      await f.ipc("chat.history", { sessionKey: chat.sessionKey, cursor: null, limit: 64 })
    ).messages.filter((m) => m.type === "error");
  return { f, profile, session, history, chat: await session() };
}

test("one chat turn can create both tasks, reconcile a new call ID and recover both commits after interruption", async (t) => {
  const { f, profile, chat, history, session } = await environment(t);
  const result = await turn(
    f,
    profile,
    chat,
    request,
    async (call) => {
      const watch = await call("watch_create", { definition: item, sourceQuote: request });
      assert.equal(watch.watch.state, "enabled");
      const first = await call("cron_create", schedule);
      const retry = await call("cron_create", { ...schedule, enabled: true, watch: false });
      assert.equal(first.job.id, retry.job.id);
      assert.equal(retry.turnReceipts.length, 2);
      assert.deepEqual(
        retry.turnReceipts.map((t) => t.state),
        ["active", "active"],
      );
      const read = await call("cron_list", {});
      assert.equal(read.jobs.filter((job) => job.id === first.job.id).length, 1);
      assert.equal(
        (await call("watch_create", { definition: item, sourceQuote: request })).watch.id,
        watch.watch.id,
      );
      return watch;
    },
    "interrupt",
  );
  const terminal = (await history(chat))[0];
  assert.equal(terminal.payload.message.errorCode, "TASKS_SAVED_REPLY_INTERRUPTED");
  assert.equal(terminal.payload.message.notice, "tasksSaved");
  assert.equal(
    f.service.workDispatcher.getRun(terminal.runId).errorCode,
    "RUNTIME_TURN_INTERRUPTED",
  );
  const watchId = result.watch.id;
  await turn(f, profile, chat, "白鹭那个任务现在怎么样了？", async (call) => {
    const matches = await call("watch_list", { query: "白鹭" });
    assert.equal(matches.turnReceipts, undefined);
    assert.deepEqual(
      matches.watches.map((w) => w.id),
      [watchId],
    );
    const detail = await call("watch_get", { watchId, includeRequest: true });
    assert.deepEqual(detail.requestHistory, [request]);
    assert.equal((await call("watch_get", { watchId })).requestHistory, undefined);
    return detail;
  });
  const other = await session();
  await turn(f, profile, other, "我的白鹭任务", async (call) => {
    const empty = await call("watch_list", { query: "白鹭" });
    assert.deepEqual(empty.watches, []);
    await assert.rejects(call("watch_get", { watchId, includeRequest: true }), {
      code: "WATCH_NOT_FOUND",
    });
    return empty;
  });
});

test("a failed preview stays inactive, the independent schedule survives, and unrelated turns do not inherit success", async (t) => {
  const { f, profile, chat, history } = await environment(t);
  const quote = "盯 https://store.example.org/missing 中的 inStock ，也做每月库存报告。";
  await turn(
    f,
    profile,
    chat,
    quote,
    async (call) => {
      const failed = await call("watch_create", {
        sourceQuote: quote,
        definition: stock("缺失字段", "https://store.example.org/missing"),
      });
      assert.equal(failed.watch.state, "draft");
      const saved = await call("cron_create", schedule);
      assert.deepEqual(
        saved.turnReceipts.map((t) => t.state),
        ["draft", "active"],
      );
      const separate = await call("cron_create", {
        ...schedule,
        name: "第二项",
        prompt: "另做月末统计",
      });
      assert.notEqual(separate.job.id, saved.job.id);
      return saved;
    },
    "interrupt",
  );
  const first = (await history(chat))[0];
  assert.equal(first.payload.message.errorCode, "SCHEDULE_SAVED_REPLY_INTERRUPTED");
  assert.equal(first.payload.message.notice, "scheduleSaved");
  await turn(
    f,
    profile,
    chat,
    "只读一下，不做其他事",
    (call) => call("cron_list", {}),
    "interrupt",
  );
  const errors = await history(chat);
  const other = errors.find((e) => e.runId !== first.runId);
  assert.equal(other.payload.message.errorCode, "RUNTIME_TURN_INTERRUPTED");
});

test("a second call cannot revive a schedule paused or deleted during the original turn", async (t) => {
  const { f, profile, chat } = await environment(t);
  await turn(f, profile, chat, "建一个月报，暂停，核对后删除测试任务。", async (call) => {
    const { job } = await call("cron_create", schedule);
    const { job: paused } = await call("cron_set_enabled", { jobId: job.id, enabled: false });
    assert.equal(paused.enabled, false);
    await assert.rejects(call("cron_create", schedule), { code: "MCP_TOOL_STATE_CONFLICT" });
    assert.equal((await call("cron_list", {})).jobs.length, 1);
    await assert.rejects(call("cron_delete", { jobId: job.id }), {
      code: "MCP_TOOL_CONFIRMATION_REQUIRED",
    });
    const review = await call("cron_list", {});
    assert.equal(review.turnReceipts.at(-1).state, "pending_confirmation");
    assert.equal(review.jobs[0].enabled, false);
    // Simulate the user deleting in the management UI, outside the model.
    const deleted = await f.ipc("cron.job.delete", {
      jobId: job.id,
      operationId: randomUUID(),
      createdAt: Date.now(),
    });
    assert.equal(deleted.deleted, true);
    await assert.rejects(call("cron_create", schedule), { code: "MCP_TOOL_NOT_FOUND" });
    const empty = await call("cron_list", {});
    assert.equal(empty.jobs.length, 0);
    return empty;
  });
});

test("a lost tool response after the scheduler commits is reconciled without creating a second job", async (t) => {
  const { f, profile, chat, history } = await environment(t);
  const domain = f.service.mcpProductToolController.domainController;
  const original = domain.handle;
  let drop = true;
  domain.handle = async function (method, ...rest) {
    const result = await original.call(this, method, ...rest);
    if (method === "cron.job.create" && drop) {
      drop = false;
      throw new Error("simulated loss after durable commit");
    }
    return result;
  };
  try {
    await turn(
      f,
      profile,
      chat,
      "安排库存月报",
      async (call) => {
        await assert.rejects(call("cron_create", schedule), { code: "MCP_TOOL_UNAVAILABLE" });
        const list = await call("cron_list", {});
        assert.equal(list.turnReceipts.at(-1).state, "verify");
        assert.equal(list.jobs.length, 1);
        const retry = await call("cron_create", schedule);
        assert.equal(retry.job.id, list.jobs[0].id);
        assert.equal((await call("cron_list", {})).jobs.length, 1);
        return retry;
      },
      "interrupt",
    );
    assert.equal((await history(chat))[0].payload.message.notice, "scheduleSaved");
  } finally {
    domain.handle = original;
  }
});
