#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const test = require("node:test");
const { contextFixture } = require("./fixtures/shoggoth-context-fixture.cjs");
const {
  openFixture,
  waitUntil,
  PROFILE_ID,
  SESSION_KEY,
  recoveryStore,
} = require("./shoggoth-work-run-coordinator-unit.cjs");
const {
  ConversationCheckpointStore,
  SUMMARY_FIELDS,
} = require("../app/agent-service/conversation-checkpoint-store");
const { RuntimeFairQueue } = require("../app/agent-service/runtime-fair-queue");

test("weighted service shares and aging survive a continuously replenished foreground queue", () => {
  const queue = new RuntimeFairQueue({ now: () => 200_000 });
  const counts = { chat: 0, kanban: 0, cron: 0, inspiration: 0, compaction: 0 };
  const runs = Object.keys(counts).map((source) => ({ source }));
  for (let index = 0; index < 900; index++) {
    const run = queue.order(runs, () => 200_000)[0];
    counts[run.source]++;
    queue.admitted(run, Object.keys(counts));
  }
  assert.deepEqual(counts, {
    chat: 400,
    kanban: 200,
    cron: 100,
    inspiration: 100,
    compaction: 100,
  });
  assert.equal(
    queue.order(runs, (run) => (run.source === "inspiration" ? 0 : 200_000))[0].source,
    "inspiration",
  );
});

test("summary deadline counts real progress, silence, cancellation and the absolute ceiling", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { startSummaryDeadline } = require("../app/agent-service/summary-deadline");
  const parent = new AbortController(),
    idle = startSummaryDeadline(parent.signal, { now: Date.now });
  t.mock.timers.tick(59_000);
  assert.equal(idle.remainingMs(), 1_000);
  idle.observeText("first");
  t.mock.timers.tick(59_000);
  assert.equal(idle.signal.aborted, false);
  idle.observeText("first");
  t.mock.timers.tick(1_000);
  assert.equal(idle.signal.reason.code, "MODEL_ONLY_TIMEOUT");
  assert.equal(idle.signal.reason.timeoutKind, "idle");
  assert.equal(idle.signal.reason.budgetMs, 60_000);
  idle.close();
  const busy = startSummaryDeadline(parent.signal, { now: Date.now });
  for (let n = 0; n < 11; n++) {
    t.mock.timers.tick(50_000);
    busy.progress();
    assert.equal(busy.signal.aborted, false);
  }
  t.mock.timers.tick(49_999);
  assert.equal(busy.remainingMs(), 1);
  assert.equal(busy.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(busy.signal.reason.code, "MODEL_ONLY_TIMEOUT");
  assert.equal(busy.signal.reason.timeoutKind, "total");
  assert.equal(busy.signal.reason.budgetMs, 600_000);
  busy.close();
  const canceled = startSummaryDeadline(parent.signal);
  parent.abort(new Error("foreground yield"));
  assert.equal(canceled.signal.reason, parent.signal.reason);
  canceled.close();
});

test("summary retry honors provider timing inside the remaining budget", () => {
  const { summaryRetryDelay } = require("../app/agent-service/product-context-protocol");
  const now = 100_000;
  assert.equal(summaryRetryDelay({}, "RUNTIME_UPSTREAM_UNAVAILABLE", 501), 500);
  assert.equal(
    summaryRetryDelay({ retryAt: now + 1_000 }, "RUNTIME_RATE_LIMITED", 2_000, now),
    1_000,
  );
  assert.equal(summaryRetryDelay({ retryAfterMs: 2_000 }, "RUNTIME_RATE_LIMITED", 2_000), null);
  assert.equal(
    summaryRetryDelay({ acceptance: "unknown" }, "RUNTIME_CONNECTION_LOST", 2_000),
    null,
  );
  for (const code of [
    "RUNTIME_AUTH_REQUIRED",
    "RUNTIME_QUOTA_EXHAUSTED",
    "RUNTIME_MODEL_UNAVAILABLE",
    "RUNTIME_MODEL_CATALOG_TOO_LARGE",
    "MODEL_ONLY_OUTPUT_INVALID",
    "MODEL_ONLY_ACCEPTANCE_UNKNOWN",
    "RPC_TIMEOUT",
  ]) {
    assert.equal(summaryRetryDelay({}, code, 5_000), null, code);
  }
});

