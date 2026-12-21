"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const crypto = require("node:crypto");
const fs = require("node:fs");
const {
  makeFixture,
  FakeHost,
  EmptyInbox,
  waitUntil,
} = require("./shoggoth-domain-work-run-executor-unit.cjs");
const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const { WatchWorkRuns, watchRunId } = require("../app/agent-service/watch-work-run");
const { WorkRunCoordinator } = require("../app/agent-service/work-run-coordinator");
const { RunExecutionStore } = require("../app/agent-service/run-execution-store");
const {
  DomainWorkRunExecutor,
  domainThreadSource,
} = require("../app/agent-service/domain-work-run-executor");
const { ConversationRecallService } = require("../app/agent-service/conversation-recall-service");
const { ConversationMemoryService } = require("../app/agent-service/conversation-memory-service");
const { sha256 } = require("../app/agent-service/agent-file-store");
const { RuntimeFairQueue } = require("../app/agent-service/runtime-fair-queue");

test("watch 与其他后台任务权重相同，保留前台优先和等待过久时的提级", () => {
  const legacy = { chat: 4, kanban: 2, cron: 1, inspiration: 1, compaction: 1, proactive: 1 };
  for (const weights of [undefined, legacy]) {
    const queue = new RuntimeFairQueue({ weights, now: () => 200_000 });
    const counts = { chat: 0, cron: 0, watch: 0 };
    const runs = Object.keys(counts).map((source) => ({ source }));
    for (let i = 0; i < 600; i++) {
      const run = queue.order(runs, () => 200_000)[0];
      counts[run.source]++;
      queue.admitted(run, Object.keys(counts));
    }
    assert.deepEqual(counts, { chat: 400, cron: 100, watch: 100 });
    assert.equal(
      queue.order(runs, (run) => (run.source === "watch" ? 0 : 200_000))[0].source,
      "watch",
    );
  }
});

function watchFixture(overrides = {}) {
  const watch = {
    id: "watch-" + "a".repeat(64),
    target: {
      profileId: DEFAULT_AGENT_PROFILE_ID,
      kind: "chat",
      sessionKey: "original-session",
      sessionId: "original-transcript",
      messageId: "user-request",
    },
  };
  const interactions = [],
    states = [];
  let authorized = true;
  const assertCurrent = (run) => {
    if (!authorized || run.sourceId !== watch.id || run.profileId !== watch.target.profileId) {
      throw Object.assign(new Error("revoked"), { code: "WATCH_TARGET_INVALID" });
    }
    return watch;
  };
  const ctx = makeFixture({
    watch,
    assertCurrent,
    onRunInteraction: (run, value) => interactions.push(value),
    ...overrides,
  });
  const routes = require("../app/agent-service/execution-provider-route");
  ctx.coordinator.captureExecutionProviderRoute = (profile, modelRef, providerRef) =>
    routes.captureExecutionProviderRoute({
      productStore: ctx.productStore,
      profile,
      modelRef,
      providerRef,
    });
  ctx.coordinator.assertExecutionProviderRouteCurrent = (contract) =>
    routes.assertExecutionProviderRouteCurrent(contract, { productStore: ctx.productStore });
  ctx.host.modelList = async () => ({
    data: [{ model: "fixture-model", defaultReasoningEffort: "medium" }],
  });
  const setup = (coordinator = ctx.coordinator) =>
    new WatchWorkRuns({
      ...ctx,
      assertCurrent,
      getCoordinator: () => coordinator,
      executor: new DomainWorkRunExecutor({ coordinator }),
    });
  const operationId = "watch-event:" + "b".repeat(64);
  const input = {
    watch,
    prompt: "Read the changed document and bring the answer back.",
    operationId,
    onRun: (run) => states.push(run.status),
  };
  return {
    ...ctx,
    setup,
    input,
    assertCurrent,
    runId: watchRunId(watch.id, operationId),
    interactions,
    states,
    revoke() {
      authorized = false;
    },
  };
}

