const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const {
  atomicWritePrivateFile,
  preparePrivateParent,
  readPrivateFile,
  recoverInterruptedPrivateFile,
  statIfExists,
} = require("./private-file");
const { acquirePrivateWriterLease } = require("./private-writer-lease");
const { serviceError } = require("./security");
const {
  agentWorkspaceRoot,
  ensureAgentWorkspace,
  managedChatWorkspace,
  isMainCreation,
  wasChatWorkspaceMigrated,
} = require("./chat-workspace");
const { validModelSettings } = require("./chat-model-settings");

const CHAT_SESSION_STORE_VERSION = 8;
const MAX_RETIRED_RUNTIME_SESSIONS = 4096;
const RUNTIME_SWITCH_FIELDS = [
  "sessionKey",
  "revision",
  "fromBindingId",
  "fromRuntimeSessionId",
  "toBindingId",
  "switchedAt",
  "audited",
];
const MAX_CHAT_SESSION_STORE_BYTES = 16 * 1024 * 1024;
// Transcript/Chat 管理面需要覆盖至少 5k 个持久会话；保留 2 的幂次硬上限，
// 同时继续受 16 MiB 容器字节门禁约束，避免把容量提升变成无界状态。
const MAX_CHAT_SESSIONS = 8192;
const MAX_ACTIVE_CREATE_OPERATIONS = MAX_CHAT_SESSIONS;
const MAX_DELETED_CREATE_OPERATIONS = 4096;
const MAX_TERMINAL_BINDING_OPERATIONS = 4096;
const MAX_COMPLETED_REMOTE_OPERATIONS = 256;
const MAX_CRON_SESSION_BINDINGS = 65_536;
const IDEMPOTENCY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_OPERATION_FUTURE_SKEW_MS = 5 * 60 * 1000;
const PRE_HANDOFF_SESSION_FIELDS = Object.freeze([
  "id",
  "sessionKey",
  "profileId",
  "runtimeSessionId",
  "workspace",
  "title",
  "modelOverride",
  "permissionMode",
  "status",
  "createdAt",
  "updatedAt",
]);
const SESSION_FIELDS = Object.freeze([
  ...PRE_HANDOFF_SESSION_FIELDS,
  "runtimeBindingId",
  "retiredRuntimeSessions",
  "revision",
]);
const SESSION_STATUSES = new Set(["draft", "binding", "ready", "archived", "delete_pending"]);
const INHERITED_MODEL_SETTINGS = Object.freeze({ thinkingLevel: null, serviceTier: null });
// Optional per-session model source: "@chatgpt" or a source provider id
// (codex-session-provider). Absent means the Profile default source.
const MODEL_PROVIDER_SELECTION = /^(?:@chatgpt|[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/u;
// The source the current native session was created on, recorded with that
// session's id so that a stale record (after any renewal) is simply ignored.
function validRuntimeModelSource(value) {
  return (
    exactObject(value, ["runtimeSessionId", "source"]) &&
    validNullableText(value.runtimeSessionId, 512) &&
    value.runtimeSessionId !== null &&
    validModelProviderSelection(value.source)
  );
}
function validModelProviderSelection(value) {
  return typeof value === "string" && MODEL_PROVIDER_SELECTION.test(value);
}
function withModelProvider(value, selection) {
  const { modelProviderRef: _previous, ...rest } = value;
  return selection === undefined || selection === null
    ? rest
    : { ...rest, modelProviderRef: selection };
}
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const BINDING_FIELDS = Object.freeze([
  "operationId",
  "sessionKey",
  "threadSource",
  "state",
  "runtimeSessionId",
  "createdAt",
  "updatedAt",
  "finishedAt",
]);
const REMOTE_OPERATION_FIELDS = Object.freeze([
  "operationId",
  "sessionKey",
  "kind",
  "title",
  "state",
  "createdAt",
  "updatedAt",
  "finishedAt",
]);
const CREATE_OPERATION_FIELDS = Object.freeze([
  "operationId",
  "profileId",
  "workspace",
  "sessionKey",
  "state",
  "createdAt",
  "finishedAt",
]);

function chatSessionError(code, message) {
  return serviceError(code, message);
}

function exactObject(value, fields) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function clone(value) {
  if (value === null || value === undefined) return value;
  return structuredClone(value);
}

function validOpaqueId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)
  );
}

function validBindingOperationId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 64 &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value)
  );
}

function threadSourceFor(sessionKey, operationId) {
  return `shoggoth:${sessionKey}:${operationId}`;
}

function validNullableText(value, maxLength) {
  return (
    value === null ||
    (typeof value === "string" &&
      value.length > 0 &&
      value.length <= maxLength &&
      !value.includes("\0"))
  );
}

function normalizeSession(input, corrupt = false) {
  const fail = () => {
    throw chatSessionError(
      corrupt ? "CHAT_SESSION_STORE_CORRUPT" : "CHAT_SESSION_INVALID",
      "ChatSession 数据无效",
    );
  };
  let fields = SESSION_FIELDS;
  const hasSettings = Object.hasOwn(input || {}, "modelSettings");
  if (hasSettings) fields = [...fields, "modelSettings"];
  const hasNext = Object.hasOwn(input || {}, "nextRuntimeSelection");
  if (hasNext) fields = [...fields, "nextRuntimeSelection"];
  const hasProvider = Object.hasOwn(input || {}, "modelProviderRef");
  if (hasProvider) fields = [...fields, "modelProviderRef"];
  if (hasProvider && !validModelProviderSelection(input.modelProviderRef)) fail();
  const hasSource = Object.hasOwn(input || {}, "runtimeModelSource");
  if (hasSource) fields = [...fields, "runtimeModelSource"];
  if (hasSource && !validRuntimeModelSource(input.runtimeModelSource)) fail();
  const next = input?.nextRuntimeSelection;
  const nextHasProvider = hasNext && Object.hasOwn(next || {}, "modelProviderRef");
  if (nextHasProvider && !validModelProviderSelection(next.modelProviderRef)) fail();
  if (
    hasNext &&
    (!exactObject(next, [
      "bindingId",
      "model",
      "permissionMode",
      "modelSettings",
      ...(nextHasProvider ? ["modelProviderRef"] : []),
    ]) ||
      !UUID_PATTERN.test(next.bindingId) ||
      !validNullableText(next.model, 512) ||
      next.model === null ||
      !validNullableText(next.permissionMode, 64) ||
      !validModelSettings(next.modelSettings))
  )
    fail();
  const runtimeSessionId = input?.runtimeSessionId;
  if (
    !exactObject(input, fields) ||
    (hasSettings && !validModelSettings(input.modelSettings)) ||
    !UUID_PATTERN.test(input.id) ||
    !UUID_PATTERN.test(input.sessionKey) ||
    !validOpaqueId(input.profileId) ||
    !validNullableText(runtimeSessionId, 512) ||
    !validNullableText(input.workspace, 4096) ||
    !validNullableText(input.title, 512) ||
    !validNullableText(input.modelOverride, 512) ||
    !validNullableText(input.permissionMode, 64) ||
    !SESSION_STATUSES.has(input.status) ||
    !Number.isSafeInteger(input.createdAt) ||
    input.createdAt < 0 ||
    !Number.isSafeInteger(input.updatedAt) ||
    input.updatedAt < input.createdAt
  )
    fail();
  if (
    !(input.runtimeBindingId === null || validOpaqueId(input.runtimeBindingId)) ||
    !Number.isSafeInteger(input.revision) ||
    input.revision < 1 ||
    !Array.isArray(input.retiredRuntimeSessions) ||
    input.retiredRuntimeSessions.length > MAX_RETIRED_RUNTIME_SESSIONS ||
    input.retiredRuntimeSessions.some(
      (entry) =>
        !exactObject(entry, [
          "bindingId",
          "runtime",
          "runtimeAccountId",
          "runtimeSessionId",
          "retiredAt",
        ]) ||
        !validOpaqueId(entry.bindingId) ||
        !validOpaqueId(entry.runtime) ||
        !validOpaqueId(entry.runtimeAccountId) ||
        !validNullableText(entry.runtimeSessionId, 512) ||
        entry.runtimeSessionId === null ||
        !Number.isSafeInteger(entry.retiredAt) ||
        entry.retiredAt < 0,
    )
  )
    fail();
  return Object.fromEntries(fields.map((field) => [field, input[field]]));
}

function normalizeBindingOperation(input, corrupt = false) {
  const code = corrupt ? "CHAT_SESSION_STORE_CORRUPT" : "CHAT_BINDING_INVALID";
  const fields = BINDING_FIELDS;
  const runtimeSessionId = input?.runtimeSessionId;
  if (
    !exactObject(input, fields) ||
    !validBindingOperationId(input.operationId) ||
    !UUID_PATTERN.test(input.sessionKey) ||
    !["pending", "bound"].includes(input.state) ||
    input.threadSource !== threadSourceFor(input.sessionKey, input.operationId) ||
    input.threadSource.length > 112 ||
    !validNullableText(runtimeSessionId, 512) ||
    (input.state === "pending" && runtimeSessionId !== null) ||
    (input.state === "bound" && runtimeSessionId === null) ||
    !Number.isSafeInteger(input.createdAt) ||
    input.createdAt < 0 ||
    !Number.isSafeInteger(input.updatedAt) ||
    input.updatedAt < input.createdAt ||
    (input.state === "pending" && input.finishedAt !== null) ||
    (input.state === "bound" &&
      (!Number.isSafeInteger(input.finishedAt) ||
        input.finishedAt < input.createdAt ||
        input.updatedAt < input.finishedAt))
  ) {
    throw chatSessionError(code, "ChatSession binding 数据无效");
  }
  return Object.fromEntries(
    BINDING_FIELDS.map((field) => [
      field,
      field === "runtimeSessionId" ? runtimeSessionId : input[field],
    ]),
  );
}

function normalizeRemoteOperation(input, corrupt = false) {
  const code = corrupt ? "CHAT_SESSION_STORE_CORRUPT" : "CHAT_REMOTE_OPERATION_INVALID";
  if (
    !exactObject(input, REMOTE_OPERATION_FIELDS) ||
    !validOpaqueId(input.operationId) ||
    !UUID_PATTERN.test(input.sessionKey) ||
    !["rename", "archive", "delete"].includes(input.kind) ||
    !["pending", "completed"].includes(input.state) ||
    (input.kind === "rename" ? !validNullableText(input.title, 512) : input.title !== null) ||
    !Number.isSafeInteger(input.createdAt) ||
    input.createdAt < 0 ||
    !Number.isSafeInteger(input.updatedAt) ||
    input.updatedAt < input.createdAt ||
    (input.state === "pending" && input.finishedAt !== null) ||
    (input.state === "completed" &&
      (!Number.isSafeInteger(input.finishedAt) ||
        input.finishedAt < input.createdAt ||
        input.updatedAt < input.finishedAt))
  ) {
    throw chatSessionError(code, "ChatSession remote operation 数据无效");
  }
  return Object.fromEntries(REMOTE_OPERATION_FIELDS.map((field) => [field, input[field]]));
}