async function compactionFixture({ rounds = 50, authentication = null } = {}) {
  const context = contextFixture();
  const checkpoints = new ConversationCheckpointStore({
    paths: context.paths,
    transcriptStore: context.transcripts,
  });
  checkpoints.open();
  const execution = recoveryStore();
  const value = await openFixture({
    transcriptStore: context.transcripts,
    conversationCheckpointStore: checkpoints,
    runExecutionStore: execution,
    getNativeRuntimeConfig: () => ({
      flags: { runtimeContextLifecycleV1: true, runtimeAdmissionV1: true },
      maxActive: 2,
      startupConcurrency: 2,
    }),
  });
  const original = value.productStore.getAgentProfile;
  value.coordinator.getRuntimeModelContextWindow = () => 16_000;
  value.productStore.getAgentProfile = (id) => ({
    ...original.call(value.productStore, id),
    defaultBindingId: "test-binding",
  });
  const events = context.transcripts;
  for (let index = 0; index < rounds; index++)
    for (const kind of ["user", "assistant"])
      events.appendEvent({
        profileId: PROFILE_ID,
        sessionId: value.sessions.session.id,
        runId: `old-${index}`,
        id: `${kind}-${index}`,
        kind,
        content: {
          text:
            index === 0
              ? "Keep blue triangles and never overwrite museum originals."
              : `${index}: ${"progress marker ".repeat(60)}`,
        },
        contextExcluded: false,
        runtimeRef: null,
        occurredAt: 500,
      });
  const acquire = value.coordinator.runtimeManager.acquire.bind(value.coordinator.runtimeManager);
  value.coordinator.runtimeManager.canGenerateModelOnly = () => true;
  let resolve, reject;
  let response;
  const reset = () => {
    response = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
  };
  reset();
  let calls = 0;
  value.coordinator.runtimeManager.acquire = async (...args) => {
    const host = await acquire(...args);
    const facade = Object.create(host);
    Object.defineProperties(facade, {
      ...(authentication
        ? {
            accountRead: { value: undefined },
            authenticationState: { value: async () => ({ ...authentication }) },
          }
        : {}),
      capabilities: { value: { ...host.capabilities, "model.generate.toolFree": true } },
      generateModelOnly: {
        value: async (input) => {
          calls++;
          assert.match(input.prompt, /Keep blue triangles/u);
          // 0.8.385: a summary turned "the user will ask for the codename" into
          // "Ask the user about the codename". Every action names its actor.
          assert.match(
            input.prompt,
            /Name who acts in every request, decision and next action \(the user or the assistant\)/u,
          );
          assert.equal(
            value.dispatcher.listRuns({ source: "chat" }).some((run) => run.status === "running"),
            false,
          );
          assert.ok(execution.records.size > 0, "recovery descriptor precedes dispatch");
          return response;
        },
      },
    });
    return facade;
  };
  const summary = Object.fromEntries(SUMMARY_FIELDS.map((field) => [field, []]));
  summary.constraints = ["Keep blue triangles", "Never overwrite museum originals"];
  return {
    ...value,
    context,
    checkpoints,
    execution,
    calls: () => calls,
    reset,
    resolve: () =>
      resolve({
        text: JSON.stringify(summary),
        model: "test-model",
        provider: null,
        usage: {
          inputTokens: 100,
          outputTokens: 20,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 120,
        },
      }),
    reject: (error) => reject(error),
    async cleanup() {
      await value.coordinator.close();
      checkpoints.close();
      context.cleanup();
    },
  };
}

// A failed summary no longer refuses its input: it continues on the fallback.
async function finishRun(f, id) {
  const run = f.dispatcher.getRun(id);
  const thread = f.host.threads.find((item) => item.id === run.runtimeSessionRef.sessionId);
  const turn = thread.turns.find((item) => item.id === run.runtimeTurnRef.turnId);
  turn.status = "completed";
  f.host.emit({
    known: true,
    type: "complete",
    method: "turn/completed",
    threadId: thread.id,
    turnId: turn.id,
    status: "completed",
    params: { threadId: thread.id, turn: { id: turn.id, status: "completed" } },
  });
  await waitUntil(
    () => f.dispatcher.getRun(id).status === "completed",
    2000,
    "fallback turn completed",
  );
}

