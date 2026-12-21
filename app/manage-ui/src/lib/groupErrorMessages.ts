import type { RuntimeFailureDetail } from "../types";
import { translateGatewayError, translateKnownErrorCode } from "./gatewayErrors";

type TFn = (key: string, opts?: Record<string, unknown>) => string;

// Keep the existing 11 specific group turn failure i18n keys intact so UI tests and copy remain consistent.
export const TURN_FAILURE_KEYS: Record<string, string> = {
  GROUP_TURN_INTERACTION_UNSUPPORTED: "groupChat.event.needsInteraction",
  GROUP_TURN_NO_ANSWER: "groupChat.event.noAnswer",
  GROUP_TURN_TIMEOUT: "groupChat.event.timeout",
  RUNTIME_ATTACHMENT_UNSUPPORTED: "groupChat.event.attachmentUnsupported",
  CHAT_LOCAL_FILE_UNREADABLE: "groupChat.event.localAttachmentUnreadable",
  RUNTIME_ATTACHMENT_RECOVERY_REQUIRED: "groupChat.event.attachmentRecoveryRequired",
  GROUP_EXTERNAL_START_UNCONFIRMED: "groupChat.event.unconfirmed",
  GROUP_EXTERNAL_RUN_LOST: "groupChat.event.runLost",
  HERMES_EXECUTION_FAILED: "groupChat.event.backendFailed",
  OPENCLAW_RUN_FAILED: "groupChat.event.backendFailed",
  OPENCLAW_RUN_TIMED_OUT: "groupChat.event.backendFailed",
};

