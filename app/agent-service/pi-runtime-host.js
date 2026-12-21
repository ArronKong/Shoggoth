const { modelOnlyOutputError } = require("./runtime-model-only");
const { runtimeFailureDetail } = require("./runtime-failure-detail");
const { projectLedgerSession } = require("./runtime-ledger-content");
const { openRuntimeLedger, settledRuntimeSession } = require("./runtime-shared-ledger");
const { retireFailedSpawn, killStartedChild } = require("./failed-spawn");

const { imageAttachments } = require("./chat-attachments");
const { DEFAULT_MAX_FRAME_BYTES } = require("./pi-rpc-jsonl");

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { statIfExists, atomicWritePrivateFile, validatePrivateStat } = require("./private-file");
const { serviceError } = require("./security");
const { runtimeBinding } = require("./runtime-adapter");
const { validateResolvedEnvironment } = require("./runtime-account-resolver");
const { getModelCatalogCache, modelCatalogIdentity } = require("./model-catalog-cache");
const { piRuntimeContextUsage, unknownRuntimeContextUsage } = require("./runtime-context-usage");
const { safeSnapshot } = require("./codex-event-snapshot");
const { PiRpcProcess, createPiRpcRequestId } = require("./pi-rpc-process");
const { guardRuntimeTurnSubmission } = require("./runtime-turn-send-guard");
const { executionTimeoutMs, isExecutionTimeoutMs } = require("../execution-timeout");
const { PiRuntimeLedger, emptyPiUsage } = require("./pi-runtime-ledger");
const { normalizeRuntimeCommands, parseRuntimeCommand } = require("./runtime-commands");
const { classifyProviderFailure } = require("./runtime-provider-errors");
const { mergeNativeCommands, requireRuntimeCommand } = require("./native-cli-commands");
const PI_RPC_COMMANDS = normalizeRuntimeCommands([
  { name: "compact", description: "Compact conversation context", args: "[instructions]" },
  { name: "thinking", description: "Show or set thinking level", args: "[level]" },
  { name: "session", description: "Show session information and statistics" },
]);
const PRODUCT_CONFIRMATION_SELECT_PREFIX = "[[shoggoth-product-confirmation]]";
const {
  PI_RUNTIME,
  assertPiExtensionPath,
  buildPiRpcArgs,
  normalizePiPermissionPolicy,
  normalizePiWorkspace,
  parsePiModelRef,
  parsePiVersion,
  piModelRef,
  piWorkspaceShardId,
  resolvePiLaunch,
} = require("./pi-runtime-paths");

const PARENT_ENV_ALLOWLIST = Object.freeze([
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "PATH",
  "TMPDIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "NODE_USE_ENV_PROXY",
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANT_LING_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_BASE_URL",
  "AZURE_OPENAI_RESOURCE_NAME",
  "AZURE_OPENAI_API_VERSION",
  "AZURE_OPENAI_DEPLOYMENT_NAME_MAP",
  "DEEPSEEK_API_KEY",
  "NVIDIA_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "CEREBRAS_API_KEY",
  "XAI_API_KEY",
  "FIREWORKS_API_KEY",
  "TOGETHER_API_KEY",
  "BASETEN_API_KEY",
  "OPENROUTER_API_KEY",
  "AI_GATEWAY_API_KEY",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
  "MISTRAL_API_KEY",
  "MINIMAX_API_KEY",
  "MOONSHOT_API_KEY",
  "OPENCODE_API_KEY",
  "KIMI_API_KEY",
  "CLOUDFLARE_API_KEY",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_GATEWAY_ID",
  "QWEN_TOKEN_PLAN_API_KEY",
  "QWEN_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_REGION",
]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "interrupted", "canceled"]);
const AUTH_ERROR_PATTERN =
  /(?:auth|credential|api[ -]?key|login|sign[ -]?in|unauthorized|forbidden)/iu;

function toolCatalogStartupError(stderr, exitCode) {
  if (/^PI_TOOL_CATALOG_TOO_LARGE 262144\r?$/mu.test(stderr)) {
    const error = hostError(
      "PI_TOOL_CATALOG_TOO_LARGE",
      "Pi could not load the Shoggoth tool catalog within the transport capacity",
    );
    error.failure = {
      message: `Shoggoth 工具目录响应超过 262144 字节的传输上限。Pi 启动退出码为 ${exitCode}。`,
    };
    return error;
  }
  // Keep diagnostics from older extensions readable during upgrades.
  const marker =
    /^PI_TOOL_DESCRIPTION_TOO_LARGE ([a-z][a-z0-9_]{0,127}|-) ([1-9]\d{0,5}) ([1-9]\d{0,5})\r?$/mu.exec(
      stderr,
    );
  if (!marker) return null;
  const [, name, actual, limit] = marker;
  if (Number(actual) <= Number(limit) || Number(actual) > 256 * 1024) return null;
  // Only known Shoggoth tool identifiers and bounded numbers reach chat history.
  const known =
    require("./product-capability-manifest").productToolRisk(name) ||
    require("./product-tool-exposure").ENTRY_TOOL_NAMES.has(name);
  const tool = known ? `工具 ${name}` : "某个 Shoggoth 工具";
  const error = hostError(
    "PI_TOOL_DESCRIPTION_TOO_LARGE",
    "Pi could not load an oversized Shoggoth tool description",
  );
  error.failure = {
    message: `${tool}的说明为 ${actual} 字节，上限为 ${limit} 字节。Pi 启动退出码为 ${exitCode}。`,
  };
  return error;
}

const MAX_CONTROL_OUTPUT_BYTES = 1024 * 1024;
const MAX_CREDENTIAL_FILE_BYTES = 1024 * 1024;
const { MESSAGE_BYTES: MAX_ASSISTANT_TEXT_BYTES } = require("./runtime-capacity");
const MAX_MODELS = 512;
const PI_CREDENTIAL_ENV_KEYS = Object.freeze([
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "ANT_LING_API_KEY",
  "OPENAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "DEEPSEEK_API_KEY",
  "NVIDIA_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "CEREBRAS_API_KEY",
  "XAI_API_KEY",
  "FIREWORKS_API_KEY",
  "TOGETHER_API_KEY",
  "BASETEN_API_KEY",
  "OPENROUTER_API_KEY",
  "AI_GATEWAY_API_KEY",
  "ZAI_API_KEY",
  "ZAI_CODING_CN_API_KEY",
  "MISTRAL_API_KEY",
  "MINIMAX_API_KEY",
  "MOONSHOT_API_KEY",
  "OPENCODE_API_KEY",
  "KIMI_API_KEY",
  "CLOUDFLARE_API_KEY",
  "QWEN_TOKEN_PLAN_API_KEY",
  "QWEN_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_API_KEY",
  "XIAOMI_TOKEN_PLAN_CN_API_KEY",
  "XIAOMI_TOKEN_PLAN_AMS_API_KEY",
  "XIAOMI_TOKEN_PLAN_SGP_API_KEY",
  "AWS_ACCESS_KEY_ID",
  "AWS_BEARER_TOKEN_BEDROCK",
]);

function hostError(code, message) {
  return serviceError(code, message);
}

function plain(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function safeString(value, maxBytes, { empty = false } = {}) {
  return (
    typeof value === "string" &&
    (empty || value.length > 0) &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

function defined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function makeDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  promise.catch(() => {});
  return { promise, resolve, reject };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sessionById(data, sessionId) {
  return data.sessions.find((session) => session.id === sessionId) || null;
}

function turnById(session, turnId) {
  return session?.turns.find((turn) => turn.id === turnId) || null;
}

function turnByOperation(session, operationId) {
  return session?.turns.find((turn) => turn.operationId === operationId) || null;
}

function inputFingerprint(input) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        prompt: input.prompt,
        context: input.context ?? null,
        ...require("./native-instruction-delivery").turnInstructionFingerprint(input),
        model: input.model ?? null,
        cwd: input.cwd ?? null,
        permissionPolicy: input.permissionPolicy ?? null,
        permissionMode: input.permissionMode ?? null,
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
      }),
    )
    .digest("hex");
}

function runtimePath(parentPath, userHome) {
  const entries = String(parentPath || "")
    .split(path.delimiter)
    .filter((entry) => entry.length > 0 && path.isAbsolute(entry) && !entry.includes("\0"));
  if (typeof userHome === "string" && path.isAbsolute(userHome) && !userHome.includes("\0")) {
    entries.unshift(path.join(userHome, ".local", "bin"));
  }
  entries.unshift("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin");
  return [...new Set(entries)].join(path.delimiter);
}

function defaultKillProcessGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

function messageText(message) {
  if (!message || message.role !== "assistant" || !Array.isArray(message.content)) return "";
  return message.content
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("");
}

function piUsage(value) {
  const usage = value && typeof value === "object" ? value : {};
  const number = (input) => (Number.isSafeInteger(input) && input >= 0 ? input : 0);
  return {
    inputTokens: number(usage.input),
    cachedInputTokens: number(usage.cacheRead),
    cacheWriteInputTokens: number(usage.cacheWrite),
    outputTokens: number(usage.output),
    reasoningOutputTokens: number(usage.reasoning),
    totalTokens: number(usage.totalTokens),
  };
}

function addUsage(left, right) {
  const result = {};
  for (const key of Object.keys(emptyPiUsage())) {
    const value = left[key] + right[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw hostError("PI_USAGE_INVALID", "Pi token usage exceeds its limit");
    }
    result[key] = value;
  }
  return result;
}

function responseIdFor(active, messages) {
  const remote = [...messages].reverse().find((message) => safeString(message?.responseId, 512));
  if (remote) return remote.responseId;
  return `pi-response-${crypto
    .createHash("sha256")
    .update(
      JSON.stringify([active.sessionId, active.turnId, active.remoteSessionId, messages.length]),
    )
    .digest("hex")}`;
}

function securePiCredentialPresent(fileSystem, home) {
  const target = path.join(home, "auth.json");
  const stat = statIfExists(fileSystem, target);
  if (stat === null) return false;
  if (
    !stat.isFile() ||
    stat.isSymbolicLink() ||
    stat.nlink !== 1 ||
    stat.size <= 0 ||
    stat.size > MAX_CREDENTIAL_FILE_BYTES ||
    (stat.mode & 0o077) !== 0 ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid())
  ) {
    throw hostError("PI_CREDENTIAL_UNSAFE", "Pi credential file is unsafe");
  }
  try {
    const realHome = fileSystem.realpathSync(home);
    const realTarget = fileSystem.realpathSync(target);
    if (path.dirname(realTarget) !== realHome) throw new Error("escaped credential");
  } catch {
    throw hostError("PI_CREDENTIAL_UNSAFE", "Pi credential file is unsafe");
  }
  try {
    const credentials = JSON.parse(fileSystem.readFileSync(target, "utf8"));
    if (!plain(credentials)) throw new Error("invalid credential storage");
    return Object.keys(credentials).length > 0;
  } catch {
    throw hostError("PI_CREDENTIAL_UNSAFE", "Pi credential file is unsafe");
  }
}

function validateCatalog(state, payload) {
  if (
    !plain(state) ||
    !safeString(state.sessionId, 128) ||
    !plain(payload) ||
    !Array.isArray(payload.models) ||
    payload.models.length > MAX_MODELS
  ) {
    throw hostError("RUNTIME_MODEL_CATALOG_INVALID", "Pi model catalog is invalid");
  }
  const defaultRef =
    state.model && safeString(state.model.provider, 128) && safeString(state.model.id, 512)
      ? piModelRef(state.model.provider, state.model.id)
      : null;
  const seen = new Set();
  const models = payload.models.map((model) => {
    if (
      !plain(model) ||
      !safeString(model.provider, 128) ||
      !safeString(model.id, 512) ||
      (model.name !== undefined && !safeString(model.name, 512)) ||
      !Number.isSafeInteger(model.contextWindow) ||
      model.contextWindow < 1 ||
      typeof model.reasoning !== "boolean"
    ) {
      throw hostError("RUNTIME_MODEL_CATALOG_INVALID", "Pi model catalog item is invalid");
    }
    const ref = piModelRef(model.provider, model.id);
    if (seen.has(ref))
      throw hostError("RUNTIME_MODEL_CATALOG_INVALID", "Pi model catalog is duplicated");
    seen.add(ref);
    // Pi's getSupportedThinkingLevels uses the model's thinkingLevelMap.
    const thinkingOptions = model.reasoning
      ? ["off", "minimal", "low", "medium", "high", "xhigh", "max"].filter(
          (level) =>
            model.thinkingLevelMap?.[level] !== null &&
            (!["xhigh", "max"].includes(level) || model.thinkingLevelMap?.[level] !== undefined),
        )
      : [];
    return Object.freeze({
      model: ref,
      provider: model.provider,
      modelId: model.id,
      displayName: model.name || ref,
      description: `${model.provider} · ${model.contextWindow} context${model.reasoning ? " · reasoning" : ""}`,
      contextWindow: model.contextWindow,
      reasoning: model.reasoning,
      capabilities: {
        thinkingOptions,
        thinkingDefault:
          ref === defaultRef && thinkingOptions.includes(state.thinkingLevel)
            ? state.thinkingLevel
            : null,
        fastTier: null,
      },
      input: Array.isArray(model.input) ? Object.freeze([...model.input]) : Object.freeze(["text"]),
      isDefault: ref === defaultRef,
    });
  });
  if (defaultRef !== null && !seen.has(defaultRef)) {
    throw hostError(
      "RUNTIME_MODEL_CATALOG_INVALID",
      "Pi default model is missing from its catalog",
    );
  }
  if (models.length && !models.some((model) => model.isDefault))
    models[0] = Object.freeze({ ...models[0], isDefault: true });
  return Object.freeze(models);
}