function normalizeCreateOperation(input, corrupt = false) {
  const code = corrupt ? "CHAT_SESSION_STORE_CORRUPT" : "CHAT_SESSION_INVALID";
  if (
    !exactObject(input, CREATE_OPERATION_FIELDS) ||
    !validOpaqueId(input.operationId) ||
    !validOpaqueId(input.profileId) ||
    !validNullableText(input.workspace, 4096) ||
    !UUID_PATTERN.test(input.sessionKey) ||
    !["active", "deleted"].includes(input.state) ||
    !Number.isSafeInteger(input.createdAt) ||
    input.createdAt < 0 ||
    (input.state === "active" && input.finishedAt !== null) ||
    (input.state === "deleted" &&
      (!Number.isSafeInteger(input.finishedAt) || input.finishedAt < input.createdAt))
  ) {
    throw chatSessionError(code, "ChatSession create operation 数据无效");
  }
  return Object.fromEntries(CREATE_OPERATION_FIELDS.map((field) => [field, input[field]]));
}

function sessionNamespace(session, getProfileBinding) {
  if (session.runtimeBindingId === null) return "unbound";
  if (!getProfileBinding) return `binding:${session.runtimeBindingId}`;
  const binding = getProfileBinding(session.profileId, session.runtimeBindingId);
  if (
    !binding ||
    binding.id !== session.runtimeBindingId ||
    binding.profileId !== session.profileId
  ) {
    throw chatSessionError("CHAT_RUNTIME_BINDING_UNAVAILABLE", "会话 Runtime Binding 无法解析");
  }
  return JSON.stringify([binding.runtime, binding.runtimeAccountId]);
}
function validateContainer(value, { getProfileBinding = null, paths } = {}) {
  if (
    !exactObject(value, [
      "version",
      "revision",
      "idempotencyFloorMs",
      "sessions",
      "createOperations",
      "bindingOperations",
      "remoteOperations",
      "cronRuns",
      "runtimeSwitches",
    ]) ||
    value.version !== CHAT_SESSION_STORE_VERSION ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !Number.isSafeInteger(value.idempotencyFloorMs) ||
    value.idempotencyFloorMs < 0 ||
    !value.sessions ||
    typeof value.sessions !== "object" ||
    Array.isArray(value.sessions) ||
    Object.getPrototypeOf(value.sessions) !== Object.prototype ||
    Object.keys(value.sessions).length > MAX_CHAT_SESSIONS ||
    !value.createOperations ||
    typeof value.createOperations !== "object" ||
    Array.isArray(value.createOperations) ||
    Object.getPrototypeOf(value.createOperations) !== Object.prototype ||
    Object.keys(value.createOperations).length >
      MAX_ACTIVE_CREATE_OPERATIONS + MAX_DELETED_CREATE_OPERATIONS ||
    !value.bindingOperations ||
    typeof value.bindingOperations !== "object" ||
    Array.isArray(value.bindingOperations) ||
    Object.getPrototypeOf(value.bindingOperations) !== Object.prototype ||
    Object.keys(value.bindingOperations).length >
      MAX_CHAT_SESSIONS + MAX_TERMINAL_BINDING_OPERATIONS ||
    !value.remoteOperations ||
    typeof value.remoteOperations !== "object" ||
    Array.isArray(value.remoteOperations) ||
    Object.getPrototypeOf(value.remoteOperations) !== Object.prototype ||
    Object.keys(value.remoteOperations).length > MAX_CHAT_SESSIONS + MAX_COMPLETED_REMOTE_OPERATIONS
  ) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 容器损坏");
  }
  const sessions = {};
  const ids = new Set();
  const threadIds = new Set();
  for (const [sessionKey, raw] of Object.entries(value.sessions)) {
    const session = normalizeSession(raw, true, value.version);
    const namespace = sessionNamespace(session, getProfileBinding);
    const runtimeKey = `${namespace}\0${session.runtimeSessionId}`;
    const retiredKeys = session.retiredRuntimeSessions.map(
      (entry) =>
        `${JSON.stringify([entry.runtime, entry.runtimeAccountId])}\0${entry.runtimeSessionId}`,
    );
    if (
      new Set(retiredKeys).size !== retiredKeys.length ||
      (session.runtimeSessionId !== null && retiredKeys.includes(runtimeKey))
    ) {
      throw chatSessionError(
        "CHAT_SESSION_STORE_CORRUPT",
        "retired Runtime session 不得重新成为当前会话",
      );
    }
    if (
      session.sessionKey !== sessionKey ||
      ids.has(session.id) ||
      (session.runtimeSessionId !== null && threadIds.has(runtimeKey))
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 容器损坏");
    }
    ids.add(session.id);
    if (session.runtimeSessionId !== null) threadIds.add(runtimeKey);
    sessions[sessionKey] = session;
  }
  const createOperations = {};
  let activeCreateCount = 0;
  let deletedCreateCount = 0;
  const sessionCreateKeys = new Set();
  const companionKeys = new Set();
  const operationIds = new Set();
  for (const [operationId, raw] of Object.entries(value.createOperations)) {
    const operation = normalizeCreateOperation(raw, true);
    const session = sessions[operation.sessionKey];
    if (
      operation.operationId !== operationId ||
      operationIds.has(operationId) ||
      sessionCreateKeys.has(operation.sessionKey) ||
      (operation.state === "active" &&
        (!session ||
          session.profileId !== operation.profileId ||
          (session.workspace !== operation.workspace &&
            !wasChatWorkspaceMigrated(paths, session, operation)))) ||
      (operation.state === "deleted" && session)
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 容器损坏");
    }
    operationIds.add(operationId);
    sessionCreateKeys.add(operation.sessionKey);
    if (operationId.startsWith("screen-companion-")) companionKeys.add(operation.sessionKey);
    if (operation.state === "active") activeCreateCount += 1;
    else deletedCreateCount += 1;
    createOperations[operationId] = operation;
  }
  if (
    activeCreateCount > MAX_ACTIVE_CREATE_OPERATIONS ||
    deletedCreateCount > MAX_DELETED_CREATE_OPERATIONS
  ) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession create operation 容量无效");
  }
  if (Object.keys(sessions).some((sessionKey) => !sessionCreateKeys.has(sessionKey))) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 缺少 create operation");
  }
  const bindingOperations = {};
  let pendingBindingCount = 0;
  let boundBindingCount = 0;
  for (const [sessionKey, raw] of Object.entries(value.bindingOperations)) {
    const operation = normalizeBindingOperation(raw, true, value.version);
    const session = sessions[sessionKey];
    const detachedSession =
      operation.state === "bound" &&
      session?.runtimeSessionId === null &&
      ["ready", "archived", "delete_pending"].includes(session.status);
    if (
      operation.sessionKey !== sessionKey ||
      operationIds.has(operation.operationId) ||
      (operation.state === "pending" && (!session || session.status !== "binding")) ||
      (operation.state === "bound" &&
        session &&
        !detachedSession &&
        (session.runtimeSessionId !== operation.runtimeSessionId || session.status === "binding"))
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 容器损坏");
    }
    operationIds.add(operation.operationId);
    if (operation.state === "pending") pendingBindingCount += 1;
    else boundBindingCount += 1;
    bindingOperations[sessionKey] = operation;
  }
  if (
    pendingBindingCount > MAX_CHAT_SESSIONS ||
    boundBindingCount > MAX_TERMINAL_BINDING_OPERATIONS
  ) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession binding operation 容量无效");
  }
  for (const [sessionKey, session] of Object.entries(sessions)) {
    const binding = bindingOperations[sessionKey] || null;
    const draftInvariant =
      session.status === "draft" && session.runtimeSessionId === null && binding === null;
    const bindingInvariant =
      session.status === "binding" &&
      session.runtimeSessionId === null &&
      binding?.state === "pending";
    const boundInvariant =
      ["ready", "archived", "delete_pending"].includes(session.status) &&
      session.runtimeSessionId !== null &&
      binding?.state === "bound" &&
      binding.runtimeSessionId === session.runtimeSessionId;
    // A runtime switch detaches its session while preserving the prior binding
    // receipt until continuation commits the replacement.
    const detachedInvariant =
      ["ready", "archived", "delete_pending"].includes(session.status) &&
      session.runtimeSessionId === null &&
      binding?.state === "bound";
    const closedCompanion =
      companionKeys.has(sessionKey) &&
      ["archived", "delete_pending"].includes(session.status) &&
      session.runtimeSessionId === null &&
      binding === null;
    if (
      !draftInvariant &&
      !bindingInvariant &&
      !boundInvariant &&
      !detachedInvariant &&
      !closedCompanion
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession binding 反向不变量无效");
    }
  }
  const remoteOperations = {};
  let pendingRemoteCount = 0;
  let completedRemoteCount = 0;
  for (const [operationId, raw] of Object.entries(value.remoteOperations)) {
    const operation = normalizeRemoteOperation(raw, true);
    const session = sessions[operation.sessionKey];
    if (
      operation.operationId !== operationId ||
      operationIds.has(operationId) ||
      (operation.state === "pending" && !session) ||
      (operation.state === "pending" &&
        operation.kind === "rename" &&
        session.title !== operation.title) ||
      (operation.state === "pending" &&
        operation.kind === "archive" &&
        session.status !== "archived") ||
      (operation.state === "pending" &&
        operation.kind === "delete" &&
        session.status !== "delete_pending") ||
      (operation.state === "pending" && !session)
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 容器损坏");
    }
    operationIds.add(operationId);
    if (operation.state === "pending") pendingRemoteCount += 1;
    else completedRemoteCount += 1;
    remoteOperations[operationId] = operation;
  }
  if (
    pendingRemoteCount > MAX_CHAT_SESSIONS ||
    completedRemoteCount > MAX_COMPLETED_REMOTE_OPERATIONS
  ) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession remote operation 容量无效");
  }
  const cronRuns = value.cronRuns ?? {};
  if (
    !cronRuns ||
    typeof cronRuns !== "object" ||
    Array.isArray(cronRuns) ||
    Object.getPrototypeOf(cronRuns) !== Object.prototype ||
    Object.keys(cronRuns).length > MAX_CRON_SESSION_BINDINGS
  ) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "Cron session bindings 无效");
  }
  const cronOwners = new Map();
  for (const [runId, binding] of Object.entries(cronRuns)) {
    const session = sessions[binding?.sessionKey];
    if (
      !exactObject(binding, [
        "runId",
        "jobId",
        "profileId",
        "workspace",
        "sessionKey",
        "threadSource",
      ]) ||
      binding.runId !== runId ||
      !validOpaqueId(runId) ||
      !validOpaqueId(binding.jobId) ||
      !validOpaqueId(binding.profileId) ||
      !UUID_PATTERN.test(binding.sessionKey) ||
      !validNullableText(binding.workspace, 4096) ||
      !validNullableText(binding.threadSource, 512) ||
      (session &&
        (session.profileId !== binding.profileId || session.workspace !== binding.workspace)) ||
      (cronOwners.has(binding.sessionKey) && cronOwners.get(binding.sessionKey) !== binding.jobId)
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "Cron session ownership 无效");
    }
    cronOwners.set(binding.sessionKey, binding.jobId);
  }
  const runtimeSwitches = value.runtimeSwitches || {};
  if (
    !runtimeSwitches ||
    typeof runtimeSwitches !== "object" ||
    Array.isArray(runtimeSwitches) ||
    Object.getPrototypeOf(runtimeSwitches) !== Object.prototype ||
    Object.keys(runtimeSwitches).length > MAX_CHAT_SESSIONS
  ) {
    throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "Runtime switch outbox 无效");
  }
  for (const [key, receipt] of Object.entries(runtimeSwitches)) {
    if (
      !exactObject(receipt, RUNTIME_SWITCH_FIELDS) ||
      key !== receipt.sessionKey ||
      !UUID_PATTERN.test(key) ||
      !Number.isSafeInteger(receipt.revision) ||
      receipt.revision < 2 ||
      !(receipt.fromBindingId === null || validOpaqueId(receipt.fromBindingId)) ||
      !validNullableText(receipt.fromRuntimeSessionId, 512) ||
      !validOpaqueId(receipt.toBindingId) ||
      !Number.isSafeInteger(receipt.switchedAt) ||
      receipt.switchedAt < 0 ||
      typeof receipt.audited !== "boolean" ||
      (!receipt.audited && (!sessions[key] || sessions[key].revision < receipt.revision))
    ) {
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "Runtime switch outbox 无效");
    }
  }
  return {
    version: CHAT_SESSION_STORE_VERSION,
    runtimeSwitches: structuredClone(runtimeSwitches),
    revision: value.revision,
    idempotencyFloorMs: value.idempotencyFloorMs,
    sessions,
    createOperations,
    bindingOperations,
    remoteOperations,
    cronRuns: structuredClone(cronRuns),
  };
}