test("工作区预检使用通用 Agent 的实际模型通道，仍拒绝不匹配的指纹", async () => {
  const ctx = watchFixture();
  try {
    await ctx.coordinator.open();
    const profileId = DEFAULT_AGENT_PROFILE_ID;
    const route = ctx.coordinator.resolveConditionWatchReview(profileId, undefined, {
      agentRun: true,
    });
    const input = {
      profileId,
      agentRun: true,
      fingerprint: route.fingerprint,
      phase: "preview",
      source: { kind: "workspace_file", path: "build.log", mode: "diagnose" },
      workspace: ctx.root,
      protectedRoots: [],
      now: Date.now(),
      signal: new AbortController().signal,
      assertCurrent() {},
      reserve() {},
    };
    const preview = await ctx.coordinator.runFollowUpInvestigation(input);
    assert.equal(preview.firstOutcome, "waiting_for_stability");
    await assert.rejects(
      ctx.coordinator.runFollowUpInvestigation({ ...input, fingerprint: "stale" }),
      { code: "WATCH_REVIEW_ROUTE_CHANGED" },
    );
  } finally {
    await ctx.close();
  }
});

test("watch 有独立原生线程和可核验的运行文件，重复领取与重建读回完整最终答复", async () => {
  const ctx = watchFixture();
  try {
    await ctx.coordinator.open();
    const { input, runId } = ctx;
    const profile = ctx.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID);
    const pool = ctx.coordinator.runtimeManager.runtimePool;
    let hostPermission;
    pool.get = async (_binding, options) => {
      hostPermission = options.permissionPolicy;
      return ctx.host;
    };
    input.watch.modelSelection = {
      bindingId: profile.defaultBindingId,
      model: "fixture-model",
      modelProviderRef: "@chatgpt",
    };
    const bridge = ctx.setup();
    const pending = bridge.execute(input);
    pending.catch(() => {});
    await Promise.race([
      pending,
      waitUntil(() => ctx.dispatcher.getRun(runId)?.status === "running", "watch running"),
    ]);
    const run = ctx.dispatcher.getRun(runId);
    assert.equal(run.status, "running", JSON.stringify(run));
    assert.equal(ctx.coordinator.getRunSessionKey(run), null);
    assert.equal(ctx.host.lastThreadStartParams.threadSource, domainThreadSource(run));
    assert.equal(ctx.host.lastThreadStartParams.model, "fixture-model");
    assert.equal(
      ctx.host.lastThreadStartParams.developerInstructions.match(
        /Apply thoughtful follow-through\./gu,
      )?.length ?? 0,
      process.env.SHOGGOTH_THOUGHTFUL_FOLLOW_THROUGH === "0" ? 0 : 1,
    );
    assert.deepEqual(hostPermission, profile.permissionPolicy);
    assert.equal(ctx.host.lastThreadStartParams.sandbox, "read-only");
    assert.equal(ctx.host.lastTurnStartParams.sandboxPolicy.type, "readOnly");
    assert.equal(ctx.host.lastTurnStartParams.approvalPolicy, "on-request");
    assert.equal(ctx.coordinator.listSessionRuns(input.watch.target.sessionKey).length, 0);
    const duplicate = bridge.execute({ ...input, prompt: "changed after first acceptance" });
    duplicate.catch(() => {});
    const lease = {
      runId,
      runtimeProfileId: run.runtimeSessionRef.runtimeProfileId,
      runtimeAccountId: run.runtimeSessionRef.runtimeAccountId,
      kind: "artifact",
    };
    const bytes = Buffer.from("verified output");
    const publish = (id, data, runId) =>
      ctx.agentFileStore.save({
        profileId: run.profileId,
        operationId: id,
        name: "file.txt",
        mimeType: "text/plain",
        source: { kind: "watch", runId, sourceId: run.sourceId, sessionKey: null },
        sizeBytes: data.length,
        sha256: sha256(data),
        read: async () => data,
      });
    const first = await ctx.coordinator.invokeRuntimeCapability(lease, () =>
      publish("output-1", bytes, runId),
    );
    const second = await publish("output-2", bytes, runId);
    await publish("other-operation", bytes, "other-run");
    ctx.usageStore.record({
      profileId: run.profileId,
      runId,
      agentId: profile.agentId,
      agentName: profile.name,
      source: "watch",
      sourceId: run.sourceId,
      runtime: profile.runtime,
      runtimeAccountId: profile.runtimeAccountId,
      model: "reported-model",
      threadId: run.runtimeSessionRef.sessionId,
      turnId: run.runtimeTurnRef.turnId,
      provider: null,
      responseId: "response-1",
      usage: {
        totalTokens: 50,
        inputTokens: 20,
        outputTokens: 30,
        cachedInputTokens: 1,
        cacheWriteInputTokens: 0,
        reasoningOutputTokens: 2,
      },
      createdAt: ctx.clock.value,
    });
    const reply = "原始回复".repeat(5000);
    ctx.host.completeTurn(run.runtimeTurnRef.turnId, reply);
    const output = await pending;
    assert.equal(output.text?.length, reply.length);
    assert.equal(output.text, reply);
    assert.deepEqual((await duplicate).text, reply);
    assert.deepEqual(output.usage.models, ["reported-model"]);
    assert.equal(output.usage.usage.totalTokens, 50);
    assert.deepEqual(
      output.attachments.map((item) => item.fileId).sort(),
      [first.file.fileId, second.file.fileId].sort(),
    );
    assert.ok(
      ctx.transcriptStore
        .listEvents(profile.id, run.id)
        .every((item) => item.kind !== "user" && item.contextExcluded),
    );
    assert.equal(ctx.states.at(-1), "completed");
    const path = ctx.agentFileStore.get({ profileId: profile.id, fileId: first.file.fileId }).path;
    fs.writeFileSync(path, Buffer.alloc(bytes.length));
    const replay = await ctx.setup().execute(input);
    assert.equal(replay.text, reply);
    assert.deepEqual(replay.missingFiles, [first.file.fileId]);
    assert.deepEqual(
      replay.attachments.map((item) => item.fileId),
      [second.file.fileId],
    );
    assert.equal(ctx.host.turnStartCalls, 1);
    ctx.revoke();
    await assert.rejects(ctx.setup().execute(input), { code: "WATCH_TARGET_INVALID" });
  } finally {
    await ctx.close();
  }
});