const GROUP_TURN_ERROR_MAP: Record<string, string> = {
  // Generic runtime turn failures
  RUNTIME_TURN_FAILED: "generic",
  CODEX_TURN_FAILED: "generic",
  ANTIGRAVITY_TURN_FAILED: "generic",
  GROUP_TURN_FAILED: "generic",
  RUN_FAILED: "generic",

  // Auth & account
  AUTH_REQUIRED: "auth",
  RUNTIME_AUTH_REQUIRED: "auth",
  ACCOUNT_NOT_AUTHENTICATED: "auth",
  ANTIGRAVITY_ONBOARDING_REQUIRED: "auth",
  ANTIGRAVITY_ELIGIBILITY_FAILED: "auth",
  RUNTIME_AUTH_STATUS_UNAVAILABLE: "authUnavailable",
  CODEX_NATIVE_AUTH_READ_FAILED: "authUnavailable",
  ACCOUNT_AUTH_UNKNOWN: "authUnavailable",
  RUNTIME_START_RUNTIME_AUTHENTICATION_FAILED: "authUnavailable",
  CODEX_START_RUNTIME_AUTHENTICATION_FAILED: "authUnavailable",

  // Quota, rate limit, spending, upstream
  RUNTIME_QUOTA_EXHAUSTED: "quota",
  RUNTIME_SPENDING_LIMIT_REACHED: "spendingLimit",
  RUNTIME_ACCOUNT_BLOCKED: "accountBlocked",
  RUNTIME_RATE_LIMITED: "rateLimited",
  RUNTIME_UPSTREAM_UNAVAILABLE: "upstreamUnavailable",
  ANTIGRAVITY_ACP_REMOTE_ERROR: "upstreamUnavailable",
  ANTIGRAVITY_NETWORK_UNAVAILABLE: "network",
  ANTIGRAVITY_REGION_UNSUPPORTED: "regionUnsupported",

  // Model & settings
  GROUP_CHAT_MODEL_UNAVAILABLE: "modelUnavailable",
  RUNTIME_MODEL_UNAVAILABLE: "modelUnavailable",
  CHAT_SESSION_MODEL_NOT_AVAILABLE: "modelUnavailable",
  MODEL_ROUTE_UNSUPPORTED: "modelUnavailable",
  SESSION_MODEL_PROVIDER_UNAVAILABLE: "modelUnavailable",
  SESSION_MODEL_PROVIDER_INVALID: "modelUnavailable",
  GROUP_CHAT_MODEL_CATALOG_UNAVAILABLE: "modelCatalogUnavailable",
  RUNTIME_MODEL_CATALOG_UNAVAILABLE: "modelCatalogUnavailable",
  RUNTIME_MODEL_CATALOG_INVALID: "modelCatalogUnavailable",
  RUNTIME_MODEL_CATALOG_TOO_LARGE: "modelCatalogUnavailable",
  RUNTIME_MODEL_SETTINGS_INVALID: "modelSettingsInvalid",
  CHAT_SESSION_MODEL_SETTINGS_INVALID: "modelSettingsInvalid",
  EXECUTION_CONTRACT_STALE: "modelSettingsInvalid",
  RUNTIME_ACCOUNT_BINDING_CONFLICT: "modelSettingsInvalid",
  RUNTIME_HOOK_SCOPE_CONFLICT: "modelSettingsInvalid",

  // Connection, process interruption & outcome unknown
  RUNTIME_CONNECTION_LOST: "connectionLost",
  RUNTIME_HOST_RESTARTED: "connectionLost",
  CODEX_HOST_TERMINATED: "connectionLost",
  PI_PROCESS_CLOSED: "connectionLost",
  DEEPSEEK_HARNESS_PROCESS_CLOSED: "connectionLost",
  ANTIGRAVITY_PROCESS_EXIT_INVALID: "connectionLost",
  ANTIGRAVITY_ACP_WRITE_FAILED: "connectionLost",
  ANTIGRAVITY_ACP_STDIN_CLOSED: "connectionLost",
  GROK_ACP_WRITE_FAILED: "connectionLost",
  GROK_ACP_STDIN_CLOSED: "connectionLost",
  SERVICE_DISCONNECTED: "connectionLost",
  SERVICE_RESTARTED: "connectionLost",
  RUNTIME_TURN_INTERRUPTED: "interrupted",
  GROUP_TURN_INTERRUPTED: "interrupted",
  GROUP_TURN_CANCELED: "interrupted",
  GROUP_TURN_SKIPPED: "interrupted",
  RUN_CANCELED: "interrupted",
  RUNTIME_TURN_OUTCOME_UNKNOWN: "outcomeUnknown",
  RUNTIME_TURN_ACCEPTANCE_UNKNOWN: "outcomeUnknown",
  RUNTIME_SESSION_ACCEPTANCE_UNKNOWN: "outcomeUnknown",
  RUNTIME_SESSION_RECOVERY_HISTORY_REQUIRED: "outcomeUnknown",
  CODEX_TERMINAL_RECONCILIATION_FAILED: "outcomeUnknown",
  RUNTIME_RECOVERY_UNAVAILABLE: "outcomeUnknown",
  EXECUTION_CONTRACT_LOST: "outcomeUnknown",
  GROUP_TURN_EXECUTION_UNCONFIRMED: "outcomeUnknown",
  GROUP_TURN_RESULT_EMPTY: "outcomeUnknown",
  GROUP_TURN_RESULT_UNAVAILABLE: "outcomeUnknown",

  // Timeouts
  PI_TURN_TIMEOUT: "timeout",
  OPENCODE_POLL_TIMEOUT: "connectionLost",
  OPENCODE_TURN_TIMEOUT: "timeout",
  ANTIGRAVITY_TURN_TIMEOUT: "timeout",
  ANTIGRAVITY_ACP_REQUEST_TIMEOUT: "timeout",
  GROK_ACP_REQUEST_TIMEOUT: "timeout",
  DEEPSEEK_HARNESS_REQUEST_TIMEOUT: "timeout",
  FRAME_TIMEOUT: "timeout",
  REQUEST_TIMEOUT: "timeout",
  CODEX_INPUT_TIMEOUT: "timeout",
  CODEX_PROMPT_TIMEOUT: "timeout",
  ANTIGRAVITY_APPROVAL_TIMEOUT: "timeout",

  // Context, size & limits
  CONTEXT_COMPACTION_REQUIRED: "contextFull",
  CONTEXT_TRANSPORT_EXCEEDED: "contextFull",
  CONTEXT_RECORD_TOO_LARGE: "contextFull",
  CONTEXT_HANDOFF_INTERRUPTED: "contextFull",
  CONTEXT_CONTINUATION_DETAILS_REQUIRED: "contextFull",
  CONTEXT_CONTINUATION_SOURCE_UNAVAILABLE: "contextFull",
  CONTEXT_CONTINUATION_SOURCE_TOO_LARGE: "inputTooLarge",
  CONTEXT_CONTINUATION_REVIEW_INTERRUPTED: "interrupted",
  CONTEXT_SOURCE_STALE: "interrupted",
  CONTEXT_MEMORY_READ_UNAVAILABLE: "memoryFailed",
  CONTEXT_MEMORY_VERIFICATION_TIMEOUT: "memoryFailed",
  CONTEXT_BORROWED_MEMORY_REVOKED: "memoryFailed",
  CONTEXT_CONTENT_UNAVAILABLE: "contextFull",
  CONTEXT_CONTENT_CORRUPT: "contextFull",
  PRODUCT_CONTEXT_INVALID: "contextFull",
  PRODUCT_CONTEXT_UNAVAILABLE: "contextFull",
  PRODUCT_CONTEXT_DISABLED: "contextFull",
  PRODUCT_CONTEXT_FAILED: "contextFull",
  PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE: "contextFull",
  PRODUCT_CONTEXT_BREAKDOWN_UNAVAILABLE: "contextFull",
  RUNTIME_FACTS_UNKNOWN: "startFailed",
  PROFILE_MODEL_CATALOG_UNAVAILABLE: "modelCatalogUnavailable",
  CHAT_RUNTIME_HISTORY_CAPACITY: "contextFull",
  CHAT_RUNTIME_SWITCH_PENDING: "busy",
  CODEX_DESKTOP_CONTEXT_CHANGED: "contextFull",
  CODEX_DESKTOP_NOT_FOUND: "startFailed",
  CODEX_DESKTOP_HISTORY_UNAVAILABLE: "startFailed",
  CODEX_DESKTOP_OWNER_UNAVAILABLE: "startFailed",
  ANTIGRAVITY_CONTEXT_CHECKPOINT_FAILED: "contextFull",
  RUNTIME_COMPACTION_FAILED: "contextFull",
  RUNTIME_COMPACTION_TIMEOUT: "contextFull",
  RUNTIME_COMPACTION_ACCEPTANCE_UNKNOWN: "contextFull",
  RUNTIME_COMPACTION_UNSUPPORTED: "contextFull",
  CONTEXT_INPUT_TOO_LARGE: "inputTooLarge",
  CONTEXT_INPUT_TRANSPORT_TOO_LARGE: "inputTooLarge",
  CHAT_SEND_TOO_LARGE: "inputTooLarge",
  FRAME_TOO_LARGE: "inputTooLarge",
  ANTIGRAVITY_ACP_OUTBOUND_FRAME_TOO_LARGE: "inputTooLarge",
  GROK_ACP_OUTBOUND_FRAME_TOO_LARGE: "inputTooLarge",
  RUNTIME_OUTPUT_LIMIT_EXCEEDED: "outputTooLarge",
  RUNTIME_MAX_TOKENS: "maxTokens",
  RUNTIME_MAX_TURN_REQUESTS: "maxRequests",
  RUNTIME_REFUSED: "refused",

  // Permissions, workspace, busy
  RUNTIME_PERMISSION_REQUIRED: "permissionRequired",
  RUNTIME_PERMISSION_POLICY_CONFLICT: "permissionRequired",
  RUNTIME_APPROVAL_UNAVAILABLE: "permissionRequired",
  PERMISSION_ENFORCEMENT_UNPROVEN: "permissionRequired",
  POLICY_REJECTED: "permissionRequired",
  RUNTIME_WORKSPACE_UNAVAILABLE: "workspaceUnavailable",
  WORKSPACE_RESOLUTION_FAILED: "workspaceUnavailable",
  WORKSPACE_REQUIRED: "workspaceUnavailable",
  RUNTIME_SESSION_BUSY: "busy",
  RUNTIME_SESSION_WRITER_BUSY: "busy",
  CODEX_DESKTOP_BUSY: "busy",
  THREAD_ACTIVE_TURN_CONFLICT: "busy",
  SESSION_BUSY: "busy",

  // Startup, CLI, protocol & tools
  GROUP_TURN_START_FAILED: "startFailed",
  RUNTIME_START_FAILED: "startFailed",
  RUNTIME_START_RUNTIME_ACQUIRE_FAILED: "startFailed",
  RUNTIME_START_PROCESS_SPAWN_FAILED: "startFailed",
  RUNTIME_START_RPC_INITIALIZE_FAILED: "startFailed",
  RUNTIME_START_SESSION_START_OR_RESUME_FAILED: "startFailed",
  RUNTIME_START_TURN_START_FAILED: "startFailed",
  CODEX_START_FAILED: "startFailed",
  CODEX_START_RUNTIME_ACQUIRE_FAILED: "startFailed",
  CODEX_START_PROCESS_SPAWN_FAILED: "startFailed",
  CODEX_START_RPC_INITIALIZE_FAILED: "startFailed",
  CODEX_START_SESSION_START_OR_RESUME_FAILED: "startFailed",
  CODEX_START_TURN_START_FAILED: "startFailed",
  PI_RPC_STARTUP_TIMEOUT: "startFailed",
  DEEPSEEK_HARNESS_STARTUP_TIMEOUT: "startFailed",
  ANTIGRAVITY_STARTUP_TIMEOUT: "startFailed",
  CODEX_RUNTIME_CLEANUP_INCOMPLETE: "startFailed",
  EXECUTION_BINDING_UNAVAILABLE: "startFailed",
  RUNTIME_REQUEST_NOT_SENT: "startFailed",
  ANTIGRAVITY_MCP_UNAVAILABLE: "toolsUnavailable",
  RUNTIME_START_BOOTSTRAP_ROLE_FAILED: "toolsUnavailable",
  RUNTIME_START_MCP_INITIALIZE_FAILED: "toolsUnavailable",
  CODEX_START_BOOTSTRAP_ROLE_FAILED: "toolsUnavailable",
  CODEX_START_MCP_INITIALIZE_FAILED: "toolsUnavailable",
  PI_TOOL_DESCRIPTION_TOO_LARGE: "toolsUnavailable",
  PI_TOOL_CATALOG_TOO_LARGE: "toolsUnavailable",
  ANTIGRAVITY_ACP_NOT_INSTALLED: "cliNotInstalled",
  ANTIGRAVITY_ACP_INTEGRITY_FAILED: "cliNotInstalled",
  ANTIGRAVITY_ACP_PLATFORM_UNSUPPORTED: "cliNotInstalled",
  CODEX_SYSTEM_BINARY_NOT_FOUND: "cliNotInstalled",
  RUNTIME_NOT_INSTALLED: "cliNotInstalled",
  NATIVE_RUNTIME_DISABLED: "cliNotInstalled",
  BINDING_DISABLED: "cliNotInstalled",
  RUNTIME_RELEASE_DISABLED: "cliNotInstalled",
  RUNTIME_INCOMPATIBLE: "cliIncompatible",
  CODEX_RUNTIME_VERSION_MISMATCH: "cliIncompatible",
  CODEX_RUNTIME_VERSION_PROBE_FAILED: "cliIncompatible",
  RUNTIME_PROTOCOL_ERROR: "protocolError",
  CODEX_SCHEMA_ERROR: "protocolError",
  MALFORMED_JSON: "protocolError",
  INCOMPLETE_FRAME: "protocolError",
  MULTIPLE_REQUESTS: "protocolError",

  // External & remote host
  GROUP_EXTERNAL_UNAVAILABLE: "externalUnavailable",
  GROUP_EXTERNAL_SESSION_LOST: "externalSessionLost",
  GROUP_EXTERNAL_RESPONSE_MISMATCH: "externalUncertain",
  GROUP_HOST_AUTH_FAILED: "hostAuthFailed",
  GROUP_HOST_UNAVAILABLE: "hostUnavailable",
  GROUP_HOST_REMOTE_DISABLED: "hostUnavailable",
  GROUP_HOST_IDENTITY_MISMATCH: "hostIdentityMismatch",
  GROUP_HOST_CONFIG_INVALID: "hostIdentityMismatch",
  GROUP_HOST_OWNER_CHANGED: "hostLeaseChanged",
  GROUP_HOST_LEASE_EXPIRED: "hostLeaseChanged",
  GROUP_HOST_GRANT_REVOKED: "hostLeaseChanged",
  GROUP_HOST_CAPACITY: "hostCapacity",
  GROUP_HOST_AGENT_MISSING: "hostAgentMissing",
  GROUP_HOST_AGENT_INVALID: "hostAgentMissing",

  // Attachment fallback
  ATTACHMENT_UNSUPPORTED: "inputTooLarge",
  CHAT_ATTACHMENT_INVALID: "inputTooLarge",
  CHAT_ATTACHMENT_DELIVERY_FAILED: "workspaceUnavailable",
};