class ChatSessionStore {
  // Every write installs a new sessions object, so its identity versions this index.
  #sessionIndex = null;
  #authorityRevisions = new Map();

  constructor(options = {}) {
    if (!options.paths?.stateDir || !options.paths?.trustedRoot) {
      throw chatSessionError("CHAT_SESSION_PATHS_REQUIRED", "ChatSessionStore 需要 Service paths");
    }
    this.paths = options.paths;
    this.filePath = path.join(this.paths.stateDir, "chat-sessions.json");
    this.fs = options.fs || fs;
    this.atomicWrite = options.atomicWrite || atomicWritePrivateFile;
    this.now = options.now || Date.now;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.getProfileBinding = options.getProfileBinding || null;
    this.onSessionEvent = options.onSessionEvent || null;
    this.changeSubscriptions = new Set();
    this.changeGeneration = 0;
    this.acquireWriterLease = options.acquireWriterLease || acquirePrivateWriterLease;
    this.writerLease = null;
    this.cleanupPending = false;
    this.maxCompletedRemoteOperations =
      options.maxCompletedRemoteOperations ?? MAX_COMPLETED_REMOTE_OPERATIONS;
    this.maxDeletedCreateOperations =
      options.maxDeletedCreateOperations ?? MAX_DELETED_CREATE_OPERATIONS;
    this.maxTerminalBindingOperations =
      options.maxTerminalBindingOperations ?? MAX_TERMINAL_BINDING_OPERATIONS;
    if (
      !Number.isSafeInteger(this.maxCompletedRemoteOperations) ||
      this.maxCompletedRemoteOperations <= 0 ||
      this.maxCompletedRemoteOperations > MAX_COMPLETED_REMOTE_OPERATIONS
    ) {
      throw chatSessionError("CHAT_SESSION_CAPACITY_INVALID", "remote operation 容量配置无效");
    }
    if (
      !Number.isSafeInteger(this.maxDeletedCreateOperations) ||
      this.maxDeletedCreateOperations <= 0 ||
      this.maxDeletedCreateOperations > MAX_DELETED_CREATE_OPERATIONS
    ) {
      throw chatSessionError(
        "CHAT_SESSION_CAPACITY_INVALID",
        "deleted create operation 容量配置无效",
      );
    }
    if (
      !Number.isSafeInteger(this.maxTerminalBindingOperations) ||
      this.maxTerminalBindingOperations <= 0 ||
      this.maxTerminalBindingOperations > MAX_TERMINAL_BINDING_OPERATIONS
    ) {
      throw chatSessionError(
        "CHAT_SESSION_CAPACITY_INVALID",
        "terminal binding operation 容量配置无效",
      );
    }
    this.readOnly = options.readOnly === true;
    this.opened = false;
    this.commitUncertain = false;
    this.container = this.#emptyContainer();
    this.cronOriginIndex = null;
  }