test("missing summary authentication fails before generation and remains actionable for chat", async () => {
  const authentication = { authenticated: false, credentialPresent: false };
  const f = await compactionFixture({ authentication });
  try {
    const sent = await f.coordinator.send({
      operationId: "summary-login-missing",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "failed",
      2000,
      "auth failure reaches chat",
    );
    const summary = f.dispatcher.listRuns({ source: "compaction" })[0];
    assert.equal(summary.errorCode, "PRODUCT_COMPACTION_AUTH_REQUIRED");
    assert.equal(f.dispatcher.getRun(sent.run.id).errorCode, summary.errorCode);
    assert.equal(f.calls(), 0);
    assert.equal(f.host.turnStartCalls, 0);
    const count = f.context.transcripts.listEvents(PROFILE_ID, f.sessions.session.id).length;
    await f.coordinator.send({
      operationId: "summary-login-still-missing",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    assert.equal(f.calls(), 0);
    assert.equal(f.dispatcher.listRuns({ source: "compaction" }).length, 1);
    authentication.authenticated = true;
    f.resolve();
    const retried = await f.coordinator.compactConversation({
      sessionKey: SESSION_KEY,
      operationId: "summary-login-fixed-retry",
    });
    await f.coordinator.waitForIdle(retried.runId);
    assert.equal(f.dispatcher.getRun(retried.runId).status, "completed");
    assert.ok(f.checkpoints.compatible(PROFILE_ID, f.sessions.session.id));
    assert.ok(f.context.transcripts.listEvents(PROFILE_ID, f.sessions.session.id).length >= count);
  } finally {
    await f.cleanup();
  }
});

test("a rejected model-only request keeps its cause without automatic rebilling", async () => {
  const f = await compactionFixture();
  try {
    const sent = await f.coordinator.send({
      operationId: "summary-worker-auth-failure",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    await waitUntil(() => f.calls() === 1, 2000, "model request");
    f.reject(
      Object.assign(new Error("provider detail must stay private"), { code: "AUTH_REQUIRED" }),
    );
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "failed",
      2000,
      "model error reaches chat",
    );
    assert.equal(f.dispatcher.getRun(sent.run.id).errorCode, "PRODUCT_COMPACTION_AUTH_REQUIRED");
    assert.equal(f.checkpoints.get(PROFILE_ID, f.sessions.session.id), null);
    await f.coordinator.send({
      operationId: "summary-worker-auth-repeat",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    assert.equal(f.calls(), 1);
    f.reset();
    f.resolve();
    const retried = await f.coordinator.compactConversation({
      sessionKey: SESSION_KEY,
      operationId: "summary-worker-explicit-retry",
    });
    await f.coordinator.waitForIdle(retried.runId);
    assert.equal(f.dispatcher.getRun(retried.runId).status, "completed");
  } finally {
    await f.cleanup();
  }
});

test("changing the configured summary model does not reuse a failed attempt for the old model", async () => {
  const f = await compactionFixture();
  try {
    const sent = await f.coordinator.send({
      operationId: "summary-model-old",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    await waitUntil(() => f.calls() === 1, 2000, "old summary model");
    f.reject(Object.assign(new Error("unsupported model"), { code: "RUNTIME_MODEL_UNAVAILABLE" }));
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "running",
      2000,
      "old attempt fell back",
    );
    assert.equal(
      f.dispatcher.listRuns({ source: "compaction" })[0].errorCode,
      "PRODUCT_COMPACTION_MODEL_UNAVAILABLE",
    );
    await finishRun(f, sent.run.id);
    const original = f.productStore.getAgentProfile;
    f.productStore.getAgentProfile = (id) => ({
      ...original.call(f.productStore, id),
      defaultModel: "new-summary-model",
    });
    f.reset();
    f.resolve();
    await f.coordinator.send({
      operationId: "summary-model-new",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    await waitUntil(() => f.calls() > 1, 2000, "configured new summary model");
    assert.notEqual(
      ...f.dispatcher
        .listRuns({ source: "compaction" })
        .slice(0, 2)
        .map((run) => run.id),
    );
  } finally {
    await f.cleanup();
  }
});

test("runtime context queries only its session's compaction runs and reports their state", async () => {
  const f = await compactionFixture();
  const listRuns = f.dispatcher.listRuns;
  const queries = [];
  try {
    const sent = await f.coordinator.send({
      operationId: "summary-context-query",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    await waitUntil(() => f.calls() === 1, 2000, "summary started");
    // Session lists read this for every row; copying every WorkRun per row cost ~10 ms each.
    f.dispatcher.listRuns = (query) => {
      queries.push(query);
      return listRuns.call(f.dispatcher, query);
    };
    const read = () =>
      f.coordinator.getRuntimeContext(f.sessions.getSession(SESSION_KEY)).productContext;
    const summary = listRuns.call(f.dispatcher, { source: "compaction" })[0];
    assert.equal(read().pendingRunId, summary.id);
    assert.equal(read().lastError, null);
    f.reject(Object.assign(new Error("unsupported model"), { code: "RUNTIME_MODEL_UNAVAILABLE" }));
    await waitUntil(
      () => f.dispatcher.getRun(summary.id).status === "failed",
      2000,
      "summary failed",
    );
    queries.length = 0;
    assert.equal(read().pendingRunId, null);
    assert.equal(read().lastError, "PRODUCT_COMPACTION_MODEL_UNAVAILABLE");
    assert.deepEqual(queries, [
      { source: "compaction", sourceId: SESSION_KEY },
      { source: "compaction", sourceId: SESSION_KEY },
    ]);
    f.dispatcher.listRuns = listRuns;
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "running",
      2000,
      "input fell back",
    );
    await finishRun(f, sent.run.id);
  } finally {
    f.dispatcher.listRuns = listRuns;
    await f.cleanup();
  }
});

for (const errorCode of ["CHECKPOINT_STALE", "COMPACTION_FAILED"])
  test(`a new input rechecks a legacy summary receipt with ${errorCode}`, async () => {
    const f = await compactionFixture();
    try {
      const sent = await f.coordinator.send({
        operationId: "legacy-summary-before-upgrade",
        sessionKey: SESSION_KEY,
        prompt: "continue",
      });
      await waitUntil(() => f.calls() === 1, 2000, "legacy request planned");
      const run = f.dispatcher.listRuns({ source: "compaction" })[0];
      const plan = f.execution.records.get(run.id).command.plan;
      const legacyId = `compaction-${crypto
        .createHash("sha256")
        .update(
          JSON.stringify([
            PROFILE_ID,
            f.sessions.session.id,
            plan.previousId,
            plan.throughSeq,
            plan.coveredHash,
            null,
          ]),
        )
        .digest("hex")}`;
      f.reject(Object.assign(new Error("legacy failure"), { code: "AUTH_REQUIRED" }));
      await waitUntil(
        () => f.dispatcher.getRun(sent.run.id).status === "failed",
        2000,
        "legacy failure settled",
      );
      const failed = f.dispatcher.getRun(run.id);
      f.dispatcher.runs.delete(run.id);
      f.dispatcher.runs.set(legacyId, {
        ...failed,
        id: legacyId,
        idempotencyKey: legacyId,
        errorCode,
      });
      f.coordinator.compactionBarriers.clear();
      f.reset();
      f.resolve();
      const after = await f.coordinator.send({
        operationId: "legacy-summary-after-upgrade",
        sessionKey: SESSION_KEY,
        prompt: "continue",
      });
      await waitUntil(
        () => ["running", "failed"].includes(f.dispatcher.getRun(after.run.id).status),
        3000,
        "input admitted",
      );
      assert.equal(
        f.dispatcher.getRun(after.run.id).status,
        "running",
        f.dispatcher.getRun(after.run.id).errorCode,
      );
      const summaries = f.dispatcher.listRuns({ source: "compaction" });
      if (errorCode === "CHECKPOINT_STALE") {
        assert.ok(f.calls() > 1);
        assert.ok(summaries.some((item) => item.id !== legacyId && item.status === "completed"));
      } else {
        assert.equal(f.calls(), 1);
        assert.equal(summaries.length, 1);
      }
    } finally {
      await f.cleanup();
    }
  });

test("a confirmed native host restart stays distinct from an unknown interrupted result", async () => {
  const f = await openFixture();
  try {
    const sent = await f.coordinator.send({
      operationId: "native-restart",
      sessionKey: SESSION_KEY,
      prompt: "read a URL",
    });
    await f.coordinator.waitForIdle(sent.run.id);
    const thread = f.host.threads[0],
      turn = thread.turns[0];
    turn.status = "interrupted";
    turn.errorCode = "RUNTIME_HOST_RESTARTED";
    f.host.emit({
      known: true,
      type: "complete",
      method: "turn/completed",
      threadId: thread.id,
      turnId: turn.id,
      status: turn.status,
      params: { threadId: thread.id, turn: { id: turn.id, status: turn.status } },
    });
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "interrupted",
      2000,
      "native restart observed",
    );
    assert.equal(f.dispatcher.getRun(sent.run.id).errorCode, "RUNTIME_HOST_RESTARTED");
    assert.equal(f.host.turnStartCalls, 1);
  } finally {
    await f.coordinator.close();
  }
});

test("automatic product compaction occupies its own run, queues chat, commits across later appends and attributes usage", async () => {
  const f = await compactionFixture();
  try {
    const sent = await f.coordinator.send({
      operationId: "after-long-history",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    assert.equal(sent.disposition, "queued");
    assert.equal(sent.reason, "CONTEXT_COMPACTING");
    await waitUntil(() => f.calls() === 1, 2000, "model-only request");
    f.resolve();
    const run = f.dispatcher.listRuns({ source: "compaction" })[0];
    await f.coordinator.waitForIdle(run.id);
    assert.equal(f.dispatcher.getRun(run.id).status, "completed");
    assert.match(
      JSON.stringify(f.checkpoints.compatible(PROFILE_ID, f.sessions.session.id).summary),
      /blue triangles/u,
    );
    assert.equal(f.usageRecords[0].source, "compaction");
    assert.equal(f.usageRecords[0].runId, run.id);
    assert.equal(f.usageRecords[0].usage.totalTokens, 120);
    await f.coordinator.waitForIdle(sent.run.id);
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "running",
      8000,
      "all model-sized summary chunks",
    );
    assert.equal(f.dispatcher.getRun(sent.run.id).status, "running");
  } finally {
    await f.cleanup();
  }
});

for (const mutation of [
  "queued chat",
  "queued /compact",
  "unowned user",
  "watch notice",
  "edited history",
]) {
  test(`post-turn summary checks transcript changes between planning and dispatch: ${mutation}`, async () => {
    const f = await compactionFixture();
    let unblock;
    const gate = new Promise((resolve) => {
      unblock = resolve;
    });
    try {
      f.coordinator.getRuntimeModelContextWindow = () => 1_000_000;
      const first = await f.coordinator.send({
        operationId: "before-summary",
        sessionKey: SESSION_KEY,
        prompt: "hello",
      });
      await waitUntil(
        () => f.dispatcher.getRun(first.run.id).status === "running",
        3000,
        "initial turn",
      );
      let paused = false;
      const manager = f.coordinator.runtimeManager,
        acquire = manager.acquire.bind(manager);
      manager.acquire = async (binding, options) => {
        if (options?.executionContract?.source === "compaction") {
          paused = true;
          await gate;
        }
        return acquire(binding, options);
      };
      f.coordinator.getRuntimeModelContextWindow = () => 16_000;
      await finishRun(f, first.run.id);
      await waitUntil(() => paused, 4000, "post-turn summary has frozen its source");
      const summary = f.dispatcher.listRuns({ source: "compaction" }).at(-1);
      const scope = { profileId: PROFILE_ID, sessionId: f.sessions.session.id };
      const queued = mutation === "queued chat" || mutation === "queued /compact";
      if (queued) {
        const next = await f.coordinator.send({
          operationId: "while-summary-opens",
          sessionKey: SESSION_KEY,
          prompt: mutation === "queued /compact" ? "/compact" : "continue",
        });
        assert.equal(f.dispatcher.getRun(next.run.id).status, "queued");
      } else if (mutation === "unowned user") {
        f.context.transcripts.appendEvent({
          ...scope,
          id: "other-user",
          kind: "user",
          content: { text: "another input" },
        });
      } else if (mutation === "watch notice") {
        f.context.transcripts.appendEvent({
          ...scope,
          id: "new-watch",
          kind: "assistant",
          content: {
            text: "A watch update",
            proactiveNotice: { id: "notice-watch", kind: "condition_watch" },
          },
        });
      } else {
        f.context.transcripts.setContextExcluded({
          ...scope,
          eventId: "assistant-0",
          contextExcluded: true,
        });
      }
      f.resolve();
      unblock();
      await f.coordinator.waitForIdle(summary.id);
      if (mutation !== "edited history") {
        assert.equal(f.dispatcher.getRun(summary.id).status, "completed");
        assert.ok(f.calls() >= 1);
      } else {
        assert.equal(f.dispatcher.getRun(summary.id).errorCode, "CHECKPOINT_STALE");
        assert.equal(f.calls(), 0);
      }
    } finally {
      unblock();
      await f.cleanup();
    }
  });
}

test("a changed memory view at publication prevents committing the model-only checkpoint", async () => {
  const f = await compactionFixture();
  try {
    const sent = await f.coordinator.send({
      operationId: "summary-publish-memory-change",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    assert.equal(sent.reason, "CONTEXT_COMPACTING");
    await waitUntil(() => f.calls() === 1, 2000, "model-only request");
    let verified = false;
    f.checkpoints.withFreshMemory = async (profileId, publish, signal) => {
      assert.equal(profileId, PROFILE_ID);
      assert.ok(signal instanceof AbortSignal);
      return publish({
        assertFilesCurrent() {
          verified = true;
          throw Object.assign(new Error("Synthetic memory edit before publication"), {
            code: "MEMORY_REVISION_CONFLICT",
          });
        },
      });
    };
    f.resolve();
    const run = f.dispatcher.listRuns({ source: "compaction" })[0];
    await f.coordinator.waitForIdle(run.id);
    assert.equal(verified, true);
    assert.equal(f.dispatcher.getRun(run.id).errorCode, "CHECKPOINT_STALE");
    assert.equal(f.checkpoints.get(PROFILE_ID, f.sessions.session.id), null);
    assert.equal(f.calls(), 1);
    assert.equal(f.host.turnStartCalls, 0);
  } finally {
    await f.cleanup();
  }
});

test("an uncertain model request cannot be silently retried by another user message", async () => {
  const f = await compactionFixture();
  try {
    await f.coordinator.send({
      operationId: "unknown-1",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    await waitUntil(() => f.calls() === 1, 2000, "model request");
    f.reject(Object.assign(new Error("disconnected"), { code: "MODEL_ONLY_ACCEPTANCE_UNKNOWN" }));
    const run = f.dispatcher.listRuns({ source: "compaction" })[0];
    await f.coordinator.waitForIdle(run.id);
    assert.equal(f.dispatcher.getRun(run.id).status, "failed");
    assert.equal(f.checkpoints.get(PROFILE_ID, f.sessions.session.id), null);
    await f.coordinator.send({
      operationId: "unknown-2",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    assert.equal(f.calls(), 1);
  } finally {
    await f.cleanup();
  }
});

for (const [outcome, error] of [
  ["deadline", "MEMORY_FLUSH_DEADLINE"],
  ["invalid output", "MEMORY_FLUSH_OUTPUT_INVALID"],
]) {
  test(`a memory flush ${outcome} lets required product compaction complete without replay`, async (t) => {
    const { A, fixture } = require("./fixtures/memory-repair-fixture.cjs");
    const {
      MEMORY_FLUSH_BUDGET_MS,
    } = require("../app/agent-service/shoggoth-memory/maintenance.cjs");
    const memory = await fixture(t),
      session = memory.session();
    memory.service.chatSessionStore.requestBinding(
      session.sessionKey,
      `bind-${session.id}`,
      memory.now(),
    );
    memory.service.chatSessionStore.completeBinding(
      session.sessionKey,
      `bind-${session.id}`,
      `runtime-${session.id}`,
    );
    const turn = memory.turn("The telescope calibration happens every evening.", session);
    await memory.finish(turn);
    const f = await compactionFixture();
    let request;
    memory.model = (input) => {
      request = input;
      if (outcome === "deadline") {
        // Expire the model stage after the real source scan and receipt setup.
        memory.advance(MEMORY_FLUSH_BUDGET_MS + 1);
        input.assertCurrent();
        assert.fail("the model-stage deadline must abort the flush");
      }
      return { text: '{"overwrite":"Invalid flush document"}' };
    };
    f.coordinator.beforeMemoryCompaction = (input) => {
      assert.ok(
        input.deadlineAt > f.coordinator.now() && input.deadlineAt <= f.coordinator.now() + 60_000,
      );
      return memory.owner.flushBeforeCompaction({ profileId: A, sessionId: turn.session.id });
    };
    try {
      const sent = await f.coordinator.send({
        operationId: "flush-failure",
        sessionKey: SESSION_KEY,
        prompt: "continue",
      });
      assert.equal(sent.reason, "CONTEXT_COMPACTING");
      await waitUntil(() => f.calls() > 0, 2000, "required summary dispatch");
      assert.equal(f.host.turnStartCalls, 0);
      f.resolve();
      await waitUntil(
        () => f.dispatcher.getRun(sent.run.id).status === "running",
        8000,
        "chat after bounded flush and compaction",
      );
      assert.equal(request.signal.aborted, outcome === "deadline");
      assert.equal(memory.modelCalls(), 1);
      assert.ok(
        f.dispatcher.listRuns({ source: "compaction" }).every((run) => run.status === "completed"),
      );
      const receipt = memory.owner.database.db
        .prepare("SELECT state,receipt FROM memory_flush_runs")
        .get();
      assert.equal(receipt.state, "failed");
      assert.deepEqual(JSON.parse(receipt.receipt), { error, outcome: "failed-optional" });
      assert.equal(memory.owner.store.list(A).length, 0);
    } finally {
      await f.cleanup();
    }
  });
}

test("multiple bounded summary chunks finish before a queued chat can consume the checkpoint", async () => {
  const f = await compactionFixture({ rounds: 120 });
  try {
    f.coordinator.summaryTurnHoldMs = 40;
    const sent = await f.coordinator.send({
      operationId: "multi-chunk",
      sessionKey: SESSION_KEY,
      prompt: "continue",
    });
    assert.equal(sent.disposition, "queued");
    await waitUntil(() => f.calls() === 1, 2000, "required summary started");
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(
      f.dispatcher.getRun(sent.run.id).status,
      "queued",
      "an oversized fresh input cannot use the foreground bypass",
    );
    f.resolve();
    await waitUntil(
      () => f.dispatcher.getRun(sent.run.id).status === "running",
      8000,
      "all summary chunks",
    );
    assert.ok(f.calls() >= 3);
    const summaries = f.dispatcher.listRuns({ source: "compaction" });
    assert.equal(summaries.length, f.calls());
    assert.ok(summaries.every((run) => run.status === "completed"));
    const checkpoint = f.checkpoints.compatible(PROFILE_ID, f.sessions.session.id);
    assert.ok(checkpoint.coveredThroughSeq > 200);
    assert.match(JSON.stringify(checkpoint.summary), /blue triangles/u);
    const tail = f.context.transcripts
      .listEvents(PROFILE_ID, f.sessions.session.id)
      .filter(
        (event) =>
          event.seq > checkpoint.coveredThroughSeq && ["user", "assistant"].includes(event.kind),
      );
    assert.ok(
      tail.length > 10,
      "adaptive retention keeps substantially more than the old 4 KiB tail",
    );
    assert.ok(f.context.transcripts.listEvents(PROFILE_ID, f.sessions.session.id).length >= 240);
    assert.equal(
      f.usageRecords.filter((row) => row.source === "compaction").length,
      summaries.length,
    );
  } finally {
    await f.cleanup();
  }
});