const GENERIC_FAILURE_CODES = new Set([
  "",
  "RUNTIME_TURN_FAILED",
  "CODEX_TURN_FAILED",
  "ANTIGRAVITY_TURN_FAILED",
  "GROUP_TURN_START_FAILED",
  "GROUP_TURN_FAILED",
  "RUN_FAILED",
]);

const JOURNAL_CODES = new Set([
  "GROUP_DRAFT_CONFLICT",
  "GROUP_JOURNAL_ALREADY_OPEN",
  "GROUP_JOURNAL_BLOCKED",
  "GROUP_JOURNAL_CALLER_REQUIRED",
  "GROUP_JOURNAL_CALLER_RETIRED",
  "GROUP_JOURNAL_COMMIT_UNKNOWN",
  "GROUP_JOURNAL_CORRUPT",
  "GROUP_JOURNAL_FULL",
  "GROUP_JOURNAL_INVALID",
  "GROUP_JOURNAL_MIGRATED",
  "GROUP_JOURNAL_NATIVE_UNAVAILABLE",
  "GROUP_JOURNAL_OWNER_CHANGED",
  "GROUP_JOURNAL_RECOVERY_CHANGED",
  "GROUP_JOURNAL_RECOVERY_UNAVAILABLE",
  "GROUP_JOURNAL_SCOPE_UNAVAILABLE",
  "GROUP_JOURNAL_UNAVAILABLE",
  "GROUP_JOURNAL_UNSAFE_PATH",
  "GROUP_JOURNAL_WRITE_FAILED",
  "GROUP_SEND_LOOKUP_IDENTITY_MISMATCH",
  "GROUP_SEND_LOOKUP_UNKNOWN",
  "GROUP_SEND_LOOKUP_UNVERIFIED",
  "GROUP_SEND_NOT_FOUND",
  "GROUP_SEND_PAYLOAD_CONFLICT",
]);

