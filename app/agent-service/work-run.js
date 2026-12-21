"use strict";

const path = require("node:path");
const fs = require("node:fs");
const { assertNoSensitiveFields, storeError } = require("./product-store");
const EXECUTION_LIMITS = require("./execution-policy");
const { runtimeAttemptRef, runtimeSessionRef, runtimeTurnRef } = require("./runtime-adapter");

const WORK_RUN_STATUSES = Object.freeze([
  "queued",
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
  "completed",
  "failed",
  "canceled",
  "interrupted",
  "skipped",
]);
const WORK_RUN_STATUS_SET = new Set(WORK_RUN_STATUSES);
const ACTIVE_WORK_RUN_STATUSES = new Set([
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
]);
const TERMINAL_WORK_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "canceled",
  "interrupted",
  "skipped",
]);
const LEGAL_WORK_RUN_TRANSITIONS = Object.freeze({
  queued: new Set(["starting", "failed", "canceled", "skipped"]),
  starting: new Set([
    "running",
    "waiting_approval",
    "waiting_input",
    "failed",
    "canceled",
    "interrupted",
  ]),
  running: new Set([
    "waiting_approval",
    "waiting_input",
    "completed",
    "failed",
    "canceled",
    "interrupted",
  ]),
  waiting_approval: new Set(["running", "waiting_input", "failed", "canceled", "interrupted"]),
  waiting_input: new Set(["running", "waiting_approval", "failed", "canceled", "interrupted"]),
  completed: new Set(),
  failed: new Set(),
  canceled: new Set(),
  interrupted: new Set(),
  skipped: new Set(),
});
const WORK_RUN_SOURCES = new Set([
  "chat",
  "kanban",
  "cron",
  "inspiration",
  "compaction",
  "proactive",
  "watch",
  "automation",
]);
const TRANSITION_PATCH_FIELDS = new Set([
  "contextSnapshotId",
  "runtimeSessionRef",
  "runtimeTurnRef",
  "waitingRequestId",
  "resultSummary",
  "errorCode",
]);
const ADMISSION_TRANSITION = Symbol("admission-transition");

function workRunError(code, message) {
  return storeError(code, message);
}

function requireNonEmptyString(value, field) {
  if (typeof value !== "string" || value.length === 0) {
    throw workRunError("INVALID_WORK_RUN", `${field} 必须是非空字符串`);
  }
}

function clone(value) {
  return structuredClone(value);
}

function workspaceResolutionError() {
  return workRunError("WORKSPACE_RESOLUTION_FAILED", "无法解析 workspace");
}

function canonicalWorkspace(workspace) {
  if (typeof workspace !== "string" || workspace.trim().length === 0) return null;
  let resolved;
  try {
    resolved = path.resolve(workspace);
  } catch {
    throw workspaceResolutionError();
  }
  const missing = [];
  let cursor = resolved;
  while (true) {
    try {
      return path.join(fs.realpathSync.native(cursor), ...missing);
    } catch (error) {
      if (error?.code !== "ENOENT") throw workspaceResolutionError();
      let parent;
      try {
        parent = path.dirname(cursor);
        missing.unshift(path.basename(cursor));
      } catch {
        throw workspaceResolutionError();
      }
      if (parent === cursor) return resolved;
      cursor = parent;
    }
  }
}

function sameRuntimeSessionRef(left, right) {
  return (
    left !== null &&
    right !== null &&
    left.runtime === right.runtime &&
    left.runtimeProfileId === right.runtimeProfileId &&
    left.runtimeAccountId === right.runtimeAccountId &&
    left.sessionId === right.sessionId
  );
}

