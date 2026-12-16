"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const crypto = require("node:crypto");
const { createHarness } = require("./helpers/codex-automation-harness.cjs");
const { OWNER } = require("../app/agent-service/codex-automation-store");
(async () => {
  const h = await createHarness();
  try {
    const owner = h.controller.owner(),
      run = {
        id: `automation-${crypto.randomUUID()}`,
        source: "automation",
        sourceId: owner.store.externalId("task"),
        idempotencyKey: "codex-automation:store-fixture",
        profileId: OWNER.id,
        workspace: h.root,
        status: "queued",
        contextSnapshotId: null,
        runtimeSessionRef: null,
        runtimeTurnRef: null,
        eventSeq: 1,
        waitingRequestId: null,
        startedAt: null,
        finishedAt: null,
        resultSummary: null,
        errorCode: null,
        retryOf: null,
      };
    assert.throws(() => h.productStore.putWorkRun(run), { code: "STORE_INVALID_RECORD" });
    // The controller elects the owner; the store only admits runs of an existing, enabled Agent.
    assert.throws(() => h.automationStore.putWorkRun({ ...run, profileId: "clone" }), {
      code: "UNKNOWN_AGENT_PROFILE",
    });
    h.automationStore.putWorkRun(run);
    assert.equal(h.productStore.getWorkRun(run.id), null);
    assert.equal(fs.statSync(h.automationStore.file).mode & 0o777, 0o600);
    assert.throws(() => h.automationStore.putWorkRun({ ...run, eventSeq: 2, workspace: "/" }), {
      code: "WORK_RUN_IDENTITY_IMMUTABLE",
    });
    assert.throws(() => h.automationStore.putWorkRun(run), { code: "WORK_RUN_EVENT_SEQ_CONFLICT" });
    h.automationStore.putWorkRun({
      ...run,
      eventSeq: 2,
      status: "starting",
      startedAt: Date.now(),
    });
    h.automationStore.close();
    h.automationStore.open();
    assert.equal(h.dispatcher.getRun(run.id).status, "starting");
    h.automationStore.recoverActiveRunAfterServiceRestart(run.id);
    assert.equal(h.dispatcher.getRun(run.id).status, "interrupted");
    assert.throws(
      () => h.automationStore.putWorkRun({ ...run, id: `automation-${crypto.randomUUID()}` }),
      { code: "WORK_RUN_IDEMPOTENCY_CONFLICT" },
    );
    h.automationStore.close();
    const file = h.automationStore.file,
      backup = file + ".fixture";
    fs.renameSync(file, backup);
    fs.symlinkSync(backup, file);
    assert.throws(() => h.automationStore.open(), { code: "UNSAFE_SYMLINK" });
    fs.unlinkSync(file);
    fs.renameSync(backup, file);
    h.automationStore.open();
    h.productStore.close();
    h.productStore.open();
    assert.equal(
      h.productStore.listWorkRuns().length,
      0,
      "main-compatible shared snapshot still opens",
    );

    // Verify activeOnly and liveOnly filtering on CodexAutomationWorkRunStore and combined store,
    // plus cross-store THREAD_ACTIVE_TURN_CONFLICT enforcement.
    const {
      createAutomationWorkRunStore,
    } = require("../app/agent-service/codex-automation-work-run-store");
    const combined = createAutomationWorkRunStore({
      productStore: h.productStore,
      automationStore: h.automationStore,
    });
    const ownerProfile = h.productStore.getAgentProfile(OWNER.id);
    const ownerBinding = {
      runtime: ownerProfile.runtime,
      runtimeProfileId: ownerProfile.runtimeProfileId,
      runtimeAccountId: ownerProfile.runtimeAccountId,
    };
    const autoQueued = {
      ...run,
      id: `automation-${crypto.randomUUID()}`,
      idempotencyKey: "codex-automation:filter-queued",
      status: "queued",
      eventSeq: 1,
      startedAt: null,
      finishedAt: null,
    };
    const autoRunning = {
      ...run,
      id: `automation-${crypto.randomUUID()}`,
      idempotencyKey: "codex-automation:filter-running",
      status: "running",
      runtimeSessionRef: { ...ownerBinding, sessionId: "sess-auto-active" },
      runtimeTurnRef: {
        ...ownerBinding,
        sessionId: "sess-auto-active",
        turnId: "turn-auto-active",
      },
      eventSeq: 1,
      startedAt: Date.now(),
      finishedAt: null,
    };
    const autoCompleted = {
      ...run,
      id: `automation-${crypto.randomUUID()}`,
      idempotencyKey: "codex-automation:filter-completed",
      status: "completed",
      eventSeq: 1,
      startedAt: Date.now(),
      finishedAt: Date.now(),
    };
    h.automationStore.putWorkRun(autoQueued);
    h.automationStore.putWorkRun(autoRunning);
    h.automationStore.putWorkRun(autoCompleted);

    assert.deepEqual(
      h.automationStore.listWorkRuns({ activeOnly: true }).map((r) => r.id),
      [autoRunning.id],
    );
    assert.deepEqual(
      h.automationStore
        .listWorkRuns({ liveOnly: true })
        .map((r) => r.id)
        .sort(),
      [autoQueued.id, autoRunning.id].sort(),
    );

    const prodQueued = {
      id: "prod-filter-queued",
      source: "chat",
      sourceId: "chat-filter-queued",
      idempotencyKey: "idem-prod-filter-queued",
      profileId: OWNER.id,
      workspace: h.root,
      status: "queued",
      contextSnapshotId: null,
      runtimeSessionRef: null,
      runtimeTurnRef: null,
      eventSeq: 1,
      waitingRequestId: null,
      startedAt: null,
      finishedAt: null,
      resultSummary: null,
      errorCode: null,
      retryOf: null,
    };
    const prodRunning = {
      ...prodQueued,
      id: "prod-filter-running",
      sourceId: "chat-filter-running",
      idempotencyKey: "idem-prod-filter-running",
      status: "running",
      runtimeSessionRef: { ...ownerBinding, sessionId: "sess-prod-active" },
      runtimeTurnRef: {
        ...ownerBinding,
        sessionId: "sess-prod-active",
        turnId: "turn-prod-active",
      },
      startedAt: Date.now(),
    };
    const prodCompleted = {
      ...prodQueued,
      id: "prod-filter-completed",
      sourceId: "chat-filter-completed",
      idempotencyKey: "idem-prod-filter-completed",
      status: "completed",
      runtimeSessionRef: { ...ownerBinding, sessionId: "sess-prod-completed" },
      runtimeTurnRef: {
        ...ownerBinding,
        sessionId: "sess-prod-completed",
        turnId: "turn-prod-completed",
      },
      startedAt: Date.now(),
      finishedAt: Date.now(),
    };
    h.productStore.putWorkRun(prodQueued);
    h.productStore.putWorkRun(prodRunning);
    h.productStore.putWorkRun(prodCompleted);

    assert.deepEqual(
      combined
        .listWorkRuns({ activeOnly: true })
        .map((r) => r.id)
        .sort(),
      [autoRunning.id, prodRunning.id].sort(),
    );
    assert.deepEqual(
      combined
        .listWorkRuns({ liveOnly: true })
        .map((r) => r.id)
        .sort(),
      [autoQueued.id, autoRunning.id, prodQueued.id, prodRunning.id].sort(),
    );

    // Cross-store THREAD_ACTIVE_TURN_CONFLICT when automation run reuses an active productStore session
    assert.throws(
      () =>
        h.automationStore.putWorkRun({
          ...autoRunning,
          id: `automation-${crypto.randomUUID()}`,
          idempotencyKey: "codex-automation:cross-store-conflict",
          runtimeSessionRef: { ...ownerBinding, sessionId: "sess-prod-active" },
          runtimeTurnRef: {
            ...ownerBinding,
            sessionId: "sess-prod-active",
            turnId: "turn-conflict",
          },
        }),
      { code: "THREAD_ACTIVE_TURN_CONFLICT" },
    );

    // Terminal run in productStore with same session does NOT conflict
    const reuseCompletedSession = {
      ...autoRunning,
      id: `automation-${crypto.randomUUID()}`,
      idempotencyKey: "codex-automation:reuse-terminal-session",
      runtimeSessionRef: { ...ownerBinding, sessionId: "sess-prod-completed" },
      runtimeTurnRef: { ...ownerBinding, sessionId: "sess-prod-completed", turnId: "turn-ok" },
    };
    assert.equal(h.automationStore.putWorkRun(reuseCompletedSession).id, reuseCompletedSession.id);

    console.log(
      "PASS private automation run store: rollback compatibility, disk recovery, sole owner, namespace, immutable identity/sequence, idempotency, private mode, symlink rejection, live/active filters, and cross-store thread conflict",
    );
  } finally {
    await h.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