// Exact Chinese PUBLIC_MESSAGES strings from group-chat-protocol.js -> code, so English UI switches cleanly.
const PROTOCOL_ZH_TO_CODE = new Map<string, string>([
  ["远程群宿主暂未启用", "GROUP_HOST_REMOTE_DISABLED"],
  ["群宿主连接参数无效", "GROUP_HOST_CONFIG_INVALID"],
  ["群宿主身份不匹配，请核对设备与成员", "GROUP_HOST_IDENTITY_MISMATCH"],
  ["群宿主认证失败", "GROUP_HOST_AUTH_FAILED"],
  ["群宿主当前不可用", "GROUP_HOST_UNAVAILABLE"],
  ["这台设备已失去群宿主的写入租约", "GROUP_HOST_OWNER_CHANGED"],
  ["群宿主租约已过期，正在核对原运行", "GROUP_HOST_LEASE_EXPIRED"],
  ["这个群已停止，不能启动新执行", "GROUP_HOST_GROUP_STOPPED"],
  ["原会话准备结果待核对，尚未重复启动", "GROUP_HOST_PREPARATION_PENDING"],
  ["群聊参数无效", "GROUP_CHAT_INVALID"],
  ["群聊服务暂不可用", "GROUP_CHAT_UNAVAILABLE"],
  ["群聊不存在", "GROUP_CHAT_NOT_FOUND"],
  ["群聊已归档", "GROUP_CHAT_ARCHIVED"],
  ["群聊已删除或正在停止执行，不能再进行新动作", "GROUP_CHAT_DELETED"],
  ["只有正在删除的群才能强制删除", "GROUP_CHAT_FORCE_DELETE_CONFLICT"],
  ["群聊已被更新，请刷新后重试", "GROUP_CHAT_REVISION_CONFLICT"],
  ["同一次操作的内容发生了变化", "GROUP_CHAT_OPERATION_CONFLICT"],
  ["这条消息的重传内容与原消息不一致", "GROUP_CHAT_MESSAGE_CONFLICT"],
  ["群设置已变化，请核对原输入后重新发送", "GROUP_CHAT_POLICY_CONFLICT"],
  ["群设置已变化或尚未确认，请刷新并核对原输入后重新发送", "GROUP_CHAT_POLICY_CHANGED"],
  ["群聊所属实例已变化，请核对原发送记录", "GROUP_CHAT_OWNER_CHANGED"],
  ["群成员需要 2–32 位", "GROUP_CHAT_MEMBER_LIMIT"],
  ["这个 Agent 已经在群里", "GROUP_CHAT_MEMBER_DUPLICATE"],
  ["群成员不存在或已移除", "GROUP_CHAT_MEMBER_NOT_FOUND"],
  ["这个后端的 Agent 暂不支持入群", "GROUP_CHAT_MEMBER_UNSUPPORTED"],
  ["多 Agent 群聊已在设置中关闭", "GROUP_CHAT_DISABLED"],
  ["Agent 不存在或未启用", "GROUP_CHAT_PROFILE_UNAVAILABLE"],
  [
    "所选模型当前不可用，请在成员设置中重新选择或跟随 Agent 默认模型",
    "GROUP_CHAT_MODEL_UNAVAILABLE",
  ],
  ["暂时无法读取该成员的模型目录，请重试", "GROUP_CHAT_MODEL_CATALOG_UNAVAILABLE"],
  ["这位成员现在没有可以重试的回合", "GROUP_CHAT_NOTHING_TO_RETRY"],
  ["待答请求已达上限，请等待或停止已有请求后再发送", "GROUP_CHAT_QUEUE_LIMIT"],
  ["关联的讨论不存在或不属于这个群", "GROUP_CHAT_REQUEST_NOT_FOUND"],
  ["完整结果或分页位置不匹配，请重新读取", "GROUP_RESULT_MISMATCH"],
  ["结果内容无效", "GROUP_RESULT_INVALID"],
  ["群聊快照已过期，请重新读取最新状态", "GROUP_CHAT_RESPONSE_EXPIRED"],
  ["群聊内容过多，暂时无法读取完整状态", "GROUP_CHAT_RESPONSE_TOO_LARGE"],
  ["被引用的消息不存在", "GROUP_CHAT_REPLY_NOT_FOUND"],
  ["附件无效，或者还没有上传完成", "GROUP_CHAT_ATTACHMENT_INVALID"],
  ["本地附件无法打开。请重新选择文件。", "CHAT_LOCAL_FILE_UNREADABLE"],
  ["这个请求已经失效，请查看最新状态", "GROUP_CHAT_INTERACTION_EXPIRED"],
  ["回应内容不符合这个请求", "GROUP_CHAT_INTERACTION_INVALID"],
  ["任务不存在", "GROUP_TASK_NOT_FOUND"],
  ["群聊数据需要恢复核对", "GROUP_CHAT_STORE_CORRUPT"],
  ["群聊记录需要恢复，请重新启动 Shoggoth 后核对原消息", "SERVICE_RECOVERY_REQUIRED"],
  [
    "群聊记录需要恢复，请在「设置 → 后台服务」修复或重启后台（或按 ⌘Q 退出并重开 Shoggoth）后核对原消息",
    "SERVICE_RECOVERY_REQUIRED",
  ],
]);
const PROTOCOL_CODES = new Set(PROTOCOL_ZH_TO_CODE.values());
const BARE_ERROR_CODE = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$/u;

