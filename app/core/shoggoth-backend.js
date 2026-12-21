const {
  runtimeFailureDetail,
  failureDetailText,
  isInterruptedReply,
} = require("../agent-service/runtime-failure-detail");
const { classifyProviderFailureDetail } = require("../agent-service/runtime-provider-errors");
const {
  CodexAutomationBackend,
  isCodexAutomationId,
  isCodexAutomationOwner,
} = require("./codex-automation-backend");
const codexAutomationProtocol = require("../agent-service/codex-automation-protocol");
const companionProtocol = require("../agent-service/screen-companion");
const dashboardDesign = require("../agent-service/dashboard-design");
const { createChatStreamHooks } = require("./chat-stream-hooks");
const codexDesktopProtocol = require("../agent-service/codex-desktop-session-protocol");
const { describeAgentWorkspace } = require("../agent-service/chat-workspace");
const {
  claimsNativeAgentId,
  isNativeBindingDisabled,
} = require("../agent-service/native-backend-identity");
const { isRuntimeAvailable } = require("../runtime-availability");
const { isLegacyClaudeDefaultModel } = require("../agent-service/runtime-model-selection");

const crypto = require("node:crypto");
const {
  reduceNativeContent,
  projectNativeContent,
  nativeHistoryContent,
  projectNativeHistory,
} = require("./native-chat-ui-projection");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const { isDeepStrictEqual } = require("node:util");
const { AgentBackend, existingLocalDirectory } = require("./agent-backend");
const { validateCustomEndpointResult } = require("../agent-service/custom-endpoint-protocol");
const { inspirationExecutionToActivity } = require("./dashboard-activity");
const {
  normalizeInteractiveRequestV1,
  validateInteractiveResponseV1,
  validInteractiveApprovalChoice,
} = require("./shoggoth-interaction-contract");
const {
  requestService,
  readClientToken,
  PROACTIVE_VERIFY_TIMEOUT_MS,
} = require("../agent-service/client");
const { recordServiceRequestTimeout } = require("../agent-service/service-request-diagnostics");
const { recordChatSendFailure } = require("../agent-service/chat-send-diagnostics");
const { resolveServicePaths } = require("../agent-service/paths");
const { SERVICE_PROTOCOL_VERSION } = require("../agent-service/service-protocol-version");
const {
  SYSTEM_CLI_DISCOVERY_METHOD,
  SYSTEM_CLI_RUNTIMES,
  SYSTEM_CLI_SOURCES,
  executableRealpath,
} = require("../agent-service/system-cli-discovery");
const { executableFileStamp } = require("../agent-service/runtime-executable-identity");
const agentFileProtocol = require("../agent-service/agent-file-protocol");
const {
  importPath,
  payloadPath,
  readBoundedFile,
  readWorkspaceOutput,
  sha256,
  fileIdFromStorageKey,
} = require("../agent-service/agent-file-store");
const { ensurePrivateDirectoryTree } = require("../agent-service/security");
const { artifactKind } = require("./artifact-scan");
const {
  NATIVE_RUNTIME_CONFIG_METHODS,
  NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES,
  validateNativeRuntimeConfigProjection,
  validateNativeRuntimeConfigResult,
} = require("../agent-service/native-runtime-config-protocol");
const {
  NATIVE_MEMORY_CONFIG_METHODS,
  NATIVE_MEMORY_CONFIG_PUBLIC_MESSAGES,
  validateNativeMemoryConfigProjection,
  validateNativeMemoryConfigResult,
} = require("../agent-service/native-memory-config-protocol");
const {
  NATIVE_MEMORY_SHARING_METHODS,
  NATIVE_MEMORY_SHARING_PUBLIC_MESSAGES,
  validateNativeMemorySharingProjection,
  validateNativeMemorySharingResult,
} = require("../agent-service/native-memory-sharing-protocol");
const activeMemoryCommand = require("../agent-service/active-memory-command-protocol");
const activeMemoryStatus = require("../agent-service/active-memory-status-protocol");
const memoryProviderOwnerProtocol = require("../agent-service/memory-provider-owner-protocol.cjs");
const {
  AGENT_BINDING_METHODS,
  AGENT_BINDING_PUBLIC_MESSAGES,
  validateAgentBindingParams,
  validateAgentBindingResult,
} = require("../agent-service/agent-runtime-binding-protocol");
const {
  SESSION_RUNTIME_METHODS,
  SESSION_RUNTIME_PUBLIC_MESSAGES,
  validateSessionRuntimeParams,
  validateSessionRuntimeResult,
} = require("../agent-service/session-runtime-protocol");
const {
  MESSAGES: PRODUCT_CONTEXT_PUBLIC_MESSAGES,
} = require("../agent-service/product-context-protocol");
const {
  PUBLIC_MESSAGES: RUNTIME_ACCOUNT_PUBLIC_MESSAGES,
  RUNTIME_ACCOUNT_LOGIN_RUNTIMES,
  RUNTIME_ACCOUNT_SERVICE_METHOD_SET,
  RUNTIME_ACCOUNT_QUOTA_RUNTIMES,
  validateRuntimeAccountServiceResult,
} = require("../agent-service/runtime-account-service-protocol");
const {
  INSPIRATION_SERVICE_METHODS,
  PUBLIC_MESSAGES: INSPIRATION_PUBLIC_MESSAGES,
  validateInspirationServiceResult,
} = require("../agent-service/inspiration-service-protocol");
const {
  PROACTIVE_SERVICE_METHODS,
  PUBLIC_MESSAGES: PROACTIVE_PUBLIC_MESSAGES,
  validateResult: validateProactiveServiceResult,
} = require("../agent-service/proactive-service-protocol");
const PROACTIVE_SERVICE_METHOD_SET = new Set(PROACTIVE_SERVICE_METHODS);
const cliVersionProtocol = require("../agent-service/runtime-cli-version-protocol");
const webSettingsProtocol = require("../agent-service/web-settings-protocol");
const learningProtocol = require("../agent-service/self-improvement/protocol");
const {
  GROUP_CHAT_SERVICE_METHODS,
  PUBLIC_MESSAGES: GROUP_CHAT_PUBLIC_MESSAGES,
  validateResult: validateGroupChatServiceResult,
} = require("../agent-service/group-chat-protocol");
const GROUP_CHAT_SERVICE_METHOD_SET = new Set(GROUP_CHAT_SERVICE_METHODS);
const { deriveSessionTitle } = require("../agent-service/session-display-projection");
const {
  CHAT_MAX_PROMPT_BYTES,
  CHAT_ATTACHMENT_CAPABILITIES,
  uploadChatAttachments,
} = require("../agent-service/chat-attachments");
const {
  PAGE_ID_PATTERN,
  PAGE_QUOTE_MIME_TYPE,
  PAGE_PUBLIC_MESSAGES,
  pageError,
} = require("../agent-service/page-contract");
const {
  MAX_ITEM_BYTES,
  MAX_PAGE_LIMIT,
  PUBLIC_MESSAGES: CHAT_PUBLIC_MESSAGES,
  validateChatServiceResult,
} = require("../agent-service/chat-service-protocol");
const {
  PROFILE_SERVICE_METHODS,
  PUBLIC_MESSAGES: PROFILE_PUBLIC_MESSAGES,
  validateProfileServiceResult,
} = require("../agent-service/profile-service-protocol");
const {
  AGENT_LIFECYCLE_METHODS,
  PUBLIC_MESSAGES: AGENT_LIFECYCLE_PUBLIC_MESSAGES,
  validateAgentLifecycleResult,
} = require("../agent-service/agent-lifecycle-service-protocol");
const { DEFAULT_AGENT_PROFILE_ID } = require("../agent-service/product-store");
const { runtimeModelProfile } = require("../agent-service/agent-runtime-binding");
const {
  sourceToken,
  supportsSessionProviders,
} = require("../agent-service/codex-session-provider");
const {
  DEFAULT_RUNTIME_ACCOUNTS,
  DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME,
  SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
} = require("../agent-service/runtime-account");
const { GREETING_LOCALES } = require("../agent-service/agent-greeting");
const {
  defaultRuntimePermissionMode,
  initialRuntimePermissionMode,
  runtimePermissionModeOptions,
} = require("../agent-service/runtime-permission-modes");
const {
  AGENT_HARNESS_METHODS,
  PUBLIC_MESSAGES: AGENT_HARNESS_PUBLIC_MESSAGES,
  validateAgentHarnessResult,
} = require("../agent-service/agent-harness-service-protocol");
const {
  DOMAIN_SERVICE_METHODS,
  MAX_CONTENT_READ_BYTES,
  PUBLIC_MESSAGES: DOMAIN_PUBLIC_MESSAGES,
  validateDomainServiceResult,
} = require("../agent-service/domain-service-protocol");
const {
  validateUsageBreakdown,
  validateUsageRange,
  validateUsageSeries,
} = require("../agent-service/token-usage-protocol");
const { collectSessionOutputArtifacts } = require("./session-output-artifacts");
const { validResultPage } = require("../group-result-content");
const {
  readSessionImage,
  resolveImageReference,
  normalizeRelativeSessionRef,
  resolveSessionFile,
} = require("./session-image-media");
const { grokSessionDirectory } = require("../agent-service/grok-build-session-context");
const {
  CONNECTOR_METHODS,
  validateConnectorParams,
  validateConnectorResult,
} = require("./connector-dto");
const { CONNECTOR_PUBLIC_MESSAGES } = require("./connector-errors");
const {
  LARK_CLI_METHODS,
  LARK_CLI_PUBLIC_MESSAGES,
  validateLarkCliParams,
  validateLarkCliResult,
} = require("./lark-cli-contract");
const {
  OFFICIAL_SKILL_METHODS,
  OFFICIAL_SKILL_PUBLIC_MESSAGES,
  validateOfficialSkillParams,
  validateOfficialSkillResult,
} = require("./official-skill-connector-dto");
const {
  APPLE_DEVICE_METHODS,
  APPLE_DEVICE_PUBLIC_MESSAGES,
  validateAppleDeviceParams,
  validateAppleDeviceResult,
} = require("./apple-device-contract");
const { validateExternalPluginAuditPage } = require("./plugin-external-audit-dto");

const SERVICE_TIMEOUT_MS = 5_000;
const MCP_REGISTRY_TIMEOUT_MS = 20_000;
const ENCRYPTED_MUTATION_TIMEOUT_MS = 15_000;
const RUNTIME_COMMAND_TIMEOUT_MS = 45_000;
const MODEL_CATALOG_TIMEOUT_MS = 45_000;
// The composer model menu shows each Runtime's last catalog while it refreshes,
// so one slow CLI (Codex's own catalog refresh can wait 5 s) no longer holds the
// whole menu. A refresh that settles within the budget is shown instead; it
// fits catalogs the Service already holds (a few ms), not a CLI round trip.
const RUNTIME_MODEL_GROUP_FRESH_BUDGET_MS = 80;
const RUNTIME_MODEL_GROUP_MAX_STALE_MS = 30 * 60_000;
// Last good catalogs also persist (options.runtimeModelCache), so the first menu
// after a launch or Service recovery shows them while each Runtime refreshes.
const RUNTIME_MODEL_GROUP_PERSISTED_MAX_AGE_MS = 7 * 24 * 60 * 60_000;
const RUNTIME_MODEL_GROUP_PERSISTED_REWRITE_MS = 60 * 60_000;
const RUNTIME_MODEL_GROUP_PERSISTED_MAX_ENTRIES = 64;
// Facade writes that can change a Runtime's catalog or capabilities. A menu
// read after one of them waits for a fresh catalog.
const RUNTIME_MODEL_CATALOG_MUTATION =
  /^(?:agent\.binding\.(?:add|update|remove|setDefault|setDefaultModel)$|agent\.update$|profile\.(?:bind|configure|clear)$|provider\.endpoints\.(?:save|delete)$|runtime\.account\.(?:login\.|logout$)|runtime\.config\.apply$)/u;
const DEFAULT_READINESS_TIMEOUT_MS = 70_000;
const DEFAULT_READINESS_INTERVAL_MS = 500;
const DEFAULT_SERVICE_STATUS_TIMEOUT_MS = 1_000;
const CLI_DISCOVERY_MISSING_TTL_MS = 2_000;
// A busy Service (connected, no reply yet) keeps its verified roster until it
// stays silent for this many consecutive health samples spanning this long.
const SERVICE_BUSY_STATUS_SAMPLES = 3;
const SERVICE_BUSY_STATUS_GRACE_MS = 15_000;
// Observers keep waiting for a busy Service this long before using retries.
const SERVICE_BUSY_WAIT_MS = 120_000;
// Active Memory recall runs before a direct chat is admitted and can take tens
// of seconds. While the send waits, its phase is read this often.
const DEFAULT_ADMISSION_RECALL_POLL_MS = 1_000;
const DEFAULT_READINESS_MAX_ATTEMPTS = 140;
const ENCRYPTED_MUTATION_METHODS = new Set([
  "provider.endpoints.save",
  "provider.endpoints.delete",
  "provider.endpoints.discover",
  "chat.send",
  "chat.send.accept",
  "chat.send.cancel",
  "chat.context.resume",
  "chat.abort",
  "chat.steer",
  "run.approval.respond",
  "run.input.respond",
  "agent.create",
  "agent.update",
  "agent.archive",
  "agent.restore",
]);
const RUNTIME_COMMAND_METHODS = new Set([
  "chat.command.list",
  "chat.command.exec",
  activeMemoryCommand.METHOD,
]);
const NATIVE_SLASH_RUNTIMES = new Set([
  "codex",
  "claude-code",
  "grok-build",
  "pi",
  "antigravity",
  "deepseek-harness",
  "opencode",
]);
const NATIVE_STEER_RUNTIMES = new Set(["codex", "claude-code", "pi", "deepseek-harness"]);
// 1 MiB of JSON-escaped control text can require ~130 protocol-sized frames;
// 256 remains finite while covering both that case and 8,192 ordinary page items.
const DEFAULT_MAX_PAGES = 256;
const DEFAULT_POLL_INTERVAL_MS = 120;
const DEFAULT_MAX_POLL_ERRORS = 5;
const DEFAULT_SERVICE_EVENT_POLL_MS = 500;
const MAX_SERVICE_EVENT_POLL_MS = 5_000;
const MAX_SERVICE_EVENTS = 1_024;
const MAX_PROFILE_SESSION_CONCURRENCY = 8;
const MAX_HISTORY_BYTES = 8 * 1024 * 1024;
const {
  MAX_PAGE_BYTES: MAX_CHAT_HISTORY_BYTES,
  MAX_CHAT_HISTORY_PAGES,
} = require("./chat-history-page");
const { MESSAGE_BYTES } = require("../agent-service/runtime-capacity");
const MAX_HISTORY_ITEMS = 8_192;
const MAX_FRAGMENT_COUNT = 2_048;
const MAX_DOMAIN_AGGREGATE_BYTES = 8 * 1024 * 1024;
const MAX_DOMAIN_AGGREGATE_ITEMS = 8_192;
const MAX_DOMAIN_CONTENT_BYTES = 1024 * 1024;
const MAX_DASHBOARD_EVENT_BYTES = 1024 * 1024;
const MAX_DASHBOARD_EVENT_ITEMS = 1024;
const MAX_MANAGED_CREDENTIAL_FILE_BYTES = 1024 * 1024;
const DOMAIN_SERVICE_METHOD_SET = new Set(DOMAIN_SERVICE_METHODS);
const INSPIRATION_SERVICE_METHOD_SET = new Set(INSPIRATION_SERVICE_METHODS);
const PROFILE_SERVICE_METHOD_SET = new Set(PROFILE_SERVICE_METHODS);
const AGENT_LIFECYCLE_METHOD_SET = new Set(AGENT_LIFECYCLE_METHODS);
const AGENT_HARNESS_METHOD_SET = new Set(AGENT_HARNESS_METHODS);
const NATIVE_CARD_STATUSES = Object.freeze([
  "triage",
  "backlog",
  "queued",
  "running",
  "review",
  "waiting",
  "done",
  "failed",
  "canceled",
]);
const NATIVE_COLUMN_NAMES = Object.freeze({
  triage: "Triage",
  backlog: "Backlog",
  queued: "Queued",
  running: "Running",
  review: "Review",
  waiting: "Waiting",
  done: "Done",
  failed: "Failed",
  canceled: "Canceled",
});
const NATIVE_STATUS_TRANSITIONS = Object.freeze({
  triage: new Set(["backlog", "canceled"]),
  backlog: new Set(["triage", "queued", "canceled"]),
  queued: new Set(["backlog", "running", "waiting", "failed", "canceled"]),
  running: new Set(["review", "waiting", "failed", "canceled"]),
  review: new Set(["backlog", "waiting", "failed", "canceled"]),
  waiting: new Set(["queued", "running", "review", "failed", "canceled"]),
  failed: new Set(["queued", "canceled"]),
  canceled: new Set(["queued"]),
  done: new Set(),
});
const ACTIVE_DOMAIN_RUN_STATUSES = new Set([
  "queued",
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
]);
const ACTIVE_RUN_STATUSES = new Set([
  "queued",
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
]);
const DASHBOARD_ACTIVE_RUN_STATUSES = ["starting", "running", "waiting_approval", "waiting_input"];
const TERMINAL_RUN_STATUSES = new Set([
  "completed",
  "failed",
  "canceled",
  "interrupted",
  "skipped",
]);
const MCP_TOOL_APPROVAL_CHOICES = new Set(["once", "deny"]);
const SAFE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/u;
const SAFE_INTERACTION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const NATIVE_FEDERATION_CHAT_RUN_PATTERN = /^shoggoth:chat-send:federation-(?:send|message)-/u;
const RUN_RECONCILE_STREAM_IDS = Object.freeze([
  "00000000-0000-4000-8000-000000000001",
  "00000000-0000-4000-8000-000000000002",
]);
// The public catalog includes retired terminal codes for saved chat history.
const RUNTIME_START_MESSAGES = Object.freeze({
  ...require("../agent-service/chat-error-messages.json").chatOperational,
  ...require("./chat-secret-contract").SECRET_MESSAGES,
  ...require("../agent-service/chat-error-messages.json").chatRequests,
  ...PRODUCT_CONTEXT_PUBLIC_MESSAGES,
  ...require("../agent-service/chat-error-messages.json").runtime,
});
// Settings sign-in errors the backend passes through with their Service copy.
const RUNTIME_ACCOUNT_LOGIN_ERROR_CODES = Object.freeze([
  "RUNTIME_ACCOUNT_AUTH_UNSUPPORTED",
  "RUNTIME_ACCOUNT_NOT_FOUND",
  "AUTH_LOGIN_IN_PROGRESS",
  "AUTH_LOGIN_FAILED",
  "AUTH_LOGIN_NOT_FOUND",
  "AUTH_LOGIN_NOT_ACTIVE",
  "AUTH_LOGIN_TIMEOUT",
  "AUTH_LOGIN_CANCELED",
  "AUTH_CANCEL_FAILED",
  "AUTH_MANAGER_CLOSED",
  "RUNTIME_ACCOUNT_ACTIVE",
  "RUNTIME_ACCOUNT_MUTATION_BUSY",
]);
const LOGIN_SESSION_SECONDS = 15 * 60;
// Why a sign-in ended, keyed by the Service login errorCode.
const LOGIN_ERROR_MESSAGES = Object.freeze({
  AUTH_LOGIN_NOT_FOUND: "登录请求已结束，请重新登录",
  AUTH_LOGIN_TIMEOUT: "登录已超时，请重新登录",
  AUTH_LOGIN_FAILED: "登录没有完成，请重试",
  AUTH_LOGIN_CANCELED: "登录已取消",
  AUTH_STATE_COMMIT_UNCERTAIN: "无法确认登录结果，请重新登录",
  RUNTIME_AUTH_REQUIRED: "登录没有生效，请重试",
  ANTIGRAVITY_ACP_PLATFORM_UNSUPPORTED: "当前设备平台暂不支持 Antigravity 官方服务端",
  ANTIGRAVITY_ACP_DOWNLOAD_FAILED: "下载 Antigravity 官方服务端失败，请检查网络或系统代理后重试",
  ANTIGRAVITY_ACP_INTEGRITY_FAILED: "Antigravity 官方服务端校验未通过，已停止安装",
  ANTIGRAVITY_ACP_INSTALL_FAILED: "安装 Antigravity 官方服务端失败，请重试",
  ANTIGRAVITY_ACP_REMOTE_ERROR: "Google 登录没有完成，请重试",
});

const CHAT_REQUEST_MESSAGES = Object.freeze({
  ...Object.fromEntries(
    [
      "FRAME_TIMEOUT",
      "FRAME_TOO_LARGE",
      "INCOMPLETE_FRAME",
      "MALFORMED_JSON",
      "MULTIPLE_REQUESTS",
      "CODEX_NATIVE_AUTH_READ_FAILED",
      "CODEX_RUNTIME_CLEANUP_INCOMPLETE",
      "RUNTIME_EXECUTABLE_CHANGED",
      "RUNTIME_IDENTITY_UNAVAILABLE",
      "RUNTIME_CAPABILITY_UNSUPPORTED",
      "RUNTIME_MAX_TOKENS",
      "RUNTIME_MAX_TURN_REQUESTS",
      "RUNTIME_REFUSED",
    ].map((code) => [code, RUNTIME_START_MESSAGES[code]]),
  ),
  ...codexDesktopProtocol.MESSAGES,
  ...codexAutomationProtocol.MESSAGES,
  ...PRODUCT_CONTEXT_PUBLIC_MESSAGES,
  ...require("../agent-service/runtime-selection-policy").RUNTIME_POLICY_MESSAGES,
  ...SESSION_RUNTIME_PUBLIC_MESSAGES,
  NATIVE_RUNTIME_DISABLED: "该运行环境已停用，请在设置中恢复后再执行任务",
  RUNTIME_NOT_INSTALLED: "该本机 CLI 尚未安装或不可执行，请先安装后再连接",
  ...Object.fromEntries(
    RUNTIME_ACCOUNT_LOGIN_ERROR_CODES.map((code) => [code, RUNTIME_ACCOUNT_PUBLIC_MESSAGES[code]]),
  ),
  ...AGENT_BINDING_PUBLIC_MESSAGES,
  ...NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES,
  ...NATIVE_MEMORY_CONFIG_PUBLIC_MESSAGES,
  ...NATIVE_MEMORY_SHARING_PUBLIC_MESSAGES,
  ...activeMemoryCommand.MESSAGES,
  ...activeMemoryStatus.MESSAGES,
  ...memoryProviderOwnerProtocol.PUBLIC_MESSAGES,
  MEMORY_CANDIDATE_COMMIT_UNCERTAIN:
    AGENT_HARNESS_PUBLIC_MESSAGES.MEMORY_CANDIDATE_COMMIT_UNCERTAIN,
  CUSTOM_ENDPOINT_REJECTED: "端点操作失败，请检查配置、当前任务和本机 Service 后重试。",
  ...INSPIRATION_PUBLIC_MESSAGES,
  ...PROACTIVE_PUBLIC_MESSAGES,
  ...learningProtocol.PUBLIC_ERRORS,
  ...webSettingsProtocol.PUBLIC_MESSAGES,
  ...PAGE_PUBLIC_MESSAGES,
  ...GROUP_CHAT_PUBLIC_MESSAGES,
  ...require("./chat-secret-contract").SECRET_MESSAGES,
  ...CONNECTOR_PUBLIC_MESSAGES,
  ...LARK_CLI_PUBLIC_MESSAGES,
  ...OFFICIAL_SKILL_PUBLIC_MESSAGES,
  ...APPLE_DEVICE_PUBLIC_MESSAGES,
  RUNTIME_AUTH_REQUIRED: CHAT_PUBLIC_MESSAGES.RUNTIME_AUTH_REQUIRED,
  CRON_MODEL_UNAVAILABLE: DOMAIN_PUBLIC_MESSAGES.CRON_MODEL_UNAVAILABLE,
  CRON_MODEL_UPDATE_BUSY: DOMAIN_PUBLIC_MESSAGES.CRON_MODEL_UPDATE_BUSY,
  CRON_UPDATE_BUSY: DOMAIN_PUBLIC_MESSAGES.CRON_UPDATE_BUSY,
  CHAT_ATTACHMENT_INVALID: CHAT_PUBLIC_MESSAGES.CHAT_ATTACHMENT_INVALID,
  CHAT_ATTACHMENT_DELIVERY_FAILED: CHAT_PUBLIC_MESSAGES.CHAT_ATTACHMENT_DELIVERY_FAILED,
  CHAT_PAGE_QUOTE_UNAVAILABLE: "引用的页面暂时无法读取，消息尚未发送。请重新引用后再试",
  WORK_RUN_SEND_REJECTED: CHAT_PUBLIC_MESSAGES.WORK_RUN_SEND_REJECTED,
  INSPIRATION_ARCHIVED: "此会话关联的灵感已归档，请先在「灵感便签」中恢复它，或切换到普通聊天会话",
  INSPIRATION_NOT_FOUND:
    "此会话关联的灵感已删除或不存在，历史记录仍可查看；请切换到普通聊天会话继续",
});
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const BACKEND_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;
const CONNECTION_MODES = new Set(["builtin-service", "native-runtime"]);
const CLIENT_IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SAFE_ADAPTER_ERRORS = new WeakSet();
const PUBLIC_SERVICE_ERROR_CODES = new Set([
  ...companionProtocol.ERRORS,
  ...dashboardDesign.ERRORS,
  ...require("../agent-service/native-extension-protocol").ERROR_CODES,
  ...Object.keys(require("../agent-service/follow-up-protocol").errors),
  ...Object.keys(cliVersionProtocol.ERRORS),
  ...Object.keys(APPLE_DEVICE_PUBLIC_MESSAGES),
  "RUNTIME_MAX_TOKENS",
  "RUNTIME_MAX_TURN_REQUESTS",
  "RUNTIME_REFUSED",
  ...Object.keys(CONNECTOR_PUBLIC_MESSAGES),
  ...Object.keys(LARK_CLI_PUBLIC_MESSAGES),
  ...Object.keys(OFFICIAL_SKILL_PUBLIC_MESSAGES),
  "FRAME_TIMEOUT",
  "FRAME_TOO_LARGE",
  "INCOMPLETE_FRAME",
  "MALFORMED_JSON",
  "MULTIPLE_REQUESTS",
  "SERVICE_RECOVERY_REQUIRED",
  ...Object.keys(agentFileProtocol.MESSAGES),
  ...Object.keys(codexDesktopProtocol.MESSAGES),
  ...Object.keys(codexAutomationProtocol.MESSAGES),
  ...Object.keys(require("../agent-service/product-context-protocol").MESSAGES),
  ...Object.keys(require("../agent-service/runtime-selection-policy").RUNTIME_POLICY_MESSAGES),
  ...Object.keys(SESSION_RUNTIME_PUBLIC_MESSAGES),
  ...Object.keys(require("../agent-service/background-task-protocol").PUBLIC_MESSAGES),
  "NATIVE_RUNTIME_DISABLED",
  "RUNTIME_NOT_INSTALLED",
  ...RUNTIME_ACCOUNT_LOGIN_ERROR_CODES,
  ...Object.keys(AGENT_BINDING_PUBLIC_MESSAGES),
  ...Object.keys(NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES),
  ...Object.keys(NATIVE_MEMORY_CONFIG_PUBLIC_MESSAGES),
  ...Object.keys(NATIVE_MEMORY_SHARING_PUBLIC_MESSAGES),
  ...Object.keys(activeMemoryCommand.MESSAGES),
  ...Object.keys(activeMemoryStatus.MESSAGES),
  ...Object.keys(memoryProviderOwnerProtocol.PUBLIC_MESSAGES),
  "CUSTOM_ENDPOINT_REJECTED",
  ...Object.keys(CHAT_PUBLIC_MESSAGES),
  ...Object.keys(INSPIRATION_PUBLIC_MESSAGES),
  ...Object.keys(PROACTIVE_PUBLIC_MESSAGES),
  ...Object.keys(learningProtocol.PUBLIC_ERRORS),
  ...Object.keys(webSettingsProtocol.PUBLIC_MESSAGES),
  ...Object.keys(PAGE_PUBLIC_MESSAGES),
  ...Object.keys(GROUP_CHAT_PUBLIC_MESSAGES),
  ...Object.keys(require("./chat-secret-contract").SECRET_MESSAGES),
  ...Object.keys(DOMAIN_PUBLIC_MESSAGES),
  ...Object.keys(PROFILE_PUBLIC_MESSAGES),
  ...Object.keys(AGENT_LIFECYCLE_PUBLIC_MESSAGES),
  ...Object.keys(AGENT_HARNESS_PUBLIC_MESSAGES),
  "REQUEST_TIMEOUT",
  "UNSAFE_SYMLINK",
  "UNSAFE_TOKEN_CHANGED",
  "UNSAFE_OWNER",
  "UNSAFE_PERMISSIONS",
  "UNSAFE_SOCKET_CHANGED",
  "INCOMPLETE_RESPONSE",
  "MULTIPLE_RESPONSE_FRAMES",
  "RESPONSE_TRAILING_DATA",
  "MALFORMED_RESPONSE",
  "RESPONSE_ID_MISMATCH",
  "SERVICE_ERROR",
  "SERVICE_DISCONNECTED",
  "INVALID_PARAMS",
  "USAGE_RESPONSE_INVALID",
  "PLUGIN_UNAVAILABLE",
  "PLUGIN_RESPONSE_INVALID",
  "PLUGIN_REQUEST_INVALID",
  "CAPABILITY_FORBIDDEN",
  "GRANT_REVOKED",
  "EXTERNAL_PLUGIN_SELECTION_INVALID",
  "EXTERNAL_PLUGIN_SELECTION_CONFLICT",
  "EXTERNAL_PLUGIN_SELECTION_BUSY",
  "EXTERNAL_PLUGIN_SELECTION_UNAVAILABLE",
  "EXTERNAL_PLUGIN_SELECTION_STORE_INVALID",
  "PLUGIN_SELECTION_INVALID",
  "PLUGIN_SELECTION_STALE",
  "PLUGIN_SELECTION_UNAVAILABLE",
  "PLUGIN_SERVICE_FAILED",
  "MCP_SERVER_EXITED",
  "MCP_SERVER_RESPONSE_INVALID",
  "MCP_SERVER_RESPONSE_TOO_LARGE",
  "PLUGIN_OPERATION_INVALID",
  "PLUGIN_OPERATION_FAILED",
  "PLUGIN_OPERATION_OUTCOME_UNKNOWN",
  "PACKAGE_CHANGED",
  "PACKAGE_INVALID",
  "PACKAGE_PATH_INVALID",
  "GIT_SOURCE_INVALID",
  "GIT_REMOTE_CANCELLED",
  "GIT_REMOTE_FAILED",
  "GIT_REMOTE_TIMEOUT",
  "GIT_REMOTE_TOO_LARGE",
  "GIT_REMOTE_LOG_LIMIT",
  "GIT_REMOTE_LIMIT",
  "GIT_REMOTE_EXIT_UNKNOWN",
  "REVISION_CONFLICT",
  "PLUGIN_INSTALLATION_INVALID",
  "PLUGIN_SECRET_REQUIRED",
  "PLUGIN_SECRET_NOT_DECLARED",
  "PLUGIN_SECRET_VALUE_INVALID",
  "PLUGIN_SECRET_REJECTED",
  "FIRST_PARTY_PLUGIN_NOT_FOUND",
  "PLUGIN_BINDING_INVALID",
  "PLUGIN_COMPONENT_INACTIVE",
  "PLUGIN_COMPONENT_REVISION_CHANGED",
  "ACTIVATION_DEFERRED",
  "PLUGIN_UPDATE_REQUIRES_DISABLE",
  "PLUGIN_CONNECTION_CLOSE_FAILED",
  "PLUGIN_UNINSTALL_REQUIRES_DISABLE",
  "PLUGIN_GRANT_INVALID",
  "PLUGIN_RESPONSE_TOO_LARGE",
  "LEGACY_SOURCE_OVERLAP",
  "PLUGIN_CONSENT_EXPIRED",
  "PLUGIN_CONSENT_BUSY",
  "PLUGIN_OAUTH_PROVIDER_UNSUPPORTED",
  "PLUGIN_BEARER_PROVIDER_UNSUPPORTED",
  "PLUGIN_OAUTH_CONFIG_INVALID",
  "GRAPH_REGISTRATION_INVALID",
  "GRAPH_REGISTRATION_CONFLICT",
  "SLACK_REGISTRATION_INVALID",
  "SLACK_REGISTRATION_CONFLICT",
  "OUTLOOK_CALENDAR_CONFIG_INVALID",
  "PLUGIN_OAUTH_FLOW_NOT_FOUND",
  "PLUGIN_CONNECTION_LIMIT",
  "CONNECTION_AUTH_REQUIRED",
  "CONNECTION_IDENTITY_CHANGED",
  "TOOL_CONTRACT_CHANGED",
  "DEPENDENCY_PREPARATION_REQUIRED",
  "DEPENDENCY_MISSING",
  "DEPENDENCY_REQUIRES_DISABLE",
  "DEPENDENCY_CHANGED",
  "DEPENDENCY_EXECUTABLE_INVALID",
  "DEPENDENCY_INTERPRETER_UNSUPPORTED",
  "DEPENDENCY_ARGUMENTS_UNSUPPORTED",
  "DEPENDENCY_ENV_UNSUPPORTED",
  "DEPENDENCY_PROBE_FAILED",
  "DEPENDENCY_REGISTRY_INVALID",
  "DEPENDENCY_REGISTRY_LIMIT",
  "DEPENDENCY_CONFIRMATION_REQUIRED",
  "MCP_APP_AUTHORITY_INVALID",
  "MCP_APP_AUTHORITY_REVOKED",
  "MCP_APP_RESOURCE_FORBIDDEN",
  "MCP_APP_RESOURCE_INVALID",
  "MCP_APP_SESSION_EXPIRED",
  "MCP_APP_TRANSPORT_INVALID",
  "MCP_APP_LIMIT",
  "MCP_APP_UNSUPPORTED",
  "MCP_APP_SEED_UNAVAILABLE",
]);
const AUTH_STATUS_TRANSIENT_ERROR_CODES = new Set([
  "FRAME_TIMEOUT",
  "SERVICE_UNAVAILABLE",
  "REQUEST_TIMEOUT",
  "SERVICE_DISCONNECTED",
  "PROFILE_AUTH_STATUS_UNAVAILABLE",
  "CODEX_NATIVE_AUTH_READ_FAILED",
  "CODEX_RUNTIME_CLEANUP_INCOMPLETE",
  "PROFILE_SERVICE_CLOSED",
]);
const RUN_OBSERVER_TRANSIENT_ERROR_CODES = new Set([
  "FRAME_TIMEOUT",
  "SERVICE_UNAVAILABLE",
  "REQUEST_TIMEOUT",
  "SERVICE_DISCONNECTED",
]);
const SEND_RECEIPT_UNCERTAIN_ERROR_CODES = new Set([
  "SERVICE_UNAVAILABLE",
  "REQUEST_TIMEOUT",
  "SERVICE_DISCONNECTED",
  "INCOMPLETE_RESPONSE",
  "MULTIPLE_RESPONSE_FRAMES",
  "RESPONSE_TRAILING_DATA",
  "MALFORMED_RESPONSE",
  "RESPONSE_ID_MISMATCH",
  "RESPONSE_TOO_LARGE",
  "CHAT_SESSION_COMMIT_UNCERTAIN",
  "CHAT_RESPONSE_INVALID",
  "INTERNAL_ERROR",
]);
const MAX_OBSERVER_RECOVERY_CYCLES = 8;
const RUN_PROGRESS_SAMPLE_INTERVAL_MS = 45_000;
const RUN_OBSERVER_RESUME_GAP_MS = 120_000;

function observeRunProgress(state, run, now, madeProgress) {
  const previous = state.progress;
  if (!previous || madeProgress || now - previous.pollAt >= RUN_OBSERVER_RESUME_GAP_MS) {
    state.progress = { since: now, pollAt: now, recorded: false };
    return previous && now - previous.pollAt >= RUN_OBSERVER_RESUME_GAP_MS
      ? { stage: "client_observer_resumed", durationMs: now - previous.pollAt }
      : null;
  }
  previous.pollAt = now;
  if (previous.recorded || now - previous.since < RUN_PROGRESS_SAMPLE_INTERVAL_MS) return null;
  previous.recorded = true;
  const stage =
    state.lastStatus === "waiting_approval" || state.lastStatus === "waiting_input"
      ? "user_input"
      : state.progressTools?.size
        ? "tool"
        : state.lastStartupStage === "compacting"
          ? "compaction"
          : ["queued", "starting"].includes(state.lastStatus ?? run.status)
            ? "preparation"
            : "runtime";
  return { stage: `client_observer_quiet_${stage}`, durationMs: now - previous.since };
}

function ownDataObject(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return false;
  return Reflect.ownKeys(value).every((key) => {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, "value");
  });
}

function exactObject(value, fields) {
  return (
    ownDataObject(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.hasOwn(value, field))
  );
}

function boundedIntegerOption(options, name, fallback, min, max) {
  const value = options[name];
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new TypeError(`ShoggothBackend ${name} 必须是 ${min} 到 ${max} 之间的安全整数`);
  }
  return value;
}

// A runtime may sign in through a Shoggoth-owned command instead of its binary.
function validLoginCommand(value) {
  return (
    ownDataObject(value) &&
    Object.keys(value).sort().join(",") === "args,env,executable" &&
    typeof value.executable === "string" &&
    path.isAbsolute(value.executable) &&
    !value.executable.includes("\0") &&
    Array.isArray(value.args) &&
    value.args.length <= 16 &&
    value.args.every((arg) => typeof arg === "string" && !arg.includes("\0")) &&
    ownDataObject(value.env) &&
    Object.entries(value.env).every(
      ([key, item]) =>
        /^[A-Z][A-Z0-9_]{0,63}$/u.test(key) && typeof item === "string" && !item.includes("\0"),
    )
  );
}

function validExecutablePath(value) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= 4096 &&
    path.isAbsolute(value)
  );
}

function normalizeRuntimeCliAuth(entries) {
  if (entries === undefined) return new Map();
  if (!Array.isArray(entries)) {
    throw new TypeError("ShoggothBackend runtimeCliAuth 必须是数组");
  }
  const result = new Map();
  for (const entry of entries) {
    const credentialProbe = entry?.credentialProbe ?? "file";
    if (
      !entry ||
      typeof entry !== "object" ||
      Array.isArray(entry) ||
      typeof entry.runtime !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/u.test(entry.runtime) ||
      typeof entry.name !== "string" ||
      entry.name.length === 0 ||
      (entry.binaryPath !== null && !validExecutablePath(entry.binaryPath)) ||
      (entry.binarySource !== undefined && !SYSTEM_CLI_SOURCES.includes(entry.binarySource)) ||
      (entry.binaryCandidatePath !== undefined &&
        (entry.binaryPath === null || !validExecutablePath(entry.binaryCandidatePath))) ||
      (entry.binaryPath === null &&
        (typeof entry.unavailableReason !== "string" ||
          entry.unavailableReason.length === 0 ||
          !entry.unavailableReason.isWellFormed() ||
          entry.unavailableReason.includes("\0") ||
          Buffer.byteLength(entry.unavailableReason, "utf8") > 4096)) ||
      typeof entry.runtimeAccountId !== "string" ||
      !OPAQUE_ID_PATTERN.test(entry.runtimeAccountId) ||
      typeof entry.accountHome !== "string" ||
      !path.isAbsolute(entry.accountHome) ||
      typeof entry.processHome !== "string" ||
      !path.isAbsolute(entry.processHome) ||
      (entry.homeEnv !== null &&
        (typeof entry.homeEnv !== "string" || !/^[A-Z][A-Z0-9_]{0,63}$/u.test(entry.homeEnv))) ||
      !["native-user", "shoggoth-managed"].includes(entry.accountKind) ||
      !["file", "runtime"].includes(credentialProbe) ||
      (credentialProbe === "file"
        ? typeof entry.credentialFile !== "string" ||
          !/^[A-Za-z0-9._-]{1,64}$/u.test(entry.credentialFile)
        : entry.credentialFile !== null) ||
      !Array.isArray(entry.loginArgs) ||
      !entry.loginArgs.every((arg) => typeof arg === "string" && !arg.includes("\0")) ||
      !Array.isArray(entry.logoutArgs) ||
      !entry.logoutArgs.every((arg) => typeof arg === "string" && !arg.includes("\0")) ||
      (entry.loginCommand !== undefined && !validLoginCommand(entry.loginCommand)) ||
      typeof entry.docsUrl !== "string" ||
      !/^https:\/\//u.test(entry.docsUrl) ||
      (entry.installableOnSignIn !== undefined &&
        (entry.installableOnSignIn !== true || entry.binaryPath !== null)) ||
      result.has(entry.runtimeAccountId)
    ) {
      throw new TypeError("ShoggothBackend runtimeCliAuth 条目无效");
    }
    if (!isRuntimeAvailable(entry.runtime)) continue;
    result.set(
      entry.runtimeAccountId,
      Object.freeze({
        runtime: entry.runtime,
        runtimeAccountId: entry.runtimeAccountId,
        name: entry.name,
        binaryPath: entry.binaryPath === null ? null : path.resolve(entry.binaryPath),
        binaryCandidatePath:
          entry.binaryCandidatePath === undefined ? null : path.resolve(entry.binaryCandidatePath),
        binarySource: entry.binarySource ?? null,
        unavailableReason: entry.binaryPath === null ? entry.unavailableReason : null,
        installableOnSignIn: entry.installableOnSignIn === true,
        accountHome: path.resolve(entry.accountHome),
        processHome: path.resolve(entry.processHome),
        homeEnv: entry.homeEnv,
        accountKind: entry.accountKind,
        credentialFile: entry.credentialFile,
        credentialProbe,
        loginArgs: Object.freeze([...entry.loginArgs]),
        logoutArgs: Object.freeze([...entry.logoutArgs]),
        loginCommand:
          entry.loginCommand === undefined
            ? null
            : Object.freeze({
                executable: path.resolve(entry.loginCommand.executable),
                args: Object.freeze([...entry.loginCommand.args]),
                env: Object.freeze({ ...entry.loginCommand.env }),
              }),
        docsUrl: entry.docsUrl,
      }),
    );
  }
  return result;
}

function validateRuntimeCliDiscovery(value) {
  if (
    !exactObject(value, ["instanceNonce", "rows"]) ||
    typeof value.instanceNonce !== "string" ||
    !/^[a-f0-9]{48}$/u.test(value.instanceNonce) ||
    !Array.isArray(value.rows) ||
    value.rows.length > SYSTEM_CLI_RUNTIMES.length
  ) {
    throw new TypeError("Invalid Service CLI discovery");
  }
  const descriptors = normalizeRuntimeCliAuth(value.rows);
  for (const descriptor of descriptors.values()) {
    const account = DEFAULT_RUNTIME_ACCOUNTS.find(
      (entry) => entry.id === descriptor.runtimeAccountId,
    );
    if (
      account?.kind !== "native-user" ||
      descriptor.accountKind !== account.kind ||
      descriptor.runtime !== account.runtime ||
      !SYSTEM_CLI_RUNTIMES.includes(account.runtime) ||
      descriptor.loginCommand !== null ||
      descriptor.installableOnSignIn ||
      (descriptor.binaryPath !== null &&
        (!descriptor.binaryCandidatePath || !descriptor.binarySource))
    ) {
      throw new TypeError("Invalid Service CLI account");
    }
  }
  return { instanceNonce: value.instanceNonce, descriptors };
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`;
}

function runtimeLoginCommand(descriptor) {
  const command = descriptor.loginCommand;
  if (!command) return runtimeCliCommand(descriptor, descriptor.loginArgs);
  return [
    "/usr/bin/env",
    ...Object.entries(command.env).map(([key, value]) => `${key}=${shellQuote(value)}`),
    shellQuote(command.executable),
    ...command.args.map(shellQuote),
  ].join(" ");
}

function runtimeCliCommand(descriptor, args) {
  if (!descriptor.binaryPath) return "";
  return [
    "/usr/bin/env",
    `HOME=${shellQuote(descriptor.processHome)}`,
    ...(descriptor.homeEnv ? [`${descriptor.homeEnv}=${shellQuote(descriptor.accountHome)}`] : []),
    shellQuote(descriptor.binaryPath),
    ...args.map(shellQuote),
  ].join(" ");
}

function managedCredentialPresence(home, credentialFile, accountKind) {
  const target = path.join(home, credentialFile);
  try {
    const homeStat = fs.lstatSync(home);
    const stat = fs.lstatSync(target);
    if (
      !homeStat.isDirectory() ||
      homeStat.isSymbolicLink() ||
      (accountKind === "shoggoth-managed" && (homeStat.mode & 0o077) !== 0) ||
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.nlink !== 1 ||
      (stat.mode & 0o077) !== 0 ||
      (typeof process.getuid === "function" &&
        (homeStat.uid !== process.getuid() || stat.uid !== process.getuid()))
    ) {
      return { present: false, error: "Managed CLI credential permissions are unsafe" };
    }
    const realHome = fs.realpathSync(home);
    const realTarget = fs.realpathSync(target);
    if (
      path.dirname(realTarget) !== realHome ||
      stat.size <= 0 ||
      stat.size > MAX_MANAGED_CREDENTIAL_FILE_BYTES
    ) {
      return { present: false, error: "Managed CLI credential is invalid" };
    }
    let credential;
    try {
      credential = JSON.parse(fs.readFileSync(target, "utf8"));
    } catch {
      return { present: false, error: "Managed CLI credential is invalid" };
    }
    if (!ownDataObject(credential)) {
      return { present: false, error: "Managed CLI credential is invalid" };
    }
    return { present: Object.keys(credential).length > 0, error: null };
  } catch (error) {
    return error?.code === "ENOENT"
      ? { present: false, error: null }
      : { present: false, error: "Managed CLI credential path cannot be inspected" };
  }
}

function safeString(value, maxBytes = 16 * 1024) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

function boundedText(value, maxBytes) {
  if (!safeString(value, maxBytes)) {
    if (typeof value !== "string" || !value.isWellFormed() || value.includes("\0")) return null;
    const encoded = Buffer.from(value, "utf8");
    const decoder = new TextDecoder("utf-8", { fatal: true });
    for (let end = Math.min(encoded.length, maxBytes); end >= Math.max(0, maxBytes - 3); end -= 1) {
      try {
        return decoder.decode(encoded.subarray(0, end));
      } catch {}
    }
    return "";
  }
  return value;
}

// A segment is immutable after its completed text snapshot. Runtime item ids
// are the fallback for adapters predating canonical segment ids; wording is
// deliberately not an identity because separate messages may repeat it.
function nativeTextReplayKey(payload) {
  if (typeof payload.segmentId === "string" && payload.segmentId)
    return `segment:${payload.segmentId}`;
  if (typeof payload.itemId === "string" && payload.itemId) return `item:${payload.itemId}`;
  return null;
}

function sameData(left, right) {
  if (Object.is(left, right)) return true;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameData(value, right[index]))
    );
  }
  if (!ownDataObject(left) || !ownDataObject(right)) return false;
  const leftKeys = Object.keys(left).sort();
  const rightKeys = Object.keys(right).sort();
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key, index) => key === rightKeys[index] && sameData(left[key], right[key]))
  );
}

function contentMetaMatches(meta, content) {
  if (content === null) return meta === null;
  return (
    meta !== null &&
    meta.byteLength === Buffer.byteLength(content, "utf8") &&
    meta.sha256 === crypto.createHash("sha256").update(content, "utf8").digest("hex")
  );
}

function fieldsMatch(value, expected) {
  return Object.entries(expected).every(([key, item]) => sameData(value[key], item));
}

async function mapBounded(values, concurrency, mapper) {
  const results = new Array(values.length);
  let nextIndex = 0;
  let firstError = null;
  const workers = Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (firstError === null) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= values.length) return;
      try {
        results[index] = await mapper(values[index], index);
      } catch (error) {
        firstError = error;
      }
    }
  });
  await Promise.all(workers);
  if (firstError !== null) throw firstError;
  return results;
}

function safeError(error, fallback = "SERVICE_UNAVAILABLE") {
  let candidate = null;
  const locallyCreated =
    error !== null &&
    (typeof error === "object" || typeof error === "function") &&
    SAFE_ADAPTER_ERRORS.has(error);
  try {
    const descriptor =
      error && (typeof error === "object" || typeof error === "function")
        ? Object.getOwnPropertyDescriptor(error, "code")
        : null;
    if (descriptor && Object.hasOwn(descriptor, "value") && typeof descriptor.value === "string")
      candidate = descriptor.value;
  } catch {
    /* hostile errors always collapse to the fixed fallback */
  }
  const code =
    candidate !== null && (locallyCreated || PUBLIC_SERVICE_ERROR_CODES.has(candidate))
      ? candidate
      : fallback;
  const output = new Error(CHAT_REQUEST_MESSAGES[code] || `Shoggoth 请求失败 (${code})`);
  output.code = code;
  try {
    if (Object.getOwnPropertyDescriptor(error, "admissionAccepted")?.value === false)
      output.admissionAccepted = false;
    if (Object.getOwnPropertyDescriptor(error, "receiptUncertain")?.value === true)
      output.receiptUncertain = true;
    if (Object.getOwnPropertyDescriptor(error, "systemIssue")?.value === "STORAGE_FULL")
      output.systemIssue = "STORAGE_FULL";
    // Connected but no reply before the deadline: the Service loop is busy, not gone.
    if (
      code === "REQUEST_TIMEOUT" &&
      (Object.getOwnPropertyDescriptor(error, "serviceBusy")?.value === true ||
        Object.getOwnPropertyDescriptor(error, "serviceRequestDiagnostic")?.value?.phase ===
          "response")
    )
      output.serviceBusy = true;
  } catch {
    /* only copy a literal Service rejection, never access a getter */
  }
  SAFE_ADAPTER_ERRORS.add(output);
  return output;
}

function sendOperationId(sessionKey, clientKey, randomUUID) {
  if (clientKey === undefined || clientKey === null) return `send-${randomUUID()}`;
  if (
    typeof clientKey !== "string" ||
    !clientKey.isWellFormed() ||
    Buffer.byteLength(clientKey, "utf8") > 128 ||
    !CLIENT_IDEMPOTENCY_KEY_PATTERN.test(clientKey)
  ) {
    throw safeError(null, "CHAT_IDEMPOTENCY_KEY_INVALID");
  }
  const digest = crypto
    .createHash("sha256")
    .update("shoggoth-chat-send\0", "utf8")
    .update(sessionKey, "utf8")
    .update("\0", "utf8")
    .update(clientKey, "utf8")
    .digest("hex");
  return `send-${digest}`;
}

function gatewaySessionKey(agentId, sessionKey) {
  return `agent:${agentId}:${sessionKey}`;
}

// Where a delivered watch notice was posted, as the chat page addresses it.
function watchActivityConversation({ conversation, agentId }) {
  if (conversation?.kind === "group")
    return { kind: "group", groupId: conversation.groupId, ownerScope: conversation.ownerScope };
  if (conversation?.kind === "chat" && agentId)
    return { kind: "chat", sessionKey: gatewaySessionKey(agentId, conversation.sessionKey) };
  return undefined;
}

function parseGatewaySessionKey(value) {
  const match = /^agent:([A-Za-z0-9][A-Za-z0-9._:-]*):([0-9a-f-]+)$/u.exec(String(value || ""));
  if (!match || !UUID_PATTERN.test(match[2])) {
    const error = new Error("Shoggoth 会话标识无效");
    error.code = "CHAT_SESSION_INVALID";
    throw error;
  }
  return { agentId: match[1], sessionKey: match[2] };
}

function runFromSnapshot(snapshot, runId) {
  if (
    !exactObject(snapshot, ["run"]) &&
    !exactObject(snapshot, ["run", "queue"]) &&
    !exactObject(snapshot, ["run", "interaction"])
  )
    return null;
  let result;
  try {
    result = validateChatServiceResult("run.get", { run: snapshot.run });
  } catch {
    return null;
  }
  if (Object.hasOwn(snapshot, "queue")) {
    const queue = snapshot.queue;
    const hasStage = ownDataObject(queue) && Object.hasOwn(queue, "stage");
    if (
      result.run.status !== "queued" ||
      !exactObject(queue, ["status", "reason", "queuedAt", ...(hasStage ? ["stage"] : [])]) ||
      queue.status !== "queued" ||
      !safeString(queue.reason, 128) ||
      !Number.isSafeInteger(queue.queuedAt) ||
      queue.queuedAt < 0 ||
      (hasStage && (queue.reason !== "CONTEXT_COMPACTING" || queue.stage !== "reconnecting"))
    )
      return null;
  }
  return result.run.id === runId ? result.run : null;
}

function interactionFromSnapshot(snapshot, runId, requestId, type) {
  if (
    !exactObject(snapshot, ["run", "interaction"]) ||
    !exactObject(snapshot.interaction, ["type", "payload"]) ||
    snapshot.interaction.type !== type ||
    snapshot.interaction.payload?.requestId !== requestId
  )
    return null;
  try {
    return normalizeInteractiveRequestV1({
      runId,
      eventType: type,
      payload: snapshot.interaction.payload,
      expiresAt: snapshot.interaction.payload.expiresAt ?? null,
    });
  } catch {
    return null;
  }
}

function terminalFromSnapshot(snapshot, runId) {
  const run = runFromSnapshot(snapshot, runId);
  return run && TERMINAL_RUN_STATUSES.has(run.status) ? run : null;
}

// The protocol brands the in-process authoritative null reset with a WeakSet.
// That brand intentionally cannot survive JSONL. The desktop client therefore
// rechecks the exact, terminal-only wire form here instead of trusting an
// unvalidated snapshot received across the socket.
function validateWireNullReset(value) {
  const fields = [
    "runId",
    "streamId",
    "events",
    "cursor",
    "nextCursor",
    "hasMore",
    "baseSeq",
    "latestSeq",
    "gap",
    "snapshot",
  ];
  if (
    !exactObject(value, fields) ||
    typeof value.runId !== "string" ||
    !UUID_PATTERN.test(value.streamId) ||
    !Array.isArray(value.events) ||
    value.events.length !== 0 ||
    value.cursor !== 0 ||
    value.nextCursor !== 0 ||
    value.hasMore !== false ||
    value.baseSeq !== 0 ||
    value.latestSeq !== 0 ||
    !exactObject(value.gap, [
      "code",
      "requestedStreamId",
      "currentStreamId",
      "requestedAfterSeq",
      "baseSeq",
      "latestSeq",
    ]) ||
    value.gap.code !== "STREAM_RESET" ||
    value.gap.requestedStreamId !== null ||
    value.gap.currentStreamId !== value.streamId ||
    value.gap.requestedAfterSeq !== 0 ||
    value.gap.baseSeq !== 0 ||
    value.gap.latestSeq !== 0
  ) {
    throw safeError(null, "CHAT_RESPONSE_INVALID");
  }
  const terminal = terminalFromSnapshot(value.snapshot, value.runId);
  if (!terminal) throw safeError(null, "CHAT_RESPONSE_INVALID");
  return {
    runId: value.runId,
    streamId: value.streamId,
    events: [],
    cursor: 0,
    nextCursor: 0,
    hasMore: false,
    baseSeq: 0,
    latestSeq: 0,
    gap: structuredClone(value.gap),
    snapshot: { run: terminal },
  };
}

function validateServiceEventPage(value, params) {
  const fields = [
    "streamId",
    "events",
    "cursor",
    "nextCursor",
    "hasMore",
    "oldestSeq",
    "baseSeq",
    "latestSeq",
    "gap",
    "snapshot",
  ];
  if (
    !exactObject(value, fields) ||
    !Array.isArray(value.events) ||
    typeof value.streamId !== "string" ||
    !UUID_PATTERN.test(value.streamId) ||
    value.events.length > MAX_SERVICE_EVENTS ||
    !Number.isSafeInteger(value.cursor) ||
    value.cursor < 0 ||
    value.nextCursor !== value.cursor ||
    typeof value.hasMore !== "boolean" ||
    !Number.isSafeInteger(value.oldestSeq) ||
    value.oldestSeq < 1 ||
    !Number.isSafeInteger(value.baseSeq) ||
    value.baseSeq < 0 ||
    !Number.isSafeInteger(value.latestSeq) ||
    value.latestSeq < value.baseSeq
  ) {
    throw new TypeError("invalid events.subscribe response");
  }
  const requestedAfterSeq = params?.afterSeq ?? 0;
  let previousSeq = requestedAfterSeq;
  for (const event of value.events) {
    if (
      !exactObject(event, ["seq", "type", "payload"]) ||
      !Number.isSafeInteger(event.seq) ||
      event.seq <= previousSeq ||
      event.seq > value.latestSeq ||
      typeof event.type !== "string" ||
      event.type.length === 0 ||
      !event.type.isWellFormed() ||
      Buffer.byteLength(event.type, "utf8") > 128 ||
      event.payload === undefined
    ) {
      throw new TypeError("invalid events.subscribe event");
    }
    if (event.type === "agent.profile.renamed" || event.type === "agent.profile.changed") {
      const payload = event.payload;
      if (
        !exactObject(payload, ["profileId", "backendId"]) ||
        !safeString(payload.profileId, 256) ||
        payload.profileId.length === 0 ||
        !safeString(payload.backendId, 128) ||
        payload.backendId.length === 0
      ) {
        throw new TypeError("invalid Agent profile event");
      }
    } else if (event.type === "group.changed") {
      if (
        !exactObject(event.payload, ["groupId"]) ||
        !safeString(event.payload.groupId, 128) ||
        event.payload.groupId.length === 0
      )
        throw new TypeError("invalid group chat event");
    } else if (event.type === "background.task.approvals.changed") {
      if (
        !exactObject(event.payload, ["profileId"]) ||
        !UUID_PATTERN.test(event.payload.profileId)
      ) {
        throw new TypeError("invalid background approvals event");
      }
    } else if (event.type === "learning.changed") {
      const p = event.payload;
      if (
        !exactObject(p, ["noticeId", "profileId", "change", "attention"]) ||
        !learningProtocol.id(p.noticeId) ||
        !learningProtocol.id(p.profileId) ||
        ![
          "create",
          "patch",
          "pin",
          "unpin",
          "archive",
          "restore",
          "adopt",
          "revert",
          "edit",
          "withdraw",
          "pending_review",
          "failed",
          "outcome_unknown",
        ].includes(p.change) ||
        typeof p.attention !== "boolean"
      )
        throw new TypeError("invalid learning change event");
    } else if (event.type === "runtime.context.updated") {
      const payload = event.payload;
      if (
        !exactObject(payload, ["profileId", "sessionKey"]) ||
        !safeString(payload.profileId, 256) ||
        payload.profileId.length === 0 ||
        !UUID_PATTERN.test(payload.sessionKey)
      )
        throw new TypeError("invalid context observation event");
    } else if (event.type === "federation.chat.terminal") {
      const payload = event.payload;
      if (
        !exactObject(payload, [
          "runId",
          "profileId",
          "sessionKey",
          "status",
          "result",
          "errorCode",
          "finishedAt",
          ...(Object.hasOwn(payload || {}, "outputDisposition") ? ["outputDisposition"] : []),
        ]) ||
        typeof payload.runId !== "string" ||
        payload.runId.length === 0 ||
        (payload.outputDisposition !== undefined &&
          !["deliver", "silent"].includes(payload.outputDisposition)) ||
        (payload.outputDisposition === "silent" &&
          (payload.status !== "completed" || payload.result !== null)) ||
        !payload.runId.isWellFormed() ||
        payload.runId.includes("\0") ||
        Buffer.byteLength(payload.runId, "utf8") > 256 ||
        typeof payload.profileId !== "string" ||
        payload.profileId.length === 0 ||
        !payload.profileId.isWellFormed() ||
        payload.profileId.includes("\0") ||
        Buffer.byteLength(payload.profileId, "utf8") > 256 ||
        typeof payload.sessionKey !== "string" ||
        payload.sessionKey.length === 0 ||
        !payload.sessionKey.isWellFormed() ||
        payload.sessionKey.includes("\0") ||
        Buffer.byteLength(payload.sessionKey, "utf8") > 512 ||
        !UUID_PATTERN.test(payload.sessionKey) ||
        !TERMINAL_RUN_STATUSES.has(payload.status) ||
        (payload.result !== null &&
          (typeof payload.result !== "string" ||
            !payload.result.isWellFormed() ||
            payload.result.includes("\0") ||
            Buffer.byteLength(payload.result, "utf8") > 32 * 1024)) ||
        (payload.errorCode !== null &&
          (typeof payload.errorCode !== "string" || !SAFE_CODE_PATTERN.test(payload.errorCode))) ||
        !Number.isSafeInteger(payload.finishedAt) ||
        payload.finishedAt < 0
      ) {
        throw new TypeError("invalid federation terminal event");
      }
    } else if (event.type === "federation.chat.interaction") {
      const payload = event.payload;
      const interaction = payload?.interaction;
      const watch = Object.hasOwn(payload || {}, "watchId");
      if (
        !exactObject(payload, [
          "runId",
          "profileId",
          "sessionKey",
          "interaction",
          ...(watch ? ["watchId"] : []),
        ]) ||
        (watch &&
          (typeof payload.watchId !== "string" ||
            !/^watch-[a-f0-9]{64}$/u.test(payload.watchId))) ||
        typeof payload.runId !== "string" ||
        payload.runId.length === 0 ||
        !payload.runId.isWellFormed() ||
        payload.runId.includes("\0") ||
        Buffer.byteLength(payload.runId, "utf8") > 128 ||
        typeof payload.profileId !== "string" ||
        payload.profileId.length === 0 ||
        !payload.profileId.isWellFormed() ||
        payload.profileId.includes("\0") ||
        Buffer.byteLength(payload.profileId, "utf8") > 256 ||
        typeof payload.sessionKey !== "string" ||
        payload.sessionKey.length === 0 ||
        !payload.sessionKey.isWellFormed() ||
        payload.sessionKey.includes("\0") ||
        Buffer.byteLength(payload.sessionKey, "utf8") > 512 ||
        !UUID_PATTERN.test(payload.sessionKey) ||
        !exactObject(interaction, ["phase", "eventType", "requestId", "payload"]) ||
        !["requested", "resolved"].includes(interaction.phase) ||
        !["approval", "prompt"].includes(interaction.eventType) ||
        typeof interaction.requestId !== "string" ||
        interaction.requestId.length === 0 ||
        !interaction.requestId.isWellFormed() ||
        interaction.requestId.includes("\0") ||
        Buffer.byteLength(interaction.requestId, "utf8") > 128 ||
        !SAFE_INTERACTION_ID_PATTERN.test(interaction.requestId) ||
        (interaction.phase === "requested" &&
          (!ownDataObject(interaction.payload) ||
            interaction.payload.requestId !== interaction.requestId)) ||
        (interaction.phase === "resolved" && interaction.payload !== null)
      ) {
        throw new TypeError("invalid federation interaction event");
      }
    }
    previousSeq = event.seq;
  }
  if (value.events.length > 0 && value.cursor !== previousSeq) {
    throw new TypeError("invalid events.subscribe cursor");
  }
  if (value.gap === null) {
    if (value.snapshot !== null) throw new TypeError("invalid events.subscribe snapshot");
  } else if (
    !exactObject(value.gap, ["code", "requestedAfterSeq", "baseSeq", "oldestSeq"]) ||
    value.gap.code !== "CURSOR_GAP" ||
    value.gap.requestedAfterSeq !== requestedAfterSeq ||
    value.gap.baseSeq !== value.baseSeq ||
    value.gap.oldestSeq !== value.oldestSeq ||
    !exactObject(value.snapshot, ["kind", "baseSeq", "latestSeq"]) ||
    value.snapshot.kind !== "cursor-reset" ||
    value.snapshot.baseSeq !== value.baseSeq ||
    value.snapshot.latestSeq !== value.latestSeq ||
    value.events.length !== 0 ||
    value.cursor !== value.baseSeq
  ) {
    throw new TypeError("invalid events.subscribe gap");
  }
  return structuredClone(value);
}

function validateServiceResult(method, value, params) {
  try {
    if (companionProtocol.METHODS.has(method))
      return companionProtocol.validateResult(method, value);
    if (method === dashboardDesign.METHOD) return dashboardDesign.validateResult(value);
    if (method === "provider.list") {
      if (!Array.isArray(value)) throw new TypeError("Invalid provider list");
      return value.map(require("../agent-service/product-store").validateModelProvider);
    }
    if (method === cliVersionProtocol.READ || method === cliVersionProtocol.UPDATE)
      return cliVersionProtocol.validateResult(value);
    if (method === SYSTEM_CLI_DISCOVERY_METHOD) return validateRuntimeCliDiscovery(value);
    if (method === "chat.session.prewarm") {
      if (
        !exactObject(value, ["supported", "state"]) ||
        typeof value.supported !== "boolean" ||
        !["ready", "scheduled", "busy", "unavailable", "unsupported"].includes(value.state)
      )
        throw new TypeError("Invalid preparation response");
      return { ...value };
    }
    if (require("./chat-secret-contract").SECRET_METHODS.includes(method))
      return require("./chat-secret-contract").validateSecretResult(method, value);
    if (method === "runtime.extension.status.get")
      return require("../agent-service/runtime-extension-status-protocol").validateResult(value);
    if (codexDesktopProtocol.METHODS.includes(method))
      return codexDesktopProtocol.validateResult(method, value);
    if (codexAutomationProtocol.METHODS.includes(method))
      return codexAutomationProtocol.validateResult(method, value, params);
    if (require("../agent-service/product-context-protocol").METHODS.includes(method))
      return require("../agent-service/product-context-protocol").validateMethodResult(
        method,
        value,
      );
    if (
      require("../agent-service/runtime-selection-policy").RUNTIME_POLICY_METHODS.includes(method)
    ) {
      return require("../agent-service/runtime-selection-policy").validateRuntimeSelectionPolicy(
        value,
      );
    }
    if (SESSION_RUNTIME_METHODS.includes(method))
      return validateSessionRuntimeResult(value, params);
    if (RUNTIME_ACCOUNT_SERVICE_METHOD_SET.has(method))
      return validateRuntimeAccountServiceResult(method, value);
    if (AGENT_BINDING_METHODS.includes(method))
      return validateAgentBindingResult(method, value, params);
    if (NATIVE_RUNTIME_CONFIG_METHODS.includes(method))
      return validateNativeRuntimeConfigResult(method, value);
    if (require("../agent-service/page-contract").PAGE_RPC_METHODS.includes(method)) {
      return require("../agent-service/page-contract").validatePageRpcResult(method, value);
    }
    if (agentFileProtocol.METHODS.includes(method))
      return agentFileProtocol.validateResult(method, value, params);
    if (NATIVE_MEMORY_CONFIG_METHODS.includes(method))
      return validateNativeMemoryConfigResult(method, value);
    if (NATIVE_MEMORY_SHARING_METHODS.includes(method))
      return validateNativeMemorySharingResult(method, value);
    if (method === activeMemoryCommand.METHOD)
      return activeMemoryCommand.validateResult(value, params);
    if (method === activeMemoryStatus.METHOD)
      return activeMemoryStatus.validateResult(value, params);
    if (memoryProviderOwnerProtocol.METHODS.includes(method))
      return memoryProviderOwnerProtocol.validateResult(method, value);
    if (method.startsWith("provider.endpoints."))
      return validateCustomEndpointResult(method, value);
    if (INSPIRATION_SERVICE_METHOD_SET.has(method))
      return validateInspirationServiceResult(method, value);
    if (method === "watch.activities" || method === "watch.noticeTarget")
      return require("../agent-service/condition-watch-protocol").validateResult(method, value);
    if (method === "notification.cron.claim") {
      if (!exactObject(value, ["accepted"]) || typeof value.accepted !== "boolean")
        throw safeError(null, "CHAT_RESPONSE_INVALID");
      return value;
    }
    if (method.startsWith("nativeExtension."))
      return require("../agent-service/native-extension-protocol").validateResult(
        method,
        value,
        params,
      );
    if (method.startsWith("followUp."))
      return require("../agent-service/follow-up-protocol").validateResult(method, value, params);
    if (PROACTIVE_SERVICE_METHOD_SET.has(method))
      return validateProactiveServiceResult(method, value, params);
    if (webSettingsProtocol.METHODS.includes(method))
      return webSettingsProtocol.validateResult(value);
    if (learningProtocol.METHODS.has(method)) return learningProtocol.validateResult(method, value);
    if (GROUP_CHAT_SERVICE_METHOD_SET.has(method))
      return validateGroupChatServiceResult(method, value);
    if (
      require("../agent-service/background-task-rpc").BACKGROUND_TASK_SERVICE_METHODS.has(method)
    ) {
      return require("../agent-service/background-task-rpc").validateBackgroundTaskResult(
        method,
        value,
      );
    }
    if (method === "service.status") {
      if (
        !ownDataObject(value) ||
        value.healthy !== true ||
        typeof value.pendingCommandsLocked !== "boolean" ||
        typeof value.mcpCredentialsLocked !== "boolean" ||
        (value.chatAcceptanceV1 !== undefined && typeof value.chatAcceptanceV1 !== "boolean") ||
        (value.activeMemoryCommands !== undefined &&
          typeof value.activeMemoryCommands !== "boolean") ||
        (value.nativeCliVersions !== undefined && typeof value.nativeCliVersions !== "boolean") ||
        (value.nativeCliDiscovery !== undefined && typeof value.nativeCliDiscovery !== "boolean") ||
        (value.instanceNonce !== undefined &&
          (typeof value.instanceNonce !== "string" || !/^[a-f0-9]{48}$/u.test(value.instanceNonce)))
      ) {
        throw new TypeError("invalid service.status response");
      }
      return Object.freeze({
        healthy: true,
        pendingCommandsLocked: value.pendingCommandsLocked,
        mcpCredentialsLocked: value.mcpCredentialsLocked,
        activeMemoryCommands: value.activeMemoryCommands === true,
        nativeCliDiscovery: value.nativeCliDiscovery === true,
        ...(value.nativeCliVersions === true ? { nativeCliVersions: true } : {}),
        chatAcceptanceV1: value.chatAcceptanceV1 === true,
        ...(value.instanceNonce === undefined ? {} : { instanceNonce: value.instanceNonce }),
      });
    }
    if (method === "events.subscribe") return validateServiceEventPage(value, params);
    if (CONNECTOR_METHODS.includes(method)) return validateConnectorResult(method, value, params);
    if (LARK_CLI_METHODS.includes(method)) return validateLarkCliResult(method, value);
    if (OFFICIAL_SKILL_METHODS.includes(method)) return validateOfficialSkillResult(method, value);
    if (APPLE_DEVICE_METHODS.includes(method)) return validateAppleDeviceResult(method, value);
    if (method === "plugins.external.calls.list") return validateExternalPluginAuditPage(value);
    if (DOMAIN_SERVICE_METHOD_SET.has(method)) {
      return validateDomainServiceResult(method, value, params);
    }
    if (AGENT_LIFECYCLE_METHOD_SET.has(method)) {
      return validateAgentLifecycleResult(method, value);
    }
    if (PROFILE_SERVICE_METHOD_SET.has(method)) {
      return validateProfileServiceResult(method, value);
    }
    if (AGENT_HARNESS_METHOD_SET.has(method)) {
      return validateAgentHarnessResult(method, value, params);
    }
    if (method === "usage.series") return validateUsageSeries(value);
    if (method === "usage.breakdown") return validateUsageBreakdown(value);
    return validateChatServiceResult(method, value);
  } catch (error) {
    if (
      method === "run.subscribe" &&
      value?.gap?.code === "STREAM_RESET" &&
      value.gap.requestedStreamId === null
    )
      return validateWireNullReset(value);
    throw safeError(
      error,
      method === "service.status"
        ? "SERVICE_UNAVAILABLE"
        : method.startsWith("usage.")
          ? "USAGE_RESPONSE_INVALID"
          : method.startsWith("connector.")
            ? "CONNECTOR_RESPONSE_INVALID"
            : method.startsWith("plugins.")
              ? "PLUGIN_RESPONSE_INVALID"
              : webSettingsProtocol.METHODS.includes(method)
                ? "WEB_SETTINGS_UNAVAILABLE"
                : learningProtocol.METHODS.has(method)
                  ? "LEARNING_UNAVAILABLE"
                  : PROACTIVE_SERVICE_METHOD_SET.has(method)
                    ? "PROACTIVE_RESPONSE_INVALID"
                    : GROUP_CHAT_SERVICE_METHOD_SET.has(method)
                      ? "GROUP_CHAT_UNAVAILABLE"
                      : AGENT_HARNESS_METHOD_SET.has(method)
                        ? "HARNESS_RESPONSE_INVALID"
                        : "CHAT_RESPONSE_INVALID",
    );
  }
}

function encodedBytes(value, code = "RESPONSE_TOO_LARGE") {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    throw safeError(null, code);
  }
}

// Built-in CLI Agents can be deleted; only the default Shoggoth Agent cannot.
const PROTECTED_NATIVE_PROFILE_IDS = new Set([DEFAULT_AGENT_PROFILE_ID]);

// Built-in CLI profiles are persisted when their runtime is first discovered.
// Their createdAt survives disconnects and restarts, so the card number follows
// the first connection instead of the current service response order.
function compareNativeAgentProfiles(left, right) {
  if (left.isDefault !== right.isDefault) return left.isDefault ? -1 : 1;
  return left.createdAt - right.createdAt;
}

function runtimeAccountReferenceCounts(profiles) {
  const counts = new Map();
  for (const profile of profiles) {
    counts.set(profile.runtimeAccountId, (counts.get(profile.runtimeAccountId) || 0) + 1);
  }
  return counts;
}

function profileToAgent(
  profile,
  backendId,
  sharedAgentCount = 1,
  codexAutomationOwnerId = undefined,
) {
  return Object.freeze({
    codexAutomationOwner: isCodexAutomationOwner(profile, codexAutomationOwnerId),
    id: profile.agentId,
    name: profile.name,
    model: profile.defaultModel || undefined,
    provider: profile.providerRef || profile.runtime || undefined,
    runtime: profile.runtime,
    runtimeAccountId: profile.runtimeAccountId,
    environmentKind: DEFAULT_RUNTIME_ACCOUNTS.find(
      (account) => account.id === profile.runtimeAccountId,
    )?.kind,
    sharedAgentCount,
    backendId,
  });
}

function profileToManagedAgent(
  profile,
  backendId,
  lifecycleState = profile.enabled ? "active" : "archived",
  sharedAgentCount = 1,
  codexAutomationOwnerId = undefined,
) {
  return Object.freeze({
    ...profileToAgent(profile, backendId, sharedAgentCount, codexAutomationOwnerId),
    isDefault: profile.isDefault === true,
    protected: profile.isDefault === true || PROTECTED_NATIVE_PROFILE_IDS.has(profile.id),
    archived: profile.enabled !== true,
    lifecycleState,
    updatedAt: profile.updatedAt,
  });
}

// A model row's source on a Profile: rows without `modelProviderRef` use the
// Profile default; "@chatgpt" is ChatGPT (the Codex runtime's own catalog).
function modelRowProvider(profile, model) {
  profile = runtimeModelProfile(profile);
  if (model.modelProviderRef === "@chatgpt") return profile.runtime;
  return model.modelProviderRef || profile.providerRef || profile.runtime;
}

function profileAtRuntimeBinding(profile, binding) {
  return runtimeModelProfile(
    binding
      ? {
          ...profile,
          runtime: binding.runtime,
          runtimeProfileId: binding.runtimeProfileId,
          runtimeAccountId: binding.runtimeAccountId,
        }
      : profile,
    binding,
  );
}

function sessionToRow(profile, value, backendId) {
  const next = value.nextRuntimeSelection;
  const modelSettings = next?.modelSettings ?? value.modelSettings;
  const title = typeof value.title === "string" && value.title.length > 0 ? value.title : undefined;
  // The session list already files inspiration sessions under their own category, so the note names itself.
  const derivedTitle = value.proactiveTarget
    ? "Main session"
    : value.inspirationTitle
      ? value.inspirationTitle
      : typeof value.derivedTitle === "string" && value.derivedTitle.length > 0
        ? value.derivedTitle
        : undefined;
  return Object.freeze({
    key: gatewaySessionKey(profile.agentId, value.sessionKey),
    kind: value.cronJobId ? "cron" : "direct",
    label: title,
    displayName: title,
    ...(derivedTitle ? { derivedTitle } : {}),
    ...(value.inspirationId ? { inspirationId: value.inspirationId } : {}),
    ...(value.source === "companion" ? { source: "companion" } : {}),
    ...(value.proactiveTarget
      ? { source: "proactive", proactiveTarget: true, mainSession: true }
      : {}),
    ...(value.source === "codex-desktop"
      ? {
          source: "codex-desktop",
          ...(value.codexDesktopWriter ? { codexDesktopWriter: value.codexDesktopWriter } : {}),
        }
      : {}),
    subject: undefined,
    updatedAt: value.updatedAt,
    sessionId: value.sessionKey,
    agentId: profile.agentId,
    agentName: profile.name,
    runtime: profile.runtime,
    model: next?.model || value.modelOverride || profile.defaultModel || undefined,
    ...(modelSettings
      ? { thinkingLevel: modelSettings.thinkingLevel, fastMode: modelSettings.serviceTier !== null }
      : {}),
    ...(value.contextCapabilities
      ? { contextUsage: value.contextUsage, contextCapabilities: value.contextCapabilities }
      : {}),
    ...(value.productContext ? { productContext: value.productContext } : {}),
    permissionMode: next
      ? next.permissionMode || undefined
      : value.permissionMode ||
        defaultRuntimePermissionMode(profile.runtime || "codex", profile.permissionPolicy),
    provider: profile.providerRef || profile.runtime,
    backendId,
  });
}

function assertGatewayMessage(value) {
  if (
    !ownDataObject(value) ||
    !safeString(value.id, 256) ||
    value.id.length === 0 ||
    !["user", "assistant", "toolResult", "system"].includes(value.role) ||
    !Array.isArray(value.content)
  ) {
    throw safeError(null, "CHAT_HISTORY_INVALID");
  }
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    throw safeError(null, "CHAT_HISTORY_INVALID");
  }
  if (!safeString(encoded, MAX_CHAT_HISTORY_BYTES)) throw safeError(null, "CHAT_HISTORY_TOO_LARGE");
  return structuredClone(value);
}

// Older terminal records classified gateway outages as a model rejection.
function displayedRuntimeErrorCode(code, failure) {
  return code === "RUNTIME_MODEL_UNAVAILABLE" &&
    classifyProviderFailureDetail(failure) === "RUNTIME_UPSTREAM_UNAVAILABLE"
    ? "RUNTIME_UPSTREAM_UNAVAILABLE"
    : code;
}

function runtimeErrorMessage(code, failure) {
  const localProjection = code === "SECRET_MODEL_PROJECTION_UNAVAILABLE";
  // Old OpenCode records only repeated the SDK's synthetic 400 and public code.
  if (localProjection && failure?.message === code) return RUNTIME_START_MESSAGES[code];
  const detail = localProjection
    ? failureDetailText(failure, "本地原因").replace(/\n([A-Za-z0-9_]+)$/u, " · $1")
    : failureDetailText(
        failure,
        ["PI_TOOL_DESCRIPTION_TOO_LARGE", "PI_TOOL_CATALOG_TOO_LARGE"].includes(code)
          ? "启动详情"
          : undefined,
      );
  const generic = /(?:^RUN_FAILED$|_TURN_FAILED$|_START_FAILED$|_RUNTIME_FAILED$)/u.test(code);
  const summary =
    detail && generic
      ? "本次任务执行失败，未自动重放"
      : RUNTIME_START_MESSAGES[code] || `Shoggoth 任务未完成 (${code})`;
  return detail ? `${summary}\n${detail}\n错误码：${code}` : summary;
}

function displayHistoryMessage(message, item) {
  if (
    item.type !== "error" ||
    item.role !== "system" ||
    message.role !== "system" ||
    message.content.length !== 1 ||
    message.content[0]?.type !== "text"
  )
    return message;
  const code = message.content[0].text;
  if (
    (code === "FOLLOW_UP_CREATED_REPLY_INTERRUPTED" && message.notice === "followUpCreated") ||
    (code === "SCHEDULE_SAVED_REPLY_INTERRUPTED" && message.notice === "scheduleSaved") ||
    (code === "TASKS_SAVED_REPLY_INTERRUPTED" && message.notice === "tasksSaved")
  ) {
    message.content[0].text = RUNTIME_START_MESSAGES[code];
    return message;
  }
  if (
    typeof code === "string" &&
    SAFE_CODE_PATTERN.test(code) &&
    (RUNTIME_START_MESSAGES[code] || message.failure)
  ) {
    // The durable error code remains the identity for terminal recovery.
    if (message.failure) message.failure = runtimeFailureDetail(message.failure);
    const displayCode = displayedRuntimeErrorCode(code, message.failure);
    message.content[0].text = `错误：${runtimeErrorMessage(displayCode, message.failure)}`;
    if (message.errorCode === code || code.startsWith("PRODUCT_COMPACTION_"))
      message.errorCode = displayCode;
  }
  return message;
}

function reassembleHistory(items) {
  if (!Array.isArray(items) || items.length > MAX_HISTORY_ITEMS) {
    throw safeError(null, "CHAT_HISTORY_TOO_LARGE");
  }
  let totalBytes = 0;
  for (const item of items) {
    try {
      totalBytes += Buffer.byteLength(JSON.stringify(item), "utf8");
    } catch {
      throw safeError(null, "CHAT_HISTORY_INVALID");
    }
    if (totalBytes > MAX_CHAT_HISTORY_BYTES) throw safeError(null, "CHAT_HISTORY_TOO_LARGE");
  }
  const output = [];
  const seenMessageIds = new Set();
  for (let index = 0; index < items.length; ) {
    const item = items[index];
    if (item.fragment === null) {
      if (!exactObject(item.payload, ["message"])) throw safeError(null, "CHAT_HISTORY_INVALID");
      const message = assertGatewayMessage(item.payload.message);
      if (seenMessageIds.has(message.id)) throw safeError(null, "CHAT_HISTORY_DUPLICATE");
      seenMessageIds.add(message.id);
      output.push(displayHistoryMessage(message, item));
      index += 1;
      continue;
    }

    const identity = item.fragment;
    const payload = item.payload;
    if (
      identity.index !== 0 ||
      identity.count < 2 ||
      identity.count > MAX_FRAGMENT_COUNT ||
      !exactObject(payload, ["encoding", "sha256", "data"]) ||
      payload.encoding !== "gateway-message-json-utf8" ||
      !/^[a-f0-9]{64}$/u.test(payload.sha256) ||
      !safeString(payload.data, MAX_ITEM_BYTES)
    ) {
      throw safeError(null, "CHAT_HISTORY_FRAGMENT_INVALID");
    }
    if (index + identity.count > items.length || seenMessageIds.has(identity.messageId)) {
      throw safeError(null, "CHAT_HISTORY_FRAGMENT_INCOMPLETE");
    }
    const fragments = items.slice(index, index + identity.count);
    const data = [];
    for (let fragmentIndex = 0; fragmentIndex < fragments.length; fragmentIndex += 1) {
      const fragment = fragments[fragmentIndex];
      if (
        fragment.fragment?.messageId !== identity.messageId ||
        fragment.fragment?.index !== fragmentIndex ||
        fragment.fragment?.count !== identity.count ||
        !exactObject(fragment.payload, ["encoding", "sha256", "data"]) ||
        fragment.payload.encoding !== payload.encoding ||
        fragment.payload.sha256 !== payload.sha256 ||
        !safeString(fragment.payload.data, MAX_ITEM_BYTES)
      ) {
        throw safeError(null, "CHAT_HISTORY_FRAGMENT_INCOMPLETE");
      }
      data.push(fragment.payload.data);
    }
    const serialized = data.join("");
    if (
      !serialized.isWellFormed() ||
      Buffer.byteLength(serialized, "utf8") > MAX_CHAT_HISTORY_BYTES ||
      crypto.createHash("sha256").update(serialized, "utf8").digest("hex") !== payload.sha256
    ) {
      throw safeError(null, "CHAT_HISTORY_FRAGMENT_CORRUPT");
    }
    let message;
    try {
      message = JSON.parse(serialized);
    } catch {
      throw safeError(null, "CHAT_HISTORY_FRAGMENT_CORRUPT");
    }
    message = assertGatewayMessage(message);
    if (message.id !== identity.messageId) throw safeError(null, "CHAT_HISTORY_FRAGMENT_CORRUPT");
    seenMessageIds.add(message.id);
    output.push(displayHistoryMessage(message, item));
    index += identity.count;
  }
  return output;
}

class ShoggothBackend extends AgentBackend {
  constructor(options = {}) {
    super();
    const backendId = options.id === undefined ? "shoggoth" : options.id;
    const backendName = options.name === undefined ? "Shoggoth" : options.name;
    const connectionMode =
      options.connectionMode === undefined ? "builtin-service" : options.connectionMode;
    if (backendId !== "shoggoth") {
      throw new TypeError("ShoggothBackend id 必须为 shoggoth");
    }
    if (
      typeof backendName !== "string" ||
      backendName.length === 0 ||
      !backendName.isWellFormed() ||
      Buffer.byteLength(backendName, "utf8") > 128
    ) {
      throw new TypeError("ShoggothBackend name 必须是非空短字符串");
    }
    if (!CONNECTION_MODES.has(connectionMode)) {
      throw new TypeError("ShoggothBackend connectionMode 无效");
    }
    if (options.claimsAgentId !== undefined && typeof options.claimsAgentId !== "function") {
      throw new TypeError("ShoggothBackend claimsAgentId 必须是函数");
    }
    if (options.requestService !== undefined && typeof options.requestService !== "function") {
      throw new TypeError("ShoggothBackend requestService 必须是函数");
    }
    if (options.readToken !== undefined && typeof options.readToken !== "function") {
      throw new TypeError("ShoggothBackend readToken 必须是函数");
    }
    if (
      options.getNativeRuntimeConfig !== undefined &&
      typeof options.getNativeRuntimeConfig !== "function"
    ) {
      throw new TypeError("ShoggothBackend getNativeRuntimeConfig 必须是函数");
    }
    if (
      options.getNativeMemoryConfig !== undefined &&
      typeof options.getNativeMemoryConfig !== "function"
    ) {
      throw new TypeError("ShoggothBackend getNativeMemoryConfig 必须是函数");
    }
    if (
      options.getNativeMemorySharingConfig !== undefined &&
      typeof options.getNativeMemorySharingConfig !== "function"
    ) {
      throw new TypeError("ShoggothBackend getNativeMemorySharingConfig 必须是函数");
    }
    if (
      options.updateNativeMemoryConfig !== undefined &&
      typeof options.updateNativeMemoryConfig !== "function"
    ) {
      throw new TypeError("ShoggothBackend updateNativeMemoryConfig 必须是函数");
    }
    if (options.randomUUID !== undefined && typeof options.randomUUID !== "function") {
      throw new TypeError("ShoggothBackend randomUUID 必须是函数");
    }
    if (options.now !== undefined && typeof options.now !== "function") {
      throw new TypeError("ShoggothBackend now 必须是函数");
    }
    if (options.readinessNow !== undefined && typeof options.readinessNow !== "function") {
      throw new TypeError("ShoggothBackend readinessNow 必须是函数");
    }
    if (options.delay !== undefined && typeof options.delay !== "function") {
      throw new TypeError("ShoggothBackend delay 必须是函数");
    }
    if (
      options.timeZone !== undefined &&
      (typeof options.timeZone !== "string" ||
        options.timeZone.length === 0 ||
        Buffer.byteLength(options.timeZone, "utf8") > 128)
    ) {
      throw new TypeError("ShoggothBackend timeZone 必须是有效时区字符串");
    }
    if (
      options.version !== undefined &&
      (typeof options.version !== "string" ||
        options.version.length === 0 ||
        Buffer.byteLength(options.version, "utf8") > 128)
    ) {
      throw new TypeError("ShoggothBackend version 必须是非空短字符串");
    }
    this.backendId = backendId;
    this.backendName = backendName;
    this.connectionMode = connectionMode;
    this._claimsAgentId = options.claimsAgentId || claimsNativeAgentId;
    this._getDisabledBackendIds = null;
    this.paths = options.paths || resolveServicePaths();
    this._sendLatency =
      options.sendLatencyDiagnostics ||
      new (require("../agent-service/send-latency-diagnostics").SendLatencyDiagnostics)({
        paths: this.paths,
        fileName: "send-latency-client.json",
        version: options.version || require("../../package.json").version,
      });
    this.requestService = options.requestService || requestService;
    this.readToken = options.readToken || readClientToken;
    this.getNativeRuntimeConfig = options.getNativeRuntimeConfig || null;
    this.getNativeMemoryConfig = options.getNativeMemoryConfig || null;
    this.getNativeMemorySharingConfig = options.getNativeMemorySharingConfig || null;
    this.updateNativeMemoryConfig = options.updateNativeMemoryConfig || null;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.now = options.now || Date.now;
    this.readinessNow = options.readinessNow || (() => performance.now());
    this.delay = options.delay || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.readinessTimeoutMs = boundedIntegerOption(
      options,
      "readinessTimeoutMs",
      DEFAULT_READINESS_TIMEOUT_MS,
      1,
      DEFAULT_READINESS_TIMEOUT_MS,
    );
    this.readinessIntervalMs = boundedIntegerOption(
      options,
      "readinessIntervalMs",
      DEFAULT_READINESS_INTERVAL_MS,
      0,
      DEFAULT_READINESS_INTERVAL_MS,
    );
    this.serviceStatusTimeoutMs = boundedIntegerOption(
      options,
      "serviceStatusTimeoutMs",
      DEFAULT_SERVICE_STATUS_TIMEOUT_MS,
      1,
      DEFAULT_SERVICE_STATUS_TIMEOUT_MS,
    );
    this.readinessMaxAttempts = boundedIntegerOption(
      options,
      "readinessMaxAttempts",
      DEFAULT_READINESS_MAX_ATTEMPTS,
      1,
      DEFAULT_READINESS_MAX_ATTEMPTS,
    );
    this.maxPages =
      Number.isSafeInteger(options.maxPages) && options.maxPages > 0
        ? options.maxPages
        : DEFAULT_MAX_PAGES;
    this.maxChatHistoryPages =
      Number.isSafeInteger(options.maxPages) && options.maxPages > 0
        ? options.maxPages
        : MAX_CHAT_HISTORY_PAGES;
    this.pollIntervalMs =
      Number.isSafeInteger(options.pollIntervalMs) && options.pollIntervalMs >= 0
        ? options.pollIntervalMs
        : DEFAULT_POLL_INTERVAL_MS;
    this.maxPollErrors =
      Number.isSafeInteger(options.maxPollErrors) && options.maxPollErrors > 0
        ? options.maxPollErrors
        : DEFAULT_MAX_POLL_ERRORS;
    this.admissionRecallPollMs =
      Number.isSafeInteger(options.admissionRecallPollMs) && options.admissionRecallPollMs > 0
        ? options.admissionRecallPollMs
        : DEFAULT_ADMISSION_RECALL_POLL_MS;
    this.serviceEventPollMs = boundedIntegerOption(
      options,
      "serviceEventPollMs",
      DEFAULT_SERVICE_EVENT_POLL_MS,
      1,
      MAX_SERVICE_EVENT_POLL_MS,
    );
    this.timeZone = options.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    this.version = options.version || null;
    this.runtimeCliAuth = normalizeRuntimeCliAuth(options.runtimeCliAuth);
    if (
      options.getRuntimeCliAuth !== undefined &&
      typeof options.getRuntimeCliAuth !== "function"
    ) {
      throw new TypeError("ShoggothBackend getRuntimeCliAuth must be a function");
    }
    this.getRuntimeCliAuth = options.getRuntimeCliAuth || null;
    this.runtimeModelCache = options.runtimeModelCache || null;
    this.prewarmRuntimeModels = options.prewarmRuntimeModels === true;
    this.coldPreviewEnabled = options.coldPreview === true;
    if (options.getLocale !== undefined && typeof options.getLocale !== "function") {
      throw new TypeError("ShoggothBackend getLocale must be a function");
    }
    // Language of first greetings written when the Service creates an Agent.
    this.getLocale =
      options.getLocale ||
      (() => (Intl.DateTimeFormat().resolvedOptions().locale.startsWith("zh") ? "zh-CN" : "en"));
    try {
      new Intl.DateTimeFormat("en", { timeZone: this.timeZone }).format(0);
    } catch {
      throw new TypeError("ShoggothBackend timeZone 必须是有效 IANA 时区");
    }
    this._pendingCompanionVoice = new Map();
    this._profilesByAgent = new Map();
    this._profilesById = new Map();
    this._sessionsByKey = new Map();
    this._agents = [];
    this._rows = [];
    this._modelChoices = [];
    this._modelsRefreshing = null;
    this._modelsRefreshingGeneration = null;
    this._profileRefreshPromise = null;
    this._dashboardRunRead = null;
    this._complete = false;
    this._state = "stopped";
    this._generation = 0;
    this._runtimeModelGroups = new Map();
    this._runtimeModelsEpoch = 0;
    this._persistedRuntimeModelGroups = null;
    this._startPromise = null;
    this._startupServiceReady = null;
    this._queuedStartPromise = null;
    this._stopPromise = null;
    this._statusRefreshPromise = null;
    this._statusRefreshGeneration = null;
    this._consecutiveStatusTimeouts = 0;
    this._serviceBusy = false;
    this._lastStatusSuccessAt = 0;
    this._statusUncertain = false;
    this._serviceInstanceNonce = null;
    this._serviceRecoveryCode = null;
    this._activeMemoryCommands = false;
    this._chatAcceptanceV1 = false;
    this._acceptedChatOperations = new Map();
    this._readyNotifier = null;
    this._sessionActivityNotifier = null;
    this._serviceEventCursor = 0;
    this._serviceEventStreamId = null;
    this._serviceEventPollTimer = null;
    this._serviceEventPollGeneration = null;
    this._prewarmModelsTimer = null;
    this._retryOnStatus = false;
    this._polls = new Set();
    this._activeBySession = new Map();
    this._promptByRequest = new Map();
    // Elected by the Service; undefined until asked (see codex-automation-backend).
    this._codexAutomationOwnerId = undefined;
    this._codexDesktopEntries = new Map();
    this._codexDesktopEntryBytes = 0;
    this._codexDesktopAttached = new Set();
    this._codexDesktopAttaching = new Map();
    this._codexDesktopRefresh = null;
    this._codexDesktopRefreshedAt = 0;
    this._codexDesktopReconcileAt = 0;
    this._codexDesktopSourceError = null;
    this._builtinAgentsSignature = null;
    this._coldPreview = null;
    this._coldPreviewAttempted = false;
  }

  _clearColdPreview() {
    if (this._coldPreview) {
      try {
        this._coldPreview.close();
      } catch {
        /* read-only handles are isolated */
      }
      this._coldPreview = null;
    }
    this._coldPreviewAttempted = false;
  }

  _ensureColdPreview({ allowOpen = true } = {}) {
    if (!this.coldPreviewEnabled) return null;
    if (this._state !== "starting" || this._serviceRecoveryCode || this._stopPromise) return null;
    if (this._coldPreview) return this._coldPreview;
    if (!allowOpen || this._coldPreviewAttempted || this._serviceInstanceNonce) return null;
    this._coldPreviewAttempted = true;
    // Only open cold preview before Agent Service binds its socket; warm launches
    // already have a live socket and crash leftovers must wait for Service recovery.
    if (this.paths?.socketPath && fs.existsSync(this.paths.socketPath)) return null;
    const { createShoggothColdPreview } = require("./shoggoth-cold-preview");
    this._coldPreview = createShoggothColdPreview({
      paths: this.paths,
      backendId: this.id,
      compareProfiles: compareNativeAgentProfiles,
      runtimeAccountReferenceCounts,
      profileToAgent,
      profileAtRuntimeBinding,
      sessionToRow,
      parseGatewaySessionKey,
      reassembleHistory,
      projectNativeHistory,
      now: this.now,
    });
    return this._coldPreview;
  }

  get id() {
    return this.backendId;
  }

  get name() {
    return this.backendName;
  }

  getBackendDescriptor() {
    return {
      id: this.id,
      name: this.name,
      connectionMode: this.connectionMode,
      // Disconnecting hides the native Agents; the Service keeps running.
      disconnectable: true,
      agentLifecycle: {
        create: true,
        update: true,
        remove: false,
        archive: true,
        restore: true,
        readStates: true,
      },
      surfaces: {
        chat: true,
        durableChatStop: true,
        structuredChatContinuation: true,
        agents: true,
        models: true,
        skills: true,
        usage: true,
        oauth: true,
        oauthAccountQuota: true,
        dashboardRuns: true,
        dashboardDesign: true,
        conditionWatchActivity: true,
        followUps: true,
        screenCompanion: true,
        nativeExtensions: true,
        agentHarness: true,
        agentFiles: true,
        nativeCapacity: true,
        memoryPreferences: true,
        userCognition: true,
        userCognitionOwner: true,
        nativeMemoryConfig: true,
        nativeMemorySharingConfig: true,
        runtimeBindings: true,
        runtimeStatus: true,
        sessionRuntimeSwitch: true,
        runtimeUsage: true,
        cron: { kind: "native" },
        kanban: { kind: "native" },
      },
    };
  }

  claimsAgentId(agentId) {
    try {
      return this._claimsAgentId(agentId) === true;
    } catch {
      return false;
    }
  }

  ownsAgentId(agentId) {
    return typeof agentId === "string" && this._profilesByAgent.has(agentId);
  }

  getAgents() {
    if (this._state !== "started") {
      const preview = this._ensureColdPreview();
      if (preview) return [...preview.agents];
    }
    return [...this._agents];
  }

  getAgentsSnapshot() {
    return { agents: this.getAgents(), complete: this._complete };
  }

  setDisabledBackendsProvider(provider) {
    this._getDisabledBackendIds = provider;
  }

  _bindingAvailability(agentId, runtime, runtimeAccountId) {
    let disabled;
    try {
      disabled = this._getDisabledBackendIds?.() || [];
    } catch {
      disabled = [];
    }
    const account = DEFAULT_RUNTIME_ACCOUNTS.find((entry) => entry.id === runtimeAccountId);
    const extension =
      runtime.startsWith("ext-") && this._extensionRuntimeStatusesGeneration === this._generation
        ? this._extensionRuntimeStatuses?.get(runtimeAccountId)
        : null;
    return !isRuntimeAvailable(runtime)
      ? { available: false, reason: "runtime-unavailable" }
      : runtime.startsWith("ext-") &&
          (!extension || extension.runtime !== runtime || extension.availability !== "available")
        ? {
            available: false,
            reason:
              extension?.code === "RUNTIME_EXTENSION_DISABLED"
                ? "runtime-disabled"
                : "runtime-unavailable",
          }
        : isNativeBindingDisabled(agentId, runtime, disabled, runtimeAccountId)
          ? { available: false, reason: "runtime-disabled" }
          : account?.kind === "native-user" &&
              !this.runtimeCliAuth.get(runtimeAccountId)?.binaryPath
            ? { available: false, reason: "runtime-not-installed" }
            : account?.kind === "native-user" &&
                this._runtimeReadinessFor(runtimeAccountId) === "incompatible"
              ? { available: false, reason: "runtime-incompatible" }
              : { available: true, reason: null };
  }

  _runtimeReadinessFor(accountId) {
    return this._runtimeProofFor(accountId)?.readiness ?? "unverified";
  }

  _runtimeProofFor(accountId) {
    const proof = this._runtimeReadiness?.get(accountId);
    const descriptor = this.runtimeCliAuth.get(accountId);
    const age = proof ? Date.now() - proof.observedAt : -1;
    return proof &&
      proof.generation === this._generation &&
      age >= 0 &&
      age < 30_000 &&
      proof.binaryPath === descriptor?.binaryPath &&
      proof.executableStamp !== null &&
      proof.executableStamp ===
        this._runtimeExecutableStamp(descriptor?.binaryPath, descriptor?.binaryCandidatePath)
      ? proof
      : null;
  }

  _runtimeExecutableStamp(binaryPath, candidatePath) {
    if (!binaryPath) return null;
    try {
      if (candidatePath && executableRealpath(candidatePath) !== binaryPath) return null;
      return executableFileStamp(candidatePath ?? binaryPath);
    } catch {
      return null;
    }
  }

  _assertRuntimeEnabled(profile, runtime = profile.runtime) {
    const availability = this._bindingAvailability(
      profile.agentId,
      runtime,
      profile.runtimeAccountId,
    );
    if (!availability.available)
      throw safeError(
        null,
        availability.reason === "runtime-not-installed"
          ? "RUNTIME_NOT_INSTALLED"
          : availability.reason === "runtime-incompatible"
            ? "RUNTIME_INCOMPATIBLE"
            : runtime.startsWith("ext-") && availability.reason === "runtime-unavailable"
              ? "RUNTIME_IDENTITY_UNAVAILABLE"
              : "NATIVE_RUNTIME_DISABLED",
      );
  }

  _serviceCliDescriptors() {
    const snapshot = this._runtimeCliDiscovery;
    return this._nativeCliDiscovery &&
      !this._statusUncertain &&
      snapshot?.generation === this._generation
      ? snapshot.descriptors
      : null;
  }

  _readRuntimeCliDiscovery(generation) {
    if (this._runtimeCliDiscoveryPending?.generation === generation)
      return this._runtimeCliDiscoveryPending.promise;
    const promise = this._call(SYSTEM_CLI_DISCOVERY_METHOD, {})
      .then(
        (snapshot) => {
          if (generation === this._generation) {
            this._runtimeCliDiscovery =
              snapshot.instanceNonce === this._serviceInstanceNonce
                ? { generation, descriptors: snapshot.descriptors, observedAt: Date.now() }
                : null;
          }
        },
        () => {
          if (generation === this._generation) this._runtimeCliDiscovery = null;
        },
      )
      .finally(() => {
        if (this._runtimeCliDiscoveryPending?.promise === promise)
          this._runtimeCliDiscoveryPending = null;
      });
    this._runtimeCliDiscoveryPending = { generation, promise };
    return promise;
  }

  async _refreshRuntimeCliAuth({ readService = false } = {}) {
    if (!this.getRuntimeCliAuth) return this.runtimeCliAuth;
    const generation = this._generation;
    if (readService && this._nativeCliDiscovery && !this._statusUncertain) {
      await this._readRuntimeCliDiscovery(generation);
    }
    const local = normalizeRuntimeCliAuth(await this.getRuntimeCliAuth());
    if (generation !== this._generation) return this.runtimeCliAuth;
    const age = Date.now() - (this._runtimeCliDiscovery?.observedAt ?? 0);
    const recent = age >= 0 && age < CLI_DISCOVERY_MISSING_TTL_MS;
    for (const [id, descriptor] of this._serviceCliDescriptors() || []) {
      if (!isRuntimeAvailable(descriptor.runtime)) continue;
      // A path returned earlier can go missing or a package manager can retarget
      // a symlink. Fall back to local inventory until the next Service read.
      const usable = descriptor.binaryPath
        ? this._runtimeExecutableStamp(descriptor.binaryPath, descriptor.binaryCandidatePath) !==
          null
        : readService || recent || !local.get(id)?.binaryPath;
      if (usable) local.set(id, descriptor);
    }
    this.runtimeCliAuth = local;
    return this.runtimeCliAuth;
  }

  async _connectedCliAccounts(descriptors = null) {
    const map = descriptors || (await this._refreshRuntimeCliAuth({ readService: true }));
    return DEFAULT_RUNTIME_ACCOUNTS.filter(
      (account) =>
        account.kind === "native-user" &&
        map.get(account.id)?.binaryPath &&
        this._bindingAvailability("", account.runtime, account.id).available,
    ).map((account) => account.id);
  }

  _greetingLocale() {
    try {
      const locale = this.getLocale();
      return GREETING_LOCALES.includes(locale) ? locale : "en";
    } catch {
      return "en";
    }
  }

  // Asks the Service to create the built-in Agent of each CLI connected in this
  // app (release-enabled and not disconnected in Settings). The Service also
  // requires the CLI on this Mac, creates each built-in Agent once and never
  // again after the user deletes it, and greets new Agents. Unchanged inputs
  // skip the request unless forced. Failures keep the current roster.
  async _ensureBuiltinAgents({ force = false, descriptors = null } = {}) {
    let disabled = [];
    try {
      disabled = this._getDisabledBackendIds?.() || [];
    } catch {
      /* configuration unavailable */
    }
    const runtimeAccountIds = DEFAULT_RUNTIME_ACCOUNTS.filter(
      (account) =>
        account.kind === "native-user" &&
        isRuntimeAvailable(account.runtime) &&
        !isNativeBindingDisabled("", account.runtime, disabled, account.id),
    ).map((account) => account.id);
    let installed = [];
    try {
      const authMap = descriptors || (await this._refreshRuntimeCliAuth());
      installed = [...authMap.values()]
        .filter((descriptor) => descriptor.binaryPath)
        .map((descriptor) => descriptor.runtimeAccountId);
    } catch {
      /* the Service resolves installation itself */
    }
    const locale = this._greetingLocale();
    const signature = JSON.stringify([runtimeAccountIds, installed, locale]);
    if (!force && signature === this._builtinAgentsSignature) return null;
    try {
      const result = await this._call("agent.builtin.ensure", { runtimeAccountIds, locale });
      this._builtinAgentsSignature = signature;
      return result;
    } catch {
      return null;
    }
  }

  async _refreshCodexAutomationOwner() {
    try {
      this._codexAutomationOwnerId = (
        await this._call("codex.automation.owner", { backendId: this.id })
      ).ownerProfileId;
    } catch {
      /* keep the last known owner */
    }
  }

  _mergeCodexDesktopSessions() {
    this._rows = this._rows.filter((row) => row.source !== "codex-desktop");
    for (const [key, session] of this._sessionsByKey) {
      if (session.source === "codex-desktop") this._sessionsByKey.delete(key);
    }
    for (const entry of this._codexDesktopEntries.values()) {
      const profile = this._profilesById.get(entry.session.profileId);
      if (!profile || profile.id !== this._codexAutomationOwnerId) continue;
      this._sessionsByKey.set(entry.session.sessionKey, entry.session);
      this._rows.push(
        sessionToRow(this._profileForSession(profile, entry.session), entry.session, this.id),
      );
    }
    this._rows = this._rows.map((row) => {
      const { codexDesktopSourceError: _old, ...base } = row;
      return this._codexDesktopSourceError &&
        this._profilesByAgent.get(row.agentId)?.id === this._codexAutomationOwnerId
        ? { ...base, codexDesktopSourceError: this._codexDesktopSourceError }
        : base;
    });
  }

  async _refreshCodexDesktopSessions({ recentOnly = false } = {}) {
    if (this._codexDesktopRefresh) return this._codexDesktopRefresh;
    const previous = this._codexDesktopEntries;
    const generation = this._generation;
    const ownerId = this._codexAutomationOwnerId;
    this._codexDesktopRefreshedAt = this.now();
    const refresh = (async () => {
      const entries = new Map();
      let cursor = null,
        bytes = 0,
        reason = null,
        partial = false;
      try {
        if (ownerId) {
          const cursors = new Set();
          for (let index = 0; index < 1000; index++) {
            const page = await this._call("codex.desktop.sessions.list", {
              backendId: this.id,
              cursor,
              limit: 100,
            });
            if (!page.available) {
              reason = page.reason;
              break;
            }
            for (const entry of page.sessions) {
              if (entry.session.profileId !== ownerId || entries.has(entry.session.sessionKey))
                throw safeError(null, "CODEX_DESKTOP_RESPONSE_INVALID");
              bytes += encodedBytes(entry);
              if (entries.size >= MAX_HISTORY_ITEMS || bytes > MAX_HISTORY_BYTES)
                throw safeError(null, "RESPONSE_TOO_LARGE");
              entries.set(entry.session.sessionKey, entry);
            }
            if (!page.hasMore) break;
            if (recentOnly) {
              partial = true;
              break;
            }
            if (index === 999 || cursors.has(page.nextCursor))
              throw safeError(null, "CODEX_DESKTOP_RESPONSE_INVALID");
            cursors.add(page.nextCursor);
            cursor = page.nextCursor;
          }
        }
      } catch (error) {
        reason = Object.hasOwn(codexDesktopProtocol.MESSAGES, error?.code)
          ? error.code
          : "CODEX_DESKTOP_UNAVAILABLE";
      }
      if (
        generation !== this._generation ||
        this._state !== "started" ||
        ownerId !== this._codexAutomationOwnerId
      )
        return;
      let changed = reason !== this._codexDesktopSourceError;
      // An unavailable source preserves the last snapshot and exposes its error.
      // Every send independently revalidates the native thread before admission.
      if (!reason) {
        if (partial) {
          // A first-page refresh cannot prove a missing older thread is gone.
          let mergedBytes = this._codexDesktopEntryBytes,
            size = previous.size;
          let recentChanged = false;
          for (const [key, entry] of entries) {
            const old = previous.get(key);
            if (old) mergedBytes -= encodedBytes(old);
            else size++;
            mergedBytes += encodedBytes(entry);
            recentChanged ||= JSON.stringify(old) !== JSON.stringify(entry);
          }
          if (size <= MAX_HISTORY_ITEMS && mergedBytes <= MAX_HISTORY_BYTES) {
            for (const [key, entry] of entries) previous.set(key, entry);
            this._codexDesktopEntryBytes = mergedBytes;
            changed ||= recentChanged;
          } else {
            this._codexDesktopReconcileAt = 0;
          }
        } else {
          changed ||=
            previous.size !== entries.size ||
            [...entries].some(
              ([key, entry]) => JSON.stringify(previous.get(key)) !== JSON.stringify(entry),
            );
          this._codexDesktopEntries = entries;
          this._codexDesktopEntryBytes = bytes;
          this._codexDesktopReconcileAt = this.now() + 30_000;
        }
      }
      this._codexDesktopSourceError = reason;
      if (changed) {
        this._mergeCodexDesktopSessions();
        try {
          this._readyNotifier?.();
        } catch {}
      }
    })().finally(() => {
      if (this._codexDesktopRefresh === refresh) this._codexDesktopRefresh = null;
    });
    this._codexDesktopRefresh = refresh;
    return refresh;
  }

  async _ensureCodexDesktopSession(key, { revalidate = false } = {}) {
    const target = this._sessionTarget(key),
      entry = this._codexDesktopEntries.get(target.sessionKey);
    if (!entry || (!revalidate && this._codexDesktopAttached.has(target.sessionKey))) return;
    if (this._codexDesktopAttaching.has(target.sessionKey))
      return this._codexDesktopAttaching.get(target.sessionKey);
    const generation = this._generation;
    const pending = this._call("codex.desktop.session.attach", {
      profileId: target.profile.id,
      threadId: entry.threadId,
      homeIdentity: entry.homeIdentity,
    })
      .then((result) => {
        if (generation !== this._generation || this._state !== "started")
          throw safeError(null, "SERVICE_UNAVAILABLE");
        if (
          result.session.sessionKey !== target.sessionKey ||
          result.session.runtimeSessionId !== entry.threadId
        )
          throw safeError(null, "CODEX_DESKTOP_RESPONSE_INVALID");
        this._upsertSession(target.profile, {
          ...entry.session,
          ...result.session,
          source: "codex-desktop",
        });
        this._codexDesktopAttached.add(target.sessionKey);
      })
      .finally(() => this._codexDesktopAttaching.delete(target.sessionKey));
    this._codexDesktopAttaching.set(target.sessionKey, pending);
    return pending;
  }

  // A CLI connected again in Settings may need its built-in Agent.
  onConnectionsChanged() {
    this._runtimeModelsEpoch += 1;
    this._dropPersistedRuntimeModels();
    if (this._state !== "started") return;
    void this._refreshManagedProfiles().catch(() => {});
  }

  _rememberBindings(profileId, state) {
    this._bindingsByProfile ||= new Map();
    this._bindingsByProfile.set(profileId, state.bindings);
    return state;
  }

  async _syncCliBindings(profileId, runtimeAccountIds) {
    return this._rememberBindings(
      profileId,
      await this._call("agent.binding.sync", { profileId, runtimeAccountIds }),
    );
  }

  _profileForBinding(profile, bindingId = profile.defaultBindingId) {
    const binding = this._bindingsByProfile
      ?.get(profile.id)
      ?.find((entry) => entry.id === bindingId);
    return profileAtRuntimeBinding(profile, binding);
  }

  _profileForSession(profile, session) {
    return this._profileForBinding(profile, session.runtimeBindingId ?? profile.defaultBindingId);
  }

  _acceptsProfileBackend(backendId) {
    return backendId === this.id;
  }

  getNativeCapacity() {
    return this._call("runtime.capacity.read", {});
  }

  async _refreshExtensionRuntimeStatuses() {
    const generation = this._generation;
    try {
      const protocol = require("../agent-service/runtime-extension-status-protocol");
      const snapshot = protocol.validateResult(await this._call(protocol.METHOD, {}));
      if (generation !== this._generation) return [];
      this._extensionRuntimeStatusesGeneration = generation;
      this._extensionRuntimeStatuses = new Map(
        snapshot.entries.map((entry) => [entry.runtimeAccountId, entry]),
      );
      return snapshot.entries;
    } catch {
      if (generation === this._generation) {
        this._extensionRuntimeStatusesGeneration = generation;
        this._extensionRuntimeStatuses = new Map();
      }
      return [];
    }
  }

  async getRuntimeStatuses({ forAgentCreation = false } = {}) {
    let descriptors = await this._refreshRuntimeCliAuth();
    let serviceConnected = this._state === "started" && !this._statusUncertain;
    let providers = [];
    let extensions = [];
    // Creation uses local inventory and any cached selection. The full view
    // refreshes it through the Service before probing login and models.
    if (!forAgentCreation) {
      serviceConnected = await this.getStatus().then(
        (status) => status.connected === true,
        () => false,
      );
      providers = serviceConnected
        ? await this.listOAuthProviders().then(
            (result) => result.providers,
            () => [],
          )
        : [];
      descriptors = serviceConnected ? this.runtimeCliAuth : await this._refreshRuntimeCliAuth();
      // A CLI installed since the last check gets its built-in Agent now.
      if (this._state === "started") {
        void this._ensureBuiltinAgents({ force: true })
          .then((result) =>
            result?.createdProfileIds.length || result?.greetedProfileIds.length
              ? this._refreshManagedProfiles()
              : null,
          )
          .catch(() => {});
      }
      extensions = await this._refreshExtensionRuntimeStatuses();
    }
    let disabled = [];
    try {
      disabled = this._getDisabledBackendIds?.() || [];
    } catch {
      /* configuration unavailable */
    }
    const names = new Map(
      require("../runtime-cli-auth").AUTH_SPECS.map((spec) => [spec.runtimeAccountId, spec.name]),
    );
    return [
      ...DEFAULT_RUNTIME_ACCOUNTS.filter((account) => account.kind === "native-user").map(
        (account) => {
          const descriptor = descriptors.get(account.id);
          const releaseEnabled = isRuntimeAvailable(account.runtime);
          const proof = this._runtimeProofFor(account.id);
          const readiness = forAgentCreation
            ? proof?.readiness
            : providers.find((provider) => provider.id === account.id)?.status.readiness;
          return {
            runtime: account.runtime,
            name: names.get(account.id) || account.runtime,
            runtimeAccountId: account.id,
            releaseEnabled,
            ...(!forAgentCreation && serviceConnected && releaseEnabled && this._nativeCliVersions
              ? { versionManagement: true }
              : {}),
            enabled: !isNativeBindingDisabled("", account.runtime, disabled, account.id),
            installation: !releaseEnabled
              ? "unknown"
              : descriptor?.binaryPath
                ? "available"
                : "unavailable",
            installsOnSignIn:
              RUNTIME_ACCOUNT_LOGIN_RUNTIMES[account.runtime]?.installsRuntime === true,
            serviceConnected,
            readiness: readiness ?? "unverified",
            features: proof?.features ?? null,
          };
        },
      ),
      ...extensions.map((entry) => ({
        runtime: entry.runtime,
        name: entry.runtime,
        runtimeAccountId: entry.runtimeAccountId,
        releaseEnabled: true,
        enabled: entry.enabled,
        installation: entry.availability,
        serviceConnected,
        readiness:
          entry.authentication === "authenticated"
            ? "ready"
            : entry.authentication === "unauthenticated"
              ? "auth-required"
              : "unverified",
        authentication: entry.authentication,
        availabilityCode: entry.code,
        features: entry.features,
        toggleable: false,
      })),
    ];
  }

  getRuntimeCliVersion(params) {
    return this._call(
      cliVersionProtocol.READ,
      cliVersionProtocol.validateParams(cliVersionProtocol.READ, params),
    );
  }

  async updateRuntimeCli(params) {
    try {
      return await this._call(
        cliVersionProtocol.UPDATE,
        cliVersionProtocol.validateParams(cliVersionProtocol.UPDATE, params),
      );
    } finally {
      this._runtimeReadiness?.delete(DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME[params.runtime]);
    }
  }

  async getRuntimeCliLocations() {
    const descriptors = await this._refreshRuntimeCliAuth();
    const confirmed = this._serviceCliDescriptors();
    return [...descriptors.values()]
      .filter(
        (descriptor) =>
          descriptor.binaryPath &&
          descriptor.binarySource &&
          SYSTEM_CLI_RUNTIMES.includes(descriptor.runtime),
      )
      .map((descriptor) => ({
        runtimeAccountId: descriptor.runtimeAccountId,
        path: descriptor.binaryPath,
        source: descriptor.binarySource,
        confirmed: confirmed?.get(descriptor.runtimeAccountId) === descriptor,
      }));
  }

  async applyNativeRuntimeConfig(input) {
    const projection = validateNativeRuntimeConfigProjection(input);
    const applied = await this._call("runtime.config.apply", projection);
    if (JSON.stringify(applied) !== JSON.stringify(projection)) {
      throw safeError(null, "NATIVE_RUNTIME_CONFIG_CONFLICT");
    }
    return applied;
  }

  async applyNativeMemoryConfig(input) {
    const projection = validateNativeMemoryConfigProjection(input);
    const applied = await this._call("memory.config.apply", projection);
    if (JSON.stringify(applied) !== JSON.stringify(projection))
      throw safeError(null, "NATIVE_MEMORY_CONFIG_CONFLICT");
    return applied;
  }

  getNativeMemoryContext() {
    return this._call("memory.config.context", {});
  }
  async applyNativeMemorySharingConfig(input) {
    const projection = validateNativeMemorySharingProjection(input);
    const applied = await this._call("memory.sharing.config.apply", projection);
    if (JSON.stringify(applied) !== JSON.stringify(projection))
      throw safeError(null, "NATIVE_MEMORY_SHARING_CONFLICT");
    return applied;
  }
  getNativeMemorySharingContext() {
    return this._call("memory.sharing.config.context", {});
  }
  getMemoryProviderOwners(input = {}) {
    return this._call(
      "memory.provider.owner.context",
      memoryProviderOwnerProtocol.validateParams("memory.provider.owner.context", input),
    );
  }
  applyMemoryProviderOwner(input) {
    return this._call(
      "memory.provider.owner.apply",
      memoryProviderOwnerProtocol.validateParams("memory.provider.owner.apply", input),
    );
  }
  recoverMemoryProviderOwner(input) {
    return this._call(
      "memory.provider.owner.recover",
      memoryProviderOwnerProtocol.validateParams("memory.provider.owner.recover", input),
    );
  }

  // A busy Service has accepted the connection and will answer; waiting for it
  // must not spend the bounded retries meant for a lost one. `streak` belongs
  // to one observer and is reset by its next successful reply.
  _serviceBusyRetry(failure, streak) {
    if (failure?.serviceBusy !== true) return false;
    const now = this.readinessNow();
    streak.since ??= now;
    return now - streak.since < SERVICE_BUSY_WAIT_MS;
  }

  _isServiceReady(status) {
    // MCP credentials initialize on the first authenticated helper handshake.
    // Their optional lock must not hide the native Agent roster.
    return status.healthy === true && status.pendingCommandsLocked === false;
  }

  _observeServiceRecovery(error, generation) {
    if (generation !== this._generation) return;
    if (safeError(error).code === "SERVICE_RECOVERY_REQUIRED") {
      this._serviceRecoveryCode = "SERVICE_RECOVERY_REQUIRED";
      this._clearColdPreview();
    }
  }

  _statusResult() {
    if (this._state === "started") {
      return {
        id: this.id,
        name: this.name,
        connected: !this._statusUncertain,
        info: {
          connectionMode: this.connectionMode,
          state: "started",
          ...(this._serviceRecoveryCode ? { recoveryCode: this._serviceRecoveryCode } : {}),
          ...(this._serviceBusy ? { busy: true } : {}),
          agents: this._agents.length,
          sessions: this._rows.length,
          readyAgentIds: this._statusUncertain
            ? []
            : this._agents
                .filter(
                  (agent) =>
                    this._bindingAvailability(agent.id, agent.runtime, agent.runtimeAccountId)
                      .available,
                )
                .map((agent) => agent.id),
          ...(this._statusUncertain ? { cacheStale: true } : {}),
        },
      };
    }
    const starting = this._state === "starting" || this._state === "recovering";
    return {
      id: this.id,
      name: this.name,
      connected: false,
      info: {
        connectionMode: this.connectionMode,
        state: this._state,
        ...(this._serviceRecoveryCode ? { recoveryCode: this._serviceRecoveryCode } : {}),
        ...(starting ? { starting: true } : {}),
        readyAgentIds: [],
      },
    };
  }

  _refreshStartedStatus(generation) {
    if (this._statusRefreshPromise && this._statusRefreshGeneration === generation) {
      return this._statusRefreshPromise;
    }
    let refresh;
    refresh = (async () => {
      try {
        const status = await this._call(
          "service.status",
          {},
          {
            timeoutMs: Math.min(this.serviceStatusTimeoutMs, DEFAULT_SERVICE_STATUS_TIMEOUT_MS),
          },
        );
        if (generation !== this._generation) return "unknown";
        this._consecutiveStatusTimeouts = 0;
        this._serviceBusy = false;
        this._lastStatusSuccessAt = this.readinessNow();
        this._serviceRecoveryCode = null; // A validated healthy response settles the storage fault.
        if (
          this._serviceInstanceNonce &&
          status.instanceNonce &&
          this._serviceInstanceNonce !== status.instanceNonce
        )
          return "instance-changed";
        if (status.instanceNonce) this._serviceInstanceNonce = status.instanceNonce;
        this._activeMemoryCommands = status.activeMemoryCommands === true;
        this._chatAcceptanceV1 = status.chatAcceptanceV1 === true;
        this._nativeCliDiscovery = status.nativeCliDiscovery === true;
        this._nativeCliVersions = status.nativeCliVersions === true;
        this._statusUncertain = !this._isServiceReady(status);
        return this._statusUncertain ? "not-ready" : "ready";
      } catch (error) {
        this._observeServiceRecovery(error, generation);
        const failure = safeError(error);
        if (generation !== this._generation) return "unknown";
        if (failure.serviceBusy === true) {
          // Connected but not answering: one shared loop is busy with a turn.
          // That is not a lost Service; keep the roster and admission open
          // until it stays silent across several samples and the grace window.
          this._consecutiveStatusTimeouts += 1;
          this._serviceBusy = true;
          if (
            this._consecutiveStatusTimeouts >= SERVICE_BUSY_STATUS_SAMPLES &&
            this.readinessNow() - this._lastStatusSuccessAt >= SERVICE_BUSY_STATUS_GRACE_MS
          ) {
            this._statusUncertain = true;
          }
          return "busy";
        }
        this._consecutiveStatusTimeouts = 0;
        this._serviceBusy = false;
        // A failed sample says nothing about the identity of an existing Run.
        // Keep the last roster as stale read-only data and gate new admission.
        this._statusUncertain = true;
        return "unknown";
      }
    })().finally(() => {
      if (this._statusRefreshPromise === refresh) {
        this._statusRefreshPromise = null;
        this._statusRefreshGeneration = null;
      }
    });
    this._statusRefreshPromise = refresh;
    this._statusRefreshGeneration = generation;
    return refresh;
  }

  _invalidateReadySnapshot(generation) {
    if (generation !== this._generation || this._state !== "started") return false;
    ++this._generation;
    this._serviceInstanceNonce = null;
    this._statusUncertain = true;
    this._stopServiceEventPolling();
    if (this._prewarmModelsTimer) {
      clearTimeout(this._prewarmModelsTimer);
      this._prewarmModelsTimer = null;
    }
    for (const poll of this._polls) poll.cancelled = true;
    this._polls.clear();
    this._pendingCompanionVoice.clear();
    this._profilesByAgent = new Map();
    this._profilesById = new Map();
    this._sessionsByKey = new Map();
    this._agents = [];
    this._rows = [];
    this._activeBySession.clear();
    // Accepted WorkRun prompts remain valid across readiness recovery.
    // Terminal settlement, transport failure, delete, and stop still clear them.
    this._complete = false;
    this._state = "recovering";
    this._clearColdPreview();
    this._retryOnStatus = true;
    return true;
  }

  async getStatus() {
    if (this._state === "started") {
      try {
        await this._refreshRuntimeCliAuth();
      } catch {
        this.runtimeCliAuth = new Map();
      }
    }
    if (this._state === "started") {
      const generation = this._generation;
      const ready = await this._refreshStartedStatus(generation);
      if (
        generation === this._generation &&
        this._state === "started" &&
        ready === "instance-changed" &&
        this._invalidateReadySnapshot(generation)
      ) {
        void this.start().catch(() => {});
      }
    } else if (this._state === "stopped" && this._retryOnStatus && !this._stopPromise) {
      // A settings/status refresh starts the bounded recovery owner but never
      // inherits its 70-second budget.
      void this.start().catch(() => {});
    }
    return this._statusResult();
  }

  async reuseStartupSnapshot() {
    const generation = this._generation;
    if (this._state !== "started" && !this._startGenerationActive(generation)) return false;
    try {
      const status = await this._call(
        "service.status",
        {},
        { timeoutMs: this.serviceStatusTimeoutMs },
      );
      if (generation !== this._generation || !status.instanceNonce || !this._isServiceReady(status))
        return false;
      // LaunchAgent can confirm health between the adapter's readiness probes.
      // Let this generation bind its own nonce before comparing the two samples.
      if (!this._serviceInstanceNonce && this._startGenerationActive(generation)) {
        if (!(await this._startupServiceReady) || generation !== this._generation) return false;
      }
      // LaunchAgent may have replaced the process while the desktop was loading.
      // Only the same authenticated instance can keep this startup generation.
      if (status.instanceNonce !== this._serviceInstanceNonce) return false;
      await this._startPromise;
      return generation === this._generation && this._state === "started" && !this._statusUncertain;
    } catch {
      return false;
    }
  }

  async getVersionInfo() {
    return {
      id: this.id,
      name: this.name,
      ...(this.version ? { current: this.version, currentSource: "desktop" } : {}),
      // There is no configured authoritative Shoggoth release feed. Surface the
      // packaged version, but never manufacture an "official latest" result.
      comparisonSupported: false,
    };
  }

  async _refreshModels() {
    this._assertDomainReady();
    if (this._modelsRefreshing && this._modelsRefreshingGeneration === this._generation) {
      return this._modelsRefreshing;
    }
    const generation = this._generation;
    const profiles = [...this._profilesByAgent.values()];
    let refresh;
    refresh = (async () => {
      // Cold catalog reads can start native hosts. Match the bounded account
      // probes instead of launching every visible Agent's CLI simultaneously.
      const results = await mapBounded(profiles, 3, async (profile) => {
        try {
          return {
            status: "fulfilled",
            value: await this._page("profile.models.list", { profileId: profile.id }, "models", {
              maxBytes: MAX_HISTORY_BYTES,
              maxItems: MAX_HISTORY_ITEMS,
            }),
          };
        } catch {
          return { status: "rejected" };
        }
      });
      const successful = results.flatMap((result, index) =>
        result.status === "fulfilled" ? [{ models: result.value, profile: profiles[index] }] : [],
      );
      // A verified backend snapshot must cover every visible Agent. A timeout must
      // not erase one Agent's choices/default or be cached as a successful empty list.
      if (successful.length !== profiles.length) {
        throw safeError(null, "PROFILE_MODEL_CATALOG_UNAVAILABLE");
      }
      const byId = new Map();
      for (const result of successful) {
        for (const model of result.models) {
          const provider = modelRowProvider(result.profile, model);
          const key = `${provider}\0${model.id}\0${JSON.stringify(model.capabilities || null)}`;
          const existing = byId.get(key);
          if (existing) {
            existing.modelScopes.add(result.profile.id);
            if (model.isDefault) existing.defaultModelScopes.add(result.profile.id);
          } else {
            byId.set(key, {
              id: model.id,
              name: model.displayName,
              provider,
              backendId: this.id,
              capabilities: model.capabilities,
              modelScopes: new Set([result.profile.id]),
              defaultModelScopes: new Set(model.isDefault ? [result.profile.id] : []),
            });
          }
        }
      }
      const choices = [...byId.values()]
        .map((row) => {
          const defaultModelScopes = [...row.defaultModelScopes].sort();
          return Object.freeze({
            id: row.id,
            name: row.name,
            provider: row.provider,
            backendId: row.backendId,
            ...(row.capabilities
              ? {
                  thinkingOptions: Object.freeze([...row.capabilities.thinkingOptions]),
                  thinkingDefault: row.capabilities.thinkingDefault,
                  reasoning: row.capabilities.thinkingOptions.length > 0,
                  fast: row.capabilities.fastTier !== null,
                }
              : {}),
            modelScopes: Object.freeze([...row.modelScopes].sort()),
            ...(defaultModelScopes.length > 0
              ? { defaultModelScopes: Object.freeze(defaultModelScopes) }
              : {}),
          });
        })
        .sort((left, right) => left.name.localeCompare(right.name));
      if (generation !== this._generation || this._state !== "started") {
        throw safeError(null, "SERVICE_UNAVAILABLE");
      }
      this._modelChoices = choices;
      return choices;
    })().finally(() => {
      if (this._modelsRefreshing === refresh) {
        this._modelsRefreshing = null;
        this._modelsRefreshingGeneration = null;
      }
    });
    this._modelsRefreshing = refresh;
    this._modelsRefreshingGeneration = generation;
    return refresh;
  }

  async listCustomEndpoints({ profile } = {}) {
    if (this.id !== "shoggoth") return { supported: false, endpoints: [] };
    return this._call("provider.endpoints.list", { profileId: profile || null });
  }

  async saveCustomEndpoint(endpoint, { profile } = {}) {
    if (this.id !== "shoggoth") throw safeError(null, "INVALID_PARAMS");
    const result = await this._call("provider.endpoints.save", {
      profileId: profile || null,
      endpoint,
    });
    this._modelChoices = [];
    if (this._state === "started") await this._refreshManagedProfiles();
    return result;
  }

  async deleteCustomEndpoint(id, { profile } = {}) {
    if (this.id !== "shoggoth") throw safeError(null, "INVALID_PARAMS");
    const result = await this._call("provider.endpoints.delete", {
      profileId: profile || null,
      id,
    });
    this._modelChoices = [];
    if (this._state === "started") await this._refreshManagedProfiles();
    return result;
  }

  async validateCustomEndpoint(endpoint = {}, { profile } = {}) {
    if (this.id !== "shoggoth") throw safeError(null, "INVALID_PARAMS");
    return this._call("provider.endpoints.discover", { profileId: profile || null, endpoint });
  }

  async getModels() {
    if (this._state !== "started") return [];
    if (this._modelChoices.length > 0) {
      void this._refreshModels().catch(() => {});
      return this._modelChoices.map((row) => ({ ...row }));
    }
    try {
      const choices = await this._refreshModels();
      return choices.map((row) => ({ ...row }));
    } catch {
      return [];
    }
  }

  async listOAuthProviders({ quotaOnly = false } = {}) {
    // Settings inventory and account cards refresh together. Share their proof
    // without caching a failed/incompatible result across an explicit recheck.
    let disabled = [];
    try {
      disabled = this._getDisabledBackendIds?.() || [];
    } catch {}
    const identity = JSON.stringify([this._generation, disabled, quotaOnly]);
    if (this._runtimeProvidersPending?.identity === identity)
      return this._runtimeProvidersPending.promise;
    const pending = this._readOAuthProviders(quotaOnly);
    this._runtimeProvidersPending = { identity, promise: pending };
    try {
      return await pending;
    } finally {
      if (this._runtimeProvidersPending?.promise === pending) this._runtimeProvidersPending = null;
    }
  }

  async _readScopedOAuth(method, params) {
    try {
      return await this._call(method, { ...params, includeQuotaScope: true });
    } catch (error) {
      // A desktop update can briefly connect to a Service without this optional field.
      if (error?.code !== "INVALID_PARAMS") throw error;
      return this._call(method, params);
    }
  }

  async _readOAuthProviders(quotaOnly) {
    const generation = this._generation;
    const profiles = [...this._profilesByAgent.values()];
    // Re-resolve so a runtime installed by its own sign-in (Antigravity) is seen
    // by the "I have signed in" re-check without restarting.
    const descriptors = await this._refreshRuntimeCliAuth({ readService: true });
    const serviceDescriptors = this._serviceCliDescriptors();
    let disabled = [];
    try {
      disabled = this._getDisabledBackendIds?.() || [];
    } catch {
      /* configuration unavailable */
    }
    const byIdentity = (left, right) =>
      Number(right.isDefault) - Number(left.isDefault) || left.id.localeCompare(right.id, "en");
    // A card per account that an Agent uses (as its default or any Binding), that
    // is installed, that its own sign-in installs here, or that Settings
    // disconnected; deleting a built-in Agent does not remove its CLI's card.
    const accountGroups = [];
    for (const descriptor of descriptors.values()) {
      if (quotaOnly && !RUNTIME_ACCOUNT_QUOTA_RUNTIMES.has(descriptor.runtime)) continue;
      const switchable =
        DEFAULT_RUNTIME_ACCOUNTS.find((entry) => entry.id === descriptor.runtimeAccountId)?.kind ===
        "native-user";
      const enabled =
        !switchable ||
        !isNativeBindingDisabled("", descriptor.runtime, disabled, descriptor.runtimeAccountId);
      const accountProfiles = profiles
        .filter(
          (profile) =>
            profile.runtimeAccountId === descriptor.runtimeAccountId &&
            profile.runtime === descriptor.runtime,
        )
        .sort(byIdentity);
      // A Profile provider override changes how its process authenticates, so
      // the account's own login is read through a Binding without one.
      const bindings = profiles
        .filter((profile) => profile.providerRef == null)
        .sort(byIdentity)
        .flatMap((profile) =>
          (this._bindingsByProfile?.get(profile.id) || [])
            .filter(
              (binding) =>
                binding.enabled &&
                binding.runtimeAccountId === descriptor.runtimeAccountId &&
                binding.runtime === descriptor.runtime,
            )
            .map((binding) => ({ profileId: profile.id, bindingId: binding.id })),
        );
      if (
        accountProfiles.length === 0 &&
        bindings.length === 0 &&
        !descriptor.binaryPath &&
        !descriptor.installableOnSignIn &&
        enabled
      )
        continue;
      accountGroups.push({
        descriptor,
        accountProfiles,
        binding: bindings[0] || null,
        switchable,
        enabled,
      });
    }
    const providers = await mapBounded(accountGroups, 3, async (group) => {
      const { descriptor, accountProfiles, switchable, enabled } = group;
      const executableStamp = this._runtimeExecutableStamp(
        descriptor.binaryPath,
        descriptor.binaryCandidatePath,
      );
      const requiresSelection =
        this.getRuntimeCliAuth &&
        this._nativeCliDiscovery &&
        SYSTEM_CLI_RUNTIMES.includes(descriptor.runtime);
      const selected =
        !requiresSelection || serviceDescriptors?.get(descriptor.runtimeAccountId) === descriptor;
      // A native CLI's switch stops using it as a runtime in the app; its Agents
      // stay. It never signs out, so its login state and records are intact on
      // reconnect, and a disconnected CLI is not probed.
      const accountProfile = accountProfiles.find((profile) => profile.providerRef == null);
      const authRead = accountProfile
        ? ["profile.auth.read", { profileId: accountProfile.id }]
        : group.binding
          ? ["profile.binding.auth.read", group.binding]
          : null;
      const canReadQuota = RUNTIME_ACCOUNT_QUOTA_RUNTIMES.has(descriptor.runtime);
      let loggedIn = false;
      let quotaScope;
      let statusError = descriptor.binaryPath ? null : descriptor.unavailableReason;
      let statusVerification = null;
      let readiness = "unverified";
      let features = null;
      if (descriptor.binaryPath && selected && enabled && isRuntimeAvailable(descriptor.runtime)) {
        const presence =
          switchable || descriptor.credentialProbe === "runtime"
            ? { present: true, error: null }
            : managedCredentialPresence(
                descriptor.accountHome,
                descriptor.credentialFile,
                descriptor.accountKind,
              );
        statusError = presence.error;
        // The Harness can borrow native Codex sign-in without a local auth.json.
        // Keep unsafe local storage blocked, but let the runtime resolve missing
        // credentials and the persisted opt-out after an explicit sign-out.
        const canReadAuth =
          presence.present ||
          (!presence.error &&
            descriptor.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID);
        // With no Agent Binding yet to verify through, a present credential stays unverified.
        if (canReadAuth && !authRead) statusVerification = "unverified";
        if (canReadAuth && authRead) {
          try {
            const verified = canReadQuota
              ? await this._readScopedOAuth(...authRead)
              : await this._call(...authRead);
            loggedIn = verified.status === "authenticated";
            quotaScope = verified.quotaScope;
            readiness = loggedIn
              ? "ready"
              : verified.status === "unauthenticated"
                ? "auth-required"
                : "unverified";
            if (verified.status === "unverified") statusVerification = "unverified";
            if (!quotaOnly && switchable && verified.status !== "unauthenticated") {
              const catalog = await this._call(
                authRead[0] === "profile.auth.read"
                  ? "profile.models.list"
                  : "profile.binding.models.list",
                { ...authRead[1], limit: 1, cursor: null },
              );
              if (!catalog.models?.length) {
                loggedIn = false;
                readiness = "unverified";
                statusVerification = "unverified";
              }
            }
            // Optional features have their own proof. A failed feature read
            // must not turn successful authentication into a sign-out.
            if (!quotaOnly) {
              try {
                features = await this._call(
                  authRead[0].replace(".auth.read", ".capabilities.read"),
                  authRead[1],
                );
              } catch {
                features = null;
              }
            }
          } catch (error) {
            loggedIn = false;
            readiness = error?.code === "RUNTIME_INCOMPATIBLE" ? "incompatible" : "unverified";
            if (readiness === "incompatible") {
              statusVerification = "incompatible";
              statusError = RUNTIME_START_MESSAGES.RUNTIME_INCOMPATIBLE;
            } else if (
              ["RUNTIME_EXECUTABLE_CHANGED", "RUNTIME_IDENTITY_UNAVAILABLE"].includes(error?.code)
            ) {
              statusVerification = "unverified";
              statusError = RUNTIME_START_MESSAGES[error.code];
            } else if (AUTH_STATUS_TRANSIENT_ERROR_CODES.has(error?.code)) {
              // Safe local credential still exists; a transient proof lookup cannot revoke it.
              statusVerification = "unverified";
            } else {
              statusError = "Unable to verify managed CLI authentication";
            }
          }
        }
      }
      if (
        generation !== this._generation ||
        descriptor.binaryPath !==
          this.runtimeCliAuth.get(descriptor.runtimeAccountId)?.binaryPath ||
        executableStamp !==
          this._runtimeExecutableStamp(descriptor.binaryPath, descriptor.binaryCandidatePath)
      ) {
        loggedIn = false;
        readiness = "unverified";
        statusVerification = "unverified";
        statusError = null;
      } else if (switchable && !quotaOnly) {
        this._runtimeReadiness ||= new Map();
        this._runtimeReadiness.set(descriptor.runtimeAccountId, {
          readiness,
          generation,
          observedAt: Date.now(),
          binaryPath: descriptor.binaryPath,
          executableStamp,
          features,
        });
      }
      const connectedProfiles = accountProfiles
        .map((profile) => profile.name)
        .sort((left, right) => left.localeCompare(right, "en"));
      const login = this._loginSupport(descriptor.runtimeAccountId)?.login;
      return {
        id: descriptor.runtimeAccountId,
        backendId: this.id,
        name: descriptor.name,
        // Runtimes the Service signs in from Settings; the rest use their CLI.
        flow:
          login && (descriptor.binaryPath || login.installsRuntime)
            ? login.providers
              ? "providers"
              : "browser"
            : "external",
        cliCommand: runtimeLoginCommand(descriptor),
        cliRunnable: Boolean(descriptor.loginCommand || descriptor.binaryPath),
        docsUrl: descriptor.docsUrl,
        disconnectHint: null,
        disconnectCommand:
          !switchable && descriptor.binaryPath && descriptor.logoutArgs.length > 0
            ? runtimeCliCommand(descriptor, descriptor.logoutArgs)
            : null,
        disconnectable: false,
        ...(canReadQuota ? { canReadQuota: true } : {}),
        ...(loggedIn && quotaScope !== undefined ? { quotaScope } : {}),
        ...(switchable && (descriptor.binaryPath || !enabled)
          ? { connection: { id: descriptor.runtime, enabled } }
          : {}),
        status: {
          loggedIn,
          source: loggedIn ? "managed-cli" : null,
          sourceLabel: loggedIn ? descriptor.name : null,
          tokenPreview: null,
          expiresAt: null,
          hasRefreshToken: false,
          error: statusError,
          ...(switchable ? { readiness } : {}),
          ...(statusVerification ? { verification: statusVerification } : {}),
        },
        connectedProfiles: loggedIn ? connectedProfiles : [],
      };
    });
    providers.sort((left, right) => left.name.localeCompare(right.name, "en"));
    return { providers, profiles: providers.map((provider) => provider.name) };
  }

  async getOAuthProviderQuota(providerId) {
    const account = DEFAULT_RUNTIME_ACCOUNTS.find((entry) => entry.id === providerId);
    if (
      !account ||
      !RUNTIME_ACCOUNT_QUOTA_RUNTIMES.has(account.runtime) ||
      !isRuntimeAvailable(account.runtime)
    )
      return { status: "unsupported" };
    const enabled = () =>
      !isNativeBindingDisabled(
        "",
        account.runtime,
        this._getDisabledBackendIds?.() || [],
        account.id,
      );
    if (!enabled()) return { status: "unsupported" };
    const generation = this._generation;
    const quota = await this._readScopedOAuth("runtime.account.quota.read", {
      runtimeAccountId: account.id,
    });
    return generation === this._generation && enabled() ? quota : { status: "unavailable" };
  }

  // ---- Settings sign-in inside the Service (flow "browser") ----
  // A session id is the Service request id; the account it belongs to is kept
  // here because cancel carries only the session id.
  // The in-app sign-in a default runtime account supports, or null.
  _loginSupport(providerId) {
    const account = DEFAULT_RUNTIME_ACCOUNTS.find((entry) => entry.id === providerId);
    const login = account && RUNTIME_ACCOUNT_LOGIN_RUNTIMES[account.runtime];
    return login ? { account, login } : null;
  }

  _loginAccount(providerId, { providers } = {}) {
    const support = this._loginSupport(providerId);
    if (!support || (providers !== undefined && support.login.providers !== providers)) {
      throw safeError(null, "RUNTIME_ACCOUNT_AUTH_UNSUPPORTED");
    }
    return support.account;
  }

  // flow "providers": the model providers a runtime signs into (OpenCode).
  async listOAuthLoginOptions(providerId) {
    const account = this._loginAccount(providerId, { providers: true });
    return this._call("runtime.account.login.options", { runtimeAccountId: account.id });
  }

  async saveOAuthApiKey(providerId, target, key) {
    const account = this._loginAccount(providerId, { providers: true });
    await this._call("runtime.account.login.apikey", {
      runtimeAccountId: account.id,
      providerId: target?.providerId,
      key,
      inputs: target?.inputs ?? {},
    });
    return { ok: true };
  }

  async submitOAuthCode(providerId, sessionId, code) {
    if (this._loginSessions?.get(sessionId) !== providerId) {
      return { ok: false, status: "expired", message: LOGIN_ERROR_MESSAGES.AUTH_LOGIN_NOT_FOUND };
    }
    const result = await this._call("runtime.account.login.submit", {
      runtimeAccountId: providerId,
      requestId: sessionId,
      code,
    });
    const ok = result.status === "succeeded";
    if (ok) this._loginSessions.delete(sessionId);
    return {
      ok,
      status: ok ? "approved" : result.status,
      message: ok ? "" : LOGIN_ERROR_MESSAGES.AUTH_LOGIN_FAILED,
    };
  }

  async startOAuthLogin(providerId, _profile, target) {
    const account = this._loginAccount(providerId);
    const started = RUNTIME_ACCOUNT_LOGIN_RUNTIMES[account.runtime].providers
      ? await this._call("runtime.account.login.provider.start", {
          runtimeAccountId: account.id,
          providerId: target?.providerId,
          method: target?.method,
          inputs: target?.inputs ?? {},
        })
      : await this._call("runtime.account.login.start", {
          runtimeAccountId: account.id,
          mode: "browser",
        });
    this._loginSessions ||= new Map();
    this._loginSessions.set(started.requestId, account.id);
    return {
      sessionId: started.requestId,
      flow: "browser",
      expiresIn: LOGIN_SESSION_SECONDS,
      authUrl: started.authUrl,
      verificationUrl: null,
      userCode: null,
      profile: "default",
    };
  }

  async pollOAuthSession(providerId, sessionId) {
    if (this._loginSessions?.get(sessionId) !== providerId) {
      return { status: "expired", errorMessage: LOGIN_ERROR_MESSAGES.AUTH_LOGIN_NOT_FOUND };
    }
    const { login } = await this._call("runtime.account.login.read", {
      runtimeAccountId: providerId,
    });
    if (!login || login.requestId !== sessionId) {
      this._loginSessions.delete(sessionId);
      return { status: "expired", errorMessage: LOGIN_ERROR_MESSAGES.AUTH_LOGIN_NOT_FOUND };
    }
    const status = ["starting", "waiting", "canceling"].includes(login.status)
      ? "pending"
      : login.status === "succeeded"
        ? "approved"
        : login.status === "canceled"
          ? "canceled"
          : "error";
    if (status !== "pending") this._loginSessions.delete(sessionId);
    // A CLI that its own sign-in just installed (Antigravity) gets its built-in Agent now.
    if (status === "approved" && this._state === "started") {
      void this._ensureBuiltinAgents({ force: true })
        .then((result) =>
          result?.createdProfileIds.length || result?.greetedProfileIds.length
            ? this._refreshManagedProfiles()
            : null,
        )
        .catch(() => {});
    }
    return {
      status,
      errorMessage:
        status === "error"
          ? LOGIN_ERROR_MESSAGES[login.errorCode] ||
            `登录没有完成（${login.errorCode || login.status}）`
          : status === "canceled"
            ? LOGIN_ERROR_MESSAGES.AUTH_LOGIN_CANCELED
            : "",
      authUrl: login.authUrl,
      stage: login.stage,
      browserOpened: login.browserOpened,
      instructions: login.instructions,
      codeRequired: login.codeRequired,
    };
  }

  async cancelOAuthSession(sessionId) {
    const runtimeAccountId = this._loginSessions?.get(sessionId);
    if (!runtimeAccountId) return { ok: false };
    this._loginSessions.delete(sessionId);
    const result = await this._call("runtime.account.login.cancel", {
      runtimeAccountId,
      requestId: sessionId,
    });
    return { ok: result.status === "canceled" };
  }

  async _lifecycleSnapshot() {
    this._assertDomainReady();
    const result = await this._call("agent.lifecycle.list", { backendId: this.id });
    if (result.agents.some((entry) => !this._acceptsProfileBackend(entry.profile.backendId))) {
      throw safeError(null, "AGENT_RESPONSE_INVALID");
    }
    return result.agents;
  }

  async listAgents(options = {}) {
    const lifecycle = options.lifecycle || (options.archivedOnly ? "archived" : "active");
    if (!["active", "archived", "pending", "all"].includes(lifecycle)) {
      throw safeError(null, "INVALID_PARAMS");
    }
    if (lifecycle === "active") {
      this._assertDomainReady();
      const profiles = [...this._profilesByAgent.values()].sort(compareNativeAgentProfiles);
      const accountCounts = runtimeAccountReferenceCounts(profiles);
      return profiles.map((profile) => ({
        ...profileToAgent(
          this._profileForBinding(profile),
          this.id,
          accountCounts.get(profile.runtimeAccountId),
          this._codexAutomationOwnerId,
        ),
        isDefault: profile.isDefault === true,
      }));
    }
    const entries = await this._lifecycleSnapshot();
    const accountCounts = runtimeAccountReferenceCounts(entries.map((entry) => entry.profile));
    return entries
      .filter((entry) => {
        if (lifecycle === "all") return true;
        if (lifecycle === "active") return entry.profile.enabled === true;
        if (lifecycle === "archived") {
          return (
            entry.profile.enabled !== true && ["archived", "archive-repair"].includes(entry.state)
          );
        }
        return !["active", "archived"].includes(entry.state);
      })
      .sort((left, right) => compareNativeAgentProfiles(left.profile, right.profile))
      .map((entry) =>
        profileToManagedAgent(
          entry.profile,
          this.id,
          entry.state,
          accountCounts.get(entry.profile.runtimeAccountId),
          this._codexAutomationOwnerId,
        ),
      );
  }

  async _refreshManagedProfiles() {
    if (this._profileRefreshPromise) return this._profileRefreshPromise;
    const generation = this._generation;
    let refresh;
    refresh = (async () => {
      const connectedAccounts = await this._connectedCliAccounts();
      await this._ensureBuiltinAgents();
      const entries = await this._lifecycleSnapshot();
      const profiles = entries
        .filter((entry) => entry.profile.enabled)
        .map((entry) => entry.profile);
      await this._refreshCodexAutomationOwner();
      const sessionsByProfile = await mapBounded(
        profiles,
        MAX_PROFILE_SESSION_CONCURRENCY,
        async (profile) => {
          await this._syncCliBindings(profile.id, connectedAccounts);
          const sessions = await this._page(
            "chat.session.list",
            {
              profileId: profile.id,
              includeArchived: false,
            },
            "sessions",
            {
              maxBytes: MAX_HISTORY_BYTES,
              maxItems: MAX_HISTORY_ITEMS,
            },
          );
          if (sessions.some((session) => session.profileId !== profile.id)) {
            throw safeError(null, "CHAT_RESPONSE_INVALID");
          }
          return { profile, sessions };
        },
      );
      if (generation !== this._generation || this._state !== "started") return false;
      const profilesByAgent = new Map(profiles.map((profile) => [profile.agentId, profile]));
      const profilesById = new Map(profiles.map((profile) => [profile.id, profile]));
      const sessionsByKey = new Map();
      const rows = [];
      for (const entry of sessionsByProfile) {
        for (const session of entry.sessions) {
          sessionsByKey.set(session.sessionKey, session);
          rows.push(
            sessionToRow(this._profileForSession(entry.profile, session), session, this.id),
          );
        }
      }
      // Expire bridge-owned cards before publishing a profile/session snapshot
      // that no longer contains their target. The notifier still observes the
      // old agent roster here, so Proxy can authenticate the exact cleanup.
      for (const [requestId, record] of this._promptByRequest) {
        if (record.federation !== true || sessionsByKey.has(record.sessionKey)) continue;
        const oldProfile = this._profilesById.get(record.federationProfileId);
        if (!oldProfile) continue;
        this._promptByRequest.delete(requestId);
        const active = this._activeBySession.get(record.sessionKey);
        if (active?.runId === record.runId && active.requestId === requestId) {
          this._activeBySession.delete(record.sessionKey);
        }
        try {
          this._sessionActivityNotifier?.({
            kind: "federation.chat.interaction",
            runId: record.runId,
            ...(record.watchId && { watchId: record.watchId }),
            sessionKey: gatewaySessionKey(oldProfile.agentId, record.sessionKey),
            interaction: {
              phase: "resolved",
              eventType: record.kind === "approval" ? "approval" : "prompt",
              requestId,
              payload: null,
            },
          });
        } catch {
          // Registry/UI listeners are observers and cannot invalidate durable state.
        }
      }
      this._profilesByAgent = profilesByAgent;
      this._profilesById = profilesById;
      this._sessionsByKey = sessionsByKey;
      const accountCounts = runtimeAccountReferenceCounts(profiles);
      this._agents = profiles.map((profile) =>
        profileToAgent(
          this._profileForBinding(profile),
          this.id,
          accountCounts.get(profile.runtimeAccountId),
          this._codexAutomationOwnerId,
        ),
      );
      this._rows = rows;
      this._mergeCodexDesktopSessions();
      void this._refreshCodexDesktopSessions();
      try {
        this._readyNotifier?.();
      } catch {}
      return true;
    })().finally(() => {
      if (this._profileRefreshPromise === refresh) this._profileRefreshPromise = null;
    });
    this._profileRefreshPromise = refresh;
    return refresh;
  }

  async getAgentCreationModels() {
    this._assertDomainReady();
    const profile = this._profilesById.get(DEFAULT_AGENT_PROFILE_ID);
    if (!profile) throw safeError(null, "AGENT_NOT_FOUND");
    const bindings = await this.getAgentRuntimeBindings(profile.agentId);
    const harness = bindings.bindings.find((binding) => supportsSessionProviders(binding));
    const [groups, providers] = await Promise.all([
      this._agentRuntimeModelGroups(profile, bindings, harness?.id, !bindings.canAdd, true),
      this._call("provider.list", {}),
    ]);
    const shared = new Set(
      providers
        .filter((provider) => provider.kind === "custom-responses")
        .map((provider) => provider.id),
    );
    shared.add(sourceToken(null));
    const accounts = new Map(
      bindings.bindings.map((binding) => [binding.id, binding.runtimeAccountId]),
    );
    return {
      models: groups.flatMap((group) =>
        group.models
          .filter((row) => !row.modelProviderRef || shared.has(row.modelProviderRef))
          .map((row) => ({ ...row, runtimeAccountId: accounts.get(group.bindingId) })),
      ),
      runtimes: groups.map(({ models: _models, ...group }) => group),
    };
  }

  async createAgent(spec = {}) {
    this._assertDomainReady();
    // Older callers can still choose only a runtime. The create form supplies
    // an exact model so the Service can initialize its binding before activation.
    const runtimeAccountId = spec.runtimeAccountId ?? null;
    if (Object.hasOwn(spec, "initialModel")) {
      if (
        runtimeAccountId !== null ||
        !require("../agent-service/agent-lifecycle-service-protocol").validInitialModel(
          spec.initialModel,
        )
      ) {
        throw safeError(null, "INVALID_PARAMS");
      }
      const account = spec.initialModel.runtimeAccountId;
      const binding = this._bindingsByProfile
        ?.get(DEFAULT_AGENT_PROFILE_ID)
        ?.find((entry) => entry.runtimeAccountId === account);
      const runtime =
        binding?.runtime ?? DEFAULT_RUNTIME_ACCOUNTS.find((entry) => entry.id === account)?.runtime;
      if (!runtime || !this._bindingAvailability("", runtime, account).available)
        throw safeError(null, "AGENT_CREATE_MODEL_UNAVAILABLE");
    }
    if (runtimeAccountId !== null) {
      const account = DEFAULT_RUNTIME_ACCOUNTS.find((entry) => entry.id === runtimeAccountId);
      if (!account) throw safeError(null, "INVALID_PARAMS");
      if (!isRuntimeAvailable(account.runtime)) throw safeError(null, "NATIVE_RUNTIME_DISABLED");
    }
    const result = await this._call("agent.create", {
      operationId: spec.operationId || `agent-create-${this.randomUUID()}`,
      backendId: this.id,
      name: spec.name,
      defaultCwd: spec.workspace || null,
      ...(spec.initialModel ? { initialModel: spec.initialModel } : {}),
      createdAt: spec.createdAt ?? this.now(),
    });
    if (!this._acceptsProfileBackend(result.profile.backendId) || result.profile.enabled !== true) {
      throw safeError(null, "AGENT_RESPONSE_INVALID");
    }
    await this._refreshManagedProfiles();
    let refreshed = this._profilesByAgent.get(result.profile.agentId) || result.profile;
    let runtimeSwitchFailed = false;
    if (runtimeAccountId !== null && runtimeAccountId !== refreshed.runtimeAccountId) {
      try {
        // Reading the Bindings adds one for every connected CLI.
        const state = await this.getAgentRuntimeBindings(result.profile.agentId);
        const binding = state.bindings.find(
          (entry) =>
            entry.enabled &&
            entry.runtimeAccountId === runtimeAccountId &&
            state.availability.find((item) => item.bindingId === entry.id)?.available,
        );
        if (!binding) throw safeError(null, "NATIVE_RUNTIME_DISABLED");
        await this.setAgentDefaultBinding(result.profile.agentId, binding.id, {
          revision: state.revision,
        });
        refreshed = this._profilesByAgent.get(result.profile.agentId) || refreshed;
      } catch {
        // The Agent exists and keeps its first runtime; the user can switch it later.
        runtimeSwitchFailed = true;
      }
    }
    // The Service gives it a default conversation on the runtime chosen above
    // and its first greeting, so it appears in Chat right away.
    await this._ensureBuiltinAgents({ force: true });
    await this._refreshManagedProfiles();
    refreshed = this._profilesByAgent.get(result.profile.agentId) || refreshed;
    const sharedAgentCount = [...this._profilesByAgent.values()].filter(
      (profile) => profile.runtimeAccountId === refreshed.runtimeAccountId,
    ).length;
    const agent = profileToManagedAgent(
      this._profileForBinding(refreshed),
      this.id,
      undefined,
      sharedAgentCount,
      this._codexAutomationOwnerId,
    );
    return runtimeSwitchFailed ? { ...agent, runtimeSwitchFailed: true } : agent;
  }

  async updateAgent(id, patch = {}) {
    const profile = this._profileForManagedAgent(id);
    const result = await this._call("agent.update", {
      operationId: patch.operationId || `agent-update-${this.randomUUID()}`,
      profileId: profile.id,
      name: Object.hasOwn(patch, "name") ? patch.name : profile.name,
      defaultCwd: Object.hasOwn(patch, "workspace") ? patch.workspace || null : profile.defaultCwd,
      expectedUpdatedAt: patch.expectedUpdatedAt ?? profile.updatedAt,
      createdAt: patch.createdAt ?? this.now(),
    });
    if (!this._acceptsProfileBackend(result.profile.backendId) || result.profile.agentId !== id) {
      throw safeError(null, "AGENT_RESPONSE_INVALID");
    }
    await this._refreshManagedProfiles();
    return { id: result.profile.agentId, updatedAt: result.profile.updatedAt };
  }

  async deleteAgent(id, options = {}) {
    this._assertDomainReady();
    let profile = this._profilesByAgent.get(id);
    // The Service disables the Profile before stopping its runtimes. A roster
    // refresh can therefore hide it while the original archive still needs repair.
    if (
      !profile &&
      options.operationId &&
      options.createdAt != null &&
      options.expectedUpdatedAt != null
    ) {
      profile = (await this._lifecycleSnapshot()).find(
        (entry) =>
          entry.profile.agentId === id &&
          !entry.profile.enabled &&
          entry.state === "archive-repair" &&
          entry.pendingOperationId === options.operationId,
      )?.profile;
    }
    if (!profile) throw safeError(null, "AGENT_NOT_FOUND");
    const result = await this._call("agent.archive", {
      operationId: options.operationId || `agent-archive-${this.randomUUID()}`,
      profileId: profile.id,
      expectedUpdatedAt: options.expectedUpdatedAt ?? profile.updatedAt,
      createdAt: options.createdAt ?? this.now(),
    });
    if (
      !this._acceptsProfileBackend(result.profile.backendId) ||
      result.profile.agentId !== id ||
      result.profile.enabled !== false
    )
      throw safeError(null, "AGENT_RESPONSE_INVALID");
    await this._refreshManagedProfiles();
  }

  async restoreAgent(id, options = {}) {
    const entry = (await this._lifecycleSnapshot()).find((item) => item.profile.agentId === id);
    const retryingPendingRestore =
      entry?.state === "restoring" && entry.pendingOperationId === options.operationId;
    if (!entry || (entry.profile.enabled && !retryingPendingRestore)) {
      throw safeError(null, "AGENT_NOT_FOUND");
    }
    const result = await this._call("agent.restore", {
      operationId: options.operationId || `agent-restore-${this.randomUUID()}`,
      profileId: entry.profile.id,
      expectedUpdatedAt: options.expectedUpdatedAt ?? entry.profile.updatedAt,
      createdAt: options.createdAt ?? this.now(),
    });
    if (
      !this._acceptsProfileBackend(result.profile.backendId) ||
      result.profile.agentId !== id ||
      result.profile.enabled !== true
    )
      throw safeError(null, "AGENT_RESPONSE_INVALID");
    await this._refreshManagedProfiles();
    const refreshed = this._profilesByAgent.get(result.profile.agentId) || result.profile;
    const sharedAgentCount = [...this._profilesByAgent.values()].filter(
      (profile) => profile.runtimeAccountId === refreshed.runtimeAccountId,
    ).length;
    return profileToManagedAgent(
      refreshed,
      this.id,
      undefined,
      sharedAgentCount,
      this._codexAutomationOwnerId,
    );
  }

  async getAgent(id) {
    this._assertDomainReady();
    const rawProfile = this._profilesByAgent.get(id);
    const profile = rawProfile && this._profileForBinding(rawProfile);
    if (!profile) throw safeError(null, "AGENT_NOT_FOUND");
    const definition = await this._call("harness.definition.meta", { profileId: profile.id });
    // The daily review has one saved owner. Other agents retain their own
    // heartbeat editor, without showing a daily rule file that would be unused.
    const dailyReview = await this.proactiveCall("proactive.monitor.get", {
      kind: "inspiration",
      profileId: null,
    }).catch(() => null);
    const sharedAgentCount = [...this._profilesByAgent.values()].filter(
      (candidate) => candidate.runtimeAccountId === profile.runtimeAccountId,
    ).length;
    const managedWorkspace = describeAgentWorkspace(this.paths, profile.id);
    return {
      id: profile.agentId,
      name: profile.name,
      codexAutomationOwner: isCodexAutomationOwner(profile, this._codexAutomationOwnerId),
      ...(profile.defaultModel ? { model: profile.defaultModel } : {}),
      ...(profile.providerRef || profile.runtime
        ? { provider: profile.providerRef || profile.runtime }
        : {}),
      runtime: profile.runtime,
      runtimeAccountId: profile.runtimeAccountId,
      environmentKind: DEFAULT_RUNTIME_ACCOUNTS.find(
        (account) => account.id === profile.runtimeAccountId,
      )?.kind,
      sharedAgentCount,
      profile: profile.id,
      ...(profile.defaultCwd ? { workspace: profile.defaultCwd } : {}),
      ...(managedWorkspace ? { managedWorkspace } : {}),
      isDefault: profile.isDefault === true,
      protected: profile.isDefault === true || PROTECTED_NATIVE_PROFILE_IDS.has(profile.id),
      archived: false,
      lifecycleState: "active",
      updatedAt: profile.updatedAt,
      files: [
        ...definition.files.map((file) => ({
          name: file.name,
          size: definition.current.documents[file.kind]?.byteLength,
          readOnly: file.readOnly,
        })),
        { name: "HEARTBEAT.md", readOnly: false },
        ...(dailyReview?.monitor.config.profileId === profile.id
          ? [{ name: "DAILY_REVIEW.md", readOnly: false }]
          : []),
      ],
      definitionRevision: definition.current.revision,
      backendId: this.id,
    };
  }

  async agentFiles(agentId, action, input = {}) {
    this._assertDomainReady();
    const profile = this._profilesByAgent.get(agentId);
    if (!profile) agentFileProtocol.fail("AGENT_FILE_NOT_FOUND");
    const profileId = profile.id;
    const request = (method, params) =>
      this._call(method, agentFileProtocol.validateParams(method, { ...params, profileId }));
    if (action === "locate") {
      const { file, path: stored } = await this.agentFiles(agentId, "get", input);
      if (stored) return { path: stored };
      if (file.status === "deleted") agentFileProtocol.fail("AGENT_FILE_DELETED");
      // A Finder move can leave the catalog record intact. Only a byte-for-byte
      // match at this exact download name can stand in for the published file.
      const downloaded = path.join(this.paths.homeDir, "Downloads", file.name);
      const stat = await fs.promises.lstat(downloaded).catch(() => null);
      const bytes =
        stat?.isFile() && stat.size === file.sizeBytes
          ? await readBoundedFile(downloaded).catch(() => null)
          : null;
      if (!bytes || sha256(bytes) !== file.sha256) agentFileProtocol.fail("AGENT_FILE_MISSING");
      const current = await request("agent.files.get", { fileId: file.fileId });
      if (current.file.status === "deleted") agentFileProtocol.fail("AGENT_FILE_DELETED");
      if (current.file.revision !== file.revision) agentFileProtocol.fail("AGENT_FILE_CONFLICT");
      return { path: downloaded };
    }
    if (action === "content" || action === "get") {
      const get = async () => {
        const result = await request("agent.files.get", { fileId: input.fileId });
        if (
          result.path !== null &&
          result.path !== payloadPath(this.paths, profileId, result.file.fileId, result.file.name)
        ) {
          agentFileProtocol.fail("AGENT_FILE_INVALID");
        }
        return result;
      };
      let result = await get();
      for (let attempt = 0; result.path && attempt < 2; attempt++) {
        const { file } = result;
        const bytes = await readBoundedFile(result.path, { privateFile: true }).catch((error) => {
          if (
            ![
              "AGENT_FILE_MISSING",
              "AGENT_FILE_SOURCE_CHANGED",
              "AGENT_FILE_INVALID",
              "AGENT_FILE_TOO_LARGE",
            ].includes(error?.code)
          )
            throw error;
          return null;
        });
        const current = await get();
        if (
          current.path &&
          bytes?.length === file.sizeBytes &&
          sha256(bytes) === file.sha256 &&
          current.file.sha256 === file.sha256
        ) {
          return action === "get" ? current : { file: current.file, bytes };
        }
        if (current.path === result.path) {
          result = { file: { ...current.file, status: "missing" }, path: null };
          break;
        }
        result = current;
      }
      if (result.path) agentFileProtocol.fail("AGENT_FILE_CONFLICT");
      if (action === "get") return result;
      agentFileProtocol.fail(
        result.file.status === "deleted" ? "AGENT_FILE_DELETED" : "AGENT_FILE_MISSING",
      );
    }
    if (action === "import") {
      const { name, mimeType, operationId, bytes } = input;
      if (!Buffer.isBuffer(bytes)) agentFileProtocol.fail("AGENT_FILE_INVALID");
      if (bytes.length > agentFileProtocol.MAX_FILE_BYTES)
        agentFileProtocol.fail("AGENT_FILE_TOO_LARGE");
      const uploadId = crypto.randomUUID();
      const method = "agent.files.import";
      const params = agentFileProtocol.validateParams(method, {
        profileId,
        uploadId,
        operationId,
        name,
        mimeType,
        sizeBytes: bytes.length,
        sha256: sha256(bytes),
      });
      const target = importPath(this.paths, uploadId);
      ensurePrivateDirectoryTree(path.dirname(target), this.paths.trustedRoot);
      const handle = await fs.promises.open(target, "wx", 0o600);
      try {
        try {
          await handle.writeFile(bytes);
        } finally {
          await handle.close();
        }
        return await this._call(method, params);
      } finally {
        await fs.promises.unlink(target).catch(() => {});
      }
    }
    if (["list", "rename", "delete"].includes(action))
      return request(`agent.files.${action}`, input);
    agentFileProtocol.fail("AGENT_FILE_INVALID");
  }

  _managedArtifact(profile, file) {
    const ext = path.extname(file.name).toLowerCase();
    return {
      fileId: file.fileId,
      path: payloadPath(this.paths, profile.id, file.fileId, file.name),
      ...(file.status === "missing" ? { missing: true } : {}),
      name: file.name,
      area: "agent-files",
      size: file.sizeBytes,
      mtimeMs: file.updatedAt,
      ext,
      kind: artifactKind(ext),
      agentId: profile.agentId,
      agentName: profile.name,
    };
  }

  async _managedArtifacts(
    profile,
    { limit, sessionKey = null, runId = null, includeMissing = false },
  ) {
    let cursor = 0;
    const files = [];
    do {
      const pageLimit = Math.min(agentFileProtocol.FILE_PAGE_SIZE, limit - files.length);
      const params = {
        profileId: profile.id,
        cursor,
        limit: pageLimit,
        sessionKey,
        runId,
        includeMissing,
      };
      const page = await this._call("agent.files.list", params);
      files.push(...page.items.map((file) => this._managedArtifact(profile, file)));
      cursor = page.nextCursor;
    } while (cursor !== null && files.length < limit);
    return files;
  }

  async listRunArtifacts(agentId, runId) {
    const profile = this._profileForManagedAgent(agentId);
    return this._managedArtifacts(profile, { limit: 51, runId });
  }

  async listAgentArtifacts(agentId, { limit = 100, includeManaged = true } = {}) {
    this._assertDomainReady();
    const generation = this._generation;
    const profile = (await this._dashboardProfiles()).find(
      (value) => value.agentId === agentId && value.enabled,
    );
    if (!profile) throw safeError(null, "AGENT_NOT_FOUND");
    const take = Math.min(100, Math.max(1, Math.floor(Number(limit) || 100)));
    let catalogUnavailable = false;
    const managed = includeManaged
      ? this._managedArtifacts(profile, { limit: take, includeMissing: true }).catch(() => {
          catalogUnavailable = true;
          return [];
        })
      : [];
    const current = () => this._generation === generation && this._state === "started";
    let sessionListUnavailable = false;
    const sessions = await this._page(
      "chat.session.list",
      {
        profileId: profile.id,
        includeArchived: true,
      },
      "sessions",
      { maxBytes: MAX_HISTORY_BYTES, maxItems: MAX_HISTORY_ITEMS },
    ).catch(() => {
      sessionListUnavailable = true;
      return [];
    });
    if (sessions.some((session) => session.profileId !== profile.id))
      throw safeError(null, "CHAT_RESPONSE_INVALID");
    let failed = 0;
    let aggregate = { bytes: 0, items: 0 };
    const results = await mapBounded(sessions, MAX_PROFILE_SESSION_CONCURRENCY, async (session) => {
      if (!current()) throw safeError(null, "BACKEND_NOT_READY");
      let items;
      try {
        items = await this._sessionOutputArtifacts({
          profile: this._profileForSession(profile, session),
          session,
          sessionKey: session.sessionKey,
          agentId,
        });
      } catch {
        failed++;
        return [];
      }
      aggregate = this._assertDomainAggregate(items, aggregate.bytes, aggregate.items);
      return items.map((item) => ({ ...item, agentId, agentName: profile.name }));
    });
    if (!current()) throw safeError(null, "BACKEND_NOT_READY");
    const saved = await managed;
    if (!current()) throw safeError(null, "BACKEND_NOT_READY");
    if (
      (sessions.length > 0 || sessionListUnavailable || catalogUnavailable) &&
      failed === sessions.length &&
      saved.length === 0
    ) {
      return { supported: false, reason: "provenance-unavailable", items: [] };
    }
    const byPath = new Map();
    for (const item of [...saved, ...results.flat()].sort(
      (a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path),
    )) {
      if (!byPath.has(item.path)) byPath.set(item.path, item);
    }
    const items = [...byPath.values()].slice(0, take);
    return {
      supported: true,
      partial: failed > 0 || sessionListUnavailable || catalogUnavailable,
      total: byPath.size,
      items,
    };
  }

  async listSessionArtifacts(agentId, key, { limit = 50 } = {}) {
    const target = this._sessionTarget(key);
    if (target.agentId !== agentId) throw safeError(null, "CHAT_SESSION_INVALID");
    const take = Math.min(Math.max(Math.floor(Number(limit) || 50), 1), 100);
    const saved = await this._managedArtifacts(target.profile, {
      limit: take,
      sessionKey: target.session.sessionKey,
    }).catch(() => []);
    try {
      const workspace = await this._sessionOutputArtifacts(target);
      const matched = [...saved, ...workspace].sort((a, b) => b.mtimeMs - a.mtimeMs);
      return {
        supported: true,
        approximate: false,
        sinceMs: target.session.createdAt,
        total: matched.length,
        items: matched.slice(0, take),
      };
    } catch {
      if (saved.length)
        return { supported: true, partial: true, total: saved.length, items: saved };
      return { supported: false, reason: "provenance-unavailable", items: [] };
    }
  }

  async _sessionOutputArtifacts(target) {
    const sinceMs = target.session.createdAt;
    const runs = await this._page(
      "run.list",
      {
        profileId: target.profile.id,
        sessionKey: target.sessionKey,
        status: null,
      },
      "runs",
      { maxBytes: MAX_HISTORY_BYTES, maxItems: MAX_HISTORY_ITEMS },
    );
    const events = [];
    const seenCursors = new Set();
    let cursor = 0;
    let bytes = 0;
    let transcriptComplete = false;
    for (let pageIndex = 0; pageIndex < this.maxPages; pageIndex += 1) {
      const result = await this._call("harness.transcript.events", {
        profileId: target.profile.id,
        sessionId: target.session.id,
        cursor,
        limit: 100,
      });
      for (const event of result.items) {
        bytes += encodedBytes(event);
        if (bytes > MAX_HISTORY_BYTES || events.length >= MAX_HISTORY_ITEMS) {
          throw safeError(null, "RESPONSE_TOO_LARGE");
        }
        events.push(event);
      }
      if (!result.hasMore) {
        transcriptComplete = true;
        break;
      }
      if (result.nextCursor === cursor || seenCursors.has(result.nextCursor)) {
        throw safeError(null, "CURSOR_NOT_ADVANCING");
      }
      seenCursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    if (!transcriptComplete) throw safeError(null, "PAGE_LIMIT_EXCEEDED");
    const descriptor = this.runtimeCliAuth.get(target.profile.runtimeAccountId);
    const runtimeHome =
      descriptor?.runtime === target.profile.runtime ? descriptor.processHome : os.homedir();
    const profileId = target.profile.id;
    const workspace = target.session.workspace;
    const files = await collectSessionOutputArtifacts({
      events,
      runs,
      workspace,
      runtimeHome,
      sessionCreatedAt: sinceMs,
      agentId: target.agentId,
      isPublishedCopy: async (item, { fileId, runId }) => {
        if (!agentFileProtocol.FILE_ID.test(fileId) || item.size > agentFileProtocol.MAX_FILE_BYTES)
          return false;
        try {
          const { file, path: savedPath } = await this._call("agent.files.get", {
            profileId,
            fileId,
          });
          if (
            file.source.kind !== "cron" ||
            file.source.runId !== runId ||
            file.source.sessionKey !== target.sessionKey ||
            file.sizeBytes !== item.size ||
            savedPath !== payloadPath(this.paths, profileId, fileId, file.name)
          )
            return false;
          const source = await readWorkspaceOutput(this.paths, {
            profileId,
            workspace,
            relativePath: path.relative(workspace, item.path),
          });
          if (sha256(source) !== file.sha256) return false;
          return source.equals(await readBoundedFile(savedPath, { privateFile: true }));
        } catch {
          return false;
        }
      },
    });
    // Private files are resolved only through their owner-scoped catalog.
    return files.filter((item) => !item.path.startsWith(this.paths.agentsDir + path.sep));
  }

  async getRecentArtifacts({ sinceMs = 0, limit = 20 } = {}) {
    this._assertDomainReady();
    const generation = this._generation;
    const profiles = (await this._dashboardProfiles()).filter((profile) => profile.enabled);
    const take = Math.min(100, Math.max(1, Math.floor(Number(limit) || 20)));
    const saved = mapBounded(profiles, MAX_PROFILE_SESSION_CONCURRENCY, (profile) =>
      this._managedArtifacts(profile, { limit: take }).catch(() => []),
    );
    // Read the public roster before using a cache: archive/delete and Agent
    // changes must immediately remove their files, including during a rescan.
    let partial = false;
    let aggregate = { bytes: 0, items: 0 };
    const groups = await mapBounded(profiles, MAX_PROFILE_SESSION_CONCURRENCY, async (profile) => {
      try {
        const sessions = await this._page(
          "chat.session.list",
          {
            profileId: profile.id,
            includeArchived: false,
          },
          "sessions",
          { maxBytes: MAX_HISTORY_BYTES, maxItems: MAX_HISTORY_ITEMS },
        );
        if (sessions.some((session) => session.profileId !== profile.id))
          throw safeError(null, "CHAT_RESPONSE_INVALID");
        aggregate = this._assertDomainAggregate(sessions, aggregate.bytes, aggregate.items);
        return sessions
          .filter((session) => session.status !== "archived")
          .map((session) => ({
            profile: this._profileForSession(profile, session),
            session,
            sessionKey: session.sessionKey,
            agentId: profile.agentId,
          }));
      } catch {
        partial = true;
        return [];
      }
    });
    const targets = groups.flat().sort((a, b) => a.sessionKey.localeCompare(b.sessionKey));
    const key = JSON.stringify([
      generation,
      sinceMs,
      partial,
      targets.map(({ profile, session }) => [
        profile.id,
        profile.agentId,
        profile.name,
        profile.runtime,
        profile.runtimeAccountId,
        session.id,
        session.sessionKey,
        session.workspace,
        session.createdAt,
        session.updatedAt,
      ]),
    ]);
    const current = () => this._generation === generation && this._state === "started";
    const clamp = async (data) => {
      const managed = (await saved).flat().filter((item) => item.mtimeMs >= sinceMs);
      if (!current()) throw safeError(null, "BACKEND_NOT_READY");
      const items = [...managed, ...data.items].sort(
        (a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path),
      );
      return { ...data, items: items.slice(0, take) };
    };
    if (!current()) throw safeError(null, "BACKEND_NOT_READY");
    const cached = this._recentArtifactsCache?.key === key ? this._recentArtifactsCache : null;
    if (cached && this.now() - cached.at < 60_000) return clamp(cached.data);
    if (this._recentArtifactsScan?.key !== key) {
      const scan = { key, promise: null };
      scan.promise = (async () => {
        const results = await mapBounded(
          targets,
          MAX_PROFILE_SESSION_CONCURRENCY,
          async (target) => {
            if (!current()) throw safeError(null, "BACKEND_NOT_READY");
            try {
              const items = await this._sessionOutputArtifacts(target);
              return items
                .filter((item) => item.mtimeMs >= sinceMs)
                .map((item) => ({
                  ...item,
                  agentName: target.profile.name,
                }));
            } catch {
              partial = true;
              return [];
            }
          },
        );
        const byPath = new Map();
        for (const item of results
          .flat()
          .sort((a, b) => b.mtimeMs - a.mtimeMs || a.path.localeCompare(b.path))) {
          if (!byPath.has(item.path)) byPath.set(item.path, item);
        }
        const data = { supported: true, partial, items: [...byPath.values()].slice(0, 100) };
        if (current() && this._recentArtifactsScan === scan) {
          this._recentArtifactsCache = { key, at: this.now(), data };
        }
        return data;
      })().finally(() => {
        if (this._recentArtifactsScan === scan) this._recentArtifactsScan = null;
      });
      this._recentArtifactsScan = scan;
    }
    // Expired unchanged scopes follow the existing Dashboard SWR convention.
    if (cached) {
      void this._recentArtifactsScan.promise.catch(() => {});
      return clamp(cached.data);
    }
    return clamp(await this._recentArtifactsScan.promise);
  }

  _profileForManagedAgent(id) {
    this._assertDomainReady();
    const profile = this._profilesByAgent.get(id);
    if (!profile) throw safeError(null, "AGENT_NOT_FOUND");
    return profile;
  }

  async _agentRuntimeBindings(method, id, input = {}) {
    const profile = this._profileForManagedAgent(id);
    const params = validateAgentBindingParams(method, { profileId: profile.id, ...input });
    const result = await this._call(method, params);
    if (method === "agent.binding.setDefaultModel") {
      this._rememberBindings(profile.id, result);
      // The write is durable even if another Agent's refresh fails.
      if (this._profileRefreshPromise) await this._profileRefreshPromise.catch(() => {});
      await this._refreshManagedProfiles().catch(() => {});
    } else if (method !== "agent.binding.list") await this._refreshManagedProfiles();
    if (result.bindings.some((binding) => binding.runtime.startsWith("ext-")))
      await this._refreshExtensionRuntimeStatuses();
    return {
      ...result,
      availability: result.bindings.map((binding) => ({
        bindingId: binding.id,
        ...this._bindingAvailability(id, binding.runtime, binding.runtimeAccountId),
      })),
    };
  }

  async getAgentRuntimeBindings(id) {
    const profile = this._profileForManagedAgent(id);
    const connectedAccounts = await this._connectedCliAccounts();
    await this._syncCliBindings(profile.id, connectedAccounts);
    return this._rememberBindings(
      profile.id,
      await this._agentRuntimeBindings("agent.binding.list", id),
    );
  }
  async getAgentRuntimePolicy(id) {
    return this._call("agent.runtimePolicy.get", {
      profileId: this._profileForManagedAgent(id).id,
    });
  }
  async compactConversation(id, key, operationId) {
    await this._ensureCodexDesktopSession(key);
    const profile = this._profileForManagedAgent(id),
      target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    return this._call(
      "chat.context.compact",
      require("../agent-service/product-context-protocol").validateParams("chat.context.compact", {
        profileId: profile.id,
        sessionKey: target.sessionKey,
        operationId,
      }),
    );
  }
  async resumeChatAfterSummaryTimeout(id, key, runId) {
    const protocol = require("../agent-service/product-context-protocol");
    const profile = this._profileForManagedAgent(id),
      target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    return this._call(
      protocol.RESUME_METHOD,
      protocol.validateParams(protocol.RESUME_METHOD, {
        profileId: profile.id,
        sessionKey: target.sessionKey,
        runId,
      }),
    );
  }
  async getContextBreakdown(id, key, runId) {
    const protocol = require("../agent-service/product-context-protocol");
    const profile = this._profileForManagedAgent(id),
      target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    return this._call(
      protocol.BREAKDOWN_METHOD,
      protocol.validateParams(protocol.BREAKDOWN_METHOD, {
        profileId: profile.id,
        sessionKey: target.sessionKey,
        runId,
      }),
    );
  }
  async getGroupContinuation(id, key, answerEventId) {
    const profile = this._profileForManagedAgent(id),
      target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    return this._call("chat.continuation.group.get", {
      sessionKey: target.sessionKey,
      answerEventId,
    });
  }
  async setAgentRuntimePolicy(id, policy) {
    const params = require("../agent-service/runtime-selection-policy").validateRuntimePolicyParams(
      "agent.runtimePolicy.set",
      { profileId: this._profileForManagedAgent(id).id, policy },
    );
    return this._call("agent.runtimePolicy.set", params);
  }
  addAgentRuntimeBinding(id, spec, { operationId, revision } = {}) {
    return this._agentRuntimeBindings("agent.binding.add", id, { spec, operationId, revision });
  }
  updateAgentRuntimeBinding(id, bindingId, patch, { revision } = {}) {
    return this._agentRuntimeBindings("agent.binding.update", id, { bindingId, patch, revision });
  }
  removeAgentRuntimeBinding(id, bindingId, { revision } = {}) {
    return this._agentRuntimeBindings("agent.binding.remove", id, { bindingId, revision });
  }
  setAgentDefaultBinding(id, bindingId, { revision } = {}) {
    return this._agentRuntimeBindings("agent.binding.setDefault", id, { bindingId, revision });
  }

  // Sync returns the same validated Binding snapshot as list. Use one CLI
  // inventory for this operation only, including the menu's account filter.
  async _sessionRuntimeBindings(id) {
    const profile = this._profileForManagedAgent(id);
    const connectedAccounts = await this._connectedCliAccounts();
    const bindings = await this._syncCliBindings(profile.id, connectedAccounts);
    if (bindings.bindings.some((binding) => binding.runtime.startsWith("ext-")))
      await this._refreshExtensionRuntimeStatuses();
    return { bindings, connectedAccounts };
  }

  async _sessionRuntimeRequest(method, id, key, input = {}) {
    await this._ensureCodexDesktopSession(key);
    const selectingModel = method === "chat.session.runtime.model.set";
    if (
      !exactObject(
        input,
        method === "chat.session.runtime.switch" || selectingModel
          ? [
              "bindingId",
              "revision",
              "acceptAdjustments",
              ...(selectingModel ? ["model"] : []),
              ...(selectingModel && Object.hasOwn(input || {}, "modelProviderRef")
                ? ["modelProviderRef"]
                : []),
            ]
          : [],
      )
    ) {
      throw safeError(null, "INVALID_PARAMS");
    }
    const profile = this._profileForManagedAgent(id);
    const target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    const params = validateSessionRuntimeParams(method, {
      profileId: profile.id,
      sessionKey: target.sessionKey,
      ...input,
    });
    const generation = this._generation;
    const result = await this._call(method, params);
    if (method === "chat.session.runtime.switch" || selectingModel) {
      if (generation !== this._generation) return result;
      const payload = { profileId: profile.id, sessionKey: target.sessionKey };
      const notify = () => {
        if (generation !== this._generation) return;
        try {
          this._sessionActivityNotifier?.({ kind: "sessions.changed", sessionKey: key });
        } catch {
          /* A UI listener cannot undo the saved selection. */
        }
      };
      // Keep the row current for immediate reads. If projection fails, repair
      // it once in the background without replaying the committed write.
      try {
        await this._syncFederationTargetSession(payload, generation);
        notify();
      } catch {
        const expectedSession = this._sessionsByKey.get(target.sessionKey);
        if (generation === this._generation && expectedSession) {
          void this._syncFederationTargetSession(payload, generation, { expectedSession }).then(
            notify,
            notify,
          );
        }
      }
    } else if (
      method === "chat.session.runtime.state" &&
      !target.session.contextCapabilities &&
      result.contextUsage?.usedTokens != null &&
      result.contextUsage.contextWindow != null
    ) {
      // The picker reads the current session when a chat opens. If the
      // gateway row is missing its context projection, re-read the owning
      // session so a reopened chat can recover without another model turn.
      void this._syncFederationTargetSession(
        { profileId: profile.id, sessionKey: target.sessionKey },
        generation,
        { expectedSession: target.session },
      )
        .then((refreshed) => {
          if (refreshed?.liveSession)
            this._sessionActivityNotifier?.({ kind: "sessions.changed", sessionKey: key });
        })
        .catch(() => {});
    }
    return result;
  }
  getSessionRuntime(id, key) {
    return this._sessionRuntimeRequest("chat.session.runtime.get", id, key);
  }
  async prewarmChatSession(id, key) {
    try {
      if (this._state !== "started") return { supported: true, state: "unavailable" };
      const profile = this._profileForManagedAgent(id),
        target = this._sessionTarget(key);
      if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
      return await this._call("chat.session.prewarm", {
        profileId: profile.id,
        sessionKey: target.sessionKey,
      });
    } catch {
      return { supported: true, state: "unavailable" };
    }
  }
  async getSessionMemoryStatus(id, key, includeTrace = false) {
    const profile = this._profileForManagedAgent(id),
      target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    return this._call(
      activeMemoryStatus.METHOD,
      activeMemoryStatus.validateParams({
        profileId: profile.id,
        sessionKey: target.sessionKey,
        includeTrace,
      }),
    );
  }

  // One candidate's capabilities and catalog. Never rejects: a failed catalog
  // is `models: null`, shown as that Runtime's failed group.
  async _loadRuntimeModelGroup(profile, binding) {
    const params = { profileId: profile.id, bindingId: binding.id };
    let features;
    try {
      features = await this._call("profile.binding.capabilities.read", params);
    } catch {
      features = require("../agent-service/runtime-capability-evidence").runtimeFeatureSupport(
        null,
      );
    }
    let unavailableSource;
    const read = (input) =>
      this._page("profile.binding.models.list", input, "models", {
        maxBytes: MAX_HISTORY_BYTES,
        maxItems: 2048,
        onPage: (page) => {
          if (page.unavailableSource) unavailableSource = page.unavailableSource;
        },
      });
    try {
      if (!supportsSessionProviders(binding)) return { features, models: await read(params) };
      let models;
      try {
        models = await read({ ...params, includeSourceStatus: true });
      } catch (error) {
        if (error.code !== "INVALID_PARAMS") throw error;
        // Older Services return endpoint rows for both sign-out and a failed ChatGPT read.
        models = await read(params);
        if (
          models.length &&
          models.every((row) => row.sourceProviderRef && row.sourceProviderRef !== "@chatgpt")
        ) {
          unavailableSource = "ChatGPT";
        }
      }
      return { features, models, ...(unavailableSource ? { unavailableSource } : {}) };
    } catch {
      return { features, models: null };
    }
  }

  // Every read starts (or joins) a refresh. With a usable previous catalog the
  // menu waits only the fresh budget, then shows that catalog while the refresh
  // continues for the next read. A failed refresh drops the previous catalog, so
  // a failure is never hidden. Native CLI accounts share one entry across Agents,
  // as the Service's own catalogs are account-scoped; a Harness catalog depends
  // on its Agent's sources and default.
  async _runtimeModelGroup(profile, binding) {
    const nativeAccount = DEFAULT_RUNTIME_ACCOUNTS.some(
      (account) => account.id === binding.runtimeAccountId && account.kind === "native-user",
    );
    // Previous Harness snapshots could contain only endpoint rows after a failed ChatGPT read.
    const prefix = supportsSessionProviders(binding) ? "binding-source-status" : "binding";
    const key = nativeAccount
      ? `account:${binding.runtimeAccountId}`
      : `${prefix}:${profile.id}:${binding.id}`;
    const generation = this._generation,
      epoch = this._runtimeModelsEpoch;
    let entry = this._runtimeModelGroups.get(key);
    if (!entry)
      this._runtimeModelGroups.set(
        key,
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        (entry = { snapshot: null, at: 0, stamp: null, refresh: null, refreshStamp: null }),
      );
    const stamp = `${generation}:${epoch}`;
    const cached =
      (entry.snapshot &&
      entry.stamp === stamp &&
      this.now() - entry.at <= RUNTIME_MODEL_GROUP_MAX_STALE_MS
        ? entry.snapshot
        : null) ?? this._persistedRuntimeModelGroup(key);
    if (!entry.refresh || entry.refreshStamp !== stamp) {
      const refresh = this._loadRuntimeModelGroup(profile, binding)
        .then((snapshot) => {
          const current =
            this._runtimeModelGroups.get(key) === entry &&
            `${this._generation}:${this._runtimeModelsEpoch}` === stamp;
          if (current) {
            const complete = snapshot.models && !snapshot.unavailableSource;
            Object.assign(
              entry,
              complete ? { snapshot, at: this.now(), stamp } : { snapshot: null },
            );
            this._persistRuntimeModelGroup(key, complete ? snapshot : null);
          }
          return snapshot;
        })
        .finally(() => {
          if (entry.refresh === refresh) entry.refresh = null;
        });
      Object.assign(entry, { refresh, refreshStamp: stamp });
    }
    // A cache written by an older App may still contain the retired option.
    if (
      !cached ||
      cached.models.some((model) => isLegacyClaudeDefaultModel(binding.runtime, model?.id))
    )
      return entry.refresh;
    let timer;
    const budget = new Promise((resolve) => {
      timer = setTimeout(resolve, RUNTIME_MODEL_GROUP_FRESH_BUDGET_MS, null);
    });
    try {
      return (await Promise.race([entry.refresh, budget])) ?? cached;
    } finally {
      clearTimeout(timer);
    }
  }

  _loadPersistedRuntimeModels() {
    if (!this.runtimeModelCache) return null;
    if (!this._persistedRuntimeModelGroups) {
      let stored = {};
      try {
        stored = this.runtimeModelCache.read() || {};
      } catch {
        /* disposable cache */
      }
      this._persistedRuntimeModelGroups = new Map(
        Object.entries(stored).filter(
          ([, value]) =>
            Number.isSafeInteger(value?.at) &&
            value.snapshot &&
            typeof value.snapshot.features === "object" &&
            Array.isArray(value.snapshot.models),
        ),
      );
    }
    return this._persistedRuntimeModelGroups;
  }
  _writePersistedRuntimeModels() {
    try {
      this.runtimeModelCache.write(Object.fromEntries(this._persistedRuntimeModelGroups));
    } catch {
      /* disposable cache */
    }
  }
  _persistedRuntimeModelGroup(key) {
    const value = this._loadPersistedRuntimeModels()?.get(key);
    return value && this.now() - value.at <= RUNTIME_MODEL_GROUP_PERSISTED_MAX_AGE_MS
      ? value.snapshot
      : null;
  }
  // A failed refresh drops the persisted catalog too, as it does in memory.
  _persistRuntimeModelGroup(key, snapshot) {
    const groups = this._loadPersistedRuntimeModels();
    if (!groups) return;
    const previous = groups.get(key);
    if (!snapshot) {
      if (groups.delete(key)) this._writePersistedRuntimeModels();
      return;
    }
    if (
      previous &&
      this.now() - previous.at < RUNTIME_MODEL_GROUP_PERSISTED_REWRITE_MS &&
      JSON.stringify(previous.snapshot) === JSON.stringify(snapshot)
    )
      return;
    groups.delete(key);
    groups.set(key, { at: this.now(), snapshot });
    while (groups.size > RUNTIME_MODEL_GROUP_PERSISTED_MAX_ENTRIES)
      groups.delete(groups.keys().next().value);
    this._writePersistedRuntimeModels();
  }
  _dropPersistedRuntimeModels() {
    const groups = this._loadPersistedRuntimeModels();
    if (!groups?.size) return;
    groups.clear();
    this._writePersistedRuntimeModels();
  }

  // Loads the most recent conversation's model menu in the background after a
  // start, so the first menu does not wait for every Runtime's cold CLI.
  async _prewarmSessionRuntimeModels(generation) {
    let latest = null;
    for (const session of this._sessionsByKey.values()) {
      if (session.source === "codex-desktop") continue;
      if (!latest || (session.updatedAt || 0) > (latest.updatedAt || 0)) latest = session;
    }
    const profile = latest && this._profilesById.get(latest.profileId);
    if (!profile || generation !== this._generation || this._state !== "started") return;
    try {
      await this.getSessionRuntimeModels(
        profile.agentId,
        gatewaySessionKey(profile.agentId, latest.sessionKey),
      );
    } catch {
      /* the menu loads on demand */
    }
  }

  async _agentRuntimeModelGroups(
    profile,
    bindings,
    activeBindingId,
    onlyActiveBinding = false,
    absoluteSources = false,
    connectedAccounts = null,
  ) {
    const id = profile.agentId;
    const accounts = new Set(connectedAccounts ?? (await this._connectedCliAccounts()));
    accounts.add(SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID);
    if (this._extensionRuntimeStatusesGeneration === this._generation) {
      for (const entry of this._extensionRuntimeStatuses?.values() || [])
        if (entry.availability === "available") accounts.add(entry.runtimeAccountId);
    }
    const names = new Map(
      require("../runtime-cli-auth").AUTH_SPECS.map((spec) => [spec.runtimeAccountId, spec.name]),
    );
    const candidates = bindings.bindings.filter(
      (binding) =>
        (!onlyActiveBinding || binding.id === activeBindingId) &&
        binding.enabled &&
        this._bindingAvailability(id, binding.runtime, binding.runtimeAccountId).available &&
        accounts.has(binding.runtimeAccountId),
    );
    // Prefer the conversation's existing Binding for duplicate runtime/accounts;
    // historical Binding rows remain durable but never create duplicate options.
    candidates.sort(
      (a, b) =>
        Number(b.id === activeBindingId) - Number(a.id === activeBindingId) ||
        Number(b.id === bindings.defaultBindingId) - Number(a.id === bindings.defaultBindingId),
    );
    const unique = candidates.filter(
      (binding, index) =>
        candidates.findIndex((entry) => entry.runtimeAccountId === binding.runtimeAccountId) ===
        index,
    );
    unique.sort(
      (a, b) =>
        DEFAULT_RUNTIME_ACCOUNTS.findIndex((account) => account.runtime === a.runtime) -
        DEFAULT_RUNTIME_ACCOUNTS.findIndex((account) => account.runtime === b.runtime),
    );
    // All candidates load together: a cold CLI must not queue behind another.
    return mapBounded(unique, Math.max(1, unique.length), async (binding) => {
      const runtimeName = names.get(binding.runtimeAccountId) || binding.runtime;
      const { features, models, unavailableSource } = await this._runtimeModelGroup(
        profile,
        binding,
      );
      const runtimeProfile = {
        ...profile,
        runtime: binding.runtime,
        runtimeAccountId: binding.runtimeAccountId,
      };
      const capabilities = this._chatCapabilitiesForProfile(
        { ...profile, ...binding, id: profile.id },
        features,
      );
      if (!models)
        return {
          runtime: binding.runtime,
          bindingId: binding.id,
          name: runtimeName,
          available: false,
          capabilities,
          models: [],
        };
      return {
        runtime: binding.runtime,
        bindingId: binding.id,
        name: runtimeName,
        available: !unavailableSource || models.length > 0,
        ...(unavailableSource ? { unavailableSource } : {}),
        capabilities,
        models: models.map((model) => ({
          id: model.id,
          name: model.sourceName ? `${model.displayName} · ${model.sourceName}` : model.displayName,
          backendId: this.id,
          provider:
            binding.runtime === "codex" ? modelRowProvider(runtimeProfile, model) : binding.runtime,
          ...(absoluteSources && supportsSessionProviders(runtimeProfile)
            ? {
                modelProviderRef:
                  model.sourceProviderRef ?? model.modelProviderRef ?? sourceToken(null),
              }
            : model.modelProviderRef
              ? { modelProviderRef: model.modelProviderRef }
              : {}),
          runtime: binding.runtime,
          runtimeName,
          bindingId: binding.id,
          isDefault: model.isDefault,
          ...(Number.isSafeInteger(model.inputTokenLimit) && model.inputTokenLimit > 0
            ? { inputTokenLimit: model.inputTokenLimit }
            : {}),
          ...(model.capabilities
            ? {
                thinkingOptions: model.capabilities.thinkingOptions,
                thinkingDefault: model.capabilities.thinkingDefault,
                reasoning: model.capabilities.thinkingOptions.length > 0,
                fast: model.capabilities.fastTier !== null,
              }
            : {}),
        })),
      };
    });
  }

  async getSessionRuntimeModels(id, key) {
    const profile = this._profileForManagedAgent(id);
    const target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    const desktop = target.session.source === "codex-desktop";
    const { bindings, connectedAccounts } = await this._sessionRuntimeBindings(id);
    const selection = await this._sessionRuntimeRequest("chat.session.runtime.state", id, key);
    const groups = await this._agentRuntimeModelGroups(
      profile,
      bindings,
      selection.bindingId,
      desktop,
      false,
      connectedAccounts,
    );
    const currentBinding = bindings.bindings.find((binding) => binding.id === selection.bindingId);
    const currentCapabilities =
      groups.find((group) => group.bindingId === selection.bindingId)?.capabilities ??
      this._chatCapabilitiesForProfile(
        currentBinding ? { ...profile, ...currentBinding, id: profile.id } : profile,
        require("../agent-service/runtime-capability-evidence").runtimeFeatureSupport(null),
      );
    const activeId = this._sessionTarget(key).session.runtimeBindingId ?? bindings.defaultBindingId;
    const activeBinding = bindings.bindings.find((binding) => binding.id === activeId);
    // The menu deduplicates accounts. A staged next-turn choice can hide the
    // current Binding's row even though the same Runtime/account was checked.
    const activeCapabilities = groups.find(
      (group) =>
        group.bindingId === activeId ||
        (activeBinding &&
          group.runtime === activeBinding.runtime &&
          bindings.bindings.some(
            (binding) =>
              binding.id === group.bindingId &&
              binding.runtimeAccountId === activeBinding.runtimeAccountId,
          )),
    )?.capabilities;
    const selectedModel = isLegacyClaudeDefaultModel(currentBinding?.runtime, selection.model)
      ? (groups
          .find((group) => group.bindingId === selection.bindingId)
          ?.models.find((entry) => entry.isDefault)?.id ?? null)
      : selection.model;
    const models = groups.flatMap((group) => group.models);
    if (!desktop && !target.session.inspirationId) {
      const { conversationThinkingDefault } = require("../agent-service/chat-model-settings");
      for (const model of models) {
        if (model.thinkingOptions) model.thinkingDefault = conversationThinkingDefault(model);
      }
    }
    const defaultRuntime = bindings.bindings.find(
      (binding) => binding.id === bindings.defaultBindingId,
    )?.runtime;
    return {
      selection: { ...selection, model: selectedModel },
      defaultRuntime,
      models,
      runtimes: groups.map(({ models: _models, ...group }) => group),
      capabilities: { ...currentCapabilities, steer: activeCapabilities?.steer === true },
    };
  }

  async getAgentDefaultModels(id, { defaultBindingOnly = false } = {}) {
    const bindings = defaultBindingOnly
      ? await this._agentRuntimeBindings("agent.binding.list", id)
      : await this.getAgentRuntimeBindings(id);
    const profile = this._profileForManagedAgent(id);
    const binding = bindings.bindings.find((entry) => entry.id === bindings.defaultBindingId);
    if (!binding) throw safeError(null, "AGENT_BINDING_NOT_FOUND");
    const groups = await this._agentRuntimeModelGroups(
      profile,
      bindings,
      binding.id,
      defaultBindingOnly || !bindings.canAdd,
      true,
    );
    const modelProviderRef = supportsSessionProviders(binding)
      ? sourceToken(profile.providerRef)
      : undefined;
    const configured = profileAtRuntimeBinding(profile, binding).defaultModel;
    const model =
      (isLegacyClaudeDefaultModel(binding.runtime, configured) ? null : configured) ??
      groups
        .find((group) => group.bindingId === binding.id)
        ?.models.find((entry) => entry.isDefault)?.id ??
      null;
    return {
      selection: {
        bindingId: binding.id,
        model,
        revision: bindings.revision,
        ...(modelProviderRef ? { modelProviderRef } : {}),
      },
      models: groups.flatMap((group) => group.models),
      runtimes: groups.map(({ models: _models, ...group }) => group),
    };
  }

  async selectAgentDefaultModel(id, input) {
    const profile = this._profileForManagedAgent(id);
    const method = "agent.binding.setDefaultModel";
    const { profileId: _profileId, ...selection } = validateAgentBindingParams(method, {
      ...input,
      profileId: profile.id,
    });
    const state = await this._agentRuntimeBindings("agent.binding.list", id);
    if (state.revision !== selection.revision)
      throw safeError(null, "AGENT_BINDING_REVISION_CONFLICT");
    const binding = state.bindings.find((entry) => entry.id === selection.bindingId);
    if (!binding) throw safeError(null, "AGENT_BINDING_NOT_FOUND");
    this._assertRuntimeEnabled({ agentId: id, ...binding });
    const result = await this._agentRuntimeBindings(method, id, selection);
    return {
      bindingId: result.defaultBindingId,
      revision: result.revision,
      model: selection.model,
      ...(selection.modelProviderRef ? { modelProviderRef: selection.modelProviderRef } : {}),
    };
  }

  async getInspirationModels(id) {
    const profile = this._profileForManagedAgent(id);
    const bindings = await this.getAgentRuntimeBindings(id);
    const { defaultBindingId } = bindings;
    const groups = await this._agentRuntimeModelGroups(profile, bindings, defaultBindingId);
    const binding = bindings.bindings.find((entry) => entry.id === defaultBindingId);
    const configured = profileAtRuntimeBinding(profile, binding).defaultModel ?? null;
    return {
      defaultBindingId,
      defaultModel: isLegacyClaudeDefaultModel(binding?.runtime, configured) ? null : configured,
      models: groups.flatMap((group) => group.models),
      runtimes: groups.map(({ models: _models, ...group }) => group),
    };
  }

  async selectSessionRuntimeModel(id, key, input) {
    if (
      !exactObject(input, [
        "bindingId",
        "model",
        "revision",
        "acceptAdjustments",
        ...(Object.hasOwn(input || {}, "modelProviderRef") ? ["modelProviderRef"] : []),
      ])
    )
      throw safeError(null, "INVALID_PARAMS");
    const target = this._sessionTarget(key);
    if (target.profile.agentId !== id) throw safeError(null, "CHAT_SESSION_INVALID");
    validateSessionRuntimeParams("chat.session.runtime.model.set", {
      ...input,
      profileId: target.profile.id,
      sessionKey: target.sessionKey,
    });
    const { bindings } = await this._sessionRuntimeBindings(id);
    const binding = bindings.bindings.find((entry) => entry.id === input.bindingId);
    if (!binding) throw safeError(null, "AGENT_BINDING_NOT_FOUND");
    this._assertRuntimeEnabled({ agentId: id, ...binding });
    return this._sessionRuntimeRequest("chat.session.runtime.model.set", id, key, input);
  }
  async switchSessionRuntime(id, key, input) {
    if (!exactObject(input, ["bindingId", "revision", "acceptAdjustments"]))
      throw safeError(null, "INVALID_PARAMS");
    const target = this._sessionTarget(key);
    if (target.profile.agentId !== id) throw safeError(null, "CHAT_SESSION_INVALID");
    validateSessionRuntimeParams("chat.session.runtime.switch", {
      profileId: target.profile.id,
      sessionKey: target.sessionKey,
      ...input,
    });
    const { bindings } = await this._sessionRuntimeBindings(id);
    const binding = bindings.bindings.find((entry) => entry.id === input?.bindingId);
    if (binding) this._assertRuntimeEnabled({ agentId: id, ...binding });
    return this._sessionRuntimeRequest("chat.session.runtime.switch", id, key, input);
  }

  _assertSessionRuntimeEnabled(target) {
    return (async () => {
      // Sending only needs the current binding, not the picker's cold probes of
      // every other Runtime. Execution still performs its own admission checks.
      const sessionRuntime = await this._call("chat.session.runtime.state", {
        profileId: target.profile.id,
        sessionKey: target.sessionKey,
      });
      const bindings = this._rememberBindings(
        target.profile.id,
        await this._agentRuntimeBindings("agent.binding.list", target.profile.agentId),
      );
      const binding = bindings.bindings.find((entry) => entry.id === sessionRuntime.bindingId);
      if (!binding) throw safeError(null, "AGENT_BINDING_NOT_FOUND");
      if (!binding.enabled) throw safeError(null, "NATIVE_RUNTIME_DISABLED");
      this._assertRuntimeEnabled({ agentId: target.profile.agentId, ...binding });
    })();
  }

  async getAgentFile(id, file) {
    const profile = this._profileForManagedAgent(id);
    if (file === "HEARTBEAT.md" || file === "DAILY_REVIEW.md") {
      const method =
        file === "HEARTBEAT.md" ? "proactive.document.get" : "proactive.review-document.get";
      const { document } = await this.proactiveCall(method, { profileId: profile.id });
      return {
        ...document,
        localDirectory: existingLocalDirectory(path.join(this.paths.agentsDir, profile.id)),
      };
    }
    const match = /^([A-Z]+)\.md$/u.exec(file);
    if (!match || !["IDENTITY", "SOUL", "USER", "AGENTS", "TOOLS", "MEMORY"].includes(match[1])) {
      throw safeError(null, "INVALID_PARAMS");
    }
    const result = await this._call("harness.definition.read", {
      profileId: profile.id,
      kind: match[1],
      revision: null,
    });
    return {
      name: file,
      content: result.content,
      revision: result.revision,
      readOnly: result.readOnly,
      localDirectory: existingLocalDirectory(result.localDirectory),
    };
  }

  async setAgentFile(id, file, content, options = {}) {
    const profile = this._profileForManagedAgent(id);
    if (file === "DAILY_REVIEW.md") {
      const result = await this.proactiveCall("proactive.review-document.set", {
        profileId: profile.id,
        content,
        expectedRevision: options.expectedRevision,
      });
      return { id, fileRevision: result.document.revision };
    }
    if (file === "HEARTBEAT.md") {
      const result = await this.proactiveCall("proactive.document.set", {
        profileId: profile.id,
        content,
        expectedRevision: options.expectedRevision,
      });
      return { id, fileRevision: result.document.revision };
    }
    if (file === "USER.md" || file === "MEMORY.md") {
      // File memory: these are the memory source itself, revisioned by content hash.
      const result = await this._call("harness.memory.document.write", {
        profileId: profile.id,
        kind: file.slice(0, -3),
        content,
        expectedRevision: options.expectedRevision,
      });
      return { id, fileRevision: result.revision };
    }
    const match = /^([A-Z]+)\.md$/u.exec(file);
    if (!match) throw safeError(null, "INVALID_PARAMS");
    const result = await this._call("harness.definition.update", {
      profileId: profile.id,
      kind: match[1],
      content,
      expectedRevision: options.expectedRevision,
      reason: options.reason || "agents-ui",
    });
    return { id, definitionRevision: result.current.revision };
  }

  async getAgentDefinition(id) {
    const profile = this._profileForManagedAgent(id);
    return {
      supported: true,
      ...(await this._call("harness.definition.meta", { profileId: profile.id })),
    };
  }

  async restoreAgentDefinition(id, revision, expectedRevision) {
    const profile = this._profileForManagedAgent(id);
    return this._call("harness.definition.restore", {
      profileId: profile.id,
      revision,
      expectedRevision,
    });
  }

  async exportAgentDefinition(id) {
    const profile = this._profileForManagedAgent(id);
    const meta = await this._call("harness.definition.meta", { profileId: profile.id });
    const documents = {};
    for (const kind of ["IDENTITY", "SOUL", "USER", "AGENTS"]) {
      documents[kind] = (
        await this._call("harness.definition.read", {
          profileId: profile.id,
          kind,
          revision: null,
        })
      ).content;
    }
    return {
      format: "shoggoth-agent-definition-v1",
      schemaVersion: 1,
      profileId: profile.id,
      revision: meta.current.revision,
      documents,
    };
  }

  async importAgentDefinition(id, bundle, expectedRevision) {
    const profile = this._profileForManagedAgent(id);
    const operationId = this.randomUUID();
    for (const kind of ["IDENTITY", "SOUL", "USER", "AGENTS"]) {
      await this._call("harness.definition.import.stage", {
        profileId: profile.id,
        operationId,
        kind,
        content: bundle.documents?.[kind],
        sourceProfileId: bundle.profileId,
        sourceRevision: bundle.revision,
      });
    }
    const preview = await this._call("harness.definition.import.preview", {
      profileId: profile.id,
      operationId,
    });
    const committed = await this._call("harness.definition.import.commit", {
      profileId: profile.id,
      operationId,
      expectedRevision,
    });
    return { preview, ...committed };
  }

  async listAgentMemories(id, options = {}) {
    const profile = this._profileForManagedAgent(id);
    const { shared, ...result } = await this._call("harness.memory.list", {
      profileId: profile.id,
      status: options.status || null,
      scope: options.scope || null,
      cursor: options.cursor || 0,
      limit: options.limit || 50,
    });
    // Shared facts written by another Agent are edited through that Agent.
    const byProfile = new Map([...this._profilesByAgent.values()].map((row) => [row.id, row]));
    const items = (shared?.items || []).flatMap(({ item, homeProfileId, homeRevision }) => {
      const home = byProfile.get(homeProfileId);
      return home
        ? [{ item, homeAgentId: home.agentId, homeAgentName: home.name, homeRevision }]
        : [];
    });
    return { supported: true, ...result, shared: { items, truncated: shared?.truncated === true } };
  }

  async getAgentMemoryImport(id) {
    const profile = this._profileForManagedAgent(id);
    return {
      supported: true,
      ...(await this._call("harness.memory.import.status", { profileId: profile.id })),
    };
  }

  async getAgentMemoryImportReport(id, options = {}) {
    const profile = this._profileForManagedAgent(id);
    return {
      supported: true,
      ...(await this._call("harness.memory.import.report", {
        profileId: profile.id,
        runId: options.runId ?? null,
        cursor: options.cursor ?? 0,
        limit: options.limit ?? 8000,
        expectedHash: options.expectedHash ?? null,
      })),
    };
  }

  async explainAgentMemory(id, memoryId) {
    const profile = this._profileForManagedAgent(id);
    return this._call("harness.memory.explain", { profileId: profile.id, id: memoryId });
  }

  async userCognition({ actor, ...input }) {
    this._assertDomainReady();
    const profileId =
      actor.backendId === this.id ? this._profileForManagedAgent(actor.agentId).id : null;
    return this._call("harness.memory.cognition", { ...input, profileId, actor });
  }
  async listMemoryPreferences(id, evidenceId = null) {
    return this._call("harness.memory.preferences.list", {
      profileId: this._profileForManagedAgent(id).id,
      evidenceId,
    });
  }
  async decideMemoryPreference(id, input) {
    return this._call("harness.memory.preferences.decide", {
      ...input,
      profileId: this._profileForManagedAgent(id).id,
    });
  }
  async listAgentMemoryCandidates(id, options = {}) {
    const profile = this._profileForManagedAgent(id);
    return {
      supported: true,
      ...(await this._call("harness.memory.candidates.list", {
        profileId: profile.id,
        status: options.status || "pending",
        cursor: options.cursor || 0,
        limit: options.limit || 50,
        expectedRevision: options.expectedRevision ?? null,
      })),
    };
  }

  async mutateAgentMemoryCandidate(id, action, input) {
    const profile = this._profileForManagedAgent(id);
    if (!["accept", "acceptMany", "reject"].includes(action))
      throw safeError(null, "INVALID_PARAMS");
    return this._call(`harness.memory.candidates.${action}`, {
      ...input,
      profileId: profile.id,
    });
  }

  async mutateAgentMemory(id, action, input) {
    const profile = this._profileForManagedAgent(id);
    if (!["create", "confirm", "update", "delete", "undo", "forgetSession"].includes(action)) {
      throw safeError(null, "INVALID_PARAMS");
    }
    return this._call(`harness.memory.${action}`, { ...input, profileId: profile.id });
  }

  async listAgentTranscripts(id, options = {}) {
    const profile = this._profileForManagedAgent(id);
    if (!options.sessionId) {
      const result = await this._call("harness.transcript.sessions", {
        profileId: profile.id,
        cursor: options.cursor || 0,
        limit: options.limit || 50,
      });
      return { supported: true, ...result };
    }
    const result = await this._call("harness.transcript.events", {
      profileId: profile.id,
      sessionId: options.sessionId,
      cursor: options.cursor || 0,
      limit: options.limit || 50,
    });
    return { supported: true, ...result };
  }

  async setAgentTranscriptContext(id, input) {
    const profile = this._profileForManagedAgent(id);
    return this._call("harness.transcript.context.set", { profileId: profile.id, ...input });
  }

  async listAgentTools(id) {
    const profile = this._profileForManagedAgent(id);
    return {
      supported: true,
      ...(await this._call("harness.tools.list", { profileId: profile.id })),
    };
  }

  async setAgentToolPermission(id, input) {
    const profile = this._profileForManagedAgent(id);
    return this._call("harness.tools.permission.set", { profileId: profile.id, ...input });
  }

  async getAgentComputerState(id) {
    const profile = this._profileForManagedAgent(id);
    return {
      supported: true,
      ...(await this._call("harness.computer.status", { profileId: profile.id })),
    };
  }

  _profileForSkills(options = {}) {
    this._assertDomainReady();
    if (typeof options.agentId !== "string" || options.agentId.length === 0) {
      throw safeError(null, "INVALID_PARAMS");
    }
    return this._profileForManagedAgent(options.agentId);
  }

  async listCompanionAgents() {
    if (this._state !== "started") return [];
    const rows = await this._call("companion.agents", {});
    return rows.filter(
      (row) =>
        this._profilesByAgent.get(row.agentId)?.id === row.profileId &&
        !this._isCompanionDisabled(row),
    );
  }

  _isCompanionDisabled(row) {
    return (
      this._state !== "started" ||
      !this._bindingAvailability(row.agentId, row.runtime, row.runtimeAccountId).available
    );
  }

  // Query only the companion's current binding. A model choice must not move
  // the agent to another account or change its default or ordinary chats.
  async getCompanionModels({ profileId, agentId }) {
    if (this._profilesByAgent.get(agentId)?.id !== profileId)
      throw safeError({ code: "COMPANION_STALE" });
    const chat = await this._call("companion.session", { profileId });
    if (chat && !this._sessionsByKey.has(chat.sessionKey)) {
      await this._syncFederationTargetSession(
        { profileId, sessionKey: chat.sessionKey },
        this._generation,
      );
    }
    const key = chat && gatewaySessionKey(agentId, chat.sessionKey);
    const { selection, models, runtimes } = key
      ? await this.getSessionRuntimeModels(agentId, key)
      : await this.getAgentDefaultModels(agentId, { defaultBindingOnly: true });
    const options = models.filter(
      (row) =>
        row.bindingId === selection.bindingId &&
        row.modelProviderRef === selection.modelProviderRef,
    );
    const model = selection.model || options.find((row) => row.isDefault)?.id || chat?.target.model;
    return {
      key,
      selection,
      model,
      models: options,
      runtimes: runtimes.filter((row) => row.bindingId === selection.bindingId),
    };
  }

  async openCompanion({ profileId, agentId, fresh, label, selectedModel }) {
    if (this._profilesByAgent.get(agentId)?.id !== profileId)
      throw safeError({ code: "COMPANION_STALE" });
    let chat = await this._call("companion.session", { profileId });
    if (chat && !this._sessionsByKey.has(chat.sessionKey)) {
      await this._syncFederationTargetSession(
        { profileId, sessionKey: chat.sessionKey },
        this._generation,
      );
    }
    if (!chat || fresh) {
      const options = chat ? { parentSessionKey: gatewaySessionKey(agentId, chat.sessionKey) } : {};
      const key = await this._createSession(agentId, options, "screen-companion-");
      await this.renameSession(key, label);
      try {
        this._sessionActivityNotifier?.({ kind: "sessions.changed", sessionKey: key });
      } catch {
        /* A UI observer cannot undo the new conversation. */
      }
      chat = await this._call("companion.session", { profileId });
      if (!chat || gatewaySessionKey(agentId, chat.sessionKey) !== key)
        throw safeError({ code: "COMPANION_STALE" });
    }
    if (
      chat.target.profileId !== profileId ||
      chat.target.agentId !== agentId ||
      this._isCompanionDisabled(chat.target)
    )
      throw safeError({ code: "COMPANION_UNAVAILABLE" });
    if (selectedModel !== undefined && selectedModel !== chat.target.model) {
      const { key, selection, models } = await this.getCompanionModels({ profileId, agentId });
      if (
        key !== gatewaySessionKey(agentId, chat.sessionKey) ||
        !models.some((row) => row.id === selectedModel)
      ) {
        throw safeError({ code: "COMPANION_MODEL" });
      }
      const { bindingId, revision, modelProviderRef } = selection;
      await this.selectSessionRuntimeModel(agentId, key, {
        bindingId,
        revision,
        model: selectedModel,
        ...(modelProviderRef ? { modelProviderRef } : {}),
        acceptAdjustments: false,
      });
      chat = await this._call("companion.session", { profileId });
      if (
        !chat ||
        gatewaySessionKey(agentId, chat.sessionKey) !== key ||
        chat.target.model !== selectedModel
      ) {
        throw safeError({ code: "COMPANION_STALE" });
      }
    }
    return { ...chat, key: gatewaySessionKey(agentId, chat.sessionKey) };
  }

  async _refreshCompanionSession(profileId, sessionKey) {
    const generation = this._generation;
    const target = await this._syncFederationTargetSession({ profileId, sessionKey }, generation);
    if (!target?.liveSession || generation !== this._generation) return;
    for (const kind of ["sessions.changed", "session.message"]) {
      this._sessionActivityNotifier?.({ kind, sessionKey: target.sessionKey });
    }
  }

  async recordCompanionVoice(
    { profileId, agentId, sessionKey, turnId, question, answer },
    { check },
  ) {
    const generation = this._generation;
    const key = gatewaySessionKey(agentId, sessionKey);
    const queue = this._pendingCompanionVoice.get(key) ?? [];
    const entry = { turnId, question, answer };
    // Register before the first await so a typed follow-up can never overtake
    // this turn. No dependency on the lifetime of the microphone or socket.
    const previous = queue.at(-1)?.promise;
    entry.promise = (previous ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        check();
        if (this._generation !== generation || this._profilesByAgent.get(agentId)?.id !== profileId)
          throw safeError({ code: "COMPANION_STALE" });
        return this._call("companion.recordVoice", {
          profileId,
          agentId,
          sessionKey,
          turnId,
          question,
          answer,
        });
      });
    queue.push(entry);
    this._pendingCompanionVoice.set(key, queue);
    try {
      const receipt = await entry.promise;
      if (this._generation === generation)
        void this._refreshCompanionSession(profileId, sessionKey).catch(() => {});
      return receipt;
    } catch (error) {
      entry.failed = true;
      throw error;
    } finally {
      queue.splice(queue.indexOf(entry), 1);
      if (!queue.length && this._pendingCompanionVoice.get(key) === queue)
        this._pendingCompanionVoice.delete(key);
    }
  }

  async getCompanionVoiceContext({ profileId, agentId, sessionKey }, { signal }) {
    const generation = this._generation;
    const check = () => {
      signal.throwIfAborted();
      if (this._generation !== generation || this._profilesByAgent.get(agentId)?.id !== profileId)
        throw safeError({ code: "COMPANION_STALE" });
    };
    check();
    // Only resolve the live binding. Do not open, create or mutate a session.
    const pending =
      this._pendingCompanionVoice.get(gatewaySessionKey(agentId, sessionKey))?.slice(-3) ?? [];
    const chat = await this._call("companion.voiceSession", { profileId }, { signal });
    check();
    if (
      chat?.sessionKey !== sessionKey ||
      chat.target.profileId !== profileId ||
      chat.target.agentId !== agentId ||
      this._isCompanionDisabled(chat.target)
    )
      throw safeError({ code: "COMPANION_STALE" });
    const document = (kind) =>
      this._call("harness.definition.read", { profileId, kind, revision: null }, { signal });
    const [identity, soul, user, memory, background] = await Promise.all([
      document("IDENTITY"),
      document("SOUL"),
      document("USER").catch(() => null),
      document("MEMORY").catch(() => null),
      this._call("background.task.list", { sessionKey }, { signal }).catch(() => null),
    ]);
    check();
    if (identity.revision !== soul.revision) throw safeError({ code: "COMPANION_STALE" });
    // A warm read can race a completed turn's background write. Merge only
    // turns absent from this snapshot, never wait for storage before speaking.
    const history = chat.history.slice(-6);
    for (const { turnId, question, answer, failed } of pending) {
      if (!failed && !history.some((row) => row.voiceId === turnId))
        history.push(
          { role: "user", text: question, voiceId: turnId },
          { role: "assistant", text: answer, voiceId: turnId },
        );
    }
    return {
      profileId,
      agentId,
      sessionKey,
      name: chat.target.name,
      identity: identity.content,
      soul: soul.content,
      user: user?.content,
      memory: memory?.content,
      history: history.slice(-6),
      tasks: background?.tasks
        ?.slice()
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, 4)
        .map(({ title, status }) => ({ title, status })),
    };
  }

  async companionAction({ profileId, agentId, sessionKey, fingerprint }, action, signal) {
    if (this._profilesByAgent.get(agentId)?.id !== profileId)
      throw safeError({ code: "COMPANION_STALE" });
    if (!["resolve", "execute", "lookup"].includes(action.method))
      throw safeError({ code: "COMPANION_INVALID" });
    return this._call(
      "companion." + action.method,
      {
        profileId,
        agentId,
        sessionKey,
        fingerprint,
        ...action.request,
      },
      { signal },
    );
  }

  async checkCompanionFrame(request, options) {
    return this._runCompanion({ ...request, saveScreenshots: false }, options, true);
  }

  async askCompanion(request, options) {
    return this._runCompanion(request, options, false);
  }

  async _runCompanion(
    { data, profileId, agentId, question, sessionKey, pointer, saveScreenshots },
    { signal, check, onText, onImageReady, onAccepted, onInteraction, onTool, onTarget, onEvent },
    checkOnly,
  ) {
    if (this._profilesByAgent.get(agentId)?.id !== profileId)
      throw safeError({ code: "COMPANION_UNAVAILABLE" });
    if (!data || data.length > companionProtocol.MAX_FRAME)
      throw safeError({ code: "COMPANION_MEDIA" });
    // Resolve the same session again in case its settings changed while the panel was open.
    const chat = await this._call("companion.session", { profileId }, { signal });
    check();
    if (!chat || chat.sessionKey !== sessionKey || chat.target.agentId !== agentId)
      throw safeError({ code: "COMPANION_STALE" });
    if (this._isCompanionDisabled(chat.target)) throw safeError({ code: "COMPANION_UNAVAILABLE" });
    onTarget?.(chat.target);
    const key = gatewaySessionKey(agentId, sessionKey);
    const idempotencyKey = this.randomUUID();
    const operationId = sendOperationId(sessionKey, idempotencyKey, this.randomUUID);
    const refresh = () => this._refreshCompanionSession(profileId, sessionKey).catch(() => {});
    let stopping;
    const stop = () => {
      stopping = this.abortChat(key, undefined, { idempotencyKey }).catch(() => {});
    };
    let attachment,
      reply,
      failure,
      saved = false;
    try {
      const part = companionProtocol.PART;
      for (let offset = 0; offset < data.length; offset += part) {
        check();
        await this._call(
          "companion.frame",
          { operationId, offset, data: data.slice(offset, offset + part) },
          { signal },
        );
      }
      check();
      ({ attachment } = await this._call(
        "companion.prepare",
        {
          operationId,
          profileId,
          fingerprint: chat.target.fingerprint,
          sessionKey,
          question,
          pointer,
          digest: companionProtocol.digest(data),
          saveScreenshots: saveScreenshots === true,
        },
        { signal },
      ));
      check();
      // The screen_companion projection rejects the whole frame on any match.
      // Only the exact JPEG bound to this digest can be used for direct voice.
      if (checkOnly) return !!attachment;
      onImageReady?.(
        require("../agent-service/transcript-store").transcriptEventId("chat-user", operationId),
      );
      check();
      // The regular Chat consumer observes the full WorkRun. Aborting an
      // observer alone does not stop an accepted turn. Stop only our key.
      signal.addEventListener("abort", stop, { once: true });
      const stream = createChatStreamHooks(
        (state, payload) => {
          check();
          if (state === "aborted") failure = "COMPANION_CANCELED";
          else if (state === "error" || payload.message?.errorCode) {
            failure = companionProtocol.publicCode({
              code: payload.errorCode || payload.message?.errorCode,
            });
          } else if (state === "final") {
            // The structured message is read from Chat history after settlement.
            reply = (payload.message?.content || [])
              .filter((part) => !part.activity)
              .map((part) =>
                part.type === "page_artifact" ? part.summary || part.title : part.text || "",
              )
              .join("\n\n");
          } else {
            if (state === "delta" && onText)
              onText(payload.message.content.map((part) => part.text || "").join(""));
            onEvent?.({ event: "chat", payload: { state, ...payload } });
          }
        },
        idempotencyKey,
        onEvent,
      );
      await this.sendMessage(
        key,
        question,
        idempotencyKey,
        {
          ...stream,
          tool(data) {
            check();
            onTool?.(data);
            onEvent?.({ event: "session.tool", payload: { data } });
          },
          prompt(request) {
            void refresh();
            onInteraction?.(request);
          },
          promptExpire() {
            onEvent?.({ event: "chat", payload: { state: "promptExpire" } });
          },
          error(_, meta) {
            failure = companionProtocol.publicCode(meta);
          },
        },
        {
          signal,
          attachments: [{ nativeRef: attachment }],
          onAccepted() {
            if (signal.aborted) stop();
            else {
              onAccepted?.();
              void refresh();
            }
          },
        },
      );
      check();
      if (failure) throw safeError({ code: failure });
      if (reply === undefined) {
        failure = "COMPANION_VERIFY";
        throw safeError({ code: failure });
      }
    } finally {
      signal.removeEventListener("abort", stop);
      if (stopping) await stopping;
      // An uncertain receipt may still turn into a queued chat. Keep its
      // checked handle until expiry instead of breaking the pending send.
      if (failure !== "COMPANION_VERIFY") {
        const released = await this._call("companion.discard", { operationId }).catch(() => null);
        saved = released?.saved === true;
      }
      if (attachment && !checkOnly) await refresh();
    }
    return {
      text: reply,
      ...(saved
        ? { screenshotId: attachment.id }
        : saveScreenshots
          ? { screenshotMissing: true }
          : {}),
    };
  }

  async nativeExtensionRequest(method, params) {
    require("../agent-service/native-extension-protocol").validateParams(method, params);
    return this._call(method, params);
  }

  async connectorRequest(method, params = {}) {
    if (OFFICIAL_SKILL_METHODS.includes(method)) {
      try {
        validateOfficialSkillParams(method, params);
      } catch {
        throw safeError(null, "OFFICIAL_SKILL_INVALID_ARGUMENT");
      }
      return this._call(method, params);
    }
    if (LARK_CLI_METHODS.includes(method)) {
      try {
        validateLarkCliParams(method, params);
      } catch {
        throw safeError(null, "LARK_CLI_INVALID_ARGUMENT");
      }
      return this._call(method, params);
    }
    if (APPLE_DEVICE_METHODS.includes(method)) {
      try {
        validateAppleDeviceParams(method, params);
      } catch {
        throw safeError(null, "APPLE_DEVICE_INVALID_ARGUMENT");
      }
      return this._call(method, params);
    }
    if (!CONNECTOR_METHODS.includes(method)) throw safeError(null, "OPEN_CONNECTOR_RETIRED");
    try {
      validateConnectorParams(method, params);
    } catch {
      throw safeError(null, "CONNECTOR_REQUEST_INVALID");
    }
    // Native chat rows carry gateway keys; the Service looks up requests by session UUID.
    if (
      (method === "connector.mcp.requests.list" ||
        method.startsWith("connector.mcp.watch-connect.")) &&
      (!params.backendId || params.backendId === "shoggoth") &&
      params.sessionKey.startsWith("agent:")
    ) {
      const { agentId, sessionKey } = parseGatewaySessionKey(params.sessionKey);
      if (agentId !== params.agentId) throw safeError(null, "MCP_REQUEST_ACCESS_DENIED");
      return this._call(method, { ...params, sessionKey });
    }
    return this._call(method, params);
  }

  async getPluginExternalCalls({
    backendId = null,
    agentId = null,
    sessionId = null,
    toolCallId = null,
    cursor = null,
    limit = 10,
  } = {}) {
    if (backendId !== null && !["openclaw", "hermes"].includes(backendId)) {
      throw safeError(null, "INVALID_PARAMS");
    }
    if (
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 20 ||
      (cursor !== null &&
        (!exactObject(cursor, ["createdAt", "callId"]) ||
          !Number.isSafeInteger(cursor.createdAt) ||
          cursor.createdAt < 0 ||
          typeof cursor.callId !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(cursor.callId)))
    ) {
      throw safeError(null, "INVALID_PARAMS");
    }
    const scoped = agentId !== null || sessionId !== null || toolCallId !== null;
    const opaque = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
    if (
      scoped &&
      (backendId === null ||
        ![agentId, sessionId, toolCallId].every(
          (value) => typeof value === "string" && opaque.test(value),
        ) ||
        Buffer.byteLength(agentId, "utf8") > 128 ||
        Buffer.byteLength(sessionId, "utf8") > 256 ||
        Buffer.byteLength(toolCallId, "utf8") > 256)
    )
      throw safeError(null, "INVALID_PARAMS");
    return this._call("plugins.external.calls.list", {
      backendId,
      agentId,
      sessionId,
      toolCallId,
      cursor,
      limit,
    });
  }

  async _nativeSkills(profile) {
    const items = [];
    let cursor = 0;
    let registryRevision = null;
    let registryVersion = null;
    let profileRevision = null;
    for (let pageIndex = 0; pageIndex < this.maxPages; pageIndex += 1) {
      const result = await this._call("harness.skills.list", {
        profileId: profile.id,
        cursor,
        limit: MAX_PAGE_LIMIT,
      });
      if (
        registryRevision !== null &&
        (registryRevision !== result.registryRevision ||
          registryVersion !== result.registryVersion ||
          profileRevision !== result.profileRevision)
      ) {
        throw safeError(null, "HARNESS_REVISION_CONFLICT");
      }
      registryRevision = result.registryRevision;
      registryVersion = result.registryVersion;
      profileRevision = result.profileRevision;
      items.push(...result.items);
      if (!result.hasMore) return { items, registryRevision, registryVersion, profileRevision };
      if (result.nextCursor <= cursor) throw safeError(null, "INCOMPLETE_RESPONSE");
      cursor = result.nextCursor;
    }
    throw safeError(null, "INCOMPLETE_RESPONSE");
  }

  async _learning(method, agentId, input = {}) {
    if (!learningProtocol.object(input) || Object.hasOwn(input, "profileId"))
      learningProtocol.fail();
    const profile = this._profileForSkills({ agentId });
    const params = learningProtocol.validateParams(method, { ...input, profileId: profile.id });
    return this._call(method, params);
  }
  async getSelfImprovement(agentId) {
    return this._learning("learning.status", agentId);
  }
  async configureSelfImprovement(agentId, input) {
    return this._learning("learning.configure", agentId, input);
  }
  async requestSelfImprovement(agentId, input) {
    return this._learning("learning.request", agentId, input);
  }
  async getLearningHistory(agentId, input) {
    return this._learning("learning.history", agentId, input);
  }
  async readLearningProposal(agentId, input) {
    return this._learning("learning.proposal.read", agentId, input);
  }
  async getLearnedSkills(agentId, input) {
    return this._learning("learning.skills.list", agentId, input);
  }
  async readLearnedSkill(agentId, input) {
    return this._learning("learning.skills.read", agentId, input);
  }
  async changeLearnedSkill(agentId, input) {
    return this._learning("learning.skills.change", agentId, input);
  }
  async resolveLearningProposal(agentId, input) {
    return this._learning("learning.proposal.resolve", agentId, input);
  }

  async getSkills(options = {}) {
    const profile = this._profileForSkills(options);
    const value = await this._nativeSkills(profile);
    return value.items.map((skill) => ({
      name: skill.name,
      description: skill.description,
      enabled: skill.enabled,
      backendId: this.id,
      category: skill.source === "builtin" ? "Shoggoth built-in" : "Shoggoth native",
      emoji: "🧩",
      id: skill.id,
      version: skill.version,
      source: skill.source,
      globalEnabled: skill.globalEnabled,
      globalSettingRevision: skill.globalSettingRevision,
      contentHash: skill.contentHash,
      requiredTools: skill.requiredTools,
      requiredRuntimeCapabilities: skill.requiredRuntimeCapabilities,
      sourceCompatibility: skill.sourceCompatibility,
      eligible: skill.eligible,
      ineligibleReason: skill.ineligibleReason,
      profileId: profile.id,
      agentId: profile.agentId,
      registryRevision: value.registryRevision,
      registryVersion: value.registryVersion,
      profileRevision: value.profileRevision,
    }));
  }

  async getSkillsPage(options = {}) {
    if (!options.agentId) this._assertDomainReady();
    const profile = options.agentId ? this._profileForSkills(options) : null;
    const result = await this._call("harness.skills.query", {
      profileId: profile?.id ?? null,
      query: options.query ?? "",
      status: options.status ?? "",
      pageIndex: options.pageIndex ?? 0,
      limit: options.limit ?? 100,
      expectedRevision: options.expectedRevision ?? null,
    });
    const { items, ...page } = result;
    return { supported: true, ...page, skills: items };
  }

  async getDisabledStandaloneMcpPage(options = {}) {
    const profile = this._profileForSkills(options);
    return this._call("harness.mcp.list", {
      profileId: profile.id,
      cursor: options.cursor ?? 0,
      limit: options.limit ?? 20,
    });
  }

  async rebindStandaloneMcp(options = {}) {
    const profile = this._profileForSkills(options);
    return this._call("harness.mcp.rebind", {
      profileId: profile.id,
      id: options.id,
      expectedRevision: options.expectedRevision,
      command: options.command,
      cwd: options.cwd,
      args: options.args,
    });
  }

  async activateStandaloneMcp(options = {}) {
    const profile = this._profileForSkills(options);
    return this._call("harness.mcp.activate", {
      profileId: profile.id,
      id: options.id,
      expectedRevision: options.expectedRevision,
      activationToken: options.activationToken,
    });
  }

  _resolveNativeSkill(items, name, identity = {}) {
    const matches = items.filter(
      (item) =>
        item.name === name &&
        (!identity.id || identity.id === item.id) &&
        (!identity.source || identity.source === item.source) &&
        (!identity.version || identity.version === item.version),
    );
    if (matches.length > 1) throw safeError(null, "SKILL_IDENTITY_AMBIGUOUS");
    if (matches.length === 0) throw safeError(null, "SKILL_NOT_FOUND");
    return matches[0];
  }

  async updateSkill(name, patch, options = {}) {
    const profile = this._profileForSkills({ agentId: options.agentId || patch.agentId });
    if (typeof patch.enabled !== "boolean") throw safeError(null, "INVALID_PARAMS");
    const current = await this._nativeSkills(profile);
    const skill = this._resolveNativeSkill(current.items, name, patch);
    const global = skill.source === "user" || skill.globalSettingRevision !== undefined;
    const result = await this._call(
      global ? "harness.skills.global.set" : "harness.skills.enable",
      {
        profileId: profile.id,
        skillId: skill.id,
        source: skill.source,
        version: skill.version,
        enabled: patch.enabled,
        expectedRevision:
          patch.expectedRevision ??
          skill.globalSettingRevision ??
          (global ? current.registryVersion : current.profileRevision),
      },
    );
    return {
      ...skill,
      ...result.skill,
      backendId: this.id,
      profileRevision: global ? current.profileRevision : result.profileRevision,
      registryVersion: global ? result.registryRevision : current.registryVersion,
    };
  }

  async installSkill(sourcePath, options = {}) {
    const profile = this._profileForSkills(options);
    const current = await this._nativeSkills(profile);
    return this._call("harness.skills.install", {
      profileId: profile.id,
      sourcePath,
      operationId: options.operationId || `skill-install-${this.randomUUID()}`,
      expectedRevision: options.expectedRevision || current.registryVersion,
    });
  }

  async uninstallSkill(name, options = {}) {
    const profile = this._profileForSkills(options);
    const current = await this._nativeSkills(profile);
    const skill = this._resolveNativeSkill(current.items, name, options);
    if (skill.source !== "user") throw safeError(null, "SKILL_NOT_FOUND");
    return this._call("harness.skills.uninstall", {
      profileId: profile.id,
      skillId: skill.id,
      source: "user",
      version: skill.version,
      expectedRevision: options.expectedRevision || current.registryVersion,
    });
  }

  async previewSkill(name, options = {}) {
    const profile = this._profileForSkills(options);
    const current = await this._nativeSkills(profile);
    const skill = this._resolveNativeSkill(current.items, name, options);
    return this._call("harness.skills.preview", {
      profileId: profile.id,
      skillId: skill.id,
      source: skill.source,
      version: skill.version,
      cursor: 0,
      maxBytes: 32 * 1024,
    });
  }

  async getSkillUsage() {
    this._assertDomainReady();
    const skills = {};
    for (const profile of this._profilesByAgent.values()) {
      const result = await this._call("harness.skills.usage", { profileId: profile.id });
      for (const [name, counts] of Object.entries(result.skills)) {
        skills[name] ||= {};
        const count = counts[profile.id] || 0;
        if (count > 0) skills[name][profile.agentId] = count;
      }
    }
    return { supported: true, skills };
  }

  async getUsageSeries(range = "30d") {
    this._assertDomainReady();
    const params = { range: validateUsageRange(range), backendId: this.id };
    if (range !== "7d") return this._call("usage.series", params);
    try {
      return await this._call("usage.series", { ...params, dailyCostCoverage: true });
    } catch (error) {
      if (error?.code !== "INVALID_PARAMS") throw error;
      // Older Services return only the weekly count. Registry marks the trend incomplete.
      return this._call("usage.series", params);
    }
  }

  async getUsageBreakdown(range = "30d") {
    this._assertDomainReady();
    return this._call("usage.breakdown", { range: validateUsageRange(range), backendId: this.id });
  }

  // Models come from runtime sign-in and custom endpoints only; the generic
  // catalog editor stays unavailable without presenting itself as read-only.
  async getModelChangeCapabilities() {
    return { ...(await super.getModelChangeCapabilities()), providerManagedCatalog: true };
  }

  async getModelCatalogSources({ fresh = true } = {}) {
    // The revision API must await discovery and propagate failures. getModels is
    // the legacy best-effort path and may return an older cache immediately.
    const models = fresh ? await this._refreshModels() : await this.getModels();
    return {
      models: models.map((row) => ({ ...row })),
      config: [],
      runtime: models.map((row) => ({ ...row })),
    };
  }

  getSessionRows() {
    if (this._state !== "started") {
      const preview = this._ensureColdPreview();
      if (preview) return [...preview.rows];
    }
    return [...this._rows];
  }

  getSessionRowsSnapshot() {
    if (this._state === "started" && this.now() - this._codexDesktopRefreshedAt >= 5_000) {
      void this._refreshCodexDesktopSessions({
        recentOnly: this.now() < this._codexDesktopReconcileAt,
      });
    }
    return { rows: this.getSessionRows(), complete: this._complete };
  }

  getChatCapabilities(agentId) {
    const profile = this._profilesByAgent.get(agentId);
    if (!profile) {
      return {
        attachments: {},
        slash: false,
        notReady: this.claimsAgentId(agentId),
      };
    }
    return this._chatCapabilitiesForProfile(profile);
  }

  _chatCapabilitiesForProfile(
    profile,
    features = this._runtimeProofFor(profile.runtimeAccountId)?.features,
  ) {
    if (!features && profile.runtime.startsWith("ext-"))
      features = require("../agent-service/runtime-capability-evidence").runtimeFeatureSupport(
        null,
      );
    const attachments = structuredClone(CHAT_ATTACHMENT_CAPABILITIES);
    if (features)
      for (const kind of Object.keys(attachments)) {
        if (!features.attachments.includes(kind)) delete attachments[kind];
      }
    return {
      attachments,
      ...(features ? { runtimeFeatures: structuredClone(features) } : {}),
      maxPromptBytes: CHAT_MAX_PROMPT_BYTES,
      backgroundTasks: true,
      backgroundChat:
        require("../agent-service/background-task-protocol").BACKGROUND_TASK_RUNTIMES.has(
          profile.runtime,
        ) && require("../runtime-availability").isRuntimeAvailable(profile.runtime),
      prewarm: true,
      maxAttachmentBytes: 50 * 1024 * 1024,
      maxAttachments: 8,
      slash: this._activeMemoryCommands || NATIVE_SLASH_RUNTIMES.has(profile.runtime),
      steer: features ? features.steer === "supported" : NATIVE_STEER_RUNTIMES.has(profile.runtime),
      modelProvider:
        profile.runtime === "codex" ? profile.providerRef || profile.runtime : profile.runtime,
      modelScope: profile.id,
      permissions: {
        scope: "session",
        apply: "next-turn",
        defaultMode: initialRuntimePermissionMode(profile.runtime || "codex") || "request-approval",
        options: runtimePermissionModeOptions(profile.runtime || "codex"),
      },
    };
  }

  async listSlashCommands(agentId, key) {
    const profile = this._profilesByAgent.get(agentId);
    if (!profile) {
      return { supported: false, reason: "unsupported", commands: [] };
    }
    if (typeof key !== "string" || key.length === 0) {
      return { supported: false, reason: "session-required", commands: [] };
    }
    const target = this._sessionTarget(key);
    if (target.profile.id !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    if (
      !this._activeMemoryCommands &&
      !NATIVE_SLASH_RUNTIMES.has(this._profileForSession(profile, target.session).runtime)
    ) {
      return { supported: false, reason: "unsupported", commands: [] };
    }
    return this._call("chat.command.list", { sessionKey: target.sessionKey });
  }

  async execSlash(agentId, key, text) {
    const profile = this._profilesByAgent.get(agentId);
    if (!profile) {
      throw safeError(null, "RUNTIME_CAPABILITY_UNSUPPORTED");
    }
    const target = this._sessionTarget(key);
    if (
      target.profile.id !== profile.id ||
      !safeString(text, MAX_ITEM_BYTES) ||
      !text.trimStart().startsWith("/")
    ) {
      throw safeError(null, "INVALID_PARAMS");
    }
    if (this._activeMemoryCommands && activeMemoryCommand.isCommand(text)) {
      try {
        const params = activeMemoryCommand.validateParams({ sessionKey: target.sessionKey, text });
        const result = await this._call(activeMemoryCommand.METHOD, params);
        if (result.configUpdate) {
          if (!this.getNativeMemoryConfig || !this.updateNativeMemoryConfig)
            activeMemoryCommand.fail("MEMORY_COMMAND_CONFIG_REQUIRED");
          const update = activeMemoryCommand.validateConfigUpdate(
            result.configUpdate,
            params,
            this.getNativeMemoryConfig(),
          );
          const applied = validateNativeMemoryConfigProjection(
            await this.updateNativeMemoryConfig(update),
          );
          if (
            JSON.stringify(applied) !==
            JSON.stringify({ revision: update.expectedRevision + 1, config: update.config })
          ) {
            throw safeError(null, "NATIVE_MEMORY_CONFIG_CONFLICT");
          }
        }
        return { kind: "output", text: result.text, warning: null };
      } catch (error) {
        throw safeError(error, "MEMORY_COMMAND_UNAVAILABLE");
      }
    }
    if (!NATIVE_SLASH_RUNTIMES.has(this._profileForSession(profile, target.session).runtime)) {
      throw safeError(null, "RUNTIME_CAPABILITY_UNSUPPORTED");
    }
    await this._assertSessionRuntimeEnabled(target);
    return this._call("chat.command.exec", { sessionKey: target.sessionKey, text });
  }

  async getConnectorSelectionReadiness() {
    return false;
  }

  _sessionTarget(key) {
    const parsed = parseGatewaySessionKey(key);
    const profile = this._profilesByAgent.get(parsed.agentId);
    const session = this._sessionsByKey.get(parsed.sessionKey);
    if (!profile || !session || session.profileId !== profile.id) {
      throw safeError(null, "CHAT_SESSION_INVALID");
    }
    return { ...parsed, profile, session };
  }

  _backgroundTarget(key) {
    const group = require("../agent-service/background-task-rpc").groupSideChatTarget(key);
    if (!group) return this._sessionTarget(key);
    const profile = this._profilesByAgent.get(group.agentId);
    if (!profile) throw safeError(null, "CHAT_SESSION_INVALID");
    return { agentId: group.agentId, profile, sessionKey: key };
  }

  async listBackgroundTasks(sessionKey) {
    const target = this._backgroundTarget(sessionKey);
    try {
      const result = await this._call("background.task.list", { sessionKey: target.sessionKey });
      return { supported: true, tasks: result.tasks };
    } catch (error) {
      throw safeError(error, "BACKGROUND_TASK_UNAVAILABLE");
    }
  }

  async startBackgroundChat(sessionKey, input) {
    const target = this._backgroundTarget(sessionKey);
    try {
      return await this._call("background.chat.start", { ...input, sessionKey: target.sessionKey });
    } catch (error) {
      throw safeError(error, "BACKGROUND_TASK_UNAVAILABLE");
    }
  }

  async listBackgroundTaskApprovals() {
    const { approvals } = await this._call("background.task.approvals", {});
    return approvals.flatMap(({ profileId, sessionKey, taskId }) => {
      const profile = this._profilesById.get(profileId);
      const group = require("../agent-service/background-task-rpc").groupSideChatTarget(sessionKey);
      if (group) return profile?.agentId === group.agentId ? [{ sessionKey, taskId }] : [];
      const session = this._sessionsByKey.get(sessionKey);
      return profile && session?.profileId === profileId
        ? [{ sessionKey: gatewaySessionKey(profile.agentId, sessionKey), taskId }]
        : [];
    });
  }

  async getBackgroundTask(sessionKey, taskId) {
    const target = this._backgroundTarget(sessionKey);
    try {
      const result = await this._call("background.task.get", {
        sessionKey: target.sessionKey,
        taskId,
      });
      const pending = result.interaction;
      const interaction = pending && {
        ...pending,
        payload: normalizeInteractiveRequestV1({
          runId: pending.runId,
          eventType: pending.type,
          payload: pending.payload,
          expiresAt: pending.payload.expiresAt,
        }),
      };
      // Local file paths are for the Agent's own context; the UI opens files by URL.
      return {
        ...result,
        interaction,
        files: result.files.map(({ path: _path, ...file }) => file),
      };
    } catch (error) {
      throw safeError(error, "BACKGROUND_TASK_UNAVAILABLE");
    }
  }

  async getBackgroundTaskChatPage(sourceKey, taskId, options = {}) {
    const { historyError, historyPage, historySource } = require("./chat-history-page");
    const { visibleBackgroundInstruction } = require("../agent-service/background-task-protocol");
    const resolveTarget = async () => {
      const source = this._backgroundTarget(sourceKey);
      const { session, brief } = await this._call("background.task.session", {
        sessionKey: source.sessionKey,
        taskId,
      });
      if (!session) return null;
      if (session.profileId !== source.profile.id)
        throw safeError(null, "BACKGROUND_TASK_NOT_FOUND");
      return {
        profile: source.profile,
        agentId: source.agentId,
        sessionKey: session.sessionKey,
        session,
        brief,
      };
    };
    const target = await resolveTarget();
    const viewKey = `background-task:${sourceKey}:${taskId}`;
    if (!target) {
      if (options.cursor != null) throw historyError();
      return {
        payload: historyPage([], false, null, historySource(this.id, viewKey)),
        observer: null,
      };
    }
    const confirmTarget = async () => {
      const current = await resolveTarget();
      if (
        !current ||
        current.sessionKey !== target.sessionKey ||
        current.session.runtimeBindingId !== target.session.runtimeBindingId
      )
        throw historyError();
      return current;
    };
    const project = (messages) =>
      projectNativeHistory(messages, false).map((message) =>
        message.role === "user"
          ? {
              ...message,
              content: message.content.map((part) =>
                part.type === "text"
                  ? { ...part, text: visibleBackgroundInstruction(part.text) }
                  : part,
              ),
            }
          : message,
      );
    const payload = await this._getHistoryPageForTarget(
      viewKey,
      options,
      target,
      confirmTarget,
      project,
    );
    return {
      payload: { ...payload, brief: target.brief },
      observer: {
        watchSession: async (_key, hooks, watchOptions) => {
          const current = await confirmTarget();
          return this._watchSessionTarget(viewKey, current, hooks, {
            ...watchOptions,
            resolveTarget: confirmTarget,
          });
        },
      },
    };
  }

  async controlBackgroundTask(sessionKey, taskId, input) {
    const target = this._backgroundTarget(sessionKey);
    const base = { sessionKey: target.sessionKey, taskId, operationId: input?.operationId };
    let method, params;
    if (input?.action === "send") {
      method = "background.task.send";
      params = { ...base, message: input.message };
    } else if (input?.action === "cancel") {
      method = "background.task.cancel";
      params = base;
    } else if (input?.action === "approval" || input?.action === "input") {
      const { interaction } = await this.getBackgroundTask(sessionKey, taskId);
      const request = interaction?.payload;
      if (!request || request.requestId !== input.requestId)
        throw safeError(null, "BACKGROUND_TASK_NOT_FOUND");
      const response = validateInteractiveResponseV1(
        request,
        input.action === "approval"
          ? { choice: input.choice }
          : { action: input.inputAction, answers: input.answers },
      );
      method = "background.task.respond";
      params = { ...base, requestId: request.requestId };
      if (request.kind === "runtime_approval")
        Object.assign(params, { kind: "approval", choice: response.choice });
      else if (request.kind === "mcp_permission")
        Object.assign(params, {
          kind: "input",
          action: response.choice === "once" ? "submit" : "cancel",
          answers: {},
        });
      else
        Object.assign(params, {
          kind: "input",
          action: response.action,
          answers: response.answers,
        });
    } else throw safeError(null, "INVALID_PARAMS");
    try {
      return await this._call(method, params);
    } catch (error) {
      throw safeError(error, "BACKGROUND_TASK_UNAVAILABLE");
    }
  }

  _assertRunBinding(target, run) {
    const matchesSource =
      run?.source === "chat"
        ? run.sourceId === target.sessionKey
        : run?.source === "cron"
          ? target.session?.cronJobId === run.sourceId &&
            target.session.cronRunIds?.includes(run.id) &&
            target.session.workspace === run.workspace
          : run?.source === "inspiration" &&
            target.session?.inspirationId === run.sourceId &&
            target.session.workspace === run.workspace;
    if (!run || !matchesSource || run.profileId !== target.profile.id) {
      throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    }
    return run;
  }

  _clearSessionRuntime(sessionKey, runId = null) {
    const active = this._activeBySession.get(sessionKey);
    if (runId === null || active?.runId === runId) this._activeBySession.delete(sessionKey);
    const accepted = this._acceptedChatOperations.get(sessionKey);
    if (runId === null || accepted?.runId === runId)
      this._acceptedChatOperations.delete(sessionKey);
    for (const [requestId, record] of this._promptByRequest) {
      if (record.sessionKey === sessionKey && (runId === null || record.runId === runId)) {
        this._promptByRequest.delete(requestId);
      }
    }
  }

  _invokeHook(hooks, name, ...args) {
    try {
      hooks?.[name]?.(...args);
    } catch {
      /* consumer failure must not alter transport */
    }
  }

  async _call(method, params, options = {}) {
    // Bumped before and after, so a menu read that overlaps the write never
    // keeps a catalog loaded before the write settled.
    const catalogMutation = RUNTIME_MODEL_CATALOG_MUTATION.test(method);
    if (catalogMutation) this._runtimeModelsEpoch += 1;
    // Start cycles re-apply the same configuration; only a write after start
    // (a user change) retires the catalogs persisted by earlier launches.
    if (catalogMutation && this._state === "started") this._dropPersistedRuntimeModels();
    let token;
    try {
      let timeoutMs = ENCRYPTED_MUTATION_METHODS.has(method)
        ? ENCRYPTED_MUTATION_TIMEOUT_MS
        : SERVICE_TIMEOUT_MS;
      // Follow-up detail verifies the thread. Desktop confirmation also waits for the single submission and receipt.
      if (["followUp.detail", "followUp.prepareGrant", "followUp.setGrant"].includes(method))
        timeoutMs = 45_000;
      if (method === "nativeExtension.test" || method === "nativeExtension.context")
        timeoutMs = 10_000;
      if (method === "companion.prepare") timeoutMs = 125_000;
      if (method === dashboardDesign.METHOD) timeoutMs = dashboardDesign.TIMEOUT + 15_000;
      if (method === "companion.resolve") timeoutMs = 30_000;
      if (method === "companion.execute" || method === "companion.lookup") timeoutMs = 50_000;
      if (method === "followUp.approve" || method === "followUp.reconcile") timeoutMs = 95_000;
      // OAuth startup performs remote discovery and client registration before returning its browser URL.
      if (CONNECTOR_METHODS.includes(method))
        timeoutMs =
          /(?:verify|add|import|credentials.update|rebind|update|signin.start|watch-connect.start)$/.test(
            method,
          )
            ? 125_000
            : SERVICE_TIMEOUT_MS;
      // Discovery/registration can perform several sequential network requests.
      if (method === "connector.mcp.signin.start") timeoutMs = 10 * 60_000;
      // Registry fetches have their own 15-second deadline; IPC must allow that request to settle.
      if (method === "connector.mcp.registry.list") timeoutMs = MCP_REGISTRY_TIMEOUT_MS;
      if (
        method === "connector.mcp.approvals.resolve" &&
        params?.requestId?.startsWith("deferred-")
      )
        timeoutMs = 50_000;
      if (LARK_CLI_METHODS.includes(method))
        timeoutMs =
          method === "connector.lark.install"
            ? 90 * 60 * 1000 + 10_000
            : method === "connector.lark.setup.status"
              ? 130_000
              : 30_000;
      if (OFFICIAL_SKILL_METHODS.includes(method))
        timeoutMs =
          method === "connector.official.install"
            ? 90 * 60 * 1000 + 10_000
            : method === "connector.official.account"
              ? 135_000
              : 30_000;
      if (APPLE_DEVICE_METHODS.includes(method))
        timeoutMs = method === "connector.apple.connect" ? null : 40_000;
      if (RUNTIME_COMMAND_METHODS.has(method)) timeoutMs = RUNTIME_COMMAND_TIMEOUT_MS;
      if (method === "proactive.runtime.verify") timeoutMs = PROACTIVE_VERIFY_TIMEOUT_MS;
      if (method === "watch.test") timeoutMs = 12_000;
      if (method.startsWith("page.")) timeoutMs = method === "page.source.read" ? 20_000 : 15_000;
      if (method.startsWith("web.credentials.")) timeoutMs = ENCRYPTED_MUTATION_TIMEOUT_MS;
      if (SESSION_RUNTIME_METHODS.includes(method)) timeoutMs = 12_000;
      // Starting Codex's sign-in spawns its app-server; a cancel waits for the host to stop.
      if (method === "runtime.account.login.start") timeoutMs = 30_000;
      if (method === "runtime.account.login.cancel") timeoutMs = 20_000;
      if (method === "runtime.account.quota.read") timeoutMs = 30_000;
      if (method === cliVersionProtocol.READ) timeoutMs = 60_000;
      if (method === cliVersionProtocol.UPDATE) timeoutMs = 15 * 60_000;
      if (method === SYSTEM_CLI_DISCOVERY_METHOD) timeoutMs = this.serviceStatusTimeoutMs;
      // A provider sign-in may first start the runtime's own server.
      if (
        [
          "runtime.account.login.options",
          "runtime.account.login.provider.start",
          "runtime.account.login.apikey",
        ].includes(method)
      )
        timeoutMs = 30_000;
      if (method === "runtime.account.login.submit") timeoutMs = 60_000;
      // Discovery may start/authenticate a native CLI and query its catalog. The
      // ordinary 5-second control budget is shorter than the runtime's own deadline.
      if (
        method.startsWith("codex.automation.") &&
        ![
          "codex.automation.source",
          "codex.automation.owner",
          "codex.automation.list",
          "codex.automation.get",
        ].includes(method)
      )
        timeoutMs = MODEL_CATALOG_TIMEOUT_MS;
      if (method.startsWith("codex.desktop.") && method !== "codex.desktop.sessions.list")
        timeoutMs = MODEL_CATALOG_TIMEOUT_MS;
      // Creating built-in Agents initializes each one like agent.create.
      if (method === "agent.builtin.ensure") timeoutMs = 60_000;
      if (
        method === "profile.auth.read" ||
        method === "profile.binding.auth.read" ||
        method === "profile.models.list" ||
        method === "profile.binding.models.list" ||
        method === "profile.capabilities.read" ||
        method === "profile.binding.capabilities.read" ||
        method === "chat.session.runtime.model.set" ||
        method === "agent.binding.setDefaultModel" ||
        method === "group.member.models" ||
        (method === "agent.create" && params.initialModel) ||
        (method === "group.members.model" && params.modelSelection !== null) ||
        (method === "followUp.command" && params.modelSelection) ||
        (method === "cron.job.create" && params.modelSelection) ||
        (method === "cron.job.update" && params.patch?.modelSelection)
      )
        timeoutMs = MODEL_CATALOG_TIMEOUT_MS;
      if (method === "inspiration.media.read" && params.preview === true) timeoutMs = 610_000;
      if (options.timeoutMs !== undefined) {
        if (
          method !== "service.status" ||
          !Number.isSafeInteger(options.timeoutMs) ||
          options.timeoutMs < 1 ||
          options.timeoutMs > DEFAULT_SERVICE_STATUS_TIMEOUT_MS
        ) {
          throw Object.assign(new TypeError("invalid service.status timeout"), {
            code: "SERVICE_UNAVAILABLE",
          });
        }
        timeoutMs = options.timeoutMs;
      }
      token = this.readToken(this.paths);
      if (typeof token !== "string" || token.length === 0 || token.length > 1024) {
        throw Object.assign(new Error("invalid token"), { code: "SERVICE_UNAVAILABLE" });
      }
      const value = await this.requestService(
        this.paths,
        {
          id: this.randomUUID(),
          token,
          version: SERVICE_PROTOCOL_VERSION,
          method,
          params,
        },
        {
          timeoutMs,
          ...((companionProtocol.METHODS.has(method) || method === dashboardDesign.METHOD) &&
          options.signal
            ? { signal: options.signal }
            : {}),
        },
      );
      return validateServiceResult(method, value, params);
    } catch (error) {
      if (method === "followUp.capabilities") {
        const protocol = require("../agent-service/follow-up-protocol");
        if (protocol.unsupportedCapabilitiesError(error)) return protocol.disabledCapabilities();
      }
      // Let the original request settle before optional support-file I/O.
      setImmediate(() => recordServiceRequestTimeout({ paths: this.paths, method, error }));
      throw safeError(error);
    } finally {
      token = null;
      if (catalogMutation) this._runtimeModelsEpoch += 1;
    }
  }

  async _page(method, params, field, options = {}) {
    const newestFirst = options.newestFirst === true;
    const maxBytes =
      Number.isSafeInteger(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : Infinity;
    const maxItems =
      Number.isSafeInteger(options.maxItems) && options.maxItems > 0 ? options.maxItems : Infinity;
    const values = [];
    const seenCursors = new Set();
    let accumulatedBytes = 0;
    let cursor = null;
    const pageLimit = ["chat.history", "codex.desktop.history"].includes(method)
      ? (this.maxChatHistoryPages ?? this.maxPages)
      : this.maxPages;
    for (let pageIndex = 0; pageIndex < pageLimit; pageIndex += 1) {
      const result = await this._call(method, {
        ...params,
        cursor,
        limit: options.pageLimit ?? MAX_PAGE_LIMIT,
      });
      let pageItems = 0;
      for (const item of result[field]) {
        let itemBytes;
        try {
          itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8");
        } catch {
          throw safeError(null, "CHAT_RESPONSE_INVALID");
        }
        accumulatedBytes += itemBytes;
        pageItems += 1;
        if (accumulatedBytes > maxBytes || values.length + pageItems > maxItems) {
          throw safeError(
            null,
            method === "chat.history" ? "CHAT_HISTORY_TOO_LARGE" : "RESPONSE_TOO_LARGE",
          );
        }
      }
      if (newestFirst) values.unshift(...result[field]);
      else values.push(...result[field]);
      options.onPage?.(result);
      if (!result.hasMore) return values;
      if (
        result.nextCursor === null ||
        result.nextCursor === cursor ||
        seenCursors.has(result.nextCursor)
      ) {
        throw safeError(null, "CURSOR_NOT_ADVANCING");
      }
      seenCursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw safeError(null, "PAGE_LIMIT_EXCEEDED");
  }

  _assertDomainReady() {
    if (this._state !== "started") throw safeError(null, "BACKEND_NOT_READY");
  }

  _assertDomainAggregate(values, currentBytes = 0, currentItems = 0) {
    let bytes = currentBytes;
    let items = currentItems;
    for (const value of values) {
      bytes += encodedBytes(value);
      items += 1;
      if (bytes > MAX_DOMAIN_AGGREGATE_BYTES || items > MAX_DOMAIN_AGGREGATE_ITEMS) {
        throw safeError(null, "RESPONSE_TOO_LARGE");
      }
    }
    return { bytes, items };
  }

  async _domainPage(method, params, field, options = {}) {
    this._assertDomainReady();
    return this._page(method, params, field, {
      maxBytes: options.maxBytes || MAX_DOMAIN_AGGREGATE_BYTES,
      maxItems: options.maxItems || MAX_DOMAIN_AGGREGATE_ITEMS,
      newestFirst: options.newestFirst === true,
    });
  }

  async _readDomainContent(method, params, expectedMeta = null) {
    this._assertDomainReady();
    const chunks = [];
    const cursors = new Set();
    let cursor = null;
    let totalBytes = null;
    let sha256 = null;
    let offsetBytes = 0;
    for (let pageIndex = 0; pageIndex < this.maxPages; pageIndex += 1) {
      const result = await this._call(method, {
        ...params,
        cursor,
        maxBytes: MAX_CONTENT_READ_BYTES,
      });
      if (result.offsetBytes !== offsetBytes) throw safeError(null, "CONTENT_CURSOR_INVALID");
      if (totalBytes === null) {
        totalBytes = result.totalBytes;
        sha256 = result.sha256;
        if (totalBytes > MAX_DOMAIN_CONTENT_BYTES) throw safeError(null, "CONTENT_TOO_LARGE");
        if (
          expectedMeta &&
          (expectedMeta.byteLength !== totalBytes || expectedMeta.sha256 !== sha256)
        ) {
          throw safeError(null, "RESOURCE_CHANGED");
        }
      } else if (result.totalBytes !== totalBytes || result.sha256 !== sha256) {
        throw safeError(null, "RESOURCE_CHANGED");
      }
      chunks.push(result.text);
      offsetBytes += Buffer.byteLength(result.text, "utf8");
      if (offsetBytes > totalBytes || offsetBytes > MAX_DOMAIN_CONTENT_BYTES) {
        throw safeError(null, "CONTENT_TOO_LARGE");
      }
      if (!result.hasMore) {
        if (offsetBytes !== totalBytes) throw safeError(null, "CONTENT_CURSOR_INVALID");
        const content = chunks.join("");
        if (crypto.createHash("sha256").update(content, "utf8").digest("hex") !== sha256) {
          throw safeError(null, "RESOURCE_CHANGED");
        }
        return content;
      }
      if (
        result.nextCursor === null ||
        result.nextCursor === cursor ||
        cursors.has(result.nextCursor)
      ) {
        throw safeError(null, "CURSOR_NOT_ADVANCING");
      }
      cursors.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw safeError(null, "PAGE_LIMIT_EXCEEDED");
  }

  _stopServiceEventPolling({ resetCursor = true } = {}) {
    if (this._serviceEventPollTimer) {
      clearTimeout(this._serviceEventPollTimer);
      this._serviceEventPollTimer = null;
    }
    this._serviceEventPollGeneration = null;
    if (resetCursor) this._serviceEventCursor = 0;
  }

  _scheduleServiceEventPoll(generation, delayMs) {
    if (
      generation !== this._generation ||
      this._state !== "started" ||
      this._sessionActivityNotifier === null ||
      this._serviceEventPollTimer
    )
      return;
    this._serviceEventPollGeneration = generation;
    this._serviceEventPollTimer = setTimeout(() => {
      this._serviceEventPollTimer = null;
      void this._pollServiceEvents(generation);
    }, delayMs);
    if (typeof this._serviceEventPollTimer.unref === "function") {
      this._serviceEventPollTimer.unref();
    }
  }

  async _syncFederationTargetSession(payload, generation, options = {}) {
    let profile = this._profilesById.get(payload.profileId);
    if (!profile) {
      await this._refreshManagedProfiles();
      profile = this._profilesById.get(payload.profileId);
    }
    if (generation !== this._generation || this._state !== "started") return null;
    // Every native facade consumes the same Service event stream. Activity for
    // another facade is normal topology, not a retryable failure: skip it while
    // still advancing this facade's cursor so later events cannot be head-of-line
    // blocked behind an unrelated profile.
    if (!profile) return null;
    const target = {
      profile,
      sessionKey: gatewaySessionKey(profile.agentId, payload.sessionKey),
      liveSession: false,
    };
    const sessions = await this._page(
      "chat.session.list",
      {
        profileId: profile.id,
        includeArchived: false,
      },
      "sessions",
      {
        maxBytes: MAX_HISTORY_BYTES,
        maxItems: MAX_HISTORY_ITEMS,
      },
    );
    if (generation !== this._generation || this._state !== "started") return null;
    if (
      options.expectedSession &&
      this._sessionsByKey.get(payload.sessionKey) !== options.expectedSession
    )
      return null;
    if (sessions.some((value) => value.profileId !== profile.id)) {
      throw safeError(null, "CHAT_RESPONSE_INVALID");
    }
    const session = sessions.find((value) => value.sessionKey === payload.sessionKey);
    // A deleted/archived target makes its historical observer event an orphan.
    // Requested cards require a live row. Cleanup can still use the immutable
    // profile/session identity so Proxy does not replay a card forever.
    if (!session) return options.allowMissingSession === true ? target : null;
    this._upsertSession(profile, session);
    return { ...target, liveSession: true };
  }

  async _federationInteractionSnapshot(run) {
    for (const streamId of RUN_RECONCILE_STREAM_IDS) {
      const result = await this._call("run.subscribe", {
        runId: run.id,
        streamId,
        afterSeq: 0,
        limit: MAX_PAGE_LIMIT,
      });
      if (result.runId !== run.id) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      // A fixed stream id can theoretically equal the real one. The second id
      // cannot equal that same stream, so it deterministically forces an
      // authoritative reset snapshot without consuming the run event history.
      if (result.gap === null) continue;
      const current = runFromSnapshot(result.snapshot, run.id);
      if (!current) throw safeError(null, "CHAT_RESPONSE_INVALID");
      if (
        !["chat", "inspiration", "cron", "watch"].includes(current.source) ||
        current.source !== run.source ||
        current.profileId !== run.profileId ||
        current.sourceId !== run.sourceId ||
        current.idempotencyKey !== run.idempotencyKey ||
        (current.source === "chat" &&
          !NATIVE_FEDERATION_CHAT_RUN_PATTERN.test(current.idempotencyKey))
      ) {
        throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      }
      if (
        !["waiting_approval", "waiting_input"].includes(current.status) ||
        !safeString(current.waitingRequestId, 128)
      )
        return null;
      const eventType = current.status === "waiting_approval" ? "approval" : "prompt";
      const request = interactionFromSnapshot(
        result.snapshot,
        current.id,
        current.waitingRequestId,
        eventType,
      );
      if (!request) return null;
      return {
        run: current,
        eventType,
        request,
        payload: structuredClone(result.snapshot.interaction.payload),
      };
    }
    throw safeError(null, "CHAT_RESPONSE_INVALID");
  }

  async _reconcileFederationInteractions(generation) {
    const pendingRuns = [];
    let aggregate = { bytes: 0, items: 0 };
    const queries = [];
    for (const profile of this._profilesById.values()) {
      queries.push({ profile, status: "waiting_approval" }, { profile, status: "waiting_input" });
    }
    const batches = await mapBounded(
      queries,
      MAX_PROFILE_SESSION_CONCURRENCY,
      async ({ profile, status }) => {
        const scoped = await this._page(
          "run.list",
          {
            profileId: profile.id,
            sessionKey: null,
            status,
          },
          "runs",
          {
            maxBytes: MAX_DOMAIN_AGGREGATE_BYTES,
            maxItems: MAX_DOMAIN_AGGREGATE_ITEMS,
          },
        );
        if (scoped.some((run) => run.profileId !== profile.id || run.status !== status)) {
          throw safeError(null, "CHAT_RESPONSE_INVALID");
        }
        return scoped;
      },
    );
    for (const scoped of batches) {
      aggregate = this._assertDomainAggregate(scoped, aggregate.bytes, aggregate.items);
      pendingRuns.push(
        ...scoped.filter(
          (run) =>
            ["inspiration", "cron", "watch"].includes(run.source) ||
            (run.source === "chat" && NATIVE_FEDERATION_CHAT_RUN_PATTERN.test(run.idempotencyKey)),
        ),
      );
    }

    const gathered = [];
    for (const run of pendingRuns) {
      let snapshot;
      try {
        snapshot = await this._federationInteractionSnapshot(run);
      } catch (error) {
        if (error?.code === "WORK_RUN_NOT_FOUND") continue;
        if (
          error?.code === "RUN_EVENT_SNAPSHOT_TOO_LARGE" &&
          run.status === "waiting_approval" &&
          safeString(run.waitingRequestId, 128)
        ) {
          const payload = {
            requestId: run.waitingRequestId,
            method: "redacted",
            kind: "permissions",
            reason: "审批详情无法安全完整显示，只能拒绝或取消",
            sessionApprovalAvailable: false,
            expiresAt: null,
            redacted: true,
          };
          snapshot = {
            run,
            eventType: "approval",
            request: normalizeInteractiveRequestV1({
              runId: run.id,
              eventType: "approval",
              payload,
              expiresAt: null,
            }),
            payload,
          };
        } else if (error?.code === "RUN_EVENT_SNAPSHOT_TOO_LARGE") {
          continue;
        } else {
          throw error;
        }
      }
      if (!snapshot) continue;
      let rawSessionKey = snapshot.run.sourceId;
      if (snapshot.run.source === "watch") {
        // A watch ID is not a session key. Use the current private owner after
        // reconnect, never the foreground conversation or a cached UI selection.
        const agentId = this._profilesById.get(snapshot.run.profileId)?.agentId;
        if (!agentId) continue;
        try {
          const { item } = await this._call("followUp.detail", {
            agentId,
            id: snapshot.run.sourceId,
          });
          if (
            item?.id !== snapshot.run.sourceId ||
            item.agentId !== agentId ||
            item.tracking?.action !== "agent_run" ||
            item.tracking.access !== "bound" ||
            ["paused", "completed", "canceled", "failed"].includes(item.state) ||
            !UUID_PATTERN.test(item.sessionKey)
          )
            continue;
          rawSessionKey = item.sessionKey;
        } catch (error) {
          if (
            ["WATCH_NOT_FOUND", "WATCH_SOURCE_DENIED", "WATCH_ACCESS_DENIED"].includes(error?.code)
          )
            continue;
          throw error;
        }
      }
      if (snapshot.run.source === "inspiration") {
        const result = await this._call("inspiration.executions", {
          id: snapshot.run.sourceId,
          cursor: null,
          limit: 1,
        });
        const execution = result.executions[0];
        if (
          !execution ||
          execution.runId !== snapshot.run.id ||
          execution.profileId !== snapshot.run.profileId ||
          execution.workspace !== snapshot.run.workspace ||
          execution.sessionKey === null
        ) {
          throw safeError(null, "INSPIRATION_BINDING_INVALID");
        }
        rawSessionKey = execution.sessionKey;
      }
      if (snapshot.run.source === "cron") {
        const sessions = await this._page(
          "chat.session.list",
          {
            profileId: snapshot.run.profileId,
            includeArchived: false,
          },
          "sessions",
          { maxBytes: MAX_HISTORY_BYTES, maxItems: MAX_HISTORY_ITEMS },
        );
        const session = sessions.find(
          (item) =>
            item.cronJobId === snapshot.run.sourceId &&
            item.cronRunIds?.includes(snapshot.run.id) &&
            item.workspace === snapshot.run.workspace,
        );
        if (!session) continue;
        rawSessionKey = session.sessionKey;
      }
      const target = await this._syncFederationTargetSession(
        {
          profileId: snapshot.run.profileId,
          sessionKey: rawSessionKey,
        },
        generation,
      );
      if (generation !== this._generation || this._state !== "started") return false;
      if (!target) continue;
      if (
        snapshot.run.source === "watch" &&
        this._sessionsByKey.get(rawSessionKey)?.workspace !== snapshot.run.workspace
      )
        continue;
      gathered.push({
        runId: snapshot.run.id,
        ...(snapshot.run.source === "watch" && { watchId: snapshot.run.sourceId }),
        profileId: snapshot.run.profileId,
        rawSessionKey,
        sessionKey: target.sessionKey,
        eventType: snapshot.eventType,
        requestId: snapshot.run.waitingRequestId,
        payload: snapshot.payload,
        request: snapshot.request,
      });
    }
    if (generation !== this._generation || this._state !== "started") return false;

    // Only bridge-owned prompt state is replaced. Ordinary prompts observed by
    // an open chat watcher share these maps and must survive Service-event repair.
    for (const [requestId, record] of this._promptByRequest) {
      if (record.federation !== true) continue;
      this._promptByRequest.delete(requestId);
      const active = this._activeBySession.get(record.sessionKey);
      if (active?.runId === record.runId && active.requestId === requestId) {
        this._activeBySession.delete(record.sessionKey);
      }
    }
    try {
      this._sessionActivityNotifier?.({ kind: "federation.chat.interaction.reset" });
    } catch {
      // Registry/UI listeners are observers and cannot invalidate durable state.
    }
    for (const item of gathered) {
      const record = this._rememberPrompt(
        item.rawSessionKey,
        item.runId,
        item.payload,
        item.eventType === "approval" ? "approval" : "input",
        item.request,
        item.watchId,
      );
      if (!record) continue;
      record.federation = true;
      record.federationProfileId = item.profileId;
      try {
        this._sessionActivityNotifier?.({
          kind: "federation.chat.interaction",
          runId: item.runId,
          ...(item.watchId && { watchId: item.watchId }),
          sessionKey: item.sessionKey,
          interaction: {
            phase: "requested",
            eventType: item.eventType,
            requestId: item.requestId,
            payload: structuredClone(item.payload),
          },
        });
      } catch {
        // Registry/UI listeners are observers and cannot invalidate durable state.
      }
    }
    return true;
  }

  async _applyFederationTerminalActivity(payload, generation) {
    const target = await this._syncFederationTargetSession(payload, generation, {
      allowMissingSession: true,
    });
    if (!target || generation !== this._generation || this._state !== "started") return;
    this._clearSessionRuntime(payload.sessionKey, payload.runId);
    try {
      if (!target.liveSession) {
        this._sessionActivityNotifier?.({
          kind: "federation.chat.interaction.clear",
          runId: payload.runId,
          sessionKey: target.sessionKey,
        });
        return;
      }
      this._sessionActivityNotifier?.({
        kind: "federation.chat.terminal",
        runId: payload.runId,
        sessionKey: target.sessionKey,
        status: payload.status,
        result: payload.result,
        errorCode: payload.errorCode,
        finishedAt: payload.finishedAt,
        ...(payload.outputDisposition ? { outputDisposition: payload.outputDisposition } : {}),
        ...(this._sessionsByKey.get(payload.sessionKey)?.cronJobId
          ? { notificationCategory: "cron" }
          : this._sessionsByKey.get(payload.sessionKey)?.inspirationId
            ? { notificationCategory: "inspiration" }
            : {}),
      });
    } catch {
      // Registry/UI listeners are observers and cannot invalidate durable state.
    }
  }

  async _applyFederationInteractionActivity(payload, generation) {
    const { interaction } = payload;
    const target = await this._syncFederationTargetSession(payload, generation, {
      allowMissingSession: interaction.phase === "resolved",
    });
    if (!target || generation !== this._generation || this._state !== "started") return;
    if (interaction.phase === "requested") {
      let request;
      try {
        request = normalizeInteractiveRequestV1({
          runId: payload.runId,
          eventType: interaction.eventType,
          payload: interaction.payload,
          expiresAt: interaction.payload.expiresAt ?? null,
        });
      } catch {
        // Malformed observer events are skipped without pinning the shared
        // Service cursor. Redacted approvals normalize to deny/cancel only.
        return;
      }
      let current;
      try {
        current = (await this._call("run.get", { runId: payload.runId })).run;
      } catch (error) {
        if (error?.code === "WORK_RUN_NOT_FOUND") return;
        throw error;
      }
      if (generation !== this._generation || this._state !== "started") return;
      const waitingStatus =
        interaction.eventType === "approval" ? "waiting_approval" : "waiting_input";
      const sourceMatches = payload.watchId
        ? current.source === "watch" &&
          current.sourceId === payload.watchId &&
          this._sessionsByKey.get(payload.sessionKey)?.workspace === current.workspace
        : current.source === "chat"
          ? current.sourceId === payload.sessionKey
          : current.source === "cron"
            ? this._sessionsByKey.get(payload.sessionKey)?.cronJobId === current.sourceId &&
              this._sessionsByKey.get(payload.sessionKey)?.cronRunIds?.includes(current.id)
            : current.source === "inspiration" &&
              this._sessionsByKey.get(payload.sessionKey)?.inspirationId === current.sourceId;
      if (
        current.id !== payload.runId ||
        !sourceMatches ||
        current.profileId !== payload.profileId ||
        current.status !== waitingStatus ||
        current.waitingRequestId !== interaction.requestId
      )
        return;
      const record = this._rememberPrompt(
        payload.sessionKey,
        payload.runId,
        interaction.payload,
        interaction.eventType === "approval" ? "approval" : "input",
        request,
        payload.watchId,
      );
      if (record) {
        record.federation = true;
        record.federationProfileId = payload.profileId;
      }
    } else {
      const prompt = this._promptByRequest.get(interaction.requestId);
      if (prompt?.sessionKey === payload.sessionKey && prompt.runId === payload.runId) {
        this._promptByRequest.delete(interaction.requestId);
      }
      const active = this._activeBySession.get(payload.sessionKey);
      if (active?.runId === payload.runId && active.requestId === interaction.requestId) {
        this._activeBySession.delete(payload.sessionKey);
      }
    }
    try {
      this._sessionActivityNotifier?.({
        kind: "federation.chat.interaction",
        runId: payload.runId,
        ...(payload.watchId && { watchId: payload.watchId }),
        sessionKey: target.sessionKey,
        interaction: structuredClone(interaction),
      });
    } catch {
      // Registry/UI listeners are observers and cannot invalidate durable state.
    }
  }

  async _refreshProfileNames(generation, profileId = null) {
    const profiles = await this._page(
      "profile.list",
      { backendId: this.id, enabledOnly: false },
      "profiles",
      {
        maxBytes: MAX_HISTORY_BYTES,
        maxItems: MAX_HISTORY_ITEMS,
      },
    );
    if (generation !== this._generation || this._state !== "started") return;
    if (profiles.some((profile) => !this._acceptsProfileBackend(profile.backendId)))
      throw safeError(null, "PROFILE_NOT_FOUND");
    if (profileId === null) {
      const activeIds = new Set(
        profiles.filter((profile) => profile.enabled).map((profile) => profile.id),
      );
      if (
        activeIds.size !== this._profilesById.size ||
        [...activeIds].some((id) => !this._profilesById.has(id))
      ) {
        await this._refreshManagedProfiles();
        return;
      }
    }
    const renamed = new Map();
    let workspaceChanged = false;
    for (const profile of profiles) {
      const prior = this._profilesById.get(profile.id);
      if (
        !prior ||
        !profile.enabled ||
        (profileId !== null && profile.id !== profileId) ||
        profile.updatedAt < prior.updatedAt
      )
        continue;
      this._profilesById.set(profile.id, profile);
      this._profilesByAgent.set(profile.agentId, profile);
      if (prior.name !== profile.name) renamed.set(profile.agentId, profile.name);
      if (prior.defaultCwd !== profile.defaultCwd) workspaceChanged = true;
    }
    if (renamed.size === 0 && !workspaceChanged) return;
    // Keep sessions, active streams, drafts and unrelated row objects intact.
    this._agents = this._agents.map((agent) =>
      renamed.has(agent.id) ? Object.freeze({ ...agent, name: renamed.get(agent.id) }) : agent,
    );
    this._rows = this._rows.map((row) =>
      renamed.has(row.agentId)
        ? Object.freeze({ ...row, agentName: renamed.get(row.agentId) })
        : row,
    );
    try {
      this._readyNotifier?.();
    } catch {}
  }

  _notifyBackgroundTaskApprovalsChanged() {
    try {
      this._sessionActivityNotifier?.({ kind: "background.tasks.approvals.changed" });
    } catch {}
  }

  async _pollServiceEvents(generation) {
    let nextDelayMs = this.serviceEventPollMs;
    try {
      const result = await this._call("events.subscribe", {
        afterSeq: this._serviceEventCursor,
      });
      if (
        generation !== this._generation ||
        this._state !== "started" ||
        this._serviceEventPollGeneration !== generation
      )
        return;
      const streamChanged = this._serviceEventStreamId !== result.streamId;
      if (streamChanged || result.latestSeq < this._serviceEventCursor) {
        if (this._serviceEventStreamId !== null) {
          if (this._rows.some((row) => row.contextCapabilities))
            await this._refreshManagedProfiles();
          else await this._refreshProfileNames(generation);
        }
        this._serviceEventCursor = 0;
        const reconciled = await this._reconcileFederationInteractions(generation);
        if (
          !reconciled ||
          generation !== this._generation ||
          this._state !== "started" ||
          this._serviceEventPollGeneration !== generation
        )
          return;
        this._serviceEventStreamId = result.streamId;
        this._notifyBackgroundTaskApprovalsChanged();
        nextDelayMs = 0;
      } else if (result.gap) {
        if (this._rows.some((row) => row.contextCapabilities)) await this._refreshManagedProfiles();
        else await this._refreshProfileNames(generation);
        const reconciled = await this._reconcileFederationInteractions(generation);
        if (
          !reconciled ||
          generation !== this._generation ||
          this._state !== "started" ||
          this._serviceEventPollGeneration !== generation
        )
          return;
        this._serviceEventCursor = result.nextCursor;
        this._notifyBackgroundTaskApprovalsChanged();
        nextDelayMs = 0;
      } else {
        for (const event of result.events) {
          if (
            event.type === "agent.profile.renamed" &&
            this._acceptsProfileBackend(event.payload.backendId)
          ) {
            await this._refreshProfileNames(generation, event.payload.profileId);
          } else if (
            event.type === "agent.profile.changed" &&
            this._acceptsProfileBackend(event.payload.backendId)
          ) {
            await this._refreshProfileNames(generation);
          } else if (event.type === "runtime.context.updated") {
            // All native facades share this stream. Only its owning facade
            // refreshes one profile; no content or token counts ride the event.
            if (this._profilesById.has(event.payload.profileId)) {
              const target = await this._syncFederationTargetSession(event.payload, generation);
              if (target?.liveSession) {
                try {
                  this._sessionActivityNotifier?.({
                    kind: "sessions.changed",
                    sessionKey: target.sessionKey,
                  });
                } catch {
                  /* UI listeners cannot invalidate a context observation. */
                }
              }
            }
          } else if (event.type === "background.task.approvals.changed") {
            if (this._profilesById.has(event.payload.profileId))
              this._notifyBackgroundTaskApprovalsChanged();
          } else if (event.type === "chat.history.changed") {
            const target = await this._syncFederationTargetSession(event.payload, generation);
            if (target?.liveSession) {
              try {
                this._sessionActivityNotifier?.({
                  kind: "session.message",
                  sessionKey: target.sessionKey,
                });
              } catch {}
            }
          } else if (event.type === "background.task.changed") {
            const profile = this._profilesById.get(event.payload.profileId);
            if (profile && UUID_PATTERN.test(event.payload.sessionKey || "")) {
              const key = gatewaySessionKey(profile.agentId, event.payload.sessionKey);
              try {
                this._sessionActivityNotifier?.({
                  kind: "background.tasks.changed",
                  sessionKey: key,
                });
              } catch {}
            }
          } else if (event.type === "proactive.notice.published") {
            const target = await this._syncFederationTargetSession(event.payload, generation);
            if (target?.liveSession) {
              // The desktop notifier needs the category. The chat proxy accepts
              // a minimal invalidation and re-reads the authenticated history.
              this._sessionActivityNotifier?.({
                kind: "sessions.changed",
                sessionKey: target.sessionKey,
                notificationCategory: "proactive",
              });
              this._sessionActivityNotifier?.({
                kind: "session.message",
                sessionKey: target.sessionKey,
              });
            }
          } else if (event.type === "group.changed") {
            try {
              this._sessionActivityNotifier?.({
                kind: "group.changed",
                groupId: event.payload.groupId,
              });
            } catch {
              /* UI listeners cannot invalidate a committed group write. */
            }
          } else if (event.type === "learning.changed") {
            const profile = this._profilesById.get(event.payload.profileId);
            if (profile)
              this._sessionActivityNotifier?.({
                kind: "skills.changed",
                agentId: profile.agentId,
                noticeId: event.payload.noticeId,
                change: event.payload.change,
                attention: event.payload.attention,
              });
          } else if (event.type === "federation.chat.terminal") {
            await this._applyFederationTerminalActivity(event.payload, generation);
          } else if (event.type === "federation.chat.interaction") {
            await this._applyFederationInteractionActivity(event.payload, generation);
          }
        }
        if (
          generation !== this._generation ||
          this._state !== "started" ||
          this._serviceEventPollGeneration !== generation
        )
          return;
        this._serviceEventCursor = result.nextCursor;
        nextDelayMs = result.hasMore ? 0 : this.serviceEventPollMs;
      }
    } catch {
      // Service restart and transient socket loss are retried without affecting chat readiness.
    }
    this._scheduleServiceEventPoll(generation, nextDelayMs);
  }

  _startGenerationActive(generation) {
    return (
      generation === this._generation &&
      (this._state === "starting" || this._state === "recovering")
    );
  }

  async _waitForServiceReady(generation) {
    let lastNow = -Infinity;
    const readNow = () => {
      const value = this.readinessNow();
      if (typeof value !== "number" || !Number.isFinite(value) || value < lastNow) {
        throw new TypeError("ShoggothBackend readinessNow 必须返回单调有限数值");
      }
      lastNow = value;
      return value;
    };
    let deadline;
    try {
      deadline = readNow() + this.readinessTimeoutMs;
    } catch {
      return false;
    }
    for (let attempts = 0; attempts < this.readinessMaxAttempts; attempts += 1) {
      if (!this._startGenerationActive(generation)) return false;
      let remaining;
      try {
        remaining = deadline - readNow();
      } catch {
        return false;
      }
      if (remaining < 1) return false;
      const timeoutMs = Math.min(
        this.serviceStatusTimeoutMs,
        DEFAULT_SERVICE_STATUS_TIMEOUT_MS,
        Math.floor(remaining),
      );
      let ready = false;
      try {
        const status = await this._call("service.status", {}, { timeoutMs });
        ready = this._isServiceReady(status);
        if (this._startGenerationActive(generation)) this._serviceRecoveryCode = null;
        if (ready && this._startGenerationActive(generation)) {
          this._serviceInstanceNonce = status.instanceNonce ?? null;
          this._activeMemoryCommands = status.activeMemoryCommands === true;
          this._chatAcceptanceV1 = status.chatAcceptanceV1 === true;
          this._nativeCliDiscovery = status.nativeCliDiscovery === true;
          this._nativeCliVersions = status.nativeCliVersions === true;
        }
      } catch (error) {
        this._observeServiceRecovery(error, generation);
        // This process cannot reconcile poisoned durable state by reconnecting.
        // Keep later read-only probes available to observe an explicit recovery.
        if (this._serviceRecoveryCode && this._startGenerationActive(generation)) return false;
      }
      if (!this._startGenerationActive(generation)) return false;
      let remainingAfterSample;
      try {
        remainingAfterSample = deadline - readNow();
      } catch {
        return false;
      }
      if (remainingAfterSample < 0) return false;
      if (ready) return true;
      if (attempts + 1 >= this.readinessMaxAttempts || remainingAfterSample <= 0) return false;
      const earlyCap = attempts < 25 ? 150 : DEFAULT_READINESS_INTERVAL_MS;
      const rampDelay = Math.min(
        25 * 2 ** Math.min(attempts, 3),
        earlyCap,
        this.readinessIntervalMs,
        DEFAULT_READINESS_INTERVAL_MS,
      );
      const delayMs = Math.min(rampDelay, remainingAfterSample);
      if (delayMs > 0) await this.delay(delayMs);
    }
    return false;
  }

  async _runStartCycle() {
    this._sendLatency.open?.();
    const recovering = this._state === "recovering";
    const generation = ++this._generation;
    this._state = recovering ? "recovering" : "starting";
    if (recovering) this._clearColdPreview();
    this._activeMemoryCommands = false;
    this._chatAcceptanceV1 = false;
    this._nativeCliDiscovery = false;
    this._nativeCliVersions = false;
    this._modelChoices = [];
    try {
      this._startupServiceReady = this._waitForServiceReady(generation);
      const ready = await this._startupServiceReady;
      if (!this._startGenerationActive(generation)) return false;
      if (!ready) {
        this._complete = false;
        this._state = "stopped";
        this._clearColdPreview();
        this._retryOnStatus = true;
        return false;
      }
      const configApplies = [];
      if (this.getNativeRuntimeConfig)
        configApplies.push(this.applyNativeRuntimeConfig(this.getNativeRuntimeConfig()));
      if (this.getNativeMemoryConfig)
        configApplies.push(this.applyNativeMemoryConfig(this.getNativeMemoryConfig()));
      if (this.getNativeMemorySharingConfig)
        configApplies.push(
          this.applyNativeMemorySharingConfig(this.getNativeMemorySharingConfig()),
        );
      if (configApplies.length) {
        await Promise.all(configApplies);
        if (!this._startGenerationActive(generation)) return false;
      }
      const cliDescriptors = await this._refreshRuntimeCliAuth({ readService: true }).catch(
        () => null,
      );
      if (!this._startGenerationActive(generation)) return false;
      await this._ensureBuiltinAgents({ force: true, descriptors: cliDescriptors });
      if (!this._startGenerationActive(generation)) return false;
      const profiles = await this._page(
        "profile.list",
        { backendId: this.id, enabledOnly: false },
        "profiles",
        {
          maxBytes: MAX_HISTORY_BYTES,
          maxItems: MAX_HISTORY_ITEMS,
        },
      );
      if (!this._startGenerationActive(generation)) return false;
      if (profiles.some((value) => !this._acceptsProfileBackend(value.backendId))) {
        throw safeError(null, "PROFILE_NOT_FOUND");
      }
      const enabled = profiles.filter((value) => value.enabled);
      const connectedAccounts = await this._connectedCliAccounts(cliDescriptors);
      let snapshotItems = 0;
      let snapshotBytes = 0;
      const [sessionsByProfile] = await Promise.all([
        mapBounded(enabled, MAX_PROFILE_SESSION_CONCURRENCY, async (value) => {
          if (!this._startGenerationActive(generation)) {
            throw safeError(null, "BACKEND_START_CANCELLED");
          }
          const [, sessions] = await Promise.all([
            this._syncCliBindings(value.id, connectedAccounts),
            this._page(
              "chat.session.list",
              {
                profileId: value.id,
                includeArchived: false,
              },
              "sessions",
              {
                maxBytes: MAX_HISTORY_BYTES,
                maxItems: MAX_HISTORY_ITEMS,
              },
            ),
          ]);
          const rows = sessions.map((session) =>
            sessionToRow(this._profileForSession(value, session), session, this.id),
          );
          snapshotItems += rows.length;
          for (const row of rows) snapshotBytes += encodedBytes(row);
          if (snapshotItems > MAX_HISTORY_ITEMS || snapshotBytes > MAX_HISTORY_BYTES) {
            throw safeError(null, "RESPONSE_TOO_LARGE");
          }
          return { profile: value, sessions, rows };
        }),
        this._refreshCodexAutomationOwner(),
      ]);
      if (!this._startGenerationActive(generation)) return false;
      const profilesByAgent = new Map(enabled.map((value) => [value.agentId, value]));
      const profilesById = new Map(enabled.map((value) => [value.id, value]));
      const sessionsByKey = new Map();
      const rows = [];
      for (const entry of sessionsByProfile) {
        for (const value of entry.sessions) {
          sessionsByKey.set(value.sessionKey, value);
        }
        rows.push(...entry.rows);
      }
      if (!this._startGenerationActive(generation)) return false;
      this._profilesByAgent = profilesByAgent;
      this._profilesById = profilesById;
      this._sessionsByKey = sessionsByKey;
      const accountCounts = runtimeAccountReferenceCounts(enabled);
      this._agents = enabled.map((profile) =>
        profileToAgent(
          this._profileForBinding(profile),
          this.id,
          accountCounts.get(profile.runtimeAccountId),
          this._codexAutomationOwnerId,
        ),
      );
      this._rows = rows;
      this._complete = true;
      this._state = "started";
      this._clearColdPreview();
      void this._refreshCodexDesktopSessions();
      this._consecutiveStatusTimeouts = 0;
      this._serviceBusy = false;
      this._lastStatusSuccessAt = this.readinessNow();
      this._statusUncertain = false;
      this._retryOnStatus = false;
      try {
        this._readyNotifier?.();
      } catch {
        /* registry listener failures are isolated */
      }
      this._serviceEventCursor = 0;
      this._scheduleServiceEventPoll(generation, 0);
      if (this.prewarmRuntimeModels) {
        if (this._prewarmModelsTimer) clearTimeout(this._prewarmModelsTimer);
        this._prewarmModelsTimer = setTimeout(() => {
          this._prewarmModelsTimer = null;
          if (generation !== this._generation || this._state !== "started") return;
          void this._prewarmSessionRuntimeModels(generation);
        }, 4_000);
        this._prewarmModelsTimer.unref?.();
      }
      return true;
    } catch (error) {
      this._observeServiceRecovery(error, generation);
      if (generation === this._generation) {
        this._complete = false;
        this._state = "stopped";
        this._clearColdPreview();
        this._retryOnStatus = true;
      }
      return false;
    }
  }

  start(hooks = {}) {
    if (typeof hooks?.onPartialReady === "function") {
      this._readyNotifier = hooks.onPartialReady;
    }
    if (typeof hooks?.onSessionActivity === "function") {
      this._sessionActivityNotifier = hooks.onSessionActivity;
    }
    if (this._startPromise && !this._stopPromise) return this._startPromise;
    if (this._state === "started") {
      this._scheduleServiceEventPoll(this._generation, 0);
      return Promise.resolve(true);
    }
    if (this._stopPromise) {
      if (this._queuedStartPromise) return this._queuedStartPromise;
      const pendingStop = this._stopPromise;
      let queued;
      queued = (async () => {
        await pendingStop;
        if (this._state === "started") return true;
        return this._runStartCycle();
      })().finally(() => {
        if (this._queuedStartPromise === queued) this._queuedStartPromise = null;
        if (this._startPromise === queued) this._startPromise = null;
      });
      this._queuedStartPromise = queued;
      this._startPromise = queued;
      return queued;
    }
    let starting;
    starting = (async () => {
      if (this._state === "started") return true;
      return this._runStartCycle();
    })().finally(() => {
      if (this._startPromise === starting) this._startPromise = null;
    });
    this._startPromise = starting;
    return starting;
  }

  stop() {
    if (this._stopPromise) return this._stopPromise;
    ++this._generation;
    this._codexDesktopRefresh = null;
    this._stopServiceEventPolling();
    if (this._prewarmModelsTimer) {
      clearTimeout(this._prewarmModelsTimer);
      this._prewarmModelsTimer = null;
    }
    this._serviceEventStreamId = null;
    try {
      this._sessionActivityNotifier?.({ kind: "federation.chat.interaction.reset" });
    } catch {
      // Registry/UI listeners are observers and cannot block backend shutdown.
    }
    this._state = "stopping";
    this._clearColdPreview();
    this._activeMemoryCommands = false;
    this._chatAcceptanceV1 = false;
    this._nativeCliDiscovery = false;
    this._nativeCliVersions = false;
    this._runtimeCliDiscovery = null;
    this._acceptedChatOperations.clear();
    this._consecutiveStatusTimeouts = 0;
    this._serviceBusy = false;
    this._statusUncertain = false;
    this._serviceInstanceNonce = null;
    this._retryOnStatus = false;
    for (const poll of this._polls) poll.cancelled = true;
    this._polls.clear();
    this._complete = false;
    this._activeBySession.clear();
    this._promptByRequest.clear();
    const pendingStart = this._startPromise;
    const stopping = Promise.resolve()
      .then(async () => {
        if (pendingStart) await Promise.allSettled([pendingStart]);
        await this._sendLatency.close();
        this._state = "stopped";
      })
      .finally(() => {
        if (this._stopPromise === stopping) this._stopPromise = null;
      });
    this._stopPromise = stopping;
    return stopping;
  }

  _optionalSelector(value, key, code) {
    if (!Object.hasOwn(value || {}, key)) return undefined;
    const selector = value[key];
    if (typeof selector !== "string" || selector.length === 0) {
      throw safeError(null, code);
    }
    return selector;
  }

  _profileSelectors(value) {
    return {
      profileId: this._optionalSelector(value, "profileId", "PROFILE_SELECTOR_INVALID"),
      agentId: this._optionalSelector(value, "agentId", "PROFILE_SELECTOR_INVALID"),
    };
  }

  _boardSelector(value) {
    const boardId = this._optionalSelector(value, "boardId", "KANBAN_BOARD_SELECTOR_INVALID");
    const boardSlug = this._optionalSelector(value, "board", "KANBAN_BOARD_SELECTOR_INVALID");
    if (boardId !== undefined && boardSlug !== undefined && boardId !== boardSlug) {
      throw safeError(null, "KANBAN_BOARD_SELECTOR_INVALID");
    }
    return boardId === undefined ? boardSlug : boardId;
  }

  _domainProfile({ profileId = undefined, agentId = undefined } = {}) {
    this._assertDomainReady();
    const byProfile = profileId === undefined ? null : this._profilesById.get(profileId);
    const byAgent = agentId === undefined ? null : this._profilesByAgent.get(agentId);
    if (
      (profileId !== undefined && !byProfile) ||
      (agentId !== undefined && !byAgent) ||
      (byProfile && byAgent && byProfile.id !== byAgent.id)
    ) {
      throw safeError(null, "PROFILE_NOT_FOUND");
    }
    if (byProfile || byAgent) return byProfile || byAgent;
    const profiles = [...this._profilesByAgent.values()];
    if (profiles.length === 1) return profiles[0];
    throw safeError(null, "PROFILE_REQUIRED");
  }

  _assertKnownProfileId(profileId) {
    const profile = this._profilesById.get(profileId);
    if (!profile) throw safeError(null, "PROFILE_NOT_FOUND");
    return profile;
  }

  async _listBoardsForProfile(profile) {
    const boards = await this._domainPage("kanban.board.list", { profileId: profile.id }, "boards");
    for (const value of boards) {
      if (value.profileId !== profile.id) throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    return boards;
  }

  async _resolveBoard(selector = undefined, qualifiers = {}) {
    this._assertDomainReady();
    if (selector !== undefined && (typeof selector !== "string" || selector.length === 0)) {
      throw safeError(null, "KANBAN_BOARD_SELECTOR_INVALID");
    }
    const { profileId, agentId } = this._profileSelectors(qualifiers);
    let profiles;
    if (profileId !== undefined || agentId !== undefined) {
      profiles = [this._domainProfile({ profileId, agentId })];
    } else {
      profiles = [...this._profilesByAgent.values()];
    }
    const rawSelector = selector === undefined ? null : selector;
    if (rawSelector && UUID_PATTERN.test(rawSelector)) {
      const result = await this._call("kanban.board.get", { boardId: rawSelector });
      if (result.board.id !== rawSelector) throw safeError(null, "KANBAN_BOARD_MISMATCH");
      const profile = this._assertKnownProfileId(result.board.profileId);
      if (!profiles.some((candidate) => candidate.id === profile.id)) {
        throw safeError(null, "KANBAN_PROFILE_MISMATCH");
      }
      return { board: result.board, profile };
    }
    const matches = [];
    let aggregate = { bytes: 0, items: 0 };
    for (const profile of profiles) {
      const boards = await this._listBoardsForProfile(profile);
      aggregate = this._assertDomainAggregate(boards, aggregate.bytes, aggregate.items);
      for (const value of boards) {
        if (rawSelector === null || value.slug === rawSelector)
          matches.push({ board: value, profile });
      }
    }
    if (matches.length === 0) throw safeError(null, "KANBAN_BOARD_NOT_FOUND");
    if (matches.length !== 1) throw safeError(null, "KANBAN_BOARD_AMBIGUOUS");
    return matches[0];
  }

  _nativeTaskCapabilities() {
    return {
      kind: "native",
      drag: true,
      archive: true,
      hardDelete: false,
      sessionHandoff: false,
      labels: false,
      comments: true,
      boards: true,
      orchestration: false,
      tenants: false,
      lanes: false,
      diagnostics: false,
      dispatch: false,
      links: false,
      progress: false,
      archived: true,
      moveTargets: [...NATIVE_CARD_STATUSES],
      attachments: false,
      modelOverride: false,
      boardSettings: true,
      profiles: false,
      homeChannels: false,
      completionSummary: false,
      bulkDelete: false,
      workspaceKinds: [],
      run: true,
      retry: true,
      manualComplete: true,
    };
  }

  _mapTaskCard(value, profile) {
    return {
      id: value.id,
      title: value.title,
      excerpt: value.bodyMeta?.preview?.replace(/\s+/gu, " ").slice(0, 140) || "",
      column: value.status,
      position: value.position,
      live: ["queued", "running", "waiting"].includes(value.status),
      archivedAt: value.archivedAt ?? undefined,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      backendId: this.id,
      agentId: profile?.agentId,
    };
  }

  async getBoards() {
    this._assertDomainReady();
    const rows = [];
    let aggregate = { bytes: 0, items: 0 };
    for (const profile of this._profilesByAgent.values()) {
      const boards = await this._listBoardsForProfile(profile);
      for (const [index, value] of boards.entries()) {
        const cards = await this._domainPage(
          "kanban.card.list",
          { boardId: value.id, status: null },
          "cards",
        );
        for (const item of cards) {
          if (item.boardId !== value.id || item.profileId !== profile.id) {
            throw safeError(null, "KANBAN_PROFILE_MISMATCH");
          }
        }
        aggregate = this._assertDomainAggregate(
          [value, ...cards],
          aggregate.bytes,
          aggregate.items,
        );
        rows.push({ value, profile, total: cards.length, isProfileDefault: index === 0 });
      }
    }
    const defaultRows = rows.filter(({ profile }) => profile.isDefault === true);
    const current =
      defaultRows.find(({ value }) => value.slug === "default") ||
      (rows.length === 1 ? rows[0] : null);
    return rows.map(({ value, profile, total, isProfileDefault }) => ({
      id: value.id,
      slug: value.slug,
      projectKey: isProfileDefault ? "default" : value.slug,
      name: value.name,
      description: value.description || undefined,
      total,
      current: current?.value.id === value.id,
      profileId: profile.id,
      agentId: profile.agentId,
      profileName: profile.name,
      backendId: this.id,
    }));
  }

  async createBoard(spec = {}) {
    this._rejectUnsupportedTaskFields(
      spec,
      new Set(["profileId", "agentId", "slug", "name", "description"]),
      "KANBAN_BOARD_CREATE_UNSUPPORTED",
    );
    const profile = this._domainProfile({
      ...this._profileSelectors(spec),
    });
    const createdAt = this.now();
    const result = await this._call("kanban.board.create", {
      operationId: `board-create-${this.randomUUID()}`,
      profileId: profile.id,
      slug: String(spec.slug || ""),
      name: String(spec.name || ""),
      description: spec.description === undefined ? null : spec.description,
      createdAt,
    });
    if (result.board.profileId !== profile.id) throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    if (
      !fieldsMatch(result.board, {
        slug: String(spec.slug || ""),
        name: String(spec.name || ""),
        description: spec.description === undefined ? null : spec.description,
        createdAt,
        updatedAt: createdAt,
      })
    )
      throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
    return {
      id: result.board.id,
      slug: result.board.slug,
      name: result.board.name,
      description: result.board.description || undefined,
      total: 0,
      current: false,
      profileId: profile.id,
      agentId: profile.agentId,
      profileName: profile.name,
      backendId: this.id,
    };
  }

  async updateBoard(selector, patch = {}) {
    const target = await this._resolveBoard(selector, patch);
    const allowed = new Set(["name", "description"]);
    const update = {};
    for (const [key, value] of Object.entries(patch)) {
      if (["profileId", "agentId"].includes(key)) continue;
      if (!allowed.has(key)) throw safeError(null, "KANBAN_BOARD_PATCH_UNSUPPORTED");
      update[key] = value;
    }
    if (Object.keys(update).length === 0) throw safeError(null, "KANBAN_BOARD_PATCH_INVALID");
    const result = await this._call("kanban.board.update", {
      operationId: `board-update-${this.randomUUID()}`,
      boardId: target.board.id,
      patch: update,
      createdAt: this.now(),
    });
    if (result.board.id !== target.board.id || result.board.profileId !== target.profile.id) {
      throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    if (!fieldsMatch(result.board, update)) {
      throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
    }
    return {
      id: result.board.id,
      slug: result.board.slug,
      name: result.board.name,
      description: result.board.description || undefined,
      profileId: target.profile.id,
      agentId: target.profile.agentId,
      profileName: target.profile.name,
      backendId: this.id,
    };
  }

  async getTaskBoard(opts = {}) {
    const target = await this._resolveBoard(this._boardSelector(opts), opts);
    const cards = await this._domainPage(
      "kanban.card.list",
      { boardId: target.board.id, status: null },
      "cards",
    );
    const buckets = new Map(NATIVE_CARD_STATUSES.map((status) => [status, []]));
    for (const value of cards) {
      if (value.boardId !== target.board.id || value.profileId !== target.profile.id) {
        throw safeError(null, "KANBAN_PROFILE_MISMATCH");
      }
      if (opts.includeArchived || value.archivedAt === null) buckets.get(value.status).push(value);
    }
    return {
      columns: NATIVE_CARD_STATUSES.map((status) => ({
        id: status,
        name: NATIVE_COLUMN_NAMES[status],
        tasks: buckets
          .get(status)
          .sort((left, right) => left.position - right.position || left.id.localeCompare(right.id))
          .map((value) => this._mapTaskCard(value, target.profile)),
      })),
      capabilities: this._nativeTaskCapabilities(),
    };
  }

  async _loadCardTarget(cardId) {
    this._assertDomainReady();
    const expectedCardId = typeof cardId === "string" ? cardId : "";
    const result = await this._call("kanban.card.get", { cardId: expectedCardId });
    if (result.card.id !== expectedCardId) throw safeError(null, "KANBAN_CARD_MISMATCH");
    const profile = this._assertKnownProfileId(result.card.profileId);
    const boardResult = await this._call("kanban.board.get", { boardId: result.card.boardId });
    if (
      boardResult.board.profileId !== profile.id ||
      boardResult.board.id !== result.card.boardId
    ) {
      throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    return { card: result.card, board: boardResult.board, profile };
  }

  _mapTaskRun(value, profile) {
    let status = value.status;
    if (["queued", "starting", "waiting_approval", "waiting_input"].includes(status))
      status = "running";
    if (["canceled", "interrupted", "skipped"].includes(status)) status = "failed";
    return {
      id: value.id,
      ...(value.sessionKey
        ? { sessionKey: gatewaySessionKey(profile.agentId, value.sessionKey) }
        : {}),
      status,
      startedAt: value.startedAt,
      finishedAt: value.finishedAt,
      ...(value.resultSummary ? { summary: value.resultSummary } : {}),
      ...(value.errorCode ? { error: value.errorCode } : {}),
      profile: profile.name,
    };
  }

  _mapTaskDetail(value, body, profile, extras = {}) {
    const completion = value.completion;
    const summary = completion?.mode === "manual" ? completion.note || undefined : extras.summary;
    return {
      id: value.id,
      title: value.title,
      body: body || "",
      column: value.status,
      archivedAt: value.archivedAt ?? undefined,
      summary,
      backendId: this.id,
      createdAt: value.createdAt,
      updatedAt: value.updatedAt,
      ...extras,
    };
  }

  async getTask(id) {
    const target = await this._loadCardTarget(id);
    const body =
      target.card.bodyMeta === null
        ? ""
        : await this._readDomainContent(
            "kanban.card.body.read",
            { cardId: target.card.id },
            target.card.bodyMeta,
          );
    const comments = await this._domainPage(
      "kanban.comment.list",
      { cardId: target.card.id },
      "comments",
    );
    const attachments = await this._domainPage(
      "kanban.attachment.list",
      { cardId: target.card.id },
      "attachments",
    );
    const artifacts = await this._domainPage(
      "kanban.artifact.list",
      { cardId: target.card.id },
      "artifacts",
    );
    const runs = await this._domainPage(
      "kanban.run.list",
      { cardId: target.card.id, status: null },
      "runs",
    );
    for (const value of [...comments, ...attachments, ...artifacts]) {
      if (value.cardId !== target.card.id) throw safeError(null, "KANBAN_CARD_MISMATCH");
    }
    for (const value of runs) {
      if (value.profileId !== target.profile.id) throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    const mappedComments = [];
    let aggregate = this._assertDomainAggregate([
      target.card,
      ...comments,
      ...attachments,
      ...artifacts,
      ...runs,
    ]);
    for (const value of comments) {
      const commentBody = await this._readDomainContent(
        "kanban.comment.body.read",
        { commentId: value.id },
        value.bodyMeta,
      );
      aggregate = this._assertDomainAggregate([commentBody], aggregate.bytes, aggregate.items);
      mappedComments.push({
        id: value.id,
        author:
          value.authorType === "human"
            ? "You"
            : value.authorType === "agent"
              ? target.profile.name
              : "Shoggoth",
        body: commentBody,
        createdAt: value.createdAt,
      });
    }
    const mappedRuns = runs.map((value) => this._mapTaskRun(value, target.profile));
    const mappedArtifacts = await mapBounded(
      artifacts,
      MAX_PROFILE_SESSION_CONCURRENCY,
      async (value) => {
        const base = {
          id: value.id,
          label: value.name,
          mimeType: value.mimeType || undefined,
          createdAt: value.createdAt,
        };
        const fileId = fileIdFromStorageKey(value.storageKey);
        if (!fileId) return base;
        try {
          const { file } = await this._call("agent.files.get", {
            profileId: target.profile.id,
            fileId,
          });
          if (
            file.source.kind !== "kanban" ||
            file.source.runId !== value.runId ||
            file.source.sourceId !== target.card.id
          ) {
            return { ...base, status: "missing" };
          }
          return {
            ...base,
            label: file.name,
            status: file.status,
            ...(file.status === "available"
              ? { url: agentFileProtocol.contentUrl(this.id, target.profile.agentId, fileId) }
              : {}),
          };
        } catch {
          return { ...base, status: "missing" };
        }
      },
    );
    const latestSummary = [...mappedRuns].reverse().find((value) => value.summary)?.summary;
    const detail = this._mapTaskDetail(target.card, body, target.profile, {
      comments: mappedComments,
      attachments: attachments.map((value) => ({
        id: value.id,
        filename: value.name,
        contentType: value.mimeType || undefined,
        size: value.sizeBytes,
        createdAt: value.createdAt,
      })),
      artifacts: mappedArtifacts,
      runs: mappedRuns,
      latestSummary,
    });
    if (encodedBytes(detail) > MAX_DOMAIN_AGGREGATE_BYTES) {
      throw safeError(null, "RESPONSE_TOO_LARGE");
    }
    return detail;
  }

  _rejectUnsupportedTaskFields(value, allowed, code) {
    for (const [key, item] of Object.entries(value || {})) {
      if (!allowed.has(key) && item !== undefined) throw safeError(null, code);
    }
  }

  async createTask(spec = {}) {
    this._rejectUnsupportedTaskFields(
      spec,
      new Set([
        "board",
        "boardId",
        "profileId",
        "agentId",
        "title",
        "body",
        "column",
        "status",
        "position",
      ]),
      "KANBAN_TASK_CREATE_UNSUPPORTED",
    );
    const target = await this._resolveBoard(this._boardSelector(spec), spec);
    const status = spec.status || spec.column || "backlog";
    if (!["triage", "backlog"].includes(status)) {
      throw safeError(null, "KANBAN_CREATE_STATUS_UNSUPPORTED");
    }
    const createdAt = this.now();
    const body = spec.body === undefined ? null : spec.body;
    const result = await this._call("kanban.card.create", {
      operationId: `card-create-${this.randomUUID()}`,
      boardId: target.board.id,
      profileId: target.profile.id,
      title: String(spec.title || ""),
      body,
      status,
      position: Number.isSafeInteger(spec.position) && spec.position >= 0 ? spec.position : 0,
      createdAt,
    });
    if (
      result.card.boardId !== target.board.id ||
      result.card.profileId !== target.profile.id ||
      result.card.status !== status
    ) {
      throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    if (
      !fieldsMatch(result.card, {
        title: String(spec.title || ""),
        status,
        position: Number.isSafeInteger(spec.position) && spec.position >= 0 ? spec.position : 0,
        createdAt,
        updatedAt: createdAt,
      }) ||
      !contentMetaMatches(result.card.bodyMeta, body)
    ) {
      throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
    }
    return this._mapTaskDetail(result.card, body || "", target.profile);
  }

  async updateTask(id, patch = {}) {
    this._rejectUnsupportedTaskFields(
      patch,
      new Set(["title", "body", "position", "column", "status", "result", "summary", "note"]),
      "KANBAN_TASK_PATCH_UNSUPPORTED",
    );
    const status = patch.status || patch.column || null;
    const dataKeys = ["title", "body", "position"].filter((key) => Object.hasOwn(patch, key));
    if (status !== null) {
      if (dataKeys.length > 0) throw safeError(null, "KANBAN_PATCH_MIXED_UNSUPPORTED");
      return this.moveTask(id, status, patch.position, patch);
    }
    if (dataKeys.length === 0) throw safeError(null, "KANBAN_TASK_PATCH_INVALID");
    const target = await this._loadCardTarget(id);
    const update = {};
    for (const key of dataKeys) update[key] = patch[key];
    const result = await this._call("kanban.card.update", {
      operationId: `card-update-${this.randomUUID()}`,
      cardId: target.card.id,
      patch: update,
      createdAt: this.now(),
    });
    if (
      result.card.id !== target.card.id ||
      result.card.boardId !== target.board.id ||
      result.card.profileId !== target.profile.id
    ) {
      throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    const scalarUpdate = { ...update };
    delete scalarUpdate.body;
    if (
      !fieldsMatch(result.card, scalarUpdate) ||
      (Object.hasOwn(update, "body") && !contentMetaMatches(result.card.bodyMeta, update.body))
    ) {
      throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
    }
    const body = Object.hasOwn(update, "body")
      ? update.body || ""
      : result.card.bodyMeta?.preview || "";
    return this._mapTaskDetail(result.card, body, target.profile);
  }

  async moveTask(id, status, position, opts = {}) {
    const target = await this._loadCardTarget(id);
    if (!NATIVE_CARD_STATUSES.includes(status)) throw safeError(null, "KANBAN_STATUS_INVALID");
    if (status === "done") {
      if (target.card.status === "done") throw safeError(null, "STATE_CONFLICT");
      const note =
        typeof opts.note === "string"
          ? opts.note
          : typeof opts.summary === "string"
            ? opts.summary
            : typeof opts.result === "string"
              ? opts.result
              : null;
      const createdAt = this.now();
      const result = await this._call("kanban.card.complete.manual", {
        operationId: `card-complete-${this.randomUUID()}`,
        cardId: target.card.id,
        note,
        createdAt,
      });
      if (
        result.card.id !== target.card.id ||
        result.card.profileId !== target.profile.id ||
        result.card.boardId !== target.board.id ||
        result.card.status !== "done" ||
        result.audit.cardId !== target.card.id
      ) {
        throw safeError(null, "KANBAN_PROFILE_MISMATCH");
      }
      if (
        result.card.completion?.mode !== "manual" ||
        result.card.completion.runId !== null ||
        result.card.completion.note !== note ||
        result.card.completion.at !== createdAt ||
        result.audit.kind !== "manual_completion" ||
        result.audit.runId !== null ||
        result.audit.note !== note ||
        result.audit.createdAt !== createdAt
      ) {
        throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
      }
      return this._mapTaskDetail(result.card, result.card.bodyMeta?.preview || "", target.profile);
    }
    if (
      target.card.status !== status &&
      !NATIVE_STATUS_TRANSITIONS[target.card.status]?.has(status)
    ) {
      throw safeError(null, "STATE_CONFLICT");
    }
    let authoritative = target.card;
    if (Number.isSafeInteger(position) && position >= 0 && position !== target.card.position) {
      const positioned = await this._call("kanban.card.update", {
        operationId: `card-position-${this.randomUUID()}`,
        cardId: target.card.id,
        patch: { position },
        createdAt: this.now(),
      });
      if (
        positioned.card.id !== target.card.id ||
        positioned.card.boardId !== target.board.id ||
        positioned.card.profileId !== target.profile.id ||
        positioned.card.position !== position
      ) {
        throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
      }
      authoritative = positioned.card;
    }
    if (authoritative.status !== status) {
      const moved = await this._call("kanban.card.status.set", {
        operationId: `card-move-${this.randomUUID()}`,
        cardId: target.card.id,
        status,
        createdAt: this.now(),
      });
      if (
        moved.card.id !== target.card.id ||
        moved.card.boardId !== target.board.id ||
        moved.card.profileId !== target.profile.id ||
        moved.card.status !== status
      ) {
        throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
      }
      authoritative = moved.card;
    }
    if (
      authoritative.id !== target.card.id ||
      authoritative.boardId !== target.board.id ||
      authoritative.profileId !== target.profile.id ||
      authoritative.status !== status
    ) {
      throw safeError(null, "KANBAN_PROFILE_MISMATCH");
    }
    return this._mapTaskDetail(
      authoritative,
      authoritative.bodyMeta?.preview || "",
      target.profile,
    );
  }

  async archiveTask(id, archived = true) {
    const target = await this._loadCardTarget(id);
    const result = await this._call("kanban.card.archived.set", {
      operationId: `card-archive-${this.randomUUID()}`,
      cardId: target.card.id,
      archived: !!archived,
      createdAt: this.now(),
    });
    if (
      result.card.id !== target.card.id ||
      result.card.boardId !== target.board.id ||
      result.card.profileId !== target.profile.id ||
      (result.card.archivedAt !== null) !== !!archived
    ) {
      throw safeError(null, "KANBAN_MUTATION_BINDING_INVALID");
    }
    return this._mapTaskDetail(result.card, result.card.bodyMeta?.preview || "", target.profile);
  }

  async addTaskComment(id, body) {
    const target = await this._loadCardTarget(id);
    const text = String(body || "");
    const createdAt = this.now();
    const result = await this._call("kanban.comment.add", {
      operationId: `comment-add-${this.randomUUID()}`,
      cardId: target.card.id,
      body: text,
      createdAt,
    });
    const expectedHash = crypto.createHash("sha256").update(text, "utf8").digest("hex");
    if (
      result.comment.cardId !== target.card.id ||
      result.comment.bodyMeta.byteLength !== Buffer.byteLength(text, "utf8") ||
      result.comment.bodyMeta.sha256 !== expectedHash ||
      result.comment.authorType !== "human" ||
      result.comment.authorId !== "shoggoth-local-user" ||
      result.comment.createdAt !== createdAt
    ) {
      throw safeError(null, "KANBAN_CARD_MISMATCH");
    }
    return {
      id: result.comment.id,
      author: "You",
      body: text,
      createdAt: result.comment.createdAt,
    };
  }

  async _cardRuns(target) {
    const values = await this._domainPage(
      "kanban.run.list",
      { cardId: target.card.id, status: null },
      "runs",
    );
    for (const value of values) {
      if (value.sourceId !== target.card.id || value.profileId !== target.profile.id) {
        throw safeError(null, "KANBAN_PROFILE_MISMATCH");
      }
    }
    return values;
  }

  async runTaskCard(id, opts = {}) {
    const target = await this._loadCardTarget(id);
    this._assertRuntimeEnabled(target.profile);
    if (opts.engine !== undefined || opts.model !== undefined || opts.mode === "manual")
      throw safeError(null, "KANBAN_RUN_MODE_UNSUPPORTED");
    const workspace = opts.workspace === undefined ? null : opts.workspace;
    const createdAt = this.now();
    let result;
    let retryOf = null;
    if (opts.mode === "retry") {
      const runs = await this._cardRuns(target);
      const latest = runs.at(-1) || null;
      if (
        !latest ||
        !["failed", "canceled", "interrupted", "skipped"].includes(latest.status) ||
        (opts.retryOf !== undefined && opts.retryOf !== latest.id)
      ) {
        throw safeError(null, "KANBAN_RETRY_REFERENCE_STALE");
      }
      retryOf = latest.id;
      result = await this._call("kanban.run.retry", {
        operationId: `run-retry-${this.randomUUID()}`,
        cardId: target.card.id,
        retryOf,
        workspace,
        createdAt,
      });
    } else {
      if (opts.mode !== undefined && opts.mode !== "autonomous") {
        throw safeError(null, "KANBAN_RUN_MODE_UNSUPPORTED");
      }
      result = await this._call("kanban.run.dispatch", {
        operationId: `run-dispatch-${this.randomUUID()}`,
        cardId: target.card.id,
        workspace,
        createdAt,
      });
    }
    const workspaceMatches =
      workspace === null
        ? typeof result.run.workspace === "string" && path.isAbsolute(result.run.workspace)
        : result.run.workspace === workspace;
    if (
      result.run.profileId !== target.profile.id ||
      result.run.sourceId !== target.card.id ||
      result.card.id !== target.card.id ||
      result.card.boardId !== target.board.id ||
      result.card.profileId !== target.profile.id ||
      result.link.cardId !== target.card.id ||
      result.link.runId !== result.run.id ||
      result.run.retryOf !== retryOf ||
      result.link.retryOf !== retryOf ||
      !workspaceMatches ||
      result.link.createdAt !== createdAt ||
      result.card.status !== "queued"
    ) {
      throw safeError(null, "KANBAN_RUN_BINDING_INVALID");
    }
    return {
      runId: result.run.id,
      ...(retryOf ? { retryOf } : {}),
      runStarted: ACTIVE_DOMAIN_RUN_STATUSES.has(result.run.status),
      status: result.run.status,
    };
  }

  _nativeResourceLocalId(id, { allowBare = false, opaque = false } = {}) {
    const value = String(id || "");
    const validLocalId = (candidate) =>
      opaque
        ? safeString(candidate, 128) && OPAQUE_ID_PATTERN.test(candidate)
        : UUID_PATTERN.test(candidate);
    if (allowBare && validLocalId(value)) return value;
    const separator = value.indexOf(":");
    if (separator < 1) return null;
    const prefix = value.slice(0, separator);
    const localId = value.slice(separator + 1);
    if (prefix !== this.id) return null;
    return validLocalId(localId) ? localId : null;
  }

  async ownsResourceId(kind, id) {
    if (kind === "cron" && isCodexAutomationId(id)) {
      if (this.id !== "shoggoth" || this._state !== "started") return false;
      try {
        return (await this._codexAutomations().get(id)).id === id;
      } catch {
        return false;
      }
    }
    const localId = this._nativeResourceLocalId(id, {
      allowBare: kind === "kanban" || kind === "dashboard-run",
      opaque: kind === "dashboard-run",
    });
    if (!localId || this._state !== "started") return false;
    if (kind === "cron") {
      try {
        const result = await this._call("cron.job.get", { jobId: localId });
        return result.job.id === localId && this._profilesById.has(result.job.profileId);
      } catch {
        return false;
      }
    }
    if (kind === "kanban") {
      try {
        const result = await this._call("kanban.card.get", { cardId: localId });
        if (result.card.id === localId && this._profilesById.has(result.card.profileId))
          return true;
      } catch {
        /* It may be a board id rather than a card id. */
      }
      try {
        const result = await this._call("kanban.board.get", { boardId: localId });
        return result.board.id === localId && this._profilesById.has(result.board.profileId);
      } catch {
        return false;
      }
    }
    if (kind === "dashboard-run") {
      try {
        const result = await this._call("run.get", { runId: localId });
        return result.run.id === localId && this._profilesById.has(result.run.profileId);
      } catch {
        return false;
      }
    }
    return false;
  }

  _parseCronId(id) {
    const localId = this._nativeResourceLocalId(id);
    if (!localId) throw safeError(null, "CRON_JOB_ID_INVALID");
    return localId;
  }

  _cronScheduleToUi(schedule) {
    if (schedule.kind === "at") {
      return { kind: "at", at: new Date(schedule.at).toISOString() };
    }
    return structuredClone(schedule);
  }

  _cronScheduleFromUi(schedule, createdAt, previous = null) {
    if (!schedule || typeof schedule !== "object" || Array.isArray(schedule)) {
      throw safeError(null, "CRON_SCHEDULE_INVALID");
    }
    if (schedule.kind === "at") {
      const at = typeof schedule.at === "number" ? schedule.at : Date.parse(schedule.at);
      if (!Number.isSafeInteger(at) || at < 0) throw safeError(null, "CRON_SCHEDULE_INVALID");
      return { kind: "at", at };
    }
    if (schedule.kind === "every") {
      const anchorMs =
        Number.isSafeInteger(schedule.anchorMs) && schedule.anchorMs >= 0
          ? schedule.anchorMs
          : previous?.kind === "every"
            ? previous.anchorMs
            : createdAt;
      return { kind: "every", everyMs: schedule.everyMs, anchorMs };
    }
    if (schedule.kind === "cron") {
      return {
        kind: "cron",
        expr: schedule.expr,
        tz:
          typeof schedule.tz === "string" && schedule.tz.length > 0
            ? schedule.tz
            : previous?.kind === "cron"
              ? previous.tz
              : this.timeZone,
      };
    }
    throw safeError(null, "CRON_SCHEDULE_INVALID");
  }

  _cronCapabilityTags(value) {
    const tags = [
      "native",
      `schedule:${value.schedule.kind}`,
      `misfire:${value.misfirePolicy}`,
      `overlap:${value.overlapPolicy}`,
      `thread:${value.threadPolicy}`,
    ];
    if (value.workspace !== null) tags.push("workspace");
    return tags;
  }

  _assertCronJobProfile(value, expectedProfile = null) {
    const profile = this._assertKnownProfileId(value.profileId);
    if (expectedProfile && profile.id !== expectedProfile.id) {
      throw safeError(null, "CRON_PROFILE_MISMATCH");
    }
    return profile;
  }

  _assertPromptMeta(meta, prompt) {
    const bytes = Buffer.byteLength(prompt, "utf8");
    const hash = crypto.createHash("sha256").update(prompt, "utf8").digest("hex");
    if (meta.byteLength !== bytes || meta.sha256 !== hash) {
      throw safeError(null, "RESOURCE_CHANGED");
    }
  }

  _cronLastFields(values) {
    const latest =
      values
        .map((value) => this._mapCronRun(value))
        .sort(
          (left, right) =>
            (right.startedAt || 0) - (left.startedAt || 0) ||
            String(right.id).localeCompare(String(left.id)),
        )[0] || null;
    if (!latest) return {};
    return {
      lastRunAt: latest.startedAt,
      lastStatus: latest.status,
      ...(latest.outputDisposition ? { outputDisposition: latest.outputDisposition } : {}),
      ...(latest.error ? { lastError: latest.error } : {}),
    };
  }

  _mapCronJob(value, profile, prompt = undefined, last = {}) {
    const tags = this._cronCapabilityTags(value);
    const output = {
      id: `${this.id}:${value.id}`,
      backendId: this.id,
      agentId: profile.agentId,
      name: value.name,
      schedule: this._cronScheduleToUi(value.schedule),
      scheduleDisplay:
        value.schedule.kind === "cron"
          ? value.schedule.expr
          : value.schedule.kind === "every"
            ? `Every ${value.schedule.everyMs} ms`
            : new Date(value.schedule.at).toISOString(),
      enabled: value.enabled,
      state: value.enabled ? "scheduled" : "disabled",
      stateLabel: value.enabled ? "scheduled" : "disabled",
      ...(value.connectorMigrationRequired
        ? {
            connectorMigrationRequired: true,
            state: "migration-required",
            stateLabel: "migration-required",
            actions: { run: false },
          }
        : {}),
      deliver: value.deliveryTarget === "group" ? "group" : "chat",
      ...(value.deliveryTarget === "group" ? { deliveryTarget: "group" } : {}),
      ...(value.watch === undefined ? {} : { watch: value.watch }),
      ...(value.modelSelection === undefined ? {} : { modelSelection: value.modelSelection }),
      ...(value.modelSelection ? { model: value.modelSelection.model } : {}),
      ...(value.systemManaged
        ? {
            actions: {
              edit: false,
              toggle: false,
              delete: false,
              run: false,
              reason: "system-managed",
            },
          }
        : {}),
      createdAt: value.createdAt,
      nextRunAt: value.nextRunAt,
      backendDetails: {
        capabilityTags: [...tags],
        raw: {
          workspace: value.workspace,
          misfirePolicy: value.misfirePolicy,
          maxCatchUp: value.maxCatchUp,
          overlapPolicy: value.overlapPolicy,
          threadPolicy: value.threadPolicy,
          threadId: value.threadId,
        },
      },
      rawCapabilities: tags,
      ...last,
    };
    if (prompt !== undefined) output.prompt = prompt;
    return output;
  }

  getInspirationCapabilities() {
    return {
      execute: this._state === "started",
      session: true,
      respond: true,
      cancel: true,
      reason: this._state === "started" ? null : "backend-unavailable",
    };
  }

  async webSettingsCall(method, params) {
    return webSettingsProtocol.validateResult(
      await this._call(method, webSettingsProtocol.validateParams(method, params)),
    );
  }

  // Internal desktop claim only. Never forward this via the REST-accessible
  // proactiveCall method, which has a separate, closed request vocabulary.
  async claimDesktopCron(receipt) {
    if (typeof receipt !== "string" || !/^[a-f0-9]{64}$/u.test(receipt)) return { accepted: false };
    return this._call("notification.cron.claim", { receipt });
  }

  async proactiveCall(method, params) {
    const {
      validateParams,
      validateResult,
    } = require("../agent-service/proactive-service-protocol");
    const canonical = validateParams(method, params);
    return validateResult(method, await this._call(method, canonical), canonical);
  }

  async _groupChatCall(method, params) {
    const { validateParams, validateResult } = require("../agent-service/group-chat-protocol");
    const { unpackGroupResponse } = require("../group-response-pages");
    const canonical = validateParams(method, params);
    const result = await unpackGroupResponse(
      method,
      canonical,
      await this._call(method, canonical),
      (input) => this._call("group.response.read", validateParams("group.response.read", input)),
    );
    return validateResult(method, result, canonical);
  }

  async listGroupChats({ includeArchived = false } = {}) {
    if (this._state === "starting") {
      const preview = this._ensureColdPreview()?.listGroupChats({ includeArchived });
      if (preview) return preview;
    }
    return this._groupChatCall("group.list", { includeArchived });
  }
  getRecentGroupArtifacts({ sinceMs, limit, backendIds }) {
    return this._groupChatCall("group.artifacts.list", { sinceMs, limit, backendIds });
  }
  listGroupChatHostMembers() {
    return this._groupChatCall("group.hosts.list", {});
  }
  testGroupChatHost(peer) {
    return this._groupChatCall("group.host.test", { peer });
  }
  async getGroupChat(groupId) {
    if (this._state === "starting") {
      const preview = this._ensureColdPreview()?.getGroupChat(groupId);
      if (preview) return preview;
    }
    return this._groupChatCall("group.get", { groupId });
  }
  createGroupChat(input) {
    return this._groupChatCall("group.create", {
      operationId: input?.operationId,
      name: input?.name,
      purpose: input?.purpose ?? "",
      members: input?.members,
    });
  }
  updateGroupChat(groupId, input) {
    return this._groupChatCall("group.update", {
      groupId,
      expectedMetadataRevision: input?.expectedMetadataRevision,
      patch: input?.patch,
    });
  }
  addGroupChatMember(groupId, input) {
    return this._groupChatCall("group.members.add", {
      groupId,
      expectedRosterRevision: input?.expectedRosterRevision,
      ...(Object.hasOwn(input ?? {}, "member") ? { member: input.member } : {}),
      ...(Object.hasOwn(input ?? {}, "members") ? { members: input.members } : {}),
    });
  }
  updateGroupChatMembers(groupId, input) {
    return this._groupChatCall("group.members.update", {
      groupId,
      ownerScope: input?.ownerScope,
      expectedRosterRevision: input?.expectedRosterRevision,
      addMembers: input?.addMembers,
      removeMemberIds: input?.removeMemberIds,
    });
  }
  getGroupChatMemberModels(groupId, memberId) {
    return this._groupChatCall("group.member.models", { groupId, memberId });
  }
  setGroupChatMemberModel(groupId, input) {
    return this._groupChatCall("group.members.model", {
      groupId,
      expectedRosterRevision: input?.expectedRosterRevision,
      memberId: input?.memberId,
      modelSelection: input?.modelSelection,
    });
  }
  removeGroupChatMember(groupId, input) {
    return this._groupChatCall("group.members.remove", {
      groupId,
      expectedRosterRevision: input?.expectedRosterRevision,
      memberId: input?.memberId,
    });
  }
  getGroupChatMemberRole(groupId, memberId, query = {}) {
    return this._groupChatCall("group.member.role", {
      groupId,
      memberId,
      ...(query.document === undefined ? {} : { document: query.document }),
      ...(query.revision === undefined ? {} : { revision: query.revision }),
      ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
    });
  }
  getGroupChatMemberRoleHistory(groupId, memberId, query = {}) {
    return this._groupChatCall("group.member.role.history", {
      groupId,
      memberId,
      before: query.before ?? null,
      limit: query.limit ?? 20,
    });
  }
  async listGroupChatMessages(groupId, query = {}) {
    if (this._state === "starting") {
      const preview = this._ensureColdPreview()?.listGroupChatMessages(groupId, query);
      if (preview) return preview;
    }
    return this._groupChatCall("group.history", {
      groupId,
      afterSeq: query.afterSeq ?? null,
      beforeSeq: query.beforeSeq ?? null,
      limit: query.limit ?? 50,
      ...(query.afterRevision === undefined ? {} : { afterRevision: query.afterRevision }),
    });
  }
  readGroupChatMessage(groupId, input) {
    return this._groupChatCall("group.message.read", {
      groupId,
      seq: input?.seq,
      offset: input?.offset ?? 0,
      digest: input?.digest ?? null,
      ...Object.fromEntries(
        ["part", "ownerScope", "messageId"]
          .filter((key) => input?.[key] !== undefined)
          .map((key) => [key, input[key]]),
      ),
    });
  }
  searchGroupChatMessages(groupId, query = {}) {
    return this._groupChatCall("group.search", {
      groupId,
      query: query.query,
      discussionId: query.discussionId ?? null,
      authorKind: query.authorKind ?? null,
      memberId: query.memberId ?? null,
      cursor: query.cursor ?? null,
      limit: query.limit ?? 20,
    });
  }
  reconcileGroupChatExecution(groupId, input) {
    return this._groupChatCall("group.execution.reconcile", { groupId, target: input?.target });
  }
  sendGroupChatMessage(groupId, input) {
    return this._groupChatCall("group.send", {
      groupId,
      clientMessageId: input?.clientMessageId,
      body: input?.body,
      mentions: input?.mentions ?? [],
      replyTo: input?.replyTo ?? null,
      ...(input?.taskId !== undefined ? { taskId: input.taskId } : {}),
      ...Object.fromEntries(
        ["requestMode", "discussionId", "summaryMemberId", "ownerScope", "expectedPolicyVersion"]
          .filter((key) => input?.[key] !== undefined)
          .map((key) => [key, input[key]]),
      ),
      attachments: input?.attachments ?? [],
    });
  }
  lookupGroupChatSend(groupId, query) {
    return this._groupChatCall("group.send.lookup", {
      groupId,
      clientMessageId: query?.clientMessageId,
      ...Object.fromEntries(
        ["payloadDigest", "ownerScope"]
          .filter((key) => query?.[key] !== undefined)
          .map((key) => [key, query[key]]),
      ),
    });
  }
  stopGroupChatDiscussion(groupId) {
    return this._groupChatCall("group.discussion.stop", { groupId });
  }
  stopGroupChatMember(groupId, input) {
    return this._groupChatCall("group.members.stop", { groupId, memberId: input?.memberId });
  }
  retryGroupChatTurn(groupId, input) {
    return this._groupChatCall("group.turn.retry", {
      groupId,
      memberId: input?.memberId,
      operationId: input?.operationId,
    });
  }
  respondGroupChatInteraction(groupId, input) {
    return this._groupChatCall("group.interaction.respond", {
      groupId,
      target: input?.target,
      requestId: input?.requestId,
      response: input?.response,
      operationId: input?.operationId,
    });
  }
  deleteGroupChat(groupId, input) {
    return this._groupChatCall("group.delete", {
      groupId,
      expectedMetadataRevision: input.expectedMetadataRevision,
      ...(Object.hasOwn(input, "force") ? { force: input.force } : {}),
      ...(Object.hasOwn(input, "ownerScope") ? { ownerScope: input.ownerScope } : {}),
    });
  }
  getGroupChatDiagnostics() {
    return this._groupChatCall("group.diagnostics", {});
  }

  async _inspirationCall(method, params) {
    const result = await this._call(method, params);
    const decorate = (execution) =>
      execution && {
        ...execution,
        sessionHref: execution.sessionKey
          ? `/chat?backend=${encodeURIComponent(execution.backendId)}&session=${encodeURIComponent(
              ["openclaw", "hermes"].includes(execution.backendId)
                ? execution.sessionKey
                : gatewaySessionKey(execution.agentId, execution.sessionKey),
            )}`
          : null,
      };
    if (result.idea) result.idea.latestExecution = decorate(result.idea.latestExecution);
    if (result.acceptedExecution) result.acceptedExecution = decorate(result.acceptedExecution);
    if (result.items)
      for (const idea of result.items) idea.latestExecution = decorate(idea.latestExecution);
    if (result.executions) result.executions = result.executions.map(decorate);
    return result;
  }

  listInspirations(query) {
    return this._inspirationCall("inspiration.list", query);
  }
  getInspirationCounts() {
    return this._call("inspiration.counts", {});
  }
  async followUp(method, params) {
    require("../agent-service/follow-up-protocol").validateParams(method, params);
    this._profileForManagedAgent(params.agentId);
    if ((method === "followUp.detail" || method === "followUp.list") && params.sessionKey) {
      const prefix = `agent:${params.agentId}:`;
      if (!params.sessionKey.startsWith(prefix))
        throw Object.assign(new Error("Follow-up not found"), { code: "WATCH_NOT_FOUND" });
      params = { ...params, sessionKey: params.sessionKey.slice(prefix.length) };
    }
    const result = await this._call(method, params);
    if (
      method === "followUp.capabilities" ||
      require("../agent-service/follow-up-protocol").GRANTS.has(method)
    )
      return result;
    const decorate = (item) => ({
      ...item,
      sessionKey: gatewaySessionKey(params.agentId, item.sessionKey),
    });
    return result.items
      ? { ...result, items: result.items.map(decorate) }
      : { item: decorate(result.item) };
  }

  async watchNoticeTarget(eventId) {
    const params = require("../agent-service/condition-watch-protocol").validateParams(
      "watch.noticeTarget",
      { eventId },
    );
    const { agentId, sessionKey } = await this._call("watch.noticeTarget", params);
    this._profileForManagedAgent(agentId);
    return {
      kind: "chat",
      backendId: this.id,
      agentId,
      sessionKey: gatewaySessionKey(agentId, sessionKey),
    };
  }

  async getRecentConditionWatchActivities({ sinceMs = 0 } = {}) {
    const items = [];
    let cursor = null;
    do {
      const page = await this._call("watch.activities", { sinceMs, cursor, limit: 50 });
      for (const hit of page.items) {
        items.push({
          id: `condition_watch:${this.id}:${hit.id}`,
          kind: "condition_watch",
          backendId: this.id,
          occurredAt: hit.occurredAt,
          title: hit.title,
          summary: hit.summary,
          agentId: hit.agentId ?? undefined,
          severity: "success",
          ...(hit.summary && {
            sources: hit.sources ?? [],
            conversation: watchActivityConversation(hit),
          }),
        });
      }
      const next = page.nextCursor;
      if (
        cursor &&
        next &&
        (next.at > cursor.at || (next.at === cursor.at && next.id >= cursor.id))
      ) {
        throw safeError(null, "CURSOR_NOT_ADVANCING");
      }
      cursor = next;
    } while (cursor);
    return items;
  }
  getInspirationAgentStats(agents) {
    return this._inspirationCall("inspiration.agent-stats", { agents });
  }
  async getRecentInspirationActivities({ sinceMs = 0, limit = 5000 } = {}) {
    const items = [];
    let cursor = null;
    const cap = Math.max(1, Math.min(5000, limit));
    do {
      const page = await this._call("inspiration.activities", {
        sinceMs,
        cursor,
        limit: Math.min(50, cap - items.length),
      });
      items.push(...page.items.map(inspirationExecutionToActivity));
      cursor = page.hasMore ? page.nextCursor : null;
    } while (cursor && items.length < cap);
    return { supported: true, items, truncated: cursor !== null };
  }
  getInspirationGrowth() {
    return this._inspirationCall("inspiration.growth.get", {});
  }
  updateInspirationGrowth(input) {
    return this._inspirationCall("inspiration.growth.set", input);
  }
  getInspiration(id) {
    return this._inspirationCall("inspiration.get", { id });
  }
  createInspiration(input) {
    return this._inspirationCall("inspiration.create", input);
  }
  importInspirations(input) {
    return this._inspirationCall("inspiration.import", input);
  }
  writeInspirationMedia(input) {
    return this._inspirationCall("inspiration.media.write", input);
  }
  referenceChatLocalFile(input) {
    return this._inspirationCall("inspiration.media.reference", input);
  }
  async chatLocalFilePath(id) {
    return (await this._inspirationCall("inspiration.media.local-path", { id })).path;
  }
  readInspirationMedia(input) {
    return this._inspirationCall("inspiration.media.read", input);
  }
  updateInspiration(id, input) {
    return this._inspirationCall("inspiration.update", { ...input, id });
  }
  deleteInspiration(id, input) {
    return this._inspirationCall("inspiration.delete", { ...input, id });
  }
  getInspirationExecutions(id, query) {
    return this._inspirationCall("inspiration.executions", { ...query, id });
  }
  getInspirationActivityBinding(id, runId) {
    return this._call("inspiration.activity.binding", { id, runId });
  }

  async getInspirationHistory(execution) {
    const profile = this._profilesByAgent.get(execution.agentId);
    if (profile?.id !== execution.profileId) {
      throw safeError(null, "INSPIRATION_BINDING_INVALID");
    }
    // The Service has verified the exact Session binding. Reading a card must
    // also work before the user has ever opened Chat or populated its cache.
    const items = (
      await this._page("chat.history", { sessionKey: execution.sessionKey }, "messages", {
        newestFirst: true,
        maxBytes: MAX_CHAT_HISTORY_BYTES,
        maxItems: MAX_HISTORY_ITEMS,
      })
    ).filter((item) => item.runId === execution.runId);
    const messages = reassembleHistory(items);
    const errorIds = new Set(
      items
        .filter((item) => item.type === "error" && item.role === "system")
        .map((item) => item.fragment?.messageId || item.payload?.message?.id),
    );
    const error = messages.findLast(
      (message) => errorIds.has(message.id) && message.role === "system",
    );
    const descriptor = this.runtimeCliAuth.get(profile.runtimeAccountId);
    return {
      messages,
      exactRun: true,
      local: true,
      errorMessage: error
        ? error.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("")
        : null,
      runtimeHome: descriptor?.processHome || os.homedir(),
    };
  }
  respondInspiration(id, input) {
    return this._inspirationCall("inspiration.respond", { ...input, id });
  }
  cancelInspiration(id, input) {
    return this._inspirationCall("inspiration.cancel", { ...input, id });
  }

  async getExternalInspirationSessionRoute(input) {
    const result = await this._call("inspiration.session.get", input);
    if (!result.origin) return null;
    const target = { ...input, inspirationId: result.origin.inspirationId };
    return {
      origin: result.origin,
      projectHistory: (history) => this.projectExternalInspirationHistory(input, history),
      sendMessage: (key, message, runId, hooks, opts) => {
        if (key !== target.sessionKey) throw safeError(null, "INSPIRATION_BINDING_INVALID");
        return this.sendExternalInspirationMessage(target, message, runId, hooks, opts);
      },
      watchSession: (key, hooks, opts) => {
        if (key !== target.sessionKey) throw safeError(null, "INSPIRATION_BINDING_INVALID");
        return this.watchExternalInspirationSession(target, hooks, opts);
      },
      abortChat: (key) => this._controlExternalInspirationSession(target, key, null),
      respondChatPrompt: (key, data) => this._controlExternalInspirationSession(target, key, data),
    };
  }

  _assertExternalInspirationExecution(target, idea, runId = null) {
    const execution = idea?.latestExecution;
    if (
      idea?.id !== target.inspirationId ||
      !execution ||
      execution.ideaId !== target.inspirationId ||
      execution.profileId !== null ||
      execution.agentId !== target.agentId ||
      execution.backendId !== target.backendId ||
      execution.sessionKey !== target.sessionKey ||
      (runId !== null && execution.runId !== runId)
    ) {
      throw safeError(null, "INSPIRATION_BINDING_INVALID");
    }
    return execution;
  }

  async projectExternalInspirationHistory(target, history) {
    const {
      inspirationHistoryText,
      projectInspirationHistory,
    } = require("./inspiration-chat-history");
    if (
      !Array.isArray(history?.messages) ||
      !history.messages.some((message) => inspirationHistoryText(message))
    )
      return history;
    const readProjections = (params) =>
      this._page("inspiration.session.messages", params, "items", {
        pageLimit: 50,
        maxBytes: MAX_HISTORY_BYTES,
        maxItems: MAX_HISTORY_ITEMS,
      });
    const projections =
      target.backendId === "openclaw"
        ? await readProjections({ ...target, includeChatSend: true }).catch((error) => {
            // Older Services accept only the original display projection request.
            if (error?.code !== "INSPIRATION_INVALID") throw error;
            return readProjections(target);
          })
        : await readProjections(target);
    return projectInspirationHistory(history, projections);
  }

  async _loadExternalInspirationExecution(target, runId = null, idea = null) {
    const accepted =
      idea === null ? null : this._assertExternalInspirationExecution(target, idea, runId);
    if (accepted && !["waiting_input", "waiting_approval"].includes(accepted.status))
      return accepted;
    const result = await this._call("inspiration.session.execution", {
      backendId: target.backendId,
      agentId: target.agentId,
      sessionKey: target.sessionKey,
      runId: runId ?? accepted?.runId ?? null,
    });
    const execution = this._assertExternalInspirationExecution(
      target,
      { id: target.inspirationId, latestExecution: result.execution },
      runId ?? accepted?.runId ?? null,
    );
    if (accepted && execution.id !== accepted.id)
      throw safeError(null, "INSPIRATION_BINDING_INVALID");
    return execution;
  }

  async _controlExternalInspirationSession(target, key, data) {
    if (key !== target.sessionKey) throw safeError(null, "INSPIRATION_BINDING_INVALID");
    const execution = await this._loadExternalInspirationExecution(target);
    if (data === null)
      return this.cancelInspiration(target.inspirationId, {
        operationId: `cancel-${this.randomUUID()}`,
        runId: execution.runId,
      });
    const attention = execution.attention;
    if (!attention?.active || attention.request.requestId !== data.requestId) {
      throw safeError(null, "INSPIRATION_REQUEST_EXPIRED");
    }
    let response;
    try {
      response = validateInteractiveResponseV1(
        attention.request,
        attention.request.fields.length === 0
          ? { choice: data.choice }
          : { action: data.action, answers: data.answers },
      );
    } catch {
      throw safeError(null, "INSPIRATION_INVALID");
    }
    return this.respondInspiration(target.inspirationId, {
      operationId: `respond-${this.randomUUID()}`,
      runId: execution.runId,
      requestId: data.requestId,
      response,
    });
  }

  async sendExternalInspirationMessage(target, message, clientRunId, hooks = {}, opts = {}) {
    if (Array.isArray(opts.attachments) && opts.attachments.length > 0) {
      throw new Error("灵感会话暂不支持附件");
    }
    if (opts.signal?.aborted) return;
    const generation = this._generation;
    const sent = await this._call("inspiration.session.send", {
      backendId: target.backendId,
      agentId: target.agentId,
      sessionKey: target.sessionKey,
      operationId: sendOperationId(
        `${target.backendId}:${target.sessionKey}`,
        clientRunId,
        this.randomUUID,
      ),
      prompt: String(message),
    });
    opts.onAccepted?.();
    const execution = await this._loadExternalInspirationExecution(target, null, sent.idea);
    return this._observeExternalInspirationExecution(target, execution, hooks, opts, generation);
  }

  async watchExternalInspirationSession(target, hooks = {}, opts = {}) {
    if (opts.signal?.aborted) return;
    const generation = this._generation;
    const execution = await this._loadExternalInspirationExecution(target);
    if (opts.signal?.aborted || generation !== this._generation) return;
    // Historical terminal messages belong to the real backend's history.
    // Clear stale generation controls without replaying final/error text and
    // triggering another history refresh. Unknown is not evidence of idleness.
    if (!ACTIVE_RUN_STATUSES.has(execution.status)) {
      const kind = TERMINAL_RUN_STATUSES.has(execution.status) ? "idle" : "needs_verification";
      this._invokeHook(hooks, "status", { kind, text: kind });
      return;
    }
    return this._observeExternalInspirationExecution(target, execution, hooks, opts, generation);
  }

  _externalInspirationPrompt(attention) {
    const request = structuredClone(attention.request);
    if (request.fields.length !== 0) return request;
    const message = [
      request.message,
      attention.command !== null ? `命令：\n${attention.command}` : null,
      attention.cwd !== null ? `工作目录：\n${attention.cwd}` : null,
      attention.details !== null ? `审批详情：\n${attention.details}` : null,
    ]
      .filter((value) => value !== null && value !== "")
      .join("\n\n");
    if (
      message.isWellFormed() &&
      !message.includes("\0") &&
      Buffer.byteLength(JSON.stringify(message), "utf8") <= 16 * 1024
    )
      return { ...request, message };
    const approvalChoices = request.approvalChoices.filter(
      (choice) => choice === "deny" || choice === "cancel",
    );
    if (approvalChoices.length === 0) throw safeError(null, "INSPIRATION_RESPONSE_INVALID");
    const {
      approvalDetails: _hiddenDetails,
      approvalOptions: _hiddenOptions,
      ...safeRequest
    } = request;
    return {
      ...safeRequest,
      approvalChoices,
      message: "审批详情无法在此会话中完整显示。请返回灵感卡片查看；这里仅可拒绝或取消。",
    };
  }

  async _observeExternalInspirationExecution(target, execution, hooks, opts, generation) {
    const runId = execution.runId;
    let lastStatus = null;
    let lastSummary = null;
    let requestId = null;
    let errors = 0;
    // Only observe the execution persisted by the Service. Never dispatch a
    // second backend chat.send, or read unrelated Session history for recovery.
    while (!opts.signal?.aborted && generation === this._generation) {
      if (execution.status !== lastStatus) {
        lastStatus = execution.status;
        this._invokeHook(hooks, "status", { kind: lastStatus, text: lastStatus });
      }
      const pending = execution.attention?.active
        ? this._externalInspirationPrompt(execution.attention)
        : null;
      if (requestId && requestId !== pending?.requestId)
        this._invokeHook(hooks, "promptExpire", { requestId });
      if (pending && pending.requestId !== requestId) this._invokeHook(hooks, "prompt", pending);
      requestId = pending?.requestId || null;
      if (execution.resultSummary !== null && execution.resultSummary !== lastSummary) {
        lastSummary = execution.resultSummary;
        this._invokeHook(hooks, "delta", lastSummary);
      }
      if (
        !["queued", "starting", "running", "waiting_input", "waiting_approval"].includes(
          execution.status,
        )
      ) {
        if (requestId) this._invokeHook(hooks, "promptExpire", { requestId });
        if (execution.status === "completed" || execution.status === "canceled") {
          this._invokeHook(hooks, "final", execution.resultSummary || "", false, {
            runId,
            notificationCategory: "inspiration",
            ...(execution.status === "canceled" ? { stopReason: "cancelled" } : {}),
          });
        } else {
          this._invokeHook(
            hooks,
            "error",
            `灵感任务未完成 (${execution.errorCode || execution.status})`,
          );
        }
        this._readyNotifier?.();
        return;
      }
      await this.delay(Math.max(100, this.pollIntervalMs));
      if (opts.signal?.aborted || generation !== this._generation) return;
      try {
        execution = await this._loadExternalInspirationExecution(target, runId);
        errors = 0;
      } catch (error) {
        errors += 1;
        if (error?.code === "INSPIRATION_BINDING_INVALID" || errors >= this.maxPollErrors)
          throw error;
      }
    }
  }

  async startExternalInspiration(id, input) {
    if (!["openclaw", "hermes"].includes(input.backendId)) {
      throw safeError(null, "INSPIRATION_UNSUPPORTED");
    }
    if (!this._isServiceReady(await this._call("service.status", {}))) {
      throw safeError(null, "INSPIRATION_UNAVAILABLE");
    }
    const result = await this._inspirationCall("inspiration.start", { ...input, id });
    const execution = result.idea.latestExecution;
    if (
      !execution ||
      execution.profileId !== null ||
      execution.backendId !== input.backendId ||
      execution.agentId !== input.agentId
    )
      throw safeError(null, "INSPIRATION_BINDING_INVALID");
    return result;
  }

  async startInspiration(id, input) {
    const profile = this._profilesByAgent.get(input.agentId);
    if (!profile || input.backendId !== this.id || !this.getInspirationCapabilities().execute) {
      throw safeError(null, "INSPIRATION_UNSUPPORTED");
    }
    this._assertRuntimeEnabled(profile);
    const result = await this._inspirationCall("inspiration.start", { ...input, id });
    const execution = result.idea.latestExecution;
    if (
      !execution ||
      execution.profileId !== profile.id ||
      execution.backendId !== this.id ||
      execution.agentId !== profile.agentId
    )
      throw safeError(null, "INSPIRATION_BINDING_INVALID");
    await this._syncFederationTargetSession(
      { profileId: profile.id, sessionKey: execution.sessionKey },
      this._generation,
    );
    this._readyNotifier?.();
    return result;
  }

  _codexAutomations() {
    if (!this.codexAutomationBackend)
      this.codexAutomationBackend = new CodexAutomationBackend(this);
    return this.codexAutomationBackend;
  }

  getCodexAutomationSource() {
    return this._codexAutomations().source();
  }
  getCodexAutomationModels() {
    return this._codexAutomations().models();
  }
  controlCronRun(id, input) {
    if (!isCodexAutomationId(id)) throw safeError(null, "CODEX_AUTOMATION_RUN_UNSUPPORTED");
    return this._codexAutomations().control(id, input);
  }
  async getCronRunResult(id, runId) {
    if (isCodexAutomationId(id)) return this._codexAutomations().result(id, runId);
    if (typeof runId !== "string" || !runId) return { source: "none" };
    const target = await this._loadCronTarget(id);
    const values = await this._cronRunsForDelivery(target);
    const match = values.find((value) => value.run.id === runId);
    return this._readCronDelivery(target, match);
  }

  async getCronJobs(options = {}) {
    this._assertDomainReady();
    const rows = [];
    let aggregate = { bytes: 0, items: 0 };
    let outputAggregate = { bytes: 0, items: 0 };
    for (const profile of this._profilesByAgent.values()) {
      const values = await this._domainPage(
        "cron.job.list",
        { profileId: profile.id, enabled: null },
        "jobs",
      );
      aggregate = this._assertDomainAggregate(values, aggregate.bytes, aggregate.items);
      for (const value of values) {
        this._assertCronJobProfile(value, profile);
        const runValues = await this._cronRunsForJob(value.id, profile);
        aggregate = this._assertDomainAggregate(runValues, aggregate.bytes, aggregate.items);
        let prompt;
        if (options.includePrompt === true) {
          prompt = await this._readDomainContent(
            "cron.job.prompt.read",
            { jobId: value.id },
            value.promptMeta,
          );
        }
        const row = this._mapCronJob(value, profile, prompt, this._cronLastFields(runValues));
        outputAggregate = this._assertDomainAggregate(
          [row],
          outputAggregate.bytes,
          outputAggregate.items,
        );
        rows.push(row);
      }
    }
    if (this.id === "shoggoth") {
      const source = await this.getCodexAutomationSource();
      if (source.available)
        rows.push(...(await this._codexAutomations().list(options.includePrompt === true)));
    }
    return rows.sort(
      (left, right) => left.name.localeCompare(right.name) || left.id.localeCompare(right.id),
    );
  }

  async _loadCronTarget(id) {
    this._assertDomainReady();
    const jobId = this._parseCronId(id);
    const result = await this._call("cron.job.get", { jobId });
    if (result.job.id !== jobId) throw safeError(null, "CRON_JOB_ID_INVALID");
    const profile = this._assertCronJobProfile(result.job);
    return { jobId, job: result.job, profile };
  }

  async getCronJob(id, options = {}) {
    if (isCodexAutomationId(id))
      return this._codexAutomations().get(id, options.includePrompt === true);
    const target = await this._loadCronTarget(id);
    const runValues = await this._cronRunsForTarget(target);
    let prompt;
    if (options.includePrompt === true) {
      prompt = await this._readDomainContent(
        "cron.job.prompt.read",
        { jobId: target.jobId },
        target.job.promptMeta,
      );
    }
    return this._mapCronJob(target.job, target.profile, prompt, this._cronLastFields(runValues));
  }

  async getCronModels(agentId) {
    const defaultBindingOnly =
      this.getNativeRuntimeConfig?.()?.flags?.runtimeConversationHandoff === false;
    const { models, runtimes, selection } = await this.getAgentDefaultModels(agentId, {
      defaultBindingOnly,
    });
    const { model, bindingId, modelProviderRef } = selection;
    return {
      models,
      runtimes,
      ...(model
        ? {
            defaultSelection: {
              model,
              bindingId,
              ...(modelProviderRef ? { modelProviderRef } : {}),
            },
          }
        : {}),
    };
  }

  async createCronJob(spec = {}) {
    if (spec.origin === "codex-desktop") return this._codexAutomations().create(spec);
    this._rejectUnsupportedTaskFields(
      spec,
      new Set([
        "agentId",
        "profileId",
        "name",
        "prompt",
        "enabled",
        "workspace",
        "schedule",
        "misfirePolicy",
        "maxCatchUp",
        "overlapPolicy",
        "threadPolicy",
        "threadId",
        "watch",
        "backendId",
        "modelSelection",
      ]),
      "CRON_CREATE_UNSUPPORTED",
    );
    if (spec.backendId !== undefined && spec.backendId !== this.id) {
      throw safeError(null, "PROFILE_NOT_FOUND");
    }
    const profile = this._domainProfile({
      ...this._profileSelectors(spec),
    });
    const createdAt = this.now();
    const prompt = String(spec.prompt || "");
    const schedule = this._cronScheduleFromUi(spec.schedule, createdAt);
    const threadPolicy = spec.threadPolicy || "continue";
    const threadId = threadPolicy === "new" ? null : spec.threadId;
    const mutation = {
      operationId: `cron-create-${this.randomUUID()}`,
      name: String(spec.name || ""),
      enabled: spec.enabled !== false,
      profileId: profile.id,
      prompt,
      workspace: spec.workspace === undefined ? null : spec.workspace,
      schedule,
      misfirePolicy: spec.misfirePolicy || "latest",
      maxCatchUp: spec.maxCatchUp === undefined ? 1 : spec.maxCatchUp,
      overlapPolicy: spec.overlapPolicy || "skip",
      threadPolicy,
      threadId: threadId === undefined ? null : threadId,
      ...(spec.watch === undefined ? {} : { watch: spec.watch }),
      ...(spec.modelSelection === undefined ? {} : { modelSelection: spec.modelSelection }),
      createdAt,
    };
    const result = await this._call("cron.job.create", mutation);
    this._assertCronJobProfile(result.job, profile);
    this._assertPromptMeta(result.job.promptMeta, prompt);
    if (
      !fieldsMatch(result.job, {
        name: mutation.name,
        enabled: mutation.enabled,
        profileId: mutation.profileId,
        workspace: mutation.workspace,
        schedule: mutation.schedule,
        misfirePolicy: mutation.misfirePolicy,
        maxCatchUp: mutation.maxCatchUp,
        overlapPolicy: mutation.overlapPolicy,
        threadPolicy: mutation.threadPolicy,
        threadId: mutation.threadId,
        ...(mutation.watch === undefined ? {} : { watch: mutation.watch }),
        ...(mutation.modelSelection === undefined
          ? {}
          : { modelSelection: mutation.modelSelection }),
        createdAt,
        updatedAt: createdAt,
      })
    )
      throw safeError(null, "CRON_MUTATION_BINDING_INVALID");
    return this._mapCronJob(result.job, profile, prompt);
  }

  async updateCronJob(id, patch = {}) {
    if (isCodexAutomationId(id)) return this._codexAutomations().update(id, patch);
    const target = await this._loadCronTarget(id);
    this._rejectUnsupportedTaskFields(
      patch,
      new Set([
        "name",
        "prompt",
        "enabled",
        "workspace",
        "schedule",
        "misfirePolicy",
        "maxCatchUp",
        "overlapPolicy",
        "threadPolicy",
        "threadId",
        "watch",
        "modelSelection",
      ]),
      "CRON_PATCH_UNSUPPORTED",
    );
    const keys = Object.keys(patch).filter((key) => patch[key] !== undefined);
    if (keys.length === 0) throw safeError(null, "CRON_PATCH_INVALID");
    const createdAt = this.now();
    if (Object.hasOwn(patch, "enabled")) {
      if (keys.length !== 1) throw safeError(null, "CRON_PATCH_MIXED_UNSUPPORTED");
      const result = await this._call("cron.job.enabled.set", {
        operationId: `cron-enabled-${this.randomUUID()}`,
        jobId: target.jobId,
        enabled: patch.enabled,
        createdAt,
      });
      this._assertCronJobProfile(result.job, target.profile);
      if (result.job.id !== target.jobId) throw safeError(null, "CRON_JOB_ID_INVALID");
      if (result.job.enabled !== patch.enabled) {
        throw safeError(null, "CRON_MUTATION_BINDING_INVALID");
      }
      return this._mapCronJob(result.job, target.profile);
    }
    const update = {};
    for (const key of keys) {
      update[key] =
        key === "schedule"
          ? this._cronScheduleFromUi(patch.schedule, createdAt, target.job.schedule)
          : patch[key];
    }
    if (Object.hasOwn(update, "threadPolicy")) {
      if (update.threadPolicy === "new") update.threadId = null;
      else if (!Object.hasOwn(update, "threadId")) {
        if (target.job.threadPolicy === update.threadPolicy && target.job.threadId !== null) {
          update.threadId = target.job.threadId;
        } else {
          // A null continue binding lets the Service resolve the one durable
          // job-scoped threadSource. Legacy explicit bindings remain readable.
          update.threadId = null;
        }
      }
    }
    const result = await this._call("cron.job.update", {
      operationId: `cron-update-${this.randomUUID()}`,
      jobId: target.jobId,
      patch: update,
      createdAt,
    });
    this._assertCronJobProfile(result.job, target.profile);
    if (result.job.id !== target.jobId) throw safeError(null, "CRON_JOB_ID_INVALID");
    if (typeof update.prompt === "string")
      this._assertPromptMeta(result.job.promptMeta, update.prompt);
    const scalarUpdate = { ...update };
    delete scalarUpdate.prompt;
    if (!fieldsMatch(result.job, scalarUpdate)) {
      throw safeError(null, "CRON_MUTATION_BINDING_INVALID");
    }
    return this._mapCronJob(
      result.job,
      target.profile,
      typeof update.prompt === "string" ? update.prompt : undefined,
    );
  }

  async deleteCronJob(id) {
    if (isCodexAutomationId(id)) throw safeError(null, "CODEX_AUTOMATION_RUN_UNSUPPORTED");
    const target = await this._loadCronTarget(id);
    const result = await this._call("cron.job.delete", {
      operationId: `cron-delete-${this.randomUUID()}`,
      jobId: target.jobId,
      createdAt: this.now(),
    });
    if (result.jobId !== target.jobId || result.deleted !== true) {
      throw safeError(null, "CRON_JOB_ID_INVALID");
    }
  }

  _mapCronRun(value, { publishedGroupSummary = false } = {}) {
    const run = value.run;
    let status;
    if (run.status === "completed") status = "ok";
    else if (run.status === "skipped") status = "skipped";
    else if (["failed", "canceled", "interrupted"].includes(run.status)) status = "error";
    else status = "running";
    const startedAt = run.startedAt === null ? value.createdAt : run.startedAt;
    const groupBound = value.deliveryTarget === "group";
    const groupChat = value.groupReply && {
      groupId: value.groupReply.groupId,
      ownerScope: value.groupReply.ownerScope,
    };
    const output = {
      id: run.id,
      kind: value.kind,
      startedAt,
      finishedAt: run.finishedAt,
      status,
      error: run.errorCode || undefined,
      summary:
        value.cronOutput?.disposition === "silent"
          ? undefined
          : publishedGroupSummary && groupBound && status === "ok"
            ? value.groupReply?.preview
            : run.resultSummary || value.replyPreview || undefined,
      ...(value.scheduleRecovery
        ? {
            scheduleRecovery: {
              ...value.scheduleRecovery,
              scheduledAt: value.createdAt,
              startedAt: run.startedAt,
            },
          }
        : {}),
      ...(value.cronOutput
        ? {
            outputDisposition: value.cronOutput.disposition,
            ...(value.cronOutput.disposition === "silent"
              ? { deliveryStatus: "suppressed", deliverySuppressionReason: value.cronOutput.reason }
              : {}),
          }
        : {}),
      ...(value.sessionKey
        ? {
            sessionKey: gatewaySessionKey(
              this._assertKnownProfileId(run.profileId).agentId,
              value.sessionKey,
            ),
          }
        : {}),
      ...(groupBound ? { deliveryTarget: "group" } : {}),
      ...(groupChat ? { groupChat } : {}),
      durationMs: run.finishedAt === null ? undefined : Math.max(0, run.finishedAt - startedAt),
    };
    return output;
  }

  async _cronRunsForJob(
    jobId,
    profile,
    { failureSinceMs, groupReplySinceMs, previewSinceMs, includeScheduleRecovery = false } = {},
  ) {
    const params = { jobId, status: null };
    const withFailure = Number.isSafeInteger(failureSinceMs) && failureSinceMs >= 0;
    const withGroupReply = Number.isSafeInteger(groupReplySinceMs) && groupReplySinceMs >= 0;
    const withDetails = {
      ...params,
      ...(withFailure ? { failureSinceMs } : {}),
      ...(withGroupReply ? { groupReplySinceMs } : {}),
    };
    let values;
    if (Number.isSafeInteger(previewSinceMs) && previewSinceMs >= 0) {
      try {
        values = await this._domainPage(
          "cron.run.list",
          {
            ...withDetails,
            previewSinceMs,
            ...(includeScheduleRecovery ? { includeScheduleRecovery } : {}),
          },
          "runs",
        );
      } catch (error) {
        // Keep recovery, group delivery and failure details on older Services.
        if (!["INVALID_PARAMS", "RESPONSE_TOO_LARGE"].includes(error?.code)) throw error;
      }
    }
    if (values === undefined && includeScheduleRecovery) {
      try {
        values = await this._domainPage(
          "cron.run.list",
          { ...withDetails, includeScheduleRecovery: true },
          "runs",
        );
      } catch (error) {
        if (!["INVALID_PARAMS", "RESPONSE_TOO_LARGE"].includes(error?.code)) throw error;
      }
    }
    if (values === undefined && (withFailure || withGroupReply)) {
      try {
        values = await this._domainPage("cron.run.list", withDetails, "runs");
      } catch (error) {
        // Keep the list available on older Services and when optional details exceed its budget.
        if (!["INVALID_PARAMS", "RESPONSE_TOO_LARGE"].includes(error?.code)) throw error;
        if (withFailure && withGroupReply)
          return this._cronRunsForJob(jobId, profile, { failureSinceMs });
      }
    }
    values ??= await this._domainPage("cron.run.list", params, "runs");
    for (const value of values) {
      if (value.run.profileId !== profile.id || value.run.sourceId !== jobId) {
        throw safeError(null, "CRON_PROFILE_MISMATCH");
      }
    }
    return values;
  }

  async _cronRunsForTarget(target) {
    return this._cronRunsForJob(target.jobId, target.profile);
  }

  _cronRunsForDelivery(target) {
    return this._cronRunsForJob(target.jobId, target.profile, {
      includeScheduleRecovery: true,
      ...(target.job.deliveryTarget === "group" ? { groupReplySinceMs: 0 } : {}),
    });
  }

  async runCronJob(id, mode = "force", options = {}) {
    if (isCodexAutomationId(id)) return this._codexAutomations().run(id, mode, options);
    if (mode !== undefined && mode !== null && mode !== "force") {
      throw safeError(null, "CRON_RUN_MODE_UNSUPPORTED");
    }
    const target = await this._loadCronTarget(id);
    this._assertRuntimeEnabled(target.profile);
    const createdAt = this.now();
    const result = await this._call("cron.run.trigger", {
      operationId: `cron-trigger-${this.randomUUID()}`,
      jobId: target.jobId,
      createdAt,
    });
    if (result.run.sourceId !== target.jobId || result.run.profileId !== target.profile.id) {
      throw safeError(null, "CRON_PROFILE_MISMATCH");
    }
    return {
      runId: result.run.id,
      runStarted: ACTIVE_DOMAIN_RUN_STATUSES.has(result.run.status),
      status: this._mapCronRun({ run: result.run, kind: "manual", createdAt }).status,
    };
  }

  async getCronRuns(id, options = {}) {
    if (isCodexAutomationId(id)) return this._codexAutomations().runs(id, options);
    const target = await this._loadCronTarget(id);
    let runs = (
      await this._cronRunsForJob(target.jobId, target.profile, {
        includeScheduleRecovery: true,
      })
    ).map((value) => this._mapCronRun(value));
    if (options.status) runs = runs.filter((value) => value.status === options.status);
    if (options.query) {
      const query = String(options.query).toLocaleLowerCase();
      runs = runs.filter((value) =>
        [value.summary, value.error, value.kind].some(
          (item) => typeof item === "string" && item.toLocaleLowerCase().includes(query),
        ),
      );
    }
    runs.sort(
      (left, right) =>
        (right.startedAt || 0) - (left.startedAt || 0) ||
        String(right.id).localeCompare(String(left.id)),
    );
    if (options.sortDir === "asc") runs.reverse();
    const offset = Number.isSafeInteger(options.offset) && options.offset >= 0 ? options.offset : 0;
    const limit =
      Number.isSafeInteger(options.limit) && options.limit > 0
        ? Math.min(options.limit, MAX_DOMAIN_AGGREGATE_ITEMS)
        : 25;
    return { runs: runs.slice(offset, offset + limit) };
  }

  async _dashboardProfiles() {
    this._assertDomainReady();
    const profiles = await this._page(
      "profile.list",
      { backendId: this.id, enabledOnly: false },
      "profiles",
      {
        maxBytes: MAX_DOMAIN_AGGREGATE_BYTES,
        maxItems: MAX_DOMAIN_AGGREGATE_ITEMS,
      },
    );
    if (profiles.some((profile) => !this._acceptsProfileBackend(profile.backendId)))
      throw safeError(null, "PROFILE_NOT_FOUND");
    return profiles;
  }

  async getRecentCronRuns({ sinceMs = 0, limit = 50 } = {}) {
    const profiles = await this._dashboardProfiles();
    const pageBudget = {
      maxBytes: MAX_DOMAIN_AGGREGATE_BYTES,
      maxItems: MAX_DOMAIN_AGGREGATE_ITEMS,
    };
    const isRecentCron = (run) =>
      run.source === "cron" && (run.finishedAt ?? run.startedAt ?? run.createdAt) >= sinceMs;
    let scopedRuns;
    if (profiles.length && Number.isSafeInteger(sinceMs) && sinceMs >= 0) {
      try {
        scopedRuns = await this._page(
          "run.list",
          {
            profileId: null,
            sessionKey: null,
            status: null,
            scope: { backendId: this.id, source: "cron", sinceMs },
          },
          "runs",
          pageBudget,
        );
      } catch (error) {
        // Older Services on the same wire version reject the optional scope.
        if (error?.code !== "INVALID_PARAMS") throw error;
      }
      if (scopedRuns?.some((run) => !isRecentCron(run)))
        throw safeError(null, "CHAT_RESPONSE_INVALID");
    }
    const runsByProfile = new Map();
    for (const run of scopedRuns || []) {
      if (!runsByProfile.has(run.profileId)) runsByProfile.set(run.profileId, []);
      runsByProfile.get(run.profileId).push(run);
    }
    let aggregate = { bytes: 0, items: 0 };
    const grouped = await mapBounded(profiles, MAX_PROFILE_SESSION_CONCURRENCY, async (profile) => {
      const runs = scopedRuns
        ? runsByProfile.get(profile.id) || []
        : await this._page(
            "run.list",
            {
              profileId: profile.id,
              sessionKey: null,
              status: null,
            },
            "runs",
            pageBudget,
          );
      if (!scopedRuns)
        aggregate = this._assertDomainAggregate(runs, aggregate.bytes, aggregate.items);
      if (runs.some((run) => run.profileId !== profile.id))
        throw safeError(null, "CRON_PROFILE_MISMATCH");
      const recent = scopedRuns ? runs : runs.filter(isRecentCron);
      if (!recent.length) return [];
      const failedJobs = new Set(recent.filter((run) => run.errorCode).map((run) => run.sourceId));
      const [jobs, descriptionsByJob] = await Promise.all([
        this._domainPage("cron.job.list", { profileId: profile.id, enabled: null }, "jobs"),
        mapBounded(
          [...new Set(recent.map((run) => run.sourceId))],
          MAX_PROFILE_SESSION_CONCURRENCY,
          (jobId) =>
            this._cronRunsForJob(jobId, profile, {
              failureSinceMs: failedJobs.has(jobId) ? sinceMs : undefined,
              groupReplySinceMs: sinceMs,
              previewSinceMs: sinceMs,
              includeScheduleRecovery: true,
            }),
        ),
      ]);
      const byId = new Map(jobs.map((job) => [job.id, job]));
      const descriptions = new Map(descriptionsByJob.flat().map((value) => [value.run.id, value]));
      return recent.map((value) => {
        const job = byId.get(value.sourceId);
        const description = descriptions.get(value.id) || {
          run: value,
          createdAt: value.createdAt,
          deliveryTarget: job?.deliveryTarget,
        };
        const run = this._mapCronRun(description, { publishedGroupSummary: true });
        if (run.error)
          run.error = runtimeErrorMessage(
            displayedRuntimeErrorCode(run.error, description.failure),
            description.failure,
          );
        return {
          backendId: this.id,
          jobId: `${this.id}:${value.sourceId}`,
          jobName: job?.name,
          agentId: profile.agentId,
          runId: value.id,
          ...run,
        };
      });
    });
    const rows = grouped.flat();
    rows.sort(
      (left, right) =>
        (right.finishedAt ?? right.startedAt ?? 0) - (left.finishedAt ?? left.startedAt ?? 0),
    );
    const cap = Number.isSafeInteger(limit) && limit > 0 ? limit : 50;
    return { runs: rows.slice(0, cap), ...(rows.length > cap ? { truncated: true } : {}) };
  }

  async getRecentKanbanActivities({ sinceMs = 0 } = {}) {
    this._assertDomainReady();
    const profiles = await this._dashboardProfiles();
    if (!profiles.length) return { supported: true, items: [] };
    const pageBudget = {
      maxBytes: MAX_DOMAIN_AGGREGATE_BYTES,
      maxItems: MAX_DOMAIN_AGGREGATE_ITEMS,
    };
    let aggregate = { bytes: 0, items: 0 };

    const scopedRunsPromise =
      Number.isSafeInteger(sinceMs) && sinceMs >= 0
        ? this._page(
            "run.list",
            {
              profileId: null,
              sessionKey: null,
              status: "failed",
              scope: { backendId: this.id, source: "kanban", sinceMs },
            },
            "runs",
            pageBudget,
          ).catch((error) => {
            // Older Services on the same wire version reject the optional scope.
            if (error?.code !== "INVALID_PARAMS") throw error;
            return undefined;
          })
        : Promise.resolve(undefined);

    const cardsByBoardPromise = (async () => {
      // Reserve one RPC slot for the scoped query while loading boards and cards.
      const cardConcurrency = Math.max(1, MAX_PROFILE_SESSION_CONCURRENCY - 1);
      const boardsByProfile = await mapBounded(profiles, cardConcurrency, async (profile) =>
        (await this._listBoardsForProfile(profile)).map((board) => ({ profile, board })),
      );
      return mapBounded(boardsByProfile.flat(), cardConcurrency, async ({ profile, board }) => {
        const cards = await this._domainPage(
          "kanban.card.list",
          { boardId: board.id, status: null },
          "cards",
        );
        aggregate = this._assertDomainAggregate(cards, aggregate.bytes, aggregate.items);
        for (const card of cards) {
          if (card.profileId !== profile.id || card.boardId !== board.id)
            throw safeError(null, "KANBAN_PROFILE_MISMATCH");
        }
        return { profile, board, cards };
      });
    })();

    const [scopedRuns, cardsByBoard] = await Promise.all([scopedRunsPromise, cardsByBoardPromise]);

    let runsByCard;
    if (scopedRuns !== undefined) {
      this._assertDomainAggregate(scopedRuns, aggregate.bytes, aggregate.items);
      if (scopedRuns.some((run) => run.source !== "kanban" || run.status !== "failed")) {
        throw safeError(null, "CHAT_RESPONSE_INVALID");
      }
      runsByCard = new Map();
      for (const run of scopedRuns) {
        if (!runsByCard.has(run.sourceId)) runsByCard.set(run.sourceId, []);
        runsByCard.get(run.sourceId).push(run);
      }
    } else {
      const recentCards = [];
      for (const { cards } of cardsByBoard) {
        for (const card of cards) {
          if (card.updatedAt >= sinceMs) recentCards.push(card);
        }
      }
      const fallbackRuns = await mapBounded(
        recentCards,
        MAX_PROFILE_SESSION_CONCURRENCY,
        async (card) => {
          const runs = await this._domainPage(
            "kanban.run.list",
            { cardId: card.id, status: "failed" },
            "runs",
          );
          aggregate = this._assertDomainAggregate(runs, aggregate.bytes, aggregate.items);
          return [card.id, runs];
        },
      );
      runsByCard = new Map(fallbackRuns);
    }

    const items = [];
    for (const { profile, board, cards } of cardsByBoard) {
      for (const card of cards) {
        const activity = (action, at, identity, summary) => ({
          id: `kanban:${this.id}:${card.id}:${identity}`,
          backendId: this.id,
          kind: "kanban",
          occurredAt: at,
          severity: action === "completed" ? "success" : "error",
          title: card.title,
          agentId: profile.agentId,
          ...(summary ? { summary } : {}),
          kanban: { taskId: card.id, board: board.id, action },
        });
        if (card.completion && card.completion.at >= sinceMs) {
          items.push(
            activity(
              "completed",
              card.completion.at,
              `completed:${card.completion.at}`,
              card.completion.note,
            ),
          );
        }
        if (card.updatedAt < sinceMs) continue;
        for (const run of runsByCard.get(card.id) || []) {
          if (run.profileId !== profile.id) throw safeError(null, "KANBAN_PROFILE_MISMATCH");
          if (run.status === "failed" && run.finishedAt >= sinceMs) {
            items.push(activity("failed", run.finishedAt, run.id, run.errorCode));
          }
        }
      }
    }
    return { supported: true, items };
  }

  async _dashboardRuns() {
    this._assertDomainReady();
    if (this._profilesById.size === 0) return [];
    const generation = this._generation;
    if (this._dashboardRunRead?.generation === generation) return this._dashboardRunRead.promise;
    const params = { profileId: null, sessionKey: null, status: null };
    const pageBudget = {
      maxBytes: MAX_DOMAIN_AGGREGATE_BYTES,
      maxItems: MAX_DOMAIN_AGGREGATE_ITEMS,
    };
    const tracked = { generation, promise: null };
    tracked.promise = this._page(
      "run.list",
      { ...params, scope: { backendId: this.id, activeOnly: true } },
      "runs",
      pageBudget,
    )
      .catch(async (error) => {
        if (error?.code !== "INVALID_PARAMS") throw error;
        const pages = await Promise.all(
          DASHBOARD_ACTIVE_RUN_STATUSES.map((status) =>
            this._page("run.list", { ...params, status }, "runs", pageBudget),
          ),
        );
        return pages.flat();
      })
      .then((runs) => {
        if (this._generation !== generation) throw safeError(null, "BACKEND_NOT_READY");
        this._assertDomainReady();
        this._assertDomainAggregate(runs);
        const owned = new Map();
        for (const run of runs) {
          if (!DASHBOARD_ACTIVE_RUN_STATUSES.includes(run.status))
            throw safeError(null, "CHAT_RESPONSE_INVALID");
          if (!this._profilesById.has(run.profileId)) continue;
          // Legacy state reads can overlap a transition of the same run.
          const previous = owned.get(run.id);
          if (!previous || run.eventSeq > previous.eventSeq) owned.set(run.id, run);
        }
        return [...owned.values()];
      })
      .finally(() => {
        if (this._dashboardRunRead === tracked) this._dashboardRunRead = null;
      });
    this._dashboardRunRead = tracked;
    return tracked.promise;
  }

  _dashboardRunningItem(run, taskTitle) {
    const profile = this._assertKnownProfileId(run.profileId);
    const title = taskTitle || { kanban: "Kanban", inspiration: "Inspiration" }[run.source];
    return {
      id: `${this.id}:${run.id}`,
      backendId: this.id,
      ...(title ? { title } : {}),
      kind: run.source,
      waitingRequestId: run.waitingRequestId,
      runtime: profile.runtime,
      status: run.status,
      agentId: profile.agentId,
      runId: run.id,
      createdAt: run.createdAt,
      ...(run.startedAt !== null ? { startedAt: run.startedAt } : {}),
      ...(run.resultSummary ? { progressSummary: run.resultSummary } : {}),
    };
  }

  async getRunningWork() {
    const generation = this._generation;
    const runs = (await this._dashboardRuns()).filter((run) =>
      ["cron", "kanban", "inspiration"].includes(run.source),
    );
    const items = await mapBounded(runs, MAX_PROFILE_SESSION_CONCURRENCY, async (run) => {
      const job = run.source === "cron" ? await this._dashboardCronJob(run) : undefined;
      const item = this._dashboardRunningItem(run, boundedText(job?.name, 512));
      if (job && !job.systemManaged && !job.deliveryTarget) item.chatVisible = true;
      return item;
    });
    if (this._generation !== generation) throw safeError(null, "BACKEND_NOT_READY");
    items.sort(
      (left, right) =>
        (right.startedAt || 0) - (left.startedAt || 0) || left.id.localeCompare(right.id),
    );
    return { supported: true, items };
  }

  async _dashboardRunEvents(runId, options = {}) {
    const budget = options.budget || { bytes: 0, items: 0 };
    const maxBytes = options.maxBytes || MAX_DASHBOARD_EVENT_BYTES;
    const maxItems = options.maxItems || MAX_DASHBOARD_EVENT_ITEMS;
    const values = [];
    const seenCursors = new Set();
    let streamId = null;
    let afterSeq = 0;
    for (let pageIndex = 0; pageIndex < this.maxPages; pageIndex += 1) {
      const result = await this._call("run.subscribe", {
        runId,
        streamId,
        afterSeq,
        limit: MAX_PAGE_LIMIT,
      });
      if (result.runId !== runId || (streamId !== null && result.streamId !== streamId)) {
        throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      }
      if (result.gap !== null) return values;
      if (result.cursor !== afterSeq) throw safeError(null, "CURSOR_NOT_ADVANCING");
      for (const event of result.events) {
        const bytes = encodedBytes(event);
        budget.bytes += bytes;
        budget.items += 1;
        if (budget.bytes > maxBytes || budget.items > maxItems) {
          throw safeError(null, "RESPONSE_TOO_LARGE");
        }
        values.push(event);
      }
      if (!result.hasMore) return values;
      if (result.nextCursor <= afterSeq || seenCursors.has(result.nextCursor)) {
        throw safeError(null, "CURSOR_NOT_ADVANCING");
      }
      seenCursors.add(result.nextCursor);
      streamId = result.streamId;
      afterSeq = result.nextCursor;
    }
    throw safeError(null, "PAGE_LIMIT_EXCEEDED");
  }

  _dashboardPromptDetails(run, events) {
    const event = [...events]
      .reverse()
      .find(
        (candidate) =>
          (candidate.type === "approval" || candidate.type === "prompt") &&
          candidate.payload?.requestId === run.waitingRequestId,
      );
    if (!event) return {};
    const payload = event.payload;
    let interactiveRequest;
    try {
      interactiveRequest = normalizeInteractiveRequestV1({
        runId: run.id,
        eventType: event.type,
        payload,
        expiresAt: payload.expiresAt ?? null,
      });
    } catch {
      return {
        message: "交互请求格式不兼容，请重新发起",
        interactionInvalid: true,
      };
    }
    if (event.type === "approval") {
      let commandText = null;
      if (typeof payload.command === "string") commandText = boundedText(payload.command, 8192);
      else if (
        Array.isArray(payload.command) &&
        payload.command.length <= 128 &&
        payload.command.every((part) => safeString(part, 1024))
      ) {
        commandText = boundedText(payload.command.join(" "), 8192);
      }
      return {
        message: interactiveRequest.message,
        interactiveRequest,
        ...(commandText
          ? {
              commandText,
              commandPreview: boundedText(commandText, 256),
            }
          : {}),
      };
    }
    return {
      message: interactiveRequest.message,
      interactiveRequest,
      questions: interactiveRequest.fields,
    };
  }

  async getPendingApprovals() {
    const runs = (await this._dashboardRuns()).filter((run) =>
      ["waiting_approval", "waiting_input"].includes(run.status),
    );
    const budget = { bytes: 0, items: 0 };
    const items = await mapBounded(runs, MAX_PROFILE_SESSION_CONCURRENCY, async (run) => {
      const profile = this._assertKnownProfileId(run.profileId);
      const events = await this._dashboardRunEvents(run.id, {
        budget,
        maxBytes: MAX_DOMAIN_AGGREGATE_BYTES,
        maxItems: MAX_DOMAIN_AGGREGATE_ITEMS,
      });
      const kind = run.status === "waiting_approval" ? "approval" : "input";
      const details = this._dashboardPromptDetails(run, events);
      const interaction = details.interactiveRequest;
      return {
        id: `${this.id}:${run.id}:${run.waitingRequestId}`,
        backendId: this.id,
        kind,
        runId: run.id,
        requestId: run.waitingRequestId,
        agentId: profile.agentId,
        source: run.source,
        allowedDecisions:
          interaction?.fields?.length === 0
            ? [...interaction.approvalChoices]
            : ["submit", "cancel"],
        ...(interaction?.expiresAt === null || interaction?.expiresAt === undefined
          ? {}
          : { expiresAtMs: interaction.expiresAt }),
        ...details,
      };
    });
    items.sort((left, right) => left.id.localeCompare(right.id));
    return { supported: true, items };
  }

  async respondDashboardPrompt(input) {
    if (
      !ownDataObject(input) ||
      !safeString(input.runId, 128) ||
      !safeString(input.requestId, 128) ||
      !["approval", "input"].includes(input.kind)
    ) {
      throw safeError(null, "INVALID_PARAMS");
    }
    const isApproval = input.kind === "approval";
    const expectedFields = isApproval
      ? ["runId", "requestId", "kind", "choice"]
      : ["runId", "requestId", "kind", "action", "answers"];
    if (!exactObject(input, expectedFields)) throw safeError(null, "INVALID_PARAMS");
    if (isApproval && !validInteractiveApprovalChoice(input.choice)) {
      throw safeError(null, "RUN_APPROVAL_DECISION_INVALID");
    }
    if (
      !isApproval &&
      (!new Set(["submit", "cancel"]).has(input.action) ||
        !ownDataObject(input.answers) ||
        Object.keys(input.answers).length > 32 ||
        Object.entries(input.answers).some(
          ([key, value]) => !safeString(key, 128) || !safeString(value, 16 * 1024),
        ) ||
        (input.action === "cancel" && Object.keys(input.answers).length !== 0))
    ) {
      throw safeError(null, "RUN_INPUT_RESPONSE_INVALID");
    }
    const snapshot = await this._call("run.get", { runId: input.runId });
    const run = snapshot.run;
    this._assertKnownProfileId(run.profileId);
    const expectedStatus = isApproval ? "waiting_approval" : "waiting_input";
    if (
      run.id !== input.runId ||
      run.status !== expectedStatus ||
      run.waitingRequestId !== input.requestId
    ) {
      throw safeError(null, "RUN_REQUEST_NOT_FOUND");
    }
    if (isApproval) {
      const details = this._dashboardPromptDetails(run, await this._dashboardRunEvents(run.id));
      if (details.interactiveRequest?.kind !== "runtime_approval") {
        throw safeError(null, "RUN_APPROVAL_DECISION_INVALID");
      }
      try {
        validateInteractiveResponseV1(details.interactiveRequest, { choice: input.choice });
      } catch {
        throw safeError(null, "RUN_APPROVAL_DECISION_INVALID");
      }
    }
    const createdAt = this.now();
    const result = await this._call(
      isApproval ? "run.approval.respond" : "run.input.respond",
      isApproval
        ? {
            operationId: `approval-${this.randomUUID()}`,
            createdAt,
            runId: input.runId,
            requestId: input.requestId,
            choice: input.choice,
          }
        : {
            operationId: `input-${this.randomUUID()}`,
            createdAt,
            runId: input.runId,
            requestId: input.requestId,
            action: input.action,
            answers: structuredClone(input.answers),
          },
    );
    if (
      result.requestId !== input.requestId ||
      result.run.id !== input.runId ||
      result.run.profileId !== run.profileId ||
      result.run.source !== run.source ||
      result.run.sourceId !== run.sourceId ||
      result.run.status !== "running"
    ) {
      throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    }
    return result;
  }

  _dashboardEvent(event) {
    const base = { seq: event.seq, type: event.type };
    const payload = event.payload;
    if (event.type === "status") {
      const status = boundedText(payload?.status, 128);
      const requestId = boundedText(payload?.requestId, 128);
      return { ...base, ...(status ? { status } : {}), ...(requestId ? { requestId } : {}) };
    }
    if (["text", "text.delta", "reasoning", "reasoning.delta"].includes(event.type)) {
      const value =
        event.type === "reasoning"
          ? Array.isArray(payload?.reasoning)
            ? payload.reasoning.filter((value) => typeof value === "string").join("\n")
            : payload?.reasoning
          : event.type.endsWith(".delta")
            ? payload?.delta
            : payload?.text;
      const text = boundedText(value, 16 * 1024);
      const phase = ["commentary", "final_answer"].includes(payload?.phase) ? payload.phase : null;
      const segmentId = boundedText(payload?.segmentId || payload?.itemId, 256);
      return {
        ...base,
        ...(text ? { [event.type.endsWith(".delta") ? "delta" : "text"]: text } : {}),
        ...(phase ? { phase } : {}),
        ...(segmentId ? { segmentId } : {}),
      };
    }
    if (event.type === "plan") {
      const plan = (Array.isArray(payload?.plan) ? payload.plan : [])
        .slice(0, 100)
        .map((entry) => ({
          content: boundedText(entry?.step ?? entry?.content, 2048),
          status:
            entry?.status === "inProgress"
              ? "in_progress"
              : boundedText(entry?.status, 64) || undefined,
        }))
        .filter((entry) => entry.content);
      return { ...base, plan };
    }
    if (["tool.start", "tool.update", "tool.result"].includes(event.type)) {
      const tool = ownDataObject(payload?.tool) ? payload.tool : null;
      if (!tool) return base;
      const projected = {};
      for (const key of ["kind", "name", "status", "errorCode"]) {
        const value = boundedText(tool[key], 512);
        if (value) projected[key] = value;
      }
      if (typeof tool.success === "boolean") projected.success = tool.success;
      if (Number.isSafeInteger(tool.exitCode)) projected.exitCode = tool.exitCode;
      if (typeof tool.isError === "boolean") projected.isError = tool.isError;
      if (Number.isSafeInteger(tool.durationMs) && tool.durationMs >= 0)
        projected.durationMs = tool.durationMs;
      // The Service already redacts/bounds displayArgs. Never substitute raw input/arguments.
      if (ownDataObject(tool.displayArgs) && encodedBytes(tool.displayArgs) <= 16 * 1024) {
        projected.displayArgs = structuredClone(tool.displayArgs);
      }
      const resultSummary = boundedText(tool.resultSummary, 4096);
      if (resultSummary) projected.resultSummary = resultSummary;
      const toolCallId = boundedText(payload?.toolCallId || payload?.itemId, 256);
      const message = boundedText(payload?.delta || payload?.message || payload?.progress, 2048);
      return {
        ...base,
        tool: projected,
        ...(toolCallId ? { toolCallId } : {}),
        ...(message ? { message } : {}),
      };
    }
    if (event.type === "terminal") {
      const status = boundedText(payload?.status, 128);
      const summary = boundedText(payload?.resultSummary, 16 * 1024);
      const error = boundedText(payload?.errorCode, 128);
      return {
        ...base,
        ...(status ? { status } : {}),
        ...(summary ? { summary } : {}),
        ...(error ? { error } : {}),
      };
    }
    if (event.type === "approval" || event.type === "prompt") {
      const requestId = boundedText(payload?.requestId, 128);
      const message = boundedText(payload?.reason, 4096) || boundedText(payload?.message, 4096);
      return {
        ...base,
        ...(requestId ? { requestId } : {}),
        ...(message ? { message } : {}),
      };
    }
    return base;
  }

  async _dashboardCronJob(run) {
    try {
      const { job } = await this._call("cron.job.get", { jobId: run.sourceId });
      if (job.id === run.sourceId && job.profileId === run.profileId) return job;
    } catch {
      /* A missing definition must not hide the run from the dashboard. */
    }
    return undefined;
  }

  async _dashboardRunTitle(run) {
    // Optional source metadata must not make an otherwise readable Run unavailable.
    try {
      if (run.source === "cron") {
        const job = await this._dashboardCronJob(run);
        return job && boundedText(job.name, 512);
      } else if (run.source === "kanban") {
        const { card } = await this._call("kanban.card.get", { cardId: run.sourceId });
        if (card.id === run.sourceId && card.profileId === run.profileId)
          return boundedText(card.title, 512);
      } else if (run.source === "inspiration") {
        const { idea } = await this._call("inspiration.get", { id: run.sourceId });
        if (
          idea.id === run.sourceId &&
          idea.latestExecution?.runId === run.id &&
          idea.latestExecution?.profileId === run.profileId
        )
          return boundedText(idea.title, 512);
      }
    } catch {
      /* Deleted/unavailable definitions do not erase execution evidence. */
    }
    return undefined;
  }

  async generateDashboardDesign(input, { signal }) {
    dashboardDesign.validateInput(input);
    const generation = this._generation;
    const profile = this._profileForManagedAgent(input.agentId);
    this._assertRuntimeEnabled(profile);
    const result = await this._call(
      dashboardDesign.METHOD,
      {
        profileId: profile.id,
        bindingId: profile.defaultBindingId,
        runtime: profile.runtime,
        runtimeAccountId: profile.runtimeAccountId,
        input,
      },
      { signal },
    );
    signal.throwIfAborted();
    const current = this._profileForManagedAgent(input.agentId);
    if (
      this._generation !== generation ||
      current.id !== profile.id ||
      current.defaultBindingId !== profile.defaultBindingId
    ) {
      throw safeError(null, "DASHBOARD_DESIGN_UNAVAILABLE");
    }
    this._assertRuntimeEnabled(current);
    return result;
  }

  async getDashboardRunDetail(runId) {
    this._assertDomainReady();
    if (!safeString(runId, 128)) throw safeError(null, "INVALID_PARAMS");
    const result = await this._call("run.get", { runId });
    const run = result.run;
    if (run.id !== runId) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    const profile = this._assertKnownProfileId(run.profileId);
    const [events, title, files] = await Promise.all([
      this._dashboardRunEvents(runId),
      this._dashboardRunTitle(run),
      this._managedArtifacts(profile, { limit: 20, runId }).catch(() => []),
    ]);
    const fragmentState = {};
    const projectedEvents = events.flatMap((raw) => {
      const event = require("../agent-service/chat-text-fragments").consumeChatTextFragment(
        fragmentState,
        raw,
      );
      return event ? [this._dashboardEvent(event)] : [];
    });
    return {
      id: `${this.id}:${run.id}`,
      backendId: this.id,
      runId: run.id,
      source: run.source,
      ...(title ? { title } : {}),
      runtime: profile.runtime,
      status: run.status,
      agentId: profile.agentId,
      createdAt: run.createdAt,
      ...(run.startedAt !== null ? { startedAt: run.startedAt } : {}),
      ...(run.finishedAt !== null ? { finishedAt: run.finishedAt } : {}),
      ...(run.resultSummary ? { summary: run.resultSummary } : {}),
      ...(run.errorCode ? { error: run.errorCode } : {}),
      ...(run.retryOf ? { retryOf: run.retryOf } : {}),
      events: projectedEvents,
      artifacts: files.map((file) => ({
        id: file.fileId,
        name: file.name,
        kind: file.kind,
        url: agentFileProtocol.contentUrl(this.id, profile.agentId, file.fileId),
      })),
    };
  }

  async getCronLatestDelivery(id, atMs) {
    if (isCodexAutomationId(id)) return this._codexAutomations().latest(id, atMs);
    const target = await this._loadCronTarget(id);
    const values = await this._cronRunsForDelivery(target);
    let selected = null;
    if (Number.isFinite(atMs)) {
      const matches = values.filter(
        (value) => value.kind === "schedule" && value.createdAt === atMs,
      );
      if (matches.length > 1) throw safeError(null, "CRON_RUN_BINDING_INVALID");
      selected = matches[0] ?? null;
    } else {
      selected =
        values.sort(
          (left, right) =>
            (right.run.startedAt ?? right.createdAt) - (left.run.startedAt ?? left.createdAt),
        )[0] ?? null;
    }
    return this._readCronDelivery(target, selected);
  }

  async _readCronDelivery(target, value) {
    if (!value) return { source: "none" };
    const selected = this._mapCronRun(value, { publishedGroupSummary: true });
    const groupBound = target.job.deliveryTarget === "group";
    const output = {
      status: selected.status,
      startedAt: selected.startedAt,
      finishedAt: selected.finishedAt,
      durationMs: selected.durationMs,
      ...(selected.summary ? { summary: selected.summary } : {}),
      fullText: null,
      source: selected.summary ? "summary" : "none",
      ...(selected.error ? { error: selected.error } : {}),
      ...(!groupBound && selected.sessionKey ? { sessionKey: selected.sessionKey } : {}),
      ...(groupBound ? { deliveryTarget: "group" } : {}),
      ...(selected.groupChat ? { groupChat: selected.groupChat } : {}),
      ...(selected.scheduleRecovery ? { scheduleRecovery: selected.scheduleRecovery } : {}),
      runId: selected.id,
    };
    if (selected.outputDisposition) output.outputDisposition = selected.outputDisposition;
    if (["silent", "pending"].includes(selected.outputDisposition)) {
      delete output.summary;
      output.source = "none";
      if (selected.deliveryStatus) output.deliveryStatus = selected.deliveryStatus;
      if (selected.deliverySuppressionReason)
        output.deliverySuppressionReason = selected.deliverySuppressionReason;
      return output;
    }
    if (value.groupReply) {
      try {
        output.fullText = await this._readPublishedCronReply(value.groupReply);
        output.source = "group";
      } catch {
        /* The published preview is still available. */
      }
      return output;
    }
    if (selected.sessionKey && selected.status === "ok") {
      const messages = await this._cronRunMessages(target, selected, { audit: groupBound });
      const final = messages
        .filter((message) => message.role === "assistant")
        .map((message) =>
          message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n"),
        )
        .filter((text) => text.trim())
        .at(-1);
      if (final) {
        output.fullText = final;
        output.source = "transcript";
      }
    }
    return output;
  }

  async _readPublishedCronReply({ groupId, seq, digest }) {
    const chunks = [];
    let offset = 0;
    for (let index = 0; index < (this.maxChatHistoryPages ?? this.maxPages); index++) {
      const { page } = await this.readGroupChatMessage(groupId, { seq, offset, digest });
      if (
        !validResultPage(page) ||
        page.offset !== offset ||
        page.digest !== digest ||
        page.totalBytes > MAX_CHAT_HISTORY_BYTES
      )
        throw safeError(null, "CONTENT_CURSOR_INVALID");
      chunks.push(page.text);
      if (page.nextOffset === null) {
        const text = chunks.join("");
        if (sha256(text) !== digest) throw safeError(null, "RESOURCE_CHANGED");
        return text;
      }
      offset = page.nextOffset;
    }
    throw safeError(null, "PAGE_LIMIT_EXCEEDED");
  }

  async _cronRunMessages(target, selected, { audit = false } = {}) {
    const { sessionKey, agentId } = parseGatewaySessionKey(selected.sessionKey);
    if (agentId !== target.profile.agentId) throw safeError(null, "CRON_PROFILE_MISMATCH");
    const read = (scope) =>
      this._page("chat.history", { sessionKey, ...scope }, "messages", {
        newestFirst: true,
        maxBytes: MAX_CHAT_HISTORY_BYTES,
        maxItems: MAX_HISTORY_ITEMS,
      });
    let items;
    try {
      items = await read(audit ? { auditRunId: selected.id } : { cronReportRunId: selected.id });
    } catch (error) {
      // Older Services only support ordinary public history and explicit audit.
      if (audit || error?.code !== "INVALID_PARAMS") throw error;
      items = await read({});
    }
    return reassembleHistory(items.filter((item) => item.runId === selected.id));
  }

  async getCronRunTrajectory(id, { sessionKey, runId } = {}) {
    if (isCodexAutomationId(id)) return { supported: false, parts: [] };
    const target = await this._loadCronTarget(id);
    const runs = (await this._cronRunsForTarget(target)).map((value) => this._mapCronRun(value));
    const matches = runs.filter(
      (run) =>
        run.sessionKey &&
        (!sessionKey || run.sessionKey === sessionKey) &&
        (!runId || run.id === runId),
    );
    if (!matches.length) return { supported: false, reason: "unsupported", parts: [] };
    // A continued session can contain several occurrences. Do not present another
    // occurrence's trajectory when the caller only supplies a session identity.
    if (matches.length !== 1) return { supported: false, reason: "ambiguous-run", parts: [] };
    // Explicit audit uses the durable transcript, including after stream
    // eviction/restart, and is bound to this exact job/profile/run/session.
    const messages = await this._cronRunMessages(target, matches[0], { audit: true });
    const parts = messages.flatMap((message) =>
      message.content.flatMap((part) => {
        const ts = message.timestamp;
        if (part.type === "text" && message.role === "assistant")
          return [{ type: "text", text: part.text, ts }];
        if (part.type === "thinking") return [{ type: "thinking", text: part.thinking, ts }];
        if (part.type === "toolCall")
          return [
            {
              type: "toolCall",
              toolName: part.toolName,
              toolCallId: part.toolCallId,
              toolArgs: part.arguments,
              ts,
            },
          ];
        if (part.type === "toolResult")
          return [
            {
              type: "toolResult",
              toolName: part.name,
              toolCallId: part.toolCallId,
              text: part.content,
              isError: part.is_error,
              ts,
            },
          ];
        return [];
      }),
    );
    return { supported: parts.length > 0, parts };
  }

  async createSession(agentId, options = {}) {
    return this._createSession(agentId, options, "create-");
  }

  async _createSession(agentId, options, prefix) {
    const profile = this._profilesByAgent.get(agentId);
    if (!profile) throw safeError(null, "BACKEND_NOT_READY");
    let parent = null;
    if (options?.parentSessionKey !== undefined) {
      parent = this._sessionTarget(options.parentSessionKey);
      if (parent.agentId !== agentId) throw safeError(null, "CHAT_SESSION_INVALID");
    }
    const result = await this._call("chat.session.create", {
      operationId: `${prefix}${this.randomUUID()}`,
      profileId: profile.id,
      workspace: options?.workspace ?? null,
      createdAt: this.now(),
      ...(parent ? { parentSessionKey: parent.sessionKey } : {}),
    });
    if (result.session.profileId !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    // The creation receipt precedes the first authoritative session list.
    this._upsertSession(
      profile,
      prefix === "screen-companion-" ? { ...result.session, source: "companion" } : result.session,
    );
    return gatewaySessionKey(agentId, result.session.sessionKey);
  }

  _upsertSession(profile, value, { metadataEdit = false } = {}) {
    if (!profile || value.profileId !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    const current = this._sessionsByKey.get(value.sessionKey);
    // Edit receipts contain session metadata. Only carry the last listed
    // context across an edit when it still describes the same configuration.
    const keepContext =
      metadataEdit &&
      current?.contextCapabilities &&
      current.profileId === value.profileId &&
      current.id === value.id &&
      current.workspace === value.workspace &&
      current.runtimeSessionId === value.runtimeSessionId &&
      current.runtimeBindingId === value.runtimeBindingId &&
      current.modelOverride === value.modelOverride &&
      current.modelProviderRef === value.modelProviderRef &&
      isDeepStrictEqual(current.modelSettings ?? null, value.modelSettings ?? null);
    const session = {
      ...(current?.inspirationId
        ? { inspirationId: current.inspirationId, inspirationTitle: current.inspirationTitle }
        : {}),
      ...(current?.source === "companion" ? { source: "companion" } : {}),
      ...(current?.cronJobId
        ? { cronJobId: current.cronJobId, cronRunIds: current.cronRunIds }
        : {}),
      ...(current?.proactiveTarget ? { source: "proactive", proactiveTarget: true } : {}),
      ...(current?.source === "codex-desktop"
        ? {
            source: "codex-desktop",
            ...(current.codexDesktopWriter
              ? { codexDesktopWriter: current.codexDesktopWriter }
              : {}),
          }
        : {}),
      ...(keepContext
        ? {
            contextCapabilities: current.contextCapabilities,
            contextUsage: current.contextUsage,
            ...(current.productContext ? { productContext: current.productContext } : {}),
          }
        : {}),
      ...value,
      derivedTitle: Object.hasOwn(value, "derivedTitle")
        ? value.derivedTitle
        : (current?.derivedTitle ?? null),
    };
    this._sessionsByKey.set(session.sessionKey, session);
    const desktop = this._codexDesktopEntries.get(session.sessionKey);
    if (desktop) {
      const oldBytes = encodedBytes(desktop);
      desktop.session = session;
      this._codexDesktopEntryBytes += encodedBytes(desktop) - oldBytes;
    }
    const row = sessionToRow(this._profileForSession(profile, session), session, this.id);
    const index = this._rows.findIndex((candidate) => candidate.sessionId === value.sessionKey);
    if (index < 0) this._rows = [...this._rows, row];
    else
      this._rows = this._rows.map((candidate, rowIndex) => (rowIndex === index ? row : candidate));
  }

  async renameSession(key, label) {
    if (this._sessionTarget(key).session.source === "codex-desktop")
      throw safeError(null, "CODEX_DESKTOP_MANAGED_BY_CLIENT");
    const { profile, sessionKey } = this._sessionTarget(key);
    const result = await this._call("chat.session.rename", {
      operationId: `rename-${this.randomUUID()}`,
      sessionKey,
      title: label === null || label === undefined || label === "" ? null : String(label),
      createdAt: this.now(),
    });
    if (result.session) this._upsertSession(profile, result.session, { metadataEdit: true });
  }

  async setSessionModel(key, opts = {}) {
    await this._ensureCodexDesktopSession(key);
    const { profile, sessionKey } = this._sessionTarget(key);
    const expectedProvider = profile.providerRef || profile.runtime;
    if (
      !safeString(opts.model, 512) ||
      opts.model.length === 0 ||
      (opts.provider !== undefined && opts.provider !== null && opts.provider !== expectedProvider)
    ) {
      throw safeError(null, "INVALID_PARAMS");
    }
    const result = await this._call("chat.session.model.set", {
      sessionKey,
      model: opts.model,
    });
    if (result.session.profileId !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    this._upsertSession(profile, result.session, { metadataEdit: true });
    return {
      model:
        result.session.nextRuntimeSelection?.model ||
        result.session.modelOverride ||
        profile.defaultModel,
      scope: "session",
    };
  }

  async setSessionPermission(key, opts = {}) {
    await this._ensureCodexDesktopSession(key);
    const { profile, sessionKey } = this._sessionTarget(key);
    if (!safeString(opts.mode, 64) || opts.mode.length === 0) {
      throw safeError(null, "INVALID_PARAMS");
    }
    const result = await this._call("chat.session.permission.set", {
      sessionKey,
      mode: opts.mode,
    });
    if (result.session.profileId !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    this._upsertSession(profile, result.session, { metadataEdit: true });
    return {
      mode: result.session.nextRuntimeSelection
        ? result.session.nextRuntimeSelection.permissionMode
        : result.session.permissionMode,
      scope: "session",
    };
  }

  async _setSessionModelSettings(key, patch) {
    await this._ensureCodexDesktopSession(key);
    const { profile, sessionKey } = this._sessionTarget(key);
    const result = await this._call("chat.session.settings.set", { sessionKey, patch });
    if (result.session.profileId !== profile.id) throw safeError(null, "CHAT_SESSION_INVALID");
    this._upsertSession(profile, result.session, { metadataEdit: true });
    return result.session.nextRuntimeSelection?.modelSettings ?? result.session.modelSettings;
  }

  async setSessionThinking(key, opts = {}) {
    const settings = await this._setSessionModelSettings(key, {
      thinkingLevel: opts.level ?? null,
    });
    return { level: settings.thinkingLevel, scope: "session" };
  }

  async setSessionFast(key, opts = {}) {
    const settings = await this._setSessionModelSettings(key, { fastMode: opts.fast });
    return { fast: settings.serviceTier !== null, scope: "session" };
  }

  async searchChat(agentId, query, opts = {}) {
    const profile = this._profilesByAgent.get(agentId);
    if (!profile) return { supported: false, results: [] };
    const text = typeof query === "string" ? query.trim() : "";
    if (!text) return { supported: true, results: [] };
    const result = await this._call("chat.search", {
      profileId: profile.id,
      query: text,
      limit: Number.isSafeInteger(opts.limit) ? Math.max(1, Math.min(50, opts.limit)) : 25,
    });
    return {
      supported: true,
      truncated: result.truncated,
      results: result.results.map((item) => ({
        key: gatewaySessionKey(agentId, item.sessionKey),
        sessionId: item.sessionKey,
        messageId: item.messageId,
        role: item.role,
        ts: item.ts,
        snippet: item.snippet,
      })),
    };
  }

  async deleteSession(key) {
    if (this._sessionTarget(key).session.source === "codex-desktop")
      throw safeError(null, "CODEX_DESKTOP_MANAGED_BY_CLIENT");
    const { profile, sessionKey } = this._sessionTarget(key);
    const result = await this._call("chat.session.delete", {
      operationId: `delete-${this.randomUUID()}`,
      sessionKey,
      createdAt: this.now(),
    });
    if (
      result.session &&
      result.session.profileId !== this._sessionsByKey.get(sessionKey)?.profileId
    ) {
      throw safeError(null, "CHAT_SESSION_INVALID");
    }
    const federationRunIds = new Set();
    for (const record of this._promptByRequest.values()) {
      if (record.federation === true && record.sessionKey === sessionKey) {
        federationRunIds.add(record.runId);
      }
    }
    for (const runId of federationRunIds) {
      try {
        this._sessionActivityNotifier?.({
          kind: "federation.chat.interaction.clear",
          runId,
          sessionKey: gatewaySessionKey(profile.agentId, sessionKey),
        });
      } catch {
        // Registry/UI listeners are observers and cannot invalidate durable state.
      }
    }
    this._sessionsByKey.delete(sessionKey);
    this._rows = this._rows.filter((row) => row.sessionId !== sessionKey);
    this._clearSessionRuntime(sessionKey);
  }

  async _getHistoryItems(key, target = this._sessionTarget(key), options = {}, observedRun = null) {
    const { profile, sessionKey, session } = target;
    const desktop = this._codexDesktopEntries.get(sessionKey);
    if (desktop)
      return this._page(
        "codex.desktop.history",
        { profileId: profile.id, threadId: desktop.threadId, homeIdentity: desktop.homeIdentity },
        "messages",
        {
          newestFirst: true,
          maxBytes: MAX_CHAT_HISTORY_BYTES,
          maxItems: MAX_HISTORY_ITEMS,
        },
      );
    const requestedLimit =
      Number.isSafeInteger(options.limit) && options.limit > 0
        ? Math.min(options.limit, MAX_HISTORY_ITEMS)
        : null;
    // A terminal observer only needs its own Run. Stop on the exact original
    // user event, never a steer, an answer to a prompt, or another Run's user.
    // Without that proof keep scanning, bounded by the cursor/page guards.
    const prefix = "shoggoth:chat-send:";
    const observed =
      observedRun?.source === "chat" &&
      observedRun.sourceId === sessionKey &&
      typeof observedRun.idempotencyKey === "string" &&
      observedRun.idempotencyKey.startsWith(prefix) &&
      observedRun.idempotencyKey.length > prefix.length;
    const userId = observed
      ? require("../agent-service/transcript-store").transcriptEventId(
          "chat-user",
          observedRun.idempotencyKey.slice(prefix.length),
        )
      : null;
    try {
      if (requestedLimit === null && !observed) {
        return await this._page("chat.history", { sessionKey }, "messages", {
          newestFirst: true,
          maxBytes: MAX_CHAT_HISTORY_BYTES,
          maxItems: MAX_HISTORY_ITEMS,
        });
      }
      const items = [];
      const seen = new Set();
      let cursor = options.cursor ?? null;
      let bytes = 0;
      let completeMessages = 0;
      const pageLimit = Math.min(100, requestedLimit ?? 100);
      for (
        let pageIndex = 0;
        pageIndex < (this.maxChatHistoryPages ?? this.maxPages);
        pageIndex += 1
      ) {
        const result = await this._call("chat.history", { sessionKey, cursor, limit: pageLimit });
        if (!Array.isArray(result?.messages)) throw safeError(null, "CHAT_HISTORY_INVALID");
        const selected = observed
          ? result.messages.filter((item) => item.runId === observedRun.id)
          : result.messages;
        items.unshift(...selected);
        let foundOriginal = false;
        for (const item of selected) {
          bytes += encodedBytes(item);
          if (!item?.fragment || item.fragment.index === 0) {
            completeMessages += 1;
            if (
              observed &&
              item.role === "user" &&
              (item.fragment?.messageId ?? item.id) === userId
            )
              foundOriginal = true;
          }
        }
        if (bytes > MAX_CHAT_HISTORY_BYTES || items.length > MAX_HISTORY_ITEMS) {
          throw safeError(null, "CHAT_HISTORY_TOO_LARGE");
        }
        const complete = !items[0]?.fragment || items[0].fragment.index === 0;
        if (
          !result.hasMore ||
          (complete &&
            (foundOriginal || (requestedLimit !== null && completeMessages >= requestedLimit)))
        ) {
          return items;
        }
        if (!result.nextCursor || seen.has(result.nextCursor) || result.nextCursor === cursor) {
          throw safeError(null, "CURSOR_NOT_ADVANCING");
        }
        seen.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      throw safeError(null, "PAGE_LIMIT_EXCEEDED");
    } catch (error) {
      const code =
        error && typeof error === "object"
          ? Object.getOwnPropertyDescriptor(error, "code")?.value
          : null;
      // 首次打开的 draft 尚无 Codex thread；这表示历史为空，不是用户可处理的错误。
      // 仅吞掉 Service 对该精确状态的拒绝，ready/archived 或其它错误仍原样失败。
      if (session.status === "draft" && code === "CHAT_SESSION_NOT_READY") {
        return [];
      }
      throw error;
    }
  }

  _sessionMediaContext(target) {
    const workspace = target.session.workspace;
    const bindingId = target.session.runtimeBindingId;
    const profile = this._profileForSession(target.profile, target.session);
    const descriptor = this.runtimeCliAuth.get(profile.runtimeAccountId);
    const runtimeHome =
      descriptor?.runtime === profile.runtime && typeof descriptor.processHome === "string"
        ? descriptor.processHome
        : os.homedir();
    const accountHome =
      descriptor?.runtime === profile.runtime && typeof descriptor.accountHome === "string"
        ? descriptor.accountHome
        : null;
    const extraRoots = [];
    if (profile.runtime === "grok-build" && accountHome && typeof workspace === "string") {
      const retired = Array.isArray(target.session.retiredRuntimeSessions)
        ? target.session.retiredRuntimeSessions
            .slice(-15)
            .reverse()
            .map((entry) => (typeof entry === "string" ? entry : entry?.runtimeSessionId))
        : [];
      for (const sessionId of new Set([target.session.runtimeSessionId, ...retired])) {
        const dir = grokSessionDirectory(accountHome, workspace, sessionId);
        if (dir && !extraRoots.includes(dir)) extraRoots.push(dir);
      }
    }
    return { workspace, bindingId, profile, runtimeHome, accountHome, extraRoots };
  }

  async _readSessionMediaHistory(key, expected) {
    // A reply can contain several images. Share only the in-flight history read,
    // then revalidate ownership and bytes on every request (no stale grant cache).
    this._sessionImageHistory ||= new Map();
    let pending = this._sessionImageHistory.get(key);
    if (!pending) {
      pending = this._getHistoryItems(key).then(reassembleHistory);
      this._sessionImageHistory.set(key, pending);
    }
    try {
      const messages = await pending;
      const current = this._sessionTarget(key);
      if (
        current.profile.id !== expected.profileId ||
        current.session.workspace !== expected.workspace ||
        current.session.runtimeBindingId !== expected.bindingId
      )
        return null;
      return messages;
    } finally {
      if (this._sessionImageHistory.get(key) === pending) this._sessionImageHistory.delete(key);
    }
  }

  async readSessionImage(key, ref) {
    const target = this._sessionTarget(key);
    const { workspace, bindingId, runtimeHome, accountHome, extraRoots } =
      this._sessionMediaContext(target);
    if (!resolveImageReference(ref, workspace, runtimeHome)) return null;
    const messages = await this._readSessionMediaHistory(key, {
      profileId: target.profile.id,
      workspace,
      bindingId,
    });
    if (!messages) return null;
    return await readSessionImage({
      messages,
      ref,
      workspace,
      runtimeHome,
      extraRoots,
      accountHome,
    });
  }

  async resolveSessionFilePath(key, ref) {
    const target = this._sessionTarget(key);
    const { workspace, bindingId, accountHome, extraRoots } = this._sessionMediaContext(target);
    if (!(normalizeRelativeSessionRef(ref) ?? normalizeRelativeSessionRef(ref, true))) return null;
    const direct = await resolveSessionFile({ ref, workspace, extraRoots });
    if (direct) return direct;
    if (!accountHome) return null;
    const messages = await this._readSessionMediaHistory(key, {
      profileId: target.profile.id,
      workspace,
      bindingId,
    });
    if (!messages) return null;
    return await resolveSessionFile({ ref, workspace, extraRoots, accountHome, messages });
  }

  async _uploadPageSourceIfLarge(source) {
    if (typeof source !== "string") return {};
    if (Buffer.byteLength(source, "utf8") <= 40 * 1024) return { source };
    const uploadId = crypto.randomUUID();
    const chars = Array.from(source);
    let idx = 0;
    let chunkIndex = 0;
    while (idx < chars.length) {
      let chunk = "";
      let bytes = 0;
      while (idx < chars.length) {
        const ch = chars[idx];
        const b = Buffer.byteLength(ch, "utf8");
        if (bytes + b > 28 * 1024 && chunk.length > 0) break;
        chunk += ch;
        bytes += b;
        idx += 1;
      }
      const done = idx >= chars.length;
      await this._call("page.upload.chunk", { uploadId, index: chunkIndex, chunk, done });
      chunkIndex += 1;
    }
    return { uploadId };
  }

  async listPages(opts = {}) {
    const params = {};
    if (typeof opts?.profileId === "string") params.profileId = opts.profileId;
    if (typeof opts?.sessionKey === "string") params.sessionKey = opts.sessionKey;
    return this._call("page.list", params);
  }

  async getPage(id, { metadataOnly = false, revision, includeChat = false } = {}) {
    const selection = revision === undefined ? {} : { revision };
    if (metadataOnly) {
      const { page, chat } = await this._call("page.get", {
        id,
        ...selection,
        offset: 0,
        maxBytes: 256,
        ...(includeChat && { includeChat: true }),
      });
      if (page?.id !== id || (revision !== undefined && page.revision !== revision))
        throw pageError("PAGE_STORAGE_UNAVAILABLE");
      const profile = includeChat && this._profilesById.get(page.profileId);
      if (profile?.agentId) {
        // A publication from another window can precede our session snapshot.
        // Resolve it through the same live directory used for chat history.
        if (chat?.sessionKey && !this._sessionsByKey.has(chat.sessionKey)) {
          await this._syncFederationTargetSession(
            { profileId: profile.id, sessionKey: chat.sessionKey },
            this._generation,
          );
        }
        const linked =
          chat?.sessionKey && this._sessionsByKey.get(chat.sessionKey)?.profileId === profile.id;
        return {
          ok: true,
          page,
          chat: {
            backendId: this.id,
            agentId: profile.agentId,
            ...(linked && {
              sessionKey: gatewaySessionKey(profile.agentId, chat.sessionKey),
              eventId: chat.eventId,
              part: chat.part,
            }),
          },
        };
      }
      return { ok: true, page };
    }
    let offset = 0;
    let meta = null;
    const chunks = [];
    for (let guard = 0; guard < 64; guard += 1) {
      const res = await this._call("page.get", { id, ...selection, offset, maxBytes: 24 * 1024 });
      if (offset === 0) meta = res.page;
      if (
        res.page?.id !== id ||
        res.page.revision !== meta?.revision ||
        (revision !== undefined && meta.revision !== revision) ||
        res.offset !== offset ||
        typeof res.sourceChunk !== "string"
      )
        break;
      chunks.push(res.sourceChunk);
      if (!res.hasMore) {
        const source = chunks.join("");
        if (crypto.createHash("sha256").update(source, "utf8").digest("hex") === meta.sourceHash) {
          return { ok: true, page: { ...meta, source } };
        }
        break;
      }
      if (!Number.isSafeInteger(res.nextOffset) || res.nextOffset <= offset) break;
      offset = res.nextOffset;
    }
    throw pageError("PAGE_STORAGE_UNAVAILABLE");
  }

  async _resolveChatPageQuote(pageId, target, revision) {
    try {
      if (typeof pageId !== "string" || !PAGE_ID_PATTERN.test(pageId))
        throw pageError("PAGE_REQUEST_INVALID");
      const { page } = await this.getPage(pageId, { revision });
      const canQuote = page.profileId
        ? page.profileId === target.profile.id
        : page.builtin || page.sessionKey === target.sessionKey;
      if (!page.source || !canQuote) throw pageError("PAGE_SCOPE_MISMATCH");
      const detail = JSON.stringify({
        title: page.title,
        pageId: page.id,
        revision: page.revision,
      });
      const content = `Quoted Shoggoth Page ${detail}\nComplete Page source, including its text, table rows, and chart datasets:\n\n${page.source}`;
      return {
        mimeType: PAGE_QUOTE_MIME_TYPE,
        fileName: `${page.id}-v${page.revision}.tsx`,
        content: Buffer.from(content, "utf8").toString("base64"),
      };
    } catch {
      throw Object.assign(safeError(null, "CHAT_PAGE_QUOTE_UNAVAILABLE"), {
        admissionAccepted: false,
      });
    }
  }

  async getPageSdk(topic) {
    return this._call("page.sdk", topic ? { topic } : {});
  }

  async compilePage(source) {
    const payload = await this._uploadPageSourceIfLarge(String(source || ""));
    return this._call("page.compile", payload);
  }

  async savePage(spec = {}) {
    const payload = await this._uploadPageSourceIfLarge(String(spec.source || ""));
    return this._call("page.save", {
      ...(spec.dataSources !== undefined && { dataSources: spec.dataSources }),
      ...(spec.id ? { id: spec.id } : {}),
      ...payload,
      ...(typeof spec.note === "string" ? { note: spec.note } : {}),
    });
  }

  async readPageSource(spec) {
    return this._call("page.source.read", spec);
  }

  async renderPage(spec = {}) {
    const sourcePayload =
      typeof spec.source === "string" && spec.source.trim()
        ? await this._uploadPageSourceIfLarge(spec.source)
        : {};
    const opened = await this._call("page.render.open", {
      ...(spec.id ? { id: spec.id } : {}),
      ...(spec.revision !== undefined && { revision: spec.revision }),
      ...sourcePayload,
      theme: spec.theme === "dark" ? "dark" : "light",
      ...(spec.widthOverride ? { widthOverride: spec.widthOverride } : {}),
      standalone: spec.standalone === true,
    });
    if (!opened?.ok || !opened.renderId) return opened;
    if (spec.revision !== undefined && opened.metadata?.revision !== spec.revision)
      throw pageError("PAGE_REVISION_UNAVAILABLE");
    const bufs = [];
    let offset = 0;
    for (let guard = 0; guard < 512; guard += 1) {
      const part = await this._call("page.render.read", {
        renderId: opened.renderId,
        offset,
        maxBytes: 28 * 1024,
      });
      if (part.chunkBase64) bufs.push(Buffer.from(part.chunkBase64, "base64"));
      if (!part.hasMore || part.nextOffset === null) break;
      offset = part.nextOffset;
    }
    return {
      ok: true,
      html: Buffer.concat(bufs).toString("utf8"),
      metadata: opened.metadata || null,
      durationMs: opened.durationMs || 0,
    };
  }

  async deletePage(id) {
    return this._call("page.delete", { id });
  }

  getChatCacheScope(key) {
    if (!key || this._state !== "started" || this._serviceRecoveryCode) return null;
    let target;
    try {
      target = this._sessionTarget(key);
    } catch (error) {
      if (error?.code === "CHAT_SESSION_INVALID") return null;
      throw error;
    }
    const { profile, sessionKey, session } = target;
    if (session.status === "delete_pending") return null;
    const desktop = this._codexDesktopEntries.get(sessionKey);
    if (desktop && (this._codexDesktopSourceError || profile.id !== this._codexAutomationOwnerId))
      return null;
    const { historySource } = require("./chat-history-page");
    return {
      memoryOnly: true,
      scope: historySource(
        this.paths.stateDir,
        this._generation,
        this._serviceInstanceNonce,
        profile.id,
        key,
        session.runtimeBindingId,
        desktop?.threadId,
        desktop?.homeIdentity,
      ),
    };
  }

  async getHistoryPage(key, options = {}) {
    if (this._startGenerationActive(this._generation))
      return this.getStartupHistoryPage(key, options);
    return this._getHistoryPageForTarget(key, options, this._sessionTarget(key), () =>
      this._sessionTarget(key),
    );
  }

  async getStartupHistoryPage(key, options = {}) {
    const generation = this._generation;
    const { agentId, sessionKey } = parseGatewaySessionKey(key);
    if (!this._startGenerationActive(generation) || !this.claimsAgentId(agentId)) {
      throw safeError(null, "BACKEND_NOT_READY");
    }
    if (!this._serviceInstanceNonce) {
      const coldPage = this._ensureColdPreview()?.getHistoryPage(key, options, this);
      if (coldPage) return coldPage;
    }
    if (!(await this._startupServiceReady) || generation !== this._generation)
      throw safeError(null, "BACKEND_NOT_READY");
    if (this._state === "started") return this.getHistoryPage(key, options);
    const instanceNonce = this._serviceInstanceNonce;
    if (
      !instanceNonce ||
      !this._startGenerationActive(generation) ||
      this._codexDesktopEntries.has(sessionKey)
    ) {
      throw safeError(null, "BACKEND_NOT_READY");
    }
    const startup = { backendId: this.id, agentId, instanceNonce };
    const resolveTarget = async () => {
      const { profileId, runtimeBindingId } = await this._call("chat.history.target", {
        sessionKey,
        startup,
      });
      if (
        generation !== this._generation ||
        instanceNonce !== this._serviceInstanceNonce ||
        (this._state !== "started" && !this._startGenerationActive(generation))
      )
        throw safeError(null, "BACKEND_NOT_READY");
      return {
        profile: { id: profileId },
        session: { runtimeBindingId },
        sessionKey,
        startup: { ...startup, profileId, runtimeBindingId },
      };
    };
    const initialTarget = await resolveTarget();
    // Service validates `startup` ownership/binding atomically on every chat.history
    // RPC; avoid issuing a second chat.history.target RPC after each frame.
    const verifyStartupGeneration = () => {
      if (
        generation !== this._generation ||
        instanceNonce !== this._serviceInstanceNonce ||
        (this._state !== "started" && !this._startGenerationActive(generation))
      )
        throw safeError(null, "BACKEND_NOT_READY");
      return initialTarget;
    };
    try {
      return await this._getHistoryPageForTarget(
        key,
        options,
        initialTarget,
        verifyStartupGeneration,
      );
    } catch (error) {
      // A ready event can reach Chat while this early read is still pending,
      // e.g. an empty session just acquired its greeting. Use the published route.
      if (
        generation === this._generation &&
        this._state === "started" &&
        this.ownsAgentId(agentId) &&
        ["BACKEND_NOT_READY", "SERVICE_UNAVAILABLE", "INVALID_PARAMS", "UNKNOWN_METHOD"].includes(
          error?.code,
        ) &&
        (await this._refreshStartedStatus(generation)) === "ready" &&
        generation === this._generation
      ) {
        return this.getHistoryPage(key, options);
      }
      if (
        this._startGenerationActive(generation) &&
        ["UNKNOWN_METHOD", "INVALID_PARAMS"].includes(error?.code)
      ) {
        throw safeError(null, "BACKEND_NOT_READY");
      }
      throw error;
    }
  }

  async _getHistoryPageForTarget(
    key,
    options,
    target,
    resolveTarget,
    project = (messages) => projectNativeHistory(messages),
  ) {
    const {
      historyError,
      historySource,
      historyPageOptions,
      encodeHistoryCursor,
      decodeHistoryCursor,
      historyPage,
    } = require("./chat-history-page");
    const { limit, cursor: wireCursor } = historyPageOptions(options);
    const { profile, sessionKey, session } = target;
    const generation = this._generation;
    const desktop = this._codexDesktopEntries.get(sessionKey);
    const sourceId = historySource(
      this.id,
      key,
      profile.id,
      session.runtimeBindingId,
      desktop?.threadId,
      desktop?.homeIdentity,
    );
    const cursorScope = desktop ? sourceId : historySource(sourceId, limit);
    const position = decodeHistoryCursor(this, cursorScope, wireCursor);
    let cursor = position?.cursor ?? null,
      bytes = 0;
    const items = [],
      seen = new Set();
    // Service cursors bind the limit. After a byte-limited page, keep asking
    // for the same number until any split message is complete.
    const serviceLimit = desktop ? Math.min(20, limit) : limit;
    const pageByteBudget = desktop ? 128 * 1024 : 512 * 1024;
    const inFlightKey = `${generation}\0${sourceId}\0${wireCursor ?? ""}\0${limit}\0${target.startup ? "1" : "0"}`;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const inFlightMap = (this._historyPageInFlight ||= new Map());
    const existingInFlight = inFlightMap.get(inFlightKey);
    if (existingInFlight) return existingInFlight;
    const run = (async () => {
      try {
        for (
          let pageIndex = 0;
          pageIndex < (this.maxChatHistoryPages ?? this.maxPages);
          pageIndex++
        ) {
          const result = await this._call(desktop ? "codex.desktop.history" : "chat.history", {
            ...(desktop
              ? {
                  profileId: profile.id,
                  threadId: desktop.threadId,
                  homeIdentity: desktop.homeIdentity,
                }
              : { sessionKey }),
            ...(target.startup ? { startup: target.startup } : {}),
            cursor,
            limit: desktop && (items.length >= limit || bytes >= pageByteBudget) ? 1 : serviceLimit,
          });
          if (generation !== this._generation) throw historyError();
          const current = await resolveTarget(),
            currentDesktop = this._codexDesktopEntries.get(sessionKey);
          if (
            generation !== this._generation ||
            sourceId !==
              historySource(
                this.id,
                key,
                current.profile.id,
                current.session.runtimeBindingId,
                currentDesktop?.threadId,
                currentDesktop?.homeIdentity,
              )
          )
            throw historyError();
          if (
            !Array.isArray(result?.messages) ||
            typeof result.hasMore !== "boolean" ||
            (!desktop && result.messages.length > serviceLimit) ||
            (result.hasMore &&
              (typeof result.nextCursor !== "string" ||
                !result.nextCursor ||
                result.nextCursor === cursor ||
                seen.has(result.nextCursor)))
          )
            throw historyError("CHAT_HISTORY_INVALID");
          items.unshift(...result.messages);
          for (const item of result.messages) bytes += Buffer.byteLength(JSON.stringify(item));
          if (bytes > MAX_CHAT_HISTORY_BYTES || items.length > MAX_HISTORY_ITEMS)
            throw historyError("CHAT_HISTORY_TOO_LARGE");
          const complete = !items[0]?.fragment || items[0].fragment.index === 0;
          if (!result.hasMore || (complete && (items.length >= limit || bytes >= pageByteBudget))) {
            return historyPage(
              project(reassembleHistory(items)),
              result.hasMore,
              result.hasMore
                ? encodeHistoryCursor(this, cursorScope, { cursor: result.nextCursor })
                : null,
              sourceId,
            );
          }
          if (!result.nextCursor || seen.has(result.nextCursor) || result.nextCursor === cursor)
            throw historyError("CURSOR_NOT_ADVANCING");
          seen.add(result.nextCursor);
          cursor = result.nextCursor;
        }
        throw historyError("PAGE_LIMIT_EXCEEDED");
      } catch (error) {
        if (session.status === "draft" && error?.code === "CHAT_SESSION_NOT_READY")
          return historyPage([], false, null, sourceId);
        if (/CURSOR/.test(error?.code || "")) throw historyError();
        throw error;
      }
    })();
    inFlightMap.set(inFlightKey, run);
    return run.finally(() => {
      if (inFlightMap.get(inFlightKey) === run) inFlightMap.delete(inFlightKey);
    });
  }

  async getHistory(key, options = {}) {
    const target = this._sessionTarget(key);
    const { profile, sessionKey } = target;
    const desktop = this._codexDesktopEntries.get(sessionKey);
    if (desktop) {
      const limit = Number.isSafeInteger(options.limit)
        ? Math.max(1, Math.min(100, options.limit))
        : 100;
      const windowBytes = 128 * 1024;
      const items = [],
        seen = new Set();
      let cursor = options.cursor ?? null,
        bytes = 0;
      for (
        let pageIndex = 0;
        pageIndex < (this.maxChatHistoryPages ?? this.maxPages);
        pageIndex++
      ) {
        const result = await this._call("codex.desktop.history", {
          profileId: profile.id,
          threadId: desktop.threadId,
          homeIdentity: desktop.homeIdentity,
          cursor,
          limit: bytes >= windowBytes || items.length >= limit ? 1 : Math.min(20, limit),
        });
        items.unshift(...result.messages);
        for (const item of result.messages) bytes += Buffer.byteLength(JSON.stringify(item));
        if (bytes > MAX_CHAT_HISTORY_BYTES || items.length > MAX_HISTORY_ITEMS)
          throw safeError(null, "CHAT_HISTORY_TOO_LARGE");
        // Native fragments may span Service pages. Stop only at a complete
        // message boundary, retaining the bounded chat response budget.
        const complete = !items[0]?.fragment || items[0].fragment.index === 0;
        if (!result.hasMore || (complete && (items.length >= limit || bytes >= windowBytes))) {
          return {
            messages: projectNativeHistory(reassembleHistory(items)),
            hasMore: result.hasMore,
            nextCursor: result.nextCursor,
          };
        }
        if (!result.nextCursor || seen.has(result.nextCursor) || result.nextCursor === cursor)
          throw safeError(null, "CURSOR_NOT_ADVANCING");
        seen.add(result.nextCursor);
        cursor = result.nextCursor;
      }
      throw safeError(null, "PAGE_LIMIT_EXCEEDED");
    }
    const maxChars =
      Number.isSafeInteger(options.maxChars) && options.maxChars > 0 ? options.maxChars : null;
    let messages = projectNativeHistory(
      reassembleHistory(await this._getHistoryItems(key, target, options)),
    );
    if (maxChars !== null) {
      messages = messages.map((message) => {
        if (!Array.isArray(message?.content)) return message;
        let changed = false;
        const content = message.content.map((part) => {
          if (
            part?.type === "text" &&
            typeof part.text === "string" &&
            part.text.length > maxChars
          ) {
            changed = true;
            return { ...part, text: part.text.slice(0, maxChars) };
          }
          return part;
        });
        return changed ? { ...message, content } : message;
      });
    }
    return { messages };
  }

  async getChatOperation(key, clientKey) {
    await this._ensureCodexDesktopSession(key);
    if (clientKey === undefined || clientKey === null) {
      throw safeError(null, "CHAT_IDEMPOTENCY_KEY_INVALID");
    }
    const target = this._sessionTarget(key);
    const operationId = sendOperationId(target.sessionKey, clientKey, this.randomUUID);
    const result = await this._readChatOperation(target, operationId);
    // Unlike external Host receipts, Service commits the WorkRun before its
    // terminal event. A fresh exact-operation read can supersede an old UI hint.
    const { receipt, ...observation } = result;
    return {
      ...observation,
      ...(result.status === "accepted" ? { admissionAccepted: true } : {}),
      ...(result.status === "found" ? { stateAuthority: "native-service" } : {}),
      ...(result.status === "unresolved" && !target.session.inspirationId
        ? { canReconcile: true }
        : {}),
    };
  }

  async chatSecretRequest(action, input) {
    if (!require("./chat-secret-contract").SECRET_METHODS.includes(`chat.secret.${action}`))
      throw safeError(null, "SECRET_INPUT_INVALID");
    const params = { ...input };
    if (params.backendId === this.id) {
      await this._ensureCodexDesktopSession(params.sessionKey);
      const target = this._sessionTarget(params.sessionKey);
      params.sessionKey = target.sessionKey;
      params.agentId = target.session.profileId || params.agentId;
      if (action === "prepare")
        params.operationId = sendOperationId(
          target.sessionKey,
          params.operationId,
          this.randomUUID,
        );
    }
    return this._call(`chat.secret.${action}`, params);
  }

  async reconcileChatOperation(key, clientKey, createdAt) {
    await this._ensureCodexDesktopSession(key);
    if (!clientKey || !Number.isSafeInteger(createdAt) || createdAt <= 0) {
      throw safeError(null, "CHAT_IDEMPOTENCY_KEY_INVALID");
    }
    const target = this._sessionTarget(key);
    const operationId = sendOperationId(target.sessionKey, clientKey, this.randomUUID);
    const result = await this._call("chat.operation.reconcile", {
      operationId,
      sessionKey: target.sessionKey,
      createdAt,
      ...(this._chatAcceptanceV1 ? { includeAcceptance: true } : {}),
    });
    if (result.status === "found") {
      this._assertRunBinding(target, result.run);
      if (result.run.idempotencyKey !== `shoggoth:chat-send:${operationId}`)
        throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    }
    if (result.status === "accepted") {
      if (
        result.receipt.operationId !== operationId ||
        result.receipt.sessionKey !== target.sessionKey
      ) {
        throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      }
      return { status: "accepted", run: null, admissionAccepted: true };
    }
    return result;
  }

  async _readChatOperation(target, operationId) {
    const result = await this._call("chat.operation.get", {
      operationId,
      sessionKey: target.sessionKey,
      ...(this._chatAcceptanceV1 ? { includeAcceptance: true } : {}),
    });
    if (
      result.status === "accepted" &&
      (result.receipt.operationId !== operationId ||
        result.receipt.sessionKey !== target.sessionKey)
    )
      throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    if (result.status === "found") {
      this._assertRunBinding(target, result.run);
      const expected = target.session.inspirationId
        ? `inspiration:${operationId}`
        : `shoggoth:chat-send:${operationId}`;
      if (result.run.idempotencyKey !== expected)
        throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    }
    return result;
  }

  async _confirmChatSend(target, operationId, poll, receipt = null, onAccepted = () => {}) {
    const busy = {};
    for (let attempt = 0; attempt < this.maxPollErrors; attempt += 1) {
      if (poll.consumerCancelled) return null;
      try {
        const result = await this._readChatOperation(target, operationId);
        if (result.status === "found") {
          if (receipt && result.run.id !== receipt.runId)
            throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
          return result.run;
        }
        if (result.status === "accepted") {
          if (receipt && receipt.runId !== result.receipt.runId)
            throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
          receipt = result.receipt;
          onAccepted(receipt);
        }
        busy.since = undefined;
      } catch (error) {
        const failure = safeError(error);
        if (!SEND_RECEIPT_UNCERTAIN_ERROR_CODES.has(failure.code)) throw failure;
        if (this._serviceBusyRetry(failure, busy)) attempt -= 1;
      }
      if (attempt + 1 < this.maxPollErrors) {
        const ready = await Promise.race([
          this.delay(Math.min(1_000, 50 * 2 ** attempt)).then(() => true),
          poll.consumerCancellation.then(() => false),
        ]);
        if (!ready) return null;
      }
    }
    return null;
  }

  async sendMessage(key, message, runId, hooks = {}, opts = {}) {
    const voiceWrite = this._pendingCompanionVoice.get(key)?.at(-1)?.promise;
    if (voiceWrite) await voiceWrite.catch(() => {}); // A failed save is reported by the panel, never disable typing.
    if (Object.hasOwn(opts, "pluginSelection"))
      throw Object.assign(new Error("旧插件选择已停用，请重新选择连接器账号"), {
        code: "PLUGIN_PLATFORM_RETIRED",
      });
    if (Object.hasOwn(opts, "connectorSelection"))
      throw Object.assign(new Error("OpenConnector 已退役，不能发送旧账号选择"), {
        code: "OPEN_CONNECTOR_RETIRED",
        receiptUncertain: true,
      });
    const diagnosticStartedAt = Date.now();
    let diagnosticPhase = "app_preflight";
    let phaseAt = diagnosticStartedAt,
      phaseMono = performance.now(),
      diagnosticOperation = runId;
    let diagnosticOutcome = "success";
    const finishPhase = () =>
      this._sendLatency.record({
        stage: `client_${diagnosticPhase}`,
        outcome: diagnosticOutcome,
        operationId: diagnosticOperation,
        sessionKey: key,
        startedAt: phaseAt,
        finishedAt: Date.now(),
        durationMs: performance.now() - phaseMono,
      });
    const phase = (value) => {
      finishPhase();
      diagnosticPhase = value;
      phaseAt = Date.now();
      phaseMono = performance.now();
    };
    let target;
    try {
      if (this._statusUncertain) {
        // A previous failed health sample need not outlive Service recovery.
        // Recheck the same generation before admitting any new work.
        const generation = this._generation;
        const ready = await this._refreshStartedStatus(generation);
        if (generation !== this._generation || this._state !== "started" || ready !== "ready") {
          if (ready === "instance-changed" && this._invalidateReadySnapshot(generation)) {
            void this.start().catch(() => {});
          }
          throw safeError(null, "SERVICE_UNAVAILABLE");
        }
      }
      await this._ensureCodexDesktopSession(key, { revalidate: true });
      target = this._sessionTarget(key);
      const enabled = this._assertSessionRuntimeEnabled(target);
      if (enabled) await enabled;
    } catch (error) {
      diagnosticOutcome = "error";
      finishPhase();
      recordChatSendFailure({
        paths: this.paths,
        method: "chat.send",
        phase: diagnosticPhase,
        input: { operationId: runId, sessionKey: key },
        error,
        startedAt: diagnosticStartedAt,
        client: true,
      });
      // No chat.send was attempted. Preserve this fact through the broker so
      // the composer restores the draft instead of waiting for a nonexistent Run.
      throw Object.assign(safeError(error), { admissionAccepted: false });
    }
    const { sessionKey } = target;
    const operationId = sendOperationId(sessionKey, runId, this.randomUUID);
    diagnosticOperation = operationId;
    const generation = this._generation;
    let resolveConsumerCancellation;
    const poll = {
      cancelled: false,
      consumerCancelled: false,
      consumerCancellation: new Promise((resolve) => {
        resolveConsumerCancellation = resolve;
      }),
    };
    const state = {
      text: "",
      reasoning: "",
      settled: false,
      lastStatus: null,
      historyRequired: false,
      observerRecoveryAttempts: 0,
    };
    let terminalObserved = false;
    let acceptedOrUncertain = false;
    let acceptedReceipt = null;
    const reportAccepted = (receipt) => {
      if (acceptedReceipt) return;
      acceptedReceipt = receipt;
      acceptedOrUncertain = true;
      this._acceptedChatOperations.set(sessionKey, receipt);
      this._invokeHook(opts, "onAccepted");
      this._emitRunStatus(observerHooks, state, "queued", {
        reason: "RUNTIME_PREPARING",
        queuedAt: receipt.acceptedAt,
      });
    };
    let recall = null;
    const observerHooks = {
      ...hooks,
      ...(typeof hooks.nativeContent === "function"
        ? {
            nativeContent: (mode, parts, meta) => {
              if (terminalObserved) return;
              if (mode === "final" || mode === "aborted") terminalObserved = true;
              this._invokeHook(hooks, "nativeContent", mode, parts, meta);
            },
          }
        : {}),
      final: (...args) => {
        if (terminalObserved) return;
        terminalObserved = true;
        this._invokeHook(hooks, "final", ...args);
      },
      error: (...args) => {
        if (terminalObserved) return;
        terminalObserved = true;
        this._invokeHook(hooks, "error", ...args);
      },
    };
    this._polls.add(poll);
    let removeAbort = null;
    if (opts.signal && typeof opts.signal.addEventListener === "function") {
      const cancel = () => {
        poll.cancelled = true;
        poll.consumerCancelled = true;
        resolveConsumerCancellation();
      };
      if (opts.signal.aborted) cancel();
      else {
        opts.signal.addEventListener("abort", cancel, { once: true });
        removeAbort = () => opts.signal.removeEventListener("abort", cancel);
      }
    }
    try {
      if (poll.cancelled) return;
      this._emitRunStatus(observerHooks, state, "starting", { stage: "preparing" });
      let items = opts.attachments ?? [];
      phase("attachment_upload");
      if (Array.isArray(items)) {
        const pageQuotes = items.filter((item) => item && Object.hasOwn(item, "pageQuote"));
        if (pageQuotes.length > 1)
          throw Object.assign(safeError(null, "CHAT_PAGE_QUOTE_UNAVAILABLE"), {
            admissionAccepted: false,
          });
        if (pageQuotes.length === 1) {
          const pageQuote = await this._resolveChatPageQuote(
            pageQuotes[0].pageQuote,
            target,
            pageQuotes[0].pageRevision,
          );
          if (poll.cancelled) return;
          items = [pageQuote, ...items.filter((item) => item !== pageQuotes[0])];
        }
      }
      const attachments =
        items.length || !Array.isArray(items)
          ? await uploadChatAttachments(
              (method, params) => {
                if (poll.cancelled)
                  throw Object.assign(new Error("附件上传已取消"), { code: "ABORT_ERR" });
                return this._call(method, params);
              },
              items,
              operationId,
            )
          : [];
      if (poll.cancelled) return;
      let sent;
      phase("recall_observation");
      recall = this._watchAdmissionRecall(target, observerHooks, poll);
      try {
        phase("service_request");
        const params = {
          operationId,
          sessionKey,
          prompt: String(message),
          ...(opts.expectedModel !== undefined ? { expectedModel: opts.expectedModel } : {}),
          ...(attachments.length ? { attachments } : {}),
          createdAt: this.now(),
        };
        if (this._chatAcceptanceV1 && !target.session.inspirationId) {
          const receipt = await this._call("chat.send.accept", params);
          if (receipt.operationId !== operationId || receipt.sessionKey !== sessionKey) {
            throw safeError(null, "CHAT_RESPONSE_INVALID");
          }
          reportAccepted(receipt);
          const run = await this._confirmChatSend(target, operationId, poll, receipt);
          if (!run) {
            if (!poll.consumerCancelled)
              this._invokeHook(observerHooks, "status", {
                kind: "needs_verification",
                text: "needs_verification",
              });
            return;
          }
          sent = { run, reason: run.status === "queued" ? "RUNTIME_PREPARING" : null };
        } else sent = await this._call("chat.send", params);
      } catch (error) {
        const failure = safeError(error);
        if (
          failure.admissionAccepted === false ||
          (failure.receiptUncertain !== true &&
            !SEND_RECEIPT_UNCERTAIN_ERROR_CODES.has(failure.code))
        )
          throw failure;
        acceptedOrUncertain = true;
        const recovered = await this._confirmChatSend(
          target,
          operationId,
          poll,
          acceptedReceipt,
          reportAccepted,
        );
        if (!recovered) {
          if (!poll.consumerCancelled)
            this._invokeHook(observerHooks, "status", {
              kind: "needs_verification",
              text: "needs_verification",
            });
          return;
        }
        sent = { run: recovered, reason: null };
      }
      acceptedOrUncertain = true;
      recall.stop(true);
      phase("receipt_validation");
      this._assertRunBinding(target, sent.run);
      if (!acceptedReceipt) this._invokeHook(opts, "onAccepted");
      const currentSession = this._sessionsByKey.get(sessionKey);
      const derivedTitle = deriveSessionTitle(String(message));
      if (currentSession && currentSession.derivedTitle === null && derivedTitle !== null) {
        this._upsertSession(target.profile, { ...currentSession, derivedTitle });
      }
      const active = {
        runId: sent.run.id,
        requestId: sent.run.waitingRequestId,
        status: sent.run.status,
        run: sent.run,
      };
      this._activeBySession.set(sessionKey, active);
      if (this._acceptedChatOperations.get(sessionKey)?.operationId === operationId)
        this._acceptedChatOperations.delete(sessionKey);
      this._emitRunStatus(
        observerHooks,
        state,
        sent.run.status,
        {
          reason: sent.reason,
          queuedAt: this.now(),
          steer: this._observedRunSteer(sent.run),
        },
        sent.run.id,
      );
      phase("run_observation");
      await this._observeAcceptedRun({
        key,
        sessionKey,
        target,
        run: sent.run,
        hooks: observerHooks,
        poll,
        generation,
        state,
      });
    } catch (error) {
      diagnosticOutcome = "error";
      recordChatSendFailure({
        paths: this.paths,
        method: "chat.send",
        phase: diagnosticPhase,
        input: { operationId, sessionKey },
        error,
        startedAt: diagnosticStartedAt,
        client: true,
      });
      if (!terminalObserved && !opts.signal?.aborted) {
        if (acceptedOrUncertain) {
          this._invokeHook(observerHooks, "status", {
            kind: "needs_verification",
            text: "needs_verification",
          });
        } else {
          this._clearSessionRuntime(sessionKey);
          const failure =
            poll.cancelled || generation !== this._generation
              ? safeError(null, "SERVICE_UNAVAILABLE")
              : safeError(error);
          observerHooks.error(failure.message, {
            code: failure.code,
            ...(failure.admissionAccepted === false ? { admissionAccepted: false } : {}),
          });
        }
      }
    } finally {
      finishPhase();
      recall?.stop(false);
      removeAbort?.();
      this._polls.delete(poll);
      if (this._acceptedChatOperations.get(sessionKey)?.operationId === operationId) {
        this._acceptedChatOperations.delete(sessionKey);
      }
    }
  }

  // Shows recall in the turn's live activity while chat.send (or its receipt
  // lookup) waits for admission. Best effort: a failed read never affects the send.
  _watchAdmissionRecall(target, hooks, poll) {
    let stopped = false,
      shown = false,
      timer = null;
    const params = activeMemoryStatus.validateParams({
      profileId: target.profile.id,
      sessionKey: target.sessionKey,
      includeTrace: false,
    });
    const tick = async () => {
      timer = null;
      let status = null;
      try {
        status = await this._call(activeMemoryStatus.METHOD, params);
      } catch {
        /* retry next tick */
      }
      if (stopped || poll.consumerCancelled || status?.supported === false) return;
      if (status?.phase === "recalling" && !shown) {
        shown = true;
        this._invokeHook(hooks, "status", { kind: "recalling", text: "recalling" });
      }
      timer = setTimeout(tick, this.admissionRecallPollMs);
    };
    // Lives only while the send waits and is always stopped in its finally.
    timer = setTimeout(tick, this.admissionRecallPollMs);
    return {
      stop: (accepted) => {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        if (shown && accepted)
          this._invokeHook(hooks, "status", { kind: "recalled", text: "recalled" });
      },
    };
  }

  // A send receipt and a history watcher both observe an already accepted Run.
  // Recovery never calls chat.send; it only verifies the same Run and resumes
  // its event stream. Consumer cancellation stops this observer, not the task.
  async _observeAcceptedRun(context) {
    let { target, run, generation } = context;
    let streamId = null;
    let afterSeq = 0;
    let snapshotFirst = context.snapshotFirst === true;
    let recoveryCycles = 0;
    while (!context.state.settled && !context.poll.consumerCancelled) {
      let outcome;
      try {
        outcome = await this._pollRun({
          ...context,
          target,
          run,
          generation,
          streamId,
          afterSeq,
          snapshotFirst,
          reconcileAccepted: true,
        });
      } catch {
        this._invokeHook(context.hooks, "status", {
          kind: "needs_verification",
          text: "needs_verification",
        });
        return;
      }
      snapshotFirst = false;
      if (
        context.state.settled ||
        ["settled", "consumer-cancelled", "verification-required"].includes(outcome.kind)
      )
        return;
      streamId = outcome.streamId;
      afterSeq = outcome.afterSeq;
      recoveryCycles += 1;
      this._invokeHook(context.hooks, "status", { kind: "reconnecting", text: "reconnecting" });
      if (recoveryCycles > MAX_OBSERVER_RECOVERY_CYCLES) {
        this._invokeHook(context.hooks, "status", {
          kind: "needs_verification",
          text: "needs_verification",
        });
        return;
      }
      let recovered;
      try {
        recovered = await this._reconcileAcceptedRun(
          {
            ...context,
            target,
            run,
            generation,
          },
          outcome.error,
        );
      } catch {
        this._invokeHook(context.hooks, "status", {
          kind: "needs_verification",
          text: "needs_verification",
        });
        return;
      }
      if (!recovered || context.state.settled) return;
      target = recovered.target;
      run = recovered.run;
      generation = recovered.generation;
      snapshotFirst = ["waiting_approval", "waiting_input"].includes(run.status);
      context.state.lastStatus = null;
      this._emitRunStatus(
        context.hooks,
        context.state,
        run.status,
        { steer: this._observedRunSteer(run) },
        run.id,
      );
      const retry = await Promise.race([
        this.delay(Math.min(1_000, 25 * 2 ** Math.min(5, recoveryCycles - 1))).then(() => true),
        context.poll.consumerCancellation.then(() => false),
      ]);
      if (!retry) return;
    }
  }

  async _pollRun(context) {
    let snapshotStreamIndex = context.snapshotFirst === true ? 0 : null;
    let streamId =
      snapshotStreamIndex === null
        ? context.streamId || null
        : RUN_RECONCILE_STREAM_IDS[snapshotStreamIndex];
    let afterSeq =
      Number.isSafeInteger(context.afterSeq) && context.afterSeq >= 0 ? context.afterSeq : 0;
    let consecutiveErrors = 0;
    const busy = {};
    const state = context.state || {
      text: "",
      reasoning: "",
      settled: false,
      lastStatus: context.initialStatus || null,
    };
    while (!context.poll.cancelled && context.generation === this._generation) {
      let result;
      const pollStartedAt = this.readinessNow();
      try {
        result = await this._call("run.subscribe", {
          runId: context.run.id,
          streamId,
          afterSeq,
          limit: MAX_PAGE_LIMIT,
        });
        consecutiveErrors = 0;
        busy.since = undefined;
        busy.recorded = false;
      } catch (error) {
        const failure = safeError(error);
        const waitingOnService = this._serviceBusyRetry(failure, busy);
        if (
          failure.serviceBusy === true &&
          !busy.recorded &&
          context.reconcileAccepted === true &&
          context.run.source === "chat"
        ) {
          busy.recorded = true;
          this._sendLatency.record({
            stage: "client_observer_response_backpressure",
            outcome: "unknown",
            durationMs: Math.max(0, this.readinessNow() - pollStartedAt),
            runId: context.run.id,
            sessionKey: context.sessionKey,
          });
        }
        if (waitingOnService) continue;
        consecutiveErrors += 1;
        if (consecutiveErrors >= this.maxPollErrors) {
          if (
            context.reconcileAccepted === true &&
            RUN_OBSERVER_TRANSIENT_ERROR_CODES.has(failure.code)
          ) {
            state.observerRecoveryAttempts = Math.min(
              32,
              (state.observerRecoveryAttempts || 0) + 1,
            );
            return { kind: "observation-lost", error: failure, streamId, afterSeq };
          }
          if (context.reconcileAccepted === true) {
            this._invokeHook(context.hooks, "status", {
              kind: "needs_verification",
              text: "needs_verification",
            });
            return { kind: "verification-required", streamId, afterSeq };
          }
          this._clearSessionRuntime(context.sessionKey, context.run.id);
          this._settleError(state, context.hooks, failure.message);
          return { kind: "settled", streamId, afterSeq };
        }
        await this.delay(Math.min(1_000, 25 * 2 ** (consecutiveErrors - 1)));
        continue;
      }
      if (result.runId !== context.run.id) {
        if (!context.poll.consumerCancelled) {
          this._invokeHook(context.hooks, "status", {
            kind: "needs_verification",
            text: "needs_verification",
          });
        }
        return { kind: "verification-required", streamId, afterSeq };
      }
      state.observerRecoveryAttempts = 0;
      if (context.poll.cancelled || context.generation !== this._generation) {
        const settled = await this._settleReturnedTerminal(context, state, result);
        if (settled) return { kind: "settled", streamId, afterSeq };
        return {
          kind: context.poll.consumerCancelled ? "consumer-cancelled" : "observation-lost",
          error: safeError(null, "SERVICE_UNAVAILABLE"),
          streamId,
          afterSeq,
        };
      }
      const nextStreamId = result.streamId;
      const nextSeq = result.nextCursor;
      if (snapshotStreamIndex !== null) {
        if (result.gap === null) {
          // A reconnect needs the current approval before any historical events.
          // One of the two fixed ids always differs from the live stream id.
          snapshotStreamIndex += 1;
          if (snapshotStreamIndex >= RUN_RECONCILE_STREAM_IDS.length)
            throw safeError(null, "CHAT_RESPONSE_INVALID");
          streamId = RUN_RECONCILE_STREAM_IDS[snapshotStreamIndex];
          afterSeq = 0;
          continue;
        }
        snapshotStreamIndex = null;
      }
      if (result.gap !== null) {
        state.textFragment = null;
        state.progressTools?.clear();
        state.replayThroughSeq = null;
        state.historyRequired = true;
        const snapshotRun = runFromSnapshot(result.snapshot, context.run.id);
        if (!snapshotRun) {
          this._invokeHook(context.hooks, "status", {
            kind: "needs_verification",
            text: "needs_verification",
          });
          return { kind: "verification-required", streamId, afterSeq };
        }
        this._assertRunBinding(context.target, snapshotRun);
        if (TERMINAL_RUN_STATUSES.has(snapshotRun.status)) {
          await this._settleTerminal(context, state, snapshotRun);
          return { kind: "settled", streamId, afterSeq };
        }
        if (context.run.source !== "cron" && state.nativeContent?.hasUi) {
          try {
            if (await this._restoreNativeUiHistory(context, state))
              this._emitNativeContent(context, state, "delta");
          } catch {}
        }
        await this._consumeActiveSnapshot(context, state, snapshotRun, result.snapshot);
      } else {
        for (const item of result.events) {
          const terminal = await this._consumeEvent(context, state, item);
          if (terminal) return { kind: "settled", streamId, afterSeq };
        }
      }
      if (Number.isSafeInteger(state.replayThroughSeq) && nextSeq >= state.replayThroughSeq) {
        state.replayThroughSeq = null;
      }
      // Do not acknowledge an event page before its content has been applied.
      streamId = nextStreamId;
      afterSeq = nextSeq;
      if (result.hasMore) continue;
      if (context.reconcileAccepted === true && context.run.source === "chat") {
        const sample = observeRunProgress(
          state,
          context.run,
          this.readinessNow(),
          result.gap !== null || result.events.length > 0,
        );
        if (sample)
          this._sendLatency.record({
            ...sample,
            outcome: "unknown",
            runId: context.run.id,
            sessionKey: context.sessionKey,
          });
      }
      await this.delay(this.pollIntervalMs);
    }
    return {
      kind: context.poll.consumerCancelled ? "consumer-cancelled" : "observation-lost",
      error: safeError(null, "SERVICE_UNAVAILABLE"),
      streamId,
      afterSeq,
    };
  }

  async _reconcileAcceptedRun(context, initialError) {
    let failure = safeError(initialError);
    let attempt = 0;
    let waitedForRecovery = false;
    const busy = {};
    while (attempt < this.maxPollErrors) {
      if (context.poll.consumerCancelled) return null;
      if (this._state === "stopping" || (this._state === "stopped" && !this._retryOnStatus)) {
        throw failure;
      }
      const generation = this._generation;
      try {
        const result = await this._call("run.get", { runId: context.run.id });
        this._assertRunBinding(context.target, result.run);
        if (context.poll.consumerCancelled) return null;
        if (generation !== this._generation) {
          if (TERMINAL_RUN_STATUSES.has(result.run.status)) {
            context.run = result.run;
            if (result.run.status === "completed") context.state.historyRequired = true;
            await this._settleTerminal(context, context.state, result.run, { skipHistory: true });
            return null;
          }
          attempt += 1;
          if (attempt < this.maxPollErrors) {
            await this.delay(Math.min(1_000, 25 * 2 ** (attempt - 1)));
          }
          continue;
        }
        let target = context.target;
        if (context.resolveTarget) target = await context.resolveTarget();
        else
          try {
            target = this._sessionTarget(context.key);
          } catch {
            /* frozen binding remains valid */
          }
        this._assertRunBinding(target, result.run);
        context.poll.cancelled = false;
        this._polls.add(context.poll);
        context.target = target;
        context.run = result.run;
        context.generation = generation;
        if (TERMINAL_RUN_STATUSES.has(result.run.status)) {
          if (result.run.status === "completed") context.state.historyRequired = true;
          await this._settleTerminal(context, context.state, result.run);
          return null;
        }
        this._expireSupersededPrompts(context, result.run.waitingRequestId);
        this._activeBySession.set(context.sessionKey, {
          runId: result.run.id,
          requestId: result.run.waitingRequestId,
          status: result.run.status,
          run: result.run,
        });
        return { target, run: result.run, generation };
      } catch (error) {
        failure = safeError(error);
        if (!RUN_OBSERVER_TRANSIENT_ERROR_CODES.has(failure.code)) throw failure;
        if (this._serviceBusyRetry(failure, busy)) continue;
        if (
          !waitedForRecovery &&
          (this._state === "starting" ||
            this._state === "recovering" ||
            (this._state === "stopped" && this._retryOnStatus))
        ) {
          waitedForRecovery = true;
          const recovery = await Promise.race([
            this.start().then((ready) => ({ ready })),
            context.poll.consumerCancellation.then(() => null),
          ]);
          if (recovery === null || context.poll.consumerCancelled) return null;
          if (!recovery.ready) throw safeError(null, "SERVICE_UNAVAILABLE");
          continue;
        }
      }
      attempt += 1;
      if (attempt < this.maxPollErrors) {
        await this.delay(Math.min(1_000, 25 * 2 ** (attempt - 1)));
      }
    }
    throw failure;
  }

  async _settleReturnedTerminal(context, state, result) {
    if (context.poll.consumerCancelled) return false;
    let terminal = null;
    let requiredInputTokens;
    if (result.gap !== null) {
      const snapshotRun = runFromSnapshot(result.snapshot, context.run.id);
      if (snapshotRun && TERMINAL_RUN_STATUSES.has(snapshotRun.status)) {
        this._assertRunBinding(context.target, snapshotRun);
        terminal = snapshotRun;
      }
    } else {
      const terminalIndex = result.events.findIndex((item) => item.type === "terminal");
      if (terminalIndex >= 0) {
        for (const raw of result.events.slice(0, terminalIndex)) {
          if (context.run.source === "cron") continue;
          const item = require("../agent-service/chat-text-fragments").consumeChatTextFragment(
            state,
            raw,
          );
          if (!item) continue;
          const payload = item.payload || {};
          if (["text.delta", "text", "page_artifact"].includes(item.type))
            reduceNativeContent(state, context.run.id, item);
          if (item.type === "text.delta" && safeString(payload.delta, MESSAGE_BYTES)) {
            state.text += payload.delta;
          } else if (item.type === "text" && safeString(payload.text, MESSAGE_BYTES)) {
            if (!state.text) state.text = payload.text;
            else if (
              payload.text.startsWith(state.text) ||
              state.text.trimEnd() === payload.text.trimEnd()
            )
              state.text = payload.text;
            else if (!state.text.endsWith(payload.text)) state.text += payload.text;
            if (payload.phase === "commentary") state.text = "";
          }
        }
        const payload = result.events[terminalIndex].payload || {};
        state.failure = runtimeFailureDetail(payload.failure);
        requiredInputTokens = payload.requiredInputTokens;
        if (TERMINAL_RUN_STATUSES.has(payload.status)) {
          terminal = {
            ...context.run,
            status: payload.status,
            resultSummary: payload.resultSummary ?? null,
            errorCode: payload.errorCode ?? null,
          };
        }
      }
    }
    if (!terminal) return false;
    await this._settleTerminal(context, state, terminal, {
      skipHistory: true,
      failure: state.failure,
      requiredInputTokens,
    });
    return true;
  }

  async _consumeEvent(context, state, raw) {
    const event = require("../agent-service/chat-text-fragments").consumeChatTextFragment(
      state,
      raw,
    );
    if (!event) return;
    const payload = event.payload || {};
    // Cron output is an atomic delivery at terminal success. Interactive
    // requests/status still flow immediately; raw events remain in the audit.
    if (
      context.run.source === "cron" &&
      [
        "text.delta",
        "text",
        "page_artifact",
        "reasoning.delta",
        "reasoning",
        "plan",
        "tool.start",
        "tool.update",
        "tool.result",
      ].includes(event.type)
    )
      return false;
    const textKey = ["text.delta", "text"].includes(event.type)
      ? nativeTextReplayKey(payload)
      : null;
    if (textKey && state.sealedTextItems?.has(textKey)) return false;
    // Only the request that was still pending at attachment may be recovered
    // from the historical prefix. New requests beyond that prefix stay live.
    if (
      ["approval", "prompt"].includes(event.type) &&
      Number.isSafeInteger(event.seq) &&
      Number.isSafeInteger(state.replayThroughSeq) &&
      event.seq <= state.replayThroughSeq &&
      payload.requestId !== state.replayWaitingRequestId
    )
      return false;
    const fragment = event.type === "text.delta" ? payload.delta : payload.text;
    const replyPhase =
      payload.phase === "commentary" ||
      (payload.phase === "final_answer" && typeof fragment === "string" && fragment.trim())
        ? payload.phase
        : undefined;
    const textMeta = {
      runId: context.run.id,
      displayId: `native-run:${context.run.id}`,
      replyPhase,
    };
    if (["text.delta", "text", "page_artifact"].includes(event.type)) {
      const view = reduceNativeContent(state, context.run.id, event);
      if (view.hasUi)
        this._emitNativeContent(context, state, "delta", {
          replyPhase,
          ...(event.type === "text" && replyPhase === "commentary"
            ? { sealedActivityId: payload.segmentId || `native-text:${context.run.id}:legacy` }
            : {}),
        });
    }
    if (event.type === "text.delta" && safeString(payload.delta, MESSAGE_BYTES)) {
      state.text += payload.delta;
      if (!state.nativeContent?.hasUi)
        this._invokeHook(context.hooks, "delta", state.text, textMeta);
    } else if (event.type === "text" && safeString(payload.text, MESSAGE_BYTES)) {
      const previous = state.text;
      if (!state.text) state.text = payload.text;
      else if (
        payload.text.startsWith(state.text) ||
        state.text.trimEnd() === payload.text.trimEnd()
      )
        state.text = payload.text;
      else if (!state.text.endsWith(payload.text)) state.text += payload.text;
      // Completion can identify a previously unmarked streaming segment.
      if (
        state.text &&
        !state.nativeContent?.hasUi &&
        (state.text !== previous || replyPhase === "final_answer")
      )
        this._invokeHook(context.hooks, "delta", state.text, textMeta);
      if (textKey && ["commentary", "final_answer"].includes(payload.phase)) {
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        (state.sealedTextItems ||= new Set()).add(textKey);
      }
      if (payload.phase === "commentary") {
        if (!state.nativeContent?.hasUi)
          this._invokeHook(context.hooks, "interim", state.text, {
            runId: context.run.id,
            displayId: `native-run:${context.run.id}`,
            activityId: payload.segmentId || payload.itemId,
          });
        state.text = "";
      }
    } else if (event.type === "reasoning.delta" && safeString(payload.delta, MESSAGE_BYTES)) {
      state.reasoning += payload.delta;
      this._invokeHook(context.hooks, "thinking", state.reasoning);
    } else if (event.type === "reasoning") {
      const reasoning = Array.isArray(payload.reasoning)
        ? payload.reasoning.filter((value) => typeof value === "string").join("\n")
        : typeof payload.reasoning === "string"
          ? payload.reasoning
          : "";
      if (reasoning) {
        state.reasoning = reasoning;
        this._invokeHook(context.hooks, "thinking", reasoning);
      }
    } else if (event.type === "plan" && Array.isArray(payload.plan)) {
      const entries = payload.plan
        .map((entry) => ({
          content: String(entry?.step ?? entry?.content ?? ""),
          status:
            entry?.status === "inProgress"
              ? "in_progress"
              : typeof entry?.status === "string"
                ? entry.status
                : undefined,
        }))
        .filter((entry) => entry.content);
      const delta =
        safeString(payload.delta, MESSAGE_BYTES) && payload.delta.length > 0
          ? payload.delta
          : safeString(payload.text, MESSAGE_BYTES) && payload.text.length > 0
            ? payload.text
            : null;
      if (delta) entries.push({ content: delta, status: "in_progress" });
      this._invokeHook(context.hooks, "plan", entries);
    } else if (["tool.start", "tool.update", "tool.result"].includes(event.type)) {
      const toolId = payload.toolCallId || payload.itemId;
      if (safeString(toolId, 512)) {
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        const open = (state.progressTools ||= new Set());
        if (event.type === "tool.result") open.delete(toolId);
        else if (open.size < 64) open.add(toolId);
      }
      const tool = ownDataObject(payload.tool) ? payload.tool : {};
      const failureMeta = {
        ...(Number.isSafeInteger(tool.exitCode) && tool.exitCode !== 0
          ? { exitCode: tool.exitCode }
          : {}),
        ...(typeof tool.errorCode === "string" ? { errorCode: tool.errorCode } : {}),
      };
      const partialResult =
        boundedText(payload.delta, 2 * 1024) ||
        boundedText(payload.message, 2 * 1024) ||
        boundedText(payload.progress, 2 * 1024);
      const result =
        boundedText(tool.resultSummary, 2 * 1024) ||
        (Object.keys(failureMeta).length > 0 ? failureMeta : undefined);
      this._invokeHook(context.hooks, "tool", {
        toolCallId: payload.toolCallId || payload.itemId,
        name: tool.name || tool.kind,
        args: ownDataObject(tool.displayArgs) ? tool.displayArgs : undefined,
        phase:
          event.type === "tool.start"
            ? "start"
            : event.type === "tool.result"
              ? "result"
              : "update",
        result: event.type === "tool.result" ? result : undefined,
        pluginAppCallId:
          event.type === "tool.result"
            ? require("./plugin-app-call-reference").pluginAppCallId(tool.pluginAppCallId) ||
              undefined
            : undefined,
        partialResult: event.type === "tool.update" ? partialResult : undefined,
        isError: tool.status === "failed" || tool.isError === true,
        durationS:
          Number.isSafeInteger(tool.durationMs) && tool.durationMs > 0
            ? tool.durationMs / 1000
            : undefined,
      });
    } else if (event.type === "status") {
      const status = payload.status || "status";
      if (safeString(payload.requestId, 128)) {
        this._expirePrompt(context, payload.requestId);
      }
      this._emitRunStatus(context.hooks, state, status, payload, context.run.id);
    } else if (event.type === "approval") {
      let request;
      try {
        request = normalizeInteractiveRequestV1({
          runId: context.run.id,
          eventType: "approval",
          payload,
          expiresAt: payload.expiresAt ?? null,
        });
      } catch {
        throw safeError(null, "CHAT_RESPONSE_INVALID");
      }
      this._rememberPrompt(context.sessionKey, context.run.id, payload, "approval", request);
      this._invokeHook(context.hooks, "prompt", request);
    } else if (event.type === "prompt") {
      let request;
      try {
        request = normalizeInteractiveRequestV1({
          runId: context.run.id,
          eventType: "prompt",
          payload,
          expiresAt: payload.expiresAt ?? null,
        });
      } catch {
        throw safeError(null, "CHAT_RESPONSE_INVALID");
      }
      this._rememberPrompt(context.sessionKey, context.run.id, payload, "input", request);
      this._invokeHook(context.hooks, "prompt", request);
    } else if (event.type === "terminal") {
      const terminal = {
        ...context.run,
        status: payload.status,
        resultSummary: payload.resultSummary ?? null,
        errorCode: payload.errorCode ?? null,
      };
      await this._settleTerminal(context, state, terminal, {
        cronOutput: payload.cronOutput,
        failure: payload.failure,
        requiredInputTokens: payload.requiredInputTokens,
      });
      return true;
    }
    return false;
  }

  _observedRunSteer(run) {
    if (run.status !== "running") return undefined;
    const ref = run.runtimeTurnRef;
    if (!ref) return false;
    const features = this._runtimeProofFor(ref.runtimeAccountId)?.features;
    if (features) return features.steer === "supported";
    return ref.runtime.startsWith("ext-") ? undefined : NATIVE_STEER_RUNTIMES.has(ref.runtime);
  }

  _emitRunStatus(hooks, state, status, payload = {}, nativeRunId) {
    if (
      ![
        "queued",
        "starting",
        "running",
        "retrying",
        "waiting_approval",
        "waiting_input",
        "compacting",
        "compacted",
      ].includes(status)
    )
      return;
    const preparationStage =
      status === "queued"
        ? payload?.reason === "CONTEXT_PREPARING"
          ? "context"
          : payload?.reason === "RUNTIME_PREPARING"
            ? "capabilities"
            : payload?.reason === "CONTEXT_COMPACTING"
              ? payload.stage === "reconnecting"
                ? "reconnecting"
                : "compacting"
              : null
        : null;
    if (preparationStage) {
      // Durable admission is still pending, but the assistant is being prepared
      // now. Project the same phase for live events and recovered snapshots.
      status = "starting";
      payload = { stage: preparationStage };
    }
    const reason =
      status === "queued"
        ? boundedText(payload?.reason, 128) || null
        : status === "retrying" &&
            ["RUNTIME_RATE_LIMITED", "RUNTIME_UPSTREAM_UNAVAILABLE"].includes(payload?.reason)
          ? payload.reason
          : null;
    const queuedAt =
      status === "queued" && Number.isSafeInteger(payload?.queuedAt) && payload.queuedAt >= 0
        ? payload.queuedAt
        : null;
    const stage =
      ["starting", "running"].includes(status) &&
      [
        "preparing",
        "context",
        "compacting",
        "capabilities",
        "connecting",
        "reconnecting",
        "restoring",
        "opening",
        "waiting",
      ].includes(payload?.stage)
        ? payload.stage
        : null;
    const reportedSteer =
      status === "running" && typeof payload?.steer === "boolean" && nativeRunId
        ? payload.steer
        : undefined;
    if (
      state.lastStatus === status &&
      state.lastQueueReason === reason &&
      state.lastQueuedAt === queuedAt &&
      state.lastStartupStage === stage &&
      (reportedSteer === undefined || state.lastSteer === reportedSteer)
    )
      return;
    if (reportedSteer !== undefined) state.lastSteer = reportedSteer;
    state.lastStartupStage = stage;
    state.lastStatus = status;
    state.lastQueueReason = reason;
    state.lastQueuedAt = queuedAt;
    this._invokeHook(hooks, "status", {
      kind: status,
      text: status,
      ...(reason ? { reason } : {}),
      ...(queuedAt !== null ? { queuedAt } : {}),
      ...(stage ? { stage } : {}),
      ...(reportedSteer !== undefined ? { steer: reportedSteer, nativeRunId } : {}),
    });
  }

  async _consumeActiveSnapshot(context, state, snapshotRun, snapshot = null) {
    this._expireSupersededPrompts(context, snapshotRun.waitingRequestId);
    this._activeBySession.set(context.sessionKey, {
      runId: snapshotRun.id,
      requestId: snapshotRun.waitingRequestId,
      status: snapshotRun.status,
      run: snapshotRun,
    });
    this._emitRunStatus(
      context.hooks,
      state,
      snapshotRun.status,
      snapshot?.queue ?? { steer: state.lastSteer ?? this._observedRunSteer(snapshotRun) },
      snapshotRun.id,
    );
    if (
      !["waiting_approval", "waiting_input"].includes(snapshotRun.status) ||
      !snapshotRun.waitingRequestId
    )
      return;
    const kind = snapshotRun.status === "waiting_approval" ? "approval" : "input";
    let record = this._promptByRequest.get(snapshotRun.waitingRequestId);
    if (
      !record ||
      record.sessionKey !== context.sessionKey ||
      record.runId !== snapshotRun.id ||
      record.kind !== kind
    ) {
      const eventType = kind === "approval" ? "approval" : "prompt";
      const request = interactionFromSnapshot(
        snapshot,
        snapshotRun.id,
        snapshotRun.waitingRequestId,
        eventType,
      );
      if (request) {
        record = this._rememberPrompt(
          context.sessionKey,
          snapshotRun.id,
          snapshot.interaction.payload,
          kind,
          request,
        );
      }
      if (!record) {
        throw safeError(null, "CHAT_RESPONSE_INVALID");
      }
    }
    this._invokeHook(context.hooks, "prompt", record.request);
  }

  _expirePrompt(context, requestId) {
    const record = this._promptByRequest.get(requestId);
    if (!record || record.sessionKey !== context.sessionKey || record.runId !== context.run.id)
      return;
    this._promptByRequest.delete(requestId);
    this._invokeHook(context.hooks, "promptExpire", { requestId });
  }

  _expireSupersededPrompts(context, waitingRequestId) {
    for (const record of this._promptByRequest.values()) {
      if (
        record.sessionKey === context.sessionKey &&
        record.runId === context.run.id &&
        record.requestId !== waitingRequestId
      ) {
        this._expirePrompt(context, record.requestId);
      }
    }
  }

  _rememberPrompt(sessionKey, runId, payload, kind, request = null, watchId = null) {
    if (!safeString(payload.requestId, 128)) return;
    const existing = this._promptByRequest.get(payload.requestId);
    const sameInteraction =
      existing?.sessionKey === sessionKey &&
      existing.runId === runId &&
      existing.requestId === payload.requestId &&
      existing.kind === kind;
    const record = {
      sessionKey,
      runId,
      requestId: payload.requestId,
      kind,
      ...(watchId && { watchId }),
      request: request ? structuredClone(request) : null,
      ...(sameInteraction && existing.federation === true
        ? {
            federation: true,
            federationProfileId: existing.federationProfileId,
          }
        : {}),
    };
    this._promptByRequest.set(payload.requestId, record);
    // A detached watch can wait for input alongside a foreground turn.
    if (watchId) return record;
    const previous = this._activeBySession.get(sessionKey);
    this._activeBySession.set(sessionKey, {
      runId,
      requestId: payload.requestId,
      status: kind === "approval" ? "waiting_approval" : "waiting_input",
      run: previous?.runId === runId ? previous.run : undefined,
    });
    return record;
  }

  async _readObservedRunHistory(context, options) {
    const bound = context.resolveTarget ? await context.resolveTarget() : undefined;
    return this._getHistoryItems(context.key, bound, options, context.run);
  }

  async _restoreNativeUiHistory(context, state) {
    const items = await this._readObservedRunHistory(context);
    const messages = reassembleHistory(items.filter((item) => item.runId === context.run.id));
    const history = nativeHistoryContent(messages, context.run.id);
    if (!history.hasUi || context.poll.consumerCancelled) return false;
    const canonicalIds = new Set(history.parts.map((part) => part.segmentId));
    history.parts.push(
      ...(state.nativeContent?.parts || []).filter((part) => !canonicalIds.has(part.segmentId)),
    );
    history.byId = new Map(history.parts.map((part) => [part.segmentId, part]));
    state.nativeContent = history;
    return true;
  }

  _emitNativeContent(context, state, mode, extra = {}) {
    if (!state.nativeContent?.hasUi || typeof context.hooks.nativeContent !== "function")
      return false;
    this._invokeHook(
      context.hooks,
      "nativeContent",
      mode,
      projectNativeContent(state.nativeContent),
      {
        runId: context.run.id,
        displayId: `native-run:${context.run.id}`,
        ...extra,
      },
    );
    return true;
  }

  async _settleTerminal(context, state, terminal, options = {}) {
    if (state.settled) return;
    if (context.run.source === "cron" && terminal.status === "completed") {
      let output = options.cronOutput;
      try {
        if (!require("../agent-service/cron-output-policy").validCronOutput(output)) {
          const values = await this._cronRunsForJob(
            context.run.sourceId,
            this._assertKnownProfileId(context.run.profileId),
          );
          const value = values.find((item) => item.run.id === terminal.id);
          if (!value || value.run.status !== terminal.status)
            throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
          output = value.cronOutput;
        }
        if (output?.disposition === "pending") throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      } catch {
        // Unknown disposition is not permission to fall back to raw text.
        this._invokeHook(context.hooks, "status", {
          kind: "needs_verification",
          text: "needs_verification",
        });
        return;
      }
      if (terminal.status === "completed" && output?.disposition === "silent") {
        state.settled = true;
        this._clearSessionRuntime(context.sessionKey, context.run.id);
        if (!context.poll.consumerCancelled)
          this._invokeHook(context.hooks, "final", "", false, {
            runId: terminal.id,
            notificationCategory: "cron",
            outputDisposition: "silent",
          });
        return;
      }
      state.text = "";
      state.historyRequired = true;
    }
    state.settled = true;
    const pendingRequestId =
      terminal.waitingRequestId || this._activeBySession.get(context.sessionKey)?.requestId || null;
    this._clearSessionRuntime(context.sessionKey, context.run.id);
    // Reconcile canonical publications even when their ready notification was
    // lost. Failed/canceled Runs own their ready artifacts just as completed do.
    if ((state.nativeContent?.hasUi || state.historyRequired) && options.skipHistory !== true) {
      try {
        await this._restoreNativeUiHistory(context, state);
      } catch {
        /* Retain the accepted live projection if history is unavailable. */
      }
    }
    if (terminal.status === "canceled" && !terminal.errorCode) {
      if (context.poll.consumerCancelled) return;
      if (!this._emitNativeContent(context, state, "aborted", { runId: terminal.id })) {
        this._invokeHook(context.hooks, "final", state.text || "", false, {
          runId: terminal.id,
          displayId: `native-run:${terminal.id}`,
          stopReason: "aborted",
        });
      }
      return;
    }
    let failure = runtimeFailureDetail(options.failure);
    const interruptedReply =
      context.run.source === "chat" && isInterruptedReply(terminal.status, terminal.errorCode);
    if (
      (interruptedReply || (!failure && !Object.hasOwn(options, "failure"))) &&
      ["failed", "interrupted"].includes(terminal.status) &&
      options.skipHistory !== true
    ) {
      try {
        // The terminal has already been persisted before the live stream.
        // Only read the recent tail for its Service-verified activation notice.
        const items = await this._readObservedRunHistory(
          context,
          interruptedReply ? { limit: 12 } : undefined,
        );
        const messages = reassembleHistory(
          items.filter((item) => item.runId === terminal.id && item.type === "error"),
        );
        const savedTask =
          interruptedReply &&
          messages.find(
            (message) =>
              message.role === "system" &&
              ((message.notice === "scheduleSaved" &&
                message.errorCode === "SCHEDULE_SAVED_REPLY_INTERRUPTED") ||
                (message.notice === "tasksSaved" &&
                  message.errorCode === "TASKS_SAVED_REPLY_INTERRUPTED")),
          );
        if (savedTask) {
          terminal = { ...terminal, errorCode: savedTask.errorCode };
          failure = undefined;
        } else if (
          interruptedReply &&
          messages.some(
            (message) =>
              message.role === "system" &&
              message.notice === "followUpCreated" &&
              message.errorCode === "FOLLOW_UP_CREATED_REPLY_INTERRUPTED",
          )
        ) {
          terminal = { ...terminal, errorCode: "FOLLOW_UP_CREATED_REPLY_INTERRUPTED" };
          failure = undefined;
        } else
          failure ??= messages.find(
            (message) =>
              message.role === "system" &&
              message.errorCode === displayedRuntimeErrorCode(terminal.errorCode, message.failure),
          )?.failure;
      } catch {
        /* Missing diagnostics never change the proven terminal status. */
      }
    }
    if (context.poll?.consumerCancelled) return;
    if (state.nativeContent?.hasUi && typeof context.hooks.nativeContent === "function") {
      if (context.poll.consumerCancelled) return;
      const code = displayedRuntimeErrorCode(
        terminal.errorCode || (terminal.status === "canceled" ? "RUN_CANCELED" : "RUN_FAILED"),
        failure,
      );
      const errorMessage =
        terminal.status === "completed"
          ? null
          : code === "SERVICE_RESTARTED"
            ? "Agent Service 已重启，本次任务已中断，请重试"
            : runtimeErrorMessage(code, failure);
      this._emitNativeContent(context, state, "final", {
        runId: terminal.id,
        ...(errorMessage ? { errorMessage, errorCode: code } : {}),
      });
      return;
    }
    if (terminal.status === "completed") {
      let text = state.nativeContent?.hasUi
        ? projectNativeContent(state.nativeContent, false)
            .map((part) =>
              part.type === "page_artifact"
                ? part.summary
                  ? `[页面：${part.title}] ${part.summary}`
                  : `[页面：${part.title}]`
                : part.text || "",
            )
            .join("\n\n")
        : state.historyRequired === true
          ? ""
          : state.text;
      if (!text && options.skipHistory !== true) {
        try {
          const items = await this._readObservedRunHistory(context);
          const messages = reassembleHistory(items.filter((item) => item.runId === terminal.id));
          const assistant = [...messages].reverse().find((message) => message.role === "assistant");
          const historyText =
            assistant?.content
              ?.filter((part) => part?.type === "text")
              .map((part) => part.text)
              .filter((part) => typeof part === "string")
              .join("\n") || "";
          if (!context.poll.cancelled && context.generation === this._generation)
            text = historyText;
        } catch {
          text = typeof terminal.resultSummary === "string" ? terminal.resultSummary : "";
        }
      }
      if (!text) text = typeof terminal.resultSummary === "string" ? terminal.resultSummary : "";
      if (context.poll.consumerCancelled) return;
      this._invokeHook(context.hooks, "final", text, false, {
        runId: terminal.id,
        displayId: `native-run:${terminal.id}`,
        ...(["cron", "inspiration"].includes(context.run.source)
          ? { notificationCategory: context.run.source }
          : {}),
      });
      return;
    }
    const code = displayedRuntimeErrorCode(
      typeof terminal.errorCode === "string" && SAFE_CODE_PATTERN.test(terminal.errorCode)
        ? terminal.errorCode
        : terminal.status === "canceled"
          ? "RUN_CANCELED"
          : "RUN_FAILED",
      failure,
    );
    if (code === "CODEX_PROMPT_TIMEOUT") {
      if (pendingRequestId) {
        this._invokeHook(context.hooks, "promptExpire", { requestId: pendingRequestId });
      }
      this._invokeHook(
        context.hooks,
        "error",
        "等待补充信息已超时（30 分钟）。任务已中断，请重新发送并及时完成输入",
      );
      return;
    }
    if (code === "SERVICE_RESTARTED") {
      this._invokeHook(context.hooks, "error", "Agent Service 已重启，本次任务已中断，请重试");
      return;
    }
    if (RUNTIME_START_MESSAGES[code] || failure) {
      const requiredInputTokens = options.requiredInputTokens;
      this._invokeHook(context.hooks, "error", runtimeErrorMessage(code, failure), {
        code,
        runId: terminal.id,
        ...(Number.isSafeInteger(requiredInputTokens) && requiredInputTokens > 0
          ? { requiredInputTokens }
          : {}),
      });
      return;
    }
    this._invokeHook(context.hooks, "error", `Shoggoth 任务未完成 (${code})`);
  }

  _settleError(state, hooks, message) {
    if (state.settled) return;
    state.settled = true;
    this._invokeHook(hooks, "error", message);
  }

  async respondChatPrompt(key, data = {}) {
    // A stream can recover before the profile/session snapshot finishes loading.
    // Preserve the delivered approval while waiting for that same recovery.
    if (this._state === "recovering" && this._startPromise) await this._startPromise;
    const target = this._sessionTarget(key);
    const { sessionKey } = target;
    const record = this._promptByRequest.get(String(data.requestId || ""));
    if (!record || record.sessionKey !== sessionKey || !record.request) {
      throw safeError(null, "RUN_REQUEST_NOT_FOUND");
    }
    let response;
    try {
      response =
        record.request.fields.length === 0
          ? validateInteractiveResponseV1(record.request, { choice: data.choice })
          : validateInteractiveResponseV1(record.request, {
              action: data.action,
              answers: data.answers,
            });
    } catch {
      throw safeError(
        null,
        record.kind === "approval" ? "RUN_APPROVAL_DECISION_INVALID" : "RUN_INPUT_RESPONSE_INVALID",
      );
    }
    let result;
    if (record.request.kind === "runtime_approval") {
      result = await this._call("run.approval.respond", {
        operationId: `approval-${this.randomUUID()}`,
        createdAt: this.now(),
        runId: record.runId,
        requestId: record.requestId,
        choice: response.choice,
      });
    } else if (record.request.kind === "mcp_permission") {
      if (record.kind !== "input" || !MCP_TOOL_APPROVAL_CHOICES.has(response.choice)) {
        throw safeError(null, "RUN_INPUT_RESPONSE_INVALID");
      }
      result = await this._call("run.input.respond", {
        operationId: `input-${this.randomUUID()}`,
        createdAt: this.now(),
        runId: record.runId,
        requestId: record.requestId,
        action: response.choice === "deny" ? "cancel" : "submit",
        answers: {},
      });
    } else {
      if (record.kind !== "input") throw safeError(null, "RUN_INPUT_RESPONSE_INVALID");
      result = await this._call("run.input.respond", {
        operationId: `input-${this.randomUUID()}`,
        createdAt: this.now(),
        runId: record.runId,
        requestId: record.requestId,
        action: response.action,
        answers: response.answers,
      });
    }
    if (record.watchId) {
      if (
        result.run?.id !== record.runId ||
        result.run.source !== "watch" ||
        result.run.sourceId !== record.watchId ||
        target.profile.id !== result.run.profileId ||
        target.session.workspace !== result.run.workspace
      ) {
        throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      }
      if (this._promptByRequest.get(record.requestId) === record)
        this._promptByRequest.delete(record.requestId);
      return result;
    }
    this._assertRunBinding(target, result.run);
    if (result.run.id !== record.runId) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    this._promptByRequest.delete(record.requestId);
    this._activeBySession.set(sessionKey, {
      runId: result.run.id,
      requestId: result.run.waitingRequestId,
      status: result.run.status,
      run: result.run,
    });
    if (record.request.kind === "user_input") {
      // Use the committed display records, including the Service's masking or
      // fallback text. Reconstructing an echo from submitted fields can expose
      // a secret and would disagree with the eventual history replacement.
      const messages = await this._promptResponseHistory(record);
      if (messages.length) return { ...result, messages };
    }
    return result;
  }

  async _promptResponseHistory(record) {
    const { transcriptEventId } = require("../agent-service/transcript-store");
    const ids = [
      transcriptEventId("chat-request", record.requestId),
      transcriptEventId("interactive-response", record.requestId),
    ];
    const generation = this._generation,
      items = [],
      cursors = new Set();
    let cursor = null;
    try {
      // This is a bounded recent-history read, not a full transcript refresh.
      for (let page = 0; page < 8; page++) {
        const result = await this._call("chat.history", {
          sessionKey: record.sessionKey,
          cursor,
          limit: 20,
        });
        if (generation !== this._generation) return [];
        items.unshift(
          ...result.messages.filter(
            (item) =>
              item.runId === record.runId && ids.includes(item.fragment?.messageId ?? item.id),
          ),
        );
        if (
          ids.every((id) => items.some((item) => (item.fragment?.messageId ?? item.id) === id)) &&
          (!items[0]?.fragment || items[0].fragment.index === 0)
        ) {
          const messages = reassembleHistory(items);
          if (
            messages.length === 2 &&
            messages[0].id === ids[0] &&
            messages[0].role === "assistant" &&
            messages[1].id === ids[1] &&
            messages[1].role === "user"
          )
            return messages;
        }
        if (!result.hasMore || !result.nextCursor || cursors.has(result.nextCursor)) break;
        cursor = result.nextCursor;
        cursors.add(cursor);
      }
    } catch {
      /* The response was accepted. A display read must never invite resubmission. */
    }
    return [];
  }

  async _findActiveRun(target, { refresh = false } = {}) {
    const { sessionKey } = target;
    const cached = this._activeBySession.get(sessionKey);
    if (!refresh && cached?.run && ACTIVE_RUN_STATUSES.has(cached.status)) {
      return this._assertRunBinding(target, cached.run);
    }
    const runs = await this._page(
      "run.list",
      {
        profileId: target.profile.id,
        sessionKey,
        status: null,
      },
      "runs",
    );
    // Compaction shares the conversation's session key, but it owns no chat
    // turn or controls. It must not make an idle chat busy or unobservable.
    const active = runs.filter(
      (value) => value.source !== "compaction" && ACTIVE_RUN_STATUSES.has(value.status),
    );
    if (active.length > 1) throw safeError(null, "CHAT_SESSION_BUSY");
    if (active.length === 0) {
      if (cached) this._clearSessionRuntime(sessionKey, cached.runId);
      return null;
    }
    const run = this._assertRunBinding(target, active[0]);
    this._activeBySession.set(sessionKey, {
      runId: run.id,
      requestId: run.waitingRequestId,
      status: run.status,
      run,
    });
    return run;
  }

  async abortChat(key, runId, { idempotencyKey, observeOnly = false } = {}) {
    const target = this._sessionTarget(key);
    const { sessionKey } = target;
    if (
      (idempotencyKey !== undefined && (idempotencyKey === null || runId !== undefined)) ||
      (observeOnly && idempotencyKey === undefined && runId === undefined)
    ) {
      throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    }
    const observation = (run) => {
      if (!run || !TERMINAL_RUN_STATUSES.has(run.status)) {
        return { stateAuthority: "native-service", status: "verification", runId: run?.id ?? null };
      }
      this._clearSessionRuntime(sessionKey, run.id);
      return {
        stateAuthority: "native-service",
        status: "terminal",
        runId: run.id,
        runStatus: run.status,
      };
    };
    const cached = runId === undefined ? this._acceptedChatOperations.get(sessionKey) : null;
    const explicitOperationId =
      idempotencyKey === undefined
        ? null
        : sendOperationId(sessionKey, idempotencyKey, this.randomUUID);
    const operationId = explicitOperationId ?? cached?.operationId ?? null;
    const usingCachedReceipt = !explicitOperationId && !!cached;
    let active;
    if (operationId) {
      const original = await this._readChatOperation(target, operationId);
      const evictCached = () => {
        if (
          cached &&
          this._acceptedChatOperations.get(sessionKey)?.operationId === cached.operationId
        ) {
          this._acceptedChatOperations.delete(sessionKey);
        }
      };
      if (original.status === "accepted") {
        if (observeOnly) return { ...observation(null), runId: original.receipt.runId };
        const canceled = await this._call("chat.send.cancel", { operationId, sessionKey });
        if (
          canceled.operationId !== operationId ||
          canceled.sessionKey !== sessionKey ||
          canceled.runId !== original.receipt.runId
        )
          throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
        // The receipt binds the request. A queued run may still await
        // projection, so only a second exact read can prove its terminal state.
        const latest = await this._readChatOperation(target, operationId);
        if (latest.status === "found" && latest.run.id !== canceled.runId) {
          throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
        }
        return latest.status === "found"
          ? observation(latest.run)
          : { ...observation(null), runId: canceled.runId };
      }
      if (original.status === "found" && ACTIVE_RUN_STATUSES.has(original.run.status)) {
        if (cached?.operationId === operationId) evictCached();
        active = original.run;
      } else if (usingCachedReceipt) {
        evictCached();
        active = await this._findActiveRun(target);
      } else {
        if (cached?.operationId === operationId) evictCached();
        if (original.status === "unresolved") return observation(null);
        active = original.run;
      }
    } else if (runId !== undefined) {
      if (!safeString(runId, 128)) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      const result = await this._call("run.get", { runId });
      if (result.run?.id !== runId) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
      active = this._assertRunBinding(target, result.run);
    } else {
      active = await this._findActiveRun(target);
    }
    if (observeOnly || !active || !ACTIVE_RUN_STATUSES.has(active.status))
      return observation(active);
    const result = await this._call("chat.abort", {
      operationId: `abort-${this.randomUUID()}`,
      sessionKey,
      runId: active.id,
      createdAt: this.now(),
    });
    if (!result.run) return observation(active);
    this._assertRunBinding(target, result.run);
    if (result.run.id !== active.id) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    return observation(result.run);
  }

  async steerChat(key, message, expectedRunId) {
    const target = this._sessionTarget(key);
    const { sessionKey } = target;
    const active = await this._findActiveRun(target);
    if (!active) throw safeError(null, "WORK_RUN_NOT_FOUND");
    if (expectedRunId !== undefined && active.id !== expectedRunId)
      throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    const result = await this._call("chat.steer", {
      operationId: `steer-${this.randomUUID()}`,
      sessionKey,
      runId: active.id,
      message: String(message),
      createdAt: this.now(),
    });
    if (result.runId !== active.id) throw safeError(null, "WORK_RUN_CONTROL_MISMATCH");
    return result;
  }

  async watchSession(key, hooks = {}, opts = {}) {
    if (opts.signal?.aborted) return;
    // A saved transcript can reach the window before the adapter is ready to
    // observe an active Run. Attach only to the same completed generation.
    if (this._startGenerationActive(this._generation)) {
      const generation = this._generation;
      let ready = this._startPromise;
      const { signal } = opts;
      if (signal) {
        const cancelled = Promise.withResolvers();
        const cancel = () => cancelled.resolve(false);
        signal.addEventListener("abort", cancel, { once: true });
        ready = Promise.race([ready, cancelled.promise]).finally(() =>
          signal.removeEventListener("abort", cancel),
        );
      }
      if (!(await ready) || generation !== this._generation || signal?.aborted) return;
    }
    return this._watchSessionTarget(key, this._sessionTarget(key), hooks, opts);
  }

  async _watchSessionTarget(key, target, hooks, opts) {
    if (opts.signal?.aborted) return;
    const generation = this._generation;
    const active = await this._findActiveRun(target, { refresh: true });
    if (opts.signal?.aborted || generation !== this._generation) return;
    if (!active) {
      this._invokeHook(hooks, "status", { kind: "idle", text: "idle" });
      return;
    }
    let resolveConsumerCancellation;
    const poll = {
      cancelled: false,
      consumerCancelled: false,
      consumerCancellation: new Promise((resolve) => {
        resolveConsumerCancellation = resolve;
      }),
    };
    this._polls.add(poll);
    let removeAbort = null;
    if (opts.signal && typeof opts.signal.addEventListener === "function") {
      const cancel = () => {
        poll.cancelled = true;
        poll.consumerCancelled = true;
        resolveConsumerCancellation();
      };
      if (opts.signal.aborted) cancel();
      else {
        opts.signal.addEventListener("abort", cancel, { once: true });
        removeAbort = () => opts.signal.removeEventListener("abort", cancel);
      }
    }
    try {
      if (poll.cancelled) return;
      const steer = this._observedRunSteer(active);
      this._invokeHook(hooks, "status", {
        kind: active.status,
        text: active.status,
        nativeRunId: active.id,
        ...(steer !== undefined ? { steer } : {}),
      });
      if (poll.cancelled) return;
      // Seed only this consumer's displayed canonical sources from this Run.
      // Preserve their native-content projection so a later UI publication can
      // include the sealed prefix without replaying it as a new text bubble.
      const displayed = (Array.isArray(opts.history?.messages) ? opts.history.messages : []).filter(
        (message) => message?.shoggoth?.runId === active.id,
      );
      const nativeContent = nativeHistoryContent(displayed, active.id);
      nativeContent.byId = new Map(nativeContent.parts.map((part) => [part.segmentId, part]));
      const sealedTextItems = new Set(
        displayed.flatMap((message) =>
          message.role === "assistant"
            ? (message.content || [])
                .filter(
                  (part) =>
                    part?.type === "text" &&
                    part.text?.trim() &&
                    part.segmentId &&
                    part.sourceEventId,
                )
                .map(nativeTextReplayKey)
            : [],
        ),
      );
      await this._observeAcceptedRun({
        key,
        sessionKey: target.sessionKey,
        target,
        resolveTarget: opts.resolveTarget,
        run: active,
        hooks,
        poll,
        generation,
        state: {
          text: "",
          reasoning: "",
          settled: false,
          lastStatus: active.status,
          historyRequired: false,
          observerRecoveryAttempts: 0,
          nativeContent,
          sealedTextItems,
          replayThroughSeq: active.eventSeq,
          replayWaitingRequestId: active.waitingRequestId,
        },
        snapshotFirst: ["waiting_approval", "waiting_input"].includes(active.status),
      });
    } finally {
      removeAbort?.();
      this._polls.delete(poll);
    }
  }
}

module.exports = { ShoggothBackend };
