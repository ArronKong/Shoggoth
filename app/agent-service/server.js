const crypto = require("node:crypto");
const { ChatUiStore } = require("./chat-ui-store");
const { PageController } = require("./page-controller");
const { PAGE_RPC_METHODS, PAGE_PUBLIC_MESSAGES } = require("./page-contract");
const { syncAgentNameLinks } = require("./agent-name-links");
const { AgentFileStore } = require("./agent-file-store");
const agentFileProtocol = require("./agent-file-protocol");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { storageIssueCode } = require("../system-issue");
const { mcpAuthStorageFailure } = require("./mcp-helper-diagnostics");
const {
  MCP_CLIENT_REQUEST_TIMEOUT_MS,
  createMcpStdioHandler,
  runMcpStdioSession,
} = require("../shoggoth-mcp-helper");
const { createEventBuffer, jsonlBytes } = require("./event-buffer");
const {
  BACKEND_ID_PATTERN,
  DEFAULT_AGENT_PROFILE_ID,
  defaultAgentProfile,
  JsonlProductStore,
  STORE_SCHEMA_VERSION,
  validateModelProvider,
} = require("./product-store");
const { ACTIVE_WORK_RUN_STATUSES, createWorkDispatcher } = require("./work-run");
const { CodexRuntimePool } = require("./codex-runtime-pool");
const { CodexRuntimeAdapter } = require("./codex-runtime-adapter");
const { GrokBuildRuntimePool } = require("./grok-build-runtime-pool");
const { reconcileGrokUsage } = require("./grok-usage-reconcile");
const { GrokBuildRuntimeAdapter } = require("./grok-build-runtime-adapter");
const { AntigravityRuntimePool } = require("./antigravity-runtime-pool");
const { AntigravityRuntimeAdapter } = require("./antigravity-runtime-adapter");
const { PiRuntimePool } = require("./pi-runtime-pool");
const { PiRuntimeAdapter } = require("./pi-runtime-adapter");
const { ClaudeCodeRuntimePool } = require("./claude-code-runtime-pool");
const { ClaudeCodeRuntimeAdapter } = require("./claude-code-runtime-adapter");
const { OpenCodeRuntimePool } = require("./opencode-runtime-pool");
const { OpenCodeRuntimeAdapter } = require("./opencode-runtime-adapter");
const { DeepSeekHarnessRuntimePool } = require("./deepseek-harness-runtime-pool");
const { DeepSeekHarnessRuntimeAdapter } = require("./deepseek-harness-runtime-adapter");
const { RuntimeAdapterRegistry } = require("./runtime-adapter-registry");
const runtimeExtensionStatusProtocol = require("./runtime-extension-status-protocol");
const { createRuntimeExtensionStatusController } = require("./runtime-extension-status-controller");
const { runtimeBinding, validRuntimeAccountId } = require("./runtime-adapter");
const { RuntimeMcpGateIssuer } = require("./runtime-mcp-gate");
const {
  BUILTIN_CLI_AGENT_PROFILES,
  ensureBuiltinCliAgentProfiles,
} = require("./builtin-cli-profiles");
const { BuiltinAgentState } = require("./builtin-agent-state");
const { assignBuiltinAgentAvatar } = require("./builtin-agent-avatars");
const { agentGreeting } = require("./agent-greeting");
const { createRuntimeCliAuth } = require("../runtime-cli-auth");
const cliVersionProtocol = require("./runtime-cli-version-protocol");
const { createRuntimeCliVersions } = require("./runtime-cli-versions");
const { SYSTEM_CLI_DISCOVERY_METHOD } = require("./system-cli-discovery");
const { CodexRuntimeConfigWriter } = require("./codex-runtime-config");
const { EncryptedSecretStore } = require("./encrypted-secret-store");
const { RunExecutionStore } = require("./run-execution-store");
const { McpAuthSecretStore } = require("./mcp-auth-secret-store");
const { InProcessMcpCryptoBroker } = require("./mcp-crypto-broker");
const { McpSessionManager } = require("./mcp-session-manager");
const { ProviderRuntimeBridge } = require("./provider-runtime-bridge");
const {
  captureExecutionProviderRoute,
  assertExecutionProviderRouteCurrent,
} = require("./execution-provider-route");
const { ProviderService } = require("./codex-provider-service");
const { reconcileProviderCredentialSecrets } = require("./provider-secret-reconciliation");
const { AccountAuthStateStore } = require("./account-auth-state-store");
const { AccountAuthManager } = require("./account-auth-manager");
const { NativeCodexAuth } = require("./codex-native-auth");
const { RuntimeAccountAdmission } = require("./runtime-account-admission");
const { NativeRuntimeConfig } = require("./native-runtime-config");
const { RuntimeStartupGate } = require("./runtime-startup-gate");
const {
  NATIVE_RUNTIME_CONFIG_METHODS,
  NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES,
  validateNativeRuntimeConfigParams,
  validateNativeRuntimeConfigResult,
} = require("./native-runtime-config-protocol");
const { NativeMemoryConfig } = require("./native-memory-config");
const { NativeMemorySharingConfig } = require("./native-memory-sharing-config");
const {
  NATIVE_MEMORY_SHARING_METHODS,
  NATIVE_MEMORY_SHARING_PUBLIC_MESSAGES,
  validateNativeMemorySharingParams,
  validateNativeMemorySharingResult,
} = require("./native-memory-sharing-protocol");
const activeMemoryCommand = require("./active-memory-command-protocol");
const activeMemoryStatus = require("./active-memory-status-protocol");
const memoryProviderOwnerProtocol = require("./memory-provider-owner-protocol.cjs");
const { createMemoryProviderOwnerRpc } = require("./memory-provider-owner-rpc");
const {
  NATIVE_MEMORY_CONFIG_METHODS,
  NATIVE_MEMORY_CONFIG_PUBLIC_MESSAGES,
  validateNativeMemoryConfigParams,
  validateNativeMemoryConfigResult,
} = require("./native-memory-config-protocol");
const { agentRuntimeProfileViews } = require("./agent-runtime-profile-views");
const { createRuntimeAccountServiceController } = require("./runtime-account-service-controller");
const { AntigravityAcpLoginManager } = require("./antigravity-acp-login-manager");
const { OpenCodeLoginManager } = require("./opencode-login-manager");
const { RuntimeSessionOwnershipStore } = require("./runtime-session-ownership-store");
const { assertCurrentStorageBaseline } = require("./storage-baseline");
const { ChatSessionStore } = require("./chat-session-store");
const { createStopImpact } = require("./stop-impact");
const { InspirationStore } = require("./inspiration-store");
const { InspirationService } = require("./inspiration-service");
const { HookStore } = require("./hook-store");
const { HookProcessHost } = require("./hook-process-host");
const { HookRunner } = require("./hook-runner");
const { HookService } = require("./hook-service");
const { HookToolExecution } = require("./hook-tool-execution");
const { HookWorkspaceWriters } = require("./hook-workspace-writers");
const { glob: hookToolMatches } = require("./hook-contract");
const { HOOK_TOOL_NAMES } = require("./hook-service-protocol");
const { ProactiveStore } = require("./proactive-store");
const learningProtocol = require("./self-improvement/protocol");
const { LearningStore } = require("./self-improvement/store");
const { LearningService } = require("./self-improvement/service");
const { LearningSources } = require("./self-improvement/sources");
const { LearnedSkillFacade } = require("./self-improvement/skill-facade");
const { WebService } = require("./web-service");
const { recordWebSearchFailure } = require("./web-search-diagnostics");
const { WebSettings } = require("./web-settings");
const webSettingsProtocol = require("./web-settings-protocol");
const { HeartbeatDocumentStore } = require("./heartbeat-document");
const { DailyReviewDocumentStore } = require("./daily-review-document");
const { ProactiveService } = require("./proactive-service");
const { ProactiveScheduler } = require("./proactive-scheduler");
const { InspirationReminderService } = require("./inspiration-reminder-service");
const { NoticeDeliveryController } = require("./notice-delivery-controller");
const {
  PROACTIVE_SERVICE_METHODS,
  PUBLIC_MESSAGES: PROACTIVE_PUBLIC_MESSAGES,
  validateParams: validateProactiveParams,
  validateResult: validateProactiveResult,
} = require("./proactive-service-protocol");
const PROACTIVE_SERVICE_METHOD_SET = new Set(PROACTIVE_SERVICE_METHODS);
const watchProtocol = require("./condition-watch-protocol");
const companionProtocol = require("./screen-companion");
const dashboardDesign = require("./dashboard-design");
const followUpProtocol = require("./follow-up-protocol");
const nativeExtensionProtocol = require("./native-extension-protocol");
const { NativeExtensionService } = require("./native-extension-service");
const { ConditionWatchStore, WATCH_LOCK } = require("./condition-watch-store");
const { ConditionWatchService } = require("./condition-watch-service");
const { ConnectorEventWatch } = require("./connector-event-watch");
const { ConnectorWatchStreams } = require("./connector-watch-streams");
const { matchesConnector, matchingWatchProviders } = require("./connector-watch-providers");
const { ComposioWatch, isComposioConnector } = require("./composio-watch");
const { GroupChatStore } = require("./group-chat-store");
const { GroupChatService } = require("./group-chat-service");
const { GroupChatDriver } = require("./group-chat-driver");
const { GroupNativeExecutor } = require("./group-native-executor");
const { GroupNativeToolExposure } = require("./group-native-tool-exposure");
const { GroupMemberDirectory } = require("./group-member-directory");
const { GroupExternalExecutor } = require("./group-external-executor");
const { GroupDraftTracker } = require("./group-drafts");
const { GroupAdapterChannel } = require("./group-adapter-channel");
const { isGroupChatRun } = require("./group-chat-run");
const {
  GROUP_CHAT_SERVICE_METHODS,
  PUBLIC_MESSAGES: GROUP_CHAT_PUBLIC_MESSAGES,
  validateParams: validateGroupChatParams,
  validateResult: validateGroupChatResult,
} = require("./group-chat-protocol");
const GROUP_CHAT_SERVICE_METHOD_SET = new Set(GROUP_CHAT_SERVICE_METHODS);
const { ExternalInspirationExecutor } = require("./external-inspiration-executor");
const {
  INSPIRATION_SERVICE_METHODS,
  PUBLIC_MESSAGES: INSPIRATION_PUBLIC_MESSAGES,
  validateInspirationServiceParams,
  validateInspirationServiceResult,
} = require("./inspiration-service-protocol");
const { AgentDefinitionStore } = require("./agent-definition-store");
const { TranscriptStore, transcriptEventId } = require("./transcript-store");
const { runtimeFailureDetail } = require("./runtime-failure-detail");
const { MemoryStore } = require("./memory-store");
const { MemoryEngine } = require("./memory-engine");
const { MemoryProvenanceStore } = require("./memory-provenance-store");
const { MemoryProvenanceService } = require("./memory-provenance-service");
const { MemoryCandidateStore } = require("./memory-candidate-store");
const { MemoryCandidateService } = require("./memory-candidate-service");
const { MemoryReviewService } = require("./memory-review-service");
const { importGrokMemory } = require("./shoggoth-memory/grok-memory-import.cjs");
const { CodexMemoryImportStore } = require("./codex-memory-import-store");
const { CodexMemoryImportService } = require("./codex-memory-import-service");
const { readCodexMemorySource } = require("./codex-memory-source");
const { ConversationMemoryService } = require("./conversation-memory-service");
const { ConversationRecallService } = require("./conversation-recall-service");
const { NativeMemorySemanticService } = require("./native-memory-semantic-service");
const { ConversationDefinitionService } = require("./conversation-definition-service");
const { ContextSnapshotStore } = require("./context-snapshot-store");
const { ContextCompiler } = require("./context-compiler");
const { NativeSkillStore } = require("./native-skill-store");
const { LarkCliConnectorController } = require("./lark-cli-connector-controller");
const {
  LARK_CLI_METHODS,
  validateLarkCliParams,
  validateLarkCliResult,
  larkCliPublicError,
} = require("../core/lark-cli-contract");
const { OfficialSkillConnectorController } = require("./official-skill-connector-controller");
const {
  OFFICIAL_SKILL_METHODS,
  validateOfficialSkillParams,
  validateOfficialSkillResult,
  officialSkillPublicError,
} = require("../core/official-skill-connector-dto");
const { NativeMcpStore } = require("./native-mcp-store");
const { NativeMcpClientManager } = require("./native-mcp-client-manager");
const { markLegacyPluginPlatformRetired } = require("./connector-platform-retirement");
const { McpConnectorController, mcpConnectorSubjectId } = require("./mcp-connector-controller");
const { McpConnectorSecrets } = require("./mcp-connector-secrets");
const { SharedGoogleDesktopClient } = require("./google-desktop-client");
const { configureGoogleWorkspaceClient } = require("../google-workspace-setup");
const { McpRegistryClient } = require("./mcp-registry-client");
const { McpPackageLauncher } = require("./mcp-package-launcher");
const { McpOAuthClient } = require("./mcp-oauth-client");
const { markOpenConnectorRetired } = require("./open-connector-retirement");
const { McpExternalApprovalBroker } = require("./mcp-external-approval-broker");
const { McpExternalToolService } = require("./mcp-external-tool-service");
const { mcpArgumentValidation } = require("./mcp-argument-error");
const { AppleDeviceController } = require("./apple-device-controller");
const { AppleDeviceApprovalBroker } = require("./apple-device-approval-broker");
const {
  APPLE_DEVICE_METHODS,
  APPLE_DEVICE_PUBLIC_MESSAGES,
  validateAppleDeviceParams,
  validateAppleDeviceResult,
} = require("../core/apple-device-contract");
const { TOOL_DEFINITIONS: APPLE_DEVICE_TOOL_DEFINITIONS } = require("./apple-device-tools");
const { CONNECTOR_METHODS } = require("../core/connector-dto");
const { validateConnectorParams } = require("../core/connector-dto");
const { connectorPublicError } = require("../core/connector-errors");
const { authorizeAdapter: authorizeExternalHostAdapter } = require("./external-host-pairing");
const { SystemHostController } = require("./system-host-controller");
const { ComputerUseController } = require("./computer-use-controller");
const { BrowserUseController } = require("./browser-use-controller");
const {
  BROWSER_SERVICE_METHODS,
  BROWSER_PUBLIC_MESSAGES,
  validateBrowserState,
} = require("./browser-use-protocol");
const {
  COMPUTER_SERVICE_METHODS,
  handleComputerServiceRequest,
  mapComputerServiceError,
} = require("./computer-service-protocol");
const { PermissionEngine } = require("./permission-engine");
const { PendingCommandInbox } = require("./pending-command-inbox");
const { TokenUsageStore } = require("./token-usage-store");
const { FederationHostClient } = require("./federation-host-client");
const { AppStateReadService } = require("./app-state-read-service");
const { FederationCoordinator } = require("./federation-coordinator");
const { PUBLIC_MESSAGES: BACKGROUND_TASK_PUBLIC_MESSAGES } = require("./background-task-protocol");
const {
  BACKGROUND_TASK_SERVICE_METHODS,
  validateBackgroundTaskParams,
} = require("./background-task-rpc");
const {
  FederationMcpSessionManager,
  ensureFederationMcpCredential,
} = require("./federation-mcp-auth");
const {
  validateUsageBreakdown,
  validateUsageRange,
  validateUsageSeries,
} = require("./token-usage-protocol");
const { WorkRunCoordinator, createWorkRunCoordinator } = require("./work-run-coordinator");
const { ProductMcpApprovalPolicy } = require("./product-mcp-approval-policy");
const { NativeKanbanStore } = require("./native-kanban-store");
const { KanbanRunService } = require("./kanban-run-service");
const { ensureAgentBoard, ensureDefaultAgentBoards } = require("./default-agent-boards");
const { NativeCronStore } = require("./native-cron-store");
const { CodexAutomationController } = require("./codex-automation-controller");
const codexAutomationProtocol = require("./codex-automation-protocol");
const { CodexDesktopSessionController } = require("./codex-desktop-session-controller");
const codexDesktopProtocol = require("./codex-desktop-session-protocol");
const { NativeCronScheduler, describeCronRun } = require("./native-cron-scheduler");
const { DomainWorkRunExecutor } = require("./domain-work-run-executor");
const { NativeDomainServiceController } = require("./native-domain-service-controller");
const {
  DEFAULT_TOOL_REGISTRY,
  McpProductToolController,
  PUBLIC_MESSAGES: MCP_TOOL_PUBLIC_MESSAGES,
} = require("./mcp-product-tool-controller");
const {
  createChatServiceController,
  resolveProfileWorkspace,
} = require("./chat-service-controller");
const { createProfileServiceController } = require("./profile-service-controller");
const { CustomEndpointService } = require("./custom-endpoint-service");
const { createAgentLifecycleServiceController } = require("./agent-lifecycle-service-controller");
const { AgentArchiveRetention } = require("./agent-archive-retention");
const { AgentHarnessServiceController } = require("./agent-harness-service-controller");
const { CODEX_VERSION, CodexSchemaContract } = require("./codex-schema-contract");
const {
  CHAT_SERVICE_METHODS,
  mapChatServiceError,
  validateChatServiceRequest,
  validateChatServiceResult,
} = require("./chat-service-protocol");
const {
  DOMAIN_SERVICE_METHODS,
  mapDomainServiceError,
  validateDomainServiceRequest,
  validateDomainServiceResult,
} = require("./domain-service-protocol");
const {
  PROFILE_SERVICE_METHODS,
  mapProfileServiceError,
  validateProfileServiceParams,
  validateProfileServiceResult,
} = require("./profile-service-protocol");
const {
  RUNTIME_ACCOUNT_SERVICE_METHODS,
  mapRuntimeAccountServiceError,
  validateRuntimeAccountServiceParams,
  validateRuntimeAccountServiceResult,
} = require("./runtime-account-service-protocol");
const {
  AGENT_LIFECYCLE_METHODS,
  mapAgentLifecycleError,
  validateAgentLifecycleParams,
  validateAgentLifecycleResult,
} = require("./agent-lifecycle-service-protocol");
const {
  AGENT_HARNESS_METHODS,
  mapAgentHarnessError,
  validateAgentHarnessParams,
  validateAgentHarnessResult,
} = require("./agent-harness-service-protocol");
const { assertRuntimeProfileId } = require("./codex-runtime-paths");
const {
  acquireInstanceLock,
  defaultProcessIdentity,
  readProcessStartedAt,
  writePrivateToken,
} = require("./instance-state");
const { acquirePrivateWriterLease } = require("./private-writer-lease");
const { atomicWritePrivateFile } = require("./private-file");
const { createServiceStallMonitor } = require("./service-stall-monitor");
const {
  ensurePrivateDirectoryTree,
  lstatIfExists,
  rejectSymlink,
  serviceError,
} = require("./security");
const {
  SERVICE_PROTOCOL_VERSION: PROTOCOL_VERSION,
  INSPIRATION_HISTORY_MAX_RESPONSE_BYTES,
} = require("./service-protocol-version");
const { createExternalProviderCredentialRpc } = require("./external-provider-credential-rpc");
const { createExternalProviderWriterVerifier } = require("./external-provider-credential-writer");

const MAX_FRAME_BYTES = 64 * 1024;
const MAX_SECRET_SCAN_BYTES = 64 * 1024;
const MAX_SUMMARY_SCAN_BYTES = 16 * 1024;
const MAX_STARTUP_ERROR_PROTOTYPE_DEPTH = 16;
const DEFAULT_MCP_AUTH_INIT_TIMEOUT_MS = 9_000;
const PERSISTENT_WRITER_LOCK_BASENAMES = Object.freeze([
  "chat-sessions.writer.lock",
  "inspirations.writer.lock",
  "proactive.writer.lock",
  "self-improvement.writer.lock",
  "native-cron.writer.lock",
  "native-kanban.writer.lock",
  "pending-commands.writer.lock",
  WATCH_LOCK,
]);
const CHAT_SERVICE_METHOD_SET = new Set(CHAT_SERVICE_METHODS);
const { withChatSendDiagnostics, setChatSendDiagnosticPhase } = require("./chat-send-diagnostics");
const INSPIRATION_SERVICE_METHOD_SET = new Set(INSPIRATION_SERVICE_METHODS);
const DOMAIN_SERVICE_METHOD_SET = new Set(DOMAIN_SERVICE_METHODS);
const PROFILE_SERVICE_METHOD_SET = new Set(PROFILE_SERVICE_METHODS);
const RUNTIME_ACCOUNT_SERVICE_METHOD_SET = new Set(RUNTIME_ACCOUNT_SERVICE_METHODS);
const CONNECTOR_SERVICE_METHOD_SET = new Set(CONNECTOR_METHODS);
// Calls that stay open while the user answers a Service-raised card in chat.
const USER_WAIT_TOOL_NAMES = new Set([
  "browser_session_wait_for_user",
  "workspace_execute",
  ...APPLE_DEVICE_TOOL_DEFINITIONS.map((tool) => tool.name),
]);
const AGENT_LIFECYCLE_METHOD_SET = new Set(AGENT_LIFECYCLE_METHODS);
const AGENT_HARNESS_METHOD_SET = new Set(AGENT_HARNESS_METHODS);
const DOMAIN_RUNTIME_FATAL_REASON = "runtime_fatal";
const MCP_SERVICE_METHODS = new Set([
  "group.adapter.register",
  "group.adapter.unregister",
  "group.adapter.call",
  "mcp.runtime.bridge.open",
  "mcp.runtime.gate.consume",
  "mcp.auth.challenge",
  "mcp.auth.exchange",
  "mcp.federation.open",
  "mcp.profile.get",
  "mcp.tool.call",
  "mcp.group.exposure",
  "mcp.external.tool",
  "mcp.external.cancel",
  "mcp.external.model.bind",
  "mcp.external.model.release",
  "connector.external.open",
  "connector.external.tool",
  "connector.external.cancel",
  "connector.external.skill.search",
  "connector.external.skill.read",
  "connector.external.skill.file.read",
  "connector.external.selection.bind",
  "connector.external.selection.finish",
  "plugin.external.open",
  "plugin.external.search",
  "plugin.external.skill.read",
  "plugin.external.skill.file.read",
  "plugin.external.resource.read",
  "plugin.external.call",
  "plugin.external.cancel",
  "plugin.external.selection.bind",
  "plugin.external.selection.finish",
]);
function recoverStalePersistentWriterLeases(paths) {
  // The Service owns the instance lock here. Every store still claims its own
  // lease on open. Only a previous writer or an interrupted claim/release
  // requires the extra recovery pass before any store opens.
  const entries = fs.readdirSync(paths.stateDir);
  for (const lockBasename of PERSISTENT_WRITER_LOCK_BASENAMES) {
    const lockPath = path.join(paths.stateDir, lockBasename);
    if (!lstatIfExists(lockPath) && !entries.some((name) => name.includes(lockBasename))) continue;
    const lease = acquirePrivateWriterLease({ lockPath, trustedRoot: paths.trustedRoot });
    lease.release();
  }
}
const MCP_PUBLIC_ERROR_CODES = new Set([
  ...require("./hook-contract").HOOK_PUBLIC_ERROR_CODES,
  "MCP_AUTH_BUSY",
  "MCP_AUTH_FAILED",
  "MCP_AUTH_REQUEST_INVALID",
  "MCP_SESSION_INVALID",
  "PLUGIN_PLATFORM_RETIRED",
  "EXTERNAL_PLUGIN_LEASE_INVALID",
  "EXTERNAL_PLUGIN_LEASE_BUSY",
  "EXTERNAL_PLUGIN_AUDIT_UNAVAILABLE",
  "EXTERNAL_PLUGIN_SELECTION_INVALID",
  "EXTERNAL_PLUGIN_SELECTION_CONFLICT",
  "EXTERNAL_PLUGIN_SELECTION_BUSY",
  "EXTERNAL_PLUGIN_SELECTION_UNAVAILABLE",
  "EXTERNAL_PLUGIN_SELECTION_STORE_INVALID",
  "PLUGIN_SELECTION_INVALID",
  "PLUGIN_SELECTION_STALE",
  "PLUGIN_SELECTION_UNAVAILABLE",
  "CAPABILITY_FORBIDDEN",
  "GRANT_REVOKED",
  "TOOL_CONTRACT_CHANGED",
  "CATALOG_REVISION_CHANGED",
  "CALL_ALREADY_RECORDED",
  "PLUGIN_RUNTIME_CAPACITY",
  ...Object.keys(MCP_TOOL_PUBLIC_MESSAGES),
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const AUTH_PUBLIC_ERROR_CODES = new Set([
  "AUTH_ACCOUNT_RESPONSE_INVALID",
  "AUTH_CANCEL_FAILED",
  "AUTH_LOGIN_CANCELED",
  "AUTH_LOGIN_IN_PROGRESS",
  "AUTH_LOGIN_NOT_ACTIVE",
  "AUTH_LOGIN_NOT_FOUND",
  "AUTH_LOGIN_TIMEOUT",
]);
const PROVIDER_PUBLIC_ERROR_CODES = new Set([
  "MODEL_PROVIDER_IN_USE",
  "PROVIDER_AGENT_VALIDATION_NOT_RUN",
  "PROVIDER_AGENT_VALIDATION_OPT_IN_REQUIRED",
  "PROVIDER_AUTH_HOST_INVALID",
  "PROVIDER_AUTH_RESPONSE_INVALID",
  "PROVIDER_BASE_URL_ENDPOINT_FORBIDDEN",
  "PROVIDER_BASE_URL_INVALID",
  "PROVIDER_BASE_URL_REQUIRED",
  "PROVIDER_COMMIT_UNCERTAIN",
  "PROVIDER_CREDENTIAL_REQUIRED",
  "PROVIDER_KIND_IMMUTABLE",
  "PROVIDER_CREDENTIAL_INVALID",
  "PROVIDER_MODEL_REQUIRED",
  "PROVIDER_NOT_FOUND",
  "PROVIDER_OPERATION_STALE",
  "PROVIDER_PRESET_INVALID",
  "PROVIDER_PRESET_OVERRIDE_FORBIDDEN",
  "PROVIDER_PROTOCOL_CONFIG_INVALID",
  "PROVIDER_PUBLIC_PRODUCT_URL_REQUIRED",
  "PROVIDER_RUNTIME_PROFILE_MISMATCH",
  "PROVIDER_SECRET_AUTHORITY_FORBIDDEN",
  "PROVIDER_SECRET_CAPACITY_EXCEEDED",
  "PROVIDER_SECRET_PARAMS_INVALID",
  "PROVIDER_SERVICE_CLOSING",
  "PROVIDER_VALIDATION_PARAMS_INVALID",
  "PROVIDER_VALIDATION_STALE",
]);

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

function cloneMcpToolResult(value, state = { nodes: 0 }, depth = 0) {
  state.nodes += 1;
  if (state.nodes > 16_384 || depth > 32) {
    throw serviceError(
      "MCP_TOOL_RESPONSE_INVALID",
      MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
    );
  }
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (!value.isWellFormed()) {
      throw serviceError(
        "MCP_TOOL_RESPONSE_INVALID",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
      );
    }
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw serviceError(
        "MCP_TOOL_RESPONSE_INVALID",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
      );
    }
    return value;
  }
  if (Array.isArray(value)) {
    let keys;
    let lengthDescriptor;
    try {
      keys = Reflect.ownKeys(value);
      lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
    } catch {
      throw serviceError(
        "MCP_TOOL_RESPONSE_INVALID",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
      );
    }
    const length =
      lengthDescriptor && Object.hasOwn(lengthDescriptor, "value") ? lengthDescriptor.value : -1;
    if (
      keys.some(
        (key) => key !== "length" && !(typeof key === "string" && /^(?:0|[1-9][0-9]*)$/u.test(key)),
      ) ||
      !Number.isSafeInteger(length) ||
      length < 0 ||
      keys.length !== length + 1
    ) {
      throw serviceError(
        "MCP_TOOL_RESPONSE_INVALID",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
      );
    }
    const result = [];
    for (let index = 0; index < length; index += 1) {
      let descriptor;
      try {
        descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      } catch {
        throw serviceError(
          "MCP_TOOL_RESPONSE_INVALID",
          MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
        );
      }
      if (!descriptor || descriptor.enumerable !== true || !Object.hasOwn(descriptor, "value")) {
        throw serviceError(
          "MCP_TOOL_RESPONSE_INVALID",
          MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
        );
      }
      result.push(cloneMcpToolResult(descriptor.value, state, depth + 1));
    }
    return result;
  }
  let prototype;
  let keys;
  try {
    prototype = Object.getPrototypeOf(value);
    keys = Reflect.ownKeys(value);
  } catch {
    throw serviceError(
      "MCP_TOOL_RESPONSE_INVALID",
      MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
    );
  }
  if (prototype !== Object.prototype || keys.some((key) => typeof key !== "string")) {
    throw serviceError(
      "MCP_TOOL_RESPONSE_INVALID",
      MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
    );
  }
  const result = {};
  for (const key of keys) {
    let descriptor;
    try {
      descriptor = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      throw serviceError(
        "MCP_TOOL_RESPONSE_INVALID",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
      );
    }
    if (!descriptor || !Object.hasOwn(descriptor, "value") || descriptor.enumerable !== true) {
      throw serviceError(
        "MCP_TOOL_RESPONSE_INVALID",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_INVALID,
      );
    }
    Object.defineProperty(result, key, {
      value: cloneMcpToolResult(descriptor.value, state, depth + 1),
      enumerable: true,
      configurable: true,
      writable: true,
    });
  }
  return result;
}

function probeDataProperty(target, property) {
  try {
    if ((typeof target !== "object" && typeof target !== "function") || target === null) {
      return { ok: true, found: false, value: undefined };
    }
    const seen = new Set();
    let cursor = target;
    for (let depth = 0; depth < MAX_STARTUP_ERROR_PROTOTYPE_DEPTH; depth += 1) {
      if (seen.has(cursor)) return { ok: false, found: false, value: undefined };
      seen.add(cursor);
      const descriptor = Object.getOwnPropertyDescriptor(cursor, property);
      if (descriptor) {
        if (!Object.hasOwn(descriptor, "value")) {
          return { ok: false, found: true, value: undefined };
        }
        return { ok: true, found: true, value: descriptor.value };
      }
      cursor = Object.getPrototypeOf(cursor);
      if (cursor === null) return { ok: true, found: false, value: undefined };
    }
    return { ok: false, found: false, value: undefined };
  } catch {
    return { ok: false, found: false, value: undefined };
  }
}

function sanitizedDomainStartupHealthError(domain, error) {
  const upper = domain.toUpperCase();
  const label = domain === "kanban" ? "Kanban" : "Cron";
  const codeProbe = probeDataProperty(error, "code");
  if (codeProbe.ok && codeProbe.value === `${upper}_SENSITIVE_CHECK_FAILED`) return null;
  let code = `${upper}_UNAVAILABLE`;
  let message = `${label} Service 暂时不可用`;
  if (codeProbe.ok && codeProbe.value === `${upper}_COMMIT_UNCERTAIN`) {
    code = codeProbe.value;
    message = `${label} 持久化状态不确定，必须重启 Service`;
  } else if (codeProbe.ok && codeProbe.value === `${upper}_STORE_CORRUPT`) {
    code = codeProbe.value;
    message = `${label} 持久化存储损坏，必须重启 Service`;
  }
  return Object.freeze(serviceError(code, message));
}

function validRuntimeProfileId(value) {
  try {
    assertRuntimeProfileId(value);
    return true;
  } catch {
    return false;
  }
}

function authParamsValid(method, params) {
  if (method === "auth.read" || method === "auth.logout") {
    return (
      exactObject(params, ["runtimeProfileId"]) && validRuntimeProfileId(params.runtimeProfileId)
    );
  }
  if (method === "auth.login.start") {
    return (
      exactObject(params, ["runtimeProfileId", "mode"]) &&
      validRuntimeProfileId(params.runtimeProfileId) &&
      (params.mode === "browser" || params.mode === "deviceCode")
    );
  }
  if (method === "auth.login.cancel") {
    return (
      exactObject(params, ["runtimeProfileId", "requestId"]) &&
      validRuntimeProfileId(params.runtimeProfileId) &&
      typeof params.requestId === "string" &&
      params.requestId.length > 0 &&
      params.requestId.length <= 128 &&
      /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(params.requestId)
    );
  }
  return false;
}

function providerParamsValid(method, params) {
  if (method === "provider.list") return exactObject(params, []);
  if (method === "provider.save") {
    return (
      exactObject(params, ["provider"]) &&
      params.provider &&
      typeof params.provider === "object" &&
      !Array.isArray(params.provider) &&
      Object.getPrototypeOf(params.provider) === Object.prototype
    );
  }
  if (method === "provider.delete") {
    return exactObject(params, ["providerId"]) && validBoundedString(params.providerId, 128);
  }
  if (method === "provider.secret.set") {
    return (
      (exactObject(params, ["providerId", "secret"]) ||
        exactObject(params, ["providerId", "runtimeProfileId", "secret"])) &&
      validBoundedString(params.providerId, 128) &&
      validBoundedString(params.secret, 64 * 1024) &&
      (!Object.hasOwn(params, "runtimeProfileId") || validRuntimeProfileId(params.runtimeProfileId))
    );
  }
  if (method === "provider.secret.clear") {
    return (
      (exactObject(params, ["providerId"]) ||
        exactObject(params, ["providerId", "runtimeProfileId"])) &&
      validBoundedString(params.providerId, 128) &&
      (!Object.hasOwn(params, "runtimeProfileId") || validRuntimeProfileId(params.runtimeProfileId))
    );
  }
  if (method === "provider.validate") {
    return (
      (exactObject(params, ["providerId", "level"]) ||
        exactObject(params, ["providerId", "level", "allowPaidModelRequest"])) &&
      validBoundedString(params.providerId, 128) &&
      (params.level === "protocol" || params.level === "agent") &&
      (!Object.hasOwn(params, "allowPaidModelRequest") ||
        typeof params.allowPaidModelRequest === "boolean")
    );
  }
  return false;
}

function validatedProviderResult(method, result) {
  try {
    if (method === "provider.list") {
      if (!Array.isArray(result)) throw new Error("invalid provider list");
      return result.map((provider) => validateModelProvider(provider));
    }
    if (method === "provider.validate") {
      if (
        !exactObject(result, ["providerId", "validationStatus", "parsedBy"]) ||
        !validBoundedString(result.providerId, 128) ||
        result.validationStatus !== "protocol_valid" ||
        result.parsedBy !== `codex-${CODEX_VERSION}`
      )
        throw new Error("invalid validation result");
      return { ...result };
    }
    if (method === "provider.delete" && result === null) return null;
    return validateModelProvider(result);
  } catch {
    throw serviceError("PROVIDER_RESPONSE_INVALID", "Provider operation response is invalid");
  }
}

function validBoundedString(value, maxBytes) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    Buffer.byteLength(value, "utf8") <= maxBytes &&
    value.isWellFormed()
  );
}

function validAuthDisplayString(value, maxBytes) {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  return validBoundedString(value, maxBytes) && !/[\u0000-\u001f\u007f]/u.test(value);
}

function validAuthUrl(value) {
  if (!validAuthDisplayString(value, 4096)) return false;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    Boolean(parsed.hostname) &&
    !parsed.username &&
    !parsed.password
  );
}

function validateAuthResult(method, result) {
  if (method === "auth.read") {
    if (
      !exactObject(result, [
        "account",
        "requiresOpenaiAuth",
        "login",
        ...(result?.authSource === undefined ? [] : ["authSource"]),
      ]) ||
      (result.authSource !== undefined &&
        (result.authSource !== "native-codex" || result.account?.type !== "chatgpt")) ||
      typeof result.requiresOpenaiAuth !== "boolean"
    )
      return false;
    if (result.account !== null) {
      if (!result.account || typeof result.account !== "object" || Array.isArray(result.account))
        return false;
      if (result.account.type === "chatgpt") {
        if (
          !exactObject(
            result.account,
            result.account.planType === undefined ? ["type"] : ["type", "planType"],
          )
        )
          return false;
        if (
          result.account.planType !== undefined &&
          !validBoundedString(result.account.planType, 64)
        )
          return false;
      } else if (result.account.type === "apiKey") {
        if (!exactObject(result.account, ["type"])) return false;
      } else if (result.account.type === "amazonBedrock") {
        if (
          !exactObject(result.account, ["type", "usesCodexManagedCredentials"]) ||
          typeof result.account.usesCodexManagedCredentials !== "boolean"
        )
          return false;
      } else return false;
    }
    if (result.login !== null) {
      if (
        !exactObject(result.login, ["requestId", "mode", "status", "updatedAt", "errorCode"]) ||
        !validBoundedString(result.login.requestId, 128) ||
        !["browser", "deviceCode"].includes(result.login.mode) ||
        ![
          "starting",
          "waiting",
          "succeeded",
          "failed",
          "canceling",
          "canceled",
          "timed_out",
          "interrupted",
          "unknown",
        ].includes(result.login.status) ||
        !Number.isSafeInteger(result.login.updatedAt) ||
        result.login.updatedAt < 0 ||
        (result.login.errorCode !== null &&
          (!validBoundedString(result.login.errorCode, 64) ||
            !/^[A-Z][A-Z0-9_]*$/u.test(result.login.errorCode)))
      )
        return false;
    }
    return true;
  }
  if (method === "auth.login.start") {
    if (
      !result ||
      typeof result !== "object" ||
      Array.isArray(result) ||
      !validBoundedString(result.requestId, 128) ||
      !["browser", "deviceCode"].includes(result.mode) ||
      !["waiting", "succeeded", "failed"].includes(result.status) ||
      !validBoundedString(result.loginId, 256)
    )
      return false;
    if (result.mode === "browser") {
      return (
        exactObject(result, ["requestId", "mode", "status", "loginId", "authUrl"]) &&
        validAuthUrl(result.authUrl)
      );
    }
    return (
      exactObject(result, [
        "requestId",
        "mode",
        "status",
        "loginId",
        "verificationUrl",
        "userCode",
      ]) &&
      validAuthUrl(result.verificationUrl) &&
      validAuthDisplayString(result.userCode, 256)
    );
  }
  if (method === "auth.login.cancel") {
    return (
      exactObject(result, ["requestId", "status"]) &&
      validBoundedString(result.requestId, 128) &&
      ["succeeded", "failed", "canceled", "timed_out", "interrupted", "unknown"].includes(
        result.status,
      )
    );
  }
  return (
    method === "auth.logout" && exactObject(result, ["loggedOut"]) && result.loggedOut === true
  );
}

function tokensEqual(left, right) {
  const a = Buffer.from(typeof left === "string" ? left : "");
  const b = Buffer.from(typeof right === "string" ? right : "");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function sanitizeMcpProfile(profile) {
  return {
    id: profile.id,
    agentId: profile.agentId,
    name: profile.name,
    runtimeProfileId: profile.runtimeProfileId,
    runtimeAccountId: profile.runtimeAccountId,
    defaultModel: profile.defaultModel,
    defaultCwd: profile.defaultCwd,
    permissionPolicy: profile.permissionPolicy,
    concurrency: profile.concurrency,
    isDefault: profile.isDefault,
    enabled: profile.enabled,
  };
}

function attachAcceptedSocketErrorGuard(socket, cleanup) {
  socket.on("error", () => {
    cleanup();
    socket.destroy();
  });
}

function stableJsonForSecretScan(value, maxBytes = MAX_SECRET_SCAN_BYTES) {
  let serialized;
  try {
    serialized = JSON.stringify(value);
  } catch {
    throw serviceError("RUN_EVENT_SECRET_REJECTED", "敏感信息检查输入不是稳定 JSON");
  }
  if (typeof serialized !== "string" || Buffer.byteLength(serialized, "utf8") > maxBytes) {
    throw serviceError("RUN_EVENT_SECRET_REJECTED", "敏感信息检查输入超过上限");
  }
  let parsed;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw serviceError("RUN_EVENT_SECRET_REJECTED", "敏感信息检查输入不是稳定 JSON");
  }
  if (JSON.stringify(parsed) !== serialized) {
    throw serviceError("RUN_EVENT_SECRET_REJECTED", "敏感信息检查输入不是稳定 JSON");
  }
  return { serialized, parsed };
}

function stableJsonContainsMatchedString(value, matches, scanKeys = true) {
  const stack = [value];
  let visited = 0;
  while (stack.length > 0) {
    visited += 1;
    if (visited > 8192) return true;
    const current = stack.pop();
    if (typeof current === "string") {
      if (matches(current)) return true;
    } else if (current && typeof current === "object") {
      for (const [key, child] of Object.entries(current)) {
        if (scanKeys && matches(key)) return true;
        stack.push(child);
      }
    }
  }
  return false;
}

function isNativeFederationChatRun(run) {
  return (
    run?.source === "chat" &&
    typeof run.idempotencyKey === "string" &&
    /^shoggoth:chat-send:federation-(?:send|message)-/u.test(run.idempotencyKey)
  );
}

function candidateSessionForCompletedRun(run, payload, chatSessionStore, inspirationStore) {
  if (
    payload?.status !== "completed" ||
    !["chat", "inspiration"].includes(run?.source) ||
    isNativeFederationChatRun(run)
  )
    return null;
  let sessionKey = run.sourceId;
  if (run.source === "inspiration") {
    let origin;
    try {
      origin = inspirationStore.executionForRun(run.id);
    } catch {
      return null;
    }
    if (
      origin?.runId !== run.id ||
      origin.profileId !== run.profileId ||
      origin.workspace !== run.workspace ||
      origin.ideaId !== run.sourceId ||
      origin.inputSource !== "chat"
    )
      return null;
    sessionKey = origin.sessionKey;
  }
  let session;
  try {
    session = sessionKey && chatSessionStore.getSession(sessionKey);
  } catch {
    return null;
  }
  return session &&
    session.profileId === run.profileId &&
    require("./chat-workspace").matchesHistoricalWorkspace(
      chatSessionStore,
      session,
      run.workspace,
    ) &&
    ["ready", "archived"].includes(session.status)
    ? session
    : null;
}

function createAgentService(options) {
  const { paths } = options;
  const nativeRuntimeConfig =
    options.nativeRuntimeConfig ||
    new NativeRuntimeConfig({ paths, onApplied: () => workRunCoordinator.capacityChanged?.() });
  const getNativeRuntimeConfig = () => nativeRuntimeConfig.read();
  const nativeMemoryConfig = new NativeMemoryConfig({ paths });
  const nativeMemorySharingConfig = new NativeMemorySharingConfig({
    paths,
    featureReady: options.memorySharingFeatureReady !== false,
  });
  const startupGate = new RuntimeStartupGate({ getConfig: getNativeRuntimeConfig });
  const poolCapacityOptions = {
    canRetireChangedHost(binding, host, runId) {
      return (
        lifecycleState === "started" &&
        runtimeAccountActivityKnown(binding) &&
        runtimeManager.isBindingActiveExceptCurrent?.(binding) === false &&
        workRunCoordinator.isRuntimeHostIdle?.(binding, host, runId) === true
      );
    },
    resolveMaxHosts: () => {
      const config = getNativeRuntimeConfig();
      return config.flags.runtimeAdmissionV1 ? Math.min(128, config.maxActive + 16) : 16;
    },
    canRetireHost(binding, host) {
      if (
        (!getNativeRuntimeConfig().flags.runtimeAdmissionV1 && !host.mcpExecutionRunId) ||
        lifecycleState !== "started" ||
        (runtimeManager.isBindingActive
          ? runtimeManager.isBindingActive(binding)
          : activeRuntimeRequests > 0) ||
        !runtimeAccountActivityKnown(binding)
      )
        return false;
      return workRunCoordinator.isRuntimeHostIdle?.(binding, host) === true;
    },
  };
  const repoRoot = options.repoRoot || path.join(__dirname, "..", "..");
  const serviceVersion = String(options.version || "0.0.0");
  const frameTimeoutMs = options.frameTimeoutMs ?? 2000;
  const mcpAuthInitTimeoutMs = options.mcpAuthInitTimeoutMs ?? DEFAULT_MCP_AUTH_INIT_TIMEOUT_MS;
  if (
    !Number.isSafeInteger(mcpAuthInitTimeoutMs) ||
    mcpAuthInitTimeoutMs <= 0 ||
    mcpAuthInitTimeoutMs > 90_000
  ) {
    throw serviceError("MCP_AUTH_TIMEOUT_INVALID", "mcp_auth_timeout_invalid");
  }
  const lockProbeTimeoutMs = options.lockProbeTimeoutMs ?? 750;
  const closeTimeoutMs = options.closeTimeoutMs ?? 1000;
  const getProcessIdentity = options.getProcessIdentity || defaultProcessIdentity;
  const cleanupFs = options.cleanupFs || fs;
  const cleanupLstatIfExists = cleanupFs.lstatIfExists || lstatIfExists;
  const instanceNonce = crypto.randomBytes(24).toString("hex");
  let server = null;
  let lockFd = null;
  let ownedLockIdentity = null;
  let ownedSocketIdentity = null;
  let ownedTokenIdentity = null;
  let token = null;
  let startedAt = null;
  let stopping = null;
  let startPromise = null;
  let lifecycleState = "stopped";
  // Records loop blocks long enough for the App to report a lost Service.
  const stallMonitor = options.stallMonitor || createServiceStallMonitor({ paths });
  const sendLatency =
    options.sendLatencyDiagnostics ||
    new (require("./send-latency-diagnostics").SendLatencyDiagnostics)({
      paths,
      version: serviceVersion,
    });
  let activeRuntimeRequests = 0;
  let lifecycleGeneration = 0;
  let mcpTransportReady = false;
  const runtimeTelemetry = new (require("./runtime-telemetry").RuntimeTelemetry)({
    now: options.now,
    sink: (event) => {
      eventBuffer.append(event.name, event);
      if (event.name === "runtime.stage") sendLatency.record(event);
    },
  });
  const externalCryptoBroker = options.cryptoBroker || options.mcpCryptoBroker || null;
  const mcpAuthSecretStore =
    options.mcpAuthSecretStore ||
    (externalCryptoBroker
      ? null
      : new McpAuthSecretStore({
          paths,
          access: "service",
          safeStorage: options.safeStorage,
          fs: options.mcpAuthFs,
        }));
  const mcpCryptoBroker = require("./runtime-telemetry").observeCryptoBroker(
    externalCryptoBroker ||
      new InProcessMcpCryptoBroker({
        paths,
        safeStorage: options.safeStorage,
        fs: options.mcpAuthFs,
        store: mcpAuthSecretStore,
      }),
    runtimeTelemetry,
  );
  const secretStore =
    options.secretStore ||
    new EncryptedSecretStore({
      paths,
      cryptoBroker: mcpCryptoBroker,
      fs: options.secretFs,
    });
  const temporarySecrets =
    options.temporarySecrets ||
    new (require("./temporary-secret-store").TemporarySecretStore)({
      paths,
      cryptoBroker: mcpCryptoBroker,
      now: options.now,
      // Pause heuristic discovery in chat while preserving explicit selections and known values.
      autoDetect: options.autoDetectChatSecrets === true,
      getKnownSecretsRevision: () => {
        if (!nativeMcpStoreOpened) return "closed";
        if (!Number.isSafeInteger(nativeMcpStore.revision) || !secretStore.getMatcherRevision)
          return null;
        return `${nativeMcpStore.revision}:${secretStore.getMatcherRevision()}`;
      },
      getKnownSecrets: (scope) => {
        if (!nativeMcpStoreOpened || typeof secretStore.sensitiveValues !== "function") return [];
        const refs = nativeMcpStore
          .list()
          .servers.filter((server) => nativeMcpStore.isAvailable(server.id, scope.profileId))
          .map((server) => nativeMcpStore.getPrivate(server.id)?.secretRef)
          .filter(Boolean);
        return secretStore.sensitiveValues(refs);
      },
      onError: (code) => runtimeTelemetry.record("secret.expiry.failed", { code }),
    });
  const secretMediaBinary =
    options.secretMediaBinary ||
    path.join(
      options.packaged && (options.resourcesPath || process.resourcesPath)
        ? options.resourcesPath || process.resourcesPath
        : path.join(repoRoot, ".vendor"),
      "local-media",
      "shoggoth-secret-media",
    );
  const secretMedia =
    options.secretMedia ||
    new (require("./secret-media-mediator").SecretMediaMediator)({
      paths,
      secrets: temporarySecrets,
      binary: secretMediaBinary,
    });
  const secretExecution =
    options.secretExecution ||
    new (require("./secret-execution-broker").SecretExecutionBroker)({
      paths,
      cryptoBroker: mcpCryptoBroker,
      secrets: temporarySecrets,
      media: secretMedia,
      now: options.now,
      onDisplay: ({ scope, receiptId, callId }) =>
        eventBuffer.append("chat.secret.result", {
          profileId: scope.profileId,
          sessionKey: scope.sessionId,
          receiptId,
          callId,
        }),
      onError: (code) => runtimeTelemetry.record("secret.result.processing_failed", { code }),
      beforeRevoke: (scope, reference) => browserUseController.closeForSecret?.(scope, reference),
    });
  // Chat masking is suspended. Keep credential storage, tool receipts, memory
  // export protection and account authentication independent of chat sends.
  // Only the service composition root (including isolated tests) can opt in.
  const chatPrivacy = options.chatPrivacyEnabled ?? require("../core/chat-privacy.json").enabled;
  const modelSecretProjection = chatPrivacy
    ? new (require("./model-secret-projection").ModelSecretProjection)({
        secrets: temporarySecrets,
        media: secretMedia,
        stateDir: paths.stateDir,
      })
    : null;
  const modelSecretGateway =
    options.modelSecretGateway ||
    new (require("./model-secret-gateway").ModelSecretGateway)({
      projection: modelSecretProjection,
      getSearchResultWindow: (scope) => workRunCoordinator?.getSearchResultWindow?.(scope),
      provenance: chatPrivacy
        ? new (require("./model-secret-provenance").ModelSecretProvenance)({
            paths,
            secrets: temporarySecrets,
          })
        : null,
      request: options.modelSecretRequest,
      env: options.parentEnv || process.env,
      onDiagnostic: ({ reason, elapsedMs, bytes, attempt }) =>
        sendLatency.record({
          stage: `model_secret_${reason}`,
          outcome: "error",
          durationMs: elapsedMs,
          bytes,
          attempt,
          at: Date.now(),
        }),
    });
  // Codex/Grok still use the transport for provider routing, tool budgets
  // and media authentication. Projection-only runtimes need no local hop.
  const projectionGateway = chatPrivacy ? modelSecretGateway : null;
  const chatSecretService = new (require("./chat-secret-service").ChatSecretService)({
    enabled: chatPrivacy,
    secrets: temporarySecrets,
    execution: secretExecution,
    getOwner: getModelProjectionOwner,
  });
  const externalModelProjection =
    new (require("./external-model-projection").ExternalModelProjection)({
      paths,
      gateway: modelSecretGateway,
      getOwner: getModelProjectionOwner,
      projectUserContext: (input) => shoggothMemory?.cognition?.externalTurns.project(input),
      assertHostCurrent: () => {
        if (lifecycleState !== "started" || maintenanceQuiesced)
          throw serviceError("SERVICE_UNAVAILABLE", "模型输入通道不可用");
      },
    });
  function revokeConnectorProfileAccess() {
    if (nativeMcpStoreOpened)
      nativeMcpStore.pruneDisabledProfiles(productStore.listAgentProfiles().map((p) => p.id));
  }
  async function connectorSubjects() {
    const items = productStore.listAgentProfiles().map((profile) => ({
      profileId: profile.id,
      backendId: "shoggoth",
      agentId: profile.agentId || profile.id,
      label: profile.name,
      enabled: profile.enabled === true,
    }));
    const unavailableBackends = [];
    for (const backendId of ["openclaw", "hermes"]) {
      try {
        const response = await federationHostClient.request("agent.list", { backendId });
        if (!Array.isArray(response.agents) || response.agents.length > 500) throw new Error();
        for (const agent of response.agents)
          items.push({
            profileId: mcpConnectorSubjectId(backendId, agent.id),
            backendId,
            agentId: agent.id,
            label: agent.name || agent.id,
            enabled: agent.enabled !== false,
          });
      } catch {
        unavailableBackends.push(backendId);
      }
    }
    return { items, unavailableBackends };
  }
  // Only the authenticated file-token IPC path may mint these private request
  // brands. A renderer, plugin manifest or Backend command cannot create one.
  let externalProviderWriterVerifier = null;
  let externalProviderCredentialRpcOpened = false;
  let externalProviderCredentialGeneration = null;
  const externalProviderCredentialRpc = createExternalProviderCredentialRpc({
    paths,
    secretStore,
    assertServiceCurrent: () =>
      externalProviderCredentialRpcOpened &&
      externalProviderWriterVerifier !== null &&
      lifecycleState === "started" &&
      !maintenanceQuiesced &&
      lifecycleGeneration === externalProviderCredentialGeneration,
    getServiceIdentity: () => ({
      instanceNonce,
      pid: process.pid,
      startedAt,
      protocolVersion: PROTOCOL_VERSION,
    }),
    verifyManagedWriter: (writer, context) => {
      if (!externalProviderWriterVerifier)
        throw serviceError("EXTERNAL_PROVIDER_CREDENTIAL_UNAVAILABLE", "受管凭据核验尚未就绪");
      return externalProviderWriterVerifier.verify(writer, context);
    },
  });
  const openClawAuthProfileCredentialRpc = createExternalProviderCredentialRpc({
    namespace: "auth-profile",
    paths,
    secretStore,
    assertServiceCurrent: () =>
      externalProviderCredentialRpcOpened &&
      externalProviderWriterVerifier !== null &&
      lifecycleState === "started" &&
      !maintenanceQuiesced &&
      lifecycleGeneration === externalProviderCredentialGeneration,
    getServiceIdentity: () => ({
      instanceNonce,
      pid: process.pid,
      startedAt,
      protocolVersion: PROTOCOL_VERSION,
    }),
    verifyManagedWriter: (writer, context) => {
      if (!externalProviderWriterVerifier)
        throw serviceError("EXTERNAL_PROVIDER_CREDENTIAL_UNAVAILABLE", "受管凭据核验尚未就绪");
      return externalProviderWriterVerifier.verify(writer, context);
    },
  });
  const runExecutionStore =
    options.runExecutionStore || new RunExecutionStore({ paths, cryptoBroker: mcpCryptoBroker });
  const beforeCreateBuiltinAgentProfile = (profile) => assignBuiltinAgentAvatar(profile, paths);
  const productStore =
    options.productStore ||
    new JsonlProductStore({
      paths,
      beforeCreateDefaultAgentProfile: beforeCreateBuiltinAgentProfile,
    });
  const agentFileStore = new AgentFileStore({ paths, productStore, now: options.now });
  if (typeof secretStore.withPlaintextMatcher !== "function") {
    throw serviceError(
      "SECRET_STORE_MATCHER_REQUIRED",
      "SecretStore 必须提供有界敏感值 matcher session",
    );
  }
  if (typeof productStore.setSensitiveValueMatcherSessionFactory !== "function") {
    throw serviceError(
      "PRODUCT_STORE_SECRET_MATCHER_REQUIRED",
      "ProductStore 必须接受 Service 的敏感值 matcher",
    );
  }
  productStore.setSensitiveValueMatcherSessionFactory((action) =>
    secretStore.withPlaintextMatcher(action),
  );
  const runtimeAccountLookup = (runtimeAccountId) =>
    productStore.getRuntimeAccount(runtimeAccountId);
  let nativeSkillStore = null;
  const learningStore = new LearningStore({ paths, now: options.now });
  let learningSources = null;
  const federationMcpSessionManager =
    options.federationMcpSessionManager ||
    new FederationMcpSessionManager({
      productStore,
      paths,
      defaultProfileId: DEFAULT_AGENT_PROFILE_ID,
      now: options.now,
      randomBytes: options.federationMcpRandomBytes,
      ttlMs: options.federationMcpSessionTtlMs,
      maxSessions: options.federationMcpMaxSessions,
    });
  const mcpHelperLaunch = options.mcpHelperLaunch || {
    command: process.execPath,
    argsPrefix: [],
  };
  const runtimeConfigWriter =
    options.runtimeConfigWriter ||
    new CodexRuntimeConfigWriter({
      paths,
      fs: options.runtimeConfigFs,
      mcpHelperLaunch,
    });
  const providerRuntimeBridge =
    options.providerRuntimeBridge ||
    new ProviderRuntimeBridge({
      productStore,
      secretStore,
      configWriter: runtimeConfigWriter,
      parentEnv: options.parentEnv,
    });
  const runtimePool =
    options.runtimePool ||
    new CodexRuntimePool({
      paths,
      canRetireChangedHost: poolCapacityOptions.canRetireChangedHost,
      canRetireStaleHost: (binding, host, runId) =>
        lifecycleState === "started" &&
        workRunCoordinator.isRuntimeHostIdle?.(binding, host, runId) === true,
      nativeAuth: new NativeCodexAuth({
        paths,
        repoRoot,
        packageVersion: serviceVersion,
        packaged: options.packaged,
        resourcesPath: options.resourcesPath,
        parentEnv: options.parentEnv,
        homedir: options.runtimeStorageHomedir,
      }),
      runtimeAccountLookup,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      hostOptions: {
        repoRoot,
        packageVersion: serviceVersion,
        packaged: options.packaged,
        resourcesPath: options.resourcesPath,
        prepareRuntime: async (runtimeInput) => {
          const prepare =
            options.prepareRuntime ||
            providerRuntimeBridge.prepareRuntime.bind(providerRuntimeBridge);
          return prepare(runtimeInput);
        },
      },
    });
  const runtimeMcpGateIssuer =
    options.runtimeMcpGateIssuer ||
    new RuntimeMcpGateIssuer({
      paths,
      mcpHelperLaunch,
      now: options.now,
    });
  const groupRuntimeMcpFactory = (input) => runtimeMcpGateIssuer.createMcpServer(input);
  // What each native session already holds, shared by per-Run Hosts (see
  // PromptBlockLedger). Hashes only; losing it only resends unchanged blocks.
  const promptLedgerStore = new (require("./native-prompt-ledger-store").NativePromptLedgerStore)({
    paths,
  });
  const codexRuntimeAdapter =
    options.codexRuntimeAdapter ||
    new CodexRuntimeAdapter({ runtimePool, secretGateway: modelSecretGateway, promptLedgerStore });
  const grokBuildRuntimePool =
    options.grokBuildRuntimePool ||
    new GrokBuildRuntimePool({
      ...poolCapacityOptions,
      hostOptions: { promptLedgerStore },
      secretGateway: modelSecretGateway,
      paths,
      runtimeAccountLookup,
      binaryPath: options.grokBuildBinaryPath,
      resolveProxy: options.grokBuildResolveProxy,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      packageVersion: serviceVersion,
      createMcpServer: groupRuntimeMcpFactory,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const grokBuildRuntimeAdapter =
    options.grokBuildRuntimeAdapter ||
    new GrokBuildRuntimeAdapter({ runtimePool: grokBuildRuntimePool });
  const antigravityRuntimePool =
    options.antigravityRuntimePool ||
    new AntigravityRuntimePool({
      ...poolCapacityOptions,
      hostOptions: { promptLedgerStore },
      paths,
      runtimeAccountLookup,
      binaryPath: options.antigravityBinaryPath,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      mcpGateIssuer: runtimeMcpGateIssuer,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const antigravityRuntimeAdapter =
    options.antigravityRuntimeAdapter ||
    new AntigravityRuntimeAdapter({ runtimePool: antigravityRuntimePool });
  const piResourcesPath = options.resourcesPath || process.resourcesPath;
  const piExtensionPath =
    options.piExtensionPath ||
    (options.packaged && piResourcesPath
      ? path.join(piResourcesPath, "pi", "shoggoth-pi-extension.mjs")
      : path.join(repoRoot, "resources", "pi", "shoggoth-pi-extension.mjs"));
  const piRuntimePool =
    options.piRuntimePool ||
    new PiRuntimePool({
      ...poolCapacityOptions,
      hostOptions: { promptLedgerStore },
      paths,
      runtimeAccountLookup,
      binaryPath: options.piBinaryPath,
      extensionPath: piExtensionPath,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      mcpGateIssuer: runtimeMcpGateIssuer,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const piRuntimeAdapter =
    options.piRuntimeAdapter ||
    new PiRuntimeAdapter({ runtimePool: piRuntimePool, secretGateway: projectionGateway });
  const claudeCodeRuntimePool =
    options.claudeCodeRuntimePool ||
    new ClaudeCodeRuntimePool({
      ...poolCapacityOptions,
      hostOptions: { promptLedgerStore },
      paths,
      runtimeAccountLookup,
      binaryPath: options.claudeCodeBinaryPath,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      mcpGateIssuer: runtimeMcpGateIssuer,
      sdk: options.claudeCodeSdk,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const claudeCodeRuntimeAdapter =
    options.claudeCodeRuntimeAdapter ||
    new ClaudeCodeRuntimeAdapter({ runtimePool: claudeCodeRuntimePool });
  const storageOptimization =
    options.storageOptimization ??
    (options.packaged === true
      ? new (require("./storage-optimization").StorageOptimization)(paths)
      : null);
  const openCodeRuntimePool =
    options.openCodeRuntimePool ||
    new OpenCodeRuntimePool({
      ...poolCapacityOptions,
      paths,
      storageOptimization,
      secretGateway: projectionGateway,
      modelProjectionPluginPath:
        options.packaged && (options.resourcesPath || process.resourcesPath)
          ? path.join(
              options.resourcesPath || process.resourcesPath,
              "opencode",
              "shoggoth-secret-projection.mjs",
            )
          : path.join(repoRoot, "resources", "opencode", "shoggoth-secret-projection.mjs"),
      runtimeAccountLookup,
      binaryPath: options.openCodeBinaryPath,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      mcpGateIssuer: runtimeMcpGateIssuer,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const openCodeRuntimeAdapter =
    options.openCodeRuntimeAdapter ||
    new OpenCodeRuntimeAdapter({ runtimePool: openCodeRuntimePool });
  const deepSeekHarnessResourcesPath = options.resourcesPath || process.resourcesPath;
  const deepSeekHarnessBridgePath =
    options.deepSeekHarnessBridgePath ||
    (options.packaged && deepSeekHarnessResourcesPath
      ? path.join(deepSeekHarnessResourcesPath, "deepseek-harness", "shoggoth-dsh-bridge.mjs")
      : path.join(repoRoot, "resources", "deepseek-harness", "shoggoth-dsh-bridge.mjs"));
  const deepSeekHarnessRuntimePool =
    options.deepSeekHarnessRuntimePool ||
    new DeepSeekHarnessRuntimePool({
      ...poolCapacityOptions,
      hostOptions: { promptLedgerStore },
      paths,
      runtimeAccountLookup,
      binaryPath: options.deepSeekHarnessBinaryPath,
      bridgePath: deepSeekHarnessBridgePath,
      secretGateway: projectionGateway,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      mcpGateIssuer: runtimeMcpGateIssuer,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const deepSeekHarnessRuntimeAdapter =
    options.deepSeekHarnessRuntimeAdapter ||
    new DeepSeekHarnessRuntimeAdapter({ runtimePool: deepSeekHarnessRuntimePool });
  const extensionCatalog = new (require("./runtime-extension-manifest").RuntimeExtensionCatalog)(
    paths,
  );
  const runtimeExtensions = [];
  const extensionRuntimeAdapters = new Map();
  function recordExtensionIsolation(diagnostic) {
    // Only fixed codes/scopes and an already validated runtime id cross the
    // diagnostic boundary. Filesystem/crypto errors may contain private paths.
    runtimeTelemetry.record("runtime.preflight.failed", {
      source: diagnostic.scope === "package" ? diagnostic.runtime : "extension-catalog",
      stage: diagnostic.scope === "package" ? "extension_package" : "extension_catalog",
      reason: diagnostic.code,
      outcome: "isolated",
    });
  }
  const runtimeExtensionSnapshot = options.runtimeManager
    ? { entries: [], diagnostics: [] }
    : extensionCatalog.loadEnabled();
  for (const diagnostic of runtimeExtensionSnapshot.diagnostics)
    recordExtensionIsolation(diagnostic);
  const idleRuntimePools = new Map([
    ["grok-build", grokBuildRuntimePool],
    ["antigravity", antigravityRuntimePool],
    ["pi", piRuntimePool],
    ["claude-code", claudeCodeRuntimePool],
    ["opencode", openCodeRuntimePool],
    ["deepseek-harness", deepSeekHarnessRuntimePool],
  ]);
  function runtimeAccountActivityKnown(binding) {
    const admission = runtimeAccountAdmission.read(binding.runtimeAccountId);
    if (
      admission.mutationActive !== false ||
      accountAuthManager.active?.has(binding.runtimeAccountId) ||
      runtimeLoginActive(binding.runtimeAccountId) ||
      accountAuthManager.bindings?.get(binding.runtimeAccountId)?.refreshPromise
    )
      return false;
    // Account sharing is not activity sharing. Every admission must still have
    // known frozen ownership; model-only/unknown admissions conservatively retain.
    let known = 0;
    for (const [runId, owner] of workRunCoordinator.runAccountAdmissions) {
      if (owner.runtimeAccountId !== binding.runtimeAccountId) continue;
      const contract = workRunCoordinator.runExecutionContracts.get(runId);
      const run = workRunCoordinator.getRun(runId);
      if (
        !contract ||
        contract.runId !== runId ||
        !run ||
        run.profileId !== contract.profileId ||
        !["starting", "running", "waiting_approval", "waiting_input"].includes(run.status)
      )
        return false;
      const frozen = runtimeBinding({
        runtime: contract.runtime,
        runtimeProfileId: contract.runtimeProfileId,
        runtimeAccountId: contract.runtimeAccountId,
      });
      if (
        frozen.runtimeAccountId !== binding.runtimeAccountId ||
        frozen.runtime !== binding.runtime
      )
        return false;
      runtimeAccountAdmission.assertRunAdmitted({ ...owner, runId });
      known += 1;
    }
    return Number.isSafeInteger(admission.active) && admission.active === known;
  }
  const runtimeManager =
    options.runtimeManager ||
    (() => {
      const registry = new RuntimeAdapterRegistry({
        isInstallationChanging: (binding) => cliVersions.isChanging(binding.runtimeAccountId),
        // Retire a proven-idle Binding after 120 seconds; 0 keeps hosts until stopped.
        idleTimeoutMs: options.runtimeIdleTimeoutMs ?? 120_000,
        now: options.now,
        onProtocolViolation: (event) =>
          runtimeTelemetry.record("runtime.handle.violation", {
            source: event.runtime,
            reason: event.code,
            stage: event.type,
          }),
        onCapabilityDifference: (event) =>
          runtimeTelemetry.record("runtime.capability.difference", {
            source: event.runtime,
            reason: event.capability,
            stage: event.current ? "supported" : "unsupported",
          }),
        isIdle(binding) {
          if (idleRuntimePools.has(binding.runtime)) {
            try {
              return (
                lifecycleState === "started" &&
                !registry.isBindingActive(binding) &&
                runtimeAccountActivityKnown(binding) &&
                workRunCoordinator.isRuntimeBindingIdle(binding) &&
                require("./runtime-pool-capacity").isPoolBindingIdle(
                  idleRuntimePools.get(binding.runtime),
                  binding,
                )
              );
            } catch {
              return false;
            }
          }
          if (
            binding.runtime.startsWith("ext-") &&
            extensionRuntimeAdapters.get(binding.runtime)?.isBindingIdle?.(binding) !== true
          )
            return false;
          if (lifecycleState !== "started" || activeRuntimeRequests > 0) return false;
          const admission = runtimeAccountAdmission.read(binding.runtimeAccountId);
          if (
            admission.active > 0 ||
            admission.mutationActive ||
            accountAuthManager.active?.has(binding.runtimeAccountId) ||
            runtimeLoginActive(binding.runtimeAccountId) ||
            accountAuthManager.bindings?.get(binding.runtimeAccountId)?.refreshPromise
          )
            return false;
          return !workRunCoordinator.listRuns().some((run) => {
            if (
              !["queued", "starting", "running", "waiting_approval", "waiting_input"].includes(
                run.status,
              )
            )
              return false;
            const profiles = agentRuntimeProfileViews(productStore, run.profileId);
            return (
              !profiles.length ||
              profiles.some(
                (profile) =>
                  profile.runtime === binding.runtime &&
                  profile.runtimeProfileId === binding.runtimeProfileId,
              )
            );
          });
        },
        onIdleError() {
          console.error("[agent-service] idle runtime cleanup failed");
        },
      });
      registry.register("codex", codexRuntimeAdapter);
      registry.register("grok-build", grokBuildRuntimeAdapter);
      registry.register("antigravity", antigravityRuntimeAdapter);
      registry.register("pi", piRuntimeAdapter);
      if (require("../runtime-availability").isRuntimeAvailable("claude-code")) {
        registry.register("claude-code", claudeCodeRuntimeAdapter);
      }
      if (require("../runtime-availability").isRuntimeAvailable("opencode")) {
        registry.register("opencode", openCodeRuntimeAdapter);
      }
      registry.register("deepseek-harness", deepSeekHarnessRuntimeAdapter);
      for (const { entry, manifest } of runtimeExtensionSnapshot.entries) {
        try {
          const adapter = new (require("./runtime-extension-adapter").RuntimeExtensionAdapter)({
            manifest,
            paths,
            verify: () =>
              require("./runtime-extension-manifest").verifyManifest(
                entry.envelope,
                entry.trustedKey,
              ),
            getToken: (reference) => secretStore.get(reference),
            mcpGateIssuer: runtimeMcpGateIssuer,
            onDiagnostic: (input) => runtimeTelemetry.record("runtime.stage", input),
            resolveMaxHosts: poolCapacityOptions.resolveMaxHosts,
            canRetireChangedHost: poolCapacityOptions.canRetireChangedHost,
            getAccountGeneration: (accountId) => runtimeAccountAdmission.read(accountId).generation,
            expectedManifestIdentity: crypto
              .createHash("sha256")
              .update(JSON.stringify([entry.envelope, entry.trustedKey]))
              .digest("hex"),
            getManifestIdentity: () => {
              try {
                const current = extensionCatalog
                  .read({ verifyEnabled: false })
                  .find((candidate) => candidate.envelope.manifest.runtime === manifest.runtime);
                if (!current?.enabled)
                  throw serviceError(
                    "RUNTIME_EXTENSION_UNTRUSTED",
                    "Runtime extension is unavailable",
                  );
                return crypto
                  .createHash("sha256")
                  .update(JSON.stringify([current.envelope, current.trustedKey]))
                  .digest("hex");
              } catch {
                throw serviceError(
                  "RUNTIME_EXTENSION_UNTRUSTED",
                  "Runtime extension is unavailable",
                );
              }
            },
          });
          registry.register(manifest.runtime, adapter);
          extensionRuntimeAdapters.set(manifest.runtime, adapter);
          runtimeExtensions.push(entry);
        } catch {
          recordExtensionIsolation({
            scope: "package",
            runtime: manifest.runtime,
            code: "RUNTIME_EXTENSION_UNTRUSTED",
          });
        }
      }
      return registry;
    })();
  const providerService =
    options.providerService ||
    new ProviderService({
      productStore,
      secretStore,
      // Provider CRUD is a Codex-specific compatibility surface. Agent execution
      // routes through the generic registry below.
      runtimePool: codexRuntimeAdapter,
      publicProductUrl: options.publicProductUrl,
      repoRoot,
      packaged: options.packaged,
      resourcesPath: options.resourcesPath,
    });
  const runtimeAccountAdmission =
    options.runtimeAccountAdmission ||
    new RuntimeAccountAdmission({
      runtimeAccountLookup,
      now: options.now,
      resolveMaxActive: (account) => {
        const policy = require("./execution-policy").resolveAdmissionPolicy(
          getNativeRuntimeConfig(),
        );
        return policy.enabled
          ? Math.min(account.maxActive ?? policy.maxActive, policy.maxActive)
          : Math.min(account.maxActive ?? 4, 4);
      },
    });
  const resolveProfileAuthBinding = (runtimeProfileId) => {
    const matches = agentRuntimeProfileViews(productStore).filter(
      (profile) => profile.runtimeProfileId === runtimeProfileId,
    );
    if (matches.length !== 1) {
      throw serviceError("AUTH_PROFILE_BINDING_INVALID", "Account auth Profile binding is invalid");
    }
    const [profile] = matches;
    return {
      runtime: profile.runtime,
      runtimeProfileId: profile.runtimeProfileId,
      runtimeAccountId: profile.runtimeAccountId,
    };
  };
  const resolveRuntimeAccountBinding = (runtimeAccountId) => {
    const account = productStore.getRuntimeAccount(runtimeAccountId);
    if (!account) {
      throw serviceError("AUTH_ACCOUNT_BINDING_INVALID", "Account auth RuntimeAccount is invalid");
    }
    const profiles = agentRuntimeProfileViews(productStore)
      .filter((profile) => profile.runtimeAccountId === runtimeAccountId)
      .sort(
        (left, right) =>
          Number(right.enabled) - Number(left.enabled) ||
          // A Profile provider override changes how its process authenticates;
          // the account's own login must be read through one without it.
          Number(left.providerRef != null) - Number(right.providerRef != null) ||
          Number(right.isDefault) - Number(left.isDefault) ||
          left.id.localeCompare(right.id),
      );
    if (profiles.length === 0 || profiles[0].runtime !== account.runtime) {
      throw serviceError("AUTH_ACCOUNT_BINDING_INVALID", "Account auth RuntimeAccount is unused");
    }
    return {
      runtime: account.runtime,
      runtimeProfileId: profiles[0].runtimeProfileId,
      runtimeAccountId,
    };
  };
  const accountAuthStateStore =
    options.accountAuthStateStore ||
    new AccountAuthStateStore({
      paths,
      fs: options.accountAuthFs,
      now: options.now,
    });
  const invalidateRuntimeAccount = async ({ runtimeAccountId, binding }) => {
    const profiles = agentRuntimeProfileViews(productStore)
      .filter((profile) => profile.runtimeAccountId === runtimeAccountId)
      .sort((left, right) => left.id.localeCompare(right.id));
    if (profiles.length === 0 || profiles.some((profile) => profile.runtime !== binding.runtime)) {
      throw serviceError(
        "AUTH_RUNTIME_INVALIDATION_FAILED",
        "Account auth RuntimeAccount references are invalid",
      );
    }
    const failures = [];
    for (const profile of profiles) {
      try {
        await runtimeManager.stop({
          runtime: profile.runtime,
          runtimeProfileId: profile.runtimeProfileId,
          runtimeAccountId: profile.runtimeAccountId,
        });
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length > 0) {
      const aggregate = new AggregateError(
        failures,
        "Account auth RuntimeAccount invalidation failed",
      );
      aggregate.code = "AUTH_RUNTIME_INVALIDATION_FAILED";
      throw aggregate;
    }
  };
  const accountAuthManager =
    options.accountAuthManager ||
    new AccountAuthManager({
      stateStore: accountAuthStateStore,
      runtimeManager,
      runtimeAccountAdmission,
      resolveProfileAuthBinding,
      resolveRuntimeAccountBinding,
      invalidateRuntimeAccount,
      now: options.now,
      randomUUID: options.randomUUID,
      loginTimeoutMs: options.accountLoginTimeoutMs,
      onEvent: (event) => eventBuffer.append(event.type, event),
    });
  const runtimeAccountStoreMethods = [
    "listRuntimeAccounts",
    "getRuntimeAccount",
    "listAgentProfiles",
  ];
  const runtimeAccountStoreAvailable = runtimeAccountStoreMethods.every(
    (method) => typeof productStore[method] === "function",
  );
  const runtimeAccountAuthAvailable = ["read", "loginStart", "loginCancel", "logout"].every(
    (method) => typeof accountAuthManager[method] === "function",
  );
  const runtimeStoragePathsAvailable = ["stateDir", "trustedRoot", "runtimeAccountsDir"].every(
    (field) => typeof paths[field] === "string",
  );
  const unavailableRuntimeAccountServiceController = Object.freeze({
    open() {},
    close() {},
    handle() {
      throw serviceError("RUNTIME_ACCOUNT_SERVICE_CLOSED", "RuntimeAccount Service is unavailable");
    },
  });
  // Settings sign-in for runtimes other than Codex runs in the Service.
  const runtimeLoginManagers = options.runtimeLoginManagers || {
    antigravity: new AntigravityAcpLoginManager({
      paths,
      parentEnv: options.parentEnv,
      packageVersion: serviceVersion,
    }),
    // OpenCode signs into providers through the account's own server.
    opencode: new OpenCodeLoginManager({
      acquireHost: (runtimeAccountId) => {
        const binding = resolveRuntimeAccountBinding(runtimeAccountId);
        const profile = agentRuntimeProfileViews(productStore).find(
          (view) => view.runtimeProfileId === binding.runtimeProfileId,
        );
        return runtimeManager.acquire(runtimeBinding(binding), {
          permissionPolicy: profile?.permissionPolicy,
        });
      },
    }),
  };
  const runtimeLoginActive = (runtimeAccountId) =>
    Object.values(runtimeLoginManagers).some(
      (manager) => manager.isActive?.(runtimeAccountId) === true,
    );
  const cliVersions = createRuntimeCliVersions({
    paths,
    parentEnv: options.parentEnv,
    homedir: options.runtimeStorageHomedir,
    admission: runtimeAccountAdmission,
    fetch: options.runtimeCliVersionFetch,
    binaryPaths: {
      "grok-build": options.grokBuildBinaryPath,
      antigravity: options.antigravityBinaryPath,
      pi: options.piBinaryPath,
      "claude-code": options.claudeCodeBinaryPath,
      opencode: options.openCodeBinaryPath,
      "deepseek-harness": options.deepSeekHarnessBinaryPath,
    },
    assertIdle(runtime, runtimeAccountId) {
      if (
        lifecycleState !== "started" ||
        maintenanceQuiesced ||
        !runtimeAccountActivityKnown({ runtime, runtimeAccountId }) ||
        agentRuntimeProfileViews(productStore)
          .filter((p) => p.runtimeAccountId === runtimeAccountId)
          .some((p) => {
            const binding = { runtime, runtimeAccountId, runtimeProfileId: p.runtimeProfileId };
            return (
              runtimeManager.isBindingActive?.(binding) ||
              !workRunCoordinator.isRuntimeBindingIdle(binding)
            );
          })
      ) {
        throw cliVersionProtocol.failure("CLI_UPDATE_BUSY");
      }
    },
    async retireIdle(runtime, runtimeAccountId) {
      if (
        agentRuntimeProfileViews(productStore).some((p) => p.runtimeAccountId === runtimeAccountId)
      )
        await invalidateRuntimeAccount({ runtimeAccountId, binding: { runtime } });
    },
    onReleased: () => workRunCoordinator.capacityChanged?.(),
  });
  const runtimeAccountServiceController =
    options.runtimeAccountServiceController ||
    (runtimeAccountStoreAvailable && runtimeAccountAuthAvailable && runtimeStoragePathsAvailable
      ? createRuntimeAccountServiceController({
          productStore,
          runtimeAccountAdmission,
          accountAuthManager,
          loginManagers: runtimeLoginManagers,
          paths,
          fs: options.runtimeStorageFs,
          parentEnv: options.parentEnv,
          homedir: options.runtimeStorageHomedir,
          scanLimits: options.runtimeStorageScanLimits,
          now: options.now,
          inventoryCacheMs: options.runtimeStorageInventoryCacheMs,
          readAccountStorage: options.readAccountStorage,
        })
      : unavailableRuntimeAccountServiceController);
  const profileStoreMethods = [
    "getAgentProfile",
    "getModelProvider",
    "putAgentProfile",
    "getRuntimeAccount",
    "listAgentProfiles",
    "lookupMcpToolCall",
    "beginMcpToolCall",
    "completeMcpToolCall",
  ];
  const profileStoreAvailable = profileStoreMethods.every(
    (method) => typeof productStore[method] === "function",
  );
  const unavailableProfileServiceController = Object.freeze({
    open() {},
    close() {},
    handle() {
      throw serviceError("PROFILE_SERVICE_CLOSED", "Profile configuration is unavailable");
    },
  });
  const profileServiceController =
    options.profileServiceController ||
    (profileStoreAvailable
      ? createProfileServiceController({
          productStore,
          canChooseCreationRuntime: () => getNativeRuntimeConfig().flags.runtimeMultiBinding,
          readAccountAdmission: (id) => runtimeAccountAdmission.read(id),
          runtimeManager: {
            acquire(binding, acquireOptions) {
              if (typeof runtimeManager.acquire === "function") {
                return runtimeManager.acquire(binding, acquireOptions);
              }
              if (typeof runtimeManager.get !== "function") {
                throw serviceError("PROFILE_SERVICE_CLOSED", "RuntimePool lookup is unavailable");
              }
              return runtimeManager.get(binding.runtimeProfileId);
            },
            peek(binding, options) {
              return runtimeManager.peek?.(binding, options) ?? null;
            },
            stop(binding) {
              if (typeof runtimeManager.stop !== "function") {
                throw serviceError(
                  "PROFILE_SERVICE_CLOSED",
                  "RuntimePool targeted stop is unavailable",
                );
              }
              return runtimeManager.stop(binding);
            },
          },
          accountAuthManager: {
            read(params) {
              if (typeof accountAuthManager.read !== "function") {
                throw serviceError("PROFILE_SERVICE_CLOSED", "Account authority is unavailable");
              }
              return accountAuthManager.read(params);
            },
          },
          providerBootstrap: providerService.profileBootstrapCapability || {
            configureOpenAiApiKey() {
              throw serviceError("PROFILE_SERVICE_CLOSED", "Provider bootstrap is unavailable");
            },
            clearUnreferencedOpenAiApiKey() {
              throw serviceError("PROFILE_SERVICE_CLOSED", "Provider bootstrap is unavailable");
            },
          },
          readProviderReasoning:
            require("./custom-response-models").createCustomResponseReasoningReader({
              readCredential: (ref) => secretStore.get(ref),
            }),
          now: options.now,
        })
      : unavailableProfileServiceController);
  const customEndpointService = new CustomEndpointService({
    productStore,
    providerService,
    secretStore,
    profileServiceController,
    now: options.now,
    randomUUID: options.randomUUID,
  });
  const chatSessionStore =
    options.chatSessionStore ||
    new ChatSessionStore({
      paths,
      fs: options.chatSessionFs,
      onSessionEvent: (session, event, operationId) =>
        hookService.observeSession(session, event, operationId),
      getProfileBinding(profileId, bindingId) {
        return productStore.getAgentRuntimeBinding(
          profileId,
          bindingId ?? productStore.getAgentProfile(profileId)?.defaultBindingId,
        );
      },
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const proactiveStore =
    options.proactiveStore ||
    new ProactiveStore({ paths, now: options.now, randomUUID: options.randomUUID });
  const groupChatStore =
    options.groupChatStore ||
    new GroupChatStore({ paths, now: options.now, randomUUID: options.randomUUID });
  const agentDefinitionStore =
    options.agentDefinitionStore ||
    new AgentDefinitionStore({
      paths,
      fs: options.agentDefinitionFs,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  const browserConfigStore =
    options.browserConfigStore ||
    require("../core/config-store").createConfigStore(path.join(paths.userDataRoot, "config.json"));
  const documentLocales = new Map();
  const selectDocumentLocale = (uiLocale) => {
    const configured = browserConfigStore.read().locale;
    if (configured === "zh-CN" || configured === "en") return configured;
    const system =
      uiLocale || options.systemLocale || Intl.DateTimeFormat().resolvedOptions().locale;
    return /^zh/iu.test(system) ? "zh-CN" : "en";
  };
  const getDocumentLocale = (profileId) => documentLocales.get(profileId) ?? selectDocumentLocale();
  const heartbeatDocuments = new HeartbeatDocumentStore({ paths, productStore });
  // Older revisions labelled even an explicitly supplied SOUL as bootstrap.
  // Read only creation receipts, lazily and at most once during migration.
  let explicitSouls;
  const hasInitialSoul = (id) => {
    explicitSouls ??= new Set(
      productStore
        .listMcpToolCalls({ name: "agent.create" })
        .filter((call) => call.binding?.initialDefinitionHash)
        .map((call) => call.binding.targetProfileId),
    );
    return explicitSouls.has(id);
  };
  const installAgentDocuments = (profile, { initialIdentity, initialSoul, locale } = {}) => {
    const installedLocale = agentDefinitionStore.installProfile(
      {
        profileId: profile.id,
        profileName: profile.name,
        initialIdentity,
        initialSoul,
        hasInitialSoul,
      },
      {
        selectLocale: () => selectDocumentLocale(locale),
        installHeartbeat: (id, language) => heartbeatDocuments.installDefault(id, language),
      },
    );
    documentLocales.set(profile.id, installedLocale);
  };
  const pendingCommandInbox =
    options.pendingCommandInbox ||
    new PendingCommandInbox({
      paths,
      fs: options.pendingCommandFs,
      workerWrites: options.pendingCommandWorkerWrites !== false,
      cryptoBroker: mcpCryptoBroker,
      now: options.now,
      decryptStartupBudgetMs: options.pendingCommandDecryptStartupBudgetMs,
      onUnlocked: () => handlePendingCommandInboxUnlocked(),
    });
  const automationWorkRunStore =
    new (require("./codex-automation-work-run-store").CodexAutomationWorkRunStore)({
      productStore,
      paths,
      now: options.now || productStore.now,
      assertSecretSafe: (value) => assertSecretSafe(value),
    });
  // Built-in CLI Agents created so far, greeted Agents, and the Codex automation owner.
  const builtinAgentState = new BuiltinAgentState({ paths });
  const readCliAuth = (scope) =>
    createRuntimeCliAuth({
      paths,
      repoRoot,
      parentEnv: options.parentEnv,
      homedir: options.runtimeStorageHomedir,
      packaged: options.packaged,
      resourcesPath: options.resourcesPath,
      ...scope,
    });
  // CLIs installed on this Mac, whose built-in Agent may be created. Antigravity
  // counts once its own sign-in has installed the ACP server.
  const installedBuiltinAccountIds = () => {
    if (options.builtinCliProfiles !== true) return new Set();
    if (options.builtinCliInstalledAccountIds !== undefined)
      return new Set(options.builtinCliInstalledAccountIds);
    return new Set(
      readCliAuth({ nativeOnly: true })
        .filter((entry) => entry.binaryPath !== null)
        .map((entry) => entry.runtimeAccountId),
    );
  };
  // A runtime can power both built-in and user-created Agents. Only offer
  // renaming to a built-in that still has its original name.
  const greetNewAgents = (locale) => {
    const candidates = productStore
      .listAgentProfiles()
      .filter((profile) => profile.enabled && !builtinAgentState.isGreeted(profile.id))
      .map((profile) => profile.id);
    const { greeted, settled } = chatServiceController.ensureGreetings({
      profileIds: candidates,
      textFor: (profile) => {
        const builtin =
          profile.id === DEFAULT_AGENT_PROFILE_ID
            ? defaultAgentProfile(profile.createdAt)
            : BUILTIN_CLI_AGENT_PROFILES.find((spec) => spec.id === profile.id);
        return agentGreeting({
          locale,
          name: profile.name,
          usesDefaultName: builtin?.name === profile.name,
        });
      },
    });
    builtinAgentState.markGreeted(settled);
    return greeted;
  };
  const workDispatcher =
    options.workDispatcher ||
    createWorkDispatcher({
      store: require("./codex-automation-work-run-store").createAutomationWorkRunStore({
        productStore,
        automationStore: automationWorkRunStore,
      }),
      now: options.now || productStore.now,
      getNativeRuntimeConfig,
      onSkippedRun: (run) => hookService.observeSkippedRun(run),
    });
  const runtimeSessionOwnershipStore =
    options.runtimeSessionOwnershipStore ||
    new RuntimeSessionOwnershipStore({
      paths,
      fs: options.runtimeSessionOwnershipFs,
      now: options.now,
    });
  const isSensitiveValue =
    options.isSensitiveValue ||
    ((value) => secretStore.withPlaintextMatcher((matches) => matches(value)));
  const tokenUsageStore =
    options.tokenUsageStore ||
    new TokenUsageStore({
      paths,
      fs: options.tokenUsageFs,
      now: options.now,
      isSensitiveValue,
    });
  const federationHostClient = options.federationHostClient || new FederationHostClient({ paths });
  const nativeKanbanStore =
    options.nativeKanbanStore ||
    new NativeKanbanStore({
      paths,
      fs: options.nativeKanbanFs,
      now: options.now,
      randomUUID: options.randomUUID,
      profileExists: (profileId) => productStore.getAgentProfile(profileId) !== null,
      getRun: (runId) => workDispatcher.getRun(runId),
      isSensitiveValue,
    });
  const nativeCronStore =
    options.nativeCronStore ||
    new NativeCronStore({
      paths,
      fs: options.nativeCronFs,
      now: options.now,
      randomUUID: options.randomUUID,
      profileExists: (profileId) => productStore.getAgentProfile(profileId) !== null,
      isSensitiveValue,
    });
  const assertSecretSafe =
    options.assertSecretSafe ||
    ((value, context) => {
      const stable = stableJsonForSecretScan(
        value,
        ["contextContent", "fullText"].includes(context?.kind)
          ? 8 * 1024 * 1024
          : MAX_SECRET_SCAN_BYTES,
      );
      // TranscriptStore already validated its exact metadata schema and has
      // always supplied content:{} here. Preserve that existing boundary; scan
      // every dynamic string value, without interpreting fixed field names or
      // JSON booleans as passwords. All other consumers retain the full scan.
      const metadataOnly = context?.kind === "validatedTranscriptMetadata";
      const safe = secretStore.withPlaintextMatcher(
        (matches) =>
          (metadataOnly || !matches(stable.serialized)) &&
          !stableJsonContainsMatchedString(stable.parsed, matches, !metadataOnly),
      );
      if (safe !== true) {
        throw serviceError("RUN_EVENT_SECRET_REJECTED", "Run event 含敏感信息");
      }
      return true;
    });
  const sanitizeSummary =
    options.sanitizeSummary ||
    ((value, context) => {
      if (
        typeof value !== "string" ||
        !value.isWellFormed() ||
        value.includes("\0") ||
        Buffer.byteLength(value, "utf8") >
          (context?.kind === "watchReply" ? 8 * 1024 * 1024 : MAX_SUMMARY_SCAN_BYTES)
      )
        return null;
      try {
        return secretStore.withPlaintextMatcher((matches) => (matches(value) ? null : value));
      } catch {
        return null;
      }
    });
  const inspirationStore =
    options.inspirationStore ||
    new InspirationStore({
      paths,
      now: options.now,
      randomUUID: options.randomUUID,
      assertSecretSafe,
    });
  const transcriptStore =
    options.transcriptStore ||
    new TranscriptStore({
      paths,
      fs: options.transcriptFs,
      now: options.now,
      assertSecretSafe,
    });
  const memoryCandidateStore =
    options.memoryCandidateStore ||
    new MemoryCandidateStore({
      paths,
      now: options.now,
    });
  // Fresh installs use the native file owner. Legacy fixtures and trusted
  // offline migration composition remain explicit Node options, never UI config.
  if (
    options.memoryCoreInitialization !== undefined &&
    (options.memoryCore !== true ||
      !["fresh", "migration"].includes(options.memoryCoreInitialization))
  ) {
    throw serviceError("MEMORY_INITIALIZATION_INVALID", "离线记忆初始化必须显式指定原生内核");
  }
  let memoryProviderOwnerRpc = null,
    memoryProviderOwnerGeneration = null;
  const shoggothMemory =
    options.memoryCore !== false && !options.memoryStore && !options.memoryEngine
      ? new (require("./shoggoth-memory/service.cjs").ShoggothMemoryService)({
          paths,
          getDocumentLocale,
          definitionStore: agentDefinitionStore,
          productStore,
          transcriptStore,
          chatSessionStore,
          sharingConfig: nativeMemorySharingConfig,
          resolveRun: (id) => workDispatcher.getRun(id),
          initialization: options.memoryCoreInitialization ?? "fresh",
          sharedUserProfile:
            options.sharedUserProfile === "shadow" ? "shadow" : options.sharedUserProfile === true,
          candidateStore: memoryCandidateStore,
          now: options.now,
          randomUUID: options.randomUUID,
          remoteProviderResources: options.memoryRemoteProviderResources || {
            secretStore,
            resolveOwner: (packet) => memoryProviderOwnerRpc.resolveOwner(packet),
          },
          projectEmbeddingInput:
            require("./secret-embedding-projection").createSecretEmbeddingProjection({
              secrets: temporarySecrets,
              media: secretMedia,
              getSession: (id) => {
                let session;
                try {
                  session = chatSessionStore.getSession(id);
                } catch (error) {
                  if (error?.code !== "CHAT_SESSION_INVALID") throw error;
                }
                return session || chatSessionStore.listSessions().find((item) => item.id === id);
              },
            }),
          projectProviderMetadata: (profileId, config) =>
            memoryProviderOwnerRpc
              ? memoryProviderOwnerRpc.projectProviderMetadata(profileId, config)
              : config,
          // Read-only shared roster: memory checks call this thousands of times per turn.
          profiles: () =>
            productStore.listAgentProfilesReadOnly?.() ?? productStore.listAgentProfiles(),
          getConfig: () =>
            nativeMemoryConfig.initialized
              ? {
                  ...nativeMemoryConfig.read().config,
                  _shoggothConfigRevision: nativeMemoryConfig.read().revision,
                }
              : options.memoryCoreConfig || {},
        })
      : null;
  if (shoggothMemory && !options.memoryRemoteProviderResources) {
    memoryProviderOwnerRpc = createMemoryProviderOwnerRpc({
      paths,
      secretStore,
      getConfig: () =>
        nativeMemoryConfig.initialized
          ? nativeMemoryConfig.read().config
          : options.memoryCoreConfig || {},
      getProfileIds: () =>
        (productStore.listAgentProfilesReadOnly?.() ?? productStore.listAgentProfiles()).map(
          (profile) => profile.id,
        ),
      assertProfileCurrent: (profileId) =>
        (productStore.listAgentProfilesReadOnly?.() ?? productStore.listAgentProfiles()).some(
          (profile) => profile.id === profileId,
        ),
      assertServiceCurrent: () =>
        ["starting", "started"].includes(lifecycleState) &&
        lifecycleGeneration === memoryProviderOwnerGeneration &&
        !maintenanceQuiesced,
      assertExclusiveStoppedRecovery: () => {
        if (
          lifecycleState !== "starting" ||
          lifecycleGeneration !== memoryProviderOwnerGeneration ||
          lockFd === null ||
          !ownedLockIdentity
        )
          return false;
        try {
          const current = fs.lstatSync(paths.lockPath),
            held = fs.fstatSync(lockFd);
          return (
            current.dev === ownedLockIdentity.dev &&
            current.ino === ownedLockIdentity.ino &&
            held.dev === current.dev &&
            held.ino === current.ino
          );
        } catch {
          return false;
        }
      },
      retireOwners: (request) => shoggothMemory.retireProviderOwners(request),
    });
  }
  let memoryConfigApplyTail = Promise.resolve();
  const memoryConfigApplyPending = new Map();
  let memoryConfigReconciledKey = null;
  const applyNativeMemoryProjection = (params) => {
    const generation = lifecycleGeneration;
    // The IPC boundary canonicalizes the complete projection. A disconnected
    // caller must join its admitted work rather than enqueue another scan.
    const key = `${generation}:${JSON.stringify(params)}`;
    if (memoryConfigApplyPending.has(key)) return memoryConfigApplyPending.get(key);
    const operation = memoryConfigApplyTail.then(async () => {
      if (
        lifecycleState !== "started" ||
        lifecycleGeneration !== generation ||
        maintenanceQuiesced
      ) {
        throw serviceError("NATIVE_MEMORY_CONFIG_UNAVAILABLE", "记忆服务暂不可应用配置");
      }
      // Validate even cached projections inside the ordered tail: a newer
      // durable revision can make an earlier successful projection stale.
      const applied = nativeMemoryConfig.apply(params);
      if (memoryConfigReconciledKey === key) return applied;
      shoggothMemory?.insights?.reconcile();
      await shoggothMemory?.reconcileConfig();
      if (
        lifecycleState !== "started" ||
        lifecycleGeneration !== generation ||
        maintenanceQuiesced
      ) {
        throw serviceError("NATIVE_MEMORY_CONFIG_UNAVAILABLE", "记忆服务暂不可应用配置");
      }
      // Persistence alone is not an ACK. Failed/incomplete reconciliation stays
      // retryable, and each new Service generation must reconcile its first apply.
      memoryConfigReconciledKey = key;
      return applied;
    });
    memoryConfigApplyPending.set(key, operation);
    const clearPending = () => {
      if (memoryConfigApplyPending.get(key) === operation) memoryConfigApplyPending.delete(key);
    };
    void operation.then(clearPending, clearPending);
    memoryConfigApplyTail = operation.catch(() => {});
    return operation;
  };
  const memoryStore =
    options.memoryStore ||
    shoggothMemory?.store ||
    new MemoryStore({ paths, fs: options.memoryFs });
  const memoryEngine =
    options.memoryEngine ||
    shoggothMemory ||
    new MemoryEngine({
      store: memoryStore,
      definitionStore: agentDefinitionStore,
      transcriptStore,
      chatSessionStore,
      strictSourceResolution: true,
      now: options.now,
      randomUUID: options.randomUUID,
      // Every Agent of this owner shares user/project/workspace memory.
      sharedProfiles: () => productStore.listAgentProfiles().map((profile) => profile.id),
    });
  memoryEngine.setReviewReceiptStore?.(memoryCandidateStore);
  const memoryProvenanceStore =
    options.memoryProvenanceStore ||
    new MemoryProvenanceStore({
      paths,
      now: options.now,
    });
  const memoryProvenanceService =
    options.memoryProvenanceService ||
    new MemoryProvenanceService({
      store: memoryProvenanceStore,
      memoryStore,
      transcriptStore,
      chatSessionStore,
      recallPolicy: memoryEngine.recallPolicy,
      now: options.now,
      getRun: (runId) => workDispatcher.getRun(runId),
      getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey(run),
      getInspirationOrigin: (run) => inspirationStore.executionForRun(run.id),
    });
  memoryEngine.setProvenanceService?.(memoryProvenanceService);
  // The one-time Codex memory import keeps cited excerpts; provenance keeps their hashes.
  const codexMemoryImportStore = new CodexMemoryImportStore({ paths, now: options.now });
  memoryProvenanceService.setImportExcerptResolver?.((profileId, sourceRef) =>
    codexMemoryImportStore.excerpt(profileId, sourceRef),
  );
  let codexMemoryImportService = null;
  let memoryCandidateService = options.memoryCandidateService || null;
  const candidateReview = Object.fromEntries(
    ["list", "accept", "acceptMany", "reject", "excludeSession"].map((method) => [
      method,
      (input) => {
        if (!memoryCandidateService || typeof memoryCandidateService[method] !== "function") {
          throw serviceError("MEMORY_CANDIDATE_UNAVAILABLE", "候选审核暂不可用");
        }
        return memoryCandidateService[method](input);
      },
    ]),
  );
  const toolRegistry = options.toolRegistry || DEFAULT_TOOL_REGISTRY;
  const permissionEngine =
    options.permissionEngine ||
    new PermissionEngine({
      toolRegistry,
      paths,
    });
  let hookToolExecution = null;
  const productMcpApprovalPolicy =
    options.productMcpApprovalPolicy ||
    new ProductMcpApprovalPolicy({ toolRegistry, permissionEngine, productStore });
  const serviceResourcesPath = options.resourcesPath || process.resourcesPath;
  const builtinSkillRoot = path.resolve(
    options.skillBuiltinRoot ||
      (options.packaged && serviceResourcesPath
        ? path.join(serviceResourcesPath, "shoggoth-skills")
        : path.join(repoRoot, "resources", "shoggoth-skills")),
  );
  nativeSkillStore =
    options.nativeSkillStore ||
    new NativeSkillStore({
      paths,
      builtinRoot: builtinSkillRoot,
      profileExists: (profileId) => productStore.getAgentProfile(profileId) !== null,
      now: options.now,
    });
  const baseSkillStore = nativeSkillStore;
  const larkCliConnectorController = new LarkCliConnectorController({
    paths,
    skillStore: nativeSkillStore,
    ...options.larkCliOptions,
  });
  const runtimeSkillStore = new LearnedSkillFacade({
    base: baseSkillStore,
    store: learningStore,
    sources: { assertRefs: (...args) => learningSources.assertRefs(...args) },
    getRun: (runId) => productStore.getWorkRun(runId),
  });
  const nativeMcpStore =
    options.nativeMcpStore ||
    new NativeMcpStore({
      paths,
      fs: options.nativeMcpFs,
      now: options.now,
    });
  const mcpConnectorSecrets = new McpConnectorSecrets({ secretStore });
  const googleDesktopClient = new SharedGoogleDesktopClient({
    secrets: mcpConnectorSecrets,
    store: nativeMcpStore,
    homeDir: paths.homeDir,
  });
  secretStore.setClassificationProvider?.((ref) => {
    if (!nativeMcpStoreOpened) return null;
    const id = ref.startsWith("mcp-connector:") ? ref.slice(14) : null;
    return id
      ? require("./credential-classification").classificationFor(nativeMcpStore.getPrivate(id))
      : null;
  });
  const mcpPackageLauncher = new McpPackageLauncher({ env: options.parentEnv });
  const mcpRegistryClient =
    options.mcpRegistryClient || new McpRegistryClient({ packageLauncher: mcpPackageLauncher });
  const nativeMcpClientManager =
    options.nativeMcpClientManager ||
    new NativeMcpClientManager({
      store: nativeMcpStore,
      spawn: options.nativeMcpSpawn,
      env: options.parentEnv,
      secrets: mcpConnectorSecrets,
      googleDesktopClient,
      packageLauncher: mcpPackageLauncher,
    });
  const mcpOAuthClient =
    options.mcpOAuthClient ||
    new McpOAuthClient({
      store: nativeMcpStore,
      secrets: mcpConnectorSecrets,
      googleDesktopClient,
      callbackPort: options.mcpOAuthCallbackPort,
      onChange: async (event) => {
        if (["authorized", "signedOut"].includes(event.status)) {
          try {
            await connectorWatch.revokeServer(event.id);
            conditionWatchService.refreshEventAccess();
          } catch (error) {
            logConditionWatchError(error);
          }
        }
        await mcpConnectorController.authorizationChanged(event).catch(() => {});
      },
    });
  nativeMcpClientManager.setOAuth?.(mcpOAuthClient);
  const mcpConnectorController =
    options.mcpConnectorController ||
    new McpConnectorController({
      store: nativeMcpStore,
      secrets: mcpConnectorSecrets,
      manager: nativeMcpClientManager,
      registry: mcpRegistryClient,
      packageLauncher: mcpPackageLauncher,
      oauth: mcpOAuthClient,
      paths,
      googleDesktopClient,
      configureGoogleWorkspaceClient:
        options.configureGoogleWorkspaceClient ||
        ((client) =>
          configureGoogleWorkspaceClient(client, {
            homeDir: paths.homeDir,
            env: options.parentEnv,
          })),
      getSubjects: connectorSubjects,
      getOwner: getMcpRequestOwner,
      waitForSetupOwner: async (owner) => {
        if (owner.backendId && owner.backendId !== "shoggoth") {
          const generation = mcpConnectorController.agentSetup.generation;
          while (
            !mcpConnectorController.closed &&
            generation === mcpConnectorController.agentSetup.generation
          ) {
            const result = await federationHostClient.request("mcp.connection.status", {
              backendId: owner.backendId,
              agentId: owner.agentId,
              sessionId: owner.sessionKey,
            });
            if (result.idle) return true;
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, 1000);
              timer.unref?.();
            });
          }
          return false;
        }
        if (!owner.runId) return false;
        const source = await workRunCoordinator.waitForTerminal(owner.runId);
        return source.status === "completed";
      },
      chatUiStore: {
        upsertConnectionRequest: (...args) => chatUiStore.upsertConnectionRequest(...args),
      },
      assertSecretSafe: (value) => {
        if (secretStore.withPlaintextMatcher((matches) => matches(value)) !== false)
          throw serviceError("MCP_TOOL_SECRET_REJECTED", "MCP data contains a secret");
      },
      onComplete: async ({ owner, server, idempotencyKey }) => {
        if (owner.backendId && owner.backendId !== "shoggoth") {
          const receipt = await federationHostClient.request("mcp.connection.ack", {
            backendId: owner.backendId,
            agentId: owner.agentId,
            sessionId: owner.sessionKey,
            requestId: idempotencyKey,
          });
          if (receipt.status !== "accepted")
            throw serviceError(
              "MCP_REQUEST_ACK_UNKNOWN",
              "The original acknowledgement needs verification; it will not be resent",
            );
          return receipt;
        }
        return workRunCoordinator.send({
          operationId: idempotencyKey,
          sessionKey: owner.sessionKey,
          prompt:
            "[Connection request completed] The requested MCP connector is ready. Re-check available connectors and continue the original request.",
        });
      },
      now: options.now,
    });
  const officialSkillConnectorController = new OfficialSkillConnectorController({
    paths,
    skillStore: nativeSkillStore,
    mcpController: mcpConnectorController,
    env: options.parentEnv,
    assertSecretSafe: (value) => {
      if (secretStore.withPlaintextMatcher((matches) => matches(value)) !== false)
        throw serviceError("MCP_TOOL_SECRET_REJECTED", "Official connector data contains a secret");
    },
    ...options.officialSkillOptions,
  });
  let mcpExternalToolService = null,
    mcpExternalApprovalBroker = null;
  const appleDeviceApprovalBroker = new AppleDeviceApprovalBroker({
    assertSecretSafe: (value) => {
      if (secretStore.withPlaintextMatcher((matches) => matches(value)) !== false)
        throw serviceError("MCP_TOOL_SECRET_REJECTED", "Device approval contains a secret");
    },
  });
  const appleDeviceController =
    options.appleDeviceController ||
    new AppleDeviceController({
      paths,
      host: federationHostClient,
      getSubjects: connectorSubjects,
      requestApproval: (input) => {
        if (input.identity.backendId !== "shoggoth")
          return appleDeviceApprovalBroker.request(input);
        return workRunCoordinator.requestToolApproval({
          runId: input.identity.runId,
          profileId: input.identity.profileId,
          toolName: input.name,
          packageName: input.name.startsWith("apple_calendar_") ? "Apple 日历" : "Apple 提醒事项",
          purpose: "device",
          reason: input.reason,
          arguments: input.reviewOnly
            ? { target: input.reviewOnly, arguments: input.arguments }
            : input.arguments,
          signal: input.signal,
          assertCurrent: input.assertCurrent,
        });
      },
    });
  // Native device calls use the normal native approval card. External device
  // calls share the existing inbox, retaining the exact external conversation.
  mcpConnectorController.getApprovals = () => ({
    list: () => ({
      items: [
        ...appleDeviceApprovalBroker.list().items,
        ...(workRunCoordinator.deferredApprovals?.list() || []),
        ...(mcpExternalApprovalBroker?.list().items || []),
      ].slice(0, 128),
      generation: lifecycleGeneration,
    }),
    resolve: (params) => {
      if (params.requestId.startsWith("apple-device-"))
        return appleDeviceApprovalBroker.resolve(params);
      if (params.requestId.startsWith("deferred-"))
        throw serviceError("MCP_REQUEST_ACCESS_DENIED", "只能在原聊天中审批");
      if (!mcpExternalApprovalBroker)
        throw serviceError("MCP_EXTERNAL_APPROVAL_INVALID", "审批已失效");
      return mcpExternalApprovalBroker.resolve(params);
    },
  });
  function getMcpRequestOwner(input) {
    if (input.backendId && input.backendId !== "shoggoth")
      return federationHostClient
        .request("mcp.connection.owner", {
          backendId: input.backendId,
          agentId: input.agentId,
          sessionId: input.sessionKey,
        })
        .then((value) => value.owner);
    const session = chatSessionStore.getSession(input.sessionKey);
    const profile =
      productStore.getAgentProfile(input.agentId) ||
      productStore.listAgentProfiles().find((p) => p.agentId === input.agentId);
    if (!session || !profile || profile.enabled !== true || session.profileId !== profile.id)
      throw serviceError("MCP_REQUEST_ACCESS_DENIED", "Connection request owner is unavailable");
    return {
      profileId: profile.id,
      transcriptSessionId: session.id,
      sessionKey: session.sessionKey,
      agentId: profile.agentId || profile.id,
      backendId: "shoggoth",
    };
  }
  function getModelProjectionOwner(input) {
    if (!input.backendId || input.backendId === "shoggoth") return getMcpRequestOwner(input);
    return federationHostClient
      .request("model.projection.owner", {
        backendId: input.backendId,
        agentId: input.agentId,
        sessionId: input.sessionKey,
      })
      .then((value) => value.owner);
  }
  const hookStore = options.hookStore || new HookStore({ paths, now: options.now });
  const hookProcessHost =
    options.hookProcessHost ||
    new HookProcessHost({
      store: hookStore,
      cacheDir: paths.hookEphemeralDir || path.join(paths.cacheDir, "hooks"),
      pythonExecutable: options.hookPythonExecutable,
    });
  const hookRunner =
    options.hookRunner ||
    new HookRunner({ store: hookStore, processHost: hookProcessHost, now: options.now });
  const nativeExtensions = new NativeExtensionService({
    paths,
    processHost: hookProcessHost,
    profiles: () => productStore.listAgentProfilesReadOnly?.() ?? productStore.listAgentProfiles(),
    readContext: (params) =>
      require("./native-extension-context").readContextStats(
        {
          chatSessionStore,
          transcriptStore,
          contextBreakdownReader,
          workDispatcher,
          coordinator: workRunCoordinator,
          isGroupCronJob,
          assertSecretSafe: (text) => assertSecretSafe(JSON.parse(text)),
        },
        params,
      ),
    assertSecretSafe: (text) => assertSecretSafe(JSON.parse(text)),
  });
  mcpConnectorController.nativeExtensions = nativeExtensions;
  const hookWorkspaceWriters = new HookWorkspaceWriters();
  const hookService =
    options.hookService ||
    new HookService({
      store: hookStore,
      runner: hookRunner,
      processHost: hookProcessHost,
      productStore,
      getRun: (id) => workDispatcher.getRun(id),
      toolRegistry,
      permissionEngine,
      isMemorySharingQuery: (run, tool, payload) =>
        tool?.scope === "product" &&
        tool.name === "memory_search" &&
        payload?.arguments?.memoryScope !== "own" &&
        memoryEngine?.sharing?.policy({
          profileId: run.profileId,
          workspace: run.workspace,
          run,
          maxSensitivity: "private",
        }).enabled === true,
      getBorrowedMemoryRefs: (run) => {
        const {
          mergeBorrowedMemoryRefs,
          refsFromEvents,
        } = require("./shoggoth-memory/borrowed-memory-provenance.cjs");
        return mergeBorrowedMemoryRefs(
          memoryEngine?.sharing?.borrowedRefsForRun(run.id) || [],
          workRunCoordinator?.runExecutionContracts.get(run.id)?.borrowedMemoryRefs || [],
          !run.id && run.profileId && run.source === "chat" && run.sourceId
            ? refsFromEvents(transcriptStore.listEvents(run.profileId, run.sourceId))
            : [],
        );
      },
      cacheDir: paths.hookEphemeralDir || path.join(paths.cacheDir, "hooks"),
      requestApproval: (input) => workRunCoordinator.requestHookApproval(input),
      prepareNativeCapabilities: async (profile, run) => {
        const assignment = workRunCoordinator?.runHostAssignments.get(run.id);
        const runtime = assignment?.runtime || run.runtimeSessionRef?.runtime || profile.runtime;
        if (runtime !== "pi") return {};
        let handle = assignment?.host;
        if (!handle) {
          // This probe verifies the CLI version and extension, not a session's
          // execution permissions. Reuse the control host with the same policy
          // as model/auth reads; the admitted Run gets its own frozen policy.
          try {
            handle = await runtimeManager.acquire(
              runtimeBinding({
                runtime,
                runtimeProfileId: profile.runtimeProfileId,
                runtimeAccountId: profile.runtimeAccountId,
              }),
              { permissionPolicy: profile.permissionPolicy },
            );
          } catch (error) {
            if (error?.code === "RUNTIME_HOST_CAPACITY") throw error;
            throw require("./runtime-stage-error").runtimeStageError("runtime_acquire", error);
          }
        }
        return handle.nativeHookCapabilities?.() || {};
      },
      resolveToolIdentity: async (scope, matcher, actor) => {
        const matches = (name) =>
          matcher.toolNames.some((pattern) => hookToolMatches(pattern, name));
        if (scope === "product")
          return permissionEngine
            .profileProjection(actor.profile.id, actor.run?.source)
            .tools.filter(
              (tool) =>
                tool.enabled &&
                tool.effect !== "deny" &&
                !HOOK_TOOL_NAMES.includes(tool.name) &&
                !["mcp_server_call", "request_user_input", "proactive_respond"].includes(
                  tool.name,
                ) &&
                matches(tool.name),
            );
        if (scope === "native_mcp") {
          const servers = nativeMcpStore
            .list()
            .servers.filter(
              (server) => server.enabled && (!matcher.serverId || matcher.serverId === server.id),
            );
          const found = [];
          for (const server of servers) {
            for (const tool of await nativeMcpClientManager.listTools(server.id))
              if (matches(tool.name)) found.push({ serverId: server.id, name: tool.name });
          }
          for (const server of nativeExtensions.available(actor.profile.id, actor.run?.id)) {
            if (matcher.serverId && matcher.serverId !== server.id) continue;
            for (const tool of nativeExtensions.listTools(
              server.id,
              actor.profile.id,
              actor.run.id,
            )) {
              if (matches(tool.name)) found.push({ serverId: server.id, name: tool.name });
            }
          }
          return found;
        }
        if (scope === "connector") return []; // Historical scope; the OpenConnector executor is retired.
        if (scope === "runtime_builtin")
          return (
            hookService.capabilities(actor.profile, actor.run).scopes.runtime_builtin.guard
              .toolNames || []
          )
            .filter(matches)
            .map((name) => ({ name }));
        return [];
      },
      now: options.now,
    });
  hookToolExecution = new HookToolExecution({
    service: hookService,
    getExecutionPolicy: (runId) => workRunCoordinator.hookExecutionPolicy(runId),
    assertWorkspaceWriter: (runId, workspace) => hookWorkspaceWriters.assert(runId, workspace),
  });
  hookService.nativeTools = new (require("./hook-native-tool-service").HookNativeToolService)({
    service: hookService,
    toolExecution: hookToolExecution,
    getRun: (id) => workDispatcher.getRun(id),
    getProfile: (id) => productStore.getAgentProfile(id),
    getPolicy: (id) => workRunCoordinator.hookExecutionPolicy(id),
  });
  hookService.runtimeToolEvent = (request, scope) =>
    hookService.nativeTools.dispatch(request, scope);
  hookService.runtimeBridge = new (require("./runtime-hook-bridge").RuntimeHookBridge)({
    service: hookService,
    resolveAssignment: (runId) => {
      const assignment = workRunCoordinator.runHostAssignments.get(runId);
      return assignment && { host: assignment.host, bindingId: assignment.runtimeProfileId };
    },
  });
  const systemHostController =
    options.systemHostController ||
    (options.systemHostAdapter
      ? new SystemHostController({
          host: options.systemHostAdapter,
          platform: options.platform,
          homeDirectory: options.homeDirectory,
          applicationRoots: options.applicationRoots,
          folderRoots: options.folderRoots,
          allowedUrlProtocols: options.allowedUrlProtocols,
          readPlist: options.readApplicationPlist,
          fs: options.systemHostFs,
        })
      : null);
  const isUseSessionAuthorized = (record, toolNames) => {
    try {
      const profile = productStore.getAgentProfile(record.profileId);
      const run = workDispatcher.getRun(record.workRunId);
      const tools = permissionEngine.profileProjection(record.profileId).tools;
      return (
        profile?.enabled === true &&
        run?.profileId === record.profileId &&
        ["starting", "running", "waiting_approval", "waiting_input"].includes(run.status) &&
        toolNames.every((name) =>
          tools.some(
            (tool) => tool.name === name && tool.enabled === true && tool.effect !== "deny",
          ),
        )
      );
    } catch {
      return false;
    }
  };
  let companionActions;
  const computerUseController =
    options.computerUseController ||
    (options.computerDriverPath
      ? new ComputerUseController({
          paths,
          binaryPath: options.computerDriverPath,
          binaryManifest: options.computerDriverManifest,
          companionAXPath: options.companionAXPath,
          hostBundleId: options.computerHostBundleId,
          sdkLoader: options.computerSdkLoader,
          permissionStatus: options.computerPermissionStatus,
          getSystemIdleTime: options.computerGetSystemIdleTime,
          isScreenLocked: options.computerIsScreenLocked,
          imageTransformer: options.computerImageTransformer,
          now: options.now,
          randomUUID: options.randomUUID,
          maxSessions: options.computerMaxSessions,
          verifyBinary: options.computerVerifyBinary,
          isAuthorized: (record) =>
            record.workRunId.startsWith("companion:")
              ? companionActions?.authorized(record) === true
              : isUseSessionAuthorized(record, ["computer_session_open"]),
        })
      : null);
  const browserUseController =
    options.browserUseController ||
    new BrowserUseController({
      paths,
      getSettings: () => browserConfigStore.read().browserUse,
      clientFactory: options.browserClientFactory,
      engineStatus: options.browserEngineStatus,
      executable: options.browserExecutable,
      isAuthorized: (record) =>
        isUseSessionAuthorized(record, [
          "browser_session_open",
          "browser_tool_call",
          ...(record.userWait ? ["browser_session_wait_for_user"] : []),
        ]),
    });
  const contextSnapshotStore =
    options.contextSnapshotStore ||
    new ContextSnapshotStore({
      paths,
      fs: options.contextSnapshotFs,
    });
  const contextBreakdownReader = new (require("./context-breakdown").ContextBreakdownReader)({
    snapshotStore: contextSnapshotStore,
  });
  const conversationCheckpointStore =
    options.conversationCheckpointStore ||
    new (require("./conversation-checkpoint-store").ConversationCheckpointStore)({
      paths,
      transcriptStore,
      memoryStore,
      recallPolicy: memoryEngine.recallPolicy,
      now: options.now,
      borrowedMemoryDependenciesCurrent: (profileId, sessionId, refs) =>
        memoryEngine.borrowedMemoryDependenciesCurrent?.(profileId, sessionId, refs) === true,
    });
  const runtimeSelectionPolicyStore =
    options.runtimeSelectionPolicyStore ||
    new (require("./runtime-selection-policy").RuntimeSelectionPolicyStore)({
      paths,
      productStore,
    });
  const sourceConversationStore =
    options.sourceConversationStore ||
    new (require("./source-conversation-policy").SourceConversationStore)({
      paths,
      chatSessionStore,
      now: options.now,
    });
  const backgroundTaskStore =
    options.backgroundTaskStore ||
    new (require("./background-task-store").BackgroundTaskStore)({ paths, now: options.now });
  // Assigned once the chat controller exists; read lazily by session filters.
  let backgroundTaskService = null;
  const isBackgroundTaskSession = (sessionKey) =>
    backgroundTaskService?.isChildSession(sessionKey) === true;
  const nativeMemorySemanticService =
    options.nativeMemorySemanticService ||
    new NativeMemorySemanticService({
      paths,
      memoryEngine,
    });
  const { InspirationChatRecall } = require("./inspiration-chat-recall");
  const inspirationChatRecall = new InspirationChatRecall({
    store: inspirationStore,
    paths,
    embedding: () => nativeMemorySemanticService.embedding,
    allowed(profile, run) {
      try {
        permissionEngine.authorize({
          name: "inspiration_get",
          profileId: profile.id,
          profile,
          run,
          workspace: run.workspace,
        });
        return true;
      } catch {
        return false;
      }
    },
  });
  memoryEngine.setSemanticSearchService?.(nativeMemorySemanticService);
  const contextCompiler =
    options.contextCompiler ||
    new ContextCompiler({
      projectText: chatPrivacy
        ? (input, text) =>
            require("../core/chat-secret-fallback").projectTextOrOriginal(
              temporarySecrets,
              {
                profileId: input.profile.id,
                sessionId:
                  workRunCoordinator?.getRunSessionKey(input.run) ||
                  input.transcriptSessionId ||
                  (input.run.source === "proactive"
                    ? input.run.sourceId
                    : `${input.run.source}:${input.run.sourceId}`),
              },
              text,
            )
        : undefined,
      readCreatedGroupReceipt: (run, event) => {
        if (typeof event.runId !== "string") return null;
        const prior = workDispatcher.getRun(event.runId);
        const runtimeRef = event.runtimeRef;
        const tool = event.content?.tool;
        const args = tool?.arguments;
        if (
          run.source !== "chat" ||
          !prior ||
          prior.id === run.id ||
          prior.source !== "chat" ||
          prior.profileId !== run.profileId ||
          prior.sourceId !== run.sourceId ||
          isGroupChatRun(prior) ||
          isNativeFederationChatRun(prior) ||
          !["completed", "failed", "canceled", "interrupted"].includes(prior.status) ||
          runtimeRef?.runtime !== "codex" ||
          !runtimeRef.turnId ||
          !prior.runtimeTurnRef ||
          ["runtime", "runtimeProfileId", "runtimeAccountId", "sessionId", "turnId"].some(
            (key) => runtimeRef[key] !== prior.runtimeTurnRef[key],
          ) ||
          event.content?.method !== "item/started" ||
          event.content?.transcriptType !== "tool.start" ||
          tool?.kind !== "mcpToolCall" ||
          tool.name !== "shoggoth/group_chat_create" ||
          args?.source !== "chat" ||
          args?.sourceId !== prior.sourceId
        )
          return null;
        try {
          authorizePartialContinuation(run);
          const profile = productStore.getAgentProfile(run.profileId);
          for (const name of ["group_chat_prepare", "group_chat_get"]) {
            permissionEngine.authorize({
              name,
              profileId: run.profileId,
              profile,
              run,
              workspace: run.workspace,
            });
          }
          return groupChatService.agentAccess.readCreatedGroupReceipt(args, {
            profileId: run.profileId,
          });
        } catch (error) {
          if (error?.code === "MCP_TOOL_FORBIDDEN") return null;
          throw error;
        }
      },
      proactiveConversation: {
        read: (profileId) => {
          const target = proactiveStore.getTarget(profileId);
          return target?.sessionKey && !target.deleted
            ? conversationRecallService.recentContext(profileId, target.sessionKey)
            : null;
        },
      },
      definitionStore: agentDefinitionStore,
      memoryEngine,
      semanticSearch: nativeMemorySemanticService,
      memoryStore,
      transcriptStore,
      toolRegistry,
      permissionEngine,
      skillStore: runtimeSkillStore,
      shouldOfferIntroduction: ({ profile, run }) =>
        run.source === "chat" &&
        !/^shoggoth:chat-send:(?:federation-(?:send|message)|group-(?:turn|task))-/u.test(
          run.idempotencyKey || "",
        ) &&
        typeof workDispatcher.listRuns === "function" &&
        !workDispatcher
          .listRuns({ profileId: profile.id })
          .some(
            (prior) =>
              prior.id !== run.id &&
              ["chat", "inspiration"].includes(prior.source) &&
              prior.status === "completed",
          ),
      runtimeCapabilitiesForProfile: (profile) => {
        if (profile.runtime === "codex" || profile.runtime === undefined) {
          return ["mcp", "filesystem", "shell"];
        }
        return [
          "grok-build",
          "antigravity",
          "pi",
          "claude-code",
          "opencode",
          "deepseek-harness",
        ].includes(profile.runtime)
          ? ["mcp", "filesystem", "shell"]
          : [];
      },
      snapshotStore: contextSnapshotStore,
      checkpointStore: conversationCheckpointStore,
      now: options.now,
      budgets: options.contextBudgets,
    });
  const harnessDependencies = [
    [productStore, ["getAgentProfile"]],
    [
      agentDefinitionStore,
      [
        "get",
        "history",
        "readRevision",
        "update",
        "restore",
        "previewImport",
        "import",
        "readGeneratedView",
      ],
    ],
    [memoryStore, ["get", "getRevision", "list"]],
    [memoryEngine, ["propose", "update", "delete"]],
    [chatSessionStore, ["listSessions"]],
    [transcriptStore, ["listEvents", "getRevision", "setContextExcluded"]],
    [toolRegistry, ["list"]],
    [permissionEngine, ["profileProjection", "setProfileOverride"]],
    [
      nativeSkillStore,
      [
        "list",
        "setProfileSkill",
        "setGlobalSkill",
        "installFromDirectory",
        "uninstall",
        "preview",
        "usage",
      ],
    ],
  ];
  const agentHarnessServiceController =
    options.agentHarnessServiceController ||
    (harnessDependencies.every(
      ([value, methods]) => value && methods.every((method) => typeof value[method] === "function"),
    )
      ? new AgentHarnessServiceController({
          productStore,
          definitionStore: agentDefinitionStore,
          memoryStore,
          memoryEngine,
          memoryProvenanceService,
          memoryCandidateService: candidateReview,
          memoryImportStatus: (profileId) =>
            codexMemoryImportService
              ? codexMemoryImportService.status(profileId)
              : { applicable: false },
          memoryImportReport: (profileId, request) =>
            codexMemoryImportService
              ? codexMemoryImportService.report(profileId, request)
              : { applicable: false },
          chatSessionStore,
          transcriptStore,
          withdrawWatchSource: (params) => conditionWatchService.withdrawSource(params),
          toolRegistry,
          permissionEngine,
          skillStore: nativeSkillStore,
          learnedSkillStore: runtimeSkillStore,
          nativeMcpStore,
          nativeMcpClientManager,
          computerUseController,
          now: options.now,
        })
      : Object.freeze({
          handle() {
            throw serviceError("HARNESS_SERVICE_CLOSED", "Agent management is unavailable");
          },
        }));
  if (
    !agentHarnessServiceController ||
    typeof agentHarnessServiceController.handle !== "function"
  ) {
    throw new TypeError("Agent Harness Service Controller 必须提供 handle");
  }
  const lifecycleDependencies = [
    [
      productStore,
      [
        "listAgentProfiles",
        "getAgentProfile",
        "putAgentProfile",
        "listWorkRuns",
        "listMcpToolCalls",
        "lookupMcpToolCall",
        "beginMcpToolCall",
        "completeMcpToolCall",
      ],
    ],
    [agentDefinitionStore, ["ensureProfile", "writeGeneratedView"]],
    [memoryStore, ["ensureProfile"]],
    [memoryEngine, ["rebuildViews"]],
    [nativeSkillStore, ["ensureProfile"]],
  ];
  const unavailableAgentLifecycleServiceController = Object.freeze({
    open() {},
    close() {},
    handle() {
      throw serviceError("AGENT_SERVICE_CLOSED", "Agent lifecycle is unavailable");
    },
  });
  const chatUiStore =
    options.chatUiStore ||
    new ChatUiStore({
      paths,
      secretMatcher: isSensitiveValue,
      now: options.now,
      fault: options.chatUiFault,
    });
  const refreshAgentNameLinks = () => {
    try {
      syncAgentNameLinks(
        paths,
        productStore.listAgentProfilesReadOnly?.() ?? productStore.listAgentProfiles(),
      );
    } catch (error) {
      console.error(`[agent-service] Agent folder links unavailable: ${error?.code || "UNKNOWN"}`);
    }
  };
  // A process setting can enable reads or drafts only. Stage C has no default
  // transport, and requires an explicitly wired, verified delivery adapter.
  const requestedStage = options.followUpStage ?? process.env.SHOGGOTH_FOLLOW_UP_STAGE;
  const followUpStage =
    options.followUpStage === "C" && (options.followUpDelivery || options.followUpAcceptance)
      ? "C"
      : ["A", "B"].includes(requestedStage)
        ? requestedStage
        : null;
  const conditionWatchStore = new ConditionWatchStore({
    paths,
    now: options.now,
    upgradeFollowUps: !!followUpStage,
  });
  let conditionWatchStoreOpened = false;
  const retentionStores = [
    chatSessionStore,
    nativeCronStore,
    nativeKanbanStore,
    inspirationStore,
    proactiveStore,
    hookStore,
    permissionEngine,
    runtimeSessionOwnershipStore,
    tokenUsageStore,
    sourceConversationStore,
    backgroundTaskStore,
  ];
  const agentArchiveRetention =
    typeof productStore.purgeArchivedProfile === "function" &&
    retentionStores.every((store) => typeof store.purgeProfile === "function")
      ? new AgentArchiveRetention({
          paths,
          productStore,
          now: options.now,
          ready: () =>
            ["starting", "started"].includes(lifecycleState) &&
            chatSessionStoreOpened &&
            transcriptStoreOpened &&
            nativeCronStoreOpened &&
            nativeKanbanStoreOpened &&
            inspirationStoreOpened &&
            proactiveStoreOpened &&
            domainAvailability.cron.available &&
            domainAvailability.kanban.available,
          async stopProfile(profile) {
            await shoggothMemory?.stopProfile(profile.id);
            proactiveStore.pauseProfile(profile.id);
            hookStore.pauseProfile(profile.id);
            for (const view of agentRuntimeProfileViews(productStore, profile.id)) {
              await runtimeManager.stop({
                runtime: view.runtime,
                runtimeProfileId: view.runtimeProfileId,
                runtimeAccountId: view.runtimeAccountId,
              });
            }
            await computerUseController?.closeForProfile(profile.id);
            await browserUseController.closeForProfile(profile.id);
          },
          listPublishedArtifacts() {
            // A custom artifact location is external to the App-owned cleanup scope.
            if (
              options.artifactRoot &&
              path.resolve(options.artifactRoot) !== path.join(paths.stateDir, "artifacts")
            )
              return [];
            return nativeKanbanStore.listCards().flatMap((card) =>
              nativeKanbanStore.listArtifacts(card.id).map((artifact) => ({
                profileId: card.profileId,
                storageKey: artifact.storageKey,
              })),
            );
          },
          purgeProfile(profile) {
            // Drop all cross-store references before the Product snapshot. Replays
            // are idempotent, and shared Inspiration notes/accounts remain intact.
            shoggothMemory?.cognition?.retireActor(profile.id);
            revokeConnectorProfileAccess(profile.id);
            nativeExtensions.revokeProfile(profile.id);
            learningStore.purgeProfile(profile.id);
            for (const store of retentionStores) store.purgeProfile(profile.id);
            if (conditionWatchStoreOpened) conditionWatchStore.purgeProfile(profile.id);
            productStore.purgeArchivedProfile(profile.id);
          },
          finalizePurge(profileId) {
            // Called after Product deletion and again for a journaled partial purge
            // whose Profile is missing on restart. The recall-policy installation
            // anchor lives outside the Profile directory and must be finalized
            // before retention drops its recovery journal.
            transcriptStore.forgetProfile(profileId);
            chatUiStore.forgetProfile(profileId);
            memoryStore.forgetProfile(profileId);
            memoryEngine.forgetProfile(profileId);
            memoryEngine.recallPolicy.forgetProfile(profileId);
            memoryProvenanceStore.forgetProfile(profileId);
            conversationRecallService.forgetProfile(profileId);
            nativeSkillStore.profileManifests?.delete(profileId);
            agentFileStore.forgetProfile(profileId);
            refreshAgentNameLinks();
            eventBuffer.append("agent.profile.changed", { profileId, backendId: "shoggoth" });
          },
        })
      : null;
  const agentLifecycleServiceController =
    options.agentLifecycleServiceController ||
    (lifecycleDependencies.every(
      ([value, methods]) => value && methods.every((method) => typeof value[method] === "function"),
    )
      ? createAgentLifecycleServiceController({
          resolveCreationModel: (choice) => profileServiceController.resolveCreationModel(choice),
          productStore,
          paths,
          isSensitiveValue,
          archiveRetention: agentArchiveRetention,
          hasPendingChatWork: (profileId) => {
            if (pendingCommandInbox.isLocked?.() === true || pendingCommandInbox.commitUncertain)
              return null;
            return (
              workRunCoordinator.hasPendingProfileSend?.(profileId) === true ||
              pendingCommandInbox.hasAcceptedChatForProfile(profileId)
            );
          },
          hasActiveExternalRuns: (profileId) =>
            automationWorkRunStore
              .listWorkRuns({ profileId })
              .some((run) => run.status === "queued" || ACTIVE_WORK_RUN_STATUSES.has(run.status)),
          builtinAgents: {
            state: builtinAgentState,
            installedAccountIds: installedBuiltinAccountIds,
            beforeCreate: beforeCreateBuiltinAgentProfile,
            // Also gives an Agent created since the Service started its default
            // conversation, on the runtime it now defaults to, before greeting it.
            async afterEnsure({ locale }) {
              await chatServiceController.ensureDefaultSessions();
              return greetNewAgents(locale);
            },
          },
          runtimeManager: {
            stop(binding) {
              if (typeof runtimeManager.stop !== "function") {
                throw serviceError("AGENT_SERVICE_CLOSED", "Runtime targeted stop is unavailable");
              }
              return runtimeManager.stop(binding);
            },
          },
          async initializeProfile(profile, definitions) {
            shoggothMemory?.resumeProfile(profile.id);
            nativeSkillStore.ensureProfile(profile.id);
            installAgentDocuments(profile, definitions);
            agentFileStore.ensureProfile(profile.id);
            if (
              typeof toolRegistry.toolsMarkdown === "function" &&
              typeof toolRegistry.revision === "string"
            ) {
              agentDefinitionStore.writeGeneratedView({
                profileId: profile.id,
                kind: "TOOLS",
                revision: toolRegistry.revision,
                content: toolRegistry.toolsMarkdown(),
              });
            }
            if (shoggothMemory) await shoggothMemory.ensureProfile(profile.id);
            else {
              memoryStore.ensureProfile(profile.id);
              memoryEngine.rebuildViews(profile.id);
            }
          },
          async activateProfile(profile) {
            if (proactiveStoreOpened) {
              const main = noticeDelivery.ensureMainSession(profile.id);
              if (main)
                transcriptStore.ensureSession({ profileId: profile.id, sessionId: main.id });
              proactiveStore.ensureHeartbeatMonitor(profile.id);
              proactiveScheduler.wake();
            }
            if (nativeKanbanStoreOpened && domainAvailability.kanban.available) {
              ensureAgentBoard(productStore, nativeKanbanStore, profile.id, {
                includeDisabled: true,
              });
            }
          },
          onProfileChanged: (payload) => {
            refreshAgentNameLinks();
            if (
              conditionWatchStoreOpened &&
              productStore.getAgentProfile(payload.profileId)?.enabled === false
            ) {
              try {
                conditionWatchStore.pauseProfile(payload.profileId);
                conditionWatchService.profilePaused(payload.profileId);
              } catch (error) {
                logConditionWatchError(error);
              }
            }
            eventBuffer.append("agent.profile.changed", {
              ...payload,
              backendId: payload.backendId,
            });
          },
          revokeSharedProfileAccess: (profileId) => {
            revokeConnectorProfileAccess(profileId);
          },
          now: options.now,
        })
      : unavailableAgentLifecycleServiceController);
  if (
    !agentLifecycleServiceController ||
    ["open", "close", "handle"].some(
      (method) => typeof agentLifecycleServiceController[method] !== "function",
    )
  ) {
    throw new TypeError("Agent Lifecycle Service Controller 必须提供 open/close/handle");
  }
  const MEMORY_CANDIDATE_BACKLOG_INTERVAL_MS = 5 * 60_000;
  const MEMORY_CONSOLIDATION_IDLE_MS = 60_000;
  const memoryConsolidationTimers = new Map();
  let memoryCandidateBacklogTimer = null;
  let prewarmMcpAuthTimer = null;
  let memorySemanticWarmTimer = null;
  let memoryCandidateAbortController = null;
  let memoryReviewService = null;
  const scheduleMemoryCandidateBacklog = (delayMs) => {
    if (
      lifecycleState !== "started" ||
      memoryCandidateBacklogTimer ||
      typeof memoryCandidateService?.processBacklog !== "function"
    )
      return;
    memoryCandidateBacklogTimer = setTimeout(() => {
      memoryCandidateBacklogTimer = null;
      if (lifecycleState !== "started" || !memoryCandidateAbortController) return;
      const controller = memoryCandidateAbortController;
      Promise.resolve(memoryCandidateService.processBacklog({ signal: controller.signal }))
        .then((result) => {
          if (result?.failed > 0) {
            console.error(
              "[agent-service] memory candidate backlog deferred:",
              JSON.stringify({ failed: result.failed, failures: result.failures }),
            );
          }
        })
        .catch((error) => {
          const code =
            typeof error?.code === "string" &&
            /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(error.code)
              ? error.code
              : "MEMORY_CANDIDATE_BACKLOG_FAILED";
          console.error(`[agent-service] memory candidate backlog failed: ${code}`);
        })
        .finally(() => {
          if (lifecycleState === "started" && memoryCandidateAbortController === controller) {
            scheduleMemoryCandidateBacklog(MEMORY_CANDIDATE_BACKLOG_INTERVAL_MS);
          }
        });
    }, delayMs);
    memoryCandidateBacklogTimer.unref?.();
  };
  // Grok's own memory is off for Shoggoth runs (GROK_MEMORY=0). What it already
  // kept for a Grok Agent is carried over once, like OpenClaw's memory import.
  const GROK_MEMORY_IMPORT_DELAY_MS = 60_000;
  let grokMemoryImportTimer = null;
  const scheduleGrokMemoryImport = () => {
    if (!shoggothMemory || options.grokMemoryImport === false || grokMemoryImportTimer) return;
    grokMemoryImportTimer = setTimeout(() => {
      grokMemoryImportTimer = null;
      if (lifecycleState !== "started") return;
      const grokHome = process.env.GROK_HOME || path.join(os.homedir(), ".grok");
      for (const profile of productStore.listAgentProfiles()) {
        let runtime;
        try {
          runtime = productStore.resolveAgentRuntimeProfile(profile.id).runtime;
        } catch {
          continue;
        }
        if (!profile.enabled || runtime !== "grok-build") continue;
        void importGrokMemory(shoggothMemory, profile.id, { grokHome }).catch((error) =>
          console.error(`[agent-service] Grok memory import skipped: ${error?.code || "UNKNOWN"}`),
        );
      }
    }, GROK_MEMORY_IMPORT_DELAY_MS);
    grokMemoryImportTimer.unref?.();
  };
  const CODEX_MEMORY_IMPORT_DELAY_MS = 60_000;
  const CODEX_MEMORY_IMPORT_RETRY_MS = 30 * 60_000;
  let codexMemoryImportTimer = null;
  let codexMemoryImportAbortController = null;
  const scheduleCodexMemoryImport = (delayMs) => {
    if (
      options.codexMemoryImport !== true ||
      lifecycleState !== "started" ||
      codexMemoryImportTimer
    )
      return;
    codexMemoryImportTimer = setTimeout(() => {
      codexMemoryImportTimer = null;
      const controller = codexMemoryImportAbortController;
      if (lifecycleState !== "started" || !controller) return;
      Promise.resolve(codexMemoryImportService.run({ signal: controller.signal })).then(
        (status) => {
          if (["failed", "abandoned"].includes(status?.state)) {
            console.error(`[agent-service] Codex memory import ${status.state}: ${status.reason}`);
          }
          // The ledger owns the two-attempt limit. This timer only reconciles
          // persisted Cron state and waits for readiness or the single retry.
          if (
            ["running", "deferred"].includes(status?.state) &&
            lifecycleState === "started" &&
            codexMemoryImportAbortController === controller
          ) {
            scheduleCodexMemoryImport(
              status.state === "running" ? 5000 : CODEX_MEMORY_IMPORT_RETRY_MS,
            );
          }
        },
        (error) => {
          console.error(`[agent-service] Codex memory import failed: ${error?.code || "UNKNOWN"}`);
        },
      );
    }, delayMs);
    codexMemoryImportTimer.unref?.();
  };
  const queueMemoryConsolidation = (run, payload) => {
    if (!["chat", "inspiration"].includes(run?.source) || payload?.status !== "completed") return;
    setImmediate(() => {
      // Content is curated through memory_save with authoritative provenance.
      // Terminal housekeeping only expires records; it must not re-extract a
      // forgotten item or interpret a quoted/negated 'remember' as consent.
      try {
        memoryEngine.consolidate(run.profileId);
      } catch {}
    });
  };
  function isGroupCronJob(jobId) {
    try {
      return nativeCronStore.isGroupBoundJob(jobId);
    } catch {
      return true;
    }
  }
  function isGroupCronSession(sessionKey) {
    const origin = chatSessionStore.getCronSessionOrigin(sessionKey);
    return Boolean(origin && isGroupCronJob(origin.cronJobId));
  }
  const cronRunSessionKey = (run) =>
    isGroupCronJob(run.sourceId) ? null : workRunCoordinator.getRunSessionKey(run);
  const synchronizedSessionKey = (run) =>
    run?.source === "inspiration"
      ? (inspirationStore.executionForRun(run.id)?.sessionKey ?? null)
      : run?.source === "watch"
        ? conditionWatchService.assertWorkRunCurrent(run).target.sessionKey
        : run?.source === "cron"
          ? cronRunSessionKey(run)
          : isNativeFederationChatRun(run)
            ? run.sourceId
            : null;
  const watchInteractions = new Map();
  const handleRunInteraction = (run, interaction) => {
    if (run?.source === "inspiration") inspirationService.onInteraction(run, interaction);
    if (isGroupChatRun(run))
      setImmediate(() => {
        try {
          groupChatDriver.onRunInteraction(run, interaction);
        } catch {}
      });
    if (
      interaction?.eventType === "approval" &&
      run?.source === "chat" &&
      isBackgroundTaskSession(run.sourceId)
    ) {
      try {
        eventBuffer.append("background.task.approvals.changed", { profileId: run.profileId });
      } catch {}
    }
    let sessionKey;
    if (run.source === "watch" && interaction.phase === "resolved") {
      sessionKey = watchInteractions.get(run.id);
      watchInteractions.delete(run.id);
    }
    try {
      sessionKey ??= synchronizedSessionKey(run);
    } catch {
      return;
    }
    if (!sessionKey) return;
    if (run.source === "watch" && interaction.phase === "requested")
      watchInteractions.set(run.id, sessionKey);
    try {
      eventBuffer.append("federation.chat.interaction", {
        ...(run.source === "watch" && { watchId: run.sourceId }),
        runId: run.id,
        profileId: run.profileId,
        sessionKey,
        interaction,
      });
    } catch (error) {
      if (
        error?.code === "EVENT_TOO_LARGE" &&
        interaction?.phase === "requested" &&
        interaction.eventType === "approval"
      ) {
        try {
          eventBuffer.append("federation.chat.interaction", {
            ...(run.source === "watch" && { watchId: run.sourceId }),
            runId: run.id,
            profileId: run.profileId,
            sessionKey,
            interaction: {
              phase: "requested",
              eventType: "approval",
              requestId: interaction.requestId,
              payload: {
                requestId: interaction.requestId,
                method: "redacted",
                kind: "permissions",
                reason: "审批详情无法安全完整显示，只能拒绝或取消",
                sessionApprovalAvailable: false,
                expiresAt: Number.isSafeInteger(interaction.payload?.expiresAt)
                  ? interaction.payload.expiresAt
                  : null,
                redacted: true,
              },
            },
          });
        } catch {
          // Even the bounded deny-only fallback is observer-only and must fail open.
        }
      }
      // UI 同步是旁路通知；持久化的交互请求不能被观察端故障反向改写。
    }
  };
  const publishFederationTerminal = (run, payload) => {
    if (run?.source === "watch") {
      watchInteractions.delete(run.id);
      return;
    }
    if (watchProtocol.isComposioWatchContinuationRun(run)) {
      // The authorization flow can resume while no chat client subscribes to
      // this run. Invalidate history without settling any newer user send.
      try {
        eventBuffer.append("chat.history.changed", {
          profileId: run.profileId,
          sessionKey: run.sourceId,
        });
      } catch {
        /* UI synchronization cannot invalidate a durable terminal. */
      }
      return;
    }
    const sessionKey = synchronizedSessionKey(run);
    if (!sessionKey) return;
    try {
      eventBuffer.append("federation.chat.terminal", {
        runId: run.id,
        profileId: run.profileId,
        sessionKey,
        status: payload?.status,
        result:
          payload?.cronOutput?.disposition === "silent" ? null : (payload?.resultSummary ?? null),
        ...(payload?.cronOutput ? { outputDisposition: payload.cronOutput.disposition } : {}),
        errorCode: payload?.errorCode ?? null,
        finishedAt: run.finishedAt ?? (options.now || Date.now)(),
      });
    } catch {
      // UI 同步是旁路通知；持久化终态的 WorkRun 不能被观察端故障反向改写。
    }
  };
  const handleRunTerminal = (run, payload) => {
    queueMemoryConsolidation(run, payload);
    if (shoggothMemory && run)
      void shoggothMemory.finishActiveMemoryRun(run, payload?.status ?? run.status).catch(() => {});
    if (
      !shoggothMemory &&
      payload?.status === "completed" &&
      ["chat", "inspiration"].includes(run?.source) &&
      !isNativeFederationChatRun(run)
    ) {
      // A completed direct user conversation triggers background consolidation
      // once the session has been idle, so a burst of turns costs one model call.
      setImmediate(() => {
        if (lifecycleState !== "started") return;
        const session = candidateSessionForCompletedRun(
          run,
          payload,
          chatSessionStore,
          inspirationStore,
        );
        if (!session) return;
        const key = `${run.profileId}\0${session.id}`;
        clearTimeout(memoryConsolidationTimers.get(key));
        const timer = setTimeout(() => {
          memoryConsolidationTimers.delete(key);
          if (lifecycleState !== "started") return;
          try {
            Promise.resolve(
              memoryCandidateService.processSession({
                profileId: run.profileId,
                sessionId: session.id,
                ...(memoryCandidateAbortController
                  ? { signal: memoryCandidateAbortController.signal }
                  : {}),
              }),
            ).catch(() => {});
          } catch {}
        }, options.memoryConsolidationIdleMs ?? MEMORY_CONSOLIDATION_IDLE_MS);
        timer.unref?.();
        memoryConsolidationTimers.set(key, timer);
      });
    }
    publishFederationTerminal(run, payload);
    if (run?.source === "cron" && run.status === "completed") {
      const generation = lifecycleGeneration;
      setImmediate(() => {
        if (isGroupCronDeliveryCurrent(generation)) groupCronDelivery.deliver(run);
      });
    }
    if (run?.source === "cron" && codexMemoryImportService?.isSystemJob(run.sourceId)) {
      if (codexMemoryImportTimer) clearTimeout(codexMemoryImportTimer);
      codexMemoryImportTimer = null;
      scheduleCodexMemoryImport(0);
    }
    if (run?.source === "inspiration") inspirationService.onRunTerminal(run);
    if (isGroupChatRun(run)) {
      const failure = runtimeFailureDetail(payload?.failure ?? null);
      const terminal = {
        ...run,
        status: payload?.status ?? run.status,
        errorCode: payload?.errorCode ?? run.errorCode ?? null,
        ...(failure ? { failure } : {}),
      };
      setImmediate(() => {
        try {
          groupChatDriver.onRunTerminal(terminal);
        } catch {}
      });
    }
    setImmediate(() => {
      try {
        Promise.resolve(browserUseController.closeForWorkRun(run.profileId, run.id)).catch(
          () => {},
        );
      } catch {}
      if (!computerUseController || typeof computerUseController.closeForWorkRun !== "function")
        return;
      try {
        Promise.resolve(computerUseController.closeForWorkRun(run.profileId, run.id)).catch(
          () => {},
        );
      } catch {}
    });
  };
  const runtimeSupportFacts = require("./runtime-support").createRuntimeSupportFacts({
    runtimeManager,
    runtimeAccountAdmission,
    now: options.now,
    contextIdentity: (binding, profile) => {
      const resolved = productStore.resolveAgentRuntimeProfile(profile.id, binding.id);
      return captureExecutionProviderRoute({
        productStore,
        secretStore,
        profile: resolved,
        modelRef: resolved.defaultModel,
      }).providerFence;
    },
    ...(options.runtimeSupportDiscover ? { discover: options.runtimeSupportDiscover } : {}),
  });
  const runtimeExtensionStatusController = createRuntimeExtensionStatusController({
    productStore,
    extensionCatalog,
    extensionRuntimeAdapters,
    runtimeManager,
  });
  const chatPreparation = new (require("./native-chat-preparation").NativeChatPreparation)({
    runtimeManager,
    now: options.now,
    telemetry: runtimeTelemetry,
    warmMemory: (profileId) => shoggothMemory?.scheduleIndexWarm(profileId),
    resolve: ({ profileId, sessionKey }) => {
      if (lifecycleState !== "started") return null;
      const session = chatSessionStore.getSession(sessionKey);
      if (
        !session ||
        (profileId && session.profileId !== profileId) ||
        !["draft", "ready"].includes(session.status)
      )
        return null;
      // The next send runs on a queued pick, so that is the Runtime to warm.
      const next = session.nextRuntimeSelection;
      const profile = productStore.resolveAgentRuntimeProfile(
        session.profileId,
        next?.bindingId ?? session.runtimeBindingId ?? undefined,
      );
      if (!profile.enabled) return null;
      const binding = runtimeBinding({
        runtime: profile.runtime,
        runtimeProfileId: profile.runtimeProfileId,
        runtimeAccountId: profile.runtimeAccountId,
      });
      const account = runtimeAccountAdmission.read(binding.runtimeAccountId);
      if (
        account.mutationActive ||
        account.backoffUntil > (options.now || Date.now)() ||
        runtimeLoginActive(binding.runtimeAccountId)
      )
        return null;
      const source = next ? next.modelProviderRef : session.modelProviderRef;
      const providerRef = source
        ? require("./codex-session-provider").resolveProviderSelection(
            productStore,
            profile,
            source,
          )
        : undefined;
      const route = captureExecutionProviderRoute({
        productStore,
        secretStore,
        profile,
        modelRef: (next ? next.model : session.modelOverride) ?? profile.defaultModel,
        providerRef,
      });
      const generation = lifecycleGeneration;
      const assertCurrent = () => {
        if (
          lifecycleState !== "started" ||
          lifecycleGeneration !== generation ||
          chatSessionStore.getSession(sessionKey)?.revision !== session.revision
        )
          throw serviceError("SESSION_BUSY", "Preparation expired");
        const current = runtimeAccountAdmission.read(binding.runtimeAccountId);
        if (
          current.mutationActive ||
          current.backoffUntil > (options.now || Date.now)() ||
          current.generation !== account.generation ||
          runtimeLoginActive(binding.runtimeAccountId)
        ) {
          throw serviceError("SESSION_BUSY", "Account changed");
        }
        assertExecutionProviderRouteCurrent(route, { productStore, secretStore });
      };
      const executionContract = Object.freeze({ ...route, ...binding, profileId: profile.id });
      return {
        profileId: profile.id,
        binding,
        assertCurrent,
        identity: [route, session.revision, account.generation],
        // Same pool key as the turn's acquisition, so the warmed host is the one it uses.
        options: {
          permissionPolicy: profile.permissionPolicy,
          executionContract,
          ...require("./codex-session-provider").codexHostAcquireOptions({
            productStore,
            temporarySecrets,
            contract: executionContract,
          }),
        },
      };
    },
  });
  const cronReportIndex = new (require("./cron-report-index").CronReportIndex)({
    paths,
    products: productStore,
    transcripts: transcriptStore,
    jobs: nativeCronStore,
    sessionForRun(run) {
      const key = workRunCoordinator.getRunSessionKey(run);
      return key ? (chatSessionStore.getSession(key)?.id ?? null) : null;
    },
    hasPublished: (input) => groupChatStore.hasPublishedCronReply(input),
  });
  const authorizePartialContinuation = (run) => {
    const profile = productStore.getAgentProfile(run.profileId);
    for (const name of ["conversation_search", "conversation_get"]) {
      permissionEngine.authorize({
        name,
        profileId: run.profileId,
        profile,
        run,
        workspace: run.workspace,
      });
    }
  };
  const validateTaskModel = (profileId, selection) =>
    sessionRuntimeController.validateCronModel(profileId, selection);
  const createDefaultWorkRunCoordinator = () =>
    createWorkRunCoordinator({
      deferredApprovalOptions:
        process.env.SHOGGOTH_PI_DEFER_WRITE === "1" ||
        process.env.SHOGGOTH_OPENCODE_DEFER_WRITE === "1"
          ? {
              paths,
              cryptoBroker: mcpCryptoBroker,
              pi: process.env.SHOGGOTH_PI_DEFER_WRITE === "1",
              opencode: process.env.SHOGGOTH_OPENCODE_DEFER_WRITE === "1",
            }
          : null,
      inspirationChatRecall,
      prepareChatRuntime: (input) => chatPreparation.prepare(input),
      chatPreparationConcurrency: options.chatPreparationConcurrency,
      temporarySecrets,
      chatPrivacyEnabled: chatPrivacy,
      ...(shoggothMemory
        ? { beforeMemoryCompaction: (input) => shoggothMemory.flushBeforeCompaction(input) }
        : {}),
      hookService,
      hookWorkspaceWriters,
      hostMemoryCommands: shoggothMemory
        ? new (require("./host-memory-commands").HostMemoryCommands)({
            memory: shoggothMemory,
            conversation: new ConversationMemoryService({
              memoryEngine,
              memoryStore,
              transcriptStore,
              chatSessionStore,
              getRunSessionKey: (run) => (run.source === "chat" ? run.sourceId : null),
              memoryProvenanceService,
            }),
          })
        : null,
      mcpConnectorController,
      dispatcher: workDispatcher,
      productStore,
      usageStore: tokenUsageStore,
      cronStore: nativeCronStore,
      cronReportIndex,
      chatSessionStore,
      getMediaStore: () => inspirationStore.media,
      transcriptStore,
      contextCompiler,
      authorizePartialContinuation,
      readPartialContinuation: (request) => {
        authorizePartialContinuation(request.run);
        return request.eventIds
          ? conversationRecallService.readContinuation(request)
          : conversationRecallService.findContinuation(request);
      },
      conversationCheckpointStore,
      isInternalChatSession: (sessionKey) => groupChatStore.isInternalSessionKey(sessionKey),
      isBackgroundTaskSession,
      inputReportMetadata: (run, requestId) =>
        backgroundTaskService?.inputReportMetadata?.(run, requestId),
      isMainChatSession: (profileId, key) => {
        const main = proactiveStore.getTarget(profileId);
        return main?.sessionKey === key && !main.deleted;
      },
      sourceConversationStore,
      queueClock: new (require("./runtime-telemetry").RuntimeQueueClock)({
        paths,
        now: options.now,
      }),
      telemetry: runtimeTelemetry,
      runtimeContextCache: new (require("./runtime-context-cache").RuntimeContextCache)({
        paths,
        now: options.now,
      }),
      readStoredGrokContext: grokBuildRuntimePool.readStoredContext?.bind(grokBuildRuntimePool),
      getRuntimeModelContextWindow: (session, profile) =>
        session.runtimeBindingId
          ? runtimeSupportFacts.contextWindow(
              productStore.getAgentRuntimeBinding(session.profileId, session.runtimeBindingId),
              profile,
              session.modelOverride ?? profile.defaultModel,
            )
          : null,
      getRuntimeModelContextLimits: (session, profile) =>
        session.runtimeBindingId
          ? runtimeSupportFacts.contextLimits(
              productStore.getAgentRuntimeBinding(session.profileId, session.runtimeBindingId),
              profile,
              session.modelOverride ?? profile.defaultModel,
            )
          : {},
      runExecutionStore,
      resolveMemoryTextRoute: require("./memory-text-route").createMemoryTextRouteResolver({
        productStore,
        chatSessionStore,
        getConfigProjection: () =>
          nativeMemoryConfig.initialized
            ? nativeMemoryConfig.read()
            : { revision: 0, config: options.memoryCoreConfig || {} },
        captureProviderRoute: (profile, model) =>
          captureExecutionProviderRoute({ productStore, secretStore, profile, modelRef: model }),
        assertProviderRoute: (route) =>
          assertExecutionProviderRouteCurrent(route, { productStore, secretStore }),
      }),
      captureExecutionProviderRoute: (profile, modelRef, providerRef) =>
        captureExecutionProviderRoute({
          productStore,
          secretStore,
          profile,
          modelRef,
          providerRef,
        }),
      readConversationThinkingDefault: profileServiceController?.readConversationThinkingDefault,
      assertExecutionProviderRouteCurrent: (contract) =>
        assertExecutionProviderRouteCurrent(contract, {
          productStore,
          secretStore,
        }),
      resolveRunSession: (run) => inspirationStore.executionForRun(run.id),
      assertProactiveRunCurrent: (run) => proactiveService.assertRunCurrent(run),
      proactiveModelUsage: (run, measured) => proactiveService.modelUsage(run, measured),
      productMcpApprovalPolicy,
      onRunInteraction: handleRunInteraction,
      onRunTerminal: handleRunTerminal,
      onSessionSend: (sessionKey) => {
        memoryReviewService?.cancelSession(sessionKey);
        try {
          shoggothMemory?.insights?.cancel(sessionKey);
        } catch {}
      },
      validateRunCompletion: (run, report) =>
        codexMemoryImportService?.completionError(run, report) ?? null,
      onTranscriptCommitted: (_event, run) => {
        conversationRecallService.scheduleWarm(run.profileId);
        if (["user", "assistant"].includes(_event?.kind))
          shoggothMemory?.scheduleIndexWarm(run.profileId);
      },
      verifyMemoryExtractionSource: ({ profileId, sessionId, events }) => {
        // Candidate prompts are frozen before a Runtime is acquired. A forget,
        // context exclusion or journal replacement during that wait must stop
        // the model call, not merely discard its eventual candidate output.
        try {
          return events.every(({ eventId, text }) => {
            const raw = transcriptStore.getEvent(profileId, sessionId, eventId);
            if (!raw || raw.kind !== "user" || !Number.isSafeInteger(raw.seq)) return false;
            const page = conversationRecallService.scanEligibleSession({
              profileId,
              sessionId,
              afterSeq: raw.seq - 1,
              limit: 1,
              completedOnly: true,
            });
            return page.events.some(
              (current) =>
                current.eventId === eventId &&
                current.seq === raw.seq &&
                current.kind === "user" &&
                current.text === text &&
                conversationRecallService.assertCandidateSourceCurrent(profileId, current),
            );
          });
        } catch {
          return false;
        }
      },
      onRuntimeContextChanged: (payload) => eventBuffer.append("runtime.context.updated", payload),
      runtimeSelectionPolicyStore,
      getCapabilityPolicyRevision: (profileId, source) => {
        const projection = permissionEngine.profileProjection(profileId, source);
        return crypto
          .createHash("sha256")
          .update(JSON.stringify([projection.registryRevision, projection.tools]))
          .digest("hex");
      },
      beforeSessionSend: async (input) => {
        input.assertCurrent?.();
        setChatSendDiagnosticPhase("desktop_preflight");
        const ownActive = workRunCoordinator
          .listSessionRuns(input.sessionKey)
          .some((run) =>
            ["starting", "running", "waiting_approval", "waiting_input"].includes(run.status),
          );
        if (!ownActive)
          await codexDesktopSessionController?.assertSendable(input.sessionKey, [], input.signal);
        input.assertCurrent?.();
        setChatSendDiagnosticPhase("runtime_selection");
        const selected = input.preserveRuntimeSelection
          ? undefined
          : await sessionRuntimeController.selectForSend(input);
        input.assertCurrent?.();
        void chatPreparation.prepare(input).catch(() => {});
        if (
          shoggothMemory &&
          !workRunCoordinator
            .listSessionRuns(input.sessionKey)
            .some((run) =>
              ["starting", "running", "waiting_approval", "waiting_input"].includes(run.status),
            )
        ) {
          const session = chatSessionStore.getSession(input.sessionKey);
          if (require("./historical-chat-session").isHistoricalChatSession(session)) {
            setChatSendDiagnosticPhase("memory_context");
            const context = workRunCoordinator.getRuntimeContext(session, {
              measurementOnly: true,
            });
            const budget = context?.budget;
            setChatSendDiagnosticPhase("memory_preflight");
            await shoggothMemory.observeBeforeSend({
              profileId: session.profileId,
              sessionId: session.id,
              prompt: input.prompt,
              contextUsage: context?.contextUsage,
              ...(budget && budget.source !== "fallback"
                ? { contextWindowTokens: budget.tokens }
                : {}),
            });
            input.assertCurrent?.();
          }
        }
        return selected;
      },
      durableChatAcceptance: options.durableChatAcceptance === true,
      acceptsChatReceipts: options.durableChatAcceptance !== false,
      onRuntimeMcpRequest: async (profileId, request, scope) =>
        cloneMcpToolResult(
          await mcpProductToolController.handle(
            request.name,
            request.arguments,
            Object.freeze({
              profileId,
              callId: request.callId,
              ...(request.confirmation === true ? { confirmation: true } : {}),
            }),
            scope,
          ),
        ),
      onConversationRenewed: (payload) => {
        sessionRuntimeController.auditPending();
        eventBuffer.append("runtime.context.updated", payload);
      },
      followDefaultSessionBinding: (sessionKey, runId) =>
        sessionRuntimeController.followDefault(sessionKey, runId),
      selectCronModel: (target, runId) => sessionRuntimeController.selectCronModel(target, runId),
      validateReviewModel: validateTaskModel,
      applyQueuedSessionSelection: (sessionKey, runId) =>
        sessionRuntimeController.selectForSend({
          sessionKey,
          excludingRunId: runId,
          operationId: `inspiration-select-${runId}`,
        }),
      inbox: pendingCommandInbox,
      runtimeManager,
      runtimeAccountAdmission,
      runtimeSessionOwnershipStore,
      getNativeRuntimeConfig,
      startupGate,
      now: options.now,
      randomUUID: options.randomUUID,
      assertSecretSafe,
      sanitizeSummary,
      // Persisted execution bindings belong to the default coordinator; custom
      // domain executors retain their own recovery ownership.
      assertWatchRunCurrent: (run) => conditionWatchService.assertWorkRunCurrent(run),
      recoverOrphanedDomainRuns: options.domainWorkRunExecutor === undefined,
    });
  const codexSchemaContract =
    options.codexSchemaContract ||
    new CodexSchemaContract({
      repoRoot: options.repoRoot || path.join(__dirname, "..", ".."),
    });
  let codexDesktopSessionController;
  const getRunUsage = (profileId, runId) => tokenUsageStore.list({ profileId, runId });
  const createDefaultChatServiceController = (coordinator) =>
    createChatServiceController({
      paths,
      productStore,
      chatSessionStore,
      transcriptStore,
      hasConfirmedFollowUp: (run) => conditionWatchService.confirmedActivation(run),
      hasConfirmedSchedule: (run, session) =>
        !groupChatStore.isInternalSessionKey(session.sessionKey) &&
        require("./task-outcomes").confirmedSchedule(run, session, {
          productStore,
          transcriptStore,
          cronStore: nativeCronStore,
        }),
      getReadableInstanceNonce: () =>
        lifecycleState === "started" &&
        !maintenanceQuiesced &&
        pendingCommandInbox.isLocked?.() === false &&
        !pendingCommandInbox.commitUncertain
          ? instanceNonce
          : null,
      coordinator,
      getRunUsage,
      getBackgroundReportPages: (session, event) =>
        backgroundTaskService?.reportPageParts?.(session, event),
      getGroupContinuation(session, answerEventId) {
        if (
          !["ready", "draft"].includes(session.status) ||
          groupChatStore.isInternalSessionKey(session.sessionKey)
        )
          return null;
        const { groupContinuationFromAnswer } = require("./continuation-interaction-evidence");
        const answer = transcriptStore.getEvent(session.profileId, session.id, answerEventId);
        const target = groupContinuationFromAnswer(answer);
        if (!target) return null;
        const run = workDispatcher.getRun(answer.runId);
        const prefix = "shoggoth:chat-send:";
        if (
          run?.status !== "completed" ||
          run.source !== "chat" ||
          run.profileId !== session.profileId ||
          run.sourceId !== session.sessionKey ||
          run.runtimeTurnRef !== null ||
          !run.idempotencyKey.startsWith(prefix)
        )
          return null;
        const operationId = run.idempotencyKey.slice(prefix.length);
        const user = transcriptStore.getEvent(
          session.profileId,
          session.id,
          transcriptEventId("chat-user", operationId),
        );
        if (
          user?.kind !== "user" ||
          user.runId !== run.id ||
          user.contextExcluded ||
          user.seq >= answer.seq ||
          user.content?.operationId !== operationId ||
          typeof user.content.text !== "string"
        )
          return null;
        try {
          const { groupContinuation } = contextCompiler.readPartialContinuation({
            run,
            profile: { id: session.profileId },
            transcriptSessionId: session.id,
            currentOperationId: operationId,
            query: user.content.text,
          });
          if (
            groupContinuation?.sourceEventId !== target.sourceEventId ||
            groupContinuation.groupId !== target.groupId ||
            groupContinuation.ownerScope !== target.ownerScope ||
            groupChatStore.groupLifecycle(target.groupId) !== "active"
          )
            return null;
          return target;
        } catch (error) {
          if (error?.code?.startsWith("CONTEXT_") || error?.code === "MCP_TOOL_FORBIDDEN")
            return null;
          throw error;
        }
      },
      discardCompanionImages: (key) => inspirationStore.media.discardCompanionImages(key),
      revokeSessionSecrets: async (session) => {
        const scope = { profileId: session.profileId, sessionId: session.sessionKey };
        for (const item of temporarySecrets.list(scope))
          await secretExecution.revokeReference(scope, item.reference);
      },
      memoryCommands: shoggothMemory?.activeMemoryCommands,
      getInspirationService: () => inspirationService,
      ensureMainSession: (profileId) => noticeDelivery.ensureMainSession(profileId),
      getProactiveSessionOrigin: (sessionKey) => proactiveStore.sessionOrigin(sessionKey),
      isInternalSession: (sessionKey) =>
        groupChatStore.isInternalSessionKey(sessionKey) || isBackgroundTaskSession(sessionKey),
      isGroupCronSession,
      onSessionCreated: (session) => {
        void shoggothMemory?.sessionCapture.onSessionCreated(session.profileId, session.id);
      },
      getCodexDesktopSessionOrigin: (sessionKey) =>
        codexDesktopSessionController?.origin(sessionKey),
      getCronJobName: (jobId) => nativeCronStore.getJob(jobId)?.name,
      runtimePool: runtimeManager,
      runtimeSessionOwnershipStore,
      schemaContract: codexSchemaContract,
      cursorSecret: options.chatCursorSecret || crypto.randomBytes(32),
      now: options.now,
      randomUUID: options.randomUUID,
      listProfileModels: (params) => profileServiceController.handle("profile.models.list", params),
      listBindingModels: (params) =>
        profileServiceController.handle("profile.binding.models.list", params),
      getRuntimeContext: (session, contextOptions) =>
        coordinator.getRuntimeContext?.(session, contextOptions),
      withRuntimeContextReadView: (profileId, sessions, read) =>
        coordinator.withRuntimeContextReadView
          ? coordinator.withRuntimeContextReadView(profileId, sessions, read)
          : read(),
    });
  let workRunCoordinator = options.workRunCoordinator || createDefaultWorkRunCoordinator();
  const designDashboard = dashboardDesign.createDesigner(productStore, () => workRunCoordinator);
  const webSettings = new WebSettings({ paths, secretStore });
  const webService =
    options.webService ||
    new WebService({
      settings: webSettings,
      onSearchFailure: (failure) => recordWebSearchFailure(paths, failure),
    });
  companionActions = require("./companion-direct").createDirect({
    secretMediaBinary,
    products: productStore,
    sessions: chatSessionStore,
    transcripts: transcriptStore,
    target: (profile, key) => workRunCoordinator.companionTarget(profile, key),
    config: browserConfigStore,
    memory: memoryEngine,
    permissions: permissionEngine,
    secrets: temporarySecrets,
    computer: computerUseController,
    system: systemHostController,
    webService,
  });
  const screenCompanion = companionProtocol.createScreenCompanion({
    products: productStore,
    actions: companionActions,
    sessions: chatSessionStore,
    transcripts: transcriptStore,
    getMediaStore: () => inspirationStore.media,
    getCoordinator: () => workRunCoordinator,
    media: secretMedia,
    secrets: temporarySecrets,
  });
  const pageController =
    options.pageController ||
    new PageController({
      storageDir: path.join(paths.stateDir, "pages"),
      resolvePageChat: (page) => backgroundTaskService?.resolvePageChat?.(page),
      sourceProvider: require("./page-source-reader").createPageSourceProvider({
        request: options.pageSourceRequest,
        connectors: nativeMcpStore,
        manager: nativeMcpClientManager,
        getProfile: (id) => productStore.getAgentProfile(id),
      }),
      workDispatcher,
      chatSessionStore,
      transcriptStore,
      coordinator: workRunCoordinator,
      now: options.now,
      randomUUID: options.randomUUID,
    });
  if (shoggothMemory) {
    shoggothMemory.sharing.onRevoked = (runId) => workRunCoordinator.stopBorrowedMemoryRun?.(runId);
    shoggothMemory.sharing.onBorrowed = (runId, refs) =>
      workRunCoordinator.recordBorrowedMemoryDependencies?.(runId, refs);
  }
  const conversationRecallService =
    options.conversationRecallService ||
    new ConversationRecallService({
      getWatchTarget: (run) => conditionWatchService.assertWorkRunCurrent(run).target,
      paths,
      transcriptStore,
      chatSessionStore,
      workDispatcher,
      memoryStore,
      verifyWatchPublication: (...args) =>
        conditionWatchService.verifyHistoricalPublication(...args),
      isPrivateSession: (key) => backgroundTaskStore.isSideChatSession(key),
      isProactiveRunCurrent: (run) => {
        try {
          const current = workDispatcher.getRun(run.id);
          if (
            current?.source !== "proactive" ||
            !["starting", "running"].includes(current.status) ||
            current.profileId !== run.profileId ||
            current.sourceId !== run.sourceId
          )
            return false;
          proactiveService.assertRunCurrent(current);
          return !!sourceConversationStore.get(current.id);
        } catch {
          return false;
        }
      },
      getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey(run),
      recallPolicy: memoryEngine.recallPolicy,
      semanticSearch: nativeMemorySemanticService,
      withBackgroundReadView: shoggothMemory
        ? (profileId, read) => shoggothMemory.withAsyncMemoryReadView(profileId, undefined, read)
        : null,
      getInspirationOrigin: (run) => inspirationStore.executionForRun(run.id),
    });
  learningSources = new LearningSources({
    products: productStore,
    sessions: chatSessionStore,
    transcripts: transcriptStore,
    recall: conversationRecallService,
    getCoordinator: () => workRunCoordinator,
    assertSessionCurrent: (profileId, sessionId) => {
      if (!shoggothMemory) learningProtocol.fail("LEARNING_UNAVAILABLE");
      return shoggothMemory.host(profileId).sessions.current(profileId, sessionId);
    },
  });
  const learningService = new LearningService({
    store: learningStore,
    sources: learningSources,
    products: productStore,
    dispatcher: workDispatcher,
    transcripts: transcriptStore,
    sessions: chatSessionStore,
    recall: conversationRecallService,
    getCoordinator: () => workRunCoordinator,
    // Unknown dependency ownership protects a Skill from automatic archival.
    hasDependencies: (skill) =>
      nativeCronStore.listJobs().some((job) => job.profileId === skill.profileId) ||
      inspirationStore.list().length > 0,
    notify: (notice) =>
      eventBuffer.append("learning.changed", {
        noticeId: notice.id,
        profileId: notice.profileId,
        change: notice.state || notice.action,
        attention: notice.actor !== "user",
      }),
    now: options.now,
    onError: (error) =>
      console.error(`[agent-service] learning unavailable: ${error?.code || "UNKNOWN"}`),
  });
  if (shoggothMemory)
    shoggothMemory.onLearningSourcesChanged = (profileId) => {
      if (learningStore.db) learningService.reconcileSources(profileId);
    };
  // Group-chat member sessions are not direct conversations for memory capture.
  if (shoggothMemory)
    shoggothMemory.sessionCapture.isInternalSession = (sessionKey) =>
      groupChatStore.isInternalSessionKey(sessionKey) || isBackgroundTaskSession(sessionKey);
  if (!memoryCandidateService && shoggothMemory) {
    memoryCandidateService = {
      list: ({ profileId }) => ({
        revision: memoryStore.getRevision(profileId),
        items: [],
        usage: { day: null, calls: 0, inputTokens: 0, outputTokens: 0 },
        hasMore: false,
        nextCursor: null,
        owner: "shoggoth-memory-core",
        archive: shoggothMemory.migration.locations(profileId).directory,
      }),
      ...Object.fromEntries(
        ["accept", "acceptMany", "reject"].map((name) => [
          name,
          () => {
            throw serviceError(
              "MEMORY_CANDIDATE_ARCHIVED",
              "旧候选审核已归档；新记忆由 OpenClaw Dreaming 管理",
            );
          },
        ]),
      ),
      excludeSession: ({ profileId, sessionId }) =>
        shoggothMemory.forgetSession(profileId, sessionId),
    };
  }
  // The memory core replaced the legacy candidate review; direct chats get one
  // background review per night, just before Dreaming (Hermes-style review).
  if (shoggothMemory) {
    memoryReviewService = new MemoryReviewService({
      memory: shoggothMemory,
      recall: conversationRecallService,
      transcripts: transcriptStore,
      sessions: chatSessionStore,
      provenance: memoryProvenanceService,
      generate: (input) => workRunCoordinator.generateMemoryReviewText(input),
      now: options.now,
      onError: (error) => {
        const code =
          typeof error?.code === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u.test(error.code)
            ? error.code
            : error?.name === "AbortError"
              ? "ABORTED"
              : "MEMORY_REVIEW_FAILED";
        // Cancellation, and memory set to local-only search, are expected outcomes.
        if (!["MODEL_ONLY_CANCELED", "ABORTED", "MEMORY_TEXT_MODEL_DISABLED"].includes(code)) {
          console.error(`[agent-service] memory review skipped: ${code}`);
        }
      },
    });
    const { MemoryInsights } = require("./shoggoth-memory/memory-insights.cjs");
    shoggothMemory.reviewBudget = (id) => workRunCoordinator.memoryReviewBudget(id);
    shoggothMemory.insights = new MemoryInsights(
      shoggothMemory,
      memoryReviewService,
      options.memoryConsolidationIdleMs,
      (profileId) =>
        workDispatcher
          .listRuns({ profileId })
          .some(
            (run) =>
              run.source === "chat" &&
              ["queued", "starting", "running", "waiting_approval", "waiting_input"].includes(
                run.status,
              ),
          ),
    );
    shoggothMemory.beforeNightlyDream = (profileId, { signal }) =>
      memoryReviewService.reviewProfile(profileId, { signal });
  }
  if (!memoryCandidateService) {
    memoryCandidateService = new MemoryCandidateService({
      candidateStore: memoryCandidateStore,
      memoryEngine,
      memoryStore,
      conversationRecallService,
      chatSessionStore,
      provenanceService: memoryProvenanceService,
      extractCandidates: (input) => workRunCoordinator.extractMemoryCandidatesModelOnly(input),
      isProfileEligible: (profileId) => productStore.getAgentProfile(profileId)?.enabled === true,
      getProfileGeneration: (profileId) =>
        productStore.getAgentProfile(profileId)?.updatedAt ?? null,
      now: options.now,
      autoConsolidate: true,
    });
  }
  shoggothMemory?.attach({
    conversationRecall: conversationRecallService,
    checkpointStore: conversationCheckpointStore,
    getConfigProjection: () =>
      nativeMemoryConfig.initialized
        ? nativeMemoryConfig.read()
        : { revision: 0, config: options.memoryCoreConfig || {} },
    resolveModelContext: (input) => {
      try {
        return workRunCoordinator.resolveMemoryModelContext(input, "memory_text");
      } catch (error) {
        // Local-only still permits the native eligibility/strong-trigger path.
        // Any deep recall reaches prepareModelContext and remains disabled.
        if (error?.code === "MEMORY_TEXT_MODEL_DISABLED") return null;
        throw error;
      }
    },
    prepareModelContext: (input) =>
      workRunCoordinator.prepareMemoryModelContext(input, "memory_text"),
    complete: (
      {
        profileId,
        prompt,
        model,
        modelSelection,
        execution,
        sessionKey,
        timeoutMs,
        signal,
        assertCurrent,
        onText,
      },
      purpose,
    ) => {
      const request = {
        profileId,
        prompt,
        operationId: `shoggoth-memory-${crypto.randomUUID()}`,
        maxOutputBytes: 64 * 1024,
        ...(model ? { model } : {}),
        ...(sessionKey ? { sessionKey } : {}),
        ...(modelSelection ? { modelSelection } : {}),
        ...(execution ? { execution } : {}),
        ...(onText ? { onText } : {}),
        timeoutMs: Math.min(timeoutMs || 600_000, 60 * 60_000),
        ...(signal ? { signal } : {}),
        ...(assertCurrent ? { assertCurrent } : {}),
      };
      return purpose === "memory_dreaming"
        ? workRunCoordinator.generateMemoryDreamingText(request)
        : workRunCoordinator.generateMemoryText(request);
    },
  });
  memoryEngine.recallPolicy?.setOnChange?.((profileId) => {
    nativeMemorySemanticService.invalidateProfile(profileId);
    conversationRecallService.refreshProfile(profileId);
    nativeMemorySemanticService.scheduleMemory(profileId);
    conversationRecallService.scheduleWarm(profileId);
  });
  const sessionRuntimeController =
    require("./session-runtime-controller").createSessionRuntimeController({
      productStore,
      secretStore,
      chatSessionStore,
      transcriptStore,
      getCoordinator: () => workRunCoordinator,
      facts: runtimeSupportFacts,
      policyStore: runtimeSelectionPolicyStore,
      getNativeRuntimeConfig,
      ensureTranscript: (session) =>
        chatServiceController.handle(
          "chat.history",
          { sessionKey: session.sessionKey, cursor: null, limit: 1 },
          null,
        ),
      listBindingModels: (params) =>
        profileServiceController.handle("profile.binding.models.list", params),
      readConfiguredModel: profileServiceController.readConfiguredModel,
      readChatGptModel: profileServiceController.readChatGptModel,
      onChanged: (payload) => eventBuffer.append("runtime.context.updated", payload),
      isRetiredRuntimeSession: (runtime, sessionId) =>
        runtimeManager.isRetiredSessionId?.(runtime, sessionId) === true,
    });
  let chatServiceController =
    options.chatServiceController || createDefaultChatServiceController(workRunCoordinator);
  const federationCoordinator =
    options.federationCoordinator ||
    new FederationCoordinator({
      productStore,
      federationClient: federationHostClient,
      getChatServiceController: () => chatServiceController,
      getWorkRunCoordinator: () => workRunCoordinator,
      handleSecret: options.federationHandleSecret,
      getHandleSecret: options.federationHandleSecret
        ? undefined
        : () =>
            crypto
              .createHash("sha256")
              .update("shoggoth-federation-task-handle-v1\0")
              .update(ensureFederationMcpCredential(paths).token)
              .digest(),
      now: options.now,
      randomUUID: options.randomUUID,
    });
  backgroundTaskService =
    options.backgroundTaskService ||
    new (require("./background-task-service").BackgroundTaskService)({
      sendSystemNotice: options.notificationSender,
      store: backgroundTaskStore,
      paths,
      productStore,
      chatSessionStore,
      transcriptStore,
      agentFileStore,
      groupChatStore,
      checkpointStore: conversationCheckpointStore,
      recallPolicy: memoryEngine.recallPolicy,
      projectMessage: chatPrivacy
        ? (session, text) =>
            require("../core/chat-secret-fallback").projectTextOrOriginal(
              temporarySecrets,
              { profileId: session.profileId, sessionId: session.sessionKey },
              text,
            )
        : undefined,
      getChatServiceController: () => chatServiceController,
      getWorkRunCoordinator: () => workRunCoordinator,
      workDispatcher,
      isInternalSession: (sessionKey) =>
        groupChatStore.isInternalSessionKey(sessionKey) || isGroupCronSession(sessionKey),
      isInspirationSession: (sessionKey) => !!inspirationStore.executionForSession(sessionKey),
      resolveWorkspace: (profile, taskId) => {
        const { agentWorkspaceRoot, backgroundTaskWorkspace } = require("./chat-workspace");
        const target = backgroundTaskWorkspace(agentWorkspaceRoot(paths, profile.id), taskId);
        ensurePrivateDirectoryTree(target, paths.trustedRoot);
        return target;
      },
      fileUrl: require("./agent-file-protocol").contentUrl,
      publish: (payload) => eventBuffer.append("background.task.changed", payload),
      ...(options.backgroundTaskRuntimes
        ? { runtimes: new Set(options.backgroundTaskRuntimes) }
        : {}),
      now: options.now,
    });
  const domainWorkRunExecutor =
    options.domainWorkRunExecutor ||
    new DomainWorkRunExecutor({
      getCoordinator: () => workRunCoordinator,
      recoverGroupCronPrompt: (payload) => groupCronDelivery.recoverPrompt(payload),
    });
  const inspirationService = new InspirationService({
    localAttachmentProjection: true,
    store: inspirationStore,
    productStore,
    chatSessionStore,
    transcriptStore,
    paths,
    applyModelSelection: (execution, runId) =>
      sessionRuntimeController.selectInspirationModel(execution, runId),
    dispatcher: workDispatcher,
    getCoordinator: () => workRunCoordinator,
    executor: domainWorkRunExecutor,
    now: options.now,
    externalExecutor: new ExternalInspirationExecutor({
      store: inspirationStore,
      client: federationHostClient,
      sanitizeSummary,
      now: options.now,
      prompt: (execution) => inspirationService.buildPrompt(execution, true),
    }),
  });
  const inspirationReminders = new InspirationReminderService({
    inspirationStore,
    inspirationService,
    proactiveStore,
    now: options.now,
  });
  const proactiveVerifier = new (require("./proactive-runtime-verifier").ProactiveRuntimeVerifier)({
    store: proactiveStore,
    productStore,
    codexAdapter: codexRuntimeAdapter,
    runtimeManager,
    now: options.now,
    getMainSession: (profileId) => {
      const target = proactiveStore.getTarget(profileId);
      return target?.sessionKey && !target.deleted
        ? chatSessionStore.getSession(target.sessionKey)
        : null;
    },
  });
  let proactiveCliFacts = { at: -Infinity, rows: [] };
  const proactiveProfileAvailable = (profile) => {
    if (options.proactiveProfileAvailable) return options.proactiveProfileAvailable(profile);
    if (!require("../runtime-availability").isRuntimeAvailable(profile.runtime)) return false;
    const now = (options.now || Date.now)();
    if (Math.abs(now - proactiveCliFacts.at) >= 30_000) {
      proactiveCliFacts = { at: now, rows: readCliAuth() };
    }
    return proactiveCliFacts.rows.some(
      (row) => row.runtimeAccountId === profile.runtimeAccountId && row.binaryPath !== null,
    );
  };
  const noticeDelivery = new NoticeDeliveryController({
    store: proactiveStore,
    productStore,
    chatSessionStore,
    transcriptStore,
    getRun: (runId) => workDispatcher.getRun(runId),
    resolveRunSession: (runId) => workRunCoordinator.getRunSessionKey(runId),
    resolveWorkspace: (profileId, sessionOperationId) =>
      resolveProfileWorkspace({
        paths,
        profile: productStore.getAgentProfile(profileId),
        requested: null,
        sessionOperationId,
        errorCode: "PROACTIVE_PROFILE_UNAVAILABLE",
      }),
    readConfig: () => browserConfigStore.read(),
    isFocused: async () => {
      try {
        return (await federationHostClient.request("notification.context", {})).focused;
      } catch {
        return false;
      }
    },
    sendSystemNotice: options.proactiveNotificationSender || options.notificationSender,
    validateNotice: (notice) => proactiveService.validateNotice(notice),
    onPublished: (notice) =>
      eventBuffer.append("proactive.notice.published", {
        noticeId: notice.id,
        profileId: notice.profileId,
        sessionKey: notice.sessionKey,
      }),
    now: options.now,
  });
  const dailyReviewDocuments = new DailyReviewDocumentStore({ paths, productStore });
  const proactiveService = new ProactiveService({
    store: proactiveStore,
    productStore,
    dispatcher: workDispatcher,
    sourceConversationStore,
    isContextCurrent: (run) => {
      const binding = sourceConversationStore.get(run.id);
      if (binding) {
        const target = proactiveStore.getTarget(run.profileId),
          session = chatSessionStore.getSession(binding.sessionKey);
        if (
          !session ||
          !["draft", "binding", "ready"].includes(session.status) ||
          session.profileId !== run.profileId ||
          session.workspace !== run.workspace ||
          target?.deleted ||
          target?.sessionKey !== binding.sessionKey
        )
          return false;
      }
      if (!run.contextSnapshotId) return true;
      try {
        const snapshot = contextSnapshotStore.get(run.profileId, run.contextSnapshotId);
        if (!snapshot) return false;
        const source = snapshot.report?.proactiveConversation;
        if (!source) return true;
        const target = proactiveStore.getTarget(run.profileId);
        return (
          !target?.deleted &&
          target?.sessionKey === source.sessionKey &&
          conversationRecallService.contextSourcesCurrent(run.profileId, source)
        );
      } catch {
        return false;
      }
    },
    heartbeatDocuments,
    dailyReviewDocuments,
    webService,
    executor: domainWorkRunExecutor,
    getCoordinator: () => workRunCoordinator,
    reminders: inspirationReminders,
    delivery: noticeDelivery,
    usageStore: tokenUsageStore,
    now: options.now,
    randomUUID: options.randomUUID,
    reviewTimeoutMs: options.proactiveReviewTimeoutMs,
    sparkNotesProfileId: options.autoSparkNotes === false ? null : DEFAULT_AGENT_PROFILE_ID,
    getCapability:
      options.proactiveRuntimeCapability || ((profile) => proactiveVerifier.capability(profile)),
    verifyCapability: (profileId) => proactiveVerifier.verify(profileId),
    getProfileAvailability: proactiveProfileAvailable,
  });
  const proactiveScheduler = new ProactiveScheduler({
    store: proactiveStore,
    service: proactiveService,
    now: options.now,
    setTimer: options.setProactiveTimer,
    clearTimer: options.clearProactiveTimer,
    onError: (error) => options.onProactiveError?.(error),
  });
  let groupAdapterChannel;
  const groupNativeToolExposure = new GroupNativeToolExposure({ now: options.now });
  const groupNativeToolPreparation =
    new (require("./group-native-tools-preparation").GroupNativeToolPreparation)({
      now: options.now,
    });
  const groupMemberDirectory = new GroupMemberDirectory({
    probeNative: (input) => groupNativeExecutor.probe?.(input),
    getGroupToolCapability: (member) => groupAdapterChannel?.capability(member) ?? null,
    groupToolsAvailable: (member) => groupAdapterChannel?.available(member) === true,
    store: groupChatStore,
    productStore,
    definitionStore: agentDefinitionStore,
    getFederationClient: () => federationHostClient,
    now: options.now,
    onChanged: (groupId) => {
      eventBuffer.append("group.changed", { groupId });
      groupChatDriver.wake(groupId);
    },
  });
  const groupExternalExecutor =
    options.groupChatExternalExecutor ||
    new GroupExternalExecutor({
      store: groupChatStore,
      getGroupToolCapability: (member) => groupAdapterChannel?.capability(member) ?? null,
      onChanged: (groupId) => {
        eventBuffer.append("group.changed", { groupId });
        groupChatDriver.wake(groupId);
      },
      getClient: () => federationHostClient,
      onTerminal: (opportunityId, outcome) =>
        groupChatDriver.onExternalTerminal(opportunityId, outcome),
      onInteraction: (opportunityId, attention) =>
        groupChatDriver.onExternalInteraction(opportunityId, attention),
      onResumed: (opportunityId) => groupChatDriver.onExternalResumed(opportunityId),
      onObservation: (opportunityId) => groupChatDriver.onExternalObservation(opportunityId),
      ...(options.groupChatExternalPollMs ? { pollMs: options.groupChatExternalPollMs } : {}),
      onError: () => {},
    });
  const groupNativeExecutor =
    options.groupChatExecutor ||
    new GroupNativeExecutor({
      listBindingModels: (params) =>
        profileServiceController.handle("profile.binding.models.list", params),
      resolveWorkspace: (profile) => resolveProfileWorkspace({ paths, profile, requested: null }),
      getGroupToolCapability:
        options.groupNativeToolCapability ||
        ((input) =>
          groupNativeToolPreparation.probe({
            ...input,
            issuer: runtimeMcpGateIssuer,
            factory: groupRuntimeMcpFactory,
            mcpHelperLaunch,
            exposure: groupNativeToolExposure,
          })),
      getChatServiceController: () => chatServiceController,
      getWorkRunCoordinator: () => workRunCoordinator,
      chatSessionStore,
      transcriptStore,
      now: options.now,
    });
  const groupDrafts = new GroupDraftTracker({
    store: groupChatStore,
    nativeExecutor: groupNativeExecutor,
    now: options.now,
    externalExecutor: groupExternalExecutor,
    onChanged: (groupId) => eventBuffer.append("group.changed", { groupId }),
    onActivity: (opportunityId, activity) => groupChatDriver.onActivity(opportunityId, activity),
    onObservation: (opportunityId, observation) =>
      groupChatDriver.onExecutionObservation(opportunityId, observation),
  });
  // 群消息的附件存在媒体库里（与私聊、灵感同一处）。外部成员没有原生附件通道，拿落盘文件的本机路径自己读。
  const groupAttachmentPath = (attachment) => {
    const file = require("./inspiration-media").attachmentDescriptor(attachment);
    const media = inspirationStore.media;
    return file.local ? media.localPath(file) : media.materialize(file);
  };
  // 成员随回复发送自己工作区里的文件：只认工作区内的普通文件，读进媒体库。
  const ingestGroupAttachment = async (rootRef, requested, key) => {
    const file = rootRef.external
      ? await groupExternalArtifacts.read(rootRef, requested)
      : groupArtifactFile(rootRef, requested);
    if (!file || file.content.length === 0) return null;
    const { uploadChatAttachments, mimeForFileName } = require("./chat-attachments");
    const fileName = path.basename(file.path ?? file.target);
    try {
      const [attachment] = await uploadChatAttachments(
        async (_method, params) => inspirationStore.media.write(params),
        [
          {
            fileName,
            mimeType: mimeForFileName(fileName),
            content: file.content.toString("base64"),
          },
        ],
        key,
      );
      return attachment;
    } catch {
      return null;
    }
  };
  const groupChatDriver = new GroupChatDriver({
    store: groupChatStore,
    externalExecutor: groupExternalExecutor,
    directory: groupMemberDirectory,
    drafts: groupDrafts,
    attachmentPath: groupAttachmentPath,
    ingestAttachment: ingestGroupAttachment,
    executor: groupNativeExecutor,
    onChanged: (groupId) => eventBuffer.append("group.changed", { groupId }),
    ...((options.groupChatFloorIdleMs ?? options.groupChatTurnTimeoutMs)
      ? { floorIdleMs: options.groupChatFloorIdleMs ?? options.groupChatTurnTimeoutMs }
      : {}),
    ...(options.groupChatReleaseAfterToolMs
      ? { releaseAfterToolMs: options.groupChatReleaseAfterToolMs }
      : {}),
    onError: (error) =>
      console.error(
        `[agent-service] group chat driver: ${error?.code || error?.message || "UNKNOWN"}`,
      ),
  });
  // 成员随回复发送的文件：只认这次运行所在工作区里的普通文件。原生成员是会话工作区；外部成员是
  // App 准备会话时报告的实际工作区（本机路径才能核验）。
  const groupExternalArtifacts = new (require("./group-external-artifacts").GroupExternalArtifacts)(
    { store: groupChatStore, getClient: () => federationHostClient },
  );
  const groupArtifactFile = ({ sessionKey = null, workspace = null }, requested) => {
    const base =
      workspace ?? (sessionKey ? chatSessionStore.getSession(sessionKey)?.workspace : null);
    if (typeof base !== "string" || !path.isAbsolute(base)) return null;
    try {
      const root = fs.realpathSync(base);
      const target = fs.realpathSync(path.resolve(root, requested));
      if (target !== root && !target.startsWith(`${root}${path.sep}`)) return null;
      const stat = fs.statSync(target);
      if (!stat.isFile() || stat.size > 64 * 1024 * 1024) return null;
      const content = fs.readFileSync(target);
      return {
        root,
        target,
        content,
        digest: crypto.createHash("sha256").update(content).digest("hex"),
      };
    } catch {
      return null;
    }
  };
  const groupChatService = new GroupChatService({
    store: groupChatStore,
    driver: groupChatDriver,
    nativeExecutor: groupNativeExecutor,
    directory: groupMemberDirectory,
    productStore,
    backgroundChats: backgroundTaskService,
    getFederationClient: () => federationHostClient,
    getMediaStore: () => inspirationStore.media,
    onChanged: (groupId) => eventBuffer.append("group.changed", { groupId }),
  });
  function logConditionWatchError(error) {
    const code = /^[A-Z0-9_]{1,80}$/u.test(error?.code ?? "") ? error.code : "UNKNOWN";
    console.error(`[agent-service] condition watch unavailable: ${code}`);
  }
  const composioWatch = new ComposioWatch({
    secretStore,
    now: options.now,
    fetchImpl: options.composioWatchFetch,
    openStream: options.composioWatchOpenStream,
    allowed: (profileId) =>
      nativeMcpStoreOpened &&
      nativeMcpStore
        .list()
        .servers.some(
          ({ id }) =>
            isComposioConnector(nativeMcpStore.getPrivate(id)) &&
            nativeMcpStore.isAvailable(id, profileId),
        ),
    allowPersonal: (profileId) => productStore.getAgentProfile(profileId)?.enabled === true,
    receive: (event) => conditionWatchService.acceptComposioEvent(event),
  });
  const streams = new ConnectorWatchStreams({
    paths,
    store: nativeMcpStore,
    manager: nativeMcpClientManager,
    lark: larkCliConnectorController,
  });
  const connectorWatch = new ConnectorEventWatch({
    secretStore,
    now: options.now,
    streamDriver: streams,
    fetchImpl: options.connectorWatchFetch,
    hasWatch: (triggerId) =>
      conditionWatchStore.eventWatches(triggerId).some((w) => w.state === "enabled"),
    receiveNativeGmailHint: (event) =>
      conditionWatchService.followUps.accept(event, "connector_event"),
    receivePullHint: (profileId, event) => conditionWatchService.acceptPullHint(profileId, event),
    candidates: (profileId) => {
      const available = nativeMcpStoreOpened
        ? nativeMcpStore
            .list()
            .servers.filter((s) => nativeMcpStore.isAvailable(s.id, profileId))
            .flatMap(matchingWatchProviders)
        : [];
      try {
        if (larkCliConnectorController.agentInstallation()) available.push("lark-cli");
      } catch {}
      return [...new Set(available)];
    },
    authority: (row) => {
      if (!nativeMcpStoreOpened || productStore.getAgentProfile(row.profileId)?.enabled !== true)
        return null;
      if (row.provider === "lark-cli") {
        try {
          if (row.serverId !== "shoggoth-lark-cli") return null;
          return watchProtocol.digest([
            row.serverId,
            larkCliConnectorController.agentInstallation().cliPath,
          ]);
        } catch {
          return null;
        }
      }
      if (!nativeMcpStore.isAvailable(row.serverId, row.profileId)) return null;
      const record = nativeMcpStore.getPrivate(row.serverId);
      if (row.provider === "filesystem") {
        if (
          record.transport?.kind !== "stdio-package" ||
          record.transport.identifier !== "@modelcontextprotocol/server-filesystem"
        )
          return null;
      } else if (["agently-mail", "obsidian"].includes(row.provider)) {
        const match = require("./official-skill-mcp-launch").matchOfficialSkillBridgeLaunch(
          record.transport.command,
          record.transport.args,
          { paths },
        );
        if (match?.provider !== row.provider) return null;
      } else if (
        row.provider !== "mcp-resource" &&
        !matchesConnector(row.provider, nativeMcpStore.get(row.serverId))
      )
        return null;
      return watchProtocol.digest([
        record.id,
        record.createdAt,
        record.source,
        record.transport,
        record.auth,
        record.secretRef,
      ]);
    },
    receive: (event) => conditionWatchService.acceptConnectorEvent("connector_event", event),
  });
  const followUpDelivery =
    options.followUpAcceptance?.bind(conditionWatchStore) ?? options.followUpDelivery;
  // The regular adapter has no authority until the desktop grants a specific
  // connection. A downgrade keeps receipt verification available.
  if (!followUpDelivery)
    composioWatch.sendGrants = new (require("./follow-up-send-grants").FollowUpSendGrants)(
      composioWatch,
    );
  const watchWorkRuns = new (require("./watch-work-run").WatchWorkRuns)({
    dispatcher: workDispatcher,
    getCoordinator: () => workRunCoordinator,
    executor: domainWorkRunExecutor,
    chatSessionStore,
    transcriptStore,
    agentFileStore,
    now: options.now,
    assertCurrent: (run) => conditionWatchService.assertWorkRunCurrent(run),
  });
  const conditionWatchService = new ConditionWatchService({
    watchWorkRuns,
    agentFileStore,
    getRunUsage,
    followUpStage,
    followUpSender: followUpDelivery
      ? composioWatch.createFollowUpSender({ ...followUpDelivery, readOnly: followUpStage !== "C" })
      : composioWatch.sendGrants.sender,
    draftCrypto: mcpCryptoBroker,
    privateSession: (key) =>
      backgroundTaskStore.isSideChatSession(key) ||
      isBackgroundTaskSession(key) ||
      isGroupCronSession(key),
    composio: composioWatch,
    connectors: connectorWatch,
    store: conditionWatchStore,
    products: productStore,
    sessions: chatSessionStore,
    transcripts: transcriptStore,
    groups: groupChatService,
    sanitize: sanitizeSummary,
    definitions: agentDefinitionStore,
    recallPolicy: memoryEngine.recallPolicy,
    projectText: (target, text) =>
      temporarySecrets.projectText(
        { profileId: target.profileId, sessionId: target.sessionKey || target.groupId },
        text,
      ),
    reviewBindings: (profileId) => workRunCoordinator.conditionWatchModelBindings(profileId),
    validateReviewModel: validateTaskModel,
    resolveReview: (profileId, choice, options) =>
      workRunCoordinator.resolveConditionWatchReview(profileId, choice, options),
    generateReview: (request) => workRunCoordinator.generateConditionWatchReviewText(request),
    runInvestigation: (request) => workRunCoordinator.runFollowUpInvestigation(request),
    getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey(run),
    protectedRoots: [
      paths.stateDir,
      paths.cacheDir,
      paths.profileDir,
      paths.runtimeDir,
      path.join(paths.homeDir, ".ssh"),
      path.join(paths.homeDir, ".codex"),
      path.join(paths.homeDir, ".claude"),
      path.join(paths.homeDir, ".pi"),
      path.join(paths.homeDir, ".hermes"),
      path.join(paths.homeDir, ".openclaw"),
      path.join(paths.homeDir, ".config"),
      path.join(paths.homeDir, ".gemini"),
      path.join(paths.homeDir, ".grok"),
      path.join(paths.homeDir, ".dsh"),
      path.join(paths.homeDir, ".local", "share", "opencode"),
      path.join(paths.homeDir, "Library"),
    ].map((root) => {
      try {
        return fs.realpathSync(root);
      } catch {
        return root;
      }
    }),
    managedWorkspaceRoot: paths.defaultWorkspaceDir,
    allowDirectory: (profile, session) =>
      typeof session.workspace === "string" &&
      session.workspace !== paths.homeDir &&
      ["workspace-write", "danger-full-access", "read-only"].includes(
        profile.permissionPolicy?.sandbox,
      ),
    onDirectPublished: (payload) => eventBuffer.append("proactive.notice.published", payload),
    sendSystemNotice: options.notificationSender,
    now: options.now,
    setTimer: options.setConditionWatchTimer,
    clearTimer: options.clearConditionWatchTimer,
    readProbe: options.conditionWatchReadProbe,
    onError: logConditionWatchError,
  });
  const composioPersonalSetup = new (require("./composio-watch-connect").ComposioWatchConnect)({
    watches: conditionWatchService,
    receiver: composioWatch,
    now: options.now,
    fetchImpl: options.composioWatchConnectFetch,
    runStatus: (runId) => workDispatcher.getRun(runId)?.status,
    resume: async ({ target, setupId, alias, toolkit }) => {
      conditionWatchService.refreshEventAccess();
      return workRunCoordinator.send(
        {
          ...watchProtocol.composioWatchContinuation(setupId, alias, toolkit),
          sessionKey: target.sessionKey,
        },
        { acceptanceOnly: true },
      );
    },
  });
  conditionWatchService.composioPersonalSetup = composioPersonalSetup;
  const groupCronDelivery = new (require("./group-cron-delivery").GroupCronDelivery)({
    cronStore: nativeCronStore,
    groupChat: groupChatService,
    dispatcher: workDispatcher,
    sessions: chatSessionStore,
    transcripts: transcriptStore,
    getCronOutput: (run, events) => workRunCoordinator.getCronOutput?.(run, events),
    onPublished: (run, committed) => cronReportIndex.record(run, committed),
    assertSecretSafe,
    onError: () => console.error("[agent-service] group Cron delivery deferred"),
  });
  const isGroupCronDeliveryCurrent = (generation) =>
    lifecycleGeneration === generation &&
    lifecycleState === "started" &&
    !maintenanceQuiesced &&
    domainAvailability.cron.available &&
    groupChatStoreOpened;
  groupAdapterChannel = new GroupAdapterChannel({
    paths,
    service: groupChatService,
    now: options.now,
  });
  const kanbanRunService =
    options.kanbanRunService ||
    new KanbanRunService({
      dispatcher: workDispatcher,
      kanbanStore: nativeKanbanStore,
      executor: domainWorkRunExecutor,
      resolveTargetState(profileId) {
        const profile = productStore.getAgentProfile(profileId);
        if (!profile) {
          throw serviceError("KANBAN_RUN_CORRUPT", "Kanban Card 绑定的 AgentProfile 不存在");
        }
        return profile.enabled &&
          require("../runtime-availability").isRuntimeAvailable(profile.runtime)
          ? "enabled"
          : "disabled";
      },
      resolveWorkspace(profileId, requested) {
        const profile = productStore.getAgentProfile(profileId);
        if (!profile) {
          throw serviceError("KANBAN_RUN_CORRUPT", "Kanban Card 绑定的 AgentProfile 不存在");
        }
        return resolveProfileWorkspace({
          paths,
          profile,
          requested,
          errorCode: "KANBAN_RUN_CORRUPT",
        });
      },
      now: options.now,
      randomUUID: options.randomUUID,
      onFatalError: (error) => reportDomainFatal("kanban", error),
    });
  const codexAutomationController =
    options.codexAutomationController ||
    new CodexAutomationController({
      productStore,
      resolver: runtimePool.runtimeAccountResolver,
      adapter: codexRuntimeAdapter,
      dispatcher: workDispatcher,
      coordinator: workRunCoordinator,
      paths,
      now: options.now,
      // Without the record, ownership is re-elected on every request instead.
      ownerState: {
        codexAutomationOwner: () =>
          builtinAgentState.opened ? builtinAgentState.codexAutomationOwner() : null,
        setCodexAutomationOwner: (profileId) => {
          if (builtinAgentState.opened) builtinAgentState.setCodexAutomationOwner(profileId);
        },
      },
    });
  codexDesktopSessionController =
    options.codexDesktopSessionController ||
    new CodexDesktopSessionController({
      automations: codexAutomationController,
      productStore,
      sessions: chatSessionStore,
      transcripts: transcriptStore,
      contextSnapshots: contextSnapshotStore,
      checkpoints: conversationCheckpointStore,
      ownership: runtimeSessionOwnershipStore,
      adapter: codexRuntimeAdapter,
      schemaContract: codexSchemaContract,
      cursorSecret: options.chatCursorSecret,
      databaseFactory: options.codexDesktopDatabaseFactory,
      now: options.now,
    });
  const nativeCronScheduler =
    options.nativeCronScheduler ||
    new NativeCronScheduler({
      ...(shoggothMemory ? { memoryMaintenance: shoggothMemory.maintenance } : {}),
      cronStore: nativeCronStore,
      dispatcher: workDispatcher,
      executor: domainWorkRunExecutor,
      now: options.now,
      monotonicNow: options.monotonicNow,
      setTimer: options.setCronTimer,
      clearTimer: options.clearCronTimer,
      randomUUID: options.randomUUID,
      isSystemCronJob: (jobId) => codexMemoryImportService?.isSystemJob(jobId) === true,
      resolveTargetState(profileId, job) {
        const profile = productStore.getAgentProfile(profileId);
        if (!profile) {
          throw serviceError("CRON_RUN_CORRUPT", "Cron Job 绑定的 AgentProfile 不存在");
        }
        if (!profile.enabled) return "disabled";
        const runtime = job?.modelSelection
          ? productStore.getAgentRuntimeBinding(profileId, job.modelSelection.bindingId)?.runtime
          : profile.runtime;
        if (runtime && !require("../runtime-availability").isRuntimeAvailable(runtime))
          return "disabled";
        if (job?.groupDelivery) {
          try {
            if (!groupChatStore.cronDeliveryGroup(job.groupDelivery, profileId)) return "disabled";
          } catch {
            return "disabled";
          }
        }
        return "enabled";
      },
      resolveWorkspace(profileId, requested) {
        const profile = productStore.getAgentProfile(profileId);
        if (!profile) {
          throw serviceError("CRON_RUN_CORRUPT", "Cron Job 绑定的 AgentProfile 不存在");
        }
        return resolveProfileWorkspace({
          paths,
          profile,
          requested,
          errorCode: "CRON_RUN_CORRUPT",
        });
      },
      onFatalError: (error) => reportDomainFatal("cron", error),
    });
  if (shoggothMemory)
    shoggothMemory.maintenance.onDreamScheduleChanged = () => {
      nativeCronScheduler.refreshMemoryTimer?.();
    };
  codexMemoryImportService = new CodexMemoryImportService({
    store: codexMemoryImportStore,
    profileId: DEFAULT_AGENT_PROFILE_ID,
    readRunReport: (run) => {
      const key = workRunCoordinator.getRunSessionKey(run);
      if (!key) return null;
      const session = chatSessionStore.getSession(key);
      if (!session || session.profileId !== run.profileId) return null;
      const answers = transcriptStore
        .listEvents(run.profileId, session.id)
        .filter(
          (event) =>
            event.runId === run.id &&
            event.kind === "assistant" &&
            event.content?.delivery !== "async" &&
            !event.contextExcluded &&
            typeof event.content?.text === "string",
        );
      const answer =
        answers.findLast((event) => event.content.phase === "final_answer") ||
        answers.findLast((event) => event.content.phase == null);
      if (!answer) return null;
      // Native display text is bounded. Its existing hash-checked transcript
      // content object carries the full answer; do not present a prefix as all.
      const full = transcriptStore.contextEvent(run.profileId, session.id, answer);
      if (full.content.contextComplete === false || answer.content.contextRef?.complete === false) {
        throw serviceError("MEMORY_IMPORT_REPORT_INCOMPLETE", "运行报告正文未完整保存");
      }
      return typeof full.content.text === "string" ? full.content.text : null;
    },
    cronStore: nativeCronStore,
    scheduler: nativeCronScheduler,
    dispatcher: workDispatcher,
    // Test injection is explicit; production resolves the OS account, never Runtime HOME.
    readSource: options.readCodexMemorySource || ((name) => readCodexMemorySource(name)),
    isProfileReady: (profileId) => {
      try {
        return productStore.resolveAgentRuntimeProfile(profileId)?.enabled === true;
      } catch {
        return false;
      }
    },
    now: options.now,
    randomUUID: options.randomUUID,
  });
  let defaultCoordinatorRetired = false;
  let defaultControllerRetired = false;
  let defaultDomainControllerRetired = false;
  let defaultMcpProductToolControllerRetired = false;
  let mcpSessionManager = null;
  let mcpAuthInitAttempt = null;
  let mcpAuthFailureGeneration = null;
  let mcpAuthStorageFailureCode = null;
  let mcpAuthMigration = null;
  let storeOpened = false;
  let tokenUsageStoreOpened = false;
  let secretStoreOpened = false;
  let mcpCryptoBrokerOpened = false;
  let runtimeMcpGateIssuerOpened = false;
  let providerRuntimeOpened = false;
  let providerServiceOpened = false;
  let accountAuthStateOpened = false;
  let accountAuthManagerOpened = false;
  let runtimeSessionOwnershipStoreOpened = false;
  let runtimeAccountServiceControllerOpened = false;
  let profileServiceControllerOpened = false;
  let agentLifecycleServiceControllerOpened = false;
  let chatSessionStoreOpened = false;
  let inspirationStoreOpened = false;
  let proactiveStoreOpened = false;
  let groupChatStoreOpened = false;
  let hookStoreOpened = false;
  let proactiveServiceOpened = false;
  let learningStoreOpened = false;
  let unsubscribeLearningUsage = null;
  let proactiveSchedulerOpened = false;
  let agentDefinitionStoreOpened = false;
  let transcriptStoreOpened = false;
  let chatUiStoreOpened = false;
  let memoryStoreOpened = false;
  let memoryEngineOpened = false;
  let memoryProvenanceStoreOpened = false;
  let permissionEngineOpened = false;
  let nativeSkillStoreOpened = false;
  let nativeMcpStoreOpened = false;
  let computerUseControllerOpened = false;
  let browserUseControllerOpened = false;
  let contextSnapshotStoreOpened = false;
  let conversationCheckpointStoreOpened = false;
  let pendingCommandInboxOpened = false;
  let chatServiceControllerOpened = false;
  let workRunCoordinatorOpened = false;
  let workRunCoordinatorReady = false;
  let pendingInboxRecoveryNeeded = false;
  let pendingInboxRecovery = null;
  let nativeKanbanStoreOpened = false;
  let kanbanRunServiceOpened = false;
  let nativeCronStoreOpened = false;
  let nativeCronSchedulerOpened = false;
  const domainAvailability = {
    kanban: { available: true, reason: null },
    cron: { available: true, reason: null },
  };
  const createDefaultNativeDomainServiceController = () => {
    const ownerToken = Object.freeze({});
    const controller = new NativeDomainServiceController({
      kanbanStore: nativeKanbanStore,
      kanbanRunService,
      cronStore: nativeCronStore,
      cronScheduler: nativeCronScheduler,
      validateCronModel: validateTaskModel,
      isSystemCronJob: (jobId) => codexMemoryImportService?.isSystemJob(jobId) === true,
      workDispatcher,
      usageStore: tokenUsageStore,
      federationClient: federationHostClient,
      getServiceStatus: async () => ({
        healthy: lifecycleState === "started",
        serviceVersion,
        startedAt,
        domainAvailability: domainAvailabilitySnapshot(),
        pendingCommandsLocked:
          typeof pendingCommandInbox.isLocked === "function"
            ? pendingCommandInbox.isLocked()
            : true,
        mcpCredentialsLocked: mcpSessionManager === null,
      }),
      getDomainAvailability: domainAvailabilitySnapshot,
      onFatalDomainError: (domain, error) => reportDomainFatal(domain, error, ownerToken),
      describeCronRun,
      getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey?.(run) ?? null,
      getCronOutput: (run) => workRunCoordinator.getCronOutput?.(run) ?? null,
      getCronReplyPreview: (run, key) => workRunCoordinator.getCronReplyPreview?.(run, key) ?? null,
      getCronGroupReply(input) {
        try {
          return groupChatStore.getPublishedCronReply(input);
        } catch {
          return null;
        }
      },
      getCronFailure(run, sessionKey) {
        try {
          const session = chatSessionStore.getSession(sessionKey);
          if (
            !session ||
            session.profileId !== run.profileId ||
            session.workspace !== run.workspace
          )
            return null;
          const event = transcriptStore.getEvent(
            run.profileId,
            session.id,
            transcriptEventId("chat-terminal", run.id, run.status),
          );
          if (
            event?.runId !== run.id ||
            event.kind !== "error" ||
            event.content?.transcriptType !== "terminal" ||
            event.content.status !== run.status ||
            event.content.errorCode !== run.errorCode
          )
            return null;
          return runtimeFailureDetail(event.content.failure);
        } catch {
          return null;
        } // Optional diagnostics cannot invalidate the run list.
      },
      cursorSecret: options.domainCursorSecret || crypto.randomBytes(32),
      now: options.now,
      randomUUID: options.randomUUID,
    });
    return { controller, ownerToken };
  };
  const initialDomainController = options.nativeDomainServiceController
    ? null
    : createDefaultNativeDomainServiceController();
  let nativeDomainServiceController =
    options.nativeDomainServiceController || initialDomainController.controller;
  let nativeDomainServiceControllerOwnerToken = initialDomainController?.ownerToken || null;
  let activeDomainControllerOwnerToken = null;
  if (
    !nativeDomainServiceController ||
    typeof nativeDomainServiceController.handle !== "function"
  ) {
    throw new TypeError("Native Domain Service Controller 必须提供 handle");
  }
  const workspaceExecutionService =
    options.workspaceExecutionService ||
    new (require("./workspace-execution").WorkspaceExecutionService)({
      cacheDir: path.join(paths.cacheDir, "workspace-execution"),
      paths,
      requestApproval: (input) => workRunCoordinator.requestWorkspaceApproval(input),
      pauseRuntimeTimeout: (input) => workRunCoordinator.pauseManagedWorkspaceTimeout(input),
    });
  const createDefaultMcpProductToolController = () => {
    const ownerToken = Object.freeze({});
    const requiredDependencies = [
      [
        productStore,
        [
          "getAgentProfile",
          "addRunNote",
          "lookupMcpToolCall",
          "beginMcpToolCall",
          "completeMcpToolCall",
        ],
      ],
      [nativeDomainServiceController, ["handle"]],
      [
        nativeKanbanStore,
        [
          "getBoard",
          "getCard",
          "listCardRunLinks",
          "getCardRunLinkByRunId",
          "addComment",
          "addArtifact",
          "listArtifacts",
        ],
      ],
      [kanbanRunService, ["requestCompletionFromAgent"]],
      [nativeCronStore, ["getJob"]],
      [workDispatcher, ["getRun"]],
      [workRunCoordinator, ["getRuntimeContextForSource"]],
      [tokenUsageStore, ["summarize"]],
      [federationHostClient, ["request"]],
      [federationCoordinator, ["list", "get", "run", "message", "taskGet", "cancel"]],
    ];
    // 旧有生命周期/故障注入测试会显式替换某个 domain dependency 的最小表面。
    // 该组合不能被 Product 工具误当成可用；固定 unavailable stub 让普通 Service
    // 仍可验证自身域，同时 MCP 调用严格 fail closed。正式默认依赖始终走完整 Controller。
    if (
      requiredDependencies.some(
        ([value, methods]) =>
          !value || methods.some((method) => typeof value[method] !== "function"),
      )
    ) {
      return {
        controller: Object.freeze({
          async handle() {
            throw serviceError(
              "MCP_TOOL_UNAVAILABLE",
              MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_UNAVAILABLE,
            );
          },
        }),
        ownerToken,
      };
    }
    const controller = new McpProductToolController({
      secretExecution,
      mcpTelemetry: require("../core/product-telemetry-mcp").createMcpTelemetryBridge(
        paths.userDataRoot,
        Date.now,
        () => {
          const { status, preferences } = browserConfigStore.getTelemetryPreferences();
          return status === "ok" && preferences.enabled && preferences.detailedEnabled;
        },
      ),
      getSecretScope: async (authority, scope) => {
        scope?.assertCurrent();
        if (authority.federationClient) {
          if (!scope?.mcpSubject?.profileId || !scope?.mcpIdentity?.sessionId)
            throw serviceError("SECRET_REFERENCE_FORBIDDEN", "凭据调用身份不可用");
          const identity = scope.mcpIdentity;
          const owner = await getMcpRequestOwner({
            backendId: identity.backendId,
            agentId: identity.agentId,
            sessionKey: identity.sessionId,
          });
          scope.assertCurrent();
          if (owner?.profileId !== scope.mcpSubject.profileId)
            throw serviceError("SECRET_REFERENCE_FORBIDDEN", "凭据调用身份不可用");
          return { profileId: owner.profileId, sessionId: owner.sessionKey };
        }
        const run = workDispatcher.getRun(scope?.runId);
        const sessionId = run && (workRunCoordinator.getRunSessionKey(run) || run.sourceId);
        if (!run || run.profileId !== authority.profileId || !sessionId)
          throw serviceError("SECRET_REFERENCE_FORBIDDEN", "凭据调用不属于当前会话");
        return { profileId: authority.profileId, sessionId };
      },
      workspaceExecutionService,
      getExecutionContract: (runId) => workRunCoordinator.runExecutionContracts.get(runId),
      onNativeGroupToolExposure: ({ profileId, runId, name }) => {
        const contract = workRunCoordinator.runExecutionContracts.get(runId);
        if (!contract || contract.profileId !== profileId) return;
        const { runtimeProfileId, runtimeAccountId } = contract;
        groupNativeToolExposure.recordInvocation(
          { runtimeProfileId, runtimeAccountId, runId, name },
          {
            authorize: () => {
              if (
                !workRunCoordinator.hasActiveRuntimeWork(runtimeProfileId, runtimeAccountId, runId)
              ) {
                throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
              }
            },
          },
        );
      },
      hookService,
      hookToolExecution,
      mcpConnectorController,
      larkCliConnectorController,
      requestGoogleWorkspaceApproval: (input) =>
        workRunCoordinator.requestToolApproval({
          ...input,
          packageName: "Google Workspace",
          purpose: "connector",
          reason: "Google Workspace 请求确认本次操作。",
        }),
      requestLarkWriteApproval: (input) =>
        workRunCoordinator.requestToolApproval({
          ...input,
          packageName: "飞书 / Lark",
          purpose: "connector",
        }),
      appleDeviceController,
      getAppleDeviceCaller: (authority, scope) => {
        scope.assertCurrent();
        if (authority.federationClient) {
          if (!scope.mcpIdentity || !scope.mcpSubject)
            throw serviceError("APPLE_DEVICE_IDENTITY_REQUIRED", "设备调用缺少可信会话");
          const identity = scope.mcpIdentity;
          return {
            profileId: scope.mcpSubject.profileId,
            identity: {
              backendId: identity.backendId,
              agentId: identity.agentId,
              sessionId: identity.sessionId,
              profileId: scope.mcpSubject.profileId,
              runId: scope.mcpSubject.runId,
              callId: authority.callId,
            },
          };
        }
        const run = workDispatcher.getRun(scope.runId),
          profile = productStore.getAgentProfile(authority.profileId);
        if (!run || run.profileId !== authority.profileId || !profile?.enabled)
          throw serviceError("APPLE_DEVICE_IDENTITY_REQUIRED", "设备调用所属执行已失效");
        const sessionId = workRunCoordinator.getRunSessionKey(run) || run.sourceId;
        return {
          profileId: authority.profileId,
          identity: {
            backendId: "shoggoth",
            agentId: profile.agentId || profile.id,
            sessionId,
            profileId: authority.profileId,
            runId: run.id,
            callId: authority.callId,
          },
        };
      },
      getMcpRequestOwner: async (authority, scope) => {
        if (authority.federationClient) {
          if (!scope?.mcpIdentity || !scope?.mcpSubject)
            throw serviceError(
              "MCP_REQUEST_ACCESS_DENIED",
              "Connection request has no trusted external owner",
            );
          const identity = scope.mcpIdentity;
          const owner = await getMcpRequestOwner({
            backendId: identity.backendId,
            agentId: identity.agentId,
            sessionKey: identity.sessionId,
          });
          if (owner.profileId !== scope.mcpSubject.profileId)
            throw serviceError("MCP_REQUEST_ACCESS_DENIED", "Connection request identity mismatch");
          return { ...owner, runId: scope.mcpSubject.runId };
        }
        const run = workDispatcher.getRun(scope?.runId);
        if (!run || run.profileId !== authority.profileId)
          throw serviceError(
            "MCP_REQUEST_ACCESS_DENIED",
            "Connection request owner is unavailable",
          );
        if (run.source !== "chat" || isGroupChatRun(run))
          throw serviceError(
            "MCP_REQUEST_PRIVATE_CHAT_REQUIRED",
            "请在私聊中完成连接器连接或凭据填写。",
          );
        const session = chatSessionStore.getSession(run.sourceId);
        return {
          ...getMcpRequestOwner({ agentId: authority.profileId, sessionKey: session?.sessionKey }),
          runId: run.id,
        };
      },
      resolveMcpSubject: (authority, scope) => {
        if (authority.federationClient) {
          if (!scope?.mcpSubject)
            throw serviceError(
              "MCP_CONNECTOR_ACCESS_DENIED",
              "A per-agent federation identity is required",
            );
          return scope.mcpSubject;
        }
        return { profileId: authority.profileId, runId: scope?.runId || null };
      },
      productStore,
      domainController: nativeDomainServiceController,
      listCronModels: (profileId, args) => sessionRuntimeController.listCronModels(profileId, args),
      agentLifecycleService: agentLifecycleServiceController,
      kanbanStore: nativeKanbanStore,
      kanbanRunService,
      cronStore: nativeCronStore,
      workDispatcher,
      getRuntimeContext: (profileId, selector) =>
        workRunCoordinator.getRuntimeContextForSource(
          profileId,
          selector.source,
          selector.sourceId,
          selector.runId,
        ),
      getProductHelpContext: (profileId, runId) =>
        runId ? workRunCoordinator.getProductHelpContext(profileId, runId) : null,
      usageStore: tokenUsageStore,
      federationClient: federationHostClient,
      federationCoordinator,
      backgroundTaskService,
      skillStore: runtimeSkillStore,
      nativeMcpStore,
      nativeMcpClientManager,
      conversationMemoryService: new ConversationMemoryService({
        conversationRecallService,
        memoryEngine,
        memoryStore,
        transcriptStore,
        chatSessionStore,
        memoryProvenanceService,
        semanticSearch: nativeMemorySemanticService,
        getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey(run),
        getInspirationOrigin: (run) => inspirationStore.executionForRun(run.id),
        isBackgroundTaskSession,
      }),
      conversationRecallService,
      getGroupChatService: () => groupChatService,
      conditionWatch: conditionWatchService,
      pageController,
      conversationDefinitionService: new ConversationDefinitionService({
        definitionStore: agentDefinitionStore,
        productStore,
        transcriptStore,
        chatSessionStore,
        memoryDefinitionLinks: memoryEngine.definitionLinks,
        heartbeatRules: {
          read: async (profileId) =>
            (await proactiveService.handle("proactive.document.get", { profileId })).document,
          write: async (profileId, content, expectedRevision) =>
            (
              await proactiveService.handle("proactive.document.set", {
                profileId,
                content,
                expectedRevision,
              })
            ).document,
        },
        dailyReviewRules: {
          read: async (profileId) =>
            (await proactiveService.handle("proactive.review-document.get", { profileId }))
              .document,
          write: async (profileId, content, expectedRevision) =>
            (
              await proactiveService.handle("proactive.review-document.set", {
                profileId,
                content,
                expectedRevision,
              })
            ).document,
        },
        ...(memoryEngine.owner === "shoggoth-memory-core"
          ? {
              memoryFiles: {
                read: (profileId, kind) => {
                  if (kind === "USER" && memoryEngine.cognition) {
                    throw serviceError(
                      "MEMORY_RESTRICTED",
                      "请用 memory_search 查询可见的共享资料，使用 memory_save 或 memory_forget 更正和撤回",
                    );
                  }
                  return memoryEngine.readCanonical(profileId, kind);
                },
                write: (input) => {
                  if (input.kind === "USER" && memoryEngine.cognition)
                    throw serviceError("MEMORY_RESTRICTED", "共享资料须逐条核验用户来源");
                  return memoryEngine.writeDocument(input);
                },
              },
            }
          : {}),
        agentLifecycleService: agentLifecycleServiceController,
        getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey(run),
        onProfileRenamed: (profileId) => {
          const profile = productStore.getAgentProfile(profileId);
          eventBuffer.append("agent.profile.renamed", { profileId, backendId: profile.backendId });
        },
      }),
      inspirationService,
      appStateService: new AppStateReadService({
        productStore,
        cronStore: nativeCronStore,
        inspirationStore,
        inspirationService,
        chatSessionStore,
        usageStore: tokenUsageStore,
        runtimeAccountController: runtimeAccountServiceController,
        nativeSkillStore,
        skillStore: runtimeSkillStore,
        nativeMcpStore,
        agentDefinitionStore,
        getConnectorStatus: () => ({
          state: nativeMcpStoreOpened ? "ready" : "unavailable",
          version: "mcp",
        }),
        getLarkConnector: () => larkCliConnectorController.agentConnector(),
        federationClient: federationHostClient,
        computerUseController,
        browserUseController,
        productToolCount: toolRegistry.mcpDefinitions().length,
        getSettings: () => browserConfigStore.read(),
        getServiceStatus: async () => ({
          healthy: lifecycleState === "started",
          serviceVersion,
          startedAt,
          domainAvailability: domainAvailabilitySnapshot(),
          pendingCommandsLocked:
            typeof pendingCommandInbox.isLocked === "function"
              ? pendingCommandInbox.isLocked()
              : true,
          mcpCredentialsLocked: mcpSessionManager === null,
        }),
        now: options.now,
      }),
      proactiveService,
      learningService,
      webService,
      webSettings,
      systemHostController,
      computerUseController,
      browserUseController,
      requestBrowserUserInput: async ({ run, scope, instructions, signal }) => {
        const result = await workRunCoordinator.requestProductUserInput({
          runId: run.id,
          profileId: run.profileId,
          signal,
          assertCurrent: scope.assertCurrent,
          params: {
            message: `请在当前 Chrome 窗口完成操作：${instructions}\n完成后选择“已完成操作”；账号密码、验证码只在浏览器内输入。`,
            requestedSchema: {
              type: "object",
              properties: {
                browser_user_action: {
                  type: "string",
                  title: "浏览器人工接管",
                  description: instructions,
                  enum: ["已完成操作", "取消并关闭"],
                  enumNames: ["已完成操作", "取消并关闭"],
                },
              },
              required: ["browser_user_action"],
            },
          },
        });
        return result?.action === "accept" && result.content?.browser_user_action === "已完成操作";
      },
      getServiceStatus: async () => ({
        healthy: lifecycleState === "started",
        serviceVersion,
        startedAt,
        domainAvailability: domainAvailabilitySnapshot(),
        pendingCommandsLocked:
          typeof pendingCommandInbox.isLocked === "function"
            ? pendingCommandInbox.isLocked()
            : true,
        mcpCredentialsLocked: mcpSessionManager === null,
      }),
      notificationSender:
        options.notificationSender ||
        (async () => {
          throw serviceError("NOTIFICATION_FAILED", MCP_TOOL_PUBLIC_MESSAGES.NOTIFICATION_FAILED);
        }),
      isSensitiveValue,
      onFatalError: (error) => reportMcpProductFatal(error, ownerToken),
      artifactRoot: options.artifactRoot || path.join(paths.stateDir, "artifacts"),
      agentFileStore,
      getRunSessionKey: (run) => workRunCoordinator.getRunSessionKey(run),
      toolRegistry,
      permissionEngine,
      fs: options.artifactFs,
      now: options.now,
      randomUUID: options.randomUUID,
    });
    return { controller, ownerToken };
  };
  const initialMcpProductToolController = options.mcpProductToolController
    ? null
    : createDefaultMcpProductToolController();
  let mcpProductToolController =
    options.mcpProductToolController || initialMcpProductToolController.controller;
  let mcpProductToolControllerOwnerToken = initialMcpProductToolController?.ownerToken || null;
  let activeMcpProductToolControllerOwnerToken = null;
  if (!mcpProductToolController || typeof mcpProductToolController.handle !== "function") {
    throw new TypeError("MCP Product Tool Controller 必须提供 handle");
  }
  const domainFatalReports = { kanban: null, cron: null };
  let mcpProductFatalReport = null;
  let startupFatal = null;
  const eventBuffer = options.eventBuffer || createEventBuffer(MAX_FRAME_BYTES);
  const sockets = new Set();
  const inFlightSockets = new Set();
  let maintenanceQuiesced = false;
  let recoveryDiagnosticWritten = false;
  const bridgeSockets = new Map();

  function coreRecoveryFailure() {
    // Hook snapshots are mandatory even when no rules are enabled. A closed,
    // unfenced or poisoned Store cannot keep advertising a healthy Service.
    let hookError = null;
    try {
      hookStore.ready();
    } catch (error) {
      hookError = error;
    }
    const failures = [
      [
        "product-store",
        productStore.commitUncertain,
        "STORE_COMMIT_UNCERTAIN",
        productStore.commitError,
      ],
      [
        "transcript-store",
        transcriptStore.poisonError,
        "TRANSCRIPT_COMMIT_UNCERTAIN",
        transcriptStore.poisonError,
      ],
      [
        "chat-session-store",
        chatSessionStore.commitUncertain,
        "CHAT_SESSION_COMMIT_UNCERTAIN",
        null,
      ],
      [
        "pending-command-inbox",
        pendingCommandInbox.commitUncertain,
        "PENDING_COMMAND_COMMIT_UNCERTAIN",
        null,
      ],
      ["hook-store", hookError, "HOOK_UNAVAILABLE", hookStore.poisonError || hookError],
      [
        "work-run-coordinator",
        workRunCoordinator.poisonError,
        "WORK_RUN_COORDINATOR_UNAVAILABLE",
        workRunCoordinator.poisonError,
      ],
    ];
    const failed = failures.find(([, failure]) => Boolean(failure));
    if (!failed) return null;
    const [component, , errorCode, error] = failed;
    // The triggering error's own closed code (no message or path). A poisoned
    // Coordinator is otherwise indistinguishable from a storage failure.
    const ownCode = probeDataProperty(error, "code");
    const poisonCode =
      ownCode.ok &&
      typeof ownCode.value === "string" &&
      /^[A-Z][A-Z0-9_]{0,95}$/u.test(ownCode.value)
        ? ownCode.value
        : null;
    let causeCode = null;
    let cause = error;
    for (let depth = 0; depth < 3 && cause; depth += 1) {
      const code = probeDataProperty(cause, "code");
      if (
        code.ok &&
        [
          "ENOSPC",
          "EDQUOT",
          "EIO",
          "EROFS",
          "SQLITE_FULL",
          "SQLITE_IOERR",
          "SQLITE_CORRUPT",
          "SQLITE_NOTADB",
        ].includes(code.value)
      ) {
        causeCode = code.value;
        break;
      }
      // Node's built-in SQLite reports ERR_SQLITE_ERROR with a numeric (possibly
      // extended) errcode. Keep the same closed diagnostic codes as better-sqlite3.
      const errcode = probeDataProperty(cause, "errcode");
      if (
        code.ok &&
        code.value === "ERR_SQLITE_ERROR" &&
        errcode.ok &&
        Number.isInteger(errcode.value)
      ) {
        causeCode =
          { 10: "SQLITE_IOERR", 11: "SQLITE_CORRUPT", 13: "SQLITE_FULL", 26: "SQLITE_NOTADB" }[
            errcode.value & 255
          ] || null;
        if (causeCode) break;
      }
      const next = probeDataProperty(cause, "cause");
      cause = next.ok ? next.value : null;
    }
    return { component, errorCode, causeCode, poisonCode };
  }

  function rejectCoreRecoveryRequest(socket, id, failure) {
    // Keep only the last failure, with closed codes and no paths, prompts or
    // credentials. A full disk may prevent recording; a later probe can retry.
    if (!recoveryDiagnosticWritten) {
      try {
        atomicWritePrivateFile(
          path.join(paths.runtimeDir, "service-recovery.json"),
          `${JSON.stringify({ version: 1, observedAt: Date.now(), ...failure })}\n`,
          { trustedRoot: paths.trustedRoot },
        );
        recoveryDiagnosticWritten = true;
      } catch {
        /* Diagnostic I/O must not hide the authoritative recovery gate. */
      }
    }
    writeResponse(socket, {
      id: id ?? null,
      ok: false,
      error: {
        code: "SERVICE_RECOVERY_REQUIRED",
        message: "Service 持久状态未验证，需要重新启动后核对",
        ...(["ENOSPC", "EDQUOT", "SQLITE_FULL"].includes(failure.causeCode)
          ? { systemIssue: "STORAGE_FULL" }
          : {}),
      },
    });
  }

  function mcpAuthGenerationIsActive(generation) {
    return (
      lifecycleGeneration === generation &&
      (lifecycleState === "started" || (lifecycleState === "starting" && mcpTransportReady)) &&
      mcpCryptoBrokerOpened
    );
  }

  async function closeUnpublishedMcpManager(manager) {
    if (!manager || typeof manager.close !== "function") return;
    try {
      await manager.close();
    } catch {
      /* 未发布对象只做 best-effort 销毁 */
    }
  }

  function ensureMcpSessionManager() {
    if (mcpSessionManager) return mcpSessionManager;
    const generation = lifecycleGeneration;
    if (!mcpAuthGenerationIsActive(generation)) {
      throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
    }
    // 一次 Keychain/safeStorage 失败后，本代保持 MCP locked。否则每个新的
    // challenge 都会再启动一次 Electron crypto worker，反复弹系统钥匙串窗口。
    // 用户解锁后通过重启 Service 进入新 generation，再允许一次受控重试。
    if (mcpAuthFailureGeneration === generation) {
      if (mcpAuthStorageFailureCode)
        throw serviceError(mcpAuthStorageFailureCode, mcpAuthStorageFailureCode.toLowerCase());
      throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
    }
    if (mcpAuthInitAttempt?.generation === generation) return mcpAuthInitAttempt.result;

    // safeStorage 属于 MCP 的可选凭据边界：放到请求期 singleflight，避免 Service
    // start/socket 健康依赖系统密钥库。Promise 形态也让测试与可替换实现具备超时边界。
    let resultSettled = false;
    let secretConsumed = false;
    const loadPromise = Promise.resolve().then(() => {
      if (!mcpAuthGenerationIsActive(generation)) {
        throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
      }
      return mcpCryptoBroker.loadOrCreateForService({ generation });
    });
    const guardedLoad = loadPromise.then((secret) => {
      // 超时/stop 后底层调用仍可能迟到；它不得发布 manager，明文也必须立即清零。
      if (resultSettled && !secretConsumed && Buffer.isBuffer(secret)) secret.fill(0);
      return secret;
    });
    let timeout = null;
    const deadline = new Promise((_, reject) => {
      timeout = setTimeout(() => {
        reject(serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable"));
      }, mcpAuthInitTimeoutMs);
    });
    const result = Promise.race([guardedLoad, deadline])
      .then(async (handshakeSecret) => {
        secretConsumed = true;
        let manager = null;
        try {
          if (
            !Buffer.isBuffer(handshakeSecret) ||
            handshakeSecret.length !== 32 ||
            !mcpAuthGenerationIsActive(generation)
          ) {
            throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
          }
          const factory =
            options.mcpSessionManagerFactory ||
            ((managerOptions) => new McpSessionManager(managerOptions));
          manager = factory({
            // Codex starts one helper per conversation. Tokens may coexist;
            // every native call still requires its exact one-use Run proof.
            concurrentHelperSessions: true,
            handshakeSecret,
            profileStore: productStore,
            protocolVersion: PROTOCOL_VERSION,
            now: options.now,
            randomBytes: options.mcpRandomBytes,
            challengeTtlMs: options.mcpChallengeTtlMs,
            sessionTtlMs: options.mcpSessionTtlMs,
            maxChallenges: options.mcpMaxChallenges,
            maxSessions: options.mcpMaxSessions,
          });
          if (
            !manager ||
            typeof manager.issueChallenge !== "function" ||
            typeof manager.exchangeChallenge !== "function" ||
            typeof manager.issueBridgeSession !== "function" ||
            typeof manager.authorizeSession !== "function" ||
            typeof manager.revokeSession !== "function" ||
            typeof manager.close !== "function"
          ) {
            throw serviceError("MCP_SESSION_MANAGER_INVALID", "mcp_session_manager_invalid");
          }
          if (!mcpAuthGenerationIsActive(generation)) {
            await closeUnpublishedMcpManager(manager);
            manager = null;
            throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
          }
          mcpSessionManager = manager;
          return manager;
        } catch (error) {
          if (manager && manager !== mcpSessionManager) await closeUnpublishedMcpManager(manager);
          throw error;
        } finally {
          if (Buffer.isBuffer(handshakeSecret)) handshakeSecret.fill(0);
        }
      })
      .catch((error) => {
        if (lifecycleGeneration === generation) {
          mcpAuthFailureGeneration = generation;
          mcpAuthStorageFailureCode = mcpAuthStorageFailure(error, { missingIsStorage: true });
        }
        throw error;
      })
      .finally(() => {
        resultSettled = true;
        if (timeout) clearTimeout(timeout);
      });
    const attempt = { generation, result };
    mcpAuthInitAttempt = attempt;
    void Promise.allSettled([loadPromise, result]).then(() => {
      if (mcpAuthInitAttempt === attempt) mcpAuthInitAttempt = null;
    });
    return result;
  }

  function writeResponse(socket, payload, close = true, maxFrameBytes = MAX_FRAME_BYTES) {
    if (socket.destroyed) return;
    let frame = `${JSON.stringify(payload)}\n`;
    if (Buffer.byteLength(frame) > maxFrameBytes) {
      const safeId = jsonlBytes(payload?.id) <= 256 ? (payload?.id ?? null) : null;
      frame = `${JSON.stringify({
        id: safeId,
        ok: false,
        error: { code: "RESPONSE_TOO_LARGE", message: "响应超过本地协议上限" },
      })}\n`;
      if (Buffer.byteLength(frame) > MAX_FRAME_BYTES) {
        socket.destroy();
        return;
      }
    }
    socket.write(frame, (error) => {
      if (error) {
        socket.destroy();
        return;
      }
      // A one-shot RPC has no further input authority once its reply drains.
      // Release both halves even if a Python peer is still waiting for EOF.
      if (close && !socket.destroyed) socket.end(() => socket.destroy());
    });
  }

  function errorResponse(socket, id, code, message, close = true) {
    writeResponse(socket, { id: id ?? null, ok: false, error: { code, message } }, close);
  }

  function handleInternalError(socket, request) {
    const rawId = request && typeof request === "object" ? request.id : null;
    const safeId =
      (typeof rawId === "string" && Buffer.byteLength(rawId) <= 256) ||
      (typeof rawId === "number" && Number.isFinite(rawId))
        ? rawId
        : null;
    try {
      // 内部异常只返回固定文案，既不泄漏 stack/message，也不让 rejection 逃到进程级。
      errorResponse(socket, safeId, "INTERNAL_ERROR", "Service 内部请求处理失败", true);
    } catch {
      socket.destroy();
    }
  }

  function domainAvailabilitySnapshot() {
    return Object.freeze({
      kanban: Object.freeze({ ...domainAvailability.kanban }),
      cron: Object.freeze({ ...domainAvailability.cron }),
    });
  }

  function latchStartupFatal(generation, error) {
    if (!startupFatal || startupFatal.generation !== generation) {
      startupFatal = { generation, error };
    }
    return startupFatal.error;
  }

  function reportDomainFatal(domain, error, controllerOwnerToken = null) {
    if (controllerOwnerToken !== null && controllerOwnerToken !== activeDomainControllerOwnerToken)
      return Promise.resolve();
    if (
      (domain !== "kanban" && domain !== "cron") ||
      (lifecycleState !== "starting" && lifecycleState !== "started")
    ) {
      return Promise.resolve();
    }
    domainAvailability[domain] = {
      available: false,
      reason: DOMAIN_RUNTIME_FATAL_REASON,
    };
    // startup 本身已有保留主错的 cleanup 边界；只有已发布的 generation 才走
    // runtime reporter，避免 open 失败与 stop 重入互相覆盖。
    const generation = lifecycleGeneration;
    if (lifecycleState !== "started") {
      latchStartupFatal(generation, error);
      return Promise.resolve();
    }
    if (domainFatalReports[domain]?.generation === generation) {
      return domainFatalReports[domain].promise;
    }
    // Controller fatal 可能由当前 IPC 请求触发；让本轮 JSONL 公共错误先完成 flush，
    // 下一轮再关闭对应领域的 scheduler/service/store，避免本轮正确的
    // commit-uncertain 被生命周期清理覆盖。核心 IPC、聊天与另一领域保持在线。
    const promise = new Promise((resolve) => setImmediate(resolve)).then(async () => {
      if (lifecycleState !== "started" || lifecycleGeneration !== generation) return;
      const cleanupError = await quarantineNativeDomain(domain);
      if (lifecycleState !== "started" || lifecycleGeneration !== generation) return;
      try {
        if (typeof options.onDomainRuntimeError === "function") {
          await options.onDomainRuntimeError(domain, error, cleanupError);
        } else {
          console.error(`[agent-service] ${domain} domain isolated: DOMAIN_RUNTIME_FATAL`);
        }
      } catch {
        console.error("[agent-service] domain runtime failure reporter failed");
      }
    });
    domainFatalReports[domain] = { generation, promise };
    void promise.catch(() => {});
    return promise;
  }

  async function quarantineNativeDomain(domain) {
    const errors = [];
    if (domain === "cron") {
      await cronReportIndex.close();
      if (nativeCronSchedulerOpened) {
        nativeCronSchedulerOpened = false;
        try {
          await nativeCronScheduler.close();
        } catch (error) {
          errors.push(error);
        }
      }
      if (nativeCronStoreOpened) {
        nativeCronStoreOpened = false;
        try {
          await nativeCronStore.close();
        } catch (error) {
          errors.push(error);
        }
      }
    } else {
      if (kanbanRunServiceOpened) {
        kanbanRunServiceOpened = false;
        try {
          await kanbanRunService.close();
        } catch (error) {
          errors.push(error);
        }
      }
      if (nativeKanbanStoreOpened) {
        nativeKanbanStoreOpened = false;
        try {
          await nativeKanbanStore.close();
        } catch (error) {
          errors.push(error);
        }
      }
    }
    if (errors.length === 0) return null;
    const cleanupError = new AggregateError(errors, "Native domain isolation cleanup failed");
    cleanupError.code = "DOMAIN_ISOLATION_CLEANUP_FAILED";
    return cleanupError;
  }

  function reportMcpProductFatal(error, controllerOwnerToken = null) {
    if (
      controllerOwnerToken !== null &&
      controllerOwnerToken !== activeMcpProductToolControllerOwnerToken
    ) {
      return Promise.resolve();
    }
    if (lifecycleState === "starting") {
      latchStartupFatal(lifecycleGeneration, error);
      return Promise.resolve();
    }
    if (lifecycleState !== "started") return Promise.resolve();
    const generation = lifecycleGeneration;
    if (mcpProductFatalReport?.generation === generation) {
      return mcpProductFatalReport.promise;
    }
    // Product Controller fatal 仅由本轮 MCP IPC 触发；下一轮再停止 Service，保证
    // commit-uncertain 的固定公开错误先完成 socket flush。
    const promise = new Promise((resolve) => setImmediate(resolve)).then(() => {
      if (lifecycleState !== "started" || lifecycleGeneration !== generation) return;
      return reportRuntimeServerError(error);
    });
    mcpProductFatalReport = { generation, promise };
    void promise.catch(() => {});
    return promise;
  }

  async function reportRuntimeServerError(error) {
    let cleanupError = null;
    try {
      await api.stop({ notify: false });
    } catch (failure) {
      cleanupError = failure;
    }
    try {
      if (typeof options.onRuntimeError === "function") {
        await options.onRuntimeError(error, cleanupError);
      } else {
        // Runtime errors can originate from EventEmitter boundaries. Never read
        // attacker-controlled accessors or forward a raw code/message to logs.
        console.error("[agent-service] runtime server failure: SERVER_ERROR");
      }
    } catch {
      console.error("[agent-service] runtime failure reporter failed");
    }
  }

  async function recoverUnlockedPendingCommands(generation) {
    if (
      lifecycleGeneration !== generation ||
      !workRunCoordinatorReady ||
      !["starting", "started"].includes(lifecycleState)
    )
      return;
    if (pendingInboxRecovery?.generation === generation) return pendingInboxRecovery.promise;
    pendingInboxRecoveryNeeded = false;
    const promise = (async () => {
      const recoveries = await workRunCoordinator.recover();
      const outcomes = await Promise.allSettled(recoveries);
      const failure = outcomes.find((outcome) => outcome.status === "rejected");
      if (failure) throw failure.reason;
    })();
    const record = { generation, promise };
    pendingInboxRecovery = record;
    try {
      await promise;
    } finally {
      if (pendingInboxRecovery === record) pendingInboxRecovery = null;
    }
  }

  function handlePendingCommandInboxUnlocked() {
    const generation = lifecycleGeneration;
    if (!["starting", "started"].includes(lifecycleState)) return;
    pendingInboxRecoveryNeeded = true;
    if (!workRunCoordinatorReady || lifecycleState === "starting") return;
    void recoverUnlockedPendingCommands(generation).catch((error) =>
      reportRuntimeServerError(error),
    );
  }

  async function reportStopFailure(error) {
    try {
      if (typeof options.onStopError === "function") await options.onStopError(error);
      else console.error(`[agent-service] stop failure: ${error?.code || "SERVICE_STOP_FAILED"}`);
    } catch {
      console.error("[agent-service] stop failure reporter failed");
    }
  }

  function handleMcpError(socket, id, error, method) {
    const codeProbe = probeDataProperty(error, "code");
    const rawCode =
      codeProbe.ok && codeProbe.found && typeof codeProbe.value === "string" ? codeProbe.value : "";
    if (
      [
        "mcp.auth.challenge",
        "mcp.auth.exchange",
        "mcp.federation.open",
        "mcp.runtime.bridge.open",
      ].includes(method)
    ) {
      const storageCode = mcpAuthStorageFailure(error, { missingIsStorage: true });
      if (storageCode) {
        errorResponse(socket, id, storageCode, storageCode.toLowerCase());
        return;
      }
    }
    if (
      [
        "credentials_locked",
        "MCP_AUTH_NOT_INITIALIZED",
        "MCP_CRYPTO_UNAVAILABLE",
        "SERVICE_UNAVAILABLE",
      ].includes(rawCode)
    ) {
      errorResponse(socket, id, "SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
      return;
    }
    const code = MCP_PUBLIC_ERROR_CODES.has(rawCode) ? rawCode : "MCP_AUTH_FAILED";
    const messages = {
      MCP_AUTH_BUSY: "mcp_auth_busy",
      MCP_AUTH_FAILED: "mcp_auth_failed",
      MCP_AUTH_REQUEST_INVALID: "mcp_auth_request_invalid",
      MCP_SESSION_INVALID: "mcp_session_invalid",
      PLUGIN_PLATFORM_RETIRED: "旧插件平台已退役，请在连接器中重新连接并授权账号",
      EXTERNAL_PLUGIN_LEASE_INVALID: "external_plugin_lease_invalid",
      EXTERNAL_PLUGIN_LEASE_BUSY: "external_plugin_lease_busy",
      EXTERNAL_PLUGIN_AUDIT_UNAVAILABLE: "external_plugin_audit_unavailable",
      EXTERNAL_PLUGIN_SELECTION_INVALID: "external_plugin_selection_invalid",
      EXTERNAL_PLUGIN_SELECTION_CONFLICT: "external_plugin_selection_conflict",
      EXTERNAL_PLUGIN_SELECTION_BUSY: "external_plugin_selection_busy",
      EXTERNAL_PLUGIN_SELECTION_UNAVAILABLE: "external_plugin_selection_unavailable",
      EXTERNAL_PLUGIN_SELECTION_STORE_INVALID: "external_plugin_selection_store_invalid",
      PLUGIN_SELECTION_INVALID: "plugin_selection_invalid",
      PLUGIN_SELECTION_STALE: "plugin_selection_stale",
      PLUGIN_SELECTION_UNAVAILABLE: "plugin_selection_unavailable",
      CAPABILITY_FORBIDDEN: "capability_forbidden",
      GRANT_REVOKED: "grant_revoked",
      TOOL_CONTRACT_CHANGED: "tool_contract_changed",
      CATALOG_REVISION_CHANGED: "catalog_revision_changed",
      CALL_ALREADY_RECORDED: "call_already_recorded",
      PLUGIN_RUNTIME_CAPACITY: "plugin_runtime_capacity",
      ...MCP_TOOL_PUBLIC_MESSAGES,
    };
    const message =
      messages[code] || (code.startsWith("HOOK_") ? code.toLowerCase() : "mcp_auth_failed");
    const argumentValidation = method === "mcp.tool.call" ? mcpArgumentValidation(error) : null;
    if (argumentValidation)
      writeResponse(socket, {
        id: id ?? null,
        ok: false,
        error: { code, message, argumentValidation },
      });
    else errorResponse(socket, id, code, message);
  }

  async function executeAuthorizedMcpRequest(
    method,
    params,
    executionRunId = null,
    interactionSignal = null,
  ) {
    const toolCall = method === "mcp.tool.call";
    const exposure = method === "mcp.group.exposure";
    const expectedFields = toolCall
      ? [
          "runtimeProfileId",
          "runtimeAccountId",
          "sessionToken",
          "callId",
          "name",
          "arguments",
          ...(Object.hasOwn(params, "confirmation") ? ["confirmation"] : []),
        ]
      : [
          "runtimeProfileId",
          "runtimeAccountId",
          "sessionToken",
          ...(exposure ? ["instanceId", "protocolVersion", "tools"] : []),
        ];
    if (
      !exactObject(params, expectedFields) ||
      !validRuntimeProfileId(params.runtimeProfileId) ||
      !validRuntimeAccountId(params.runtimeAccountId) ||
      (toolCall &&
        (!UUID_PATTERN.test(params.callId) ||
          !validBoundedString(params.name, 64) ||
          !params.arguments ||
          typeof params.arguments !== "object" ||
          Array.isArray(params.arguments) ||
          Object.getPrototypeOf(params.arguments) !== Object.prototype ||
          (Object.hasOwn(params, "confirmation") && params.confirmation !== true)))
    ) {
      if (toolCall) throw serviceError("MCP_AUTH_REQUEST_INVALID", "mcp_auth_request_invalid");
      throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
    }
    let authorized = federationMcpSessionManager.authorize({
      runtimeProfileId: params.runtimeProfileId,
      runtimeAccountId: params.runtimeAccountId,
      token: params.sessionToken,
    });
    if (!authorized) {
      const manager = await ensureMcpSessionManager();
      authorized = manager.authorizeSession({
        runtimeProfileId: params.runtimeProfileId,
        runtimeAccountId: params.runtimeAccountId,
        token: params.sessionToken,
      });
    }
    const profile = agentRuntimeProfileViews(productStore, authorized.profileId).find(
      (view) => view.runtimeProfileId === authorized.runtimeProfileId,
    );
    if (
      !profile ||
      profile.enabled !== true ||
      profile.runtimeProfileId !== authorized.runtimeProfileId ||
      profile.runtimeAccountId !== authorized.runtimeAccountId
    ) {
      throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
    }
    if (exposure) {
      if (authorized.federationClient)
        throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
      const manager = await ensureMcpSessionManager();
      const generation = lifecycleGeneration;
      const authorize = () => {
        if (manager !== mcpSessionManager || lifecycleGeneration !== generation)
          throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
        return manager.authorizeSession({
          runtimeProfileId: params.runtimeProfileId,
          runtimeAccountId: params.runtimeAccountId,
          token: params.sessionToken,
        });
      };
      return groupNativeToolExposure.record(params, { authorize, executionRunId });
    }
    if (!toolCall) return sanitizeMcpProfile(profile);
    let result;
    activeRuntimeRequests += 1;
    try {
      const invoke = (scope) =>
        mcpProductToolController.handle(
          params.name,
          params.arguments,
          Object.freeze({
            profileId: authorized.profileId,
            callId: params.callId,
            ...(params.confirmation === true ? { confirmation: true } : {}),
            ...(authorized.federationClient
              ? { federationClient: authorized.federationClient }
              : {}),
          }),
          interactionSignal && scope
            ? {
                ...scope,
                signal: scope.signal
                  ? AbortSignal.any([scope.signal, interactionSignal])
                  : interactionSignal,
                assertCurrent: () => {
                  scope.assertCurrent();
                  if (interactionSignal.aborted)
                    throw serviceError("HOST_CAPABILITY_REVOKED", "执行权限租约已失效");
                },
              }
            : scope,
        );
      const execute = () =>
        authorized.federationClient
          ? invoke(undefined)
          : executionRunId
            ? workRunCoordinator.invokeRuntimeCapability(
                {
                  runtimeProfileId: params.runtimeProfileId,
                  runtimeAccountId: params.runtimeAccountId,
                  runId: executionRunId,
                  kind: params.name === "artifact_publish" ? "artifact" : "mcp",
                },
                invoke,
              )
            : workRunCoordinator.invokeBoundRuntimeMcpCall(
                {
                  profileId: authorized.profileId,
                  runtimeProfileId: params.runtimeProfileId,
                  runtimeAccountId: params.runtimeAccountId,
                  callId: params.callId,
                  name: params.name,
                  arguments: params.arguments,
                  sessionToken: params.sessionToken,
                  confirmation: params.confirmation === true,
                },
                invoke,
              );
      result = cloneMcpToolResult(
        await (runtimeManager.withActivity ? runtimeManager.withActivity(execute) : execute()),
      );
    } finally {
      activeRuntimeRequests -= 1;
    }
    const worstFrame = `${JSON.stringify({
      id: "\0".repeat(256),
      ok: true,
      result,
    })}\n`;
    if (Buffer.byteLength(worstFrame, "utf8") > MAX_FRAME_BYTES) {
      throw serviceError(
        "MCP_TOOL_RESPONSE_TOO_LARGE",
        MCP_TOOL_PUBLIC_MESSAGES.MCP_TOOL_RESPONSE_TOO_LARGE,
      );
    }
    return result;
  }

  function ensureExternalMcpTools() {
    if (!mcpExternalToolService) {
      mcpExternalApprovalBroker = new McpExternalApprovalBroker({
        generation: lifecycleGeneration,
        assertSecretSafe: (value) => {
          if (secretStore.withPlaintextMatcher((matches) => matches(value)) !== false)
            throw serviceError("MCP_TOOL_SECRET_REJECTED", "MCP approval data contains secrets");
        },
      });
      mcpExternalToolService = new McpExternalToolService({
        paths,
        connector: mcpConnectorController,
        toolController: mcpProductToolController,
        approvalBroker: mcpExternalApprovalBroker,
        getPermissionProfile: () => productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID),
        getSubjects: connectorSubjects,
        getNativeSkillStore: () => nativeSkillStore,
        hookService,
        assertHostCurrent: () => {
          if (lifecycleState !== "started" || maintenanceQuiesced)
            throw serviceError("MCP_EXTERNAL_CALL_CANCELLED", "Service admission is closed");
        },
        assertSecretSafe: (value) => {
          if (secretStore.withPlaintextMatcher((matches) => matches(value)) !== false)
            throw serviceError("MCP_TOOL_SECRET_REJECTED", "MCP arguments contain a secret");
        },
      });
    }
    return mcpExternalToolService;
  }
  async function handleMcpRequest(socket, request) {
    const id = request.id;
    if (!exactObject(request, ["id", "version", "method", "params"])) {
      errorResponse(socket, id, "MCP_AUTH_REQUEST_INVALID", "mcp_auth_request_invalid");
      return;
    }
    let result;
    try {
      if (request.method === "mcp.runtime.gate.consume") {
        if (
          !exactObject(request.params, [
            "runtimeProfileId",
            "runtimeAccountId",
            "gatePath",
            "nonce",
            "parentPid",
          ])
        ) {
          throw serviceError("MCP_AUTH_REQUEST_INVALID", "mcp_auth_request_invalid");
        }
        const profiles = agentRuntimeProfileViews(productStore).filter(
          (profile) =>
            profile.enabled === true &&
            profile.runtimeProfileId === request.params.runtimeProfileId &&
            profile.runtimeAccountId === request.params.runtimeAccountId,
        );
        if (profiles.length !== 1) {
          throw serviceError("MCP_AUTH_FAILED", "mcp_auth_failed");
        }
        result = runtimeMcpGateIssuer.consume(request.params);
      } else if (request.method === "mcp.federation.open") {
        if (
          !exactObject(request.params, [
            "runtimeProfileId",
            "runtimeAccountId",
            "credentialToken",
            "client",
          ])
        ) {
          throw serviceError("MCP_AUTH_REQUEST_INVALID", "mcp_auth_request_invalid");
        }
        result = federationMcpSessionManager.issue(request.params);
      } else if (
        ["group.adapter.register", "group.adapter.unregister", "group.adapter.call"].includes(
          request.method,
        )
      ) {
        if (lifecycleState !== "started" || maintenanceQuiesced)
          throw serviceError("SERVICE_UNAVAILABLE", "群工具通道不可用");
        result = await groupAdapterChannel.handle(request.method, request.params);
      } else if (
        ["mcp.external.model.bind", "mcp.external.model.release"].includes(request.method)
      ) {
        result = await externalModelProjection.handle(request.method, request.params);
      } else if (["mcp.external.tool", "mcp.external.cancel"].includes(request.method)) {
        if (lifecycleState !== "started" || maintenanceQuiesced)
          throw serviceError("MCP_CONNECTORS_UNAVAILABLE", "MCP connector admission is closed");
        const controller = new AbortController();
        const onDisconnect = () => controller.abort();
        socket.once("end", onDisconnect);
        socket.once("close", onDisconnect);
        activeRuntimeRequests += 1;
        try {
          result = await ensureExternalMcpTools().handle(request.method, request.params, {
            signal: controller.signal,
          });
        } finally {
          activeRuntimeRequests -= 1;
          socket.off("end", onDisconnect);
          socket.off("close", onDisconnect);
        }
      } else if (request.method.startsWith("connector.external.")) {
        throw serviceError(
          "OPEN_CONNECTOR_RETIRED",
          "OpenConnector has been retired; use MCP connectors",
        );
      } else if (request.method.startsWith("plugin.external.")) {
        throw serviceError(
          "PLUGIN_PLATFORM_RETIRED",
          "旧插件平台已退役，请在连接器中重新连接并授权账号",
        );
      } else if (request.method === "mcp.auth.challenge") {
        const manager = await ensureMcpSessionManager();
        result = manager.issueChallenge(request.params);
      } else if (request.method === "mcp.auth.exchange") {
        const manager = await ensureMcpSessionManager();
        result = manager.exchangeChallenge(request.params);
      } else {
        if (request.method === "mcp.tool.call" && USER_WAIT_TOOL_NAMES.has(request.params?.name)) {
          const controller = new AbortController();
          const onDisconnect = () => controller.abort();
          socket.once("end", onDisconnect);
          socket.once("close", onDisconnect);
          if (socket.readableEnded || socket.destroyed) onDisconnect();
          try {
            result = await executeAuthorizedMcpRequest(
              request.method,
              request.params,
              null,
              controller.signal,
            );
          } finally {
            socket.off("end", onDisconnect);
            socket.off("close", onDisconnect);
          }
        } else result = await executeAuthorizedMcpRequest(request.method, request.params);
      }
    } catch (error) {
      handleMcpError(socket, id, error, request.method);
      return;
    }
    writeResponse(socket, { id, ok: true, result });
  }

  function writeMcpBridgeAck(socket) {
    const frame = `${JSON.stringify({ ok: true, result: { bridged: true } })}\n`;
    return new Promise((resolve, reject) => {
      if (socket.destroyed) {
        reject(serviceError("MCP_AUTH_FAILED", "mcp_auth_failed"));
        return;
      }
      try {
        socket.write(frame, (error) => {
          if (error || socket.destroyed) {
            reject(serviceError("MCP_AUTH_FAILED", "mcp_auth_failed"));
          } else {
            resolve();
          }
        });
      } catch {
        reject(serviceError("MCP_AUTH_FAILED", "mcp_auth_failed"));
      }
    });
  }

  async function openMcpRuntimeBridge(socket, request) {
    if (maintenanceQuiesced) throw serviceError("SERVICE_QUIESCED", "mcp_auth_unavailable");
    if (
      !exactObject(request, ["version", "method", "params"]) ||
      request.version !== PROTOCOL_VERSION ||
      request.method !== "mcp.runtime.bridge.open" ||
      !exactObject(request.params, [
        "runtimeProfileId",
        "runtimeAccountId",
        "gatePath",
        "nonce",
        "parentPid",
      ]) ||
      !validRuntimeProfileId(request.params.runtimeProfileId) ||
      !validRuntimeAccountId(request.params.runtimeAccountId)
    ) {
      throw serviceError("MCP_AUTH_REQUEST_INVALID", "mcp_auth_request_invalid");
    }
    if (!(lifecycleState === "started" || (lifecycleState === "starting" && mcpTransportReady))) {
      throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
    }

    const generation = lifecycleGeneration;
    const runtimeProfileId = request.params.runtimeProfileId;
    const runtimeAccountId = request.params.runtimeAccountId;
    const boundProfiles = agentRuntimeProfileViews(productStore).filter(
      (profile) =>
        profile.enabled === true &&
        profile.runtimeProfileId === runtimeProfileId &&
        profile.runtimeAccountId === runtimeAccountId,
    );
    if (boundProfiles.length !== 1) {
      throw serviceError("MCP_AUTH_FAILED", "mcp_auth_failed");
    }
    const gateAuthority = await runtimeMcpGateIssuer.consume(request.params);
    const manager = await ensureMcpSessionManager();
    if (!mcpAuthGenerationIsActive(generation) || manager !== mcpSessionManager) {
      throw serviceError("SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
    }

    let activeToken = null;
    let handler = null;
    let closed = false;
    const revokeActiveSession = () => {
      const tokenToRevoke = activeToken;
      activeToken = null;
      if (!tokenToRevoke) return;
      try {
        manager.revokeSession({ runtimeProfileId, runtimeAccountId, token: tokenToRevoke });
      } catch {
        /* manager close/revoke is best-effort during socket teardown */
      }
    };
    // Prompts this bridge asked the Coordinator to show; they end with the bridge.
    const promptControllers = new Set();
    const closeBridge = () => {
      if (closed) return;
      closed = true;
      bridgeSockets.delete(socket);
      for (const controller of promptControllers) controller.abort();
      promptControllers.clear();
      if (handler?.close) handler.close();
      revokeActiveSession();
    };
    const askBridgeUser = (method, params, requestOptions = {}) => {
      if (method !== "elicitation/create" || closed || socket.destroyed) {
        return Promise.reject(serviceError("MCP_SESSION_INVALID", "mcp_session_invalid"));
      }
      // Human input follows the bridge lifecycle, including explicit cancellation.
      const controller = new AbortController();
      promptControllers.add(controller);
      const timer =
        MCP_CLIENT_REQUEST_TIMEOUT_MS === null
          ? null
          : setTimeout(() => controller.abort(), MCP_CLIENT_REQUEST_TIMEOUT_MS);
      timer?.unref?.();
      return Promise.resolve()
        .then(() => {
          gateAuthority.assertExecutionCurrent?.();
          return workRunCoordinator.requestBridgeElicitation({
            runtimeProfileId,
            runtimeAccountId,
            runId: gateAuthority.executionRunId,
            params,
            signal: requestOptions.signal
              ? AbortSignal.any([controller.signal, requestOptions.signal])
              : controller.signal,
          });
        })
        .then((result) => {
          gateAuthority.assertExecutionCurrent?.();
          return result;
        })
        .finally(() => {
          clearTimeout(timer);
          promptControllers.delete(controller);
        });
    };

    try {
      const session = manager.issueBridgeSession({ runtimeProfileId, runtimeAccountId });
      activeToken = session.token;
      const refreshSession = async () => {
        const refreshedManager = await ensureMcpSessionManager();
        if (
          closed ||
          socket.destroyed ||
          lifecycleGeneration !== generation ||
          !mcpAuthGenerationIsActive(generation) ||
          refreshedManager !== manager
        ) {
          throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
        }
        const refreshed = manager.issueBridgeSession({ runtimeProfileId, runtimeAccountId });
        revokeActiveSession();
        activeToken = refreshed.token;
        return refreshed;
      };
      const requestBridgeService = async (_paths, serviceRequest, requestOptions = {}) => {
        if (
          maintenanceQuiesced ||
          closed ||
          socket.destroyed ||
          lifecycleGeneration !== generation ||
          !mcpAuthGenerationIsActive(generation) ||
          manager !== mcpSessionManager ||
          !exactObject(serviceRequest, ["version", "method", "params"]) ||
          serviceRequest.version !== PROTOCOL_VERSION ||
          !["mcp.profile.get", "mcp.tool.call", "mcp.group.exposure"].includes(
            serviceRequest.method,
          ) ||
          serviceRequest.params.runtimeProfileId !== runtimeProfileId ||
          serviceRequest.params.runtimeAccountId !== runtimeAccountId
        ) {
          throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
        }
        if (serviceRequest.method === "mcp.tool.call") gateAuthority.assertExecutionCurrent?.();
        if (requestOptions.signal?.aborted)
          throw serviceError("HOST_CAPABILITY_REVOKED", "执行权限租约已失效");
        if (
          serviceRequest.method === "mcp.tool.call" &&
          !workRunCoordinator.hasActiveRuntimeWork?.(
            runtimeProfileId,
            runtimeAccountId,
            gateAuthority.executionRunId,
          )
        ) {
          throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
        }
        if (
          serviceRequest.method === "mcp.tool.call" &&
          USER_WAIT_TOOL_NAMES.has(serviceRequest.params.name)
        ) {
          const controller = new AbortController();
          promptControllers.add(controller);
          try {
            const result = await executeAuthorizedMcpRequest(
              serviceRequest.method,
              serviceRequest.params,
              gateAuthority.executionRunId,
              requestOptions.signal
                ? AbortSignal.any([controller.signal, requestOptions.signal])
                : controller.signal,
            );
            gateAuthority.assertExecutionCurrent?.();
            return result;
          } finally {
            promptControllers.delete(controller);
          }
        }
        const result = await executeAuthorizedMcpRequest(
          serviceRequest.method,
          serviceRequest.params,
          gateAuthority.executionRunId,
          requestOptions.signal,
        );
        if (serviceRequest.method === "mcp.tool.call") gateAuthority.assertExecutionCurrent?.();
        return result;
      };
      handler = createMcpStdioHandler({
        reportGroupExposure: true,
        paths,
        runtimeProfileId,
        runtimeAccountId,
        toolExposure: gateAuthority.toolExposure,
        cardRun: Boolean(
          gateAuthority.executionRunId &&
            workDispatcher.getRun(gateAuthority.executionRunId)?.source === "kanban",
        ),
        sessionToken: session.token,
        sessionExpiresAt: session.expiresAt,
        serviceVersion,
        requestService: requestBridgeService,
        refreshSession,
        ...(gateAuthority.executionRunId ? { interactionClient: askBridgeUser } : {}),
        now: options.now,
        randomUUID: options.randomUUID,
      });
      bridgeSockets.set(socket, { close: closeBridge });
      sockets.delete(socket);
      // This server allows half-open sockets so ordinary RPC replies can drain.
      // A bridge EOF also ends its input/approval authority: waiting for close
      // would deadlock while runMcpStdioSession drains the abandoned prompt.
      socket.once("end", closeBridge);
      socket.once("close", closeBridge);
      await writeMcpBridgeAck(socket);
      if (closed || socket.destroyed || lifecycleGeneration !== generation) {
        throw serviceError("MCP_SESSION_INVALID", "mcp_session_invalid");
      }
      const sessionRun = runMcpStdioSession({ input: socket, output: socket, handler });
      socket.resume();
      void sessionRun
        .then(
          () => {
            if (!socket.destroyed) socket.end();
          },
          () => {
            if (!socket.destroyed) socket.destroy();
          },
        )
        .finally(closeBridge);
    } catch (error) {
      closeBridge();
      throw error;
    }
  }

  async function handleRequest(socket, request) {
    const id = request && typeof request === "object" ? request.id : null;
    if (!request || typeof request !== "object" || Array.isArray(request)) {
      errorResponse(socket, id, "INVALID_REQUEST", "请求必须是 JSON 对象");
      return;
    }
    stallMonitor.noteMethod(request.method);
    const isMcpRequest = MCP_SERVICE_METHODS.has(request.method);
    if (
      maintenanceQuiesced &&
      !["service.hello", "service.status", "service.stopImpact", "service.stop"].includes(
        request.method,
      )
    ) {
      errorResponse(socket, id, "SERVICE_QUIESCED", "Service 已暂停接收任务，等待重新启动");
      return;
    }
    // Startup 期提前 bind 仅供 Runtime MCP helper 完成 one-shot gate + HMAC。
    // 普通客户端即使读到了本代 token，也必须等所有恢复入口完成后才能观察 Service。
    if (!isMcpRequest && lifecycleState !== "started") {
      errorResponse(socket, id, "SERVICE_UNAVAILABLE", "Service 尚未就绪");
      return;
    }
    if (request.version !== PROTOCOL_VERSION) {
      errorResponse(socket, id, "PROTOCOL_VERSION_MISMATCH", "协议版本不匹配");
      return;
    }
    if (isMcpRequest) {
      if (!(lifecycleState === "started" || (lifecycleState === "starting" && mcpTransportReady))) {
        errorResponse(socket, id, "SERVICE_UNAVAILABLE", "mcp_auth_unavailable");
        return;
      }
      const failure = lifecycleState === "started" ? coreRecoveryFailure() : null;
      if (failure) {
        rejectCoreRecoveryRequest(socket, id, failure);
        return;
      }
      await handleMcpRequest(socket, request);
      return;
    }
    if (!tokensEqual(request.token, token)) {
      errorResponse(socket, id, "AUTH_FAILED", "本地认证失败");
      return;
    }

    // A responsive process is not healthy when shared durable state is poisoned.
    // Keep stop/impact and protocol identity available, but never admit another action
    // or report healthy until a cold reopen has replayed the uncertain records.
    const recoveryFailure = coreRecoveryFailure();
    if (
      recoveryFailure &&
      !["service.hello", "service.stopImpact", "service.stop"].includes(request.method)
    ) {
      rejectCoreRecoveryRequest(socket, id, recoveryFailure);
      return;
    }

    const baseFields = ["id", "token", "version", "method"];
    if (
      ["service.hello", "service.status", "service.stopImpact", "service.stop"].includes(
        request.method,
      )
    ) {
      const validEnvelope =
        exactObject(request, baseFields) ||
        (exactObject(request, [...baseFields, "params"]) && exactObject(request.params, []));
      if (!validEnvelope) {
        errorResponse(socket, id, "INVALID_PARAMS", "Service 参数无效");
        return;
      }
    } else if (request.method === "events.subscribe") {
      const validEnvelope =
        exactObject(request, baseFields) ||
        (exactObject(request, [...baseFields, "params"]) &&
          (exactObject(request.params, []) || exactObject(request.params, ["afterSeq"])));
      if (!validEnvelope) {
        errorResponse(socket, id, "INVALID_PARAMS", "events.subscribe 参数无效");
        return;
      }
    }

    let result;
    if (PAGE_RPC_METHODS.includes(request.method)) {
      try {
        const hasParams = Object.hasOwn(request, "params");
        if (!exactObject(request, hasParams ? [...baseFields, "params"] : baseFields)) {
          throw Object.assign(new Error(), { code: "PAGE_REQUEST_INVALID" });
        }
        result = await pageController.handleRpc(request.method, hasParams ? request.params : {});
      } catch (error) {
        const code = Object.hasOwn(PAGE_PUBLIC_MESSAGES, error?.code)
          ? error.code
          : "PAGE_REQUEST_INVALID";
        errorResponse(socket, id, code, PAGE_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (
      externalProviderCredentialRpc.isMethod(request.method) ||
      openClawAuthProfileCredentialRpc.isMethod(request.method)
    ) {
      // A closed ASCII id also bounds worst-case JSON response escaping.
      if (
        !exactObject(request, [...baseFields, "params"]) ||
        typeof id !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(id)
      ) {
        errorResponse(socket, null, "EXTERNAL_PROVIDER_CREDENTIAL_RPC_INVALID", "受管凭据参数无效");
        return;
      }
      const generation = lifecycleGeneration;
      try {
        const credentialRpc = openClawAuthProfileCredentialRpc.isMethod(request.method)
          ? openClawAuthProfileCredentialRpc
          : externalProviderCredentialRpc;
        const context = credentialRpc.createRequestContext(
          () =>
            !socket.destroyed &&
            lifecycleState === "started" &&
            lifecycleGeneration === generation &&
            !maintenanceQuiesced,
        );
        result = await credentialRpc.dispatch(request.method, request.params, context);
      } catch (error) {
        const code = /^EXTERNAL_PROVIDER_[A-Z_]{1,96}$/u.test(error?.code || "")
          ? error.code
          : "EXTERNAL_PROVIDER_CREDENTIAL_UNAVAILABLE";
        errorResponse(socket, id, code, "受管模型凭据操作未验证");
        return;
      }
    } else if (request.method === "service.hello") {
      result = { protocolVersion: PROTOCOL_VERSION, serviceVersion };
    } else if (NATIVE_RUNTIME_CONFIG_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"])) {
          throw serviceError("NATIVE_RUNTIME_CONFIG_INVALID", "原生并发参数无效");
        }
        const params = validateNativeRuntimeConfigParams(request.method, request.params);
        result =
          request.method === "runtime.config.apply"
            ? nativeRuntimeConfig.apply(params)
            : workRunCoordinator.nativeCapacitySnapshot();
        result = validateNativeRuntimeConfigResult(request.method, result);
      } catch (error) {
        const code = Object.hasOwn(NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES, error?.code || "")
          ? error.code
          : "NATIVE_RUNTIME_CONFIG_UNAVAILABLE";
        errorResponse(socket, id, code, NATIVE_RUNTIME_CONFIG_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (NATIVE_MEMORY_SHARING_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("NATIVE_MEMORY_SHARING_INVALID", "记忆互查参数无效");
        const params = validateNativeMemorySharingParams(request.method, request.params);
        if (request.method === "memory.sharing.config.apply") {
          nativeMemorySharingConfig.apply(params);
          await shoggothMemory?.sharing?.reconcileConfig();
        }
        result = validateNativeMemorySharingResult(
          request.method,
          request.method === "memory.sharing.config.context"
            ? nativeMemorySharingConfig.context(
                productStore.listAgentProfiles(),
                shoggothMemory ? "shoggoth-memory-core" : "legacy",
              )
            : nativeMemorySharingConfig.read(),
        );
      } catch (error) {
        const code = Object.hasOwn(NATIVE_MEMORY_SHARING_PUBLIC_MESSAGES, error?.code || "")
          ? error.code
          : "NATIVE_MEMORY_SHARING_UNAVAILABLE";
        errorResponse(socket, id, code, NATIVE_MEMORY_SHARING_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (NATIVE_MEMORY_CONFIG_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("NATIVE_MEMORY_CONFIG_INVALID", "记忆配置参数无效");
        const params = validateNativeMemoryConfigParams(request.method, request.params);
        result = validateNativeMemoryConfigResult(
          request.method,
          request.method === "memory.config.context"
            ? {
                owner: shoggothMemory ? "shoggoth-memory-core" : "legacy",
                textModelRoutes: productStore
                  .listAgentProfiles()
                  .filter((profile) => profile.enabled && profile.backendId === "shoggoth")
                  .flatMap((profile) =>
                    productStore
                      .getAgentRuntimeBindings(profile.id)
                      .bindings.filter((binding) => binding.enabled)
                      .map((binding) => {
                        const selected = productStore.resolveAgentRuntimeProfile(
                          profile.id,
                          binding.id,
                        );
                        const account = productStore.getRuntimeAccount(selected.runtimeAccountId);
                        return {
                          profileId: profile.id,
                          bindingId: binding.id,
                          name: profile.name,
                          runtime: selected.runtime,
                          accountName: account?.name || selected.runtimeAccountId,
                          defaultModel: selected.defaultModel ?? null,
                          supported:
                            selected.runtime === "codex" ||
                            runtimeManager.canGenerateModelOnly?.(selected.runtime) === true,
                        };
                      }),
                  ),
                agents: productStore
                  .listAgentProfiles()
                  .filter((profile) => profile.enabled && profile.backendId === "shoggoth")
                  .map((profile) => ({
                    profileId: profile.id,
                    agentId: profile.agentId,
                    name: profile.name,
                  })),
              }
            : request.method === "memory.config.apply"
              ? await applyNativeMemoryProjection(params)
              : nativeMemoryConfig.read(),
        );
      } catch (error) {
        const code = Object.hasOwn(NATIVE_MEMORY_CONFIG_PUBLIC_MESSAGES, error?.code || "")
          ? error.code
          : "NATIVE_MEMORY_CONFIG_UNAVAILABLE";
        errorResponse(socket, id, code, NATIVE_MEMORY_CONFIG_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (memoryProviderOwnerProtocol.METHODS.includes(request.method)) {
      const generation = lifecycleGeneration;
      try {
        if (!exactObject(request, [...baseFields, "params"]) || !memoryProviderOwnerRpc)
          memoryProviderOwnerProtocol.fail("MEMORY_OWNER_RETIRED");
        const context = memoryProviderOwnerRpc.createRequestContext(
          () =>
            !socket.destroyed &&
            lifecycleState === "started" &&
            lifecycleGeneration === generation &&
            !maintenanceQuiesced,
        );
        result = await memoryProviderOwnerRpc.dispatch(request.method, request.params, context);
      } catch (error) {
        const safe = memoryProviderOwnerProtocol.publicError(error);
        errorResponse(socket, id, safe.code, safe.message);
        return;
      }
    } else if (request.method === activeMemoryStatus.METHOD) {
      const generation = lifecycleGeneration;
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          activeMemoryStatus.fail("MEMORY_STATUS_INVALID");
        const params = activeMemoryStatus.validateParams(request.params);
        result = shoggothMemory
          ? await shoggothMemory.activeMemory.status.read(params)
          : { supported: false };
        if (
          socket.destroyed ||
          lifecycleState !== "started" ||
          lifecycleGeneration !== generation ||
          maintenanceQuiesced
        ) {
          activeMemoryStatus.fail("MEMORY_STATUS_UNAVAILABLE");
        }
        result = activeMemoryStatus.validateResult(result, params);
      } catch (error) {
        const code = Object.hasOwn(activeMemoryStatus.MESSAGES, error?.code || "")
          ? error.code
          : "MEMORY_STATUS_UNAVAILABLE";
        errorResponse(socket, id, code, activeMemoryStatus.MESSAGES[code]);
        return;
      }
    } else if (request.method === activeMemoryCommand.METHOD) {
      const generation = lifecycleGeneration;
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          activeMemoryCommand.fail("MEMORY_COMMAND_INVALID");
        const params = activeMemoryCommand.validateParams(request.params);
        if (!shoggothMemory) activeMemoryCommand.fail("MEMORY_COMMAND_UNAVAILABLE");
        const assertCurrent = () => {
          if (
            socket.destroyed ||
            lifecycleState !== "started" ||
            lifecycleGeneration !== generation ||
            maintenanceQuiesced
          ) {
            activeMemoryCommand.fail("MEMORY_COMMAND_STALE");
          }
        };
        result = activeMemoryCommand.validateResult(
          await shoggothMemory.activeMemoryCommands.execute(params, {
            assertCurrent,
            allowConfigUpdate: true,
          }),
          params,
        );
      } catch (error) {
        const code = Object.hasOwn(activeMemoryCommand.MESSAGES, error?.code || "")
          ? error.code
          : "MEMORY_COMMAND_UNAVAILABLE";
        errorResponse(socket, id, code, activeMemoryCommand.MESSAGES[code]);
        return;
      }
    } else if (request.method === "service.status") {
      result = {
        healthy: true,
        pid: process.pid,
        ppid: process.ppid,
        protocolVersion: PROTOCOL_VERSION,
        serviceVersion,
        startedAt,
        instanceNonce,
        productSchemaVersion:
          paths.productSchemaVersion || productStore.schemaVersion || STORE_SCHEMA_VERSION,
        maintenanceQuiesced,
        domainAvailability: domainAvailabilitySnapshot(),
        pendingCommandsLocked:
          typeof pendingCommandInbox.isLocked === "function"
            ? pendingCommandInbox.isLocked()
            : true,
        // MCP authority is lazily unlocked on the first authenticated helper handshake.
        mcpCredentialsLocked: mcpSessionManager === null,
        activeMemoryCommands: Boolean(shoggothMemory),
        nativeCliDiscovery: true,
        nativeCliVersions: true,
        chatAcceptanceV1: workRunCoordinator.acceptsChatReceipts === true,
      };
    } else if (request.method === "service.mcpAuth.migrateKeychain") {
      if (
        !exactObject(request, [...baseFields, "params"]) ||
        !exactObject(request.params, ["confirm"]) ||
        request.params.confirm !== true
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "MCP 凭据迁移需要明确确认");
        return;
      }
      const generation = lifecycleGeneration;
      const impact = createStopImpact({
        runs: workRunCoordinator.listRuns(),
        instanceNonce: `${instanceNonce}:${generation}`,
      });
      if (
        !mcpAuthGenerationIsActive(generation) ||
        impact.totalCount !== 0 ||
        mcpSessionManager ||
        mcpAuthInitAttempt
      ) {
        errorResponse(socket, id, "MCP_AUTH_MIGRATION_BUSY", "MCP 凭据迁移需要空闲且未解锁的服务");
        return;
      }
      if (typeof mcpCryptoBroker.migrateLegacyMcpAuth !== "function") {
        errorResponse(socket, id, "MCP_CRYPTO_UNAVAILABLE", "mcp_crypto_unavailable");
        return;
      }
      // Keep MCP closed until a fresh generation reloads the migrated file.
      // An explicit maintenance request must never race a helper handshake.
      mcpAuthFailureGeneration = generation;
      try {
        if (!mcpAuthMigration || mcpAuthMigration.generation !== generation) {
          mcpAuthMigration = {
            generation,
            result: Promise.resolve().then(() =>
              mcpCryptoBroker.migrateLegacyMcpAuth({
                generation,
                isCurrent: () =>
                  mcpAuthGenerationIsActive(generation) &&
                  !mcpSessionManager &&
                  !mcpAuthInitAttempt &&
                  createStopImpact({
                    runs: workRunCoordinator.listRuns(),
                    instanceNonce: `${instanceNonce}:${generation}`,
                  }).totalCount === 0,
              }),
            ),
          };
        }
        const migration = await mcpAuthMigration.result;
        if (!mcpAuthGenerationIsActive(generation)) throw new Error("migration generation retired");
        result = { migrated: migration.migrated === true, restartRequired: true };
      } catch {
        errorResponse(socket, id, "MCP_CRYPTO_UNAVAILABLE", "mcp_crypto_unavailable");
        return;
      }
    } else if (request.method === "service.stopImpact") {
      result = createStopImpact({
        runs: workRunCoordinator.listRuns(),
        instanceNonce: `${instanceNonce}:${lifecycleGeneration}`,
        profileFor: (id) => productStore.getAgentProfile(id),
        titleFor: (run) => {
          if (run.source === "inspiration") return inspirationStore.get(run.sourceId)?.title;
          if (run.source === "cron") return nativeCronStore.getJob(run.sourceId)?.name;
          if (run.source === "kanban") return nativeKanbanStore.getCard(run.sourceId)?.title;
          const session = chatSessionStore.getSession(run.sourceId);
          return (
            session?.title ||
            (session ? transcriptStore.getSessionDerivedTitle(session.profileId, session.id) : null)
          );
        },
      });
    } else if (BACKGROUND_TASK_SERVICE_METHODS.has(request.method)) {
      try {
        const params = validateBackgroundTaskParams(
          request.method,
          exactObject(request, [...baseFields, "params"]) ? request.params : null,
        );
        const { sessionKey, ...input } = params;
        if (request.method === "background.task.list")
          result = { tasks: backgroundTaskService.list(sessionKey) };
        else if (request.method === "background.task.approvals")
          result = { approvals: backgroundTaskService.listApprovals() };
        else if (request.method === "background.task.get")
          result = backgroundTaskService.detail(sessionKey, input.taskId);
        else if (request.method === "background.chat.start")
          result = await backgroundTaskService.startSideChat(sessionKey, input);
        else if (request.method === "background.task.session")
          result = backgroundTaskService.conversationSession(sessionKey, input.taskId);
        else if (request.method === "background.task.send")
          result = await backgroundTaskService.uiSend(sessionKey, input);
        else if (request.method === "background.task.cancel")
          result = await backgroundTaskService.uiCancel(sessionKey, input);
        else result = await backgroundTaskService.uiRespond(sessionKey, input);
      } catch (error) {
        const code =
          typeof error?.code === "string" &&
          (error.code.startsWith("BACKGROUND_TASK_") || error.code === "INVALID_PARAMS")
            ? error.code
            : "BACKGROUND_TASK_UNAVAILABLE";
        errorResponse(
          socket,
          id,
          code,
          BACKGROUND_TASK_PUBLIC_MESSAGES[code] || "background_task_unavailable",
        );
        return;
      }
    } else if (request.method === "events.subscribe") {
      const hasCursor = request.params != null && Object.hasOwn(request.params, "afterSeq");
      const rawCursor = request.params?.afterSeq;
      if (hasCursor && (!Number.isSafeInteger(rawCursor) || rawCursor < 0)) {
        errorResponse(socket, id, "INVALID_PARAMS", "afterSeq 必须是非负安全整数");
        return;
      }
      const afterSeq = hasCursor ? rawCursor : 0;
      result = eventBuffer.page(afterSeq, id);
    } else if (request.method === "plugins.external.calls.list") {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("PLUGIN_REQUEST_INVALID", "旧记录查询无效");
        result = require("./legacy-plugin-history").readLegacyPluginCalls(paths, request.params);
      } catch (error) {
        errorResponse(
          socket,
          id,
          error?.code === "PLUGIN_REQUEST_INVALID"
            ? "PLUGIN_REQUEST_INVALID"
            : "EXTERNAL_PLUGIN_AUDIT_UNAVAILABLE",
          "旧插件历史记录暂不可读；原始数据已保留",
        );
        return;
      }
    } else if (
      typeof request.method === "string" &&
      (request.method.startsWith("plugins.") || request.method.startsWith("plugin."))
    ) {
      errorResponse(
        socket,
        id,
        "PLUGIN_PLATFORM_RETIRED",
        "旧插件平台已退役，请在连接器中重新连接并授权账号",
      );
      return;
    } else if (OFFICIAL_SKILL_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("OFFICIAL_SKILL_INVALID_ARGUMENT", "官方连接器请求无效");
        const params = validateOfficialSkillParams(request.method, request.params);
        const oldWatchServer =
          ["agently-mail", "obsidian"].includes(params.id) &&
          (request.method === "connector.official.remove" ||
            (request.method === "connector.official.account" &&
              ["logout", "start", "bind"].includes(params.action)))
            ? officialSkillConnectorController.status(params.id).serverId
            : null;
        result = validateOfficialSkillResult(
          request.method,
          await officialSkillConnectorController.handle(request.method, params),
        );
        if (oldWatchServer) {
          await connectorWatch.revokeServer(oldWatchServer);
          conditionWatchService.refreshEventAccess();
        }
      } catch (error) {
        const safe = officialSkillPublicError(error);
        errorResponse(socket, id, safe.code, safe.message);
        return;
      }
    } else if (LARK_CLI_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("LARK_CLI_INVALID_ARGUMENT", "飞书连接器请求无效");
        const params = validateLarkCliParams(request.method, request.params);
        result = validateLarkCliResult(
          request.method,
          await larkCliConnectorController.handle(request.method, params),
        );
        if (["connector.lark.remove", "connector.lark.setup.start"].includes(request.method)) {
          await connectorWatch.revokeServer("shoggoth-lark-cli");
          conditionWatchService.refreshEventAccess();
        }
      } catch (error) {
        const safe = larkCliPublicError(error);
        errorResponse(socket, id, safe.code, safe.message);
        return;
      }
    } else if (APPLE_DEVICE_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("APPLE_DEVICE_INVALID_ARGUMENT", "设备连接请求无效");
        let params;
        try {
          params = validateAppleDeviceParams(request.method, request.params);
        } catch {
          throw serviceError("APPLE_DEVICE_INVALID_ARGUMENT", "设备连接参数无效");
        }
        result = validateAppleDeviceResult(
          request.method,
          await appleDeviceController.handle(request.method, params),
        );
      } catch (error) {
        const code = Object.hasOwn(APPLE_DEVICE_PUBLIC_MESSAGES, error?.code || "")
          ? error.code
          : "APPLE_DEVICE_UNAVAILABLE";
        errorResponse(socket, id, code, APPLE_DEVICE_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (CONNECTOR_SERVICE_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("CONNECTOR_REQUEST_INVALID", "连接器请求无效");
        try {
          validateConnectorParams(request.method, request.params);
        } catch {
          throw serviceError("CONNECTOR_REQUEST_INVALID", "连接器参数无效");
        }
        const refreshWatches =
          [
            "connector.mcp.agents.set",
            "connector.mcp.update",
            "connector.mcp.remove",
            "connector.mcp.rebind",
            "connector.mcp.credentials.update",
          ].includes(request.method) && nativeMcpStoreOpened;
        if (
          request.method === "connector.mcp.approvals.resolve" &&
          request.params.requestId.startsWith("deferred-")
        ) {
          const broker = workRunCoordinator.deferredApprovals;
          if (!broker) throw serviceError("MCP_EXTERNAL_APPROVAL_INVALID", "审批已失效");
          const generation = lifecycleGeneration;
          const key = require("../core/connector-dto").deferredWriteApprovalKey(request.params);
          const assertCurrent = () => {
            if (
              socket.destroyed ||
              lifecycleState !== "started" ||
              lifecycleGeneration !== generation ||
              maintenanceQuiesced
            )
              throw serviceError("MCP_REQUEST_ACCESS_DENIED", "确认已中断");
          };
          result = await broker.resolve(request.params, async (consume) => {
            assertCurrent();
            const reply = await federationHostClient.request("followUp.approval", { key, consume });
            if (reply?.approved !== true)
              throw serviceError("MCP_REQUEST_ACCESS_DENIED", "需要原聊天的桌面确认");
            assertCurrent();
            return true;
          });
        } else if (request.method.startsWith("connector.mcp.watch-connect.")) {
          const { setupId, accountId } = request.params;
          const owner = await getMcpRequestOwner(request.params);
          const target = conditionWatchService.composioSetupTarget(owner);
          if (request.method.endsWith(".list"))
            result = await composioPersonalSetup.listWithAccounts(target);
          else if (request.method.endsWith(".start"))
            result = await composioPersonalSetup.start(target, setupId, accountId);
          else result = composioPersonalSetup.cancel(target, setupId);
        } else result = await mcpConnectorController.handle(request.method, request.params);
        if (refreshWatches) {
          if (
            [
              "connector.mcp.remove",
              "connector.mcp.rebind",
              "connector.mcp.credentials.update",
            ].includes(request.method)
          ) {
            await connectorWatch.revokeServer(request.params.id);
          }
          try {
            conditionWatchService.refreshEventAccess();
          } catch (error) {
            logConditionWatchError(error);
          }
        }
      } catch (error) {
        const publicError = connectorPublicError(error);
        errorResponse(socket, id, publicError.code, publicError.message);
        return;
      }
    } else if (typeof request.method === "string" && request.method.startsWith("connector.")) {
      errorResponse(
        socket,
        id,
        "OPEN_CONNECTOR_RETIRED",
        "OpenConnector has been retired; use MCP connectors",
      );
      return;
    } else if (
      [
        "provider.endpoints.list",
        "provider.endpoints.save",
        "provider.endpoints.delete",
        "provider.endpoints.discover",
      ].includes(request.method)
    ) {
      const fields =
        request.method === "provider.endpoints.list"
          ? ["profileId"]
          : request.method === "provider.endpoints.delete"
            ? ["profileId", "id"]
            : ["profileId", "endpoint"];
      if (
        !exactObject(request, ["id", "token", "version", "method", "params"]) ||
        !exactObject(request.params, fields) ||
        (request.params.profileId !== null && !validBoundedString(request.params.profileId, 128))
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "端点参数无效");
        return;
      }
      try {
        if (request.method === "provider.endpoints.list")
          result = customEndpointService.list(request.params.profileId);
        else if (request.method === "provider.endpoints.save")
          result = await customEndpointService.save(
            request.params.profileId,
            request.params.endpoint,
          );
        else if (request.method === "provider.endpoints.delete")
          result = await customEndpointService.remove(request.params.profileId, request.params.id);
        else
          result = await customEndpointService.discover(
            request.params.profileId,
            request.params.endpoint,
          );
      } catch (error) {
        errorResponse(
          socket,
          id,
          "CUSTOM_ENDPOINT_REJECTED",
          error?.code === "CUSTOM_ENDPOINT_REJECTED"
            ? error.message
            : "端点操作失败，请检查连接配置和本机 Service 后重试。",
        );
        return;
      }
    } else if (
      [
        "provider.list",
        "provider.save",
        "provider.delete",
        "provider.secret.set",
        "provider.secret.clear",
        "provider.validate",
      ].includes(request.method)
    ) {
      if (
        !exactObject(request, ["id", "token", "version", "method", "params"]) ||
        !providerParamsValid(request.method, request.params)
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "Provider 参数无效");
        return;
      }
      try {
        if (request.method === "provider.list") result = providerService.list();
        else if (request.method === "provider.save")
          result = await providerService.save(request.params.provider);
        else if (request.method === "provider.delete")
          result = await providerService.delete(request.params);
        else if (request.method === "provider.secret.set") {
          result = await providerService.setSecret(request.params);
        } else if (request.method === "provider.secret.clear") {
          result = await providerService.clearSecret(request.params);
        } else result = await providerService.validate(request.params);
        result = validatedProviderResult(request.method, result);
      } catch (error) {
        const code = PROVIDER_PUBLIC_ERROR_CODES.has(error?.code)
          ? error.code
          : "PROVIDER_OPERATION_FAILED";
        errorResponse(socket, id, code, "Provider 操作失败");
        return;
      }
    } else if (
      ["auth.read", "auth.login.start", "auth.login.cancel", "auth.logout"].includes(request.method)
    ) {
      if (
        !exactObject(request, ["id", "token", "version", "method", "params"]) ||
        !authParamsValid(request.method, request.params)
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "账户认证参数无效");
        return;
      }
      try {
        if (request.method === "auth.read") result = await accountAuthManager.read(request.params);
        else if (request.method === "auth.login.start") {
          result = await accountAuthManager.loginStart(request.params);
        } else if (request.method === "auth.login.cancel") {
          result = await accountAuthManager.loginCancel(request.params);
        } else result = await accountAuthManager.logout(request.params);
      } catch (error) {
        const code = AUTH_PUBLIC_ERROR_CODES.has(error?.code)
          ? error.code
          : "AUTH_OPERATION_FAILED";
        errorResponse(socket, id, code, "账户认证操作失败");
        return;
      }
      if (!validateAuthResult(request.method, result)) {
        errorResponse(socket, id, "AUTH_RESPONSE_INVALID", "账户认证响应无效");
        return;
      }
    } else if ([cliVersionProtocol.READ, cliVersionProtocol.UPDATE].includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw cliVersionProtocol.failure("INVALID_PARAMS");
        result = await cliVersions.handle(request.method, request.params);
      } catch (error) {
        const code =
          error?.code === "INVALID_PARAMS" || Object.hasOwn(cliVersionProtocol.ERRORS, error?.code)
            ? error.code
            : "CLI_VERSION_UNAVAILABLE";
        errorResponse(socket, id, code, cliVersionProtocol.failure(code).message);
        return;
      }
    } else if (request.method === SYSTEM_CLI_DISCOVERY_METHOD) {
      if (
        !exactObject(request, ["id", "token", "version", "method", "params"]) ||
        !exactObject(request.params, [])
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "Runtime CLI discovery has no parameters");
        return;
      }
      try {
        result = { instanceNonce, rows: readCliAuth({ systemOnly: true }) };
      } catch {
        errorResponse(
          socket,
          id,
          "RUNTIME_CLI_DISCOVERY_UNAVAILABLE",
          "Runtime CLI discovery is unavailable",
        );
        return;
      }
    } else if (request.method === runtimeExtensionStatusProtocol.METHOD) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("INVALID_PARAMS", "Invalid status request");
        runtimeExtensionStatusProtocol.validateParams(request.params);
        result = runtimeExtensionStatusController.read();
      } catch {
        errorResponse(
          socket,
          id,
          "RUNTIME_EXTENSION_STATUS_INVALID",
          "Runtime extension status is unavailable",
        );
        return;
      }
    } else if (require("./chat-secret-service").METHODS.includes(request.method)) {
      try {
        result = await withChatSendDiagnostics(
          { paths, method: request.method, input: request.params, latency: sendLatency },
          async () => {
            if (!exactObject(request, ["id", "token", "version", "method", "params"]))
              throw serviceError("SECRET_INPUT_INVALID", "Invalid envelope");
            setChatSendDiagnosticPhase("secret_preparation");
            return chatSecretService.handle(request.method, request.params);
          },
        );
      } catch (error) {
        const messages = require("../core/chat-secret-contract").SECRET_MESSAGES;
        const code = Object.hasOwn(messages, error?.code)
          ? error.code
          : "SECRET_PROCESSING_UNAVAILABLE";
        const systemIssue = storageIssueCode(error);
        writeResponse(socket, {
          id: id ?? null,
          ok: false,
          error: {
            code,
            message: messages[code],
            ...(systemIssue ? { systemIssue } : {}),
            ...(code === "SECRET_INPUT_REVIEW_REQUIRED" ? { ranges: error.ranges } : {}),
          },
        });
        return;
      }
    } else if (request.method === "chat.session.prewarm") {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("INVALID_PARAMS", "Invalid preparation request");
        const params = require("./session-runtime-protocol").validateSessionRuntimeParams(
          "chat.session.runtime.get",
          request.params,
        );
        result = await chatPreparation.prepare(params);
      } catch {
        result = { supported: true, state: "unavailable" };
      }
    } else if (request.method === "runtime.observability.get") {
      if (
        !exactObject(request, ["id", "token", "version", "method", "params"]) ||
        !exactObject(request.params, [])
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "Invalid diagnostics request");
        return;
      }
      result = workRunCoordinator.getRuntimeObservability();
    } else if (request.method === "runtime.extension.credential.set") {
      if (
        !exactObject(request, ["id", "token", "version", "method", "params"]) ||
        !exactObject(request.params, ["credentialRef", "token"]) ||
        !/^runtime-worker-[a-z0-9-]{1,100}$/u.test(request.params.credentialRef || "") ||
        typeof request.params.token !== "string" ||
        request.params.token.length < 32 ||
        request.params.token.length > 4096
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "Invalid worker credential");
        return;
      }
      await secretStore.put(request.params.credentialRef, request.params.token, {
        kind: "runtime-worker-token",
      });
      result = { stored: true };
    } else if (require("./product-context-protocol").METHODS.includes(request.method)) {
      const protocol = require("./product-context-protocol");
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("PRODUCT_CONTEXT_INVALID", "Invalid envelope");
        const params = protocol.validateParams(request.method, request.params);
        const session = chatSessionStore.getSession(params.sessionKey);
        if (!session || session.profileId !== params.profileId)
          throw serviceError("CHAT_SESSION_NOT_FOUND", "会话不存在");
        if (request.method === protocol.BREAKDOWN_METHOD) {
          // Read on demand for one reply of this session, never while polling.
          const run = workRunCoordinator.getRun(params.runId);
          if (
            !run ||
            run.profileId !== params.profileId ||
            workRunCoordinator.getRunSessionKey(run) !== params.sessionKey
          ) {
            throw serviceError("PRODUCT_CONTEXT_BREAKDOWN_UNAVAILABLE", "Run 不属于该会话");
          }
          result = protocol.validateBreakdown(contextBreakdownReader.forRun(run));
        } else {
          await chatServiceController.handle(
            "chat.history",
            { sessionKey: params.sessionKey, cursor: null, limit: 1 },
            null,
          );
          result = protocol.validateResult(
            request.method === protocol.RESUME_METHOD
              ? await workRunCoordinator.resumeChatAfterSummaryTimeout(params)
              : await workRunCoordinator.compactConversation(params),
          );
        }
      } catch (error) {
        const code = Object.hasOwn(protocol.MESSAGES, error?.code)
          ? error.code
          : request.method === protocol.BREAKDOWN_METHOD
            ? "PRODUCT_CONTEXT_BREAKDOWN_UNAVAILABLE"
            : "PRODUCT_CONTEXT_FAILED";
        errorResponse(socket, id, code, protocol.MESSAGES[code]);
        return;
      }
    } else if (
      require("./runtime-selection-policy").RUNTIME_POLICY_METHODS.includes(request.method)
    ) {
      const protocol = require("./runtime-selection-policy");
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("RUNTIME_SELECTION_POLICY_INVALID", "Invalid envelope");
        const params = protocol.validateRuntimePolicyParams(request.method, request.params);
        result =
          request.method === "agent.runtimePolicy.set"
            ? runtimeSelectionPolicyStore.set(params.profileId, params.policy)
            : runtimeSelectionPolicyStore.get(params.profileId);
        if (request.method === "agent.runtimePolicy.set")
          eventBuffer.append("agent.profile.changed", { profileId: params.profileId });
      } catch (error) {
        const code = Object.hasOwn(protocol.RUNTIME_POLICY_MESSAGES, error?.code)
          ? error.code
          : "RUNTIME_SELECTION_POLICY_UNAVAILABLE";
        errorResponse(socket, id, code, protocol.RUNTIME_POLICY_MESSAGES[code]);
        return;
      }
    } else if (
      require("./session-runtime-protocol").SESSION_RUNTIME_METHODS.includes(request.method)
    ) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("INVALID_PARAMS", "Invalid envelope");
        result = await sessionRuntimeController.handle(request.method, request.params);
      } catch (error) {
        const { SESSION_RUNTIME_PUBLIC_MESSAGES: messages } = require("./session-runtime-protocol");
        const code = Object.hasOwn(messages, error?.code)
          ? error.code
          : "SESSION_RUNTIME_UNAVAILABLE";
        errorResponse(socket, id, code, messages[code]);
        return;
      }
    } else if (
      require("./agent-runtime-binding-protocol").AGENT_BINDING_METHODS.includes(request.method)
    ) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"])) {
          throw serviceError("INVALID_PARAMS", "Binding request envelope is invalid");
        }
        result = await require("./agent-runtime-binding-controller")
          .createAgentRuntimeBindingController({
            productStore,
            chatSessionStore,
            getNativeRuntimeConfig,
            policyStore: runtimeSelectionPolicyStore,
            selectAgentDefaultModel: profileServiceController.selectAgentDefaultModel,
            readAccountAdmission: (accountId) => runtimeAccountAdmission.read(accountId),
            canGenerateCheckpoint: (runtime) =>
              runtimeManager.canGenerateModelOnly?.(runtime, {
                purpose: "conversation_compaction",
              }) === true,
            onChanged: (payload) => eventBuffer.append("agent.profile.changed", payload),
          })
          .handle(request.method, request.params);
      } catch (error) {
        const {
          AGENT_BINDING_PUBLIC_MESSAGES: PUBLIC_MESSAGES,
        } = require("./agent-runtime-binding-protocol");
        const code = Object.hasOwn(PUBLIC_MESSAGES, error?.code)
          ? error.code
          : request.method === "agent.binding.setDefaultModel"
            ? "AGENT_DEFAULT_MODEL_UNAVAILABLE"
            : "AGENT_BINDING_INVALID";
        errorResponse(socket, id, code, PUBLIC_MESSAGES[code] || "Runtime Binding 操作失败");
        return;
      }
    } else if (RUNTIME_ACCOUNT_SERVICE_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"])) {
          throw serviceError("INVALID_PARAMS", "RuntimeAccount request envelope is invalid");
        }
        const params = validateRuntimeAccountServiceParams(request.method, request.params);
        if (
          [
            "runtime.account.login.start",
            "runtime.account.login.provider.start",
            "runtime.account.login.apikey",
            "runtime.account.logout",
          ].includes(request.method) &&
          cliVersions.isChanging(params.runtimeAccountId)
        ) {
          throw serviceError("RUNTIME_ACCOUNT_MUTATION_BUSY", "CLI update in progress");
        }
        result = await runtimeAccountServiceController.handle(request.method, params);
        result = validateRuntimeAccountServiceResult(request.method, result);
      } catch (error) {
        const mapped = mapRuntimeAccountServiceError(error);
        errorResponse(socket, id, mapped.code, mapped.message);
        return;
      }
    } else if (request.method === "usage.series" || request.method === "usage.breakdown") {
      try {
        const dailyCoverage =
          request.method === "usage.series" &&
          request.params?.dailyCostCoverage === true &&
          exactObject(request.params, ["range", "backendId", "dailyCostCoverage"]);
        if (
          !exactObject(request, ["id", "token", "version", "method", "params"]) ||
          (!dailyCoverage && !exactObject(request.params, ["range", "backendId"])) ||
          typeof request.params.backendId !== "string" ||
          request.params.backendId !== "shoggoth"
        ) {
          throw serviceError("INVALID_PARAMS", "Token usage 参数无效");
        }
        const range = validateUsageRange(request.params.range);
        const { backendId } = request.params;
        const activeProfiles = () =>
          productStore
            .listAgentProfiles()
            .filter((profile) => profile.enabled && profile.backendId === backendId);
        const profiles = activeProfiles();
        let profileIds = new Set(profiles.map((profile) => profile.id));
        let usageComplete = true;
        const runs = workRunCoordinator.listRuns();
        if (
          runs.some(
            (run) =>
              profileIds.has(run.profileId) && run.runtimeSessionRef?.runtime === "grok-build",
          ) &&
          typeof grokBuildRuntimePool.readUsage === "function"
        ) {
          const now = (options.now || Date.now)();
          const start = new Date(now);
          start.setHours(0, 0, 0, 0);
          start.setDate(
            start.getDate() -
              ({ today: 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 }[range] || 1) +
              1,
          );
          usageComplete = await reconcileGrokUsage({
            profiles,
            runs,
            usageStore: tokenUsageStore,
            sinceMs: range === "all" ? 0 : start.getTime(),
            now,
            readUsage: (profile, query) =>
              grokBuildRuntimePool.readUsage(
                {
                  runtime: profile.runtime,
                  runtimeProfileId: profile.runtimeProfileId,
                  runtimeAccountId: profile.runtimeAccountId,
                },
                query,
              ),
          });
          // An Agent can be archived or restored while Grok usage is being read.
          profileIds = new Set(activeProfiles().map((profile) => profile.id));
        }
        const summary = tokenUsageStore.summarize(range, {
          backendId,
          profileIds,
        });
        if (!usageComplete) summary.series.availability = "partial";
        if (
          request.method === "usage.breakdown" &&
          typeof transcriptStore.summarizeUsageActivity === "function"
        ) {
          const activity = transcriptStore.summarizeUsageActivity(range, profileIds);
          const usageByDate = new Map(summary.series.daily.map((day) => [day.date, day]));
          summary.breakdown = {
            ...summary.breakdown,
            tools: activity.tools,
            messages: activity.messages,
            dailyActivity: activity.dailyActivity.map((day) => ({
              ...day,
              tokens: Number(usageByDate.get(day.date)?.totalTokens) || 0,
              cost: Number(usageByDate.get(day.date)?.totalCost) || 0,
            })),
          };
        }
        // Older clients require exact daily row keys.
        if (!dailyCoverage && request.method === "usage.series") {
          for (const row of summary.series.daily) delete row.missingCostEntries;
        }
        result =
          request.method === "usage.series"
            ? validateUsageSeries(summary.series)
            : validateUsageBreakdown(summary.breakdown);
      } catch (error) {
        if (error?.code === "INVALID_PARAMS") {
          errorResponse(socket, id, "INVALID_PARAMS", "Token usage 参数无效");
        } else if (error instanceof TypeError) {
          errorResponse(socket, id, "USAGE_RESPONSE_INVALID", "Token usage 响应无效");
        } else {
          errorResponse(socket, id, "SERVICE_UNAVAILABLE", "Token usage 暂时不可用");
        }
        return;
      }
    } else if (agentFileProtocol.METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"])) {
          agentFileProtocol.fail("AGENT_FILE_INVALID");
        }
        const params = agentFileProtocol.validateParams(request.method, request.params);
        const action = request.method.slice("agent.files.".length);
        result = agentFileProtocol.validateResult(
          request.method,
          await agentFileStore[action](params),
          params,
        );
      } catch (error) {
        const code = Object.hasOwn(agentFileProtocol.MESSAGES, error?.code || "")
          ? error.code
          : "AGENT_FILE_UNAVAILABLE";
        errorResponse(socket, id, code, agentFileProtocol.MESSAGES[code]);
        return;
      }
    } else if (AGENT_LIFECYCLE_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"])) {
          throw serviceError("INVALID_PARAMS", "Agent lifecycle request envelope is invalid");
        }
        const params = validateAgentLifecycleParams(request.method, request.params);
        result = await agentLifecycleServiceController.handle(request.method, params);
        result = validateAgentLifecycleResult(request.method, result);
      } catch (error) {
        const mapped = mapAgentLifecycleError(error);
        errorResponse(socket, id, mapped.code, mapped.message);
        return;
      }
    } else if (BROWSER_SERVICE_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]) || !exactObject(request.params, [])) {
          throw serviceError("INVALID_PARAMS", "Browser Use request envelope is invalid");
        }
        result = validateBrowserState(await browserUseController.status());
      } catch (error) {
        const code = Object.hasOwn(BROWSER_PUBLIC_MESSAGES, error?.code || "")
          ? error.code
          : error?.code === "INVALID_PARAMS"
            ? "INVALID_PARAMS"
            : "BROWSER_SERVICE_UNAVAILABLE";
        errorResponse(
          socket,
          id,
          code,
          BROWSER_PUBLIC_MESSAGES[code] || "Browser Use 请求参数无效",
        );
        return;
      }
    } else if (COMPUTER_SERVICE_METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"])) {
          throw serviceError("INVALID_PARAMS", "Computer Use request envelope is invalid");
        }
        result = await handleComputerServiceRequest(
          computerUseController,
          request.method,
          request.params,
        );
      } catch (error) {
        const mapped = mapComputerServiceError(error);
        errorResponse(socket, id, mapped.code, mapped.message);
        return;
      }
    } else if (AGENT_HARNESS_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"])) {
          throw serviceError("INVALID_PARAMS", "Agent Harness request envelope is invalid");
        }
        const params = validateAgentHarnessParams(request.method, request.params);
        result = await agentHarnessServiceController.handle(request.method, params);
        result = validateAgentHarnessResult(request.method, result, params);
      } catch (error) {
        const mapped = mapAgentHarnessError(error);
        errorResponse(socket, id, mapped.code, mapped.message);
        return;
      }
    } else if (PROFILE_SERVICE_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"])) {
          throw serviceError("INVALID_PARAMS", "Profile request envelope is invalid");
        }
        const params = validateProfileServiceParams(request.method, request.params);
        result = await profileServiceController.handle(request.method, params);
        result = validateProfileServiceResult(request.method, result);
      } catch (error) {
        const mapped = mapProfileServiceError(error);
        errorResponse(socket, id, mapped.code, mapped.message);
        return;
      }
    } else if (GROUP_CHAT_SERVICE_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("GROUP_CHAT_INVALID", GROUP_CHAT_PUBLIC_MESSAGES.GROUP_CHAT_INVALID);
        const params = validateGroupChatParams(request.method, request.params);
        result = validateGroupChatResult(
          request.method,
          await groupChatService.handle(request.method, params),
        );
        result = groupChatService.responsePages.pack(request.method, params, result);
      } catch (error) {
        const code = Object.hasOwn(GROUP_CHAT_PUBLIC_MESSAGES, error?.code)
          ? error.code
          : "GROUP_CHAT_UNAVAILABLE";
        if (code === "GROUP_CHAT_UNAVAILABLE")
          console.error(
            `[agent-service] group chat ${request.method} failed: ${error?.code || error?.message || "UNKNOWN"}`,
          );
        errorResponse(socket, id, code, GROUP_CHAT_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (learningProtocol.METHODS.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          learningProtocol.fail();
        result = await learningService.handle(request.method, request.params);
      } catch (error) {
        const code = Object.hasOwn(learningProtocol.PUBLIC_ERRORS, error?.code)
          ? error.code
          : "LEARNING_UNAVAILABLE";
        errorResponse(socket, id, code, learningProtocol.PUBLIC_ERRORS[code]);
        return;
      }
    } else if (webSettingsProtocol.METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          webSettingsProtocol.fail();
        result = webSettingsProtocol.validateResult(
          await webSettings.handle(request.method, request.params),
        );
      } catch (error) {
        const safe = webSettingsProtocol.publicError(error);
        errorResponse(socket, id, safe.code, safe.message);
        return;
      }
    } else if (
      ["watch.connector.configure", "watch.connector.github", "watch.connector.resources"].includes(
        request.method,
      )
    ) {
      try {
        if (!exactObject(request, [...baseFields, "params"])) watchProtocol.fail();
        if (request.method === "watch.connector.resources") {
          const { profileId, serverId } = request.params || {};
          if (
            !watchProtocol.fields(request.params, ["profileId", "serverId"]) ||
            !nativeMcpStoreOpened ||
            productStore.getAgentProfile(profileId)?.enabled !== true ||
            !nativeMcpStore.isAvailable(serverId, profileId)
          )
            watchProtocol.fail("WATCH_ACCESS_DENIED");
          try {
            const uris = await nativeMcpClientManager.resourceChannel(serverId, null, {
              signal: AbortSignal.timeout(10_000),
            });
            result = {
              subscribable: true,
              resources: uris.filter((uri) => sanitizeSummary(uri)).slice(0, 128),
            };
          } catch (error) {
            if (error.code !== "WATCH_CONNECTOR_EVENT") throw error;
            result = { subscribable: false, resources: [] };
          }
        } else if (request.method === "watch.connector.github") {
          result = await require("./github-watch-registration").registerGitHubWatch(
            request.params,
            {
              store: nativeMcpStore,
              oauth: mcpOAuthClient,
              receiver: connectorWatch,
              fetchImpl: options.connectorWatchFetch,
            },
          );
        } else {
          if (!watchProtocol.fields(request.params, [], ["grant", "port", "inspect", "remove"]))
            watchProtocol.fail();
          result = await connectorWatch.configure(request.params);
        }
        conditionWatchService.refreshEventAccess();
      } catch (error) {
        const code = Object.hasOwn(watchProtocol.MESSAGES, error?.code)
          ? error.code
          : "WATCH_UNAVAILABLE";
        errorResponse(socket, id, code, watchProtocol.MESSAGES[code]);
        return;
      }
    } else if (request.method === "watch.composio.configure") {
      try {
        if (
          !exactObject(request, [...baseFields, "params"]) ||
          !watchProtocol.fields(request.params, ["project"], ["replace"]) ||
          (request.params.replace !== undefined && typeof request.params.replace !== "boolean") ||
          (Array.isArray(request.params.project?.accounts) &&
            request.params.project.accounts.some(
              (account) => account?.personalConsent !== undefined,
            ))
        )
          watchProtocol.fail();
        result = await composioWatch.configure(request.params.project, request.params.replace);
        conditionWatchService.refreshEventAccess();
      } catch (error) {
        const code = Object.hasOwn(watchProtocol.MESSAGES, error?.code)
          ? error.code
          : "WATCH_UNAVAILABLE";
        errorResponse(socket, id, code, watchProtocol.MESSAGES[code]);
        return;
      }
    } else if (request.method === "notification.cron.claim") {
      if (
        !exactObject(request, [...baseFields, "params"]) ||
        !watchProtocol.fields(request.params, ["receipt"]) ||
        typeof request.params.receipt !== "string" ||
        !/^[a-f0-9]{64}$/u.test(request.params.receipt)
      ) {
        errorResponse(socket, id, "INVALID_REQUEST", "定时任务通知凭证无效");
        return;
      }
      if (lifecycleState !== "started" || maintenanceQuiesced || !proactiveStoreOpened) {
        errorResponse(socket, id, "PROACTIVE_UNAVAILABLE", "当前无法核对通知");
        return;
      }
      result = require("./notification-coordination").claimDesktopCron({
        store: proactiveStore,
        receipt: request.params.receipt,
        now: (options.now ?? Date.now)(),
        enabledSources: require("./notification-policy").coordinationSources(
          options.notificationCoordinationSources ?? process.env.SHOGGOTH_NOTIFICATION_COORDINATION,
          followUpStage,
        ),
      });
    } else if (request.method === dashboardDesign.METHOD) {
      const generation = lifecycleGeneration;
      const controller = new AbortController();
      const cancel = () => controller.abort();
      socket.once("end", cancel);
      socket.once("close", cancel);
      try {
        if (
          !exactObject(request, [...baseFields, "params"]) ||
          typeof id !== "string" ||
          !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(id)
        ) {
          throw serviceError("DASHBOARD_DESIGN_INVALID", "Invalid request");
        }
        result = await designDashboard(request.params, {
          signal: controller.signal,
          assertCurrent() {
            if (
              socket.destroyed ||
              socket.readableEnded ||
              lifecycleState !== "started" ||
              lifecycleGeneration !== generation ||
              maintenanceQuiesced
            )
              throw serviceError("DASHBOARD_DESIGN_CANCELED", "Dashboard request expired");
          },
        });
      } catch (error) {
        errorResponse(
          socket,
          id,
          dashboardDesign.publicCode(error),
          "Dashboard design unavailable",
        );
        return;
      } finally {
        socket.removeListener("end", cancel);
        socket.removeListener("close", cancel);
      }
    } else if (companionProtocol.METHODS.has(request.method)) {
      const generation = lifecycleGeneration,
        controller = new AbortController();
      const cancel = () => controller.abort();
      socket.once("end", cancel);
      socket.once("close", cancel);
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("COMPANION_INVALID", "Invalid request");
        result = companionProtocol.validateResult(
          request.method,
          await screenCompanion.handle(request.method, request.params, {
            signal: controller.signal,
            assertCurrent() {
              if (
                socket.destroyed ||
                socket.readableEnded ||
                lifecycleState !== "started" ||
                lifecycleGeneration !== generation ||
                maintenanceQuiesced
              )
                throw serviceError("COMPANION_STALE", "Session expired");
            },
          }),
        );
      } catch (error) {
        errorResponse(
          socket,
          id,
          companionProtocol.publicCode(error),
          "Screen companion unavailable",
        );
        return;
      } finally {
        socket.removeListener("end", cancel);
        socket.removeListener("close", cancel);
      }
    } else if (nativeExtensionProtocol.METHODS.has(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("EXTENSION_INVALID", "Invalid request");
        result = await nativeExtensions.handle(request.method, request.params);
      } catch (error) {
        const { code, message } = nativeExtensionProtocol.publicError(error);
        errorResponse(socket, id, code, message);
        return;
      }
    } else if (followUpProtocol.METHODS.has(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"])) watchProtocol.fail();
        const params = followUpProtocol.validateParams(request.method, request.params);
        const generation = lifecycleGeneration;
        const assertCurrent = () => {
          if (
            socket.destroyed ||
            lifecycleState !== "started" ||
            lifecycleGeneration !== generation ||
            maintenanceQuiesced
          )
            watchProtocol.fail("WATCH_ACCESS_DENIED");
        };
        const checkApproval = async (consume) => {
          assertCurrent();
          const key = followUpProtocol.approvalKey(params, request.method);
          const result = await federationHostClient.request("followUp.approval", { key, consume });
          if (result?.approved !== true) watchProtocol.fail("WATCH_ACCESS_DENIED");
          assertCurrent();
        };
        if (request.method === "followUp.approve") await checkApproval(false);
        result = followUpProtocol.validateResult(
          request.method,
          await conditionWatchService.followUps.handle(request.method, params, {
            assertCurrent,
            checkApproval,
          }),
          params,
        );
      } catch (error) {
        const { code, message } = followUpProtocol.publicError(error);
        errorResponse(socket, id, code, message);
        return;
      }
    } else if (Object.hasOwn(watchProtocol.METHODS, request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"])) watchProtocol.fail();
        const params = watchProtocol.validateParams(request.method, request.params);
        if (params.definition && !sanitizeSummary(JSON.stringify(params.definition)))
          watchProtocol.fail("WATCH_SOURCE_DENIED");
        result = watchProtocol.validateResult(
          request.method,
          await conditionWatchService.handle(request.method, params),
        );
      } catch (error) {
        const code = Object.hasOwn(watchProtocol.MESSAGES, error?.code)
          ? error.code
          : "WATCH_UNAVAILABLE";
        errorResponse(socket, id, code, watchProtocol.MESSAGES[code]);
        return;
      }
    } else if (PROACTIVE_SERVICE_METHOD_SET.has(request.method)) {
      try {
        if (!exactObject(request, ["id", "token", "version", "method", "params"]))
          throw serviceError("PROACTIVE_INVALID", PROACTIVE_PUBLIC_MESSAGES.PROACTIVE_INVALID);
        const params = validateProactiveParams(request.method, request.params);
        result = validateProactiveResult(
          request.method,
          await proactiveService.handle(request.method, params),
        );
      } catch (error) {
        const code = Object.hasOwn(PROACTIVE_PUBLIC_MESSAGES, error?.code)
          ? error.code
          : "PROACTIVE_UNAVAILABLE";
        errorResponse(socket, id, code, PROACTIVE_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (codexAutomationProtocol.METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("CODEX_AUTOMATION_PARAMS_INVALID", "Invalid request");
        const params = codexAutomationProtocol.validateParams(request.method, request.params);
        result = codexAutomationProtocol.validateResult(
          request.method,
          await codexAutomationController.handle(request.method, params),
          params,
        );
      } catch (error) {
        const code = Object.hasOwn(codexAutomationProtocol.MESSAGES, error?.code)
          ? error.code
          : "CODEX_AUTOMATION_UNAVAILABLE";
        errorResponse(socket, id, code, codexAutomationProtocol.MESSAGES[code]);
        return;
      }
    } else if (codexDesktopProtocol.METHODS.includes(request.method)) {
      try {
        if (!exactObject(request, [...baseFields, "params"]))
          throw serviceError("CODEX_DESKTOP_PARAMS_INVALID", "Invalid request");
        const params = codexDesktopProtocol.validateParams(request.method, request.params);
        result = codexDesktopProtocol.validateResult(
          request.method,
          await codexDesktopSessionController.handle(request.method, params),
        );
      } catch (error) {
        const code = Object.hasOwn(codexDesktopProtocol.MESSAGES, error?.code)
          ? error.code
          : "CODEX_DESKTOP_UNAVAILABLE";
        errorResponse(socket, id, code, codexDesktopProtocol.MESSAGES[code]);
        return;
      }
    } else if (INSPIRATION_SERVICE_METHOD_SET.has(request.method)) {
      try {
        const params = validateInspirationServiceParams(request.method, request.params);
        result = validateInspirationServiceResult(
          request.method,
          await inspirationService.handle(request.method, params),
        );
      } catch (error) {
        const code = Object.hasOwn(INSPIRATION_PUBLIC_MESSAGES, error?.code)
          ? error.code
          : "INSPIRATION_UNAVAILABLE";
        errorResponse(socket, id, code, INSPIRATION_PUBLIC_MESSAGES[code]);
        return;
      }
    } else if (CHAT_SERVICE_METHOD_SET.has(request.method)) {
      try {
        result = await withChatSendDiagnostics(
          { paths, method: request.method, input: request.params, latency: sendLatency },
          async () => {
            const canonical = validateChatServiceRequest(request);
            if (
              conditionWatchService.followUps.enabled &&
              ["chat.session.create", "chat.send", "chat.send.accept"].includes(canonical.method)
            )
              conditionWatchService.followUps.runner.noteChat();
            setChatSendDiagnosticPhase("controller");
            const handled = await chatServiceController.handle(
              canonical.method,
              canonical.params,
              canonical.id,
            );
            setChatSendDiagnosticPhase("response_validation");
            return validateChatServiceResult(canonical.method, handled);
          },
        );
      } catch (error) {
        const isSend = ["chat.send", "chat.send.accept"].includes(request.method);
        const receiptUncertain = isSend && error?.receiptUncertain === true;
        if (error?.code === "UNKNOWN_METHOD" && !receiptUncertain) {
          errorResponse(socket, id, "UNKNOWN_METHOD", "Chat Service 方法尚未接线");
          return;
        }
        const mapped = ["credentials_locked", "pending_commands_locked"].includes(error?.code)
          ? mapChatServiceError({ code: "SERVICE_UNAVAILABLE" })
          : mapChatServiceError(error);
        const systemIssue = isSend ? storageIssueCode(error) : null;
        writeResponse(socket, {
          id: id ?? null,
          ok: false,
          error: {
            ...mapped,
            ...(isSend && error?.admissionAccepted === false ? { admissionAccepted: false } : {}),
            ...(systemIssue ? { systemIssue } : {}),
            ...(receiptUncertain ? { receiptUncertain: true } : {}),
          },
        });
        return;
      }
    } else if (DOMAIN_SERVICE_METHOD_SET.has(request.method)) {
      try {
        const canonical = validateDomainServiceRequest(request);
        result = await nativeDomainServiceController.handle(canonical.method, canonical.params);
        result = validateDomainServiceResult(canonical.method, result, canonical.params);
      } catch (error) {
        const mapped = mapDomainServiceError(error, { method: request.method });
        errorResponse(socket, id, mapped.code, mapped.message);
        return;
      }
    } else if (request.method === "service.quiesceIdle") {
      if (
        !exactObject(request, [...baseFields, "params"]) ||
        !exactObject(request.params, ["instanceNonce", "revision"]) ||
        request.params.instanceNonce !== instanceNonce ||
        typeof request.params.revision !== "string"
      ) {
        errorResponse(socket, id, "INVALID_PARAMS", "数据目录切换请求无效");
        return;
      }
      const impact = createStopImpact({
        runs: workRunCoordinator.listRuns(),
        instanceNonce: `${instanceNonce}:${lifecycleGeneration}`,
      });
      if (
        activeRuntimeRequests !== 1 ||
        impact.totalCount !== 0 ||
        impact.revision !== request.params.revision
      ) {
        errorResponse(socket, id, "SERVICE_MAINTENANCE_BUSY", "Service 正忙，请稍后重试");
        return;
      }
      try {
        workRunCoordinator.quiesceIfIdle();
      } catch {
        errorResponse(socket, id, "SERVICE_MAINTENANCE_BUSY", "Service 正忙，请稍后重试");
        return;
      }
      maintenanceQuiesced = true;
      await learningService.close();
      await conditionWatchService.close();
      await proactiveScheduler.close();
      await proactiveService.close();
      await proactiveScheduler.waitForIdle();
      result = { quiesced: true, instanceNonce };
    } else if (request.method === "service.stop") {
      result = { stopping: true };
    } else {
      errorResponse(socket, id, "UNKNOWN_METHOD", `未知方法: ${String(request.method)}`);
      return;
    }

    const publicProfile = (profile) => ({ ...profile, backendId: profile.backendId });
    if (request.method === "profile.list")
      result = { ...result, profiles: result.profiles.map(publicProfile) };
    else if (request.method === "agent.lifecycle.list")
      result = {
        ...result,
        agents: result.agents.map((item) => ({ ...item, profile: publicProfile(item.profile) })),
      };
    else if (
      (AGENT_LIFECYCLE_METHOD_SET.has(request.method) ||
        PROFILE_SERVICE_METHOD_SET.has(request.method)) &&
      result.profile
    )
      result = { ...result, profile: publicProfile(result.profile) };
    const maxFrameBytes =
      request.method === "inspiration.executions"
        ? INSPIRATION_HISTORY_MAX_RESPONSE_BYTES
        : MAX_FRAME_BYTES;
    // A file preview or long run summary may already fill the IPC frame.
    // Keep the canonical detail readable even when the optional rows do not fit.
    const usageOwner =
      request.method === "run.get"
        ? result
        : request.method === "followUp.detail"
          ? result.item?.tracking?.lastRun
          : null;
    if (
      usageOwner?.usageBreakdown &&
      Buffer.byteLength(JSON.stringify({ id, ok: true, result })) + 1 > maxFrameBytes
    )
      delete usageOwner.usageBreakdown;
    writeResponse(socket, { id, ok: true, result }, true, maxFrameBytes);
    if (request.method === "service.stop") {
      setImmediate(() => {
        void api.stop().catch(reportStopFailure);
      });
    }
  }

  function acceptSocket(socket) {
    sockets.add(socket);
    let buffered = Buffer.alloc(0);
    let terminal = false;
    let frameTimer = null;
    const clearFrameTimer = () => {
      if (frameTimer) clearTimeout(frameTimer);
      frameTimer = null;
    };
    const armFrameTimer = () => {
      clearFrameTimer();
      const timer = setTimeout(() => {
        // After a blocked turn, expired timers run before sockets are read.
        // Let bytes that already arrived reach onData (poll phase) first.
        setImmediate(() => {
          if (frameTimer !== timer || terminal || socket.destroyed) return;
          terminal = true;
          buffered = Buffer.alloc(0);
          errorResponse(socket, null, "FRAME_TIMEOUT", "请求帧接收超时", true);
        });
      }, frameTimeoutMs);
      frameTimer = timer;
    };
    armFrameTimer();
    attachAcceptedSocketErrorGuard(socket, () => {
      // 对端 reset/EPIPE 是连接级失败，不能升级成 Service 未捕获异常。
      terminal = true;
      clearFrameTimer();
    });
    const onClose = () => {
      terminal = true;
      clearFrameTimer();
      sockets.delete(socket);
      inFlightSockets.delete(socket);
    };
    const onEnd = () => {
      clearFrameTimer();
      if (terminal || socket.destroyed) return;
      terminal = true;
      if (buffered.length > 0) {
        buffered = Buffer.alloc(0);
        errorResponse(socket, null, "INCOMPLETE_FRAME", "连接在 JSONL 帧完成前结束", true);
      } else {
        socket.end();
      }
    };
    const onData = (chunk) => {
      if (terminal) return;
      clearFrameTimer();
      buffered = Buffer.concat([buffered, chunk]);
      while (true) {
        const newline = buffered.indexOf(0x0a);
        if (newline < 0) {
          if (buffered.length > MAX_FRAME_BYTES) {
            terminal = true;
            buffered = Buffer.alloc(0);
            errorResponse(socket, null, "FRAME_TOO_LARGE", "请求帧超过上限", true);
          } else {
            armFrameTimer();
          }
          return;
        }
        const frame = buffered.subarray(0, newline);
        buffered = buffered.subarray(newline + 1);
        if (frame.length > MAX_FRAME_BYTES) {
          terminal = true;
          errorResponse(socket, null, "FRAME_TOO_LARGE", "请求帧超过上限", true);
          return;
        }
        let request;
        try {
          request = JSON.parse(frame.toString("utf8"));
        } catch {
          terminal = true;
          errorResponse(socket, null, "MALFORMED_JSON", "请求不是有效 JSON", true);
          return;
        }
        if (buffered.length > 0) {
          terminal = true;
          buffered = Buffer.alloc(0);
          errorResponse(socket, null, "MULTIPLE_REQUESTS", "单连接只允许一个 JSONL 请求", true);
          return;
        }
        terminal = true;
        clearFrameTimer();
        if (request && request.method === "mcp.runtime.bridge.open") {
          socket.pause();
          socket.off("data", onData);
          socket.off("end", onEnd);
          void Promise.resolve()
            .then(() => openMcpRuntimeBridge(socket, request))
            .catch((error) => handleMcpError(socket, null, error, request.method));
          return;
        }
        activeRuntimeRequests += 1;
        const inFlight = Promise.resolve()
          .then(() =>
            runtimeManager.withActivity
              ? runtimeManager.withActivity(() => handleRequest(socket, request))
              : handleRequest(socket, request),
          )
          .catch(() => handleInternalError(socket, request))
          // A normal response remains in-flight until the socket close confirms
          // write callback + EOF. An already-disconnected peer has no response
          // left to drain, and its close event may have preceded this microtask.
          .finally(() => {
            activeRuntimeRequests -= 1;
            if (socket.destroyed) inFlightSockets.delete(socket);
          });
        inFlightSockets.add(socket);
        void inFlight;
        return;
      }
    };
    socket.on("close", onClose);
    socket.on("end", onEnd);
    socket.on("data", onData);
  }

  const api = {
    hookStore,
    hookService,
    hookRunner,
    hookProcessHost,
    productStore,
    secretStore,
    mcpCryptoBroker,
    runtimeConfigWriter,
    providerRuntimeBridge,
    providerService,
    runtimePool,
    codexRuntimeAdapter,
    grokBuildRuntimePool,
    grokBuildRuntimeAdapter,
    antigravityRuntimePool,
    antigravityRuntimeAdapter,
    piRuntimePool,
    piRuntimeAdapter,
    claudeCodeRuntimePool,
    claudeCodeRuntimeAdapter,
    openCodeRuntimePool,
    openCodeRuntimeAdapter,
    deepSeekHarnessRuntimePool,
    deepSeekHarnessRuntimeAdapter,
    runtimeManager,
    runtimeAccountAdmission,
    runtimeAccountServiceController,
    runtimeSessionOwnershipStore,
    runtimeMcpGateIssuer,
    accountAuthStateStore,
    accountAuthManager,
    profileServiceController,
    agentLifecycleServiceController,
    agentArchiveRetention,
    chatSessionStore,
    agentDefinitionStore,
    transcriptStore,
    memoryStore,
    memoryEngine,
    memoryProvenanceStore,
    memoryProvenanceService,
    memoryCandidateStore,
    memoryCandidateService,
    codexMemoryImportService,
    conversationRecallService,
    nativeMemorySemanticService,
    nativeSkillStore,
    runtimeSkillStore,
    nativeMcpStore,
    mcpConnectorController,
    larkCliConnectorController,
    officialSkillConnectorController,
    appleDeviceController,
    appleDeviceApprovalBroker,
    get mcpExternalToolService() {
      return mcpExternalToolService;
    },
    get connectorRuntime() {
      return null;
    },
    get connectorController() {
      return null;
    },
    nativeMcpClientManager,
    systemHostController,
    computerUseController,
    browserUseController,
    toolRegistry,
    permissionEngine,
    federationCoordinator,
    backgroundTaskStore,
    backgroundTaskService,
    federationMcpSessionManager,
    contextSnapshotStore,
    conversationCheckpointStore,
    contextCompiler,
    agentHarnessServiceController,
    tokenUsageStore,
    pendingCommandInbox,
    workDispatcher,
    nativeRuntimeConfig,
    nativeMemoryConfig,
    chatUiStore,
    pageController,
    nativeMemorySharingConfig,
    startupGate,
    nativeKanbanStore,
    inspirationStore,
    proactiveStore,
    conditionWatchStore,
    conditionWatchService,
    groupChatStore,
    groupChatDriver,
    groupChatService,
    groupMemberDirectory,
    proactiveService,
    learningStore,
    learningService,
    proactiveScheduler,
    inspirationService,
    kanbanRunService,
    nativeCronStore,
    codexAutomationController,
    codexDesktopSessionController,
    cronReportIndex,
    nativeCronScheduler,
    domainWorkRunExecutor,
    get nativeDomainServiceController() {
      return nativeDomainServiceController;
    },
    get mcpProductToolController() {
      return mcpProductToolController;
    },
    get workRunCoordinator() {
      return workRunCoordinator;
    },
    get chatServiceController() {
      return chatServiceController;
    },

    getDomainAvailability() {
      return domainAvailabilitySnapshot();
    },

    appendEvent(type, payload) {
      return eventBuffer.append(type, payload);
    },

    start() {
      if (lifecycleState === "started") return Promise.resolve(api);
      if (lifecycleState === "starting") return startPromise;
      if (lifecycleState === "stopping") {
        return Promise.reject(serviceError("SERVICE_STOPPING", "Service 正在停止"));
      }
      if (lifecycleState === "stop_failed") return stopping;

      lifecycleState = "starting";
      codexDesktopSessionController.openDiscovery?.();
      chatPreparation.open();
      sendLatency.open?.();
      recoveryDiagnosticWritten = false;
      const generation = ++lifecycleGeneration;
      // 先发布 singleflight promise，再在下一个 microtask 进入 startup；这样即使
      // 注入的底层实现同步重入 stop，也一定能等待并 fence 这一代启动。
      const currentStart = Promise.resolve().then(async () => {
        let acquiredLock;
        let connectorRetirementError = null;
        try {
          assertStartGeneration(generation);
          if (defaultCoordinatorRetired && !options.workRunCoordinator) {
            workRunCoordinator = createDefaultWorkRunCoordinator();
            pageController.coordinator = workRunCoordinator;
            defaultCoordinatorRetired = false;
          }
          if (defaultControllerRetired && !options.chatServiceController) {
            chatServiceController = createDefaultChatServiceController(workRunCoordinator);
            defaultControllerRetired = false;
          }
          if (defaultDomainControllerRetired && !options.nativeDomainServiceController) {
            const replacement = createDefaultNativeDomainServiceController();
            nativeDomainServiceController = replacement.controller;
            nativeDomainServiceControllerOwnerToken = replacement.ownerToken;
            defaultDomainControllerRetired = false;
          }
          if (defaultMcpProductToolControllerRetired && !options.mcpProductToolController) {
            const replacement = createDefaultMcpProductToolController();
            mcpProductToolController = replacement.controller;
            mcpProductToolControllerOwnerToken = replacement.ownerToken;
            defaultMcpProductToolControllerRetired = false;
          }
          activeDomainControllerOwnerToken = nativeDomainServiceControllerOwnerToken;
          activeMcpProductToolControllerOwnerToken = mcpProductToolControllerOwnerToken;
          domainFatalReports.kanban = null;
          domainFatalReports.cron = null;
          mcpProductFatalReport = null;
          startupFatal = null;
          // cache 必须先逐段拒绝 symlink，再允许创建其下 runtime；否则递归 mkdir
          // 会先穿透攻击者链接并污染链接目标。
          ensurePrivateDirectoryTree(paths.cacheDir, paths.trustedRoot);
          ensurePrivateDirectoryTree(paths.stateDir, paths.trustedRoot);
          ensurePrivateDirectoryTree(paths.profileDir, paths.trustedRoot);
          ensurePrivateDirectoryTree(paths.runtimeDir, paths.trustedRoot);
          acquiredLock = await acquireInstanceLock(paths.lockPath, {
            paths,
            instanceNonce,
            getProcessIdentity,
            lockProbeTimeoutMs,
            protocolVersion: PROTOCOL_VERSION,
            fs: options.lockFs,
          });
          lockFd = acquiredLock.fd;
          ownedLockIdentity = {
            dev: acquiredLock.identity.dev,
            ino: acquiredLock.identity.ino,
          };
          // stop 可能在 lock acquisition 挂起期间到达；先登记刚取得的所有权，
          // 再过 generation fence，确保取消路径能关闭 fd 并只删除自己的 inode。
          assertStartGeneration(generation);
          if (!options.productStore) assertCurrentStorageBaseline(paths);
          const volumeIdentityReady = shoggothMemory?.prewarmVolumeIdentity();
          // 独占 lock 已证明没有合法 Service 持有这个 endpoint，清理崩溃遗留 socket。
          const staleSocketStat = rejectSymlink(paths.socketPath);
          if (staleSocketStat) fs.unlinkSync(paths.socketPath);
          if (!options.productStore && !options.chatSessionStore)
            recoverStalePersistentWriterLeases(paths);
          assertStartGeneration(generation);
          // The one-time cutover snapshot must precede every Store and recovery
          // writer. Failure isolates Connectors; ordinary Service startup remains
          // available, and the old platform is never instantiated.
          try {
            markLegacyPluginPlatformRetired(paths, { activeServiceLock: ownedLockIdentity });
          } catch (error) {
            connectorRetirementError = connectorPublicError(error).code;
          }
          if (memoryProviderOwnerRpc) {
            memoryProviderOwnerGeneration = generation;
            memoryProviderOwnerRpc.recoverStoppedOwners(acquiredLock.replacedOwner);
          }
          // 单实例锁取得后才打开 Store，确保整个产品状态只有 Service 这一位 writer。
          // 同步启动外部安全校验（mcpCryptoBroker 的 App codesign+mcp-crypto 进程、
          // nativeMcpStore 的桌面预设异步 codesign），在已有 snapshot 的常规启动路径
          // 上将无密钥依赖的 Store/记忆/SQLite 初始化与外部子进程校验并行重叠。
          mcpCryptoBrokerOpened = true;
          const mcpCryptoOpening = (() => {
            try {
              return Promise.resolve(mcpCryptoBroker.open({ generation }));
            } catch (error) {
              return Promise.reject(error);
            }
          })();
          mcpCryptoOpening.catch(() => {});
          nativeMcpStoreOpened = true;
          const nativeMcpOpening =
            typeof nativeMcpStore.openAsync === "function"
              ? nativeMcpStore.openAsync()
              : Promise.resolve().then(() => nativeMcpStore.open());
          nativeMcpOpening.catch(() => {});
          const canOverlapWithCrypto =
            !options.productStore &&
            !options.secretStore &&
            typeof productStore.ensureDefaultProfile === "function" &&
            typeof paths.stateSnapshotPath === "string" &&
            Boolean(lstatIfExists(paths.stateSnapshotPath));
          const syncToolsGeneratedView = (profileId, revision, content) => {
            try {
              if (typeof agentDefinitionStore.readGeneratedView === "function") {
                const existing = agentDefinitionStore.readGeneratedView(profileId, "TOOLS");
                if (existing && existing.revision === revision && existing.content === content)
                  return;
              }
            } catch {
              /* missing or corrupt generated view -> rewrite below */
            }
            agentDefinitionStore.writeGeneratedView({
              profileId,
              kind: "TOOLS",
              revision,
              content,
            });
          };
          const toolsRevision =
            typeof toolRegistry.toolsMarkdown === "function" &&
            typeof toolRegistry.revision === "string"
              ? toolRegistry.revision
              : null;
          const toolsContent = toolsRevision !== null ? toolRegistry.toolsMarkdown() : null;
          const openProductBootstrap = ({ deferDefaultProfile }) => {
            storeOpened = true;
            if (deferDefaultProfile) productStore.open({ deferDefaultProfile: true });
            else productStore.open();
            // Open before profile-retention recovery, which purges cross-store
            // references. This does not activate learning or read task evidence.
            try {
              learningStore.open();
              learningStoreOpened = true;
              // Usage remains observable when learning is off. This watches
              // terminal metadata only; it never scans content or requests a model.
              unsubscribeLearningUsage = workDispatcher.subscribeChanges((run) => {
                if (learningStore.db) learningStore.settleRun(run.id, run.status);
              });
            } catch (error) {
              console.error(
                `[agent-service] learning store unavailable: ${error?.code || "UNKNOWN"}`,
              );
            }
            automationWorkRunStore.open();
            // OpenConnector state is retained byte-for-byte; no old store or sidecar is opened.
            try {
              markOpenConnectorRetired(paths);
            } catch (error) {
              console.error(
                `[agent-service] OpenConnector retirement receipt unavailable: ${error?.code || "UNKNOWN"}`,
              );
            }
            nativeRuntimeConfig.open();
            nativeMemoryConfig.open();
            nativeMemorySharingConfig.open();
            if (memoryProviderOwnerRpc)
              memoryProviderOwnerRpc.open(readProcessStartedAt(process.pid));
            assertStartGeneration(generation);
            // A damaged record only stops built-in Agent creation; recreating an
            // Agent the user deleted would be worse than creating none.
            try {
              builtinAgentState.open();
            } catch {
              console.error("[agent-service] built-in Agent state isolated: unavailable");
            }
          };
          const openSecretStoresAndAccounts = async () => {
            assertStartGeneration(generation);
            secretStoreOpened = true;
            await secretStore.open();
            assertStartGeneration(generation);
            // Temporary projection failure does not close history/result services.
            try {
              await temporarySecrets.open();
              if (lifecycleGeneration !== generation) {
                try {
                  await temporarySecrets.close();
                } catch {}
                assertStartGeneration(generation);
              }
              await secretExecution.open();
              if (lifecycleGeneration !== generation) {
                try {
                  await secretExecution.close();
                } catch {}
                try {
                  await temporarySecrets.close();
                } catch {}
                assertStartGeneration(generation);
              }
              modelSecretGateway.reset();
              externalModelProjection.reset();
            } catch (error) {
              if (lifecycleGeneration !== generation) throw error;
              runtimeTelemetry.record("secret.startup.unavailable", {
                code: error?.code || "SECRET_PROCESSING_UNAVAILABLE",
              });
            }
            assertStartGeneration(generation);
          };
          const ensureProfileNonCryptoAssets = async (profiles, { initial }) => {
            const profileIds = profiles.map((profile) => profile.id);
            if (initial) {
              runtimeSessionOwnershipStoreOpened = true;
              runtimeSessionOwnershipStore.open();
              if (typeof permissionEngine.open === "function") {
                permissionEngine.open(profileIds);
                permissionEngineOpened = true;
              }
              nativeSkillStoreOpened = true;
              await nativeSkillStore.open(profileIds);
              larkCliConnectorController.open();
              officialSkillConnectorController.open();
              appleDeviceApprovalBroker.open(generation);
              appleDeviceController.open();
              browserUseControllerOpened = true;
              await browserUseController.open();
              if (computerUseController) {
                computerUseControllerOpened = true;
                await computerUseController.open();
              }
              assertStartGeneration(generation);
              agentDefinitionStoreOpened = true;
              await agentDefinitionStore.open();
              agentFileStore.open();
            } else if (profileIds.length > 0) {
              if (typeof permissionEngine.ensureProfile === "function") {
                for (const id of profileIds) permissionEngine.ensureProfile(id);
              }
              if (typeof nativeSkillStore.ensureProfile === "function") {
                for (const id of profileIds) nativeSkillStore.ensureProfile(id);
              }
            }
            for (const profile of profiles) {
              installAgentDocuments(profile);
              try {
                agentFileStore.ensureProfile(profile.id);
              } catch {
                console.error("[agent-service] Agent file directory unavailable");
              }
              if (toolsRevision !== null)
                syncToolsGeneratedView(profile.id, toolsRevision, toolsContent);
            }
          };
          const yieldToStartupLoop = () => new Promise((resolve) => setImmediate(resolve));
          const openNonCryptoRuntimeStores = async (memoryProfiles) => {
            assertStartGeneration(generation);
            memoryStoreOpened = true;
            await memoryStore.open();
            memoryProvenanceStoreOpened = true;
            await memoryProvenanceStore.open();
            memoryEngineOpened = true;
            if (shoggothMemory) {
              // Read owners must be ready before activating migrated facts.
              chatSessionStoreOpened = true;
              await chatSessionStore.open();
              inspirationStoreOpened = true;
              await inspirationStore.open();
              transcriptStoreOpened = true;
              await transcriptStore.open();
            }
            // Yield to libuv I/O/SIGCHLD phase before heavy sync SQLite/memory opens so
            // parallel codesign completions immediately spawn mcp-crypto without waiting.
            await yieldToStartupLoop();
            await volumeIdentityReady;
            assertStartGeneration(generation);
            await memoryEngine.open(memoryProfiles.map((profile) => profile.id));
            shoggothMemory?.insights?.reconcile();
            contextSnapshotStoreOpened = true;
            await contextSnapshotStore.open();
            assertStartGeneration(generation);
            tokenUsageStoreOpened = true;
            await tokenUsageStore.open();
            assertStartGeneration(generation);
            if (!chatSessionStoreOpened) {
              chatSessionStoreOpened = true;
              await chatSessionStore.open();
            }
            if (!inspirationStoreOpened) {
              inspirationStoreOpened = true;
              inspirationStore.open();
            }
            await yieldToStartupLoop();
            assertStartGeneration(generation);
            proactiveStoreOpened = true;
            proactiveStore.open();
            await yieldToStartupLoop();
            assertStartGeneration(generation);
            try {
              conditionWatchStore.open();
              conditionWatchStoreOpened = true;
            } catch (error) {
              logConditionWatchError(error);
            }
            // 群库打不开（损坏，或由更新版本的 App 写出）只让群聊不可用，不拖垮整个 Service：
            // group.* 返回 GROUP_CHAT_UNAVAILABLE，驱动不启动，库文件保持原样。
            try {
              groupChatStore.open();
              groupChatStoreOpened = true;
            } catch (error) {
              console.error(
                `[agent-service] group chat store unavailable: ${error?.code || "UNKNOWN"}`,
              );
            }
            hookStoreOpened = true;
            hookStore.open();
            hookProcessHost.open();
            hookRunner.open();
            await hookProcessHost.recoverWorkers();
            await hookProcessHost.verify();
            hookRunner.recoverObservers();
            assertStartGeneration(generation);
            if (!transcriptStoreOpened) {
              transcriptStoreOpened = true;
              await transcriptStore.open();
            }
            // Connection-request storage failure is isolated from ordinary chat.
            try {
              chatUiStore.open();
              chatUiStoreOpened = true;
            } catch (error) {
              console.error(
                `[agent-service] chat UI store unavailable: ${error?.code || "UNKNOWN"}`,
              );
            }
            pageController.open();
            assertStartGeneration(generation);
            conversationCheckpointStoreOpened = true;
            await conversationCheckpointStore.open();
          };
          const openExternalCredentialRpcs = async () => {
            // Construct only after the Service created and validated its private
            // state root. The optional factory is trusted Node composition for
            // isolated tests, never an IPC parameter or product configuration.
            const hostResourcesRoot =
              options.packaged === true
                ? path.join(
                    options.resourcesPath || process.resourcesPath,
                    "external-plugin-host-patches",
                  )
                : path.join(__dirname, "..", "..", "resources", "external-plugin-host-patches");
            externalProviderWriterVerifier = (
              options.externalProviderWriterVerifierFactory || createExternalProviderWriterVerifier
            )({
              paths,
              resourcesRoot: hostResourcesRoot,
            });
            if (
              !externalProviderWriterVerifier ||
              typeof externalProviderWriterVerifier.verify !== "function" ||
              typeof externalProviderWriterVerifier.close !== "function"
            ) {
              throw serviceError(
                "EXTERNAL_PROVIDER_CREDENTIAL_VERIFIER_INVALID",
                "受管凭据核验未就绪",
              );
            }
            externalProviderCredentialGeneration = generation;
            externalProviderCredentialRpcOpened = true;
            await externalProviderCredentialRpc.open();
            await openClawAuthProfileCredentialRpc.open();
            assertStartGeneration(generation);
          };
          const finalizeProductAccounts = async () => {
            for (const entry of runtimeExtensions) {
              const runtime = entry.envelope.manifest.runtime,
                id = `extension-${runtime}`;
              if (!productStore.getRuntimeAccount(id))
                productStore.putRuntimeAccount({
                  id,
                  runtime,
                  kind: "shoggoth-managed",
                  installationKind: "system",
                  homeKind: "managed-shared",
                  providerRef: null,
                  isDefault: false,
                  createdAt: null,
                  updatedAt: null,
                });
            }
            if (options.builtinCliProfiles === true && builtinAgentState.opened) {
              ensureBuiltinCliAgentProfiles(
                productStore,
                installedBuiltinAccountIds(),
                builtinAgentState,
                {
                  beforeCreate: beforeCreateBuiltinAgentProfile,
                },
              );
            }
            await reconcileProviderCredentialSecrets({ productStore, secretStore });
            assertStartGeneration(generation);
          };

          runtimeMcpGateIssuerOpened = true;
          await runtimeMcpGateIssuer.open();
          assertStartGeneration(generation);

          if (canOverlapWithCrypto) {
            // Overlap mcp-crypto subprocess spawn + secret store decryption with
            // non-crypto SQLite/memory/hook initialization so codesign #1, mcp-crypto,
            // codesign #2, and gwscli codesign all finish in parallel.
            const secretStoresOpening = mcpCryptoOpening.then(() => {
              assertStartGeneration(generation);
              return openSecretStoresAndAccounts();
            });
            secretStoresOpening.catch(() => {});
            openProductBootstrap({ deferDefaultProfile: true });
            const preCryptoProfiles =
              typeof productStore.listAgentProfiles === "function"
                ? productStore.listAgentProfiles()
                : [];
            const preCryptoProfileIds = new Set(preCryptoProfiles.map((profile) => profile.id));
            await yieldToStartupLoop();
            assertStartGeneration(generation);
            await ensureProfileNonCryptoAssets(preCryptoProfiles, { initial: true });
            await openNonCryptoRuntimeStores(preCryptoProfiles);
            await Promise.all([secretStoresOpening, nativeMcpOpening]);
            assertStartGeneration(generation);
            productStore.ensureDefaultProfile();
            await finalizeProductAccounts();
            const postCryptoProfiles =
              typeof productStore.listAgentProfiles === "function"
                ? productStore.listAgentProfiles()
                : [];
            const newlyAddedProfiles = postCryptoProfiles.filter(
              (profile) => !preCryptoProfileIds.has(profile.id),
            );
            if (newlyAddedProfiles.length > 0) {
              await ensureProfileNonCryptoAssets(newlyAddedProfiles, { initial: false });
              if (shoggothMemory) {
                for (const profile of newlyAddedProfiles) {
                  try {
                    await shoggothMemory.ensureProfile(profile.id);
                  } catch (error) {
                    if (error?.code !== "RECALL_POLICY_UNAVAILABLE") throw error;
                  }
                }
              }
            }
            await openExternalCredentialRpcs();
            nativeMcpClientManager.open?.();
            mcpOAuthClient.open?.();
            mcpConnectorController.open();
            await officialSkillConnectorController.retireRemovedProviders();
          } else {
            await mcpCryptoOpening;
            assertStartGeneration(generation);
            await openSecretStoresAndAccounts();
            openProductBootstrap({ deferDefaultProfile: false });
            await finalizeProductAccounts();
            await openExternalCredentialRpcs();
            const allProfiles =
              typeof productStore.listAgentProfiles === "function"
                ? productStore.listAgentProfiles()
                : [];
            await ensureProfileNonCryptoAssets(allProfiles, { initial: true });
            await nativeMcpOpening;
            assertStartGeneration(generation);
            nativeMcpClientManager.open?.();
            mcpOAuthClient.open?.();
            mcpConnectorController.open();
            await officialSkillConnectorController.retireRemovedProviders();
            await openNonCryptoRuntimeStores(allProfiles);
          }

          assertStartGeneration(generation);
          domainAvailability.kanban = { available: true, reason: null };
          domainAvailability.cron = { available: true, reason: null };
          try {
            nativeKanbanStoreOpened = true;
            await nativeKanbanStore.open();
            // 每个启用 Agent 都需要稳定的原生任务入口；已有任意用户 Board 时保持原样。
            if (!options.nativeKanbanStore) {
              ensureDefaultAgentBoards(productStore, nativeKanbanStore);
            } else {
              // 注入 Store 仍要执行启动健康探针，不能因跳过默认 Board bootstrap
              // 而漏掉 commit-uncertain / corruption。
              nativeKanbanStore.listBoards();
            }
          } catch (error) {
            const healthFailure = sanitizedDomainStartupHealthError("kanban", error);
            if (healthFailure) throw latchStartupFatal(generation, healthFailure);
            nativeKanbanStoreOpened = false;
            try {
              await nativeKanbanStore.close();
            } catch (cleanupError) {
              throw new AggregateError(
                [error, cleanupError],
                "NativeKanbanStore matcher 不可用且清理失败",
              );
            }
            domainAvailability.kanban = {
              available: false,
              reason: "sensitive_check_unavailable",
            };
          }
          assertStartGeneration(generation);
          try {
            nativeCronStoreOpened = true;
            await nativeCronStore.open();
            nativeCronStore.listJobs();
          } catch (error) {
            const healthFailure = sanitizedDomainStartupHealthError("cron", error);
            if (healthFailure) throw latchStartupFatal(generation, healthFailure);
            nativeCronStoreOpened = false;
            try {
              await nativeCronStore.close();
            } catch (cleanupError) {
              throw new AggregateError(
                [error, cleanupError],
                "NativeCronStore matcher 不可用且清理失败",
              );
            }
            domainAvailability.cron = {
              available: false,
              reason: "sensitive_check_unavailable",
            };
          }
          assertStartGeneration(generation);
          providerRuntimeOpened = true;
          await providerRuntimeBridge.open();
          assertStartGeneration(generation);
          if (typeof providerService.open === "function") {
            providerServiceOpened = true;
            await providerService.open();
            assertStartGeneration(generation);
          }
          accountAuthStateOpened = true;
          await accountAuthStateStore.open();
          assertStartGeneration(generation);
          accountAuthManagerOpened = true;
          await accountAuthManager.open();
          assertStartGeneration(generation);
          runtimeAccountServiceControllerOpened = true;
          await runtimeAccountServiceController.open();
          assertStartGeneration(generation);
          profileServiceControllerOpened = true;
          await profileServiceController.open();
          assertStartGeneration(generation);
          // Replayed archive operations need the Inbox before they can disable a Profile.
          pendingCommandInboxOpened = true;
          await pendingCommandInbox.open();
          assertStartGeneration(generation);
          agentArchiveRetention?.open();
          agentLifecycleServiceControllerOpened = true;
          await agentLifecycleServiceController.open();
          assertStartGeneration(generation);
          // First start with the record: Agents that already have conversations
          // were not just created, so they never receive a first greeting.
          if (builtinAgentState.opened && builtinAgentState.firstRun) {
            try {
              builtinAgentState.markGreeted([
                ...new Set(chatSessionStore.listSessions().map((session) => session.profileId)),
              ]);
            } catch {
              console.error("[agent-service] built-in Agent greeting record unavailable");
            }
          }
          sessionRuntimeController.auditPending();
          // Complete a journaled partial purge before domain recovery inspects
          // WorkRun/Card/Session references that may have been removed already.
          if (
            agentArchiveRetention &&
            typeof agentLifecycleServiceController.runMaintenance === "function"
          ) {
            await agentLifecycleServiceController.runMaintenance(() =>
              agentArchiveRetention.sweep({ resumeOnly: true }),
            );
          }
          assertStartGeneration(generation);
          refreshAgentNameLinks();
          for (const run of workDispatcher.listRuns({ status: "skipped" }))
            hookService.observeSkippedRun(run);
          for (const session of chatSessionStore.listSessions()) {
            hookService.observeSession(session, "session.created", null);
            if (session.status === "archived")
              hookService.observeSession(session, "session.closed", null);
            if (typeof transcriptStore.registerExistingSession === "function") {
              transcriptStore.registerExistingSession({
                profileId: session.profileId,
                sessionId: session.id,
              });
            } else {
              transcriptStore.ensureSession({
                profileId: session.profileId,
                sessionId: session.id,
              });
            }
          }
          // An accepted review receipt can survive a crash before its staged
          // MemoryStore items become active. Recover after session/transcript
          // stores open so every source is verified before promotion.
          if (typeof memoryCandidateService?.recoverProfile === "function") {
            // Startup may have just resumed a journaled archive purge. Do not
            // recreate that removed Profile's candidate directory from the
            // pre-purge list captured for MemoryEngine.open().
            for (const profile of productStore.listAgentProfiles()) {
              try {
                memoryCandidateService.recoverProfile(profile.id);
              } catch (error) {
                // A broken optional review queue leaves reviewed items hidden.
                // Primary MemoryStore failures still fail service startup.
                if (
                  !["MEMORY_CANDIDATE_UNAVAILABLE", "MEMORY_CANDIDATE_CORRUPT"].includes(
                    error?.code,
                  )
                ) {
                  throw error;
                }
              }
            }
          }
          // On first open (legacy MemoryEngine only), session evidence is not yet
          // readable. ShoggothMemoryService has no stale generated views (viewStatus
          // is always stale=false for unblocked profiles) and was already opened above.
          if (!shoggothMemory) {
            for (const profile of productStore.listAgentProfiles()) {
              const status = memoryEngine.viewStatus(profile.id);
              if (!status.stale) continue;
              try {
                memoryEngine.rebuildViews(profile.id);
              } catch (error) {
                if (error?.code !== "RECALL_POLICY_UNAVAILABLE") throw error;
              }
            }
          }
          assertStartGeneration(generation);
          // Only an unlocked, matching command plus a private execution record
          // can enter native reconciliation. Legacy/locked active runs retain
          // Product's restricted SERVICE_RESTARTED recovery, which is safe even
          // when the secret matcher is unavailable.
          const recoverableCommandRuns = new Set(
            pendingCommandInbox.isLocked?.() === true
              ? []
              : pendingCommandInbox
                  .list()
                  .filter((command) => ["pending", "dispatching"].includes(command.state))
                  .map((command) => command.runId),
          );
          const removeTerminalExecution =
            options.workRunCoordinator === undefined
              ? (runExecutionStore.createStartupRemover?.() ??
                ((run) => runExecutionStore.remove?.(run)))
              : null;
          for (const run of workDispatcher.listRuns()) {
            if (
              removeTerminalExecution &&
              ["completed", "failed", "canceled", "interrupted", "skipped"].includes(run.status)
            ) {
              // A crash after the Product terminal but before descriptor cleanup
              // must not retain an encrypted duplicate of the prompt forever.
              removeTerminalExecution(run);
            }
            if (!ACTIVE_WORK_RUN_STATUSES.has(run.status)) continue;
            if (["kanban", "cron", "inspiration"].includes(run.source)) continue;
            if (
              run.source === "watch" &&
              conditionWatchStoreOpened &&
              options.workRunCoordinator === undefined
            )
              continue;
            if (run.source === "chat" && run.status === "starting") continue;
            if (
              run.source === "chat" &&
              options.workRunCoordinator === undefined &&
              recoverableCommandRuns.has(run.id) &&
              (runExecutionStore.has?.(run) === true ||
                workRunCoordinator.hasHostMemoryTransaction?.(run) === true ||
                workRunCoordinator.hasCompletedPartialReview?.(run) === true)
            )
              continue;
            const recovered = workDispatcher.recoverActiveRunAfterServiceRestart(run.id);
            publishFederationTerminal(recovered, {
              status: recovered.status,
              resultSummary: recovered.resultSummary,
              errorCode: recovered.errorCode,
            });
          }
          assertStartGeneration(generation);
          if (typeof options.onWorkDispatcherReady === "function") {
            options.onWorkDispatcherReady(workDispatcher);
          }
          assertStartGeneration(generation);
          chatServiceControllerOpened = true;
          await chatServiceController.open();
          assertStartGeneration(generation);
          // Runtime recovery may immediately spawn the packaged MCP helper. Publish the
          // private transport first, while ordinary token APIs remain gated by `started`.
          token = writePrivateToken(paths.tokenPath);
          const tokenStat = fs.lstatSync(paths.tokenPath);
          ownedTokenIdentity = { dev: tokenStat.dev, ino: tokenStat.ino };
          const socketStat = rejectSymlink(paths.socketPath);
          if (socketStat) fs.unlinkSync(paths.socketPath);
          server = net.createServer({ allowHalfOpen: true }, acceptSocket);
          await new Promise((resolve, reject) => {
            const onError = (error) => reject(error);
            server.once("error", onError);
            server.listen(paths.socketPath, () => {
              server.off("error", onError);
              // listen 后必须常驻 error listener；否则运行期 accept/socket 错误会升级
              // 为 EventEmitter 的未捕获 "error" 并终止整个 Service 进程。
              server.on("error", (error) => {
                void reportRuntimeServerError(error);
              });
              resolve();
            });
          });
          assertStartGeneration(generation);
          fs.chmodSync(paths.socketPath, 0o600);
          const socketStatAfterListen = fs.lstatSync(paths.socketPath);
          ownedSocketIdentity = { dev: socketStatAfterListen.dev, ino: socketStatAfterListen.ino };
          mcpTransportReady = true;
          assertStartGeneration(generation);
          proactiveServiceOpened = true;
          proactiveService.activate();
          // Reattach pending watch runs only after their original event
          // grants are available. Dispatch still waits for Service readiness.
          if (
            conditionWatchStoreOpened &&
            workDispatcher
              .listRuns()
              .some((run) => run.source === "watch" && ACTIVE_WORK_RUN_STATUSES.has(run.status))
          ) {
            try {
              await conditionWatchService.prepareRecovery();
            } catch (error) {
              logConditionWatchError(error);
            }
          }
          workRunCoordinatorOpened = true;
          await workRunCoordinator.open();
          workRunCoordinator.recoverCronChatSessions?.();
          workRunCoordinatorReady = true;
          mcpConnectorController.agentSetup.changed();
          inspirationService.open();
          await proactiveService.open();
          // Resume only user-opted-in profiles. open() independently repeats
          // the consent guard, as do observation, model dispatch and publish.
          if (learningStoreOpened && learningStore.hasEnabledConsent()) learningService.open();
          for (const profile of productStore.listAgentProfiles())
            proactiveStore.ensureHeartbeatMonitor(profile.id);
          if (pendingInboxRecoveryNeeded) {
            await recoverUnlockedPendingCommands(generation);
          }
          assertStartGeneration(generation);
          if (domainAvailability.kanban.available) {
            kanbanRunServiceOpened = true;
            await kanbanRunService.open();
            // open 可同步返回但在同一 event-loop turn 发布 background fatal；ready 发布前
            // 留出一个有界观察点，让本代 latch 成为 startup 主错。
            await new Promise((resolve) => setImmediate(resolve));
          }
          assertStartGeneration(generation);
          if (domainAvailability.cron.available) {
            nativeCronSchedulerOpened = true;
            await nativeCronScheduler.open();
            await new Promise((resolve) => setImmediate(resolve));
          }
          proactiveSchedulerOpened = true;
          await proactiveScheduler.open();
          assertStartGeneration(generation);
          if (groupChatStoreOpened) await groupChatDriver.start();
          assertStartGeneration(generation);
          assertStartGeneration(generation);
          startedAt = Date.now();
          assertStartGeneration(generation);
          if (typeof options.onServerReady === "function") options.onServerReady(server);
          assertStartGeneration(generation);
          lifecycleState = "started";
          backgroundTaskService.open();
          void backgroundTaskService
            .recover()
            .catch(() => console.error("[agent-service] background task recovery deferred"));
          if (domainAvailability.cron.available) void cronReportIndex.rebuild();
          if (conditionWatchStoreOpened) {
            try {
              await conditionWatchService.open();
            } catch (error) {
              logConditionWatchError(error);
            }
          }
          if (isGroupCronDeliveryCurrent(generation)) {
            setImmediate(() => {
              const current = () => isGroupCronDeliveryCurrent(generation);
              if (current())
                void groupCronDelivery
                  .recover(current)
                  .catch(() =>
                    console.error("[agent-service] group Cron delivery recovery deferred"),
                  );
            });
          }
          stallMonitor.start();
          if (lifecycleState === "started" && lifecycleGeneration === generation)
            storageOptimization?.start();
          // Model validation and indexing run off the launch/admission path.
          // In packaged mode, yield a short window after `started` so the UI's
          // initial sessions/history burst finishes without embedding-worker or
          // memory-indexing CPU contention.
          const startMemorySemanticAndWarm = () => {
            if (lifecycleState !== "started" || lifecycleGeneration !== generation) return;
            void nativeMemorySemanticService.start().catch(() => {});
            for (const profile of productStore.listAgentProfiles()) {
              if (profile.enabled) {
                nativeMemorySemanticService.scheduleMemory(profile.id);
                conversationRecallService.scheduleWarm(profile.id);
              }
            }
          };
          if (options.packaged === true) {
            memorySemanticWarmTimer = setTimeout(() => {
              memorySemanticWarmTimer = null;
              startMemorySemanticAndWarm();
            }, 1_500);
            memorySemanticWarmTimer.unref?.();
          } else {
            startMemorySemanticAndWarm();
          }
          inspirationChatRecall.start();
          memoryCandidateAbortController = new AbortController();
          // Recover terminal callbacks lost at a crash, and page tails that
          // exceeded the previous bounded extraction wake.
          scheduleMemoryCandidateBacklog(15_000);
          codexMemoryImportAbortController = new AbortController();
          scheduleCodexMemoryImport(
            options.codexMemoryImportDelayMs ?? CODEX_MEMORY_IMPORT_DELAY_MS,
          );
          scheduleGrokMemoryImport();
          if (typeof agentLifecycleServiceController.runMaintenance === "function") {
            agentArchiveRetention?.start(
              (action) => agentLifecycleServiceController.runMaintenance(action),
              (error) => {
                if (
                  agentArchiveRetention.poisoned ||
                  error?.committedUncertain ||
                  /COMMIT_UNCERTAIN/u.test(error?.code || "")
                ) {
                  void reportRuntimeServerError(error);
                } else {
                  console.error("[agent-service] archived Agent cleanup deferred; will retry");
                }
              },
            );
          }
          // Unlock can land after the earlier startup recovery check but before
          // this state transition. Once `started` is visible, check the durable
          // flag again; later unlocks are handled directly by the callback.
          if (pendingInboxRecoveryNeeded) {
            void recoverUnlockedPendingCommands(generation).catch((error) =>
              reportRuntimeServerError(error),
            );
          }
          if (options.prewarmMcpAuth === true) {
            // 正式 App 首次打开后异步初始化后台凭据。crypto worker 与 Service
            // 事件循环隔离，因此系统钥匙串等待不会阻断 status/只读页面；失败
            // 仍由本 generation 的 sticky latch 保证只弹一次。
            // 打包模式下错开首屏连接窗口（350ms），避免刚就绪就拉起第二个
            // mcp-crypto + codesign 抢占首屏 sessions/history 突发 CPU，同时
            // 仍在打包态就绪契约窗口内完成凭据解锁。
            if (options.packaged === true) {
              prewarmMcpAuthTimer = setTimeout(() => {
                prewarmMcpAuthTimer = null;
                if (mcpAuthGenerationIsActive(generation)) {
                  void Promise.resolve(ensureMcpSessionManager()).catch(() => {});
                }
              }, 350);
              prewarmMcpAuthTimer.unref?.();
            } else {
              setImmediate(() => {
                if (mcpAuthGenerationIsActive(generation)) {
                  void Promise.resolve(ensureMcpSessionManager()).catch(() => {});
                }
              });
            }
          }
          return api;
        } catch (error) {
          if (lifecycleGeneration !== generation || lifecycleState !== "starting") {
            throw serviceError("SERVICE_START_CANCELED", "Service 启动已被停止请求取消");
          }
          const latchedStartupFatal =
            startupFatal?.generation === generation && startupFatal.error === error;
          lifecycleState = "stopping";
          lifecycleGeneration += 1;
          const cleanupPromise = cleanupService({ notify: false });
          stopping = cleanupPromise;
          try {
            await cleanupPromise;
            if (stopping === cleanupPromise) {
              stopping = null;
              lifecycleState = "stopped";
            }
          } catch (cleanupError) {
            lifecycleState = "stop_failed";
            // Startup background fatal 已是冻结、脱敏的本代主错。cleanup 仍完整执行，
            // 但其任意失败不得把 commit-uncertain/corrupt 语义或私密细节覆盖掉。
            if (latchedStartupFatal) throw error;
            const combined = new AggregateError(
              [error, ...(cleanupError.errors || [cleanupError])],
              "Service 启动失败且清理不完整",
            );
            combined.code = "SERVICE_START_FAILED";
            throw combined;
          }
          throw error;
        }
      });
      startPromise = currentStart;
      void currentStart.then(
        () => {
          if (startPromise === currentStart) startPromise = null;
        },
        () => {
          if (startPromise === currentStart) startPromise = null;
        },
      );
      return currentStart;
    },

    stop(stopOptions = {}) {
      if (lifecycleState === "stopping" || lifecycleState === "stop_failed") return stopping;
      const ownsInstance =
        server !== null ||
        lockFd !== null ||
        ownedSocketIdentity !== null ||
        ownedLockIdentity !== null ||
        storeOpened ||
        bridgeSockets.size > 0 ||
        secretStoreOpened ||
        externalProviderCredentialRpcOpened ||
        externalProviderWriterVerifier ||
        memoryProviderOwnerRpc?.opened ||
        mcpCryptoBrokerOpened ||
        mcpSessionManager ||
        providerRuntimeOpened ||
        providerServiceOpened ||
        accountAuthStateOpened ||
        accountAuthManagerOpened ||
        runtimeAccountServiceControllerOpened ||
        profileServiceControllerOpened ||
        agentLifecycleServiceControllerOpened ||
        chatSessionStoreOpened ||
        inspirationStoreOpened ||
        hookStoreOpened ||
        proactiveStoreOpened ||
        conditionWatchStoreOpened ||
        proactiveServiceOpened ||
        proactiveSchedulerOpened ||
        learningStoreOpened ||
        agentDefinitionStoreOpened ||
        transcriptStoreOpened ||
        memoryStoreOpened ||
        memoryEngineOpened ||
        permissionEngineOpened ||
        nativeSkillStoreOpened ||
        computerUseControllerOpened ||
        contextSnapshotStoreOpened ||
        pendingCommandInboxOpened ||
        chatServiceControllerOpened ||
        workRunCoordinatorOpened ||
        nativeKanbanStoreOpened ||
        kanbanRunServiceOpened ||
        nativeCronStoreOpened ||
        nativeCronSchedulerOpened;
      if (lifecycleState === "stopped" && !ownsInstance) return Promise.resolve();
      const pendingStart = lifecycleState === "starting" ? startPromise : null;
      lifecycleState = "stopping";
      lifecycleGeneration += 1;
      activeDomainControllerOwnerToken = null;
      activeMcpProductToolControllerOwnerToken = null;
      const currentStop = (async () => {
        if (pendingStart) await pendingStart.catch(() => {});
        await cleanupService(stopOptions);
      })();
      stopping = currentStop;
      void currentStop.then(
        () => {
          if (stopping !== currentStop) return;
          stopping = null;
          lifecycleState = "stopped";
        },
        () => {
          if (stopping === currentStop) lifecycleState = "stop_failed";
        },
      );
      return currentStop;
    },
  };

  function assertStartGeneration(generation) {
    if (lifecycleState !== "starting" || lifecycleGeneration !== generation) {
      throw serviceError("SERVICE_START_CANCELED", "Service 启动已被停止请求取消");
    }
    if (startupFatal?.generation === generation) throw startupFatal.error;
  }

  async function cleanupService(stopOptions = {}) {
    stallMonitor.stop();
    const storageStopped = storageOptimization?.stop();
    const errors = [];
    // Admission is already fenced by stop(). Revoke long-lived MCP channels
    // before awaiting any owned Connector shutdown or unrelated cleanup.
    for (const [socket, bridge] of bridgeSockets) {
      try {
        bridge.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        socket.destroy();
      } catch (error) {
        errors.push(error);
      }
    }
    bridgeSockets.clear();
    await storageStopped;
    await cliVersions.drain();
    const activeServer = server;
    server = null;
    let closePromise = Promise.resolve();
    if (activeServer) {
      closePromise = new Promise((resolve) => {
        try {
          activeServer.close((error) => {
            if (error) errors.push(error);
            resolve();
          });
        } catch (error) {
          errors.push(error);
          resolve();
        }
      });
    }
    // MCP bridges have already been revoked before asynchronous cleanup.
    // Connections without a dispatched request have nothing to drain and must
    // not hold shutdown open until their frame timer expires.
    for (const socket of sockets) {
      if (inFlightSockets.has(socket)) continue;
      try {
        socket.destroy();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await cronReportIndex.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      await chatPreparation.close();
    } catch (error) {
      errors.push(error);
    }
    mcpExternalToolService?.close();
    mcpExternalToolService = null;
    mcpExternalApprovalBroker = null;
    try {
      await codexDesktopSessionController.closeDiscovery?.();
    } catch (error) {
      errors.push(error);
    }
    larkCliConnectorController.stopAdmission();
    officialSkillConnectorController.stopAdmission();
    try {
      await officialSkillConnectorController.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      await larkCliConnectorController.close();
    } catch (error) {
      errors.push(error);
    }
    appleDeviceApprovalBroker.close();
    appleDeviceController.stopAdmission();
    try {
      await appleDeviceController.close();
    } catch (error) {
      errors.push(error);
    }
    mcpConnectorController.stopAdmission();
    try {
      await mcpConnectorController.close();
    } catch (error) {
      errors.push(error);
    }
    // Withdraw catalog admission now; join its actual tail after the memory
    // engine's provider shutdown, and before closing the credential store.
    memoryProviderOwnerGeneration = null;
    const memoryProviderOwnerClosing = memoryProviderOwnerRpc?.close() || Promise.resolve();
    memoryProviderOwnerClosing.catch(() => {});
    // Close publication authority before waiting for network/Runtime shutdown.
    backgroundTaskService.close();
    try {
      await learningService.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      await conditionWatchService.close();
    } catch (error) {
      errors.push(error);
    }
    if (proactiveSchedulerOpened) {
      proactiveSchedulerOpened = false;
      try {
        await proactiveScheduler.close();
      } catch (error) {
        errors.push(error);
      }
    }
    groupChatDriver.stop();
    groupNativeToolPreparation.stop();
    if (proactiveServiceOpened) {
      proactiveServiceOpened = false;
      try {
        await proactiveService.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await proactiveScheduler.waitForIdle();
    } catch (error) {
      errors.push(error);
    }
    if (memoryCandidateBacklogTimer) clearTimeout(memoryCandidateBacklogTimer);
    memoryCandidateBacklogTimer = null;
    if (prewarmMcpAuthTimer) clearTimeout(prewarmMcpAuthTimer);
    prewarmMcpAuthTimer = null;
    if (memorySemanticWarmTimer) clearTimeout(memorySemanticWarmTimer);
    memorySemanticWarmTimer = null;
    for (const timer of memoryConsolidationTimers.values()) clearTimeout(timer);
    memoryConsolidationTimers.clear();
    if (codexMemoryImportTimer) clearTimeout(codexMemoryImportTimer);
    if (grokMemoryImportTimer) {
      clearTimeout(grokMemoryImportTimer);
      grokMemoryImportTimer = null;
    }
    codexMemoryImportTimer = null;
    codexMemoryImportAbortController?.abort();
    codexMemoryImportAbortController = null;
    screenCompanion.close();
    memoryCandidateAbortController?.abort();
    memoryCandidateAbortController = null;
    memoryReviewService?.abortAll();
    if (agentArchiveRetention?.opened) {
      try {
        await agentArchiveRetention.close();
      } catch (error) {
        errors.push(error);
      }
    }
    mcpTransportReady = false;
    token = null;
    externalProviderCredentialGeneration = null;
    if (externalProviderCredentialRpcOpened) {
      externalProviderCredentialRpcOpened = false;
      try {
        await externalProviderCredentialRpc.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await openClawAuthProfileCredentialRpc.close();
      } catch (error) {
        errors.push(error);
      }
    }
    const retiredWriterVerifier = externalProviderWriterVerifier;
    externalProviderWriterVerifier = null;
    if (retiredWriterVerifier) {
      try {
        await retiredWriterVerifier.close();
      } catch (error) {
        errors.push(error);
      }
    }
    // Stop accepting first, then give already-dispatched requests one bounded
    // drain window to flush their single JSONL response. Idle/blocked clients
    // are still force-closed when the same close deadline expires.
    let closeTimer = null;
    try {
      await Promise.race([
        closePromise,
        new Promise((_, reject) => {
          closeTimer = setTimeout(() => {
            reject(serviceError("SERVICE_CLOSE_TIMEOUT", "Service server.close 超时"));
          }, closeTimeoutMs);
        }),
      ]);
    } catch (error) {
      errors.push(error);
    } finally {
      if (closeTimer) clearTimeout(closeTimer);
    }
    for (const socket of sockets) {
      try {
        socket.destroy();
      } catch (error) {
        errors.push(error);
      }
    }
    sockets.clear();
    inFlightSockets.clear();
    // 先封住周期触发与 Kanban 接管，再关闭 Coordinator；否则 stop 期间可能把新 Run
    // 送进已开始拆除的 Host 生命周期。
    if (nativeCronSchedulerOpened) {
      nativeCronSchedulerOpened = false;
      try {
        await nativeCronScheduler.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (kanbanRunServiceOpened) {
      kanbanRunServiceOpened = false;
      try {
        await kanbanRunService.close();
      } catch (error) {
        errors.push(error);
      }
    }
    inspirationService.close();
    if (!options.nativeDomainServiceController) defaultDomainControllerRetired = true;
    activeDomainControllerOwnerToken = null;
    if (!options.mcpProductToolController) defaultMcpProductToolControllerRetired = true;
    activeMcpProductToolControllerOwnerToken = null;
    if (runtimeAccountServiceControllerOpened) {
      runtimeAccountServiceControllerOpened = false;
      try {
        await runtimeAccountServiceController.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (profileServiceControllerOpened) {
      profileServiceControllerOpened = false;
      try {
        await profileServiceController.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (agentLifecycleServiceControllerOpened) {
      agentLifecycleServiceControllerOpened = false;
      try {
        await agentLifecycleServiceController.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (accountAuthManagerOpened) {
      accountAuthManagerOpened = false;
      try {
        await accountAuthManager.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (providerServiceOpened) {
      providerServiceOpened = false;
      try {
        await providerService.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (chatServiceControllerOpened) {
      chatServiceControllerOpened = false;
      try {
        await chatServiceController.close();
      } catch (error) {
        errors.push(error);
      }
      if (!options.chatServiceController) defaultControllerRetired = true;
    }
    if (workRunCoordinatorOpened) {
      workRunCoordinatorReady = false;
      pendingInboxRecoveryNeeded = false;
      pendingInboxRecovery = null;
      workRunCoordinatorOpened = false;
      try {
        await workRunCoordinator.close();
      } catch (error) {
        errors.push(error);
      }
      if (!options.workRunCoordinator) defaultCoordinatorRetired = true;
    }
    try {
      await workspaceExecutionService.close();
    } catch (error) {
      errors.push(error);
    }
    if (mcpSessionManager) {
      const activeMcpSessionManager = mcpSessionManager;
      mcpSessionManager = null;
      try {
        await activeMcpSessionManager.close();
      } catch (error) {
        errors.push(error);
      }
    }
    federationMcpSessionManager.reset();
    groupAdapterChannel.reset();
    // 正在进行的密钥库调用不能跨 lifecycle generation 发布 manager；不在 stop
    // 中等待它，避免 MCP 密钥库卡住拖死普通 Service 关闭/重启。
    mcpAuthInitAttempt = null;
    mcpAuthFailureGeneration = null;
    mcpAuthStorageFailureCode = null;
    if (mcpCryptoBrokerOpened) {
      externalModelProjection.close();
      try {
        await modelSecretGateway.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await secretExecution.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await temporarySecrets.close();
      } catch (error) {
        errors.push(error);
      }
      mcpCryptoBrokerOpened = false;
      try {
        await mcpCryptoBroker.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await runtimeManager.stopAll();
    } catch (error) {
      if (error?.code === "RUNTIME_ADAPTER_REGISTRY_STOP_FAILED" && Array.isArray(error.errors)) {
        errors.push(...error.errors);
      } else {
        errors.push(error);
      }
    }
    if (runtimeMcpGateIssuerOpened) {
      runtimeMcpGateIssuerOpened = false;
      try {
        await runtimeMcpGateIssuer.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (accountAuthStateOpened) {
      accountAuthStateOpened = false;
      try {
        await accountAuthStateStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (runtimeSessionOwnershipStoreOpened) {
      runtimeSessionOwnershipStoreOpened = false;
      try {
        await runtimeSessionOwnershipStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (providerRuntimeOpened) {
      providerRuntimeOpened = false;
      try {
        await providerRuntimeBridge.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (pendingCommandInboxOpened) {
      pendingCommandInboxOpened = false;
      try {
        await pendingCommandInbox.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (inspirationStoreOpened) {
      inspirationStoreOpened = false;
      try {
        inspirationChatRecall.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        inspirationStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (hookStoreOpened) {
      try {
        await hookRunner.close();
        hookService.nativeTools?.clear();
        hookService.preparedNative?.clear();
        hookWorkspaceWriters.close();
        hookStore.close();
        hookStoreOpened = false;
      } catch (error) {
        errors.push(error);
      }
    }
    if (proactiveStoreOpened) {
      proactiveStoreOpened = false;
      try {
        proactiveStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (conditionWatchStoreOpened) {
      conditionWatchStoreOpened = false;
      try {
        conditionWatchStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    unsubscribeLearningUsage?.();
    unsubscribeLearningUsage = null;
    if (learningStoreOpened) {
      learningStoreOpened = false;
      try {
        learningStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (groupChatStoreOpened) {
      groupChatStoreOpened = false;
      try {
        groupChatStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      conversationRecallService.close();
    } catch (error) {
      errors.push(error);
    }
    try {
      await nativeMemorySemanticService.close();
    } catch (error) {
      errors.push(error);
    }
    if (memoryProvenanceStoreOpened) {
      memoryProvenanceStoreOpened = false;
      try {
        memoryProvenanceStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (conversationCheckpointStoreOpened) {
      conversationCheckpointStoreOpened = false;
      try {
        await conversationCheckpointStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    await pageController.close();
    if (chatUiStoreOpened) {
      chatUiStoreOpened = false;
      try {
        chatUiStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (chatSessionStoreOpened) {
      if (transcriptStoreOpened) {
        transcriptStoreOpened = false;
        try {
          await transcriptStore.close();
        } catch (error) {
          errors.push(error);
        }
      }
      chatSessionStoreOpened = false;
      try {
        await chatSessionStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (transcriptStoreOpened) {
      transcriptStoreOpened = false;
      try {
        await transcriptStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (agentDefinitionStoreOpened) {
      try {
        await agentFileStore.close();
      } catch (error) {
        errors.push(error);
      }
      if (memoryEngineOpened) {
        memoryEngineOpened = false;
        try {
          await memoryEngine.close();
        } catch (error) {
          errors.push(error);
        }
      }
      if (memoryStoreOpened) {
        memoryStoreOpened = false;
        try {
          await memoryStore.close();
        } catch (error) {
          errors.push(error);
        }
      }
      agentDefinitionStoreOpened = false;
      try {
        await agentDefinitionStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (memoryEngineOpened) {
      memoryEngineOpened = false;
      try {
        await memoryEngine.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (memoryStoreOpened) {
      memoryStoreOpened = false;
      try {
        await memoryStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    // Catalog cleanup may still require the Product Profile catalog while it
    // joins an admitted mutation or uncertain provider retirement. Keep that
    // authority and SecretStore alive until its physical close has completed.
    try {
      await memoryProviderOwnerClosing;
    } catch (error) {
      errors.push(error);
    }
    if (contextSnapshotStoreOpened) {
      contextSnapshotStoreOpened = false;
      try {
        await contextSnapshotStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (nativeCronStoreOpened) {
      nativeCronStoreOpened = false;
      try {
        await nativeCronStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (nativeKanbanStoreOpened) {
      nativeKanbanStoreOpened = false;
      try {
        await nativeKanbanStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (permissionEngineOpened) {
      permissionEngineOpened = false;
      try {
        await permissionEngine.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (nativeSkillStoreOpened) {
      nativeSkillStoreOpened = false;
      try {
        await nativeSkillStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await nativeMcpClientManager.close();
    } catch (error) {
      errors.push(error);
    }
    if (browserUseControllerOpened) {
      browserUseControllerOpened = false;
      try {
        await browserUseController.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (nativeMcpStoreOpened) {
      nativeMcpStoreOpened = false;
      try {
        await nativeMcpStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (computerUseControllerOpened) {
      computerUseControllerOpened = false;
      try {
        await computerUseController.close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (storeOpened) {
      if (tokenUsageStoreOpened) {
        tokenUsageStoreOpened = false;
        try {
          await tokenUsageStore.close();
        } catch (error) {
          errors.push(error);
        }
      }
      storeOpened = false;
      try {
        automationWorkRunStore.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        productStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      await webSettings.close();
    } catch (error) {
      errors.push(error);
    }
    if (secretStoreOpened) {
      externalModelProjection.close();
      try {
        await modelSecretGateway.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await secretExecution.close();
      } catch (error) {
        errors.push(error);
      }
      try {
        await temporarySecrets.close();
      } catch (error) {
        errors.push(error);
      }
      secretStoreOpened = false;
      try {
        await secretStore.close();
      } catch (error) {
        errors.push(error);
      }
    }
    try {
      const tokenStat = cleanupLstatIfExists(paths.tokenPath);
      if (
        tokenStat &&
        ownedTokenIdentity &&
        tokenStat.dev === ownedTokenIdentity.dev &&
        tokenStat.ino === ownedTokenIdentity.ino
      ) {
        cleanupFs.unlinkSync(paths.tokenPath);
      }
    } catch (error) {
      errors.push(error);
    }
    await sendLatency.close();
    ownedTokenIdentity = null;
    try {
      const socketStat = cleanupLstatIfExists(paths.socketPath);
      if (
        socketStat &&
        ownedSocketIdentity &&
        socketStat.dev === ownedSocketIdentity.dev &&
        socketStat.ino === ownedSocketIdentity.ino
      ) {
        cleanupFs.unlinkSync(paths.socketPath);
      }
    } catch (error) {
      errors.push(error);
    }
    ownedSocketIdentity = null;
    if (lockFd !== null) {
      const ownedFd = lockFd;
      lockFd = null;
      try {
        cleanupFs.closeSync(ownedFd);
      } catch (error) {
        errors.push(error);
      }
      try {
        const lockStat = cleanupLstatIfExists(paths.lockPath);
        if (
          lockStat &&
          ownedLockIdentity &&
          lockStat.dev === ownedLockIdentity.dev &&
          lockStat.ino === ownedLockIdentity.ino
        ) {
          cleanupFs.unlinkSync(paths.lockPath);
        }
      } catch (error) {
        errors.push(error);
      }
    }
    ownedLockIdentity = null;
    if (stopOptions.notify !== false && typeof options.onStop === "function") {
      try {
        await options.onStop();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) {
      const aggregate = new AggregateError(errors, "Service stop 未能完整清理");
      aggregate.code = "SERVICE_STOP_FAILED";
      throw aggregate;
    }
  }

  return api;
}

module.exports = {
  MAX_FRAME_BYTES,
  PROTOCOL_VERSION,
  attachAcceptedSocketErrorGuard,
  candidateSessionForCompletedRun,
  createAgentService,
};