function compactDiagnostic(text: string, max = 140): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  const chars = [...flat];
  return chars.length <= max ? flat : `${chars.slice(0, max).join("")}…`;
}

function failureDiagnosticTitle(
  code: string,
  failure: RuntimeFailureDetail | undefined,
  t: TFn,
): string | undefined {
  const parts: string[] = [];
  if (failure?.message) {
    const meta = [failure.httpStatus ? `HTTP ${failure.httpStatus}` : null, failure.upstreamCode]
      .filter(Boolean)
      .join(" · ");
    parts.push(meta ? `${failure.message} (${meta})` : failure.message);
  }
  if (code) parts.push(t("chat.gwErrors.errorCode", { code }));
  return parts.length ? parts.join("\n") : undefined;
}

function classifyUpstreamReason(failure: RuntimeFailureDetail, t: TFn): string | null {
  const msg = failure.message ?? "";
  const status = failure.httpStatus;
  const upstream = failure.upstreamCode ?? "";
  if (/^Insufficient Balance\b/iu.test(msg) || status === 402 || /^QUOTA$/iu.test(upstream)) {
    return t("groupChat.errors.upstream.insufficientBalance");
  }
  if (
    status === 401 ||
    /\b(?:invalid[_ ]?(?:x-)?api[_ ]?key|unauthoriz(?:ed)?|invalid credentials|authentication failed|oauth.*expired)\b/iu.test(
      msg,
    )
  ) {
    return t("groupChat.errors.upstream.unauthorized");
  }
  if (status === 403) return t("groupChat.errors.upstream.forbidden");
  if (status === 404) return t("groupChat.errors.upstream.notFound");
  if (
    status === 429 ||
    /\b(?:rate[\s_-]*limit|too[\s_-]*many[\s_-]*requests|RESOURCE_EXHAUSTED)\b/iu.test(
      `${msg} ${upstream}`,
    )
  ) {
    return t("groupChat.errors.upstream.rateLimited");
  }
  if (status !== undefined && status >= 500 && status <= 599) {
    return t("groupChat.errors.upstream.serverError");
  }
  if (/\b(?:timed?\s*out|ETIMEDOUT)\b/iu.test(msg)) {
    return t("groupChat.errors.upstream.timeout");
  }
  if (/\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|network|fetch failed|socket hang up)\b/iu.test(msg)) {
    return t("groupChat.errors.upstream.networkError");
  }
  if (status === 400) return t("groupChat.errors.upstream.badRequest");
  return null;
}