test("watch 默认模型从本次线程读取，实际回复模型优先，重复用量事件只记一次", async () => {
  const ctx = watchFixture();
  try {
    const start = ctx.host.threadStart.bind(ctx.host);
    ctx.host.threadStart = async (args) => ({ ...(await start(args)), model: "runtime-default" });
    await ctx.coordinator.open();
    const bridge = ctx.setup();
    for (const model of [null, "runtime-alternate"]) {
      const input = { ...ctx.input, operationId: model || "runtime-default" };
      const runId = watchRunId(input.watch.id, input.operationId);
      const pending = bridge.execute(input);
      pending.catch(() => {});
      await waitUntil(() => ctx.dispatcher.getRun(runId)?.status === "running", "watch running");
      const run = ctx.dispatcher.getRun(runId);
      const event = {
        known: true,
        method: "thread/tokenUsage/updated",
        type: "usage",
        model,
        threadId: run.runtimeSessionRef.sessionId,
        turnId: run.runtimeTurnRef.turnId,
        responseId: "response-id",
        usage: {
          totalTokens: 50,
          inputTokens: 20,
          outputTokens: 30,
          cachedInputTokens: 1,
          cacheWriteInputTokens: 0,
          reasoningOutputTokens: 2,
        },
      };
      ctx.host.emit(event);
      ctx.host.emit(event);
      ctx.host.completeTurn(event.turnId, "收到。");
      const output = await pending;
      assert.deepEqual(output.usage.models, [model || "runtime-default"]);
      assert.equal(output.usage.modelSource, "reported");
      assert.equal(output.usage.usage.totalTokens, 50);
      assert.equal(ctx.usageStore.list({ profileId: run.profileId, runId }).length, 1);
    }
  } finally {
    await ctx.close();
  }
});