  openReadOnly() {
    if (!this.readOnly)
      throw chatSessionError("CHAT_SESSION_READ_ONLY_REQUIRED", "只读打开必须显式声明");
    if (this.opened) return this;
    // Use the original private parser; never acquire a writer lease, recover a
    // transaction, expire receipts or refresh the durable session window.
    const stat = statIfExists(this.fs, this.filePath);
    if (!stat) throw chatSessionError("CHAT_SESSION_SOURCE_MISSING", "只读会话权威缺失");
    this.container = this.#parse(
      readPrivateFile(this.filePath, {
        fs: this.fs,
        maxBytes: MAX_CHAT_SESSION_STORE_BYTES,
      }),
    );
    this.commitUncertain = false;
    this.opened = true;
    return this;
  }

  open() {
    if (this.readOnly) return this.openReadOnly();
    if (this.opened) return this;
    this.changeGeneration += 1;
    preparePrivateParent(this.filePath, this.paths.trustedRoot, this.fs);
    const lease = this.acquireWriterLease({
      lockPath: path.join(this.paths.stateDir, "chat-sessions.writer.lock"),
      trustedRoot: this.paths.trustedRoot,
      fs: this.fs,
    });
    try {
      const recovery = recoverInterruptedPrivateFile(this.filePath, {
        fs: this.fs,
        trustedRoot: this.paths.trustedRoot,
      });
      const stat = statIfExists(this.fs, this.filePath);
      this.container = stat
        ? this.#parse(
            readPrivateFile(this.filePath, {
              fs: this.fs,
              maxBytes: MAX_CHAT_SESSION_STORE_BYTES,
            }),
          )
        : this.#emptyContainer();
      this.commitUncertain = recovery === "uncertain";
      if (!this.commitUncertain) this.#refreshWindow(this.#currentTime(), Boolean(stat));
      this.writerLease = lease;
      this.cleanupPending = false;
      this.opened = true;
      return this;
    } catch (openError) {
      try {
        lease.release();
      } catch (releaseError) {
        this.writerLease = lease;
        this.cleanupPending = true;
        this.opened = false;
        const cleanupError = chatSessionError(
          "LEASE_RELEASE_FAILED",
          "ChatSessionStore open 失败后的 writer lease 清理失败",
        );
        cleanupError.cause = releaseError;
        throw new AggregateError(
          [openError, cleanupError],
          "ChatSessionStore open 与 writer lease 清理均失败",
        );
      }
      this.writerLease = null;
      this.cleanupPending = false;
      throw openError;
    }
  }

  close() {
    this.changeGeneration += 1;
    for (const subscription of this.changeSubscriptions) subscription.unsubscribe();
    const lease = this.writerLease;
    if (lease) {
      try {
        lease.release();
      } catch (error) {
        this.cleanupPending = true;
        throw error;
      }
    }
    this.writerLease = null;
    this.cleanupPending = false;
    this.opened = false;
  }

  subscribeChanges(listener, { signal } = {}) {
    if (typeof listener !== "function") throw new TypeError("ChatSession listener 无效");
    if (
      signal &&
      (typeof signal.addEventListener !== "function" ||
        typeof signal.removeEventListener !== "function")
    ) {
      throw new TypeError("ChatSession subscription signal 无效");
    }
    const subscription = {
      listener,
      unsubscribe: () => {
        this.changeSubscriptions.delete(subscription);
        signal?.removeEventListener("abort", subscription.unsubscribe);
      },
    };
    if (signal?.aborted) return subscription.unsubscribe;
    this.changeSubscriptions.add(subscription);
    signal?.addEventListener("abort", subscription.unsubscribe, { once: true });
    return subscription.unsubscribe;
  }

  #trackAuthorityChanges(previous, current) {
    const authority = (session) =>
      JSON.stringify([
        session.id,
        session.sessionKey,
        session.profileId,
        session.workspace ?? null,
        ["archived", "delete_pending"].includes(session.status),
        session.cronOrigin ?? null,
      ]);
    for (const [key, prior] of Object.entries(previous?.sessions || {})) {
      const next = current.sessions[key];
      if (next && authority(next) === authority(prior)) continue;
      for (const profileId of new Set([prior.profileId, next?.profileId].filter(Boolean))) {
        this.#authorityRevisions.set(profileId, (this.#authorityRevisions.get(profileId) || 0) + 1);
      }
    }
  }

  #notifyChanges(previous, current) {
    if (!this.changeSubscriptions.size) return;
    const identity = (session) =>
      session
        ? { sessionId: session.id, profileId: session.profileId, sessionKey: session.sessionKey }
        : null;
    const cronBySession = (container) => {
      const grouped = new Map();
      for (const binding of Object.values(container.cronRuns)) {
        const rows = grouped.get(binding.sessionKey) || [];
        rows.push(binding);
        grouped.set(binding.sessionKey, rows);
      }
      for (const rows of grouped.values())
        rows.sort((left, right) => left.runId.localeCompare(right.runId));
      return grouped;
    };
    const previousCron = cronBySession(previous),
      currentCron = cronBySession(current);
    const events = [];
    for (const sessionKey of new Set([
      ...Object.keys(previous.sessions),
      ...Object.keys(current.sessions),
      ...previousCron.keys(),
      ...currentCron.keys(),
    ])) {
      const before = previous.sessions[sessionKey],
        after = current.sessions[sessionKey];
      const changedFields = [
        ...new Set([...Object.keys(before || {}), ...Object.keys(after || {})]),
      ].filter((field) => JSON.stringify(before?.[field]) !== JSON.stringify(after?.[field]));
      const beforeCron = previousCron.get(sessionKey) || [],
        afterCron = currentCron.get(sessionKey) || [];
      const cronClassificationChanged = JSON.stringify(beforeCron) !== JSON.stringify(afterCron);
      if (!changedFields.length && !cronClassificationChanged) continue;
      events.push({
        type: "session.changed",
        revision: current.revision,
        committed: true,
        previous: identity(before),
        current: identity(after),
        profileIds: [
          ...new Set(
            [
              before?.profileId,
              after?.profileId,
              ...beforeCron.map((binding) => binding.profileId),
              ...afterCron.map((binding) => binding.profileId),
            ].filter(Boolean),
          ),
        ],
        changedFields,
        cronClassificationChanged,
      });
    }
    if (!events.length) return;
    const generation = this.changeGeneration,
      recipients = [...this.changeSubscriptions];
    // All callers install the returned candidate synchronously. Notifications
    // must wait until that installation, including committed cleanup failures.
    queueMicrotask(() => {
      if (
        !this.opened ||
        this.commitUncertain ||
        generation !== this.changeGeneration ||
        this.container.revision < current.revision
      )
        return;
      for (const event of events)
        for (const subscription of recipients) {
          if (generation !== this.changeGeneration || !this.opened || this.commitUncertain) return;
          if (!this.changeSubscriptions.has(subscription)) continue;
          try {
            Promise.resolve(subscription.listener(clone(event))).catch(() => {});
          } catch {}
        }
    });
  }

  getCreateOperation(operationId) {
    this.#assertOpen();
    if (!validOpaqueId(operationId))
      throw chatSessionError("CHAT_SESSION_INVALID", "operationId 无效");
    return clone(this.container.createOperations[operationId] || null);
  }

  // Creation receipts survive renames. Never infer ownership from a visible
  // title or fall back to the Agent's current chat.
  isCompanionSession(sessionKey) {
    this.#assertOpen();
    return this.#indexedSessions().companionKeys.has(sessionKey);
  }

  getCompanionSession(profileId) {
    this.#assertOpen();
    let latest = null;
    for (const operation of Object.values(this.container.createOperations)) {
      if (
        operation.profileId !== profileId ||
        operation.state !== "active" ||
        !operation.operationId.startsWith("screen-companion-")
      )
        continue;
      const session = this.container.sessions[operation.sessionKey];
      if (
        (session?.status === "draft" || session?.status === "ready") &&
        (!latest || session.createdAt >= latest.createdAt)
      )
        latest = session;
    }
    return latest && clone(latest);
  }

  getLegacyDefaultSession(profileId) {
    this.#assertOpen();
    for (const operation of Object.values(this.container.createOperations)) {
      if (
        operation.profileId !== profileId ||
        operation.state !== "active" ||
        !operation.operationId.startsWith("default-session-")
      )
        continue;
      const session = this.container.sessions[operation.sessionKey];
      if (session?.status === "draft" || session?.status === "ready") return clone(session);
    }
    return null;
  }

  createSession(input) {
    this.#assertOpen();
    if (
      !exactObject(input, [
        "operationId",
        "profileId",
        "workspace",
        "createdAt",
        ...(Object.hasOwn(input || {}, "permissionMode") ? ["permissionMode"] : []),
        ...(Object.hasOwn(input || {}, "defaultBindingId") ? ["defaultBindingId"] : []),
        ...(Object.hasOwn(input || {}, "parentSessionKey") ? ["parentSessionKey"] : []),
      ]) ||
      !validOpaqueId(input.operationId) ||
      !validOpaqueId(input.profileId) ||
      !validNullableText(input.workspace, 4096) ||
      (Object.hasOwn(input, "permissionMode") && !validNullableText(input.permissionMode, 64)) ||
      (Object.hasOwn(input, "parentSessionKey") &&
        (typeof input.parentSessionKey !== "string" ||
          !UUID_PATTERN.test(input.parentSessionKey))) ||
      !Number.isSafeInteger(input.createdAt) ||
      input.createdAt < 0
    ) {
      throw chatSessionError("CHAT_SESSION_INVALID", "createSession 输入无效");
    }
    const time = this.#prepareOperation(input.createdAt);
    const indexed = this.#findOperation(input.operationId);
    if (indexed) {
      if (indexed.kind !== "create") {
        throw chatSessionError("CHAT_OPERATION_ID_CONFLICT", "operationId 已用于其他操作");
      }
      const existingOperation = indexed.operation;
      if (
        existingOperation.profileId !== input.profileId ||
        existingOperation.workspace !== input.workspace ||
        existingOperation.createdAt !== input.createdAt
      ) {
        throw chatSessionError("CHAT_OPERATION_ID_CONFLICT", "create operationId 已用于不同输入");
      }
      if (existingOperation.state === "deleted") {
        throw chatSessionError("CHAT_SESSION_DELETED", "幂等创建对应的 ChatSession 已删除");
      }
      return clone(this.container.sessions[existingOperation.sessionKey]);
    }
    this.#assertNotExpired(input.createdAt);
    if (Object.keys(this.container.sessions).length >= MAX_CHAT_SESSIONS) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "ChatSession 容量已满");
    }
    if (
      Object.values(this.container.createOperations).filter(
        (operation) => operation.state === "active",
      ).length >= MAX_ACTIVE_CREATE_OPERATIONS
    ) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "ChatSession create operation 容量已满");
    }
    // Copy the parent's current selection as creation defaults, just like the
    // Agent's default Binding. A replay returns the already-created snapshot.
    const parent = input.parentSessionKey ? this.container.sessions[input.parentSessionKey] : null;
    if (
      input.parentSessionKey &&
      (!parent || parent.profileId !== input.profileId || parent.status === "delete_pending")
    ) {
      throw chatSessionError("CHAT_SESSION_INVALID", "新会话的来源会话不可用");
    }
    const session = normalizeSession({
      id: this.randomUUID(),
      sessionKey: this.randomUUID(),
      profileId: input.profileId,
      runtimeSessionId: null,
      runtimeBindingId:
        this.#resolveBinding(input.profileId, parent?.runtimeBindingId ?? input.defaultBindingId)
          ?.id ?? null,
      retiredRuntimeSessions: [],
      revision: 1,
      workspace: input.workspace,
      title: null,
      modelOverride: parent?.modelOverride ?? null,
      ...(parent?.modelProviderRef ? { modelProviderRef: parent.modelProviderRef } : {}),
      ...(parent?.modelSettings ? { modelSettings: clone(parent.modelSettings) } : {}),
      permissionMode: parent?.permissionMode ?? input.permissionMode ?? null,
      status: "draft",
      createdAt: time,
      updatedAt: time,
    });
    const operation = normalizeCreateOperation({
      operationId: input.operationId,
      profileId: input.profileId,
      workspace: input.workspace,
      sessionKey: session.sessionKey,
      state: "active",
      createdAt: input.createdAt,
      finishedAt: null,
    });
    if (
      this.container.sessions[session.sessionKey] ||
      Object.values(this.container.sessions).some((item) => item.id === session.id)
    ) {
      throw chatSessionError("CHAT_SESSION_ID_CONFLICT", "ChatSession ID 冲突");
    }
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [session.sessionKey]: session },
      createOperations: {
        ...this.container.createOperations,
        [operation.operationId]: operation,
      },
    };
    this.container = this.#write(candidate);
    try {
      this.onSessionEvent?.(clone(session), "session.created", input.operationId);
    } catch {}
    return this.getSession(session.sessionKey);
  }

  getSession(sessionKey) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey)) {
      throw chatSessionError("CHAT_SESSION_INVALID", "sessionKey 无效");
    }
    return clone(this.container.sessions[sessionKey] || null);
  }

  // Bind a verified external thread in one durable commit. A crash must never
  // leave a draft/pending binding that recovery could turn into a new thread.
  importRuntimeSession(input) {
    this.#assertOpen();
    if (
      !exactObject(input, [
        "sessionKey",
        "profileId",
        "runtimeBindingId",
        "runtimeSessionId",
        "workspace",
        "title",
        "modelOverride",
        "modelSettings",
      ]) ||
      !UUID_PATTERN.test(input.sessionKey) ||
      !validOpaqueId(input.profileId) ||
      !validOpaqueId(input.runtimeBindingId) ||
      !validNullableText(input.runtimeSessionId, 512) ||
      input.runtimeSessionId === null ||
      !validNullableText(input.workspace, 4096) ||
      input.workspace === null ||
      !validNullableText(input.title, 512) ||
      !validNullableText(input.modelOverride, 512) ||
      !validModelSettings(input.modelSettings)
    )
      throw chatSessionError("CHAT_SESSION_INVALID", "外部会话绑定无效");
    const existing = this.container.sessions[input.sessionKey];
    if (existing) {
      if (
        existing.profileId !== input.profileId ||
        existing.runtimeSessionId !== input.runtimeSessionId ||
        existing.runtimeBindingId !== input.runtimeBindingId ||
        existing.workspace !== input.workspace
      ) {
        throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "外部会话归属已变化");
      }
      return clone(existing);
    }
    const binding = this.#resolveBinding(input.profileId, input.runtimeBindingId);
    if (binding?.runtime !== "codex" || binding.runtimeAccountId !== "native-codex-default-v1") {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "外部会话需要原生 Codex 绑定");
    }
    const time = this.#currentTime();
    const hash = crypto.createHash("sha256").update(input.sessionKey).digest("hex");
    const operationId = `desktop-import-${hash}`,
      bindingId = `bind-desktop-${hash.slice(0, 32)}`;
    if (
      this.#findOperation(operationId) ||
      this.#findOperation(bindingId) ||
      Object.keys(this.container.sessions).length >= MAX_CHAT_SESSIONS ||
      Object.values(this.container.bindingOperations).filter((value) => value.state === "bound")
        .length >= this.maxTerminalBindingOperations
    ) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "外部会话无法登记");
    }
    const session = normalizeSession({
      id: input.sessionKey,
      sessionKey: input.sessionKey,
      profileId: input.profileId,
      runtimeSessionId: input.runtimeSessionId,
      runtimeBindingId: input.runtimeBindingId,
      retiredRuntimeSessions: [],
      revision: 1,
      workspace: input.workspace,
      title: input.title,
      modelOverride: input.modelOverride,
      modelSettings: clone(input.modelSettings),
      permissionMode: null,
      status: "ready",
      createdAt: time,
      updatedAt: time,
    });
    if (
      Object.values(this.container.sessions).some(
        (value) =>
          value.runtimeSessionId === input.runtimeSessionId &&
          sessionNamespace(value, this.getProfileBinding) ===
            sessionNamespace(session, this.getProfileBinding),
      )
    ) {
      throw chatSessionError("CHAT_THREAD_ID_CONFLICT", "原会话已绑定其他 ChatSession");
    }
    const operation = normalizeCreateOperation({
      operationId,
      profileId: input.profileId,
      workspace: input.workspace,
      sessionKey: input.sessionKey,
      state: "active",
      createdAt: time,
      finishedAt: null,
    });
    const bound = normalizeBindingOperation({
      operationId: bindingId,
      sessionKey: input.sessionKey,
      threadSource: threadSourceFor(input.sessionKey, bindingId),
      state: "bound",
      runtimeSessionId: input.runtimeSessionId,
      createdAt: time,
      updatedAt: time,
      finishedAt: time,
    });
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [input.sessionKey]: session },
      createOperations: { ...this.container.createOperations, [operationId]: operation },
      bindingOperations: { ...this.container.bindingOperations, [input.sessionKey]: bound },
    });
    try {
      this.onSessionEvent?.(clone(session), "session.created", operationId);
    } catch {}
    return this.getSession(input.sessionKey);
  }

  getCronRunBinding(runId) {
    this.#assertOpen();
    return clone(this.container.cronRuns[runId] || null);
  }

  getCronSessionOrigin(sessionKey) {
    this.#assertOpen();
    if (!this.cronOriginIndex) {
      this.cronOriginIndex = new Map();
      for (const item of Object.values(this.container.cronRuns)) {
        if (!this.cronOriginIndex.has(item.sessionKey))
          this.cronOriginIndex.set(item.sessionKey, { cronJobId: item.jobId, cronRunIds: [] });
        this.cronOriginIndex.get(item.sessionKey).cronRunIds.push(item.runId);
      }
    }
    return clone(this.cronOriginIndex.get(sessionKey) || null);
  }

  touchCronSession(runId, occurredAt) {
    this.#assertOpen();
    const binding = this.container.cronRuns[runId];
    const session = binding && this.container.sessions[binding.sessionKey];
    if (!session || !Number.isSafeInteger(occurredAt) || occurredAt <= session.updatedAt) return;
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: {
        ...this.container.sessions,
        [session.sessionKey]: { ...session, updatedAt: occurredAt },
      },
    });
  }

  // Keep the per-run association even after a user deletes a conversation:
  // history recovery must never resurrect it or replay the task.
  ensureCronSession(input) {
    this.#assertOpen();
    if (
      !exactObject(input, [
        "runId",
        "jobId",
        "profileId",
        "workspace",
        "threadSource",
        "runtimeSessionId",
      ]) ||
      !validOpaqueId(input.runId) ||
      !validOpaqueId(input.jobId) ||
      !validOpaqueId(input.profileId) ||
      !validNullableText(input.workspace, 4096) ||
      !validNullableText(input.threadSource, 512) ||
      !validNullableText(input.runtimeSessionId, 512)
    ) {
      throw chatSessionError("CHAT_SESSION_INVALID", "Cron session 输入无效");
    }
    const previous = this.container.cronRuns[input.runId];
    if (
      previous &&
      (["jobId", "profileId", "workspace"].some((field) => previous[field] !== input[field]) ||
        (previous.threadSource !== null &&
          input.threadSource !== null &&
          previous.threadSource !== input.threadSource))
    ) {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "Cron run 已绑定其他会话归属");
    }
    let session = previous ? this.getSession(previous.sessionKey) : null;
    if (previous && !session) return null;
    if (!previous) {
      if (Object.keys(this.container.cronRuns).length >= MAX_CRON_SESSION_BINDINGS) {
        throw chatSessionError("CHAT_SESSION_CAPACITY", "Cron session bindings 容量已满");
      }
      const bindings = Object.values(this.container.cronRuns).filter(
        (item) =>
          item.jobId === input.jobId &&
          item.profileId === input.profileId &&
          item.workspace === input.workspace,
      );
      session =
        bindings
          .map((item) => ({ item, session: this.getSession(item.sessionKey) }))
          .find(
            ({ item, session: candidate }) =>
              candidate &&
              ((input.runtimeSessionId !== null &&
                candidate.runtimeSessionId === input.runtimeSessionId) ||
                (input.threadSource !== null && item.threadSource === input.threadSource)),
          )?.session || null;
      if (!session) {
        const operationId = `cron-session-${crypto.createHash("sha256").update(input.runId).digest("hex")}`;
        const operation = this.container.createOperations[operationId];
        if (operation?.state === "deleted") return null;
        session = this.createSession({
          operationId,
          profileId: input.profileId,
          workspace: input.workspace,
          permissionMode: "full-access",
          createdAt: operation?.createdAt ?? this.#currentTime(),
        });
      }
      this.container = this.#write({
        ...this.container,
        revision: this.container.revision + 1,
        cronRuns: {
          ...this.container.cronRuns,
          [input.runId]: {
            runId: input.runId,
            jobId: input.jobId,
            profileId: input.profileId,
            workspace: input.workspace,
            sessionKey: session.sessionKey,
            threadSource: input.threadSource,
          },
        },
      });
    }
    if (input.runtimeSessionId !== null) {
      if (!["draft", "binding", "ready"].includes(session.status)) return session;
      let binding = this.getBinding(session.sessionKey);
      if (!binding)
        binding = this.requestBinding(
          session.sessionKey,
          `cron-bind-${crypto.createHash("sha256").update(session.sessionKey).digest("hex").slice(0, 40)}`,
          this.#currentTime(),
        );
      if (binding.state === "pending")
        this.completeBinding(session.sessionKey, binding.operationId, input.runtimeSessionId);
      else if (session.runtimeSessionId !== input.runtimeSessionId)
        this.replaceBoundRuntimeSession({
          sessionKey: session.sessionKey,
          operationId: binding.operationId,
          expectedRuntimeSessionId: session.runtimeSessionId,
          runtimeSessionId: input.runtimeSessionId,
        });
    }
    return this.getSession(session.sessionKey);
  }

  #resolveBinding(profileId, bindingId) {
    if (!this.getProfileBinding) {
      if (bindingId !== undefined && bindingId !== null)
        throw chatSessionError(
          "CHAT_RUNTIME_BINDING_UNAVAILABLE",
          "Runtime Binding resolver 不可用",
        );
      return null;
    }
    const binding = this.getProfileBinding(profileId, bindingId);
    if (
      !binding ||
      binding.profileId !== profileId ||
      binding.enabled !== true ||
      (bindingId !== undefined && binding.id !== bindingId)
    ) {
      throw chatSessionError("CHAT_RUNTIME_BINDING_UNAVAILABLE", "Runtime Binding 不可用");
    }
    return binding;
  }

  queueRuntimeSelection(
    sessionKey,
    {
      bindingId,
      model,
      permissionMode,
      modelSettings = INHERITED_MODEL_SETTINGS,
      modelProviderRef = null,
      revision,
    },
  ) {
    this.#assertOpen();
    const session = this.container.sessions[sessionKey];
    if (!session || !["draft", "binding", "ready"].includes(session.status))
      throw chatSessionError("CHAT_SESSION_NOT_READY", "会话不可修改");
    if (session.revision !== revision)
      throw chatSessionError("CHAT_SESSION_REVISION_CONFLICT", "会话已更新");
    this.#resolveBinding(session.profileId, bindingId);
    const nextRuntimeSelection = withModelProvider(
      { bindingId, model, permissionMode, modelSettings },
      modelProviderRef,
    );
    // A handoff already in progress is fenced by the session revision.
    if (isDeepStrictEqual(session.nextRuntimeSelection, nextRuntimeSelection))
      return this.getSession(sessionKey);
    const updated = normalizeSession({
      ...session,
      nextRuntimeSelection,
      revision: session.revision + 1,
      updatedAt: Math.max(this.#currentTime(), session.updatedAt),
    });
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
    });
    return this.getSession(sessionKey);
  }

  // Forgets a queued next-turn choice; the conversation stays on its current Runtime and model.
  dropRuntimeSelection(sessionKey, { revision }) {
    this.#assertOpen();
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (session.revision !== revision)
      throw chatSessionError("CHAT_SESSION_REVISION_CONFLICT", "会话已更新");
    if (!session.nextRuntimeSelection) return this.getSession(sessionKey);
    const { nextRuntimeSelection: _next, ...settled } = session;
    const updated = normalizeSession({
      ...settled,
      revision: session.revision + 1,
      updatedAt: Math.max(this.#currentTime(), session.updatedAt),
    });
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
    });
    return this.getSession(sessionKey);
  }

  wasOriginalWorkspace(session, workspace) {
    this.#assertOpen();
    const creation = Object.values(this.container.createOperations).find(
      (op) => op.sessionKey === session.sessionKey,
    );
    return (
      creation?.workspace === workspace && wasChatWorkspaceMigrated(this.paths, session, creation)
    );
  }

  adoptLegacyChatWorkspace(sessionKey, main = false) {
    const session = this.getSession(sessionKey);
    if (
      !session?.runtimeBindingId ||
      session.nextRuntimeSelection ||
      session.cronOrigin ||
      !["draft", "ready"].includes(session.status)
    )
      return session;
    const root = agentWorkspaceRoot(this.paths, session.profileId);
    const creation = Object.values(this.container.createOperations).find(
      (op) => op.sessionKey === sessionKey,
    );
    if (
      !creation ||
      creation.state !== "active" ||
      session.workspace !== creation.workspace ||
      session.workspace === root ||
      (session.workspace !== managedChatWorkspace(root, creation.operationId) &&
        !(main && isMainCreation(creation))) ||
      Object.values(this.container.cronRuns).some((run) => run.sessionKey === sessionKey) ||
      this.container.runtimeSwitches[sessionKey]?.audited === false ||
      Object.values(this.container.remoteOperations).some(
        (op) => op.sessionKey === sessionKey && op.state === "pending",
      ) ||
      session.retiredRuntimeSessions.length >= MAX_RETIRED_RUNTIME_SESSIONS
    )
      return session;
    if (!this.getProfileBinding?.(session.profileId, session.runtimeBindingId)?.enabled)
      return session;
    const workspace = ensureAgentWorkspace(this.paths, session.profileId);
    return this.#switchRuntime(
      sessionKey,
      { bindingId: session.runtimeBindingId, revision: session.revision, renewSession: true },
      workspace,
    );
  }

  switchRuntime(sessionKey, input) {
    return this.#switchRuntime(sessionKey, input);
  }

  #switchRuntime(sessionKey, input, migratedWorkspace = null) {
    this.#assertOpen();
    if (
      !UUID_PATTERN.test(sessionKey) ||
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).some(
        (key) =>
          ![
            "bindingId",
            "revision",
            "clearModelOverride",
            "permissionMode",
            "model",
            "renewSession",
            "modelProviderRef",
            "modelSettings",
          ].includes(key),
      ) ||
      (input.modelProviderRef !== undefined &&
        input.modelProviderRef !== null &&
        !validModelProviderSelection(input.modelProviderRef)) ||
      (input.modelProviderRef !== undefined && input.model === undefined) ||
      (input.modelSettings !== undefined &&
        (input.model === undefined || !validModelSettings(input.modelSettings))) ||
      !validOpaqueId(input.bindingId) ||
      !Number.isSafeInteger(input.revision) ||
      (input.clearModelOverride !== undefined && typeof input.clearModelOverride !== "boolean") ||
      (input.renewSession !== undefined && typeof input.renewSession !== "boolean") ||
      (input.permissionMode !== undefined && !validNullableText(input.permissionMode, 64)) ||
      (input.model !== undefined && (input.model === null || !validNullableText(input.model, 512)))
    ) {
      throw chatSessionError("CHAT_RUNTIME_SWITCH_INVALID", "Runtime 切换输入无效");
    }
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (session.revision !== input.revision)
      throw chatSessionError("CHAT_SESSION_REVISION_CONFLICT", "会话已变化，请刷新后重试");
    if (
      !["draft", "ready"].includes(session.status) ||
      this.container.bindingOperations[sessionKey]?.state === "pending" ||
      Object.values(this.container.remoteOperations).some(
        (operation) => operation.sessionKey === sessionKey && operation.state === "pending",
      ) ||
      this.container.runtimeSwitches[sessionKey]?.audited === false
    ) {
      throw chatSessionError("CHAT_RUNTIME_SWITCH_PENDING", "会话存在未完成操作");
    }
    const target = this.#resolveBinding(session.profileId, input.bindingId);
    const { nextRuntimeSelection: _next, ...settled } = session;
    const modelSettings = clone(input.modelSettings ?? INHERITED_MODEL_SETTINGS);
    if (
      require("./codex-desktop-session-store").isDesktopBinding(
        this.container.bindingOperations[sessionKey],
      ) &&
      !(
        input.model !== undefined &&
        target.id === session.runtimeBindingId &&
        input.renewSession !== true
      )
    ) {
      throw chatSessionError(
        "CODEX_DESKTOP_RUNTIME_PINNED",
        "Codex Desktop 原对话需要使用本机 Codex",
      );
    }
    if (
      input.model !== undefined &&
      session.runtimeBindingId === target.id &&
      input.renewSession !== true
    ) {
      if (
        !session.nextRuntimeSelection &&
        session.modelOverride === input.model &&
        (session.modelProviderRef ?? null) === (input.modelProviderRef ?? null) &&
        (input.permissionMode === undefined || input.permissionMode === session.permissionMode)
      ) {
        return this.getSession(sessionKey);
      }
      const updated = normalizeSession({
        ...withModelProvider(settled, input.modelProviderRef),
        modelOverride: input.model,
        revision: session.revision + 1,
        modelSettings,
        ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
        updatedAt: Math.max(this.#currentTime(), session.updatedAt),
      });
      this.container = this.#write({
        ...this.container,
        revision: this.container.revision + 1,
        sessions: { ...this.container.sessions, [sessionKey]: updated },
      });
      return this.getSession(sessionKey);
    }
    const retired = [...session.retiredRuntimeSessions];
    if (session.runtimeSessionId !== null) {
      if (retired.length >= MAX_RETIRED_RUNTIME_SESSIONS)
        throw chatSessionError(
          "CHAT_RUNTIME_HISTORY_CAPACITY",
          "会话 Runtime 历史已满，请创建新会话",
        );
      if (session.runtimeBindingId === null)
        throw chatSessionError("CHAT_RUNTIME_BINDING_UNAVAILABLE", "当前 session 缺少历史 Binding");
      const previous = this.#resolveBinding(session.profileId, session.runtimeBindingId);
      retired.push({
        bindingId: previous.id,
        runtime: previous.runtime,
        runtimeAccountId: previous.runtimeAccountId,
        runtimeSessionId: session.runtimeSessionId,
        retiredAt: this.#currentTime(),
      });
    }
    const switchedAt = this.#currentTime();
    // A model choice names its source; clearing the model also drops the source.
    const sourced =
      input.model !== undefined
        ? withModelProvider(settled, input.modelProviderRef)
        : input.clearModelOverride
          ? withModelProvider(settled, null)
          : settled;
    const updated = normalizeSession({
      ...sourced,
      runtimeBindingId: target.id,
      runtimeSessionId: null,
      revision: session.revision + 1,
      ...(migratedWorkspace ? { workspace: migratedWorkspace } : {}),
      retiredRuntimeSessions: retired,
      status: "draft",
      updatedAt: Math.max(switchedAt, session.updatedAt),
      ...(input.clearModelOverride
        ? {
            modelOverride: null,
            ...(session.modelSettings ? { modelSettings: INHERITED_MODEL_SETTINGS } : {}),
          }
        : {}),
      ...(input.model !== undefined ? { modelOverride: input.model, modelSettings } : {}),
      ...(input.permissionMode !== undefined ? { permissionMode: input.permissionMode } : {}),
    });
    const bindingOperations = { ...this.container.bindingOperations };
    delete bindingOperations[sessionKey];
    const receipt = {
      sessionKey,
      revision: session.revision + 1,
      fromBindingId: session.runtimeBindingId,
      fromRuntimeSessionId: session.runtimeSessionId,
      toBindingId: target.id,
      switchedAt,
      audited: false,
    };
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      bindingOperations,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
      runtimeSwitches: { ...this.container.runtimeSwitches, [sessionKey]: receipt },
    });
    return this.getSession(sessionKey);
  }

  listPendingRuntimeSwitches() {
    this.#assertOpen();
    return Object.values(this.container.runtimeSwitches)
      .filter((receipt) => !receipt.audited)
      .map((receipt) => structuredClone(receipt));
  }

  markRuntimeSwitchAudited(sessionKey, revision) {
    this.#assertOpen();
    const receipt = this.container.runtimeSwitches[sessionKey];
    if (!receipt || receipt.revision !== revision)
      throw chatSessionError("CHAT_SESSION_REVISION_CONFLICT", "Runtime switch receipt 已变化");
    if (!receipt.audited)
      this.container = this.#write({
        ...this.container,
        revision: this.container.revision + 1,
        runtimeSwitches: {
          ...this.container.runtimeSwitches,
          [sessionKey]: { ...receipt, audited: true },
        },
      });
    return structuredClone(this.container.runtimeSwitches[sessionKey]);
  }

  setModelOverride(sessionKey, model, modelSettings = INHERITED_MODEL_SETTINGS) {
    this.#assertOpen();
    if (
      !UUID_PATTERN.test(sessionKey) ||
      !validNullableText(model, 512) ||
      !validModelSettings(modelSettings) ||
      (model === null && this.container.sessions[sessionKey]?.nextRuntimeSelection)
    ) {
      throw chatSessionError("CHAT_SESSION_INVALID", "session model 输入无效");
    }
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (!["draft", "binding", "ready"].includes(session.status)) {
      throw chatSessionError("CHAT_SESSION_NOT_READY", "ChatSession 当前不允许切换模型");
    }
    if (session.nextRuntimeSelection)
      return this.queueRuntimeSelection(sessionKey, {
        ...session.nextRuntimeSelection,
        model,
        modelSettings,
        modelProviderRef: null,
        revision: session.revision,
      });
    if (session.modelOverride === model && session.modelProviderRef === undefined)
      return clone(session);
    const time = this.#currentTime();
    this.#refreshWindow(time);
    const updated = normalizeSession({
      ...withModelProvider(session, null),
      modelOverride: model,
      revision: session.revision + 1,
      modelSettings: clone(modelSettings),
      updatedAt: Math.max(time, session.updatedAt),
    });
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
    };
    this.container = this.#write(candidate);
    return this.getSession(updated.sessionKey);
  }

  setModelSettings(sessionKey, modelSettings) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey) || !validModelSettings(modelSettings)) {
      throw chatSessionError("CHAT_SESSION_INVALID", "session model settings 无效");
    }
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (!["draft", "binding", "ready"].includes(session.status)) {
      throw chatSessionError("CHAT_SESSION_NOT_READY", "ChatSession 当前不允许修改模型设置");
    }
    const time = this.#currentTime();
    this.#refreshWindow(time);
    if (session.nextRuntimeSelection)
      return this.queueRuntimeSelection(sessionKey, {
        ...session.nextRuntimeSelection,
        modelSettings,
        revision: session.revision,
      });
    const updated = normalizeSession({
      ...session,
      modelSettings: structuredClone(modelSettings),
      revision: session.revision + 1,
      updatedAt: Math.max(time, session.updatedAt),
    });
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
    });
    return this.getSession(updated.sessionKey);
  }

  setPermissionMode(sessionKey, mode) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey) || !validNullableText(mode, 64) || mode === null) {
      throw chatSessionError("CHAT_SESSION_INVALID", "session permission mode 输入无效");
    }
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (!["draft", "binding", "ready"].includes(session.status)) {
      throw chatSessionError("CHAT_SESSION_NOT_READY", "ChatSession 当前不允许切换权限模式");
    }
    if (session.nextRuntimeSelection)
      return this.queueRuntimeSelection(sessionKey, {
        ...session.nextRuntimeSelection,
        permissionMode: mode,
        revision: session.revision,
      });
    if (session.permissionMode === mode) return clone(session);
    const time = this.#currentTime();
    this.#refreshWindow(time);
    const updated = normalizeSession({
      ...session,
      permissionMode: mode,
      revision: session.revision + 1,
      updatedAt: Math.max(time, session.updatedAt),
    });
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
    };
    this.container = this.#write(candidate);
    return this.getSession(updated.sessionKey);
  }

  getBinding(sessionKey) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey)) {
      throw chatSessionError("CHAT_SESSION_INVALID", "sessionKey 无效");
    }
    return clone(this.container.bindingOperations[sessionKey] || null);
  }

  listSessions() {
    this.#assertOpen();
    return Object.values(this.container.sessions).map(clone);
  }

  // Hot memory and recall checks look up one session or one Agent many times
  // per turn. Cloning the whole roster for each lookup blocks the Service loop.
  findSessionById(sessionId) {
    this.#assertOpen();
    return clone(this.#indexedSessions().byId.get(sessionId) ?? null);
  }

  listProfileSessions(profileId) {
    this.#assertOpen();
    return (this.#indexedSessions().byProfile.get(profileId) || []).map(clone);
  }

  // Same value as hashing listProfileSessions() sorted by id, cached per write.
  profileSessionsDigest(profileId) {
    this.#assertOpen();
    const index = this.#indexedSessions();
    if (!index.digests.has(profileId)) {
      const sessions = [...(index.byProfile.get(profileId) || [])].sort((left, right) =>
        left.id.localeCompare(right.id),
      );
      index.digests.set(
        profileId,
        crypto.createHash("sha256").update(JSON.stringify(sessions)).digest("hex"),
      );
    }
    return index.digests.get(profileId);
  }

  // Bumped only when an existing session stops being a memory source or its
  // owner, key or workspace changes. Creating sessions, binding them and
  // ordinary turns never bump it, so in-flight memory reads survive them.
  profileSessionsAuthorityRevision(profileId) {
    this.#assertOpen();
    return this.#authorityRevisions.get(profileId) || 0;
  }

  #indexedSessions() {
    const source = this.container.sessions;
    if (this.#sessionIndex?.source !== source) {
      const byId = new Map(),
        byProfile = new Map();
      for (const session of Object.values(source)) {
        if (!byId.has(session.id)) byId.set(session.id, session);
        if (!byProfile.has(session.profileId)) byProfile.set(session.profileId, []);
        byProfile.get(session.profileId).push(session);
      }
      // Listing and search both check every session. Index the receipts once
      // per store revision, including older conversations of the same Agent.
      const companionKeys = new Set();
      for (const op of Object.values(this.container.createOperations)) {
        if (op.state === "active" && op.operationId.startsWith("screen-companion-"))
          companionKeys.add(op.sessionKey);
      }
      this.#sessionIndex = { source, byId, byProfile, companionKeys, digests: new Map() };
    }
    return this.#sessionIndex;
  }

  touchSession(sessionKey, occurredAt) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey) || !Number.isSafeInteger(occurredAt) || occurredAt < 0) {
      throw chatSessionError("CHAT_SESSION_INVALID", "Session timestamp 无效");
    }
    const prior = this.container.sessions[sessionKey];
    if (!prior) throw chatSessionError("CHAT_SESSION_DELETED", "提醒会话已删除");
    if (prior.updatedAt >= occurredAt) return clone(prior);
    const session = { ...prior, updatedAt: occurredAt };
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: session },
    });
    return clone(session);
  }

  getRevision() {
    this.#assertOpen();
    return this.container.revision;
  }

  purgeProfile(profileId) {
    this.#assertOpen();
    if (!validOpaqueId(profileId)) throw chatSessionError("CHAT_SESSION_INVALID", "Profile 无效");
    const keys = new Set(
      Object.values(this.container.sessions)
        .filter((session) => session.profileId === profileId)
        .map((session) => session.sessionKey),
    );
    for (const operation of Object.values(this.container.createOperations)) {
      if (operation.profileId === profileId) keys.add(operation.sessionKey);
    }
    const candidate = { ...this.container, revision: this.container.revision + 1 };
    for (const field of [
      "sessions",
      "createOperations",
      "bindingOperations",
      "remoteOperations",
      "cronRuns",
    ]) {
      candidate[field] = Object.fromEntries(
        Object.entries(this.container[field]).filter(
          ([, record]) => record.profileId !== profileId && !keys.has(record.sessionKey),
        ),
      );
    }
    this.container = this.#write(candidate);
  }

  requestBinding(sessionKey, operationId, createdAt) {
    this.#assertOpen();
    if (
      !UUID_PATTERN.test(sessionKey) ||
      !validBindingOperationId(operationId) ||
      !Number.isSafeInteger(createdAt) ||
      createdAt < 0
    ) {
      throw chatSessionError("CHAT_BINDING_INVALID", "binding 输入无效");
    }
    const time = this.#prepareOperation(createdAt);
    const indexed = this.#findOperation(operationId);
    if (indexed) {
      if (
        indexed.kind !== "binding" ||
        indexed.operation.sessionKey !== sessionKey ||
        indexed.operation.createdAt !== createdAt
      ) {
        throw chatSessionError("CHAT_OPERATION_ID_CONFLICT", "binding operationId 已用于不同输入");
      }
      return clone(indexed.operation);
    }
    this.#assertNotExpired(createdAt);
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    const existing = this.container.bindingOperations[sessionKey];
    const detached =
      session.status === "ready" &&
      session.runtimeSessionId === null &&
      existing?.state === "bound";
    if (existing && !detached) {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "ChatSession 已有 binding operation");
    }
    if (session.status !== "draft" && !detached) {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "ChatSession 当前状态不可绑定");
    }
    const operation = normalizeBindingOperation({
      operationId,
      sessionKey,
      threadSource: threadSourceFor(sessionKey, operationId),
      state: "pending",
      runtimeSessionId: null,
      createdAt,
      updatedAt: Math.max(time, createdAt),
      finishedAt: null,
    });
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: {
        ...this.container.sessions,
        [sessionKey]: {
          ...session,
          status: "binding",
          updatedAt: Math.max(time, session.updatedAt),
        },
      },
      bindingOperations: { ...this.container.bindingOperations, [sessionKey]: operation },
    };
    this.container = this.#write(candidate);
    return clone(operation);
  }

  // Records the model source a native session runs on (built-in Codex
  // Harness). Session-runtime-controller renews the native session before a
  // send whose source differs, so a thread never resumes on another source.
  recordRuntimeModelSource(sessionKey, runtimeSessionId, source) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey) || !validRuntimeModelSource({ runtimeSessionId, source })) {
      throw chatSessionError("CHAT_SESSION_INVALID", "ChatSession 数据无效");
    }
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    const current = session.runtimeModelSource;
    if (
      session.runtimeSessionId !== runtimeSessionId ||
      (current?.runtimeSessionId === runtimeSessionId && current.source === source)
    )
      return this.getSession(sessionKey);
    const updated = normalizeSession({
      ...session,
      runtimeModelSource: { runtimeSessionId, source },
    });
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
    });
    return this.getSession(sessionKey);
  }

  completeBinding(sessionKey, operationId, runtimeSessionId) {
    this.#assertOpen();
    if (
      !UUID_PATTERN.test(sessionKey) ||
      !validBindingOperationId(operationId) ||
      !validNullableText(runtimeSessionId, 512) ||
      runtimeSessionId === null
    ) {
      throw chatSessionError("CHAT_BINDING_INVALID", "binding 完成输入无效");
    }
    const time = this.#currentTime();
    this.#refreshWindow(time);
    const session = this.container.sessions[sessionKey];
    const operation = this.container.bindingOperations[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (!operation || operation.operationId !== operationId) {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "binding operation 不匹配");
    }
    if (operation.state === "bound") {
      if (
        operation.runtimeSessionId !== runtimeSessionId ||
        session.runtimeSessionId !== runtimeSessionId
      ) {
        throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "binding 结果与既有结果冲突");
      }
      return clone(session);
    }
    const threadConflict = Object.values(this.container.sessions).find(
      (candidate) =>
        candidate.sessionKey !== sessionKey &&
        candidate.runtimeSessionId === runtimeSessionId &&
        sessionNamespace(candidate, this.getProfileBinding) ===
          sessionNamespace(session, this.getProfileBinding),
    );
    if (threadConflict) {
      throw chatSessionError("CHAT_THREAD_ID_CONFLICT", "Runtime session 已绑定其他 ChatSession");
    }
    if (
      Object.values(this.container.bindingOperations).filter(
        (candidate) => candidate.state === "bound",
      ).length >= this.maxTerminalBindingOperations
    ) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "binding operation 幂等窗口容量已满");
    }
    const updated = {
      ...session,
      runtimeSessionId,
      status: "ready",
      updatedAt: Math.max(time, session.updatedAt),
    };
    const completed = {
      ...operation,
      state: "bound",
      runtimeSessionId,
      updatedAt: Math.max(time, operation.updatedAt),
      finishedAt: Math.max(time, operation.createdAt),
    };
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updated },
      bindingOperations: { ...this.container.bindingOperations, [sessionKey]: completed },
    };
    this.container = this.#write(candidate);
    return this.getSession(updated.sessionKey);
  }

  completeAbsentBinding(sessionKey, operationId) {
    this.#assertOpen();
    if (!UUID_PATTERN.test(sessionKey) || !validBindingOperationId(operationId)) {
      throw chatSessionError("CHAT_BINDING_INVALID", "binding recovery 输入无效");
    }
    const session = this.container.sessions[sessionKey];
    const operation = this.container.bindingOperations[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (
      session.status !== "binding" ||
      session.runtimeSessionId !== null ||
      operation?.state !== "pending" ||
      operation.operationId !== operationId
    ) {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "binding recovery 前置状态已变化");
    }
    // The coordinator must first observe complete active + archived native
    // lists. Only the binding lifecycle changes; selection still uses its CAS.
    const bindingOperations = { ...this.container.bindingOperations };
    delete bindingOperations[sessionKey];
    this.container = this.#write({
      ...this.container,
      revision: this.container.revision + 1,
      bindingOperations,
      sessions: {
        ...this.container.sessions,
        [sessionKey]: {
          ...session,
          status: "draft",
          updatedAt: Math.max(this.#currentTime(), session.updatedAt),
        },
      },
    });
    return this.getSession(sessionKey);
  }

  replaceBoundRuntimeSession(input) {
    this.#assertOpen();
    if (
      !exactObject(input, [
        "sessionKey",
        "operationId",
        "expectedRuntimeSessionId",
        "runtimeSessionId",
      ]) ||
      !UUID_PATTERN.test(input.sessionKey) ||
      !validBindingOperationId(input.operationId) ||
      !validNullableText(input.expectedRuntimeSessionId, 512) ||
      input.expectedRuntimeSessionId === null ||
      !validNullableText(input.runtimeSessionId, 512) ||
      input.runtimeSessionId === null
    ) {
      throw chatSessionError("CHAT_BINDING_INVALID", "bound thread repair 输入无效");
    }
    const time = this.#currentTime();
    this.#refreshWindow(time);
    const session = this.container.sessions[input.sessionKey];
    const operation = this.container.bindingOperations[input.sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (
      session.status !== "ready" ||
      operation?.state !== "bound" ||
      operation.operationId !== input.operationId ||
      session.runtimeSessionId !== input.expectedRuntimeSessionId ||
      operation.runtimeSessionId !== input.expectedRuntimeSessionId
    ) {
      throw chatSessionError("CHAT_SESSION_BINDING_CONFLICT", "bound thread repair 前置状态已变化");
    }
    if (input.runtimeSessionId === input.expectedRuntimeSessionId) return clone(session);
    if (
      Object.values(this.container.sessions).some(
        (candidate) =>
          candidate.sessionKey !== input.sessionKey &&
          candidate.runtimeSessionId === input.runtimeSessionId &&
          sessionNamespace(candidate, this.getProfileBinding) ===
            sessionNamespace(session, this.getProfileBinding),
      )
    ) {
      throw chatSessionError("CHAT_THREAD_ID_CONFLICT", "Runtime session 已绑定其他 ChatSession");
    }
    const updatedSession = {
      ...session,
      runtimeSessionId: input.runtimeSessionId,
      updatedAt: Math.max(time, session.updatedAt),
    };
    const updatedOperation = {
      ...operation,
      runtimeSessionId: input.runtimeSessionId,
      updatedAt: Math.max(time, operation.updatedAt),
    };
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [input.sessionKey]: updatedSession },
      bindingOperations: {
        ...this.container.bindingOperations,
        [input.sessionKey]: updatedOperation,
      },
    };
    this.container = this.#write(candidate);
    return this.getSession(updatedSession.sessionKey);
  }

  recoverBinding(input) {
    this.#assertOpen();
    const runtimeSessionId = input?.runtimeSessionId;
    if (
      !exactObject(input, ["threadSource", "runtimeSessionId"]) ||
      typeof input.threadSource !== "string" ||
      input.threadSource.length > 112 ||
      !validNullableText(runtimeSessionId, 512) ||
      runtimeSessionId === null
    ) {
      throw chatSessionError("CHAT_BINDING_INVALID", "binding recovery 输入无效");
    }
    const operation = Object.values(this.container.bindingOperations).find(
      (candidate) => candidate.threadSource === input.threadSource,
    );
    if (!operation) {
      throw chatSessionError("CHAT_BINDING_RECOVERY_NOT_FOUND", "threadSource 无待恢复 binding");
    }
    return this.completeBinding(operation.sessionKey, operation.operationId, runtimeSessionId);
  }

  listPendingBindings() {
    this.#assertOpen();
    return Object.values(this.container.bindingOperations)
      .filter((operation) => operation.state === "pending")
      .map(clone);
  }

  requestRename(sessionKey, title, operationId, createdAt) {
    if (!validNullableText(title, 512)) {
      throw chatSessionError("CHAT_REMOTE_OPERATION_INVALID", "rename title 无效");
    }
    return this.#requestRemoteOperation(sessionKey, "rename", title, operationId, createdAt);
  }

  requestArchive(sessionKey, operationId, createdAt) {
    return this.#requestRemoteOperation(sessionKey, "archive", null, operationId, createdAt);
  }

  requestDelete(sessionKey, operationId, createdAt) {
    return this.#requestRemoteOperation(sessionKey, "delete", null, operationId, createdAt);
  }

  listPendingRemoteOperations() {
    this.#assertOpen();
    return Object.values(this.container.remoteOperations)
      .filter((operation) => operation.state === "pending")
      .map(clone);
  }

  completeRemoteOperation(operationId) {
    this.#assertOpen();
    if (!validOpaqueId(operationId)) {
      throw chatSessionError("CHAT_REMOTE_OPERATION_INVALID", "remote operationId 无效");
    }
    const time = this.#currentTime();
    this.#refreshWindow(time);
    const operation = this.container.remoteOperations[operationId];
    if (!operation)
      throw chatSessionError("CHAT_REMOTE_OPERATION_NOT_FOUND", "remote operation 不存在");
    const existingSession = this.container.sessions[operation.sessionKey] || null;
    if (operation.state === "completed") return clone(existingSession);
    if (!existingSession) {
      throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    }
    if (
      Object.values(this.container.remoteOperations).filter(
        (candidate) => candidate.state === "completed",
      ).length >= this.maxCompletedRemoteOperations
    ) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "remote operation 幂等窗口容量已满");
    }
    if (
      operation.kind === "delete" &&
      Object.values(this.container.createOperations).filter(
        (candidate) => candidate.state === "deleted",
      ).length >= this.maxDeletedCreateOperations
    ) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "create operation 幂等窗口容量已满");
    }
    const completed = {
      ...operation,
      state: "completed",
      updatedAt: Math.max(time, operation.updatedAt),
      finishedAt: Math.max(time, operation.createdAt),
    };
    const sessions = { ...this.container.sessions };
    const createOperations = { ...this.container.createOperations };
    const bindingOperations = { ...this.container.bindingOperations };
    const remoteOperations = { ...this.container.remoteOperations, [operationId]: completed };
    let result = existingSession;
    if (operation.kind === "delete") {
      delete sessions[operation.sessionKey];
      const createEntry = Object.values(createOperations).find(
        (candidate) => candidate.sessionKey === operation.sessionKey,
      );
      createOperations[createEntry.operationId] = {
        ...createEntry,
        state: "deleted",
        finishedAt: Math.max(time, createEntry.createdAt),
      };
      result = null;
    }
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions,
      createOperations,
      bindingOperations,
      remoteOperations,
    };
    this.container = this.#write(candidate);
    if (operation.kind === "delete") {
      try {
        this.onSessionEvent?.(
          { ...clone(existingSession), updatedAt: this.now() },
          "session.closed",
          operationId,
        );
      } catch {}
    }
    return clone(result);
  }

  #requestRemoteOperation(sessionKey, kind, title, operationId, createdAt) {
    this.#assertOpen();
    if (
      !UUID_PATTERN.test(sessionKey) ||
      !validOpaqueId(operationId) ||
      !Number.isSafeInteger(createdAt) ||
      createdAt < 0
    ) {
      throw chatSessionError("CHAT_REMOTE_OPERATION_INVALID", "remote operation 输入无效");
    }
    const time = this.#prepareOperation(createdAt);
    const indexed = this.#findOperation(operationId);
    if (indexed) {
      if (
        indexed.kind !== "remote" ||
        indexed.operation.sessionKey !== sessionKey ||
        indexed.operation.kind !== kind ||
        indexed.operation.title !== title ||
        indexed.operation.createdAt !== createdAt
      ) {
        throw chatSessionError("CHAT_OPERATION_ID_CONFLICT", "operationId 已用于不同操作");
      }
      return clone(indexed.operation);
    }
    this.#assertNotExpired(createdAt);
    const session = this.container.sessions[sessionKey];
    if (!session) throw chatSessionError("CHAT_SESSION_NOT_FOUND", "ChatSession 不存在");
    if (
      Object.values(this.container.remoteOperations).some(
        (operation) => operation.sessionKey === sessionKey && operation.state === "pending",
      )
    ) {
      throw chatSessionError("CHAT_REMOTE_OPERATION_CONFLICT", "ChatSession 已有待补偿远端操作");
    }
    // Unsent and legacy Companion chats may have no native thread yet.
    const localCompanion = session.status === "draft" && this.isCompanionSession(sessionKey);
    if (
      (kind === "rename" || kind === "archive") &&
      session.status !== "ready" &&
      !localCompanion
    ) {
      throw chatSessionError("CHAT_REMOTE_OPERATION_CONFLICT", "ChatSession 当前状态不允许该操作");
    }
    if (kind === "delete" && !["ready", "archived"].includes(session.status) && !localCompanion) {
      throw chatSessionError("CHAT_REMOTE_OPERATION_CONFLICT", "ChatSession 当前状态不允许删除");
    }
    const operation = normalizeRemoteOperation({
      operationId,
      sessionKey,
      kind,
      title,
      state: "pending",
      createdAt,
      updatedAt: Math.max(time, createdAt),
      finishedAt: null,
    });
    const updatedSession = {
      ...session,
      title: kind === "rename" ? title : session.title,
      status:
        kind === "archive" ? "archived" : kind === "delete" ? "delete_pending" : session.status,
      updatedAt: Math.max(time, session.updatedAt),
    };
    const candidate = {
      ...this.container,
      revision: this.container.revision + 1,
      sessions: { ...this.container.sessions, [sessionKey]: updatedSession },
      remoteOperations: { ...this.container.remoteOperations, [operationId]: operation },
    };
    this.container = this.#write(candidate);
    if (kind === "archive") {
      try {
        this.onSessionEvent?.(clone(updatedSession), "session.closed", operationId);
      } catch {}
    }
    return clone(operation);
  }

  #emptyContainer() {
    return {
      version: CHAT_SESSION_STORE_VERSION,
      revision: 0,
      idempotencyFloorMs: 0,
      sessions: {},
      createOperations: {},
      bindingOperations: {},
      remoteOperations: {},
      cronRuns: {},
      runtimeSwitches: {},
    };
  }

  #currentTime() {
    const time = this.now();
    if (
      !Number.isSafeInteger(time) ||
      time < 0 ||
      time > Number.MAX_SAFE_INTEGER - MAX_OPERATION_FUTURE_SKEW_MS
    ) {
      throw chatSessionError("CHAT_OPERATION_TIMESTAMP_INVALID", "本地时钟无效");
    }
    return time;
  }

  #prepareOperation(createdAt) {
    const time = this.#currentTime();
    this.#refreshWindow(time);
    if (createdAt > time + MAX_OPERATION_FUTURE_SKEW_MS) {
      throw chatSessionError(
        "CHAT_OPERATION_TIMESTAMP_INVALID",
        "operation createdAt 超出未来时钟偏差",
      );
    }
    return time;
  }

  #assertNotExpired(createdAt) {
    if (createdAt <= this.container.idempotencyFloorMs) {
      throw chatSessionError("OPERATION_EXPIRED", "operation 已超出 30 天幂等窗口");
    }
  }

  #findOperation(operationId) {
    const create = this.container.createOperations[operationId];
    if (create) return { kind: "create", operation: create };
    const binding = Object.values(this.container.bindingOperations).find(
      (operation) => operation.operationId === operationId,
    );
    if (binding) return { kind: "binding", operation: binding };
    const remote = this.container.remoteOperations[operationId];
    return remote ? { kind: "remote", operation: remote } : null;
  }

  #refreshWindow(time, persist = true) {
    const idempotencyFloorMs = Math.max(
      this.container.idempotencyFloorMs,
      Math.max(0, time - IDEMPOTENCY_WINDOW_MS),
    );
    const createOperations = Object.fromEntries(
      Object.entries(this.container.createOperations).filter(
        ([, operation]) =>
          operation.state === "active" || operation.finishedAt >= idempotencyFloorMs,
      ),
    );
    const bindingOperations = Object.fromEntries(
      Object.entries(this.container.bindingOperations).filter(
        ([sessionKey, operation]) =>
          this.container.sessions[sessionKey] ||
          operation.state === "pending" ||
          operation.finishedAt >= idempotencyFloorMs,
      ),
    );
    const remoteOperations = Object.fromEntries(
      Object.entries(this.container.remoteOperations).filter(
        ([, operation]) =>
          operation.state === "pending" || operation.finishedAt >= idempotencyFloorMs,
      ),
    );
    const changed =
      idempotencyFloorMs !== this.container.idempotencyFloorMs ||
      Object.keys(createOperations).length !==
        Object.keys(this.container.createOperations).length ||
      Object.keys(bindingOperations).length !==
        Object.keys(this.container.bindingOperations).length ||
      Object.keys(remoteOperations).length !== Object.keys(this.container.remoteOperations).length;
    if (!changed) return;
    const candidate = {
      ...this.container,
      revision: persist ? this.container.revision + 1 : this.container.revision,
      idempotencyFloorMs,
      createOperations,
      bindingOperations,
      remoteOperations,
    };
    this.container = persist
      ? this.#write(candidate)
      : validateContainer(candidate, {
          getProfileBinding: this.getProfileBinding,
          paths: this.paths,
        });
  }

  #parse(bytes) {
    try {
      this.cronOriginIndex = null;
      const raw = JSON.parse(bytes.toString("utf8"));
      return validateContainer(raw, {
        getProfileBinding: this.getProfileBinding,
        paths: this.paths,
      });
    } catch (error) {
      if (error?.code === "CHAT_SESSION_STORE_CORRUPT") throw error;
      throw chatSessionError("CHAT_SESSION_STORE_CORRUPT", "ChatSession 容器损坏");
    }
  }

  #write(candidate) {
    if (this.readOnly) throw chatSessionError("CHAT_SESSION_READ_ONLY", "只读会话禁止写入");
    const sessions = { ...candidate.sessions };
    for (const [key, session] of Object.entries(sessions)) {
      const prior = this.container.sessions[key];
      // Timeline activity updates the list's container revision. Only a change
      // to the session itself invalidates an in-flight model choice or handoff.
      if (
        prior &&
        session !== prior &&
        JSON.stringify({ ...session, updatedAt: prior.updatedAt }) !== JSON.stringify(prior)
      ) {
        sessions[key] = { ...session, revision: prior.revision + 1 };
      }
    }
    const runtimeSwitches = Object.fromEntries(
      Object.entries(candidate.runtimeSwitches).filter(
        ([key, receipt]) => sessions[key] || !receipt.audited,
      ),
    );
    const validated = validateContainer(
      { ...candidate, sessions, runtimeSwitches },
      { getProfileBinding: this.getProfileBinding, paths: this.paths },
    );
    const serialized = `${JSON.stringify(validated)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > MAX_CHAT_SESSION_STORE_BYTES) {
      throw chatSessionError("CHAT_SESSION_CAPACITY", "ChatSession 容量已满");
    }
    try {
      this.atomicWrite(this.filePath, serialized, {
        fs: this.fs,
        trustedRoot: this.paths.trustedRoot,
      });
    } catch (error) {
      if (error?.committed === true) {
        // The candidate is durable; retain the same post-install handling as
        // an ordinary successful write rather than leaving cron state stale.
      } else if (error?.committedUncertain === true) {
        this.commitUncertain = true;
        const uncertain = chatSessionError(
          "CHAT_SESSION_COMMIT_UNCERTAIN",
          "ChatSession 提交状态不确定，必须重新打开",
        );
        uncertain.committedUncertain = true;
        throw uncertain;
      } else {
        if (String(error?.code || "").startsWith("UNSAFE_")) throw error;
        throw chatSessionError("CHAT_SESSION_WRITE_FAILED", "ChatSession 写入失败");
      }
    }
    this.cronOriginIndex = null;
    this.#trackAuthorityChanges(this.container, validated);
    this.#notifyChanges(this.container, validated);
    return validated;
  }

  #assertOpen() {
    if (this.commitUncertain) {
      throw chatSessionError(
        "CHAT_SESSION_COMMIT_UNCERTAIN",
        "ChatSession 提交状态不确定，必须重新打开",
      );
    }
    if (!this.opened)
      throw chatSessionError("CHAT_SESSION_STORE_CLOSED", "ChatSessionStore 未打开");
  }
}

module.exports = {
  BINDING_FIELDS,
  CHAT_SESSION_STORE_VERSION,
  CREATE_OPERATION_FIELDS,
  MAX_CHAT_SESSION_STORE_BYTES,
  MAX_RETIRED_RUNTIME_SESSIONS,
  MAX_CHAT_SESSIONS,
  MAX_ACTIVE_CREATE_OPERATIONS,
  MAX_COMPLETED_REMOTE_OPERATIONS,
  MAX_DELETED_CREATE_OPERATIONS,
  MAX_OPERATION_FUTURE_SKEW_MS,
  MAX_TERMINAL_BINDING_OPERATIONS,
  IDEMPOTENCY_WINDOW_MS,
  REMOTE_OPERATION_FIELDS,
  RUNTIME_SWITCH_FIELDS,
  SESSION_FIELDS,
  SESSION_STATUSES,
  ChatSessionStore,
  normalizeSession,
  validateContainer,
};