function dynamicGroupTurnKey(code: string): string | null {
  if (code.startsWith("PRODUCT_COMPACTION_")) return "contextFull";
  if (code.startsWith("SECRET_")) return "secretBlocked";
  if (code.startsWith("MEMORY_")) return "memoryFailed";
  if (code.startsWith("GROUP_HOST_")) return "hostFailed";
  if (code.startsWith("HERMES_") || code.startsWith("OPENCLAW_")) {
    if (/(?:INTERACTION|QUESTION)_UNSUPPORTED$/u.test(code))
      return "groupChat.event.needsInteraction";
    if (/(?:UNCONFIRMED|UNCERTAIN|STATUS_UNKNOWN)$/u.test(code)) return "externalUncertain";
    if (/(?:WORKSPACE|AGENT_UNAVAILABLE)/u.test(code)) return "workspaceUnavailable";
    return "groupChat.event.backendFailed";
  }
  if (/^(?:RUNTIME|CODEX)_START_/u.test(code)) return "startFailed";
  return null;
}

export function formatGroupTurnFailure(
  system: { errorCode?: string; failure?: RuntimeFailureDetail } | undefined,
  memberName: string,
  t: TFn,
): { text: string; title?: string } {
  const code = system?.errorCode ?? "";
  const failure = system?.failure;
  const title = failureDiagnosticTitle(code, failure, t);

  if (code && Object.hasOwn(TURN_FAILURE_KEYS, code)) {
    return { text: t(TURN_FAILURE_KEYS[code], { name: memberName }), title };
  }

  if (
    code === "RUNTIME_QUOTA_EXHAUSTED" &&
    failure?.message &&
    /^Free usage limit reached\b/iu.test(failure.message)
  ) {
    return { text: t("groupChat.errors.turn.freeQuota", { name: memberName }), title };
  }

  // When a generic or unknown turn error carries a sanitized upstream failure, surface a clear natural-language cause.
  if (
    failure &&
    (GENERIC_FAILURE_CODES.has(code) ||
      (!Object.hasOwn(GROUP_TURN_ERROR_MAP, code) && !dynamicGroupTurnKey(code)))
  ) {
    if (/^Free usage limit reached\b/iu.test(failure.message)) {
      return { text: t("groupChat.errors.turn.freeQuota", { name: memberName }), title };
    }
    const classified = classifyUpstreamReason(failure, t);
    if (classified) {
      return {
        text: t("groupChat.errors.turn.genericWithReason", {
          name: memberName,
          reason: classified,
        }),
        title,
      };
    }
    const translated = translateGatewayError(failure.message, t);
    if (translated && !BARE_ERROR_CODE.test(translated)) {
      return {
        text: t("groupChat.errors.turn.genericWithReason", {
          name: memberName,
          reason: compactDiagnostic(translated),
        }),
        title,
      };
    }
  }

  const mapped = code ? (GROUP_TURN_ERROR_MAP[code] ?? dynamicGroupTurnKey(code)) : null;
  if (mapped) {
    const key = mapped.includes(".") ? mapped : `groupChat.errors.turn.${mapped}`;
    return { text: t(key, { name: memberName }), title };
  }

  if (code) {
    const known = translateKnownErrorCode(code, t);
    if (known) {
      return {
        text: t("groupChat.errors.turn.withDetail", { name: memberName, reason: known }),
        title,
      };
    }
  }

  return { text: t("groupChat.event.turnFailed", { name: memberName }), title };
}