class PiRuntimeHost {
  constructor(options = {}) {
    this.paths = options.paths;
    if (!this.paths?.stateDir || !this.paths?.trustedRoot) {
      throw hostError("PI_HOST_OPTIONS_INVALID", "Pi host paths are invalid");
    }
    // Hosts are created per WorkRun: the shared store keeps what each native
    // session already holds across Runs and restarts.
    this.promptLedger = new (require("./native-instruction-delivery").PromptBlockLedger)({
      store: options.promptLedgerStore ?? null,
      scope: "pi",
    });
    this.binding = runtimeBinding(
      options.runtimeBinding || {
        runtime: PI_RUNTIME,
        runtimeProfileId: options.runtimeProfileId,
        runtimeAccountId: options.runtimeAccountId,
      },
    );
    this.runtimeProfileId = this.binding.runtimeProfileId;
    this.runtimeAccountId = this.binding.runtimeAccountId;
    this.mcpExecutionRunId = options.mcpExecutionRunId ?? null;
    this.nativeHookScope = options.nativeHookScope ?? null;
    if (
      this.nativeHookScope !== null &&
      (!plain(this.nativeHookScope) ||
        Object.keys(this.nativeHookScope).length !== 3 ||
        this.nativeHookScope.runId !== this.mcpExecutionRunId ||
        !safeString(this.nativeHookScope.snapshotId, 128) ||
        !Array.isArray(this.nativeHookScope.toolNames) ||
        this.nativeHookScope.toolNames.length > 7 ||
        this.nativeHookScope.toolNames.some(
          (name) => !require("./pi-hook-contract").PI_BUILTIN_TOOLS.includes(name),
        ))
    ) {
      throw hostError("PI_HOOK_SCOPE_INVALID", "Pi Hook scope is invalid");
    }
    if (this.nativeHookScope)
      this.nativeHookScope = Object.freeze({
        ...this.nativeHookScope,
        toolNames: Object.freeze([...this.nativeHookScope.toolNames]),
      });
    this.ledgerSlot = options.ledgerSlot || { promise: null };
    this.runtimeEnvironment = validateResolvedEnvironment(options.runtimeEnvironment, this.binding);
    this.permissionPolicy = normalizePiPermissionPolicy(options.permissionPolicy);
    this.workspaceExecutionVersion = options.workspaceExecutionVersion === 1 ? 1 : null;
    this.controlInstance = options.controlInstance === true;
    this.workspace = this.controlInstance ? null : normalizePiWorkspace(options.workspace);
    this.binaryCandidate = options.binaryPath;
    this.extensionCandidate = options.extensionPath;
    this.parentEnv = options.parentEnv || process.env;
    this.userHome = this.runtimeEnvironment.spawnEnv.HOME;
    this.fs = options.fs || fs;
    this.spawnProcess = options.spawnProcess || spawn;
    this.killProcessGroup = options.killProcessGroup || defaultKillProcessGroup;
    this.now = options.now || Date.now;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.onDiagnostic = typeof options.onDiagnostic === "function" ? options.onDiagnostic : null;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.promptTimeoutMs = executionTimeoutMs(options.promptTimeoutMs);
    this.acceptanceTimeoutMs = options.acceptanceTimeoutMs ?? 45_000;
    this.shutdownGraceMs = options.shutdownGraceMs ?? 2_000;
    this.killGraceMs = options.killGraceMs ?? 2_000;
    this.maxFrameBytes = options.maxFrameBytes;
    this.maxStreamBytes = options.maxStreamBytes;
    this.profileState = options.profileState || {
      models: null,
      modelsExpiresAt: 0,
      auth: null,
      authExpiresAt: 0,
    };
    this.modelCatalogCache = getModelCatalogCache(this.profileState);
    this.mcpGateIssuer = options.mcpGateIssuer;
    if (
      !this.mcpGateIssuer ||
      ["reserveMcpServer", "bindMcpServer", "revokeMcpServer"].some(
        (method) => typeof this.mcpGateIssuer[method] !== "function",
      )
    ) {
      throw hostError("PI_HOST_OPTIONS_INVALID", "Pi MCP gate issuer is invalid");
    }
    if (!isExecutionTimeoutMs(this.promptTimeoutMs, 100)) {
      throw hostError("PI_HOST_OPTIONS_INVALID", "Pi turn timeout is invalid");
    }
    for (const value of [
      this.requestTimeoutMs,
      this.acceptanceTimeoutMs,
      this.shutdownGraceMs,
      this.killGraceMs,
    ]) {
      if (!Number.isSafeInteger(value) || value < 100 || value > 10 * 60 * 1000) {
        throw hostError("PI_HOST_OPTIONS_INVALID", "Pi host timeout is invalid");
      }
    }
    this.state = "new";
    this.home = null;
    this.binaryPath = null;
    this.launch = null;
    this.extensionPath = null;
    this.ledger = null;
    this.sessionConfigs = new Map();
    this.commandCatalog = null;
    this.commandsExpiresAt = 0;
    this.activeTurns = new Map();
    this.turnProcesses = new Map();
    this.controlProcesses = new Map();
    this.listeners = new Set();
    this.serverRequestHandlers = new Map();
    this.cleanupIncomplete = false;
    this.stopping = null;
    const terminated = makeDeferred();
    this.terminated = terminated.promise;
    this.resolveTerminated = terminated.resolve;
    this.rejectTerminated = terminated.reject;
    this.registeredSecrets = [];
  }

  async initialize() {
    if (this.state === "ready") return this;
    if (this.state !== "new")
      throw hostError("PI_RUNTIME_STATE_INVALID", "Pi host state is invalid");
    this.state = "initializing";
    try {
      this.home = this.runtimeEnvironment.home;
      this.binaryPath = this.runtimeEnvironment.binaryPath;
      this.launch = resolvePiLaunch(this.binaryPath, {
        parentEnv: this.parentEnv,
        homedir: this.userHome,
        fs: this.fs,
      });
      this.extensionPath = assertPiExtensionPath(this.extensionCandidate, { fs: this.fs });
      const versionResult = await this._runControl(["--version"], { timeoutMs: 5_000 });
      if (this.state !== "initializing") {
        throw hostError("RUNTIME_HOST_TERMINATED", "Pi host stopped during initialization");
      }
      if (versionResult.code !== 0) {
        throw hostError("PI_VERSION_PROBE_FAILED", "Pi CLI version could not be read");
      }
      // Diagnostic metadata only; an unfamiliar version label does not reject
      // a CLI that implements the required protocol. Optional pinned features
      // (native Hooks) still require their separately verified contract.
      this.cliVersion = parsePiVersion(versionResult.stdout);
      this.cliVersionLabel = versionResult.stdout.trim();
      await this._probeProtocol();
      this.protocolProbeVerified = true;
      if (this.state !== "initializing")
        throw hostError("RUNTIME_HOST_TERMINATED", "Pi host stopped during initialization");
      this.ledger = await openRuntimeLedger(this.ledgerSlot, () =>
        new PiRuntimeLedger({
          fs: this.fs,
          stateRoot: path.join(this.paths.stateDir, "runtime-ledgers", PI_RUNTIME),
          trustedRoot: this.paths.trustedRoot,
          runtimeProfileId: this.runtimeProfileId,
          workspaceShardId: piWorkspaceShardId({
            controlInstance: this.controlInstance,
            workspace: this.workspace,
          }),
          now: this.now,
        }).open(),
      );
      this.state = "ready";
      return this;
    } catch (error) {
      if (!["stopping", "stopped"].includes(this.state)) {
        this.state = "failed";
        this.rejectTerminated(error);
      }
      throw error;
    }
  }

  canRetireIdle() {
    return (
      this.state === "ready" &&
      !this.cleanupIncomplete &&
      !this.stopping &&
      this.activeTurns.size === 0 &&
      this.turnProcesses.size === 0 &&
      this.controlProcesses.size === 0
    );
  }

  beginAcquire() {
    this._assertReady();
  }

  async _probeProtocol() {
    // No prompt, persistent session, tools, extensions or credential refresh.
    // Validate the commands used by the adapter; every later response remains
    // validated independently, including approval and turn acceptance fences.
    const rpc = this._spawnControlRpc();
    try {
      const [state, messages, commands, thinking] = await Promise.all(
        ["get_state", "get_messages", "get_commands", "get_available_thinking_levels"].map((type) =>
          rpc.request(type, {}, { timeoutMs: Math.min(this.requestTimeoutMs, 5000) }),
        ),
      );
      if (
        !plain(state) ||
        !safeString(state.sessionId, 128) ||
        typeof state.isStreaming !== "boolean" ||
        typeof state.isCompacting !== "boolean" ||
        !Number.isSafeInteger(state.messageCount) ||
        state.messageCount < 0 ||
        !plain(messages) ||
        !Array.isArray(messages.messages) ||
        !plain(commands) ||
        !Array.isArray(commands.commands) ||
        !plain(thinking) ||
        !Array.isArray(thinking.levels) ||
        thinking.levels.some((level) => !safeString(level, 64))
      ) {
        throw hostError("RUNTIME_INCOMPATIBLE", "Pi RPC contract is incompatible");
      }
    } catch (error) {
      if (
        ["PI_RPC_COMMAND_UNSUPPORTED", "PI_RPC_RESPONSE_INVALID", "PI_RPC_FRAME_INVALID"].includes(
          error?.code,
        )
      ) {
        throw hostError("RUNTIME_INCOMPATIBLE", "Pi RPC contract is incompatible");
      }
      throw error;
    } finally {
      rpc.endInput();
      await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
      if (!rpc.closed) {
        rpc.kill("SIGKILL");
        await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
      }
      if (!rpc.closed) {
        this.cleanupIncomplete = true;
        // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
        throw hostError("PI_PROCESS_CLOSE_TIMEOUT", "Pi compatibility probe did not terminate");
      }
    }
  }

  async authenticationState() {
    this._assertReady();
    const localCredentialPresent =
      securePiCredentialPresent(this.fs, this.home) ||
      PI_CREDENTIAL_ENV_KEYS.some((key) => safeString(this.parentEnv[key], 64 * 1024));
    const cachedAuth =
      this.profileState.authIdentity === this._modelCatalogIdentity() &&
      this.profileState.auth?.state.authenticated
        ? this.profileState.auth
        : null;
    // Malformed/failed discovery must remain distinct from being signed out.
    const catalog = await this._ensureModelCatalog({ model: cachedAuth?.model });
    const selected = catalog.find((model) => model.isDefault) || catalog[0];
    if (!selected)
      return Object.freeze({ authenticated: false, credentialPresent: localCredentialPresent });
    const identity = this._modelCatalogIdentity();
    const now = this.now();
    if (
      this.profileState.auth &&
      this.profileState.authExpiresAt > now &&
      this.profileState.authIdentity === identity &&
      this.profileState.auth.model === selected.model
    ) {
      return this.profileState.auth.state;
    }
    const result = await this._runControl(
      ["auth", "check", "--model", selected.model, "--json", "--no-refresh"],
      { timeoutMs: 15_000 },
    );
    let payload = null;
    try {
      payload = JSON.parse(result.stdout);
    } catch {}
    if (!plain(payload) || typeof payload.status !== "string") {
      throw hostError(
        result.code === 0 ? "RUNTIME_INCOMPATIBLE" : "PI_AUTH_STATUS_UNAVAILABLE",
        "Pi authentication status could not be verified",
      );
    }
    const authenticated = result.code === 0 && payload?.status === "ready";
    const credentialPresent = authenticated || localCredentialPresent;
    const state = Object.freeze({ authenticated, credentialPresent });
    this._assertReady();
    if (identity !== this._modelCatalogIdentity()) {
      throw hostError("RUNTIME_MODEL_CATALOG_CHANGED", "Pi authentication identity changed");
    }
    if (!authenticated) this._invalidateAuthentication();
    this.profileState.auth = { model: selected.model, state };
    this.profileState.authIdentity = this._modelCatalogIdentity();
    this.profileState.authExpiresAt = now + 30_000;
    return state;
  }