function createWorkDispatcher(options = {}) {
  const { store } = options;
  if (
    !store ||
    typeof store.getWorkRun !== "function" ||
    typeof store.putWorkRun !== "function" ||
    typeof store.recoverActiveRunAfterServiceRestart !== "function"
  ) {
    throw workRunError("PRODUCT_STORE_REQUIRED", "WorkDispatcher 需要 ProductStore");
  }
  const now = options.now || Date.now;
  const admissions = new Map();
  // Short Service-owned writes have a separate durable claim. They must
  // compete with normal Runs for the very same profile and workspace slots.
  const deferredWrites = new Map();
  const changeListeners = new Set();
  const getNativeRuntimeConfig = options.getNativeRuntimeConfig || (() => null);

  function notifyChanged(run) {
    for (const listener of changeListeners) {
      try {
        Promise.resolve(listener(clone(run))).catch(() => {});
      } catch {
        /* The journal is already committed. */
      }
    }
  }
  function subscribeChanges(listener) {
    if (typeof listener !== "function") throw new TypeError("Invalid WorkRun listener");
    changeListeners.add(listener);
    return () => changeListeners.delete(listener);
  }

  function getRun(id) {
    return store.getWorkRun(id);
  }

  function getRunReadOnly(id) {
    return typeof store.getWorkRunReadOnly === "function"
      ? store.getWorkRunReadOnly(id)
      : store.getWorkRun(id);
  }

  function getWorkRunsVersion() {
    return typeof store.getWorkRunsVersion === "function" ? store.getWorkRunsVersion() : null;
  }

  function listRuns(query = {}) {
    return store.listWorkRuns(query);
  }

  function writableFor(run) {
    if (admissions.has(run.id)) return admissions.get(run.id).writable;
    if (run.source === "watch") return false; // Detached watch threads recover only with a read-only native sandbox.
    const profile = store.getAgentProfile(run.profileId);
    return profile?.permissionPolicy?.sandbox !== "read-only";
  }

  function canonicalWorkspaceFor(run) {
    if (admissions.has(run.id)) return admissions.get(run.id).workspace;
    return canonicalWorkspace(run.workspace);
  }

  function enqueueInitial(input, { status = "queued", resultSummary = null } = {}) {
    assertNoSensitiveFields(input, "WorkRun input");
    if (input && typeof input.idempotencyKey === "string") {
      const existing = store.getWorkRunByIdempotencyKey(input.idempotencyKey);
      if (existing) return existing;
    }
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw workRunError("INVALID_WORK_RUN", "WorkRun input 必须是对象");
    }
    for (const field of ["id", "sourceId", "idempotencyKey", "profileId"]) {
      requireNonEmptyString(input[field], field);
    }
    if (!WORK_RUN_SOURCES.has(input.source)) {
      throw workRunError("INVALID_WORK_RUN", "WorkRun source 无效");
    }
    if (
      input.workspace !== null &&
      input.workspace !== undefined &&
      (typeof input.workspace !== "string" || input.workspace.trim().length === 0)
    ) {
      throw workRunError("INVALID_WORK_RUN", "workspace 必须是非空路径字符串或 null");
    }
    const workspace = canonicalWorkspace(input.workspace ?? null);
    if (!store.getAgentProfile(input.profileId)) {
      throw workRunError("UNKNOWN_AGENT_PROFILE", `AgentProfile 不存在: ${input.profileId}`);
    }
    const existingId = store.getWorkRun(input.id);
    if (existingId) throw workRunError("WORK_RUN_ID_CONFLICT", `WorkRun id 已存在: ${input.id}`);
    if (input.retryOf !== undefined && input.retryOf !== null) {
      requireNonEmptyString(input.retryOf, "retryOf");
      if (!store.getWorkRun(input.retryOf)) {
        throw workRunError("UNKNOWN_RETRY_WORK_RUN", `retryOf WorkRun 不存在: ${input.retryOf}`);
      }
    }
    const unknown = Object.keys(input).filter(
      (key) =>
        ![
          "id",
          "source",
          "sourceId",
          "idempotencyKey",
          "profileId",
          "workspace",
          "retryOf",
        ].includes(key),
    );
    if (unknown.length > 0) {
      throw workRunError("INVALID_WORK_RUN", `WorkRun input 含未知字段: ${unknown.join(", ")}`);
    }
    const saved = store.putWorkRun({
      id: input.id,
      source: input.source,
      sourceId: input.sourceId,
      idempotencyKey: input.idempotencyKey,
      profileId: input.profileId,
      workspace,
      status,
      contextSnapshotId: null,
      runtimeSessionRef: null,
      runtimeTurnRef: null,
      runtimeAttemptRef: null,
      eventSeq: 1,
      waitingRequestId: null,
      startedAt: null,
      finishedAt: status === "queued" ? null : now(),
      resultSummary,
      errorCode: null,
      retryOf: input.retryOf ?? null,
    });
    if (saved.status === "skipped") {
      try {
        options.onSkippedRun?.(saved);
      } catch {}
    }
    notifyChanged(saved);
    return saved;
  }

  function enqueue(input) {
    return enqueueInitial(input);
  }

  function enqueueSkipped(input, resultSummary) {
    const allowed =
      (input?.source === "cron" && resultSummary === "CRON_TARGET_DISABLED") ||
      (input?.source === "kanban" && resultSummary === "KANBAN_TARGET_DISABLED");
    if (!allowed) {
      throw workRunError(
        "INVALID_WORK_RUN",
        "仅允许持久化已停用 Cron/Kanban target 的审计跳过记录",
      );
    }
    return enqueueInitial(input, { status: "skipped", resultSummary });
  }

  function recordArchivedChatCancellation(input) {
    if (input?.source !== "chat" || store.getAgentProfile(input.profileId)?.enabled !== false) {
      throw workRunError("INVALID_WORK_RUN", "归档接收记录必须属于已停用的聊天 Agent");
    }
    return enqueueInitial(input, { status: "canceled" });
  }

  function assertThreadAdmission(candidate) {
    const owned = candidate.runtimeSessionRef ?? candidate.runtimeAttemptRef;
    if (!ACTIVE_WORK_RUN_STATUSES.has(candidate.status) || owned === null) return;
    const conflict = store
      .listWorkRuns({ activeOnly: true })
      .find(
        (run) =>
          run.id !== candidate.id &&
          ACTIVE_WORK_RUN_STATUSES.has(run.status) &&
          sameRuntimeSessionRef(run.runtimeSessionRef ?? run.runtimeAttemptRef, owned),
      );
    if (conflict) {
      throw workRunError(
        "THREAD_ACTIVE_TURN_CONFLICT",
        `Runtime session ${owned.sessionId} 已有 active turn (${conflict.id})`,
      );
    }
  }

  function transition(id, nextStatus, patch = {}, authority = null) {
    const run = store.getWorkRun(id);
    if (!run) throw workRunError("WORK_RUN_NOT_FOUND", `WorkRun 不存在: ${id}`);
    if (!WORK_RUN_STATUS_SET.has(nextStatus)) {
      throw workRunError("INVALID_WORK_RUN_STATUS", `未知 WorkRun status: ${nextStatus}`);
    }
    if (!LEGAL_WORK_RUN_TRANSITIONS[run.status]?.has(nextStatus)) {
      throw workRunError(
        "INVALID_WORK_RUN_TRANSITION",
        `非法 WorkRun 状态迁移: ${run.status} -> ${nextStatus}`,
      );
    }
    if (
      run.status === "starting" &&
      ["waiting_approval", "waiting_input"].includes(nextStatus) &&
      run.runtimeAttemptRef?.dispatchState !== "write_attempted"
    ) {
      throw workRunError("WORK_RUN_REQUEST_UNROUTABLE", "未派发的准备不能请求交互");
    }
    if (
      run.status === "queued" &&
      nextStatus === "starting" &&
      authority !== ADMISSION_TRANSITION
    ) {
      throw workRunError("WORK_RUN_ADMISSION_REQUIRED", "queued -> starting 必须经过 admit 准入");
    }
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw workRunError("INVALID_WORK_RUN_PATCH", "WorkRun patch 必须是对象");
    }
    assertNoSensitiveFields(patch, "WorkRun patch");
    const unknown = Object.keys(patch).filter((key) => !TRANSITION_PATCH_FIELDS.has(key));
    if (unknown.length > 0) {
      throw workRunError(
        "INVALID_WORK_RUN_PATCH",
        `WorkRun patch 含未知字段: ${unknown.join(", ")}`,
      );
    }
    for (const field of Object.keys(patch)) {
      if (["runtimeSessionRef", "runtimeTurnRef"].includes(field)) continue;
      if (
        patch[field] !== null &&
        (typeof patch[field] !== "string" || patch[field].length === 0)
      ) {
        throw workRunError("INVALID_WORK_RUN_PATCH", `${field} 必须是非空字符串或 null`);
      }
    }
    const time = now();
    const terminalTime = run.startedAt === null ? time : Math.max(time, run.startedAt);
    const candidate = {
      ...run,
      ...clone(patch),
      status: nextStatus,
      eventSeq: run.eventSeq + 1,
      startedAt: run.startedAt ?? (ACTIVE_WORK_RUN_STATUSES.has(nextStatus) ? time : null),
      finishedAt: TERMINAL_WORK_RUN_STATUSES.has(nextStatus) ? terminalTime : null,
    };
    if (nextStatus !== "waiting_approval" && nextStatus !== "waiting_input") {
      candidate.waitingRequestId = null;
    }
    assertThreadAdmission(candidate);
    const saved = store.putWorkRun(candidate);
    if (TERMINAL_WORK_RUN_STATUSES.has(nextStatus)) admissions.delete(id);
    notifyChanged(saved);
    return saved;
  }

  function saveAttemptState(run, patch) {
    const candidate = { ...run, ...patch, eventSeq: run.eventSeq + 1 };
    assertThreadAdmission(candidate);
    const saved = store.putWorkRun(candidate);
    notifyChanged(saved);
    return saved;
  }

  // Narrow same-state mutations: preparation cannot publish accepted native
  // references, and a write marker can only move forward for the same identity.
  function prepareAttempt(id, value) {
    const run = store.getWorkRun(id);
    if (
      !run ||
      run.status !== "starting" ||
      run.runtimeSessionRef !== null ||
      run.runtimeTurnRef !== null
    ) {
      throw workRunError("WORK_RUN_BINDING_CONFLICT", "WorkRun 不可准备新回合");
    }
    const { runtime, runtimeProfileId, runtimeAccountId, ...details } = value || {};
    const attempt = runtimeAttemptRef({ runtime, runtimeProfileId, runtimeAccountId }, details);
    if (attempt.dispatchState !== "prepared")
      throw workRunError("WORK_RUN_BINDING_CONFLICT", "准备状态无效");
    if (run.runtimeAttemptRef !== null) {
      if (JSON.stringify(run.runtimeAttemptRef) !== JSON.stringify(attempt)) {
        throw workRunError("WORK_RUN_BINDING_CONFLICT", "准备身份已固定");
      }
      return run;
    }
    return saveAttemptState(run, { runtimeAttemptRef: attempt });
  }

  function markAttemptDispatch(id, value) {
    const run = store.getWorkRun(id);
    const prior = run?.runtimeAttemptRef;
    if (
      !run ||
      !ACTIVE_WORK_RUN_STATUSES.has(run.status) ||
      !prior ||
      !value ||
      Object.keys(value).length !== 5 ||
      ["sessionId", "turnId", "attemptId", "operationId", "fingerprint"].some(
        (key) => value[key] !== prior[key],
      )
    ) {
      throw workRunError("WORK_RUN_BINDING_CONFLICT", "写出身份不匹配");
    }
    if (prior.dispatchState === "write_attempted") return run;
    return saveAttemptState(run, {
      runtimeAttemptRef: { ...prior, dispatchState: "write_attempted" },
    });
  }

  function bindAcceptedAttempt(id, value) {
    const run = store.getWorkRun(id),
      attempt = run?.runtimeAttemptRef;
    if (
      !run ||
      !ACTIVE_WORK_RUN_STATUSES.has(run.status) ||
      !attempt ||
      attempt.dispatchState !== "write_attempted" ||
      !value ||
      Object.keys(value).length !== 3 ||
      value.attemptId !== attempt.attemptId ||
      value.sessionId !== attempt.sessionId ||
      value.turnId !== attempt.turnId
    ) {
      throw workRunError("WORK_RUN_BINDING_CONFLICT", "远端接受证据不匹配准备身份");
    }
    const binding = {
      runtime: attempt.runtime,
      runtimeProfileId: attempt.runtimeProfileId,
      runtimeAccountId: attempt.runtimeAccountId,
    };
    const session = runtimeSessionRef(binding, value.sessionId),
      turn = runtimeTurnRef(binding, value.sessionId, value.turnId);
    if (run.runtimeTurnRef !== null) {
      if (
        JSON.stringify(run.runtimeSessionRef) !== JSON.stringify(session) ||
        JSON.stringify(run.runtimeTurnRef) !== JSON.stringify(turn)
      )
        throw workRunError("WORK_RUN_BINDING_CONFLICT", "远端引用已固定");
      return run;
    }
    return saveAttemptState(run, {
      runtimeSessionRef: session,
      runtimeTurnRef: turn,
      status: run.status === "starting" ? "running" : run.status,
    });
  }

  function busyResult(run, reason, onBusy) {
    if (onBusy === "reject") throw workRunError(reason, `WorkRun 准入被拒绝: ${reason}`);
    return { disposition: "queued", reason, run };
  }

  function admit(id, admissionOptions = {}, persistSnapshot) {
    const run = store.getWorkRun(id);
    if (!run) throw workRunError("WORK_RUN_NOT_FOUND", `WorkRun 不存在: ${id}`);
    if (run.status !== "queued") {
      throw workRunError("WORK_RUN_NOT_QUEUED", `只有 queued WorkRun 可以准入: ${id}`);
    }
    const onBusy = admissionOptions.onBusy ?? "queue";
    if (onBusy !== "queue" && onBusy !== "reject") {
      throw workRunError("INVALID_ADMISSION_POLICY", "onBusy 必须是 queue 或 reject");
    }
    const writable = admissionOptions.writable !== false;
    const capacity = checkCapacity(run, writable, onBusy);
    if (capacity.disposition) return capacity;
    const { workspace } = capacity;
    const contextSnapshotId = admissionOptions.contextSnapshotId ?? null;
    if (
      contextSnapshotId !== null &&
      (typeof contextSnapshotId !== "string" || !/^ctx-[a-f0-9]{64}$/u.test(contextSnapshotId))
    ) {
      throw workRunError("INVALID_CONTEXT_SNAPSHOT", "contextSnapshotId 无效");
    }
    // No yield between final capacity checks, durable snapshot and starting.
    // A queued or canceled attempt must never publish its provisional input.
    if (persistSnapshot && (!contextSnapshotId || persistSnapshot() !== contextSnapshotId)) {
      throw workRunError("INVALID_CONTEXT_SNAPSHOT", "准入快照标识不匹配");
    }
    const started = transition(run.id, "starting", { contextSnapshotId }, ADMISSION_TRANSITION);
    // workspace 与 writable 均以准入时视图固定；active 期间 symlink 改指不能改变锁语义。
    admissions.set(run.id, { writable, workspace });
    return { disposition: "started", reason: null, run: started };
  }

  function checkCapacity(run, writable, onBusy) {
    const profile = store.getAgentProfile(run.profileId);
    if (!profile || !profile.enabled) {
      throw workRunError("AGENT_PROFILE_DISABLED", `AgentProfile 不可用: ${run.profileId}`);
    }
    const active = store
      .listWorkRuns({ activeOnly: true })
      .filter(
        (candidate) => candidate.id !== run.id && ACTIVE_WORK_RUN_STATUSES.has(candidate.status),
      );
    active.push(...deferredWrites.values());
    const policy = EXECUTION_LIMITS.resolveAdmissionPolicy(getNativeRuntimeConfig());
    if (policy.enabled && active.length >= policy.maxActive) {
      return busyResult(run, "GLOBAL_CAPACITY", onBusy);
    }
    const workspace = canonicalWorkspace(run.workspace);
    if (writable && workspace) {
      const workspaceConflict = active.find(
        (candidate) => writableFor(candidate) && canonicalWorkspaceFor(candidate) === workspace,
      );
      if (workspaceConflict) return busyResult(run, "WORKSPACE_WRITE_BUSY", onBusy);
    }
    const profileActive = active.filter((candidate) => candidate.profileId === run.profileId);
    const inherited = policy.enabled ? policy.maxActive : EXECUTION_LIMITS.profile;
    if (profileActive.length >= (profile.concurrency.maxActive ?? inherited)) {
      return busyResult(run, "PROFILE_ACTIVE_LIMIT", onBusy);
    }
    if (writable) {
      const profileWrites = profileActive.filter(writableFor).length;
      if (profileWrites >= (profile.concurrency.maxWorkspaceWrites ?? inherited)) {
        return busyResult(run, "PROFILE_WORKSPACE_WRITE_LIMIT", onBusy);
      }
    }
    // Synchronous admission + durable starting transition form one Service
    // transaction. Waiting for approval/input still occupies execution capacity.
    // Profile.backendId is immutable in ProductStore. Count that durable product
    // identity, not the runtime (two backends may use the same CLI) or a process.
    const backendActive = active.filter(
      (candidate) => store.getAgentProfile(candidate.profileId)?.backendId === profile.backendId,
    );
    // The legacy task lane can be occupied by a pending approval. A separate
    // read-only review lane lets SparkNotes inspect it without answering it.
    // Account, global and profile limits above still apply to both lanes.
    const backgroundActive = backendActive.filter(
      (candidate) =>
        candidate.source !== "chat" &&
        (run.source === "proactive"
          ? candidate.source === "proactive"
          : candidate.source !== "proactive"),
    );
    if (
      !policy.enabled &&
      run.source !== "chat" &&
      backgroundActive.length >=
        (run.source === "proactive" ? 1 : EXECUTION_LIMITS.backendBackground)
    ) {
      return busyResult(run, "BACKEND_BACKGROUND_ACTIVE_LIMIT", onBusy);
    }
    if (!policy.enabled && backendActive.length >= EXECUTION_LIMITS.backend) {
      return busyResult(run, "BACKEND_ACTIVE_LIMIT", onBusy);
    }
    return { workspace };
  }

  function admitDeferredWrite(id, previousId) {
    const previous = store.getWorkRun(previousId);
    if (
      previous?.source !== "chat" ||
      previous.status !== "completed" ||
      !previous.workspace ||
      typeof id !== "string" ||
      !/^deferred-write-[a-f0-9-]{36}$/u.test(id) ||
      store.getWorkRun(id) ||
      deferredWrites.has(id)
    )
      throw workRunError("INVALID_WORK_RUN", "审批来源无效");
    const attempt = {
      id,
      profileId: previous.profileId,
      workspace: previous.workspace,
      source: previous.source,
    };
    const { workspace } = checkCapacity(attempt, true, "reject");
    if (workspace !== previous.workspace) throw workspaceResolutionError();
    admissions.set(id, { writable: true, workspace });
    deferredWrites.set(id, attempt);
    return Object.freeze({
      assertCurrent() {
        if (deferredWrites.get(id) !== attempt)
          throw workRunError("INVALID_WORK_RUN", "审批准入已失效");
      },
      release() {
        if (deferredWrites.get(id) !== attempt) return;
        admissions.delete(id);
        deferredWrites.delete(id);
      },
    });
  }

  function recoverActiveRunAfterServiceRestart(id) {
    const recovered = store.recoverActiveRunAfterServiceRestart(id);
    admissions.delete(id);
    notifyChanged(recovered);
    return recovered;
  }

  // This is intentionally separate from transition(): callers must prove the
  // turn was never dispatched or explicitly rejected without execution. Native
  // acceptance/ownership can never be cleared through this path.
  function requeueBeforeDispatch(id) {
    const run = store.getWorkRun(id);
    if (
      !run ||
      run.status !== "starting" ||
      run.runtimeSessionRef !== null ||
      run.runtimeTurnRef !== null ||
      run.waitingRequestId !== null ||
      (run.runtimeAttemptRef !== null && run.runtimeAttemptRef.dispatchState !== "prepared")
    ) {
      throw workRunError("WORK_RUN_REQUEUE_UNSAFE", "已派发的 WorkRun 不能重新排队");
    }
    const saved = store.putWorkRun({
      ...run,
      status: "queued",
      startedAt: null,
      runtimeAttemptRef: null,
      eventSeq: run.eventSeq + 1,
    });
    admissions.delete(id);
    notifyChanged(saved);
    return saved;
  }

  return Object.freeze({
    admit,
    admitDeferredWrite,
    supportsStagedSnapshots: true,
    enqueue,
    enqueueSkipped,
    recordArchivedChatCancellation,
    getRun,
    getRunReadOnly,
    getWorkRunsVersion,
    listRuns,
    subscribeChanges,
    recoverActiveRunAfterServiceRestart,
    requeueBeforeDispatch,
    prepareAttempt,
    markAttemptDispatch,
    bindAcceptedAttempt,
    transition,
  });
}

module.exports = {
  ACTIVE_WORK_RUN_STATUSES,
  LEGAL_WORK_RUN_TRANSITIONS,
  TERMINAL_WORK_RUN_STATUSES,
  WORK_RUN_STATUSES,
  canonicalWorkspace,
  createWorkDispatcher,
};