export function formatGroupJournalError(raw: string, t: TFn): { text: string; title?: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { text: t("groupChat.errors.journal.unknown") };
  if (JOURNAL_CODES.has(trimmed)) {
    return { text: t(`groupChat.errors.journal.${trimmed}`), title: trimmed };
  }
  if (PROTOCOL_CODES.has(trimmed)) {
    return { text: t(`groupChat.errors.protocol.${trimmed}`), title: trimmed };
  }
  const protocolCode = PROTOCOL_ZH_TO_CODE.get(trimmed);
  if (protocolCode) {
    return { text: t(`groupChat.errors.protocol.${protocolCode}`) };
  }
  if (/^GROUP_(?:JOURNAL|SEND)_/u.test(trimmed)) {
    return { text: t("groupChat.errors.journal.unknown"), title: trimmed };
  }
  const translated = translateGatewayError(trimmed, t);
  if (translated !== trimmed) {
    return { text: translated, title: trimmed };
  }
  if (BARE_ERROR_CODE.test(trimmed)) {
    return { text: t("groupChat.errors.journal.unknown"), title: trimmed };
  }
  return { text: trimmed };
}

export function formatGroupError(cause: unknown, t: TFn): string {
  const code =
    cause &&
    typeof cause === "object" &&
    "code" in cause &&
    typeof (cause as { code?: unknown }).code === "string"
      ? (cause as { code: string }).code
      : "";
  const message =
    cause &&
    typeof cause === "object" &&
    "message" in cause &&
    typeof (cause as { message?: unknown }).message === "string"
      ? (cause as { message: string }).message
      : String(cause ?? "");
  const raw = message.trim();
  if (code && JOURNAL_CODES.has(code)) return t(`groupChat.errors.journal.${code}`);
  if (code && PROTOCOL_CODES.has(code)) return t(`groupChat.errors.protocol.${code}`);
  if (code) {
    const known = translateKnownErrorCode(code, t);
    if (known) return known;
  }
  if (!raw) return t("chat.gwErrors.requestFailedCode", { code });
  if (JOURNAL_CODES.has(raw)) return t(`groupChat.errors.journal.${raw}`);
  if (PROTOCOL_CODES.has(raw)) return t(`groupChat.errors.protocol.${raw}`);
  const protocolCode = PROTOCOL_ZH_TO_CODE.get(raw);
  if (protocolCode) return t(`groupChat.errors.protocol.${protocolCode}`);
  if (BARE_ERROR_CODE.test(raw)) {
    const known = translateKnownErrorCode(raw, t);
    if (known) return known;
    if (/^GROUP_(?:JOURNAL|SEND)_/u.test(raw)) return t("groupChat.errors.journal.unknown");
    return t("chat.gwErrors.requestFailedCode", { code: raw });
  }
  return translateGatewayError(raw, t);
}