  deferredWriteIdentity() {
    this._assertExecutionInstance();
    this.assertRuntimeIdentityCurrent();
    const proof =
      require("./pi-hook-contract").piNativeHookCapabilities(this).runtime_builtin?.guard;
    if (
      proof?.runtimeVersion !== "1.7.0" ||
      this.cliVersionLabel !== proof.runtimeVersion ||
      !/^[0-9a-f]{64}$/u.test(this.runtimeIdentity?.digest || "") ||
      this.nativeHookScope?.toolNames?.length ||
      this.workspaceExecutionVersion
    ) {
      throw hostError("MCP_EXTERNAL_APPROVAL_INVALID", "Pi 写入授权不可用");
    }
    return crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          this.runtimeIdentity.digest,
          // Bind the real account files and environment across restarts. An
          // in-memory cache invalidation counter has no cross-process meaning.
          this._modelCatalogIdentity(0),
          proof.extensionDigest,
          this.launch,
          this.home,
          this.workspace,
        ]),
      )
      .digest("hex");
  }

  async checkDeferredWriteAccount(model, identity) {
    if (!parsePiModelRef(model) || this.deferredWriteIdentity() !== identity) return false;
    // Probe the exact provider/model that issued the call. Neither a warm
    // default-model cache nor a successful protocol probe attests this account.
    const result = await this._runControl(
      ["auth", "check", "--model", model, "--json", "--no-refresh"],
      { timeoutMs: 15000 },
    );
    return (
      result.code === 0 &&
      JSON.parse(result.stdout)?.status === "ready" &&
      this.deferredWriteIdentity() === identity
    );
  }

  subscribe(listener) {
    if (typeof listener !== "function")
      throw hostError("PI_SUBSCRIBER_INVALID", "Pi listener is invalid");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  registerServerRequestHandler(method, handler) {
    if (!safeString(method, 256) || typeof handler !== "function") {
      throw hostError("PI_HANDLER_INVALID", "Pi server request handler is invalid");
    }
    this.serverRequestHandlers.set(method, handler);
    return () => {
      if (this.serverRequestHandlers.get(method) === handler)
        this.serverRequestHandlers.delete(method);
    };
  }

  pauseManagedToolTimeout({ sessionId, turnId }) {
    const active = this.activeTurns.get(sessionId);
    if (!active || active.turnId !== turnId || active.settled)
      throw hostError("RUNTIME_SESSION_BUSY", "Pi turn is not active");
    this._pausePromptTimeout(active);
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this._resumePromptTimeout(active);
      }
    };
  }

  async sessionStart(input) {
    this._assertExecutionInstance();
    const models = await this._ensureModelCatalog({ model: input?.model });
    if (
      !plain(input) ||
      !safeString(input.source, 256) ||
      (input.developerInstructions !== undefined &&
        !safeString(input.developerInstructions, 1024 * 1024, { empty: true }))
    ) {
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "Pi session input is invalid");
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const cwd = this._sessionCwd(input.cwd);
    const model = this._validateModel(input.model, models);
    const snapshot = this.ledger.snapshot();
    const existing = snapshot.sessions.find((session) => session.source === input.source);
    if (existing) {
      this.sessionConfigs.set(existing.id, {
        developerInstructions:
          typeof input.developerInstructions === "string" ? input.developerInstructions : "",
        model,
      });
      return { session: this._projectSession(existing) };
    }
    const createdAt = this.now();
    const remoteSessionId = this.randomUUID();
    const session = {
      id: `pi-session-${this.randomUUID()}`,
      remoteSessionId,
      sessionFile: null,
      source: input.source,
      cwd,
      title: null,
      archived: false,
      createdAt,
      updatedAt: createdAt,
      turns: [],
    };
    if (!safeString(session.id, 512) || !/^[0-9a-f-]{36}$/u.test(remoteSessionId)) {
      throw hostError("RUNTIME_SESSION_ID_INVALID", "Pi session id is invalid");
    }
    this.ledger.update((data) => data.sessions.push(session));
    this.sessionConfigs.set(session.id, {
      developerInstructions:
        typeof input.developerInstructions === "string" ? input.developerInstructions : "",
      model,
    });
    return { session: this._projectSession(session) };
  }

  async sessionResume(input) {
    this._assertExecutionInstance();
    const models = await this._ensureModelCatalog({ model: input?.model });
    if (
      !plain(input) ||
      !safeString(input.sessionId, 512) ||
      (input.developerInstructions !== undefined &&
        !safeString(input.developerInstructions, 1024 * 1024, { empty: true }))
    ) {
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "Pi resume input is invalid");
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const session = this._requireSession(input.sessionId);
    if (session.archived) throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session is archived");
    if (this.activeTurns.has(session.id))
      throw hostError("RUNTIME_SESSION_BUSY", "Pi session is active");
    if (this._sessionCwd(input.cwd) !== session.cwd) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session workspace does not match");
    }
    this.sessionConfigs.set(session.id, {
      developerInstructions:
        typeof input.developerInstructions === "string" ? input.developerInstructions : "",
      model: this._validateModel(input.model, models),
    });
    return { session: this._projectSession(session) };
  }

  sessionRead(input) {
    const settled = settledRuntimeSession(this, input?.sessionId);
    if (!settled) this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512)) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_PARAMS_INVALID", "Pi read input is invalid"),
      );
    }
    const session = settled || sessionById(this.ledger.snapshot(), input.sessionId);
    if (!session)
      return Promise.reject(hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session was not found"));
    if (
      session.turns.some((turn) => turn.acceptance === "unknown" && turn.executionEndedAt === null)
    ) {
      return Promise.reject(
        hostError("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "Pi turn acceptance is unknown"),
      );
    }
    return Promise.resolve({
      session: projectLedgerSession(this.ledger, session, input, this._projectSession.bind(this)),
    });
  }

  sessionList(input = {}) {
    this._assertReady();
    const archived = input.archived === true;
    const offset = input.cursor === undefined || input.cursor === null ? 0 : Number(input.cursor);
    const limit = input.limit ?? 100;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== String(input.cursor ?? offset) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      return Promise.reject(hostError("RUNTIME_SESSION_CURSOR_INVALID", "Pi cursor is invalid"));
    }
    const sessions = this.ledger
      .snapshot()
      .sessions.filter((session) => session.archived === archived)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
    const page = sessions
      .slice(offset, offset + limit)
      .map((session) => this._projectSession(session));
    const next = offset + page.length;
    return Promise.resolve({
      data: page,
      nextCursor: next < sessions.length ? String(next) : null,
    });
  }

  sessionRename(input) {
    this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512) || !safeString(input.name, 1024)) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_PARAMS_INVALID", "Pi rename input is invalid"),
      );
    }
    this.ledger.update((data) => {
      const session = sessionById(data, input.sessionId);
      if (!session) throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session was not found");
      session.title = input.name;
      session.updatedAt = Math.max(session.updatedAt, this.now());
    });
    return Promise.resolve({});
  }

  sessionArchive(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id)) {
      return Promise.reject(hostError("RUNTIME_SESSION_BUSY", "Pi session is active"));
    }
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.archived = true;
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    return Promise.resolve({});
  }

  sessionUnarchive(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.archived = false;
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    return Promise.resolve({});
  }

  sessionDelete(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id)) {
      return Promise.reject(hostError("RUNTIME_SESSION_BUSY", "Pi session is active"));
    }
    if (session.sessionFile !== null) this._deleteSessionFile(session.sessionFile);
    this.ledger.update((data) => {
      const index = data.sessions.findIndex((candidate) => candidate.id === session.id);
      if (index < 0) throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session was not found");
      data.sessions.splice(index, 1);
    });
    this.sessionConfigs.delete(session.id);
    return Promise.resolve({});
  }

  async turnStart(input) {
    this._assertExecutionInstance();
    const requestedModel = input?.model ?? this.sessionConfigs.get(input?.sessionId)?.model;
    const models = await this._ensureModelCatalog({ model: requestedModel });
    if (
      !plain(input) ||
      !safeString(input.sessionId, 512) ||
      !safeString(input.operationId, 512) ||
      !safeString(input.prompt, 1024 * 1024, { empty: true }) ||
      (input.context !== undefined &&
        input.context !== null &&
        !safeString(input.context, 4 * 1024 * 1024, { empty: true }))
    ) {
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Pi turn input is invalid");
    }
    const permissionPolicy = this._assertInputPermissionPolicy(input.permissionPolicy);
    const session = this._requireSession(input.sessionId);
    if (session.archived) throw hostError("RUNTIME_SESSION_ARCHIVED", "Pi session is archived");
    if (this._sessionCwd(input.cwd) !== session.cwd) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi turn workspace does not match");
    }
    const model = this._validateModel(requestedModel, models);
    const fingerprint = inputFingerprint({ ...input, model });
    const existing = turnByOperation(session, input.operationId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw hostError("RUNTIME_OPERATION_CONFLICT", "Pi operationId input changed");
      }
      const active = this.activeTurns.get(session.id);
      if (active?.turnId === existing.id) return active.acceptance.promise;
      if (existing.acceptance === "unknown") {
        throw hostError("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "Pi turn acceptance is unknown");
      }
      if (existing.acceptance === "failed") {
        throw hostError(existing.errorCode || "PI_TURN_FAILED", "Pi turn failed");
      }
      return { turn: { id: existing.id, status: existing.status, items: [] } };
    }
    if (
      session.turns.some((turn) => turn.acceptance === "unknown" && turn.executionEndedAt === null)
    ) {
      throw hostError("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "A prior Pi turn is unresolved");
    }
    if (
      this.activeTurns.has(session.id) ||
      [...this.turnProcesses.values()].some(
        (marker) =>
          marker.active?.sessionId === session.id &&
          marker.active.failed &&
          !marker.active.process.closed,
      )
    )
      throw hostError("RUNTIME_SESSION_BUSY", "Pi session is active");
    const promptParts = this._promptParts(session.id, input);
    const command = parseRuntimeCommand(input.prompt, this.commandCatalog || PI_RPC_COMMANDS);
    const promptRequestId = command ? null : createPiRpcRequestId(this.randomUUID);
    const envelope = `${JSON.stringify({ id: promptRequestId, type: "prompt", message: promptParts.text, images: [] })}\n`;
    // The first element of Pi's dedicated image array needs no comma.
    const images = command
      ? []
      : imageAttachments(input.attachments, {
          frameBytes: DEFAULT_MAX_FRAME_BYTES - Buffer.byteLength(envelope) + 1,
          prompt: promptParts.text,
        }).map((image) => ({ type: "image", ...image }));
    const turnId = `pi-turn-${this.randomUUID()}`;
    const createdAt = this.now();
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.turns.push({
        id: turnId,
        operationId: input.operationId,
        fingerprint,
        acceptance: "unknown",
        status: "inProgress",
        errorCode: null,
        assistantMessages: [],
        responseId: null,
        provider: null,
        model: null,
        usage: emptyPiUsage(),
        createdAt,
        updatedAt: createdAt,
        executionEndedAt: null,
      });
      current.updatedAt = Math.max(current.updatedAt, createdAt);
    });
    const delivery = require("./native-instruction-delivery");
    const turn = delivery.splitTurnInstructions(delivery.turnInstructions(input));
    const active = {
      sessionId: session.id,
      remoteSessionId: session.remoteSessionId,
      turnId,
      cwd: session.cwd,
      model,
      contextWindow: models.find((entry) => entry.model === model)?.contextWindow ?? null,
      observeContextUsage: input.observeContextUsage === true,
      title: session.title,
      prompt: promptParts.text,
      promptRequestId,
      promptCommit: promptParts.commit,
      images,
      thinkingLevel: input.thinkingLevel,
      nativeCommand: command,
      withTurnSendGuard: input.withTurnSendGuard,
      signal: input.signal,
      // The Run ID rides with the user message so this system addendum stays
      // identical across turns; a bare command has no user message to carry it.
      commandContext: [
        this.sessionConfigs.get(session.id)?.developerInstructions,
        turn.rules,
        ...(command ? [turn.run, input.context] : []),
      ]
        .filter(Boolean)
        .join("\n\n"),
      commandContextFile: null,
      acceptance: makeDeferred(),
      terminal: makeDeferred(),
      accepted: false,
      settled: false,
      promptDispatched: false,
      agentSettled: false,
      interruptRequested: false,
      baselineMessageCount: 0,
      messageSequence: 0,
      currentMessageId: null,
      completedMessages: new Map(),
      process: null,
      reservationId: null,
      acceptanceTimer: null,
      promptTimer: null,
      permissionPolicy,
      promptDeadlineAt: null,
      promptTimeoutRemainingMs: this.promptTimeoutMs,
      promptTimeoutPaused: false,
    };
    this.activeTurns.set(session.id, active);
    try {
      const spawn = () => {
        if (active.settled || active.interruptRequested || active.signal?.aborted) {
          throw hostError("WORK_RUN_COORDINATOR_STALE_RUN", "Pi turn canceled before launch");
        }
        this._assertExecutionInstance();
        this._spawnTurn(active);
      };
      // A native slash command supplies dynamic context in the child startup
      // file. Plain prompts carry dynamic context only on the final RPC.
      if (command && active.withTurnSendGuard)
        await guardRuntimeTurnSubmission(active, "context", spawn);
      else spawn();
    } catch (error) {
      this._failActive(active, error, { definitelyRejected: true });
      return active.acceptance.promise;
    }
    void this._beginTurn(active).catch((error) => {
      const definitelyRejected =
        !active.promptDispatched ||
        ["AUTH_REQUIRED", "PI_RPC_REQUEST_FAILED", "PI_RPC_COMMAND_UNSUPPORTED"].includes(
          error?.code,
        );
      this._failActive(active, error, { definitelyRejected });
    });
    return active.acceptance.promise;
  }

  async turnSteer(input) {
    this._assertReady();
    if (
      !plain(input) ||
      !safeString(input.sessionId, 512) ||
      !safeString(input.turnId, 512) ||
      !safeString(input.operationId, 512) ||
      !safeString(input.message, 1024 * 1024)
    ) {
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Pi steer input is invalid");
    }
    const active = this.activeTurns.get(input.sessionId);
    if (!active || active.turnId !== input.turnId || !active.accepted || active.settled) {
      throw hostError("RUNTIME_TURN_NOT_ACTIVE", "Pi turn is not active");
    }
    await active.process.request(
      "steer",
      { message: input.message },
      { timeoutMs: this.requestTimeoutMs },
    );
    return { turnId: active.turnId };
  }

  async turnInterrupt(input) {
    this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512) || !safeString(input.turnId, 512)) {
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Pi interrupt input is invalid");
    }
    const session = this._requireSession(input.sessionId);
    const turn = turnById(session, input.turnId);
    if (!turn) throw hostError("RUNTIME_TURN_STALE", "Pi turn is stale");
    const active = this.activeTurns.get(session.id);
    if (!active) {
      if (["canceled", "interrupted"].includes(turn.status)) return {};
      throw hostError("RUNTIME_TURN_NOT_ACTIVE", "Pi turn is no longer active");
    }
    if (active.turnId !== input.turnId) throw hostError("RUNTIME_TURN_STALE", "Pi turn is stale");
    active.interruptRequested = true;
    if (!active.promptDispatched && active.withTurnSendGuard) {
      this._failActive(
        active,
        hostError("WORK_RUN_COORDINATOR_STALE_RUN", "Pi turn canceled before submission"),
        { definitelyRejected: true },
      );
      return {};
    }
    await active.process
      .request("clear_queue", {}, { timeoutMs: this.requestTimeoutMs })
      .catch(() => {});
    await active.process.request("abort", {}, { timeoutMs: this.requestTimeoutMs });
    const terminal = await Promise.race([
      active.terminal.promise,
      delay(this.requestTimeoutMs).then(() => null),
    ]);
    if (!terminal || !["canceled", "interrupted"].includes(terminal.status)) {
      this._killActiveProcess(active, "SIGKILL");
      throw hostError("RUNTIME_TURN_CANCEL_UNKNOWN", "Pi did not confirm interruption");
    }
    return {};
  }

  async modelsList(input = {}) {
    this._assertReady();
    const models = await this._ensureModelCatalog();
    const offset = input.cursor === undefined || input.cursor === null ? 0 : Number(input.cursor);
    const limit = input.limit ?? 100;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== String(input.cursor ?? offset) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw hostError("RUNTIME_MODEL_CURSOR_INVALID", "Pi model cursor is invalid");
    }
    const page = models.slice(offset, offset + limit).map((model) => ({
      model: model.model,
      displayName: model.displayName,
      description: model.description,
      isDefault: model.isDefault,
      hidden: false,
      capabilities: model.capabilities,
      contextWindow: model.contextWindow,
    }));
    const next = offset + page.length;
    return { data: page, nextCursor: next < models.length ? String(next) : null };
  }

  async stop() {
    if (this.stopping) return this.stopping;
    if (this.state === "stopped") return undefined;
    this.state = "stopping";
    this._invalidateAuthentication();
    this.stopping = (async () => {
      const active = [...this.activeTurns.values()];
      const turnProcesses = [...this.turnProcesses.entries()];
      const controlProcesses = [...this.controlProcesses.entries()];
      for (const [rpc] of turnProcesses) this._killRpcProcess(rpc, "SIGTERM");
      for (const [child] of controlProcesses) {
        try {
          killStartedChild(child, "SIGTERM");
        } catch {}
      }
      if (active.length > 0 || turnProcesses.length > 0 || controlProcesses.length > 0) {
        await Promise.race([
          Promise.all([
            ...active.map((turn) => turn.terminal.promise),
            ...turnProcesses.map(([, marker]) => marker.promise),
            ...controlProcesses.map(([, marker]) => marker.promise),
          ]),
          delay(this.shutdownGraceMs),
        ]);
      }
      for (const rpc of this.turnProcesses.keys()) this._killRpcProcess(rpc, "SIGKILL");
      for (const [child] of this.controlProcesses) {
        try {
          killStartedChild(child, "SIGKILL");
        } catch {}
      }
      if (
        this.activeTurns.size > 0 ||
        this.turnProcesses.size > 0 ||
        this.controlProcesses.size > 0
      )
        await delay(this.killGraceMs);
      for (const turn of [...this.activeTurns.values()]) {
        this.cleanupIncomplete = true;
        this._failActive(
          turn,
          hostError("PI_PROCESS_CLOSE_TIMEOUT", "Pi process did not terminate"),
        );
      }
      if (this.turnProcesses.size > 0) this.cleanupIncomplete = true;
      if (this.controlProcesses.size > 0) this.cleanupIncomplete = true;
      this.state = "stopped";
      this.resolveTerminated();
      if (this.cleanupIncomplete) {
        const error = hostError("PI_PROCESS_CLOSE_TIMEOUT", "Pi process cleanup is incomplete");
        error.cleanupIncomplete = true;
        throw error;
      }
    })();
    return this.stopping;
  }

  _spawnTurn(active) {
    const reservation = this.mcpGateIssuer.reserveMcpServer({
      runtimeProfileId: this.runtimeProfileId,
      runtimeAccountId: this.runtimeAccountId,
      executionRunId: this.mcpExecutionRunId,
      parentExecutable: this.launch.command,
      parentLauncherExecutable: "/bin/sh",
      toolExposure: require("./product-tool-exposure").toolExposureFor("pi"),
    });
    active.reservationId = reservation.reservationId;
    const args = buildPiRpcArgs({
      permissionPolicy: active.permissionPolicy,
      workspaceExecutionVersion: this.workspaceExecutionVersion,
      sessionId: active.remoteSessionId,
      sessionDir: this.ledger.sessionDir,
      extensionPath: this.extensionPath,
      model: active.model,
      name: active.title,
      nativeSkills: active.nativeCommand?.command?.name?.startsWith("skill:") === true,
    }).slice();
    if (active.commandContext) {
      const target = path.join(this.ledger.sessionDir, `.shoggoth-command-${active.turnId}.md`);
      atomicWritePrivateFile(target, active.commandContext, {
        fs: this.fs,
        trustedRoot: this.paths.trustedRoot,
      });
      const stat = validatePrivateStat(this.fs.lstatSync(target), target);
      active.commandContextFile = { target, dev: stat.dev, ino: stat.ino };
      args.push("--append-system-prompt", target);
    }
    const env = this._spawnEnvironment(reservation.env, {
      SHOGGOTH_PI_MCP_COMMAND: reservation.command,
      SHOGGOTH_PI_MCP_ARGS: JSON.stringify(reservation.args),
      SHOGGOTH_PI_PERMISSION_POLICY: JSON.stringify(active.permissionPolicy),
      SHOGGOTH_PI_WORKSPACE_EXECUTION_VERSION: this.workspaceExecutionVersion === 1 ? "1" : "0",
      SHOGGOTH_PI_NATIVE_HOOK_TOOLS: JSON.stringify(this.nativeHookScope?.toolNames || []),
      ...(this.modelSecretEndpoints?.get(active.sessionId)
        ? { SHOGGOTH_PI_SECRET_PROJECTION: this.modelSecretEndpoints.get(active.sessionId) }
        : {}),
    });
    const launcherArgs = [
      "-c",
      'IFS= read -r _ <&3 || exit 125; exec "$@"',
      "shoggoth-pi-launcher",
      this.launch.command,
      ...this.launch.argsPrefix,
      ...args,
    ];
    let child;
    try {
      child = this.spawnProcess("/bin/sh", launcherArgs, {
        cwd: active.cwd,
        env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      });
    } catch {
      this.mcpGateIssuer.revokeMcpServer({ reservationId: reservation.reservationId });
      throw hostError("PI_PROCESS_SPAWN_FAILED", "Pi process could not start");
    }
    if (
      !child ||
      !Number.isSafeInteger(child.pid) ||
      child.pid <= 1 ||
      !child.stdin ||
      !child.stdout ||
      !child.stderr ||
      !child.stdio?.[3]
    ) {
      retireFailedSpawn(child);
      try {
        killStartedChild(child, "SIGKILL");
      } catch {}
      this.mcpGateIssuer.revokeMcpServer({ reservationId: reservation.reservationId });
      throw hostError("PI_PROCESS_SPAWN_FAILED", "Pi process pipes are invalid");
    }
    active.process = new PiRpcProcess({
      child,
      requestTimeoutMs: this.requestTimeoutMs,
      maxFrameBytes: this.maxFrameBytes,
      maxStreamBytes: this.maxStreamBytes,
      randomUUID: this.randomUUID,
      classifyClose: (code, signal, stderr) =>
        !active.promptDispatched && code === 1 && signal === null
          ? toolCatalogStartupError(stderr, code)
          : null,
      onEvent: (event) => this._onPiEvent(active, event),
      onExtensionRequest: (request) => this._onExtensionRequest(active, request),
      onFatal: (error) => {
        this._killActiveProcess(active, "SIGKILL");
        this._failActive(active, error);
      },
    });
    const processMarker = makeDeferred();
    processMarker.active = active;
    this.turnProcesses.set(active.process, processMarker);
    void active.process.closedPromise
      .then((result) => {
        this.turnProcesses.delete(active.process);
        processMarker.resolve(result);
        this._onProcessClosed(active, result);
      })
      .catch((error) => {
        this.turnProcesses.delete(active.process);
        processMarker.reject(error);
      });
    active.acceptanceTimer = setTimeout(() => {
      if (active.settled || active.accepted) return;
      this._killActiveProcess(active, "SIGKILL");
      this._failActive(
        active,
        hostError(
          active.promptDispatched ? "RUNTIME_TURN_ACCEPTANCE_UNKNOWN" : "PI_RPC_STARTUP_TIMEOUT",
          active.promptDispatched
            ? "Pi did not prove prompt acceptance"
            : "Pi startup timed out before prompt dispatch",
        ),
      );
    }, this.acceptanceTimeoutMs);
    active.acceptanceTimer.unref?.();
    this._armPromptTimeout(active, this.promptTimeoutMs);
    try {
      this.mcpGateIssuer.bindMcpServer({
        reservationId: reservation.reservationId,
        parentPid: child.pid,
      });
      child.stdio[3].end("go\n");
    } catch (error) {
      this._killActiveProcess(active, "SIGKILL");
      this.mcpGateIssuer.revokeMcpServer({ reservationId: reservation.reservationId });
      throw error;
    }
  }

  _armPromptTimeout(active, timeoutMs) {
    active.promptTimeoutRemainingMs = timeoutMs;
    if (timeoutMs === null) {
      active.promptDeadlineAt = null;
      active.promptTimer = null;
      return;
    }
    active.promptDeadlineAt = this.now() + timeoutMs;
    active.promptTimer = setTimeout(() => {
      if (active.settled) return;
      this._killActiveProcess(active, "SIGKILL");
      this._failActive(active, hostError("PI_TURN_TIMEOUT", "Pi turn exceeded its timeout"));
    }, timeoutMs);
    active.promptTimer.unref?.();
  }

  _pausePromptTimeout(active) {
    if (active.settled) return;
    if (active.promptTimeoutPaused) {
      active.promptPauseDepth = (active.promptPauseDepth || 1) + 1;
      return;
    }
    if (active.promptTimer === null) return;
    active.promptPauseDepth = 1;
    active.promptTimeoutRemainingMs = Math.max(1, active.promptDeadlineAt - this.now());
    clearTimeout(active.promptTimer);
    active.promptTimer = null;
    active.promptDeadlineAt = null;
    active.promptTimeoutPaused = true;
  }

  _resumePromptTimeout(active) {
    if (!active.promptTimeoutPaused) return;
    active.promptPauseDepth = Math.max(0, (active.promptPauseDepth || 1) - 1);
    if (active.promptPauseDepth > 0) return;
    active.promptTimeoutPaused = false;
    active.promptPauseDepth = 0;
    if (active.settled) return;
    this._armPromptTimeout(active, active.promptTimeoutRemainingMs);
  }

  _killActiveProcess(active, signal) {
    this._killRpcProcess(active?.process, signal);
  }

  _killRpcProcess(rpc, signal) {
    const pid = rpc?.child?.pid;
    if (Number.isSafeInteger(pid) && pid > 1) {
      try {
        this.killProcessGroup(pid, signal);
      } catch {
        try {
          this.onDiagnostic?.({ code: "PI_PROCESS_GROUP_KILL_FAILED", signal });
        } catch {}
      }
    }
    rpc?.kill(signal);
  }

  async _beginTurn(active) {
    // These are independent reads. Join every probe, including its cleanup,
    // before settings or prompt dispatch can cross the preparation boundary.
    const reads = await Promise.allSettled([
      Promise.resolve().then(() =>
        active.process.request("get_state", {}, { timeoutMs: this.acceptanceTimeoutMs }),
      ),
      Promise.resolve().then(() =>
        active.thinkingLevel === undefined
          ? null
          : active.process.request("get_available_thinking_levels", {}),
      ),
      Promise.resolve().then(async () => {
        if (active.thinkingLevel !== null) return active.thinkingLevel;
        // A fresh no-session process reads the model's inherited default.
        const control = this._spawnControlRpc({ model: active.model });
        try {
          return (await control.request("get_state", {})).thinkingLevel;
        } finally {
          control.endInput();
          await Promise.race([control.closedPromise, delay(this.killGraceMs)]);
          if (!control.closed) control.kill("SIGKILL");
        }
      }),
    ]);
    if (active.settled) return;
    for (const result of reads) if (result.status === "rejected") throw result.reason;
    const [state, available, level] = reads.map((result) => result.value);
    if (
      !plain(state) ||
      state.sessionId !== active.remoteSessionId ||
      !Number.isSafeInteger(state.messageCount) ||
      state.messageCount < 0
    ) {
      throw hostError("PI_RPC_STATE_INVALID", "Pi RPC session state is invalid");
    }
    active.baselineMessageCount = state.messageCount;
    this._recordSessionFile(active.sessionId, state.sessionFile);
    if (active.thinkingLevel !== undefined) {
      if (!Array.isArray(available?.levels) || !available.levels.includes(level)) {
        throw hostError(
          "RUNTIME_TURN_PARAMS_INVALID",
          "Pi thinking level is unavailable for this model",
        );
      }
      await active.process.request("set_thinking_level", { level });
    }
    if (active.settled) return;
    const submit = (action) =>
      guardRuntimeTurnSubmission(active, "turn", () => {
        if (
          active.settled ||
          active.interruptRequested ||
          active.signal?.aborted ||
          active.process.closed
        ) {
          throw hostError("WORK_RUN_COORDINATOR_STALE_RUN", "Pi turn canceled before submission");
        }
        this._assertExecutionInstance();
        active.promptDispatched = true;
        return action();
      });
    const command = active.nativeCommand;
    if (command && PI_RPC_COMMANDS.some((entry) => entry.name === command.command.name)) {
      active.commandRpc = true;
      let text;
      if (command.command.name === "compact") {
        let result;
        try {
          result = await submit(() => {
            this._acceptActive(active);
            return active.process.request(
              "compact",
              {
                ...(command.args ? { customInstructions: command.args } : {}),
              },
              { timeoutMs: this.promptTimeoutMs },
            );
          });
        } catch (error) {
          // Pi declines to compact a short session. That is an answer, not a
          // failed turn: the session stays as it is and nothing was compacted.
          if (error?.code !== "PI_COMPACT_NOTHING_TO_COMPACT") throw error;
          result = null;
        }
        if (result === null) text = "Pi context is still short; there was nothing to compact.";
        else {
          text = `Pi context compacted${Number.isSafeInteger(result?.tokensBefore) ? ` (${result.tokensBefore} tokens before)` : ""}.`;
          this._publish({
            known: true,
            type: "context_compacted",
            sessionId: active.sessionId,
            turnId: active.turnId,
            contextUsage: unknownRuntimeContextUsage(active.sessionId, {
              contextWindow: active.contextWindow,
              observedAt: this.now(),
              source: "session_stats",
            }),
          });
        }
      } else if (command.command.name === "thinking") {
        active.promptDispatched = true;
        this._acceptActive(active);
        if (command.args) {
          const available = await active.process.request("get_available_thinking_levels", {});
          if (!Array.isArray(available?.levels) || !available.levels.includes(command.args)) {
            throw hostError(
              "RUNTIME_COMMAND_PARAMS_INVALID",
              "Pi thinking level is not available for this model",
            );
          }
          await active.process.request("set_thinking_level", { level: command.args });
        }
        const current = await active.process.request("get_state", {});
        text = `Pi thinking level: ${current.thinkingLevel}`;
      } else {
        active.promptDispatched = true;
        this._acceptActive(active);
        if (command.args) throw hostError("RUNTIME_COMMAND_PARAMS_INVALID", "Usage: /session");
        const stats = await active.process.request("get_session_stats", {});
        text = JSON.stringify(stats, null, 2);
      }
      const current = await active.process.request("get_state", {});
      if (current.sessionId !== active.remoteSessionId)
        throw hostError("PI_RPC_STATE_INVALID", "Pi command changed the session binding");
      this._recordSessionFile(active.sessionId, current.sessionFile);
      await this._observeContextUsage(active, current);
      this._finishActive(active, {
        status: "completed",
        errorCode: null,
        texts: [text],
        usage: emptyPiUsage(),
        responseId: `pi-command-${active.turnId}`,
        provider: null,
        model: null,
      });
      return;
    }
    await submit(() =>
      active.process.request(
        "prompt",
        { message: active.prompt, ...(active.images?.length ? { images: active.images } : {}) },
        {
          timeoutMs: this.acceptanceTimeoutMs,
          requestId: active.promptRequestId,
        },
      ),
    );
    this._acceptActive(active);
    if (active.agentSettled) void this._finishSettled(active);
  }

  _onPiEvent(active, event) {
    if (active.settled || !plain(event) || !safeString(event.type, 128)) return;
    if (event.type === "message_start" && event.message?.role === "assistant") {
      active.messageSequence += 1;
      active.currentMessageId = `pi-message-${active.turnId}-${active.messageSequence}`;
      return;
    }
    if (event.type === "message_update") {
      const update = event.assistantMessageEvent;
      if (!plain(update) || !active.currentMessageId) return;
      if (
        update.type === "text_delta" &&
        safeString(update.delta, MAX_ASSISTANT_TEXT_BYTES, { empty: true })
      ) {
        this._publish({
          known: true,
          method: "pi/message_update",
          type: "text_delta",
          sessionId: active.sessionId,
          turnId: active.turnId,
          itemId: active.currentMessageId,
          delta: update.delta,
        });
      } else if (
        update.type === "thinking_delta" &&
        safeString(update.delta, MAX_ASSISTANT_TEXT_BYTES, { empty: true })
      ) {
        this._publish({
          known: true,
          method: "pi/message_update",
          type: "reasoning_delta",
          sessionId: active.sessionId,
          turnId: active.turnId,
          itemId: `${active.currentMessageId}-reasoning`,
          delta: update.delta,
        });
      }
      return;
    }
    if (
      event.type === "message_end" &&
      event.message?.role === "assistant" &&
      active.currentMessageId
    ) {
      if (
        this.deferredWrite &&
        active.messageSequence === 1 &&
        Array.isArray(event.message.content)
      ) {
        const calls = event.message.content.filter((part) => part?.type === "toolCall");
        if (calls.length === 1 && calls[0].name === "write") {
          try {
            const model = piModelRef(event.message.provider, event.message.model);
            if (!active.model || active.model === model) active.writeCall = { ...calls[0], model };
          } catch {
            /* Missing model identity keeps the normal prompt. */
          }
        }
      }
      const text = messageText(event.message);
      const itemId = active.currentMessageId;
      if (text && !active.completedMessages.has(itemId)) {
        if (Buffer.byteLength(text, "utf8") > MAX_ASSISTANT_TEXT_BYTES) {
          this._failActive(
            active,
            hostError("PI_TURN_OUTPUT_TOO_LARGE", "Pi response is too large"),
          );
          return;
        }
        active.completedMessages.set(itemId, text);
        this._publish({
          known: true,
          method: "pi/message_end",
          type: "text",
          sessionId: active.sessionId,
          turnId: active.turnId,
          itemId,
          text,
          phase: event.message.content.some((part) => part?.type === "toolCall")
            ? "commentary"
            : "final_answer",
          delivery: "local",
        });
      }
      return;
    }
    if (
      event.type === "tool_execution_start" &&
      safeString(event.toolCallId, 512) &&
      safeString(event.toolName, 256)
    ) {
      if (this.deferredWrite) {
        if (
          active.writeStarted ||
          event.toolName !== "write" ||
          active.writeCall?.id !== event.toolCallId ||
          JSON.stringify(active.writeCall.arguments) !== JSON.stringify(event.args)
        )
          active.writeCall = null;
        active.writeStarted = true;
      }
      const input =
        event.args === undefined
          ? undefined
          : safeSnapshot(event.args, {
              registeredSecrets: this.registeredSecrets,
              maxSnapshotBytes: 64 * 1024,
            });
      this._publish({
        known: true,
        method: "pi/tool_execution_start",
        ...require("./context-tool-content").contextToolContent(
          { input: event.args },
          this.registeredSecrets,
        ),
        type: "tool_start",
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: `pi-tool-${event.toolCallId}`,
        toolCallId: event.toolCallId,
        tool: {
          kind: "other",
          name: event.toolName,
          status: "in_progress",
          ...(input === undefined ? {} : { input }),
        },
      });
      return;
    }
    if (
      event.type === "tool_execution_end" &&
      safeString(event.toolCallId, 512) &&
      safeString(event.toolName, 256)
    ) {
      if (
        active.deferredId === event.toolCallId &&
        event.toolName === "write" &&
        event.isError === true &&
        event.result?.content?.[0]?.text === "The user declined this tool call."
      ) {
        active.deferredAbort = active.process.request("abort", {}, { timeoutMs: 3000 }).then(
          () => true,
          () => false,
        );
      }
      const output =
        event.result === undefined
          ? undefined
          : safeSnapshot(event.result, {
              registeredSecrets: this.registeredSecrets,
              maxSnapshotBytes: 64 * 1024,
            });
      this._publish({
        known: true,
        method: "pi/tool_execution_end",
        ...require("./context-tool-content").contextToolContent(
          { output: event.result },
          this.registeredSecrets,
        ),
        type: "tool_result",
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: `pi-tool-${event.toolCallId}`,
        toolCallId: event.toolCallId,
        tool: {
          kind: "other",
          name: event.toolName,
          status: event.isError === true ? "failed" : "completed",
          success: event.isError !== true,
          ...(output === undefined ? {} : { output }),
        },
      });
      return;
    }
    if (
      event.type === "agent_end" &&
      Array.isArray(event.messages) &&
      active.promptDispatched &&
      active.baselineMessageCount > 0 &&
      !this.deferredWrite
    ) {
      // The Pi process owns one prompt. Confirm the exact tail against
      // get_state after settlement before trusting this shortcut.
      active.terminalMessages = event.messages;
    }
    if (event.type === "agent_settled" && !active.commandRpc) {
      active.agentSettled = true;
      if (active.accepted) void this._finishSettled(active);
    }
  }

  async _observeContextUsage(active, state, messages = null, lastUsage = null) {
    if (!active.observeContextUsage) return;
    let stats = null;
    try {
      stats = await active.process.request(
        "get_session_stats",
        {},
        { timeoutMs: Math.min(this.requestTimeoutMs, 2000) },
      );
      if (stats?.sessionId !== undefined && stats.sessionId !== active.remoteSessionId)
        stats = null;
    } catch {
      /* Context observations cannot turn a completed task into a failure. */
    }
    if (active.settled) return;
    const window = state.model?.contextWindow;
    const contextWindow =
      Number.isSafeInteger(window) && window > 0 ? window : active.contextWindow;
    this._publish({
      known: true,
      type: "context_usage",
      sessionId: active.sessionId,
      turnId: active.turnId,
      contextUsage: piRuntimeContextUsage(
        active.sessionId,
        stats,
        contextWindow,
        this.now(),
        messages,
        lastUsage,
      ),
    });
  }

  async _finishSettled(active) {
    if (active.settled || active.finishing) return;
    active.finishing = true;
    try {
      const state = await active.process.request(
        "get_state",
        {},
        { timeoutMs: this.requestTimeoutMs },
      );
      if (!plain(state) || state.sessionId !== active.remoteSessionId) {
        throw hostError("PI_RPC_STATE_INVALID", "Pi terminal state is invalid");
      }
      this._recordSessionFile(active.sessionId, state.sessionFile);
      let turnMessages = active.terminalMessages;
      active.terminalMessages = null;
      let history = null;
      const tailAssistants = turnMessages?.filter((message) => message?.role === "assistant");
      if (
        !tailAssistants?.length ||
        turnMessages[0]?.role !== "user" ||
        active.baselineMessageCount + turnMessages.length !== state.messageCount ||
        tailAssistants.length !== active.messageSequence ||
        !tailAssistants.every(
          (message, i) =>
            messageText(message) ===
            (active.completedMessages.get(`pi-message-${active.turnId}-${i + 1}`) || ""),
        )
      ) {
        const payload = await active.process.request(
          "get_messages",
          {},
          { timeoutMs: this.requestTimeoutMs },
        );
        if (!plain(payload) || !Array.isArray(payload.messages)) {
          throw hostError("PI_RPC_STATE_INVALID", "Pi terminal history is invalid");
        }
        history = payload.messages;
        turnMessages = history.slice(active.baselineMessageCount);
      }
      const assistants = turnMessages.filter((message) => message?.role === "assistant");
      await this._observeContextUsage(active, state, history, assistants.at(-1)?.usage);
      let usage = emptyPiUsage();
      for (const message of assistants) usage = addUsage(usage, piUsage(message.usage));
      if (active.deferredId && !active.interruptRequested) {
        const refused = turnMessages.some(
          (m) =>
            m?.role === "toolResult" &&
            m.toolCallId === active.deferredId &&
            m.toolName === "write" &&
            m.isError === true,
        );
        if (!refused || active.writeCall?.id !== active.deferredId || !(await active.deferredAbort))
          throw hostError("PI_TURN_FAILED", "无法确认 Pi 已取消写入");
        active.drainingWrite = true;
        active.process.endInput();
        const closed = await Promise.race([active.process.closedPromise, delay(this.killGraceMs)]);
        if (active.settled) return;
        if (!active.process.closed || closed?.error || closed?.code !== 0 || closed?.signal) {
          this._killActiveProcess(active, "SIGKILL");
          if (!active.process.closed)
            this.deferredWrite.poison(hostError("RUNTIME_STOP_UNCONFIRMED", "无法确认 Pi 已停止"));
          throw hostError("PI_PROCESS_CLOSE_TIMEOUT", "无法确认 Pi 已停止");
        }
        this.mcpGateIssuer.revokeMcpServer({ reservationId: active.reservationId });
        active.reservationId = null;
        if (active.interruptRequested) throw hostError("PI_TURN_FAILED", "Pi 写入已取消");
        this.deferredWrite.stopped();
        const first = assistants[0];
        return this._finishActive(active, {
          status: "completed",
          usage,
          errorCode: null,
          responseId: responseIdFor(active, assistants),
          provider: first?.provider ?? null,
          model: first?.model ?? null,
          texts: ["新建文件需要你确认。请在工具审批卡片中核对文件路径和内容。"],
        });
      }
      const last = assistants[assistants.length - 1] || null;
      const status =
        active.interruptRequested || last?.stopReason === "aborted"
          ? "interrupted"
          : last?.stopReason === "error"
            ? "failed"
            : "completed";
      // Model, settings and limit errors must not invalidate a valid login.
      const providerFailure =
        status === "failed" ? classifyProviderFailure(last?.errorMessage) : null;
      const authenticationFailed =
        status === "failed" &&
        providerFailure === null &&
        typeof last?.errorMessage === "string" &&
        AUTH_ERROR_PATTERN.test(last.errorMessage);
      const accountBlocked =
        authenticationFailed &&
        /\b(?:user )?account (?:is )?(?:blocked|suspended|deactivated)\b/iu.test(last.errorMessage);
      if (authenticationFailed) {
        this._invalidateAuthentication();
      }
      const textMessages = assistants
        .map((message, index) => ({
          id: `pi-message-${active.turnId}-${index + 1}`,
          text: messageText(message),
        }))
        .filter((message) => message.text.length > 0);
      const texts = textMessages.map((message) => message.text);
      if (texts.some((text) => Buffer.byteLength(text, "utf8") > MAX_ASSISTANT_TEXT_BYTES)) {
        throw hostError("PI_TURN_OUTPUT_TOO_LARGE", "Pi response is too large");
      }
      this._finishActive(active, {
        status,
        failure:
          status === "failed"
            ? runtimeFailureDetail(last?.errorMessage, this.registeredSecrets)
            : null,
        errorCode:
          status === "failed"
            ? accountBlocked
              ? "RUNTIME_ACCOUNT_BLOCKED"
              : authenticationFailed
                ? "AUTH_REQUIRED"
                : (providerFailure ?? "PI_TURN_FAILED")
            : null,
        texts,
        messageIds: textMessages.map((message) => message.id),
        usage,
        responseId: responseIdFor(active, assistants),
        ...(assistants.length &&
        assistants.every(
          (message) =>
            typeof message.usage?.cost?.total === "number" &&
            Number.isFinite(message.usage.cost.total) &&
            message.usage.cost.total >= 0,
        )
          ? { costUsd: assistants.reduce((sum, message) => sum + message.usage.cost.total, 0) }
          : {}),
        provider: safeString(last?.provider, 128) ? last.provider : null,
        model: safeString(last?.model, 512) ? last.model : null,
      });
    } catch (error) {
      this._failActive(active, error);
    }
  }

  _acceptActive(active) {
    if (active.settled || active.accepted) return;
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      if (!turn || turn.acceptance !== "unknown") {
        throw hostError("RUNTIME_TURN_RECEIPT_CONFLICT", "Pi receipt is inconsistent");
      }
      turn.acceptance = "accepted";
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    active.accepted = true;
    active.promptCommit?.();
    clearTimeout(active.acceptanceTimer);
    active.acceptanceTimer = null;
    active.acceptance.resolve({ turn: { id: active.turnId, status: "inProgress", items: [] } });
  }

  _finishActive(active, result) {
    if (active.settled || !TERMINAL_STATUSES.has(result.status)) return;
    const timestamp = this.now();
    const messages = result.texts.map((text, index) => ({
      id: result.messageIds?.[index] ?? `pi-message-${active.turnId}-final-${index + 1}`,
      text,
    }));
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      turn.status = result.status;
      turn.errorCode = result.errorCode;
      turn.assistantMessages = messages;
      turn.responseId = result.responseId;
      turn.provider = result.provider;
      turn.model = result.model;
      turn.usage = result.usage;
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    active.settled = true;
    this._clearActive(active);
    // message_end already sealed live output. Terminal observation
    // only supplies missing messages, keeping the same identities in the ledger.
    messages.forEach(({ id, text }, index) => {
      if (active.completedMessages.get(id) === text) return;
      this._publish({
        known: true,
        method: "pi/agent_settled",
        type: "text",
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: id,
        text,
        phase: index === result.texts.length - 1 ? "final_answer" : "commentary",
        delivery: "local",
      });
    });
    this._publish({
      known: true,
      method: "pi/agent_settled",
      type: "usage",
      sessionId: active.sessionId,
      turnId: active.turnId,
      responseId: result.responseId,
      provider: result.provider,
      model: result.model,
      usage: result.usage,
      ...(typeof result.costUsd === "number" ? { costUsd: result.costUsd } : {}),
    });
    this._publish({
      known: true,
      method: "pi/agent_settled",
      type: "complete",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status: result.status,
      ...(result.failure ? { failure: result.failure } : {}),
    });
    active.terminal.resolve({ status: result.status });
    active.process.endInput();
  }

  _failActive(active, error, options = {}) {
    if (active.settled) return;
    const failure = error?.code ? error : hostError("PI_TURN_FAILED", "Pi turn failed");
    const timestamp = this.now();
    const definitelyRejected = options.definitelyRejected === true || !active.promptDispatched;
    const acceptance = active.accepted ? "accepted" : definitelyRejected ? "failed" : "unknown";
    const status = active.interruptRequested
      ? "interrupted"
      : active.accepted
        ? "interrupted"
        : "failed";
    try {
      this.ledger.update((data) => {
        const session = sessionById(data, active.sessionId);
        const turn = turnById(session, active.turnId);
        turn.acceptance = acceptance;
        turn.status = status;
        turn.errorCode = failure.code;
        turn.updatedAt = Math.max(turn.updatedAt, timestamp);
        session.updatedAt = Math.max(session.updatedAt, timestamp);
      });
    } catch (ledgerFailure) {
      this._killActiveProcess(active, "SIGKILL");
      active.acceptance.reject(ledgerFailure);
      active.terminal.resolve({ status: "interrupted" });
      active.settled = true;
      this._clearActive(active);
      active.process?.endInput();
      return;
    }
    if (failure.code === "AUTH_REQUIRED" || AUTH_ERROR_PATTERN.test(active.process?.stderr || "")) {
      this._invalidateAuthentication();
    }
    active.settled = true;
    active.failed = true;
    if (!active.process?.closed) this._killActiveProcess(active, "SIGKILL");
    this._clearActive(active);
    if (!active.accepted) active.acceptance.reject(failure);
    this._publish({
      known: true,
      method: "pi/error",
      type: "complete",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status,
      errorCode: failure.code,
    });
    active.terminal.resolve({ status });
    active.process?.endInput();
  }

  _clearActive(active) {
    clearTimeout(active.acceptanceTimer);
    clearTimeout(active.promptTimer);
    active.acceptanceTimer = null;
    active.promptTimer = null;
    active.promptDeadlineAt = null;
    active.promptTimeoutPaused = false;
    active.promptPauseDepth = 0;
    if (active.commandContextFile) {
      const { target, dev, ino } = active.commandContextFile;
      try {
        const stat = validatePrivateStat(this.fs.lstatSync(target), target);
        if (stat.dev === dev && stat.ino === ino) this.fs.unlinkSync(target);
      } catch (error) {
        if (error?.code !== "ENOENT") {
          try {
            this.onDiagnostic?.({ code: "PI_COMMAND_CONTEXT_CLEANUP_FAILED" });
          } catch {}
        }
      }
      active.commandContextFile = null;
    }
    if (active.reservationId) {
      try {
        this.mcpGateIssuer.revokeMcpServer({ reservationId: active.reservationId });
      } catch {}
      active.reservationId = null;
    }
    if (this.activeTurns.get(active.sessionId) === active)
      this.activeTurns.delete(active.sessionId);
  }

  _onProcessClosed(active, result) {
    if (active.drainingWrite) return;
    if (!active.settled) {
      const projectionFailed =
        result?.code === 78 &&
        this.modelSecretEndpoints?.has(active.sessionId) &&
        /(?:^|\n)SECRET_MODEL_PROJECTION_UNAVAILABLE\n?$/u.test(result?.stderr || "");
      const auth = AUTH_ERROR_PATTERN.test(`${result?.stderr || ""}`);
      const failure = ["PI_TOOL_DESCRIPTION_TOO_LARGE", "PI_TOOL_CATALOG_TOO_LARGE"].includes(
        result?.error?.code,
      )
        ? result.error
        : hostError(
            projectionFailed
              ? "SECRET_MODEL_PROJECTION_UNAVAILABLE"
              : auth
                ? "AUTH_REQUIRED"
                : "PI_PROCESS_CLOSED",
            projectionFailed
              ? "Local model projection did not complete"
              : auth
                ? "Pi authentication is required"
                : "Pi process closed before settlement",
          );
      this._failActive(active, failure, { definitelyRejected: !active.promptDispatched });
    }
    const previous = turnById(sessionById(this.ledger.snapshot(), active.sessionId), active.turnId);
    if (previous?.acceptance !== "unknown" || !TERMINAL_STATUSES.has(previous.status)) return;
    // Preserve the unknown receipt for deduplication, but persist the actual
    // worker exit so a different operation can safely continue this session.
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      turn.executionEndedAt = Math.max(turn.createdAt, timestamp);
      turn.updatedAt = Math.max(turn.updatedAt, turn.executionEndedAt);
      session.updatedAt = Math.max(session.updatedAt, turn.updatedAt);
    });
  }

  async _onExtensionRequest(active, request) {
    if (active.deferredId || active.deferringWrite)
      return { type: "extension_ui_response", id: request.id, cancelled: true };
    const {
      PI_HOOK_TITLE,
      PI_CALL_BINDING_TITLE,
      piNativeHookCapabilities,
    } = require("./pi-hook-contract");
    if (
      request.method === "input" &&
      [PI_HOOK_TITLE, PI_CALL_BINDING_TITLE].includes(request.title)
    ) {
      const binding = request.title === PI_CALL_BINDING_TITLE;
      const method = binding ? "mcpServer/elicitation/request" : "shoggoth/hooks/tool";
      const handler = this.serverRequestHandlers.get(method);
      const cancel = { type: "extension_ui_response", id: request.id, cancelled: true };
      if (
        !handler ||
        active.settled ||
        request.timeout !== undefined ||
        !safeString(request.placeholder, 64 * 1024) ||
        (!binding &&
          (!this.nativeHookScope ||
            piNativeHookCapabilities(this).runtime_builtin?.guard.status !== "supported"))
      )
        return cancel;
      let input;
      try {
        input = JSON.parse(request.placeholder);
        if (binding) {
          if (
            !require("./runtime-mcp-call-binding").parseBindingElicitation({
              ...input,
              serverName: "shoggoth",
            })
          )
            return cancel;
        } else {
          input = require("./hook-contract").safeJson(input, 65536);
          if (input.phase === "before" && !this.nativeHookScope.toolNames.includes(input.toolName))
            return cancel;
        }
      } catch {
        return cancel;
      }
      this._pausePromptTimeout(active);
      try {
        const response = await handler(
          binding
            ? {
                ...input,
                serverName: "shoggoth",
                sessionId: active.sessionId,
                turnId: active.turnId,
              }
            : { sessionId: active.sessionId, turnId: active.turnId, request: input },
          { sourceMethod: "extension_ui_request" },
        );
        const value = binding
          ? response?.action === "accept"
            ? "accept"
            : "cancel"
          : JSON.stringify(response);
        return safeString(value, 64 * 1024)
          ? { type: "extension_ui_response", id: request.id, value }
          : cancel;
      } catch (error) {
        if (binding) return cancel;
        return {
          type: "extension_ui_response",
          id: request.id,
          value: JSON.stringify({
            errorCode: /^HOOK_[A-Z_]+$/u.test(error.code || "")
              ? error.code
              : "HOOK_NATIVE_CALL_FAILED",
          }),
        };
      } finally {
        this._resumePromptTimeout(active);
      }
    }
    const permissionMatch =
      request.method === "confirm" &&
      request.timeout === undefined &&
      /^Allow Pi ([a-z][a-z0-9_-]{0,63})\?$/u.exec(request.title || "");
    const toolName = permissionMatch?.[1] || null;
    const approvalMethod = ["edit", "write"].includes(toolName)
      ? "item/fileChange/requestApproval"
      : "item/commandExecution/requestApproval";
    const method = toolName === null ? "mcpServer/elicitation/request" : approvalMethod;
    const handler = this.serverRequestHandlers.get(method);
    if (!handler || active.settled) {
      return { type: "extension_ui_response", id: request.id, cancelled: true };
    }
    if (toolName !== null) {
      this._pausePromptTimeout(active);
      try {
        // The Shoggoth extension sends the bash command, or the tool input as JSON.
        // The confirm title ("Allow Pi edit?") only restates the tool.
        const detail =
          typeof request.message === "string" && request.message.length <= 16 * 1024
            ? request.message
            : "";
        let toolInput;
        if (toolName === "bash") toolInput = detail ? { command: detail } : undefined;
        else {
          try {
            toolInput = JSON.parse(detail);
          } catch {}
          if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput))
            toolInput = undefined;
        }
        if (
          this.deferredWrite &&
          toolName === "write" &&
          active.writeStarted &&
          active.writeCall &&
          active.messageSequence === 1 &&
          active.accepted &&
          !active.interruptRequested &&
          toolInput &&
          Object.keys(toolInput).sort().join(",") === "content,path" &&
          JSON.stringify(active.writeCall.arguments) === detail
        ) {
          active.deferringWrite = true;
          try {
            const id = active.writeCall.id;
            await this.deferredWrite.prepare(active, id, {
              file_path: toolInput.path,
              content: toolInput.content,
            });
            active.deferredId = id;
            return { type: "extension_ui_response", id: request.id, confirmed: false };
          } catch {
            /* Unsupported calls keep their live permission prompt. */
          } finally {
            active.deferringWrite = false;
          }
        }
        const params =
          method === "item/fileChange/requestApproval"
            ? {
                sessionId: active.sessionId,
                turnId: active.turnId,
                itemId: request.id,
                grantRoot: active.cwd,
                toolName,
                ...(toolInput
                  ? { toolInput: safeSnapshot(toolInput, { maxSnapshotBytes: 16 * 1024 }) }
                  : {}),
                sessionApprovalAvailable: false,
              }
            : {
                sessionId: active.sessionId,
                turnId: active.turnId,
                itemId: request.id,
                ...(toolName === "bash" && detail ? { command: detail } : {}),
                cwd: active.cwd,
                toolName,
                ...(toolInput
                  ? { toolInput: safeSnapshot(toolInput, { maxSnapshotBytes: 16 * 1024 }) }
                  : {}),
                sessionApprovalAvailable: false,
              };
        const response = await handler(params, { method, sourceMethod: "extension_ui_request" });
        return {
          type: "extension_ui_response",
          id: request.id,
          confirmed: ["accept", "acceptForSession"].includes(response?.decision),
        };
      } finally {
        this._resumePromptTimeout(active);
      }
    }
    const productConfirmation =
      request.method === "select" &&
      request.timeout === undefined &&
      typeof request.title === "string" &&
      request.title.startsWith(PRODUCT_CONFIRMATION_SELECT_PREFIX) &&
      Array.isArray(request.options) &&
      request.options.length === 2 &&
      request.options[0] === "确认执行" &&
      request.options[1] === "取消";
    const fieldId = productConfirmation ? "confirm_product_action" : "answer";
    const title = productConfirmation
      ? request.title.slice(PRODUCT_CONFIRMATION_SELECT_PREFIX.length)
      : request.title;
    let requestedSchema;
    if (request.method === "select") {
      if (
        !Array.isArray(request.options) ||
        request.options.length === 0 ||
        request.options.length > 32 ||
        !request.options.every((item) => safeString(item, 1024))
      ) {
        return { type: "extension_ui_response", id: request.id, cancelled: true };
      }
      requestedSchema = {
        type: "object",
        properties: {
          [fieldId]: { type: "string", title: title || "Choose", enum: request.options },
        },
        required: [fieldId],
      };
    } else if (request.method === "confirm") {
      requestedSchema = {
        type: "object",
        properties: {
          answer: { type: "string", title: request.title || "Confirm", enum: ["Allow", "Deny"] },
        },
        required: ["answer"],
      };
    } else {
      requestedSchema = {
        type: "object",
        properties: {
          answer: {
            type: "string",
            title: request.title || "Input",
            ...(safeString(request.placeholder, 16 * 1024)
              ? { description: request.placeholder }
              : {}),
          },
        },
        required: ["answer"],
      };
    }
    if (productConfirmation) this._pausePromptTimeout(active);
    let response;
    try {
      response = await handler(
        {
          sessionId: active.sessionId,
          turnId: active.turnId,
          serverName: "pi",
          mode: "form",
          message: request.message || title || "Pi requires input",
          requestedSchema,
          elicitationId: request.id,
        },
        {},
      );
    } finally {
      if (productConfirmation) this._resumePromptTimeout(active);
    }
    if (response?.action !== "accept") {
      return { type: "extension_ui_response", id: request.id, cancelled: true };
    }
    const answer = response.content?.[fieldId];
    if (request.method === "confirm") {
      return { type: "extension_ui_response", id: request.id, confirmed: answer === "Allow" };
    }
    if (!safeString(answer, 64 * 1024, { empty: true })) {
      return { type: "extension_ui_response", id: request.id, cancelled: true };
    }
    return { type: "extension_ui_response", id: request.id, value: answer };
  }

  _recordSessionFile(sessionId, value) {
    if (value === undefined) return;
    if (!safeString(value, 4096) || !path.isAbsolute(value)) {
      throw hostError("PI_SESSION_FILE_INVALID", "Pi session file is invalid");
    }
    const resolved = path.resolve(value);
    const relative = path.relative(this.ledger.sessionDir, resolved);
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw hostError("PI_SESSION_FILE_INVALID", "Pi session file escapes managed storage");
    }
    this.ledger.update((data) => {
      const session = sessionById(data, sessionId);
      if (!session) throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session was not found");
      if (session.sessionFile !== null && session.sessionFile !== resolved) {
        throw hostError("PI_SESSION_FILE_INVALID", "Pi session file binding changed");
      }
      session.sessionFile = resolved;
    });
  }

  _deleteSessionFile(target) {
    const resolved = path.resolve(target);
    const relative = path.relative(this.ledger.sessionDir, resolved);
    if (
      relative === "" ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`) ||
      path.isAbsolute(relative)
    ) {
      throw hostError("PI_SESSION_FILE_INVALID", "Pi session file escapes managed storage");
    }
    try {
      const stat = this.fs.lstatSync(resolved);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)
        throw new Error("unsafe file");
      const realRoot = this.fs.realpathSync(this.ledger.sessionDir);
      const realTarget = this.fs.realpathSync(resolved);
      const realRelative = path.relative(realRoot, realTarget);
      if (
        realRelative === "" ||
        realRelative === ".." ||
        realRelative.startsWith(`..${path.sep}`) ||
        path.isAbsolute(realRelative)
      )
        throw new Error("escaped file");
      this.fs.unlinkSync(resolved);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw hostError("PI_SESSION_DELETE_FAILED", "Pi session file could not be deleted safely");
      }
    }
  }

  _modelCatalogIdentity(authGeneration = this.profileState.authGeneration || 0) {
    return modelCatalogIdentity({
      fs: this.fs,
      values: [
        this.runtimeEnvironment,
        this.cliVersion,
        authGeneration,
        PARENT_ENV_ALLOWLIST.map((key) => [key, this.parentEnv[key] ?? null]),
      ],
      files: [
        this.binaryPath,
        ...["auth.json", "settings.json", "models.json", "models-store.json"].map((name) =>
          path.join(this.home, name),
        ),
      ],
    });
  }

  _invalidateAuthentication() {
    this.profileState.auth = null;
    this.profileState.authExpiresAt = 0;
    this.profileState.authGeneration = (this.profileState.authGeneration || 0) + 1;
    this.modelCatalogCache.invalidate();
  }

  async _ensureModelCatalog({ model } = {}) {
    try {
      return await this._readModelCatalog(model);
    } catch (error) {
      // Catalog discovery is read-only. A peer host retiring or credentials
      // changing may invalidate a shared in-flight probe; validate once in the
      // new generation, never replay a turn or hide an auth/transport failure.
      if (error?.code !== "RUNTIME_MODEL_CATALOG_CHANGED" || this.state !== "ready") throw error;
      return this._readModelCatalog(model);
    }
  }

  async _readModelCatalog(model) {
    const key = this._modelCatalogIdentity();
    const models = await this.modelCatalogCache.read({
      key,
      now: this.now,
      isCurrent: () => this.state === "ready" && key === this._modelCatalogIdentity(),
      // An unspecified/default or previously unknown model still requires a
      // fresh catalog. Never silently substitute an old default at execution.
      allowStale: (catalog) =>
        typeof model === "string" && catalog.some((candidate) => candidate.model === model),
      onRefreshError: (error) => {
        const authFailure = [
          "AUTH_REQUIRED",
          "RUNTIME_AUTH_REQUIRED",
          "RUNTIME_ACCOUNT_BLOCKED",
        ].includes(error?.code);
        if (authFailure) {
          this._invalidateAuthentication();
        }
        try {
          this.onDiagnostic?.({
            code: authFailure ? error.code : "RUNTIME_MODEL_CATALOG_UNAVAILABLE",
          });
        } catch {}
      },
      load: async () => {
        const rpc = this._spawnControlRpc();
        try {
          const [state, payload] = await Promise.all([
            rpc.request("get_state", {}, { timeoutMs: this.requestTimeoutMs }),
            rpc.request("get_available_models", {}, { timeoutMs: this.requestTimeoutMs }),
          ]);
          return validateCatalog(state, payload);
        } finally {
          rpc.endInput();
          await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
          if (!rpc.closed) rpc.kill("SIGKILL");
        }
      },
    });
    this._assertReady();
    if (key !== this._modelCatalogIdentity()) {
      throw hostError("RUNTIME_MODEL_CATALOG_CHANGED", "Pi model catalog identity changed");
    }
    this.profileState.models = models;
    return models;
  }

  async commandsList(input = {}) {
    this._assertReady();
    if (input.sessionId != null) this._requireSession(input.sessionId);
    this._sessionCwd(input.cwd);
    if (this.commandCatalog && this.commandsExpiresAt > this.now()) {
      return {
        supported: true,
        reason: null,
        commands: mergeNativeCommands("pi", this.commandCatalog),
      };
    }
    const rpc = this._spawnControlRpc({ commands: true });
    try {
      const payload = await rpc.request("get_commands", {}, { timeoutMs: this.requestTimeoutMs });
      const dynamic = normalizeRuntimeCommands(
        (payload?.commands || []).map((entry) => ({
          ...entry,
          description: entry.description || "",
          source: `Pi ${entry.source || "runtime"}`,
        })),
      );
      this.commandCatalog = normalizeRuntimeCommands([
        ...PI_RPC_COMMANDS,
        ...dynamic.filter(
          (entry) => !PI_RPC_COMMANDS.some((builtin) => builtin.name === entry.name),
        ),
      ]);
      this.commandsExpiresAt = this.now() + 5_000;
      return {
        supported: true,
        reason: null,
        commands: mergeNativeCommands("pi", this.commandCatalog),
      };
    } finally {
      rpc.endInput();
      await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
      if (!rpc.closed) rpc.kill("SIGKILL");
    }
  }

  async commandExecute(input) {
    this._assertExecutionInstance();
    const catalog = await this.commandsList(input);
    const parsed = requireRuntimeCommand(input?.text, catalog.commands, "pi");
    return { kind: "send", text: parsed.text, warning: null };
  }

  async resolveModelOnly(input) {
    return require("./runtime-model-resolution").runBoundedModelResolution(
      input,
      async (signal) => {
        this._assertReady();
        if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model discovery canceled");
        const identity = this._modelCatalogIdentity(),
          rpc = this._spawnControlRpc({ model: input.model });
        const abort = () => rpc.kill();
        signal.addEventListener("abort", abort, { once: true });
        try {
          const state = await rpc.request("get_state"),
            model = state?.model;
          this._assertReady();
          if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model discovery canceled");
          if (identity !== this._modelCatalogIdentity())
            throw hostError("RUNTIME_MODEL_CATALOG_CHANGED", "Pi model configuration changed");
          if (
            !model ||
            !safeString(model.provider, 128) ||
            !safeString(model.id, 512) ||
            model.provider === "unknown"
          ) {
            throw hostError("RUNTIME_MODEL_UNAVAILABLE", "Pi has no selected model");
          }
          return { model: piModelRef(model.provider, model.id), provider: model.provider };
        } finally {
          signal.removeEventListener("abort", abort);
          rpc.endInput();
          rpc.kill();
          await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
          if (!rpc.closed) {
            rpc.kill("SIGKILL");
            await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
          }
          if (!rpc.closed)
            // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
            throw hostError("RUNTIME_STOP_UNCONFIRMED", "Model discovery worker did not stop");
        }
      },
    );
  }

  async generateModelOnly(input) {
    return require("./runtime-model-only").runBoundedModelOnly(input, async (signal) => {
      this._assertReady();
      if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model task canceled");
      const identity = this._modelCatalogIdentity();
      const done = makeDeferred();
      let streamedText = "",
        streamFailed = false;
      const rpc = this._spawnControlRpc({
        model: input.model,
        onEvent: (event) => {
          if (streamFailed || signal.aborted) return;
          try {
            if (event.type === "message_start" && event.message?.role === "assistant") {
              streamedText = "";
              input.onText?.(streamedText);
            }
            const update = event.type === "message_update" && event.assistantMessageEvent;
            if (
              update?.type === "thinking_delta" &&
              typeof update.delta === "string" &&
              update.delta.length
            )
              input.onProgress?.();
            if (update?.type === "text_delta") {
              if (
                !safeString(update.delta, 32 * 1024, { empty: true }) ||
                Buffer.byteLength(streamedText) + Buffer.byteLength(update.delta) > 32 * 1024
              ) {
                throw modelOnlyOutputError(update.delta, Buffer.byteLength(streamedText));
              }
              if (update.delta.length) input.onProgress?.();
              streamedText += update.delta;
              input.onText?.(streamedText);
            }
            if (event.type === "message_end" && event.message?.role === "assistant") {
              const text = messageText(event.message);
              if (!safeString(text, 32 * 1024, { empty: true })) throw modelOnlyOutputError(text);
              input.onText?.(text);
            }
            if (event.type === "tool_execution_start") {
              input.onText?.("");
              throw hostError("MODEL_ONLY_TOOLS_FORBIDDEN", "Tool-free contract violated");
            }
            if (["agent_end", "agent_settled"].includes(event.type)) done.resolve();
          } catch (error) {
            streamFailed = true;
            done.reject(error);
          }
        },
      });
      const abort = () => {
        rpc.kill();
        done.reject(hostError("MODEL_ONLY_CANCELED", "Model task canceled"));
      };
      signal.addEventListener("abort", abort, { once: true });
      void rpc.closedPromise.then(() =>
        done.reject(hostError("MODEL_ONLY_ACCEPTANCE_UNKNOWN", "Model task disconnected")),
      );
      try {
        // Pi may choose another model when its configured default is unusable.
        // auth check requires an explicit model; check this worker's real route.
        const state = await rpc.request("get_state");
        const model = state?.model;
        const selectedModel =
          model &&
          safeString(model.provider, 128) &&
          safeString(model.id, 512) &&
          model.provider !== "unknown"
            ? piModelRef(model.provider, model.id)
            : null;
        if (!selectedModel)
          throw hostError("AUTH_REQUIRED", "Pi model worker has no authenticated model");
        if (input.model && input.model !== selectedModel) {
          throw hostError(
            "RUNTIME_MODEL_UNAVAILABLE",
            "Pi model worker selected a different model",
          );
        }
        const auth = await this._runControl(
          ["auth", "check", "--model", selectedModel, "--json", "--no-refresh"],
          { timeoutMs: 15_000, signal },
        );
        let authentication = null;
        try {
          authentication = JSON.parse(auth.stdout);
        } catch {}
        this._assertReady();
        if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model task canceled");
        if (identity !== this._modelCatalogIdentity()) {
          throw hostError(
            "RUNTIME_MODEL_CATALOG_CHANGED",
            "Pi model configuration changed before dispatch",
          );
        }
        if (auth.code !== 0 || authentication?.status !== "ready") {
          throw hostError("AUTH_REQUIRED", "Pi model worker requires authentication");
        }
        if (input.execution) {
          const available = await rpc.request("get_available_thinking_levels", {});
          const settings = require("./memory-model-settings").resolveMemoryModelExecution(
            input.execution,
            {
              thinkingOptions: available?.levels,
              thinkingDefault: state.thinkingLevel ?? null,
              fastTier: null,
            },
          );
          if (settings.thinkingLevel !== undefined) {
            await rpc.request("set_thinking_level", { level: settings.thinkingLevel });
          }
          // The capability query and setter both cross an async boundary. The
          // same private worker must still own the selected model at dispatch.
          const current = await rpc.request("get_state");
          this._assertReady();
          if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model task canceled");
          if (
            identity !== this._modelCatalogIdentity() ||
            current?.model?.provider !== model.provider ||
            current?.model?.id !== model.id ||
            (settings.thinkingLevel !== undefined &&
              current.thinkingLevel !== settings.thinkingLevel)
          ) {
            throw hostError(
              "RUNTIME_MODEL_CATALOG_CHANGED",
              "Pi model settings changed before dispatch",
            );
          }
        }
        input.assertCurrent?.();
        await rpc.request("prompt", { message: input.prompt });
        await done.promise;
        const result = await rpc.request("get_messages");
        const assistants = (result?.messages || []).filter(
          (message) => message.role === "assistant",
        );
        const last = assistants.at(-1);
        if (!last || ["error", "aborted", "toolUse"].includes(last.stopReason)) {
          if (last?.stopReason === "error") {
            const providerFailure = classifyProviderFailure(last.errorMessage);
            if (providerFailure)
              throw hostError(providerFailure, "Pi model worker provider failed");
            if (
              typeof last.errorMessage === "string" &&
              AUTH_ERROR_PATTERN.test(last.errorMessage)
            ) {
              throw hostError("AUTH_REQUIRED", "Pi model worker requires authentication");
            }
          }
          throw hostError(
            "MODEL_ONLY_OUTPUT_INVALID",
            "Model task did not produce a final response",
          );
        }
        let usage = emptyPiUsage();
        for (const message of assistants) usage = addUsage(usage, piUsage(message.usage));
        return {
          text: messageText(last),
          model: last.model || input.model,
          provider: last.provider || null,
          usage,
        };
      } finally {
        signal.removeEventListener("abort", abort);
        rpc.endInput();
        rpc.kill();
        await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
        if (!rpc.closed) {
          rpc.kill("SIGKILL");
          await Promise.race([rpc.closedPromise, delay(this.killGraceMs)]);
        }
        // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
        if (!rpc.closed) throw hostError("RUNTIME_STOP_UNCONFIRMED", "Model worker did not stop");
      }
    });
  }

  _spawnControlRpc(options = {}) {
    const args = [
      "--mode",
      "rpc",
      "--no-session",
      "--no-tools",
      "--no-extensions",
      ...(!options.commands ? ["--no-skills", "--no-prompt-templates"] : []),
      "--no-themes",
      "--no-context-files",
      "--no-approve",
      "--offline",
    ];
    if (options.model) {
      const model = parsePiModelRef(options.model);
      if (!model) throw hostError("RUNTIME_MODEL_UNAVAILABLE", "Pi model is unavailable");
      args.push("--provider", model.provider, "--model", model.modelId);
    }
    let child;
    try {
      child = this.spawnProcess(this.binaryPath, args, {
        cwd: options.commands ? this.workspace || this.userHome : this.userHome,
        env: this._spawnEnvironment(),
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      throw hostError("PI_PROCESS_SPAWN_FAILED", "Pi control RPC could not start");
    }
    const rpc = new PiRpcProcess({
      child,
      requestTimeoutMs: this.requestTimeoutMs,
      maxFrameBytes: this.maxFrameBytes,
      maxStreamBytes: this.maxStreamBytes,
      randomUUID: this.randomUUID,
      onEvent: options.onEvent || (() => {}),
      onFatal: (error) => {
        try {
          this.onDiagnostic?.({ code: error?.code || "PI_CONTROL_RPC_FAILED" });
        } catch {}
      },
    });
    const marker = makeDeferred();
    this.controlProcesses.set(child, marker);
    void rpc.closedPromise
      .then(() => {
        this.controlProcesses.delete(child);
        marker.resolve();
      })
      .catch(() => {});
    return rpc;
  }

  _validateModel(model, models = this.profileState.models) {
    if (model === undefined || model === null) return null;
    if (
      !safeString(model, 640) ||
      !parsePiModelRef(model) ||
      !models?.some((candidate) => candidate.model === model)
    ) {
      throw hostError("RUNTIME_MODEL_UNAVAILABLE", "Pi model is unavailable");
    }
    return model;
  }

  _sessionCwd(value) {
    const cwd =
      value === undefined || value === null
        ? this.workspace || this.userHome
        : normalizePiWorkspace(value);
    if (this.workspace !== null && cwd !== this.workspace) {
      throw hostError("PI_WORKSPACE_INVALID", "Pi workspace route changed");
    }
    try {
      const stat = this.fs.lstatSync(cwd);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("unsafe cwd");
    } catch {
      throw hostError("PI_WORKSPACE_INVALID", "Pi workspace is unavailable");
    }
    return cwd;
  }

  _assertInputPermissionPolicy(value) {
    return normalizePiPermissionPolicy(value);
  }

  _requireSession(sessionId) {
    if (!safeString(sessionId, 512)) {
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "Pi session id is invalid");
    }
    const session = sessionById(this.ledger.snapshot(), sessionId);
    if (!session) throw hostError("RUNTIME_SESSION_NOT_FOUND", "Pi session was not found");
    return session;
  }

  _projectSession(session, includeTurns = false) {
    return defined({
      id: session.id,
      source: session.source,
      cwd: session.cwd,
      name: session.title,
      archived: session.archived,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      ...(includeTurns
        ? {
            turns: session.turns.map((turn) => ({
              id: turn.id,
              status: turn.status,
              ...(turn.errorCode ? { errorCode: turn.errorCode } : {}),
              itemsView: "full",
              items:
                turn.acceptance !== "accepted"
                  ? []
                  : [
                      { type: "userMessage", clientId: turn.operationId },
                      ...turn.assistantMessages.map((message) => ({
                        id: message.id,
                        type: "agentMessage",
                        text: message.text,
                        phase: "final_answer",
                        delivery: "local",
                      })),
                    ],
            })),
          }
        : {}),
    });
  }

  _promptText(sessionId, input) {
    return this._promptParts(sessionId, input, null).text;
  }

  _promptParts(sessionId, input, ledger = this.promptLedger) {
    if (parseRuntimeCommand(input.prompt, this.commandCatalog || PI_RPC_COMMANDS)) {
      ledger?.reset(sessionId);
      return { text: input.prompt.trim(), commit() {} };
    }
    const delivery = require("./native-instruction-delivery");
    const { blocks, commit } = delivery.promptBlocks(ledger, sessionId, {
      context: typeof input.context === "string" ? input.context : "",
      contextIndex: input.contextIndex ?? null,
      run: delivery.splitTurnInstructions(delivery.turnInstructions(input)).run,
    });
    blocks.push(`CURRENT USER REQUEST\n${input.prompt}`);
    return { text: blocks.join("\n\n"), commit };
  }

  _spawnEnvironment(entries = [], reserved = {}) {
    const env = Object.create(null);
    for (const key of PARENT_ENV_ALLOWLIST) {
      const value = this.parentEnv[key];
      if (key === "NODE_USE_ENV_PROXY" && !["0", "1"].includes(value)) continue;
      if (
        typeof value === "string" &&
        value.isWellFormed() &&
        !value.includes("\0") &&
        Buffer.byteLength(value, "utf8") <= 64 * 1024
      )
        env[key] = value;
    }
    env.PATH = runtimePath(env.PATH, this.userHome);
    env.HOME = this.runtimeEnvironment.spawnEnv.HOME;
    env.PI_CODING_AGENT_DIR = this.runtimeEnvironment.spawnEnv.PI_CODING_AGENT_DIR;
    env.PI_CODING_AGENT_SESSION_DIR = this.ledger?.sessionDir || path.join(this.home, "sessions");
    env.PI_TELEMETRY = "0";
    env.PI_OFFLINE = "1";
    for (const entry of entries) {
      if (
        !plain(entry) ||
        !/^[A-Z][A-Z0-9_]{0,63}$/u.test(entry.name) ||
        !safeString(entry.value, 4096, { empty: true })
      ) {
        throw hostError("PI_MCP_CONFIG_INVALID", "Pi MCP environment is invalid");
      }
      env[entry.name] = entry.value;
    }
    for (const [name, value] of Object.entries(reserved)) {
      if (!/^[A-Z][A-Z0-9_]{0,63}$/u.test(name) || !safeString(value, 32 * 1024)) {
        throw hostError("PI_MCP_CONFIG_INVALID", "Pi MCP bridge environment is invalid");
      }
      env[name] = value;
    }
    // Keep local projection and MCP bodies off the external proxy path.
    const bypass = new Set(
      [env.NO_PROXY, env.no_proxy].filter(Boolean).flatMap((value) =>
        value
          .split(",")
          .map((host) => host.trim())
          .filter(Boolean),
      ),
    );
    for (const host of ["localhost", "127.0.0.1", "::1"]) bypass.add(host);
    env.NO_PROXY = env.no_proxy = [...bypass].join(",");
    return env;
  }

  _runControl(args, options = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some((arg) => !safeString(arg, 4096))) {
      return Promise.reject(hostError("PI_CONTROL_INVALID", "Pi control command is invalid"));
    }
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnProcess(this.binaryPath, args, {
          cwd: this.userHome,
          env: this._spawnEnvironment(),
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch {
        reject(hostError("PI_PROCESS_SPAWN_FAILED", "Pi control process failed"));
        return;
      }
      if (
        !child ||
        typeof child.on !== "function" ||
        !child.stdout ||
        !child.stderr ||
        typeof child.kill !== "function"
      ) {
        retireFailedSpawn(child);
        try {
          killStartedChild(child, "SIGKILL");
        } catch {}
        reject(hostError("PI_PROCESS_SPAWN_FAILED", "Pi control process is invalid"));
        return;
      }
      const marker = makeDeferred();
      this.controlProcesses.set(child, marker);
      let stdout = "";
      let stderr = "";
      let settled = false;
      let canceled = false;
      const onAbort = () => {
        canceled = true;
        try {
          killStartedChild(child, "SIGKILL");
        } catch {}
      };
      const clearAbort = () => options.signal?.removeEventListener("abort", onAbort);
      const append = (current, chunk) => {
        const next = `${current}${Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)}`;
        if (Buffer.byteLength(next, "utf8") > MAX_CONTROL_OUTPUT_BYTES) {
          throw hostError("PI_CONTROL_OUTPUT_TOO_LARGE", "Pi control output is too large");
        }
        return next;
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearAbort();
        try {
          killStartedChild(child, "SIGKILL");
        } catch {}
        reject(hostError("PI_CONTROL_TIMEOUT", "Pi control command timed out"));
      }, timeoutMs);
      timer.unref?.();
      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearAbort();
        try {
          killStartedChild(child, "SIGKILL");
        } catch {}
        reject(error);
      };
      child.stdout.on("data", (chunk) => {
        try {
          stdout = append(stdout, chunk);
        } catch (error) {
          fail(error);
        }
      });
      child.stderr.on("data", (chunk) => {
        try {
          stderr = append(stderr, chunk);
        } catch (error) {
          fail(error);
        }
      });
      child.on("error", () => fail(hostError("PI_PROCESS_FAILED", "Pi control process failed")));
      child.on("close", (code, signal) => {
        this.controlProcesses.delete(child);
        marker.resolve();
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearAbort();
        if (canceled) reject(hostError("MODEL_ONLY_CANCELED", "Model task canceled"));
        else resolve({ code, signal, stdout, stderr });
      });
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) onAbort();
    });
  }

  _publish(event) {
    for (const listener of [...this.listeners]) {
      try {
        listener(Object.freeze(event));
      } catch {}
    }
  }

  _assertReady() {
    if (this.state !== "ready") throw hostError("PI_RUNTIME_NOT_READY", "Pi runtime is not ready");
  }

  _assertExecutionInstance() {
    this._assertReady();
    if (this.controlInstance) {
      throw hostError("RUNTIME_CAPABILITY_UNSUPPORTED", "Pi control hosts cannot run sessions");
    }
  }
}

module.exports = {
  PiRuntimeHost,
  addUsage,
  piUsage,
  securePiCredentialPresent,
  validateCatalog,
};