test("watch 权限撤销使待批请求和工具租约失效，取消不会触发任何后续运行", async () => {
  const ctx = watchFixture();
  try {
    await ctx.coordinator.open();
    const { input, runId } = ctx;
    const bridge = ctx.setup();
    const pending = bridge.execute(input);
    pending.catch(() => {});
    await Promise.race([
      pending,
      waitUntil(() => ctx.dispatcher.getRun(runId)?.status === "running", "watch running"),
    ]);
    const run = ctx.dispatcher.getRun(runId);
    assert.equal(run.status, "running", JSON.stringify(run));
    const approval = ctx.host.request("item/commandExecution/requestApproval", {
      threadId: run.runtimeSessionRef.sessionId,
      turnId: run.runtimeTurnRef.turnId,
      itemId: "external",
      command: "echo test",
      cwd: null,
      reason: "fixture",
    });
    approval.catch(() => {});
    await waitUntil(
      () => ctx.dispatcher.getRun(runId).status === "waiting_approval",
      "watch approval",
    );
    const requestId = ctx.dispatcher.getRun(runId).waitingRequestId;
    assert.ok(
      ctx.interactions.some((row) => row.phase === "requested" && row.requestId === requestId),
    );
    ctx.revoke();
    await assert.rejects(
      ctx.coordinator.respondApproval({
        operationId: "approve-old",
        runId,
        requestId,
        choice: "once",
      }),
    );
    await assert.rejects(
      ctx.coordinator.invokeRuntimeCapability(
        {
          runId,
          runtimeProfileId: run.runtimeSessionRef.runtimeProfileId,
          runtimeAccountId: run.runtimeSessionRef.runtimeAccountId,
        },
        () => assert.fail("stale tool accepted"),
      ),
    );
    await bridge.cancel(runId);
    const output = await pending;
    assert.ok(["canceled", "interrupted"].includes(output.run.status));
    assert.equal(output.text, null);
    assert.equal(ctx.host.turnStartCalls, 1);
  } finally {
    await ctx.close();
  }
});

test("watch 用户可以选择一次批准或拒绝，补充信息后仍在同一原生运行继续", async () => {
  const ctx = watchFixture();
  try {
    await ctx.coordinator.open();
    const { input, runId } = ctx;
    const pending = ctx.setup().execute(input);
    pending.catch(() => {});
    await Promise.race([
      pending,
      waitUntil(() => ctx.dispatcher.getRun(runId)?.status === "running", "watch running"),
    ]);
    const run = ctx.dispatcher.getRun(runId);
    const refs = { threadId: run.runtimeSessionRef.sessionId, turnId: run.runtimeTurnRef.turnId };
    assert.equal(ctx.host.lastThreadStartParams.sandbox, "read-only");
    assert.equal(ctx.host.lastTurnStartParams.approvalPolicy, "on-request");
    for (const choice of ["once", "deny"]) {
      const response = ctx.host.request("item/commandExecution/requestApproval", {
        ...refs,
        itemId: "test-" + choice,
        command: "echo test",
        cwd: null,
        reason: "fixture",
      });
      await waitUntil(
        () => ctx.dispatcher.getRun(runId).status === "waiting_approval",
        "watch approval",
      );
      const requestId = ctx.dispatcher.getRun(runId).waitingRequestId;
      await ctx.coordinator.respondApproval({
        operationId: "approval-" + choice,
        runId,
        requestId,
        choice,
      });
      assert.equal((await response).decision, choice === "once" ? "accept" : "decline");
      assert.equal(ctx.dispatcher.getRun(runId).status, "running");
      await assert.rejects(
        ctx.coordinator.respondApproval({
          operationId: "stale-" + choice,
          runId,
          requestId,
          choice,
        }),
      );
    }
    const response = ctx.host.request("mcpServer/elicitation/request", {
      ...refs,
      serverName: "shoggoth",
      mode: "form",
      message: "Which date?",
      requestedSchema: { type: "object" },
      elicitationId: "choose-date",
    });
    await waitUntil(
      () => ctx.dispatcher.getRun(runId).status === "waiting_input",
      "watch user input",
    );
    const requestId = ctx.dispatcher.getRun(runId).waitingRequestId;
    await ctx.coordinator.respondInput({
      operationId: "date-response",
      runId,
      requestId,
      action: "submit",
      answers: { date: "Monday" },
    });
    assert.deepEqual(await response, { action: "accept", content: { date: "Monday" } });
    ctx.host.completeTurn(refs.turnId, "周一");
    assert.equal((await pending).text, "周一");
    assert.equal(ctx.host.turnStartCalls, 1);
    assert.deepEqual(
      ctx.interactions.map((value) => value.phase),
      ["requested", "resolved", "requested", "resolved", "requested", "resolved"],
    );
    assert.ok(ctx.states.includes("waiting_approval") && ctx.states.includes("waiting_input"));
  } finally {
    await ctx.close();
  }
});

