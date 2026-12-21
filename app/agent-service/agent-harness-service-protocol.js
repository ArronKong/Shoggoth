"use strict";

const path = require("node:path");
const { serviceError } = require("./security");
const { validateMemoryItem, MAX_READ_CONTENT_BYTES } = require("./memory-store");
const { validCandidate } = require("./memory-candidate-store");
const { validateEvent } = require("./transcript-store");

const AGENT_HARNESS_METHODS = Object.freeze([
  "harness.definition.meta",
  "harness.definition.read",
  "harness.definition.update",
  "harness.definition.restore",
  "harness.definition.import.stage",
  "harness.definition.import.preview",
  "harness.definition.import.commit",
  "harness.memory.list",
  "harness.memory.cognition",
  "harness.memory.explain",
  "harness.memory.preferences.list",
  "harness.memory.preferences.decide",
  "harness.memory.candidates.list",
  "harness.memory.candidates.accept",
  "harness.memory.candidates.acceptMany",
  "harness.memory.candidates.reject",
  "harness.memory.create",
  "harness.memory.update",
  "harness.memory.delete",
  "harness.memory.undo",
  "harness.memory.forgetSession",
  "harness.memory.document.write",
  "harness.memory.import.status",
  "harness.memory.import.report",
  "harness.transcript.sessions",
  "harness.transcript.events",
  "harness.transcript.context.set",
  "harness.tools.list",
  "harness.tools.permission.set",
  "harness.skills.list",
  "harness.skills.query",
  "harness.skills.preview",
  "harness.skills.install",
  "harness.skills.uninstall",
  "harness.skills.enable",
  "harness.skills.global.set",
  "harness.skills.usage",
  "harness.mcp.list",
  "harness.mcp.rebind",
  "harness.mcp.activate",
  "harness.computer.status",
]);
const METHOD_SET = new Set(AGENT_HARNESS_METHODS);
const PUBLIC_MESSAGES = Object.freeze({
  INVALID_PARAMS: "请求参数无效",
  HARNESS_PROFILE_NOT_FOUND: "Shoggoth Agent 不存在",
  HARNESS_RESPONSE_INVALID: "Agent 管理响应无效",
  HARNESS_RESPONSE_TOO_LARGE: "Agent 管理响应超过本地协议上限",
  HARNESS_IMPORT_NOT_FOUND: "Definition 导入暂存不存在或已过期",
  HARNESS_IMPORT_INCOMPLETE: "Definition 导入包不完整",
  HARNESS_REVISION_CONFLICT: "数据已被其他窗口更新，请刷新后重试",
  HARNESS_SERVICE_CLOSED: "Agent 管理服务不可用",
  DEFINITION_REVISION_CONFLICT: "Agent Definition 已被其他窗口更新",
  DEFINITION_WRITE_FORBIDDEN: "该 Definition 文件不可直接编辑",
  DEFINITION_SECRET_REJECTED: "Agent Definition 拒绝保存敏感信息",
  MEMORY_NOT_CONFIRMABLE: "候选记忆不存在或已处理",
  MEMORY_NOT_FOUND: "记忆不存在",
  MEMORY_IMPORT_REPORT_NOT_FOUND: "运行报告不存在或已不可用",
  MEMORY_IMPORT_REPORT_CHANGED: "运行报告已变化，请刷新后重新查看",
  MEMORY_IMPORT_REPORT_INCOMPLETE: "运行报告正文未完整保存，无法显示完整结果",
  MEMORY_IMPORT_JOB_CHANGED: "系统导入任务绑定已变化，无法核对运行报告",
  CONTEXT_CONTENT_UNAVAILABLE: "运行报告正文已不可用，无法显示完整结果",
  CONTEXT_CONTENT_CORRUPT: "运行报告正文校验失败，无法显示完整结果",
  MEMORY_SOURCE_SESSION_NOT_FOUND: "来源对话不存在",
  MEMORY_SECRET_REJECTED: "记忆拒绝保存敏感信息",
  MEMORY_INVALID: "记忆内容无效，请填写不超过 8 KB 的有效文本",
  MEMORY_DOCUMENT_INVALID: "记忆文件内容无效或超过 1 MB",
  MEMORY_COMMIT_UNCERTAIN: "记忆写入结果不确定；请重启 Shoggoth 后核对记忆状态，确认前不要重试",
  MEMORY_CANDIDATE_UNAVAILABLE: "候选审核暂不可用",
  MEMORY_CANDIDATE_CORRUPT: "候选审核数据需要修复",
  MEMORY_CANDIDATE_INVALID: "候选审核参数无效",
  MEMORY_CANDIDATE_NOT_FOUND: "候选不存在或已处理",
  MEMORY_CANDIDATE_SOURCE_UNAVAILABLE: "候选来源已不可用，请重新审阅",
  MEMORY_CANDIDATE_CONFLICT: "候选与当前记忆冲突，请重新审阅",
  MEMORY_CANDIDATE_REVISION_CONFLICT: "候选列表已变化，请刷新后重试",
  MEMORY_CANDIDATE_CAPACITY: "候选队列已满",
  MEMORY_CANDIDATE_COMMIT_UNCERTAIN: "记忆可能已写入，但审核回执未确认；请重新加载核对后再操作",
  MEMORY_REVISION_CONFLICT: "记忆已变化，请刷新后重试",
  TRANSCRIPT_COMMIT_UNCERTAIN:
    "会话记录写入结果不确定；请重启 Shoggoth 后核对会话状态，确认前不要重试",
  TOOL_PERMISSION_REVISION_CONFLICT: "工具权限已被其他窗口更新",
  SKILL_REGISTRY_REVISION_CONFLICT: "Skill 列表已变化，请刷新后重试",
  SKILL_PROFILE_REVISION_CONFLICT: "Agent 的 Skill 配置已变化，请刷新后重试",
  SKILL_NOT_FOUND: "Skill 不存在",
  SKILL_NOT_ENABLED: "Skill 未为当前 Agent 启用",
  SKILL_PACKAGE_IN_USE: "Skill 仍被 Agent Profile 引用，不能卸载",
  SKILL_MANIFEST_INVALID: "Skill 包清单无效",
  SKILL_INSTALL_INVALID: "请选择有效的本地 Skill 目录或安装包",
  SKILL_UNINSTALL_INVALID: "内置 Skill 不能卸载",
  SKILL_PACKAGE_TOO_LARGE: "Skill 包超过容量上限",
  SKILL_PACKAGE_CHANGED: "Skill 包内容已变化，请重新安装或重试",
  SKILL_INELIGIBLE: "当前 Agent 的工具或 Runtime 能力不满足该 Skill 的依赖",
  SKILL_SECRET_REJECTED: "Skill 包包含敏感信息，已拒绝安装",
  SKILL_VERSION_CONFLICT: "同一 Skill 版本的内容冲突",
  MCP_REGISTRY_REVISION_CONFLICT: "MCP 列表已变化，请刷新后重试",
  MCP_SERVER_NOT_FOUND: "MCP Server 不存在",
  MCP_SERVER_ALREADY_ENABLED: "MCP Server 已启用",
  MCP_SERVER_INVALID: "MCP Server 配置无效",
  MCP_SERVER_PATH_INVALID: "MCP 启动路径或工作目录不受信任",
  MCP_SERVER_COMMAND_FORBIDDEN: "MCP 启动命令不允许使用",
  MCP_SERVER_PROBE_FAILED: "MCP Server 探测失败，仍保持停用",
  MCP_REBIND_REQUIRED: "请重新设置 MCP 启动路径后再启用",
  SKILL_PROJECTION_COLLISION: "Codex Skill 投影目录已被其他来源占用",
  SKILL_PROJECTION_INVALID: "Skill 无法安全投影到 Codex Runtime",
  TRANSCRIPT_EVENT_NOT_FOUND: "会话事件不存在",
  INTERNAL_ERROR: "Service 内部请求处理失败",
});
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const KINDS = new Set(["IDENTITY", "SOUL", "USER", "AGENTS", "TOOLS", "MEMORY"]);
const MAX_RESULT_BYTES = 56 * 1024;