test("watch 同一委托上的新事件可并发，前台保有工作区写入位，各自结果不会串用", async () => {
  const ctx = watchFixture({ maxActive: 3 });
  try {
    await ctx.coordinator.open();
    const { input, runId } = ctx;
    const second = { ...input, prompt: "Another event", operationId: "watch-event-2" };
    const secondId = watchRunId(input.watch.id, second.operationId);
    const runs = ctx.setup();
    const outputs = Promise.all([runs.execute(input), runs.execute(second)]);
    outputs.catch(() => {});
    await Promise.race([
      outputs,
      waitUntil(
        () => [runId, secondId].every((id) => ctx.dispatcher.getRun(id)?.status === "running"),
        "parallel watch",
      ),
    ]);
    const run = ctx.dispatcher.getRun(runId);
    assert.equal(
      ctx.coordinator.getRuntimeContextForSource(run.profileId, "watch", run.sourceId),
      null,
    );
    assert.equal(
      ctx.coordinator.getRuntimeContextForSource(run.profileId, "watch", run.sourceId, runId).runId,
      runId,
    );
    const foreground = ctx.enqueueRun({
      id: "chat-1",
      source: "chat",
      sourceId: input.watch.target.sessionKey,
      workspace: run.workspace,
    });
    assert.equal(ctx.dispatcher.admit(foreground.id, { writable: true }).disposition, "started");
    assert.deepEqual(
      ctx.coordinator.listSessionRuns(input.watch.target.sessionKey).map((item) => item.id),
      [foreground.id],
    );
    ctx.host.completeTurn(ctx.dispatcher.getRun(secondId).runtimeTurnRef.turnId, "second");
    ctx.host.completeTurn(run.runtimeTurnRef.turnId, "first");
    assert.deepEqual(
      (await outputs).map((item) => item.text),
      ["first", "second"],
    );
    assert.equal(ctx.host.turnStartCalls, 2);
  } finally {
    await ctx.close();
  }
});

test("排队期间撤回某条事件只结束该次执行，后续事件仍可正常运行", async () => {
  let ctx, revoked;
  ctx = watchFixture({
    maxActive: 1,
    maxWorkspaceWrites: 1,
    assertCurrent(run) {
      if (revoked === run.id) throw Object.assign(new Error("revoked"), { code: "WATCH_CANCELED" });
      return ctx.assertCurrent(run);
    },
  });
  try {
    await ctx.coordinator.open();
    const { input, runId } = ctx;
    const bridge = ctx.setup();
    const first = bridge.execute(input);
    first.catch(() => {});
    await waitUntil(() => ctx.dispatcher.getRun(runId)?.status === "running", "first running");
    const later = { ...input, operationId: "watch-event-queued" };
    const secondId = watchRunId(input.watch.id, later.operationId);
    const next = bridge.execute(later);
    next.catch(() => {});
    await waitUntil(() => ctx.coordinator.terminalWaiters.has(secondId), "second queued");
    assert.equal(ctx.dispatcher.getRun(secondId).status, "queued");
    revoked = secondId;
    ctx.host.completeTurn(ctx.dispatcher.getRun(runId).runtimeTurnRef.turnId, "first");
    assert.equal((await first).text, "first");
    await waitUntil(() => ctx.dispatcher.getRun(secondId).status === "failed", "second revoked");
    assert.equal((await next).run.status, "failed");
    const thirdId = watchRunId(input.watch.id, "watch-event-next");
    const third = bridge.execute({ ...input, operationId: "watch-event-next" });
    third.catch(() => {});
    await waitUntil(() => ctx.dispatcher.getRun(thirdId)?.status === "running", "next running");
    ctx.host.completeTurn(ctx.dispatcher.getRun(thirdId).runtimeTurnRef.turnId, "third");
    assert.equal((await third).text, "third");
    assert.equal(ctx.host.turnStartCalls, 2);
  } finally {
    await ctx.close();
  }
});

test("watch 真实原委托维持只读记忆授权，撤回后失效，后台不能伪造用户写入", async () => {
  const ctx = watchFixture();
  try {
    const { input, runId } = ctx;
    const target = input.watch.target;
    const { profileId, sessionId, sessionKey } = target;
    const original = ctx.enqueueRun({
      id: "chat-origin",
      source: "chat",
      sourceId: sessionKey,
      workspace: ctx.root,
    });
    ctx.transcriptStore.ensureSession({ profileId, sessionId });
    ctx.transcriptStore.appendEvent({
      profileId,
      sessionId,
      runId: original.id,
      id: target.messageId,
      kind: "user",
      content: { text: "Only let me know about the next interview." },
      contextExcluded: false,
      runtimeRef: null,
    });
    const run = ctx.enqueueRun({
      id: runId,
      source: "watch",
      sourceId: input.watch.id,
      idempotencyKey: input.operationId,
      workspace: ctx.root,
    });
    ctx.dispatcher.admit(runId, { writable: false });
    const recall = new ConversationRecallService({
      chatSessionStore: {
        getSession: ctx.chatSessionStore.getSession,
        listSessions: () => [ctx.chatSessionStore.getSession(sessionKey)],
      },
      transcriptStore: ctx.transcriptStore,
      workDispatcher: ctx.dispatcher,
      getRunSessionKey: (value) => value.sourceId,
      getWatchTarget: (value) => ctx.assertCurrent(value).target,
      index: {},
      recallPolicy: { getRevision: () => 1, assertReady() {}, isEventVisible: () => true },
    });
    const memory = new ConversationMemoryService({ conversationRecallService: recall });
    const args = { source: run.source, sourceId: run.sourceId };
    assert.equal(recall.assertCaller({ profileId, run }).id, sessionId);
    assert.equal(memory.bind("memory_search", args, run).workspace, run.workspace);
    assert.throws(() => memory.bind("memory_forget", args, run), { code: "MCP_TOOL_FORBIDDEN" });
    assert.throws(() => memory.bind("memory_save", args, run), { code: "MCP_TOOL_FORBIDDEN" });
    ctx.transcriptStore.setContextExcluded({
      profileId,
      sessionId,
      eventId: target.messageId,
      contextExcluded: true,
    });
    assert.throws(() => memory.bind("memory_search", args, run), {
      code: "CONVERSATION_SOURCE_INVALID",
    });
  } finally {
    await ctx.close();
  }
});

test("watch 重启从冻结绑定核对原生结果，保留长回复且不重发命令", async () => {
  const key = crypto.randomBytes(32);
  const cryptoBroker = {
    async encrypt(bytes) {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
      const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    async decrypt(bytes) {
      const cipher = crypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]);
    },
  };
  const ctx = watchFixture({
    createRunExecutionStore: (paths) => new RunExecutionStore({ paths, cryptoBroker }),
  });
  let replacement;
  try {
    await ctx.coordinator.open();
    const { input, runId } = ctx;
    const pending = ctx.setup().execute(input);
    pending.catch(() => {});
    await Promise.race([
      pending,
      waitUntil(() => ctx.dispatcher.getRun(runId)?.status === "running", "watch running"),
    ]);
    const run = ctx.dispatcher.getRun(runId);
    const frozen = await ctx.runExecutionStore.get(run);
    assert.equal(frozen.command.prompt, input.prompt);
    assert.equal(frozen.contract.transcriptSessionId, runId);
    await ctx.coordinator.close();
    await assert.rejects(pending);
    const reply = "重启后读回".repeat(4000);
    ctx.host.completeTurn(run.runtimeTurnRef.turnId, reply);
    const host = new FakeHost();
    host.threads = structuredClone(ctx.host.threads);
    replacement = new WorkRunCoordinator({
      ...ctx,
      inbox: new EmptyInbox(),
      runtimePool: {
        async get() {
          return host;
        },
      },
      assertExecutionProviderRouteCurrent: ctx.coordinator.assertExecutionProviderRouteCurrent,
      runExecutionStore: new RunExecutionStore({ paths: ctx.paths, cryptoBroker }),
      assertSecretSafe: () => true,
      sanitizeSummary: (value) => value,
      terminalRetryDelaysMs: [],
      recoverOrphanedDomainRuns: true,
      assertWatchRunCurrent: ctx.assertCurrent,
    });
    await replacement.open();
    const result = await ctx.setup(replacement).execute({ ...input, prompt: "Never replay" });
    assert.equal(result.run.status, "completed", JSON.stringify(result.run.errorCode));
    assert.equal(result.text?.length, reply.length);
    assert.equal(result.text, reply);
    assert.equal(host.turnStartCalls, 0);
    assert.equal(host.threadStartCalls, 0);
  } finally {
    key.fill(0);
    await replacement?.close();
    await ctx.close();
  }
});