function protocolError(code) {
  const safe = Object.hasOwn(PUBLIC_MESSAGES, code) ? code : "INTERNAL_ERROR";
  return serviceError(safe, PUBLIC_MESSAGES[safe]);
}
function own(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).every((key) => typeof key === "string")
  );
}
function exact(value, fields) {
  return (
    own(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}
function id(value) {
  return typeof value === "string" && ID.test(value);
}
function text(value, max = 32 * 1024, empty = true) {
  return (
    typeof value === "string" &&
    (empty || value.length > 0) &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= max
  );
}
function integer(value, min = 0, max = Number.MAX_SAFE_INTEGER) {
  return Number.isSafeInteger(value) && value >= min && value <= max;
}
function hash(value) {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}
function validDefinitionSummary(value) {
  if (
    !own(value) ||
    !integer(value.revision, 1) ||
    !text(value.actor, 128, false) ||
    (value.reason !== null && !text(value.reason, 1024)) ||
    !integer(value.updatedAt) ||
    !own(value.documents)
  )
    return false;
  return ["IDENTITY", "SOUL", "USER", "AGENTS"].every((kind) => {
    const document = value.documents[kind];
    return (
      own(document) &&
      document.kind === kind &&
      hash(document.contentHash) &&
      integer(document.byteLength) &&
      integer(document.revision, 1)
    );
  });
}
function validPage(value, itemValidator, withRevision = false) {
  return (
    own(value) &&
    (!withRevision || integer(value.revision)) &&
    Array.isArray(value.items) &&
    value.items.every(itemValidator) &&
    integer(value.nextCursor) &&
    typeof value.hasMore === "boolean"
  );
}
function validMemoryItem(value) {
  try {
    validateMemoryItem(value, null, { maxContentBytes: MAX_READ_CONTENT_BYTES });
    return true;
  } catch {
    return false;
  }
}
function validSharedMemory(value) {
  return (
    exact(value, ["items", "truncated"]) &&
    typeof value.truncated === "boolean" &&
    Array.isArray(value.items) &&
    value.items.length <= 500 &&
    value.items.every(
      (row) =>
        exact(row, ["item", "homeProfileId", "homeRevision"]) &&
        validMemoryItem(row.item) &&
        id(row.homeProfileId) &&
        row.item.profileId === row.homeProfileId &&
        integer(row.homeRevision),
    )
  );
}
function validReviewCandidate(value) {
  return id(value?.profileId) && validCandidate(value, value.profileId);
}
function validCandidateUsage(value) {
  return (
    exact(value, ["day", "calls", "inputTokens", "outputTokens"]) &&
    (value.day === null || /^\d{4}-\d{2}-\d{2}$/u.test(value.day)) &&
    [value.calls, value.inputTokens, value.outputTokens].every((count) => integer(count))
  );
}
function validMemoryEvidence(value) {
  if (
    !(
      own(value) &&
      [
        "verified_quote",
        "related_message",
        "verified_origin",
        "legacy_unverified",
        "unavailable",
      ].includes(value.status) &&
      (value.origin === undefined ||
        ["conversation", "ui_create", "ui_edit", "import"].includes(value.origin)) &&
      (value.reason === undefined || text(value.reason, 128, false)) &&
      (value.memoryRevision === undefined || integer(value.memoryRevision, 1)) &&
      (value.sessionId === undefined || id(value.sessionId)) &&
      (value.eventId === undefined || id(value.eventId)) &&
      (value.quote === undefined || value.quote === null || text(value.quote, 2048, false)) &&
      (value.quoteStartUtf16 === undefined || integer(value.quoteStartUtf16)) &&
      (value.quoteEndUtf16 === undefined || integer(value.quoteEndUtf16)) &&
      (value.occurredAt === undefined || integer(value.occurredAt)) &&
      (value.importFile === undefined ||
        (exact(value.importFile, ["name", "sha256"]) &&
          (value.importFile.name === null ||
            (text(value.importFile.name, 255, false) &&
              /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,127}\.(?:md|txt|json)$/iu.test(
                value.importFile.name,
              ) &&
              !value.importFile.name.includes(".."))) &&
          hash(value.importFile.sha256))) &&
      (value.importSpan === undefined ||
        (value.origin === "import" &&
          value.importFile !== undefined &&
          exact(value.importSpan, ["lineStart", "lineEnd", "excerpt"]) &&
          integer(value.importSpan.lineStart, 1) &&
          integer(value.importSpan.lineEnd, value.importSpan.lineStart) &&
          (value.importSpan.excerpt === null || text(value.importSpan.excerpt, 2048, false))))
    )
  )
    return false;
  if (value.status === "verified_quote") {
    return (
      value.origin === "conversation" &&
      integer(value.memoryRevision, 1) &&
      id(value.sessionId) &&
      id(value.eventId) &&
      text(value.quote, 2048, false) &&
      integer(value.quoteStartUtf16) &&
      integer(value.quoteEndUtf16, value.quoteStartUtf16 + 1) &&
      integer(value.occurredAt)
    );
  }
  if (value.status === "related_message") {
    return (
      value.origin === "conversation" &&
      integer(value.memoryRevision, 1) &&
      id(value.sessionId) &&
      id(value.eventId) &&
      value.quote === null
    );
  }
  if (value.status === "verified_origin") {
    return (
      ["ui_create", "ui_edit", "import"].includes(value.origin) &&
      integer(value.memoryRevision, 1) &&
      value.quote === null &&
      (value.origin === "import" ? value.importFile !== undefined : value.importFile === undefined)
    );
  }
  return text(value.reason, 128, false);
}
function validMemoryImportStatus(value) {
  if (!own(value) || typeof value.applicable !== "boolean") return false;
  if (!value.applicable) return exact(value, ["applicable"]);
  return (
    exact(value, [
      "applicable",
      "state",
      "reason",
      "sources",
      "chunks",
      "imported",
      "skipped",
      "modelCalls",
      "updatedAt",
      "completedAt",
      ...(Object.hasOwn(value, "task") ? ["task"] : []),
    ]) &&
    (value.task === undefined ||
      (exact(value.task, [
        "jobId",
        "runId",
        "attempts",
        "maxAttempts",
        ...(Object.hasOwn(value.task, "retryAt") ? ["retryAt"] : []),
        ...(Object.hasOwn(value.task, "reportRunId") ? ["reportRunId"] : []),
      ]) &&
        (value.task.jobId === null || text(value.task.jobId, 256, false)) &&
        (value.task.runId === null || text(value.task.runId, 256, false)) &&
        (value.task.retryAt === undefined ||
          value.task.retryAt === null ||
          integer(value.task.retryAt)) &&
        (value.task.reportRunId === undefined ||
          value.task.reportRunId === null ||
          id(value.task.reportRunId)) &&
        integer(value.task.attempts) &&
        value.task.maxAttempts === 2)) &&
    ["idle", "no_source", "running", "deferred", "completed", "abandoned", "failed"].includes(
      value.state,
    ) &&
    (value.reason === null || /^[A-Z][A-Z0-9_]{0,95}$/u.test(value.reason)) &&
    Array.isArray(value.sources) &&
    value.sources.length <= 2 &&
    value.sources.every(
      (source) =>
        exact(source, ["name", "lines"]) &&
        ["memory_summary.md", "MEMORY.md"].includes(source.name) &&
        integer(source.lines),
    ) &&
    exact(value.chunks, ["total", "done", "skipped", "pending"]) &&
    Object.values(value.chunks).every((count) => integer(count)) &&
    integer(value.imported) &&
    integer(value.skipped) &&
    integer(value.modelCalls) &&
    (value.updatedAt === null || integer(value.updatedAt)) &&
    (value.completedAt === null || integer(value.completedAt))
  );
}
function validTranscriptEvent(value) {
  try {
    validateEvent(value);
    return true;
  } catch {
    return false;
  }
}
function validTranscriptSession(value) {
  return (
    own(value) &&
    id(value.id) &&
    typeof value.sessionKey === "string" &&
    id(value.profileId) &&
    (value.title === null || text(value.title, 512, false)) &&
    text(value.status, 64, false) &&
    integer(value.updatedAt) &&
    integer(value.transcriptRevision) &&
    integer(value.eventCount)
  );
}
function validTool(value) {
  return (
    own(value) &&
    id(value.name) &&
    text(value.domain, 128, false) &&
    text(value.description, 4096) &&
    ["read", "write", "confirm", "destructive"].includes(value.risk) &&
    typeof value.enabled === "boolean" &&
    ["allow", "deny"].includes(value.effect)
  );
}
function validSkill(value) {
  return (
    own(value) &&
    id(value.id) &&
    /^[a-z0-9][a-z0-9-]{0,63}$/u.test(value.name) &&
    text(value.version, 128, false) &&
    text(value.description, 4096, false) &&
    ["builtin", "user"].includes(value.source) &&
    hash(value.contentHash) &&
    (value.globalSettingRevision === undefined ||
      (value.source === "builtin" && integer(value.globalSettingRevision, 1))) &&
    Array.isArray(value.requiredTools) &&
    value.requiredTools.every(id) &&
    Array.isArray(value.requiredRuntimeCapabilities) &&
    value.requiredRuntimeCapabilities.every(id) &&
    Array.isArray(value.sourceCompatibility) &&
    value.sourceCompatibility.every((item) =>
      ["shoggoth", "codex", "openclaw", "hermes"].includes(item),
    ) &&
    typeof value.enabled === "boolean" &&
    typeof value.eligible === "boolean" &&
    (value.ineligibleReason === null || text(value.ineligibleReason, 128, false))
  );
}
function validManagementSkill(value) {
  if (value?.source !== "learned") return validSkill(value);
  return (
    validSkill({ ...value, source: "user" }) &&
    text(value.title, 256, false) &&
    integer(value.learnedRevision, 1)
  );
}
function validComputerSession(value) {
  return (
    own(value) &&
    id(value.id) &&
    id(value.profileId) &&
    id(value.workRunId) &&
    Array.isArray(value.allowedApplications) &&
    value.allowedApplications.length >= 1 &&
    value.allowedApplications.length <= 8 &&
    value.allowedApplications.every(
      (bundleId) =>
        typeof bundleId === "string" && /^[A-Za-z0-9][A-Za-z0-9.-]{0,255}$/u.test(bundleId),
    ) &&
    ["starting", "ready", "paused", "closing", "close_failed", "closed", "failed"].includes(
      value.status,
    ) &&
    integer(value.createdAt) &&
    integer(value.updatedAt) &&
    value.updatedAt >= value.createdAt &&
    (value.expiresAt === null ||
      (integer(value.expiresAt) && value.expiresAt >= value.createdAt)) &&
    (value.pauseReason === null || text(value.pauseReason, 128, false))
  );
}
function validComputerStatus(value) {
  if (
    !own(value) ||
    typeof value.available !== "boolean" ||
    (value.driverVersion !== null && !text(value.driverVersion, 64, false)) ||
    (value.contractVersion !== null && !text(value.contractVersion, 64, false)) ||
    !own(value.permissions) ||
    ![value.permissions.accessibility, value.permissions.screenRecording].every(
      (permission) =>
        typeof permission === "boolean" || (value.available === false && permission === null),
    ) ||
    !Array.isArray(value.sessions) ||
    !value.sessions.every(validComputerSession)
  )
    return false;
  if (value.available === false) return text(value.reason, 128, false);
  return !Object.hasOwn(value, "reason");
}

function validateAgentHarnessParams(method, params) {
  if (!METHOD_SET.has(method) || !own(params)) throw protocolError("INVALID_PARAMS");
  const profileId = params.profileId;
  if (
    !id(profileId) &&
    !(["harness.skills.query", "harness.memory.cognition"].includes(method) && profileId === null)
  ) {
    throw protocolError("INVALID_PARAMS");
  }
  let valid = false;
  if (method === "harness.memory.cognition") {
    const fields = ["profileId", "actor", "action"];
    const write = ["add", "update", "trim", "delete"].includes(params.action);
    valid =
      exact(params.actor, ["backendId", "agentId"]) &&
      id(params.actor.backendId) &&
      id(params.actor.agentId) &&
      (params.action === "stage"
        ? profileId === null &&
          exact(params, [...fields, "operationId", "sessionKey", "content"]) &&
          id(params.operationId) &&
          id(params.sessionKey) &&
          text(params.content, 32 * 1024, false)
        : params.action === "list"
          ? exact(params, [...fields, "cursor", "limit"]) &&
            integer(params.cursor) &&
            integer(params.limit, 1, 50)
          : write &&
            exact(params, [
              ...fields,
              "operationId",
              "expectedRevision",
              ...(params.action === "add" ? [] : ["id"]),
              ...(params.action === "delete"
                ? []
                : params.action === "trim"
                  ? ["start", "end"]
                  : ["content"]),
            ]) &&
            id(params.operationId) &&
            integer(params.expectedRevision, 1) &&
            (params.action === "add" || id(params.id)) &&
            (params.action === "trim"
              ? integer(params.start) && integer(params.end, params.start + 1)
              : params.action === "delete" || text(params.content, 2048, false)));
  } else if (
    method === "harness.definition.meta" ||
    method === "harness.tools.list" ||
    method === "harness.skills.usage" ||
    method === "harness.computer.status" ||
    method === "harness.memory.import.status"
  ) {
    valid = exact(params, ["profileId"]);
  } else if (method === "harness.memory.import.report") {
    valid =
      exact(params, ["profileId", "runId", "cursor", "limit", "expectedHash"]) &&
      (params.runId === null || id(params.runId)) &&
      integer(params.cursor) &&
      integer(params.limit, 2, 8000) &&
      (params.expectedHash === null || hash(params.expectedHash)) &&
      (params.cursor === 0 || (params.runId !== null && params.expectedHash !== null));
  } else if (method === "harness.skills.list") {
    valid =
      exact(params, ["profileId", "cursor", "limit"]) &&
      integer(params.cursor, 0) &&
      integer(params.limit, 1, 100);
  } else if (method === "harness.skills.query") {
    valid =
      exact(params, ["profileId", "query", "status", "pageIndex", "limit", "expectedRevision"]) &&
      text(params.query, 256) &&
      // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
      !/[\x00-\x1f\x7f]/u.test(params.query) &&
      ["", "on", "off"].includes(params.status) &&
      integer(params.pageIndex, 0, 100_000) &&
      integer(params.limit, 1, 100) &&
      (params.expectedRevision === null || hash(params.expectedRevision));
  } else if (method === "harness.skills.preview") {
    valid =
      exact(params, ["profileId", "skillId", "source", "version", "cursor", "maxBytes"]) &&
      id(params.skillId) &&
      ["builtin", "user"].includes(params.source) &&
      text(params.version, 128, false) &&
      integer(params.cursor, 0) &&
      integer(params.maxBytes, 1, 32 * 1024);
  } else if (method === "harness.skills.install") {
    valid =
      exact(params, ["profileId", "sourcePath", "operationId", "expectedRevision"]) &&
      text(params.sourcePath, 4096, false) &&
      id(params.operationId) &&
      integer(params.expectedRevision, 1);
  } else if (method === "harness.skills.uninstall") {
    valid =
      exact(params, ["profileId", "skillId", "source", "version", "expectedRevision"]) &&
      id(params.skillId) &&
      params.source === "user" &&
      text(params.version, 128, false) &&
      integer(params.expectedRevision, 1);
  } else if (method === "harness.skills.enable" || method === "harness.skills.global.set") {
    valid =
      exact(params, ["profileId", "skillId", "source", "version", "enabled", "expectedRevision"]) &&
      id(params.skillId) &&
      (method === "harness.skills.global.set"
        ? ["user", "builtin"].includes(params.source)
        : params.source === "builtin") &&
      text(params.version, 128, false) &&
      typeof params.enabled === "boolean" &&
      integer(params.expectedRevision, 1);
  } else if (method === "harness.mcp.list") {
    valid =
      exact(params, ["profileId", "cursor", "limit"]) &&
      integer(params.cursor, 0, 64) &&
      integer(params.limit, 1, 20);
  } else if (method === "harness.mcp.rebind") {
    valid =
      exact(params, ["profileId", "id", "expectedRevision", "command", "cwd", "args"]) &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(params.id) &&
      integer(params.expectedRevision, 1) &&
      text(params.command, 4096, false) &&
      text(params.cwd, 4096, false) &&
      Array.isArray(params.args) &&
      params.args.length <= 64 &&
      params.args.every((arg) => text(arg, 4096));
  } else if (method === "harness.mcp.activate") {
    valid =
      exact(params, ["profileId", "id", "expectedRevision", "activationToken"]) &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(params.id) &&
      integer(params.expectedRevision, 1) &&
      /^[a-f0-9-]{36}$/u.test(params.activationToken);
  } else if (method === "harness.transcript.sessions") {
    valid =
      exact(params, ["profileId", "cursor", "limit"]) &&
      integer(params.cursor, 0) &&
      integer(params.limit, 1, 100);
  } else if (method === "harness.definition.read") {
    valid =
      exact(params, ["profileId", "kind", "revision"]) &&
      KINDS.has(params.kind) &&
      (params.revision === null || integer(params.revision, 1));
  } else if (method === "harness.definition.update") {
    valid =
      exact(params, ["profileId", "kind", "content", "expectedRevision", "reason"]) &&
      KINDS.has(params.kind) &&
      text(params.content) &&
      integer(params.expectedRevision, 1) &&
      (params.reason === null || text(params.reason, 1024));
  } else if (method === "harness.definition.restore") {
    valid =
      exact(params, ["profileId", "revision", "expectedRevision"]) &&
      integer(params.revision, 1) &&
      integer(params.expectedRevision, 1);
  } else if (method === "harness.definition.import.stage") {
    valid =
      exact(params, [
        "profileId",
        "operationId",
        "kind",
        "content",
        "sourceProfileId",
        "sourceRevision",
      ]) &&
      id(params.operationId) &&
      KINDS.has(params.kind) &&
      !["TOOLS", "MEMORY"].includes(params.kind) &&
      text(params.content) &&
      id(params.sourceProfileId) &&
      integer(params.sourceRevision, 1);
  } else if (
    ["harness.definition.import.preview", "harness.definition.import.commit"].includes(method)
  ) {
    valid =
      exact(
        params,
        method.endsWith("commit")
          ? ["profileId", "operationId", "expectedRevision"]
          : ["profileId", "operationId"],
      ) &&
      id(params.operationId) &&
      (!method.endsWith("commit") || integer(params.expectedRevision, 1));
  } else if (method === "harness.memory.list") {
    valid =
      exact(params, ["profileId", "status", "scope", "cursor", "limit"]) &&
      (params.status === null ||
        ["candidate", "active", "superseded", "deleted"].includes(params.status)) &&
      (params.scope === null || ["user", "agent", "project", "workspace"].includes(params.scope)) &&
      integer(params.cursor, 0) &&
      integer(params.limit, 1, 100);
  } else if (method === "harness.memory.explain") {
    valid = exact(params, ["profileId", "id"]) && id(params.id);
  } else if (method === "harness.memory.preferences.list") {
    valid =
      exact(params, ["profileId", "evidenceId"]) &&
      (params.evidenceId === null || id(params.evidenceId));
  } else if (method === "harness.memory.preferences.decide") {
    valid =
      exact(params, [
        "profileId",
        "id",
        "action",
        "operationId",
        "expectedRevision",
        "scope",
        "content",
      ]) &&
      id(params.id) &&
      id(params.operationId) &&
      id(params.expectedRevision) &&
      (params.action === "ignore"
        ? params.scope === null && params.content === null
        : params.action === "confirm" &&
          ["user", "workspace"].includes(params.scope) &&
          text(params.content, 1024, false));
  } else if (method === "harness.memory.candidates.list") {
    valid =
      exact(params, ["profileId", "status", "cursor", "limit", "expectedRevision"]) &&
      ["pending", "accepted", "rejected", "all"].includes(params.status) &&
      integer(params.cursor) &&
      integer(params.limit, 1, 100) &&
      (params.expectedRevision === null || integer(params.expectedRevision));
  } else if (method === "harness.memory.candidates.accept") {
    valid =
      exact(params, ["profileId", "candidateId", "expectedRevision", "expectedMemoryRevision"]) &&
      id(params.candidateId) &&
      integer(params.expectedRevision) &&
      integer(params.expectedMemoryRevision);
  } else if (method === "harness.memory.candidates.acceptMany") {
    valid =
      exact(params, ["profileId", "candidateIds", "expectedRevision", "expectedMemoryRevision"]) &&
      Array.isArray(params.candidateIds) &&
      params.candidateIds.length >= 1 &&
      params.candidateIds.length <= 50 &&
      params.candidateIds.every(id) &&
      new Set(params.candidateIds).size === params.candidateIds.length &&
      integer(params.expectedRevision) &&
      integer(params.expectedMemoryRevision);
  } else if (method === "harness.memory.candidates.reject") {
    valid =
      exact(params, ["profileId", "candidateId", "expectedRevision"]) &&
      id(params.candidateId) &&
      integer(params.expectedRevision);
  } else if (method === "harness.memory.create") {
    valid =
      exact(params, ["profileId", "content", "scope", "expectedRevision"]) &&
      text(params.content, 8 * 1024, false) &&
      params.content.trim().length > 0 &&
      ["user", "agent"].includes(params.scope) &&
      integer(params.expectedRevision, 0);
  } else if (method === "harness.memory.document.write") {
    valid =
      exact(params, ["profileId", "kind", "content", "expectedRevision"]) &&
      ["USER", "MEMORY"].includes(params.kind) &&
      text(params.content, 1024 * 1024) &&
      hash(params.expectedRevision);
  } else if (method === "harness.memory.delete" || method === "harness.memory.undo") {
    valid =
      exact(params, ["profileId", "id", "expectedRevision"]) &&
      id(params.id) &&
      integer(params.expectedRevision, 0);
  } else if (method === "harness.memory.forgetSession") {
    valid =
      exact(params, ["profileId", "sessionId", "expectedRevision"]) &&
      id(params.sessionId) &&
      integer(params.expectedRevision, 0);
  } else if (method === "harness.memory.update") {
    valid =
      exact(params, [
        "profileId",
        "id",
        "content",
        "confidence",
        "validUntil",
        "expectedRevision",
      ]) &&
      id(params.id) &&
      text(params.content, 8 * 1024, false) &&
      typeof params.confidence === "number" &&
      Number.isFinite(params.confidence) &&
      params.confidence >= 0 &&
      params.confidence <= 1 &&
      (params.validUntil === null || integer(params.validUntil, 0)) &&
      integer(params.expectedRevision, 0);
  } else if (method === "harness.transcript.events") {
    valid =
      exact(params, ["profileId", "sessionId", "cursor", "limit"]) &&
      id(params.sessionId) &&
      integer(params.cursor, 0) &&
      integer(params.limit, 1, 100);
  } else if (method === "harness.transcript.context.set") {
    valid =
      exact(params, ["profileId", "sessionId", "eventId", "contextExcluded", "expectedRevision"]) &&
      id(params.sessionId) &&
      id(params.eventId) &&
      typeof params.contextExcluded === "boolean" &&
      integer(params.expectedRevision, 0);
  } else if (method === "harness.tools.permission.set") {
    valid =
      exact(params, ["profileId", "toolName", "effect", "expectedRevision"]) &&
      id(params.toolName) &&
      ["allow", "deny"].includes(params.effect) &&
      integer(params.expectedRevision, 1);
  }
  if (!valid) throw protocolError("INVALID_PARAMS");
  return structuredClone(params);
}

function validateAgentHarnessResult(method, result, params = null) {
  if (!METHOD_SET.has(method) || !own(result)) throw protocolError("HARNESS_RESPONSE_INVALID");
  let encoded;
  try {
    encoded = JSON.stringify(result);
  } catch {
    throw protocolError("HARNESS_RESPONSE_INVALID");
  }
  if (!text(encoded, MAX_RESULT_BYTES)) throw protocolError("HARNESS_RESPONSE_TOO_LARGE");
  let valid = false;
  if (method === "harness.definition.meta") {
    valid =
      validDefinitionSummary(result.current) &&
      Array.isArray(result.history) &&
      result.history.every(validDefinitionSummary) &&
      typeof result.historyHasMore === "boolean" &&
      Array.isArray(result.files) &&
      result.files.every(
        (file) =>
          own(file) &&
          KINDS.has(file.kind) &&
          file.name === `${file.kind}.md` &&
          typeof file.readOnly === "boolean",
      );
  } else if (method === "harness.definition.read") {
    valid =
      KINDS.has(result.kind) &&
      (result.revision === null ||
        integer(result.revision, ["MEMORY", "TOOLS"].includes(result.kind) ? 0 : 1) ||
        hash(result.revision)) &&
      text(result.content) &&
      typeof result.readOnly === "boolean" &&
      (result.localDirectory === undefined ||
        (text(result.localDirectory, 4096, false) && path.isAbsolute(result.localDirectory)));
  } else if (
    [
      "harness.definition.update",
      "harness.definition.restore",
      "harness.definition.import.commit",
    ].includes(method)
  ) {
    valid = validDefinitionSummary(result.current);
  } else if (method === "harness.definition.import.stage") {
    valid = Array.isArray(result.staged) && result.staged.every((kind) => KINDS.has(kind));
  } else if (method === "harness.definition.import.preview") {
    valid =
      integer(result.baseRevision, 1) &&
      Array.isArray(result.changes) &&
      result.changes.every(
        (change) =>
          own(change) &&
          KINDS.has(change.kind) &&
          typeof change.changed === "boolean" &&
          hash(change.beforeHash) &&
          hash(change.afterHash),
      );
  } else if (method === "harness.memory.cognition") {
    valid =
      typeof result.staged === "boolean"
        ? exact(result, ["staged"])
        : result.supported === false
          ? exact(result, ["supported"])
          : result.supported === true &&
            ["management", "chat"].includes(result.access) &&
            integer(result.revision, 1) &&
            own(result.summary) &&
            Object.values(result.summary).every((n) => integer(n)) &&
            typeof result.hasMore === "boolean" &&
            integer(result.nextCursor) &&
            Array.isArray(result.items) &&
            result.items.length <= 50 &&
            result.items.every(
              (row) =>
                own(row) &&
                id(row.id) &&
                id(row.entryId) &&
                integer(row.revision, 1) &&
                text(row.content, MAX_READ_CONTENT_BYTES, false) &&
                Array.isArray(row.facets) &&
                row.facets.every((facet) => /^(0[1-9]|10)$/u.test(facet)) &&
                Array.isArray(row.conflicts) &&
                row.conflicts.every(id) &&
                Array.isArray(row.scenes) &&
                row.scenes.every(id),
            );
  } else if (method === "harness.memory.list") {
    valid = validPage(result, validMemoryItem, true) && validSharedMemory(result.shared);
  } else if (method === "harness.memory.explain") {
    valid = own(result) && validMemoryItem(result.item) && validMemoryEvidence(result.evidence);
  } else if (method === "harness.memory.import.status") {
    valid = validMemoryImportStatus(result);
  } else if (method === "harness.memory.import.report") {
    valid =
      typeof result.applicable === "boolean" &&
      (!result.applicable
        ? exact(result, ["applicable"])
        : exact(result, [
            "applicable",
            "jobId",
            "runId",
            "attempt",
            "runStatus",
            "finishedAt",
            "reportedOutcome",
            "reportHash",
            "text",
            "nextCursor",
            "hasMore",
          ]) &&
          (result.jobId === null || id(result.jobId)) &&
          (result.runId === null || id(result.runId)) &&
          (result.attempt === null || integer(result.attempt, 1, 2)) &&
          (result.runStatus === null ||
            ["completed", "failed", "canceled", "interrupted", "skipped"].includes(
              result.runStatus,
            )) &&
          (result.finishedAt === null || integer(result.finishedAt)) &&
          [null, "completed", "failed"].includes(result.reportedOutcome) &&
          (result.reportHash === null || hash(result.reportHash)) &&
          text(result.text) &&
          (result.nextCursor === null || integer(result.nextCursor, 1)) &&
          typeof result.hasMore === "boolean" &&
          result.hasMore === (result.nextCursor !== null) &&
          (result.runId === null
            ? result.attempt === null &&
              result.runStatus === null &&
              result.finishedAt === null &&
              result.reportedOutcome === null &&
              result.reportHash === null &&
              result.text === "" &&
              !result.hasMore
            : result.jobId !== null && result.attempt !== null && result.runStatus !== null) &&
          (result.reportHash !== null || (result.text === "" && result.reportedOutcome === null)) &&
          (!result.hasMore ||
            (result.runId !== null && result.reportHash !== null && result.text.length > 0)) &&
          (!params ||
            ((params.runId === null || params.runId === result.runId) &&
              (params.expectedHash === null || params.expectedHash === result.reportHash) &&
              result.text.length <= params.limit &&
              (result.nextCursor === null ||
                result.nextCursor === params.cursor + result.text.length))));
  } else if (method === "harness.memory.preferences.list") {
    valid =
      exact(result, ["enabled", "items"]) &&
      typeof result.enabled === "boolean" &&
      Array.isArray(result.items) &&
      result.items.length <= 32 &&
      result.items.every(
        (item) =>
          exact(item, ["id", "revision", "workspace", "content", "count", "evidence"]) &&
          id(item.id) &&
          id(item.revision) &&
          text(item.workspace) &&
          text(item.content, 1024, false) &&
          integer(item.count, 3) &&
          Array.isArray(item.evidence) &&
          (item.id === params?.evidenceId || !item.evidence.length) &&
          item.evidence.every(
            (e) =>
              exact(e, ["sessionId", "eventId", "day", "quote"]) &&
              id(e.sessionId) &&
              id(e.eventId) &&
              text(e.day, 10) &&
              text(e.quote, 1024, false),
          ),
      );
  } else if (method === "harness.memory.preferences.decide") {
    valid =
      exact(result, ["action", "memoryId"]) &&
      (result.action === "ignore"
        ? result.memoryId === null
        : result.action === "confirm" && id(result.memoryId));
  } else if (method === "harness.memory.candidates.list") {
    valid =
      own(result) &&
      integer(result.revision) &&
      Array.isArray(result.items) &&
      result.items.length <= 100 &&
      result.items.every(validReviewCandidate) &&
      validCandidateUsage(result.usage) &&
      (result.nextCursor === null || integer(result.nextCursor)) &&
      typeof result.hasMore === "boolean";
  } else if (method === "harness.memory.candidates.accept") {
    valid =
      own(result) &&
      integer(result.revision) &&
      validReviewCandidate(result.candidate) &&
      result.candidate.status === "accepted" &&
      validMemoryItem(result.memoryItem) &&
      result.memoryItem.status === "active" &&
      result.candidate.acceptedMemoryId === result.memoryItem.id &&
      integer(result.memoryRevision) &&
      own(result.viewStatus) &&
      (!params ||
        (result.candidate.id === params.candidateId &&
          result.candidate.profileId === params.profileId &&
          result.memoryItem.id === `reviewed-${params.candidateId}` &&
          result.memoryItem.profileId === params.profileId));
  } else if (method === "harness.memory.candidates.acceptMany") {
    valid =
      own(result) &&
      integer(result.revision) &&
      Array.isArray(result.acceptedCandidateIds) &&
      result.acceptedCandidateIds.length >= 1 &&
      result.acceptedCandidateIds.length <= 50 &&
      result.acceptedCandidateIds.every(id) &&
      new Set(result.acceptedCandidateIds).size === result.acceptedCandidateIds.length &&
      Array.isArray(result.acceptedMemoryIds) &&
      result.acceptedMemoryIds.length === result.acceptedCandidateIds.length &&
      result.acceptedMemoryIds.every(id) &&
      new Set(result.acceptedMemoryIds).size === result.acceptedMemoryIds.length &&
      integer(result.memoryRevision) &&
      own(result.viewStatus) &&
      (!params ||
        (result.acceptedCandidateIds.length === params.candidateIds.length &&
          result.acceptedCandidateIds.every(
            (id, index) =>
              id === params.candidateIds[index] &&
              result.acceptedMemoryIds[index] === `reviewed-${id}`,
          )));
  } else if (method === "harness.memory.candidates.reject") {
    valid =
      own(result) &&
      integer(result.revision) &&
      validReviewCandidate(result.candidate) &&
      result.candidate.status === "rejected" &&
      (!params ||
        (result.candidate.id === params.candidateId &&
          result.candidate.profileId === params.profileId));
  } else if (method === "harness.memory.undo") {
    valid =
      exact(result, ["revision", "item", "restored"]) &&
      integer(result.revision) &&
      validMemoryItem(result.item) &&
      result.item.status === "deleted" &&
      (result.restored === null ||
        (validMemoryItem(result.restored) && result.restored.status === "active"));
  } else if (method === "harness.memory.document.write") {
    valid =
      exact(result, ["kind", "name", "revision", "memoryRevision"]) &&
      ["USER", "MEMORY"].includes(result.kind) &&
      result.name === `${result.kind}.md` &&
      hash(result.revision) &&
      integer(result.memoryRevision);
  } else if (method === "harness.memory.forgetSession") {
    valid =
      exact(result, ["revision", "forgotten"]) &&
      integer(result.revision) &&
      integer(result.forgotten);
  } else if (
    ["harness.memory.create", "harness.memory.update", "harness.memory.delete"].includes(method)
  ) {
    valid =
      integer(result.revision) &&
      (method === "harness.memory.create"
        ? validMemoryItem(result.item) && result.item.status === "active"
        : result.item === null || validMemoryItem(result.item));
  } else if (method === "harness.transcript.sessions") {
    valid = validPage(result, validTranscriptSession);
  } else if (method === "harness.transcript.events") {
    valid = validPage(result, validTranscriptEvent, true);
  } else if (method === "harness.transcript.context.set") {
    valid = integer(result.revision) && validTranscriptEvent(result.event);
  } else if (method === "harness.tools.list") {
    valid =
      hash(result.registryRevision) &&
      integer(result.revision, 1) &&
      Array.isArray(result.tools) &&
      result.tools.every(validTool);
  } else if (method === "harness.tools.permission.set") {
    valid =
      integer(result.revision, 1) && Array.isArray(result.tools) && result.tools.every(validTool);
  } else if (method === "harness.skills.list") {
    valid =
      hash(result.registryRevision) &&
      integer(result.registryVersion, 1) &&
      integer(result.profileRevision, 1) &&
      validPage(result, validSkill);
  } else if (method === "harness.skills.query") {
    valid =
      hash(result.registryRevision) &&
      integer(result.registryVersion, 1) &&
      integer(result.profileRevision, 1) &&
      hash(result.queryRevision) &&
      integer(result.pageIndex, 0, 100_000) &&
      integer(result.pageCount, 1) &&
      result.pageIndex < result.pageCount &&
      integer(result.total) &&
      integer(result.enabledCount, 0, result.total) &&
      integer(result.usedCount, 0, result.total) &&
      typeof result.usageSupported === "boolean" &&
      integer(result.matchCount, 0, result.total) &&
      Array.isArray(result.items) &&
      result.items.length <= 100 &&
      result.items.every(
        (item) =>
          validManagementSkill(item) &&
          item.backendId === "shoggoth" &&
          id(item.profileId) &&
          id(item.agentId) &&
          (item.agentName === undefined || text(item.agentName, 256, false)) &&
          text(item.category, 128) &&
          text(item.emoji, 16) &&
          item.registryRevision === result.registryRevision &&
          item.registryVersion === result.registryVersion &&
          (params?.profileId === null
            ? integer(item.profileRevision, 1)
            : item.profileRevision === result.profileRevision) &&
          integer(item.usageCount) &&
          own(item.usageAgents) &&
          Object.entries(item.usageAgents).every(
            ([agentId, count]) => id(agentId) && integer(count, 1),
          ),
      );
  } else if (method === "harness.skills.preview") {
    valid =
      validSkill(result.skill) &&
      text(result.content, 32 * 1024, false) &&
      integer(result.nextCursor, 0) &&
      typeof result.hasMore === "boolean";
  } else if (method === "harness.skills.install" || method === "harness.skills.uninstall") {
    valid = integer(result.registryRevision, 1) && validSkill(result.skill);
  } else if (method === "harness.skills.enable") {
    valid = integer(result.profileRevision, 1) && validSkill(result.skill);
  } else if (method === "harness.skills.global.set") {
    valid = integer(result.registryRevision, 1) && validSkill(result.skill);
  } else if (method === "harness.skills.usage") {
    valid =
      result.supported === true &&
      own(result.skills) &&
      Object.entries(result.skills).every(
        ([name, agents]) =>
          /^[a-z0-9][a-z0-9-]{0,63}$/u.test(name) &&
          own(agents) &&
          Object.entries(agents).every(([agent, count]) => id(agent) && integer(count, 1)),
      );
  } else if (method === "harness.mcp.list") {
    valid =
      integer(result.revision, 1) &&
      integer(result.totalDisabled, 0, 64) &&
      Array.isArray(result.items) &&
      result.items.length <= 20 &&
      result.items.every(
        (item) =>
          own(item) &&
          /^[a-z0-9][a-z0-9-]{0,63}$/u.test(item.id) &&
          text(item.name, 256, false) &&
          text(item.commandLabel, 128, false) &&
          text(item.cwdLabel, 128, false) &&
          integer(item.argCount, 0, 64) &&
          integer(item.updatedAt),
      ) &&
      integer(result.nextCursor, 0, 64) &&
      typeof result.hasMore === "boolean";
  } else if (method === "harness.mcp.rebind") {
    valid =
      integer(result.revision, 1) &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(result.id) &&
      result.enabled === false &&
      /^[a-f0-9-]{36}$/u.test(result.activationToken);
  } else if (method === "harness.mcp.activate") {
    valid =
      integer(result.revision, 1) &&
      /^[a-z0-9][a-z0-9-]{0,63}$/u.test(result.id) &&
      result.enabled === true &&
      integer(result.toolCount);
  } else if (method === "harness.computer.status") {
    valid = validComputerStatus(result);
  }
  if (!valid) throw protocolError("HARNESS_RESPONSE_INVALID");
  return structuredClone(result);
}

function mapAgentHarnessError(error) {
  let code;
  try {
    code = error?.code;
  } catch {}
  if (code === "MEMORY_REVISION_CONFLICT" || code === "TRANSCRIPT_REVISION_CONFLICT") {
    code = "HARNESS_REVISION_CONFLICT";
  }
  if (code === "SKILL_PROFILE_NOT_FOUND") code = "HARNESS_PROFILE_NOT_FOUND";
  if (
    [
      "SKILL_INSTRUCTIONS_INVALID",
      "SKILL_TEXT_INVALID",
      "SKILL_PATH_INVALID",
      "SKILL_PACKAGE_NOT_FOUND",
      "UNSAFE_HARDLINK",
      "UNSAFE_OWNER",
      "UNSAFE_PATH",
      "UNSAFE_SYMLINK",
    ].includes(code)
  )
    code = "SKILL_MANIFEST_INVALID";
  if (code === "SKILL_REVISION_CHANGED") code = "SKILL_REGISTRY_REVISION_CONFLICT";
  if (!Object.hasOwn(PUBLIC_MESSAGES, code)) code = "INTERNAL_ERROR";
  return Object.freeze({ code, message: PUBLIC_MESSAGES[code] });
}

module.exports = {
  AGENT_HARNESS_METHODS,
  MAX_RESULT_BYTES,
  PUBLIC_MESSAGES,
  mapAgentHarnessError,
  validateAgentHarnessParams,
  validateAgentHarnessResult,
};
