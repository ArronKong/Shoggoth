const { modelOnlyOutputError } = require("./runtime-model-only");
const { runtimeFailureDetail } = require("./runtime-failure-detail");
const { projectLedgerSession } = require("./runtime-ledger-content");
const { openRuntimeLedger, settledRuntimeSession } = require("./runtime-shared-ledger");
const { retireFailedSpawn, killStartedChild } = require("./failed-spawn");

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { quotaSnapshot, validQuotaScope } = require("../core/oauth-account-quota");
const { statIfExists } = require("./private-file");
const { serviceError } = require("./security");
const { mergeNativeCommands, requireRuntimeCommand } = require("./native-cli-commands");
const { runtimeBinding } = require("./runtime-adapter");
const { validateResolvedEnvironment } = require("./runtime-account-resolver");
const { getModelCatalogCache, modelCatalogIdentity } = require("./model-catalog-cache");
const { validModelCapabilities } = require("./chat-model-settings");
const { effortId } = require("./model-reasoning-catalog");
const { DeepSeekHarnessProcess } = require("./deepseek-harness-process");
const { guardRuntimeTurnSubmission } = require("./runtime-turn-send-guard");
const {
  DEFAULT_MCP_TOOL_TIMEOUT_MS,
  DEFAULT_SERVER_REQUEST_TIMEOUT_MS,
} = require("./interactive-timeouts");
const {
  DeepSeekHarnessRuntimeLedger,
  emptyDeepSeekHarnessUsage,
} = require("./deepseek-harness-runtime-ledger");
const {
  DEEPSEEK_HARNESS_RUNTIME,
  assertDeepSeekHarnessBridgePath,
  normalizeDeepSeekHarnessPermissionPolicy,
  normalizeDeepSeekHarnessWorkspace,
  parseDeepSeekHarnessVersion,
  prepareDeepSeekHarnessRuntimeAccountIntegration,
  resolveDeepSeekHarnessLaunch,
} = require("./deepseek-harness-runtime-paths");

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
  "ANTHROPIC_AUTH_TOKEN",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_OAUTH_TOKEN",
  "OPENAI_API_KEY",
  "AZURE_OPENAI_API_KEY",
  "AZURE_OPENAI_BASE_URL",
  "AZURE_OPENAI_RESOURCE_NAME",
  "AZURE_OPENAI_API_VERSION",
  "DEEPSEEK_API_KEY",
  "NVIDIA_API_KEY",
  "GEMINI_API_KEY",
  "GROQ_API_KEY",
  "CEREBRAS_API_KEY",
  "XAI_API_KEY",
  "FIREWORKS_API_KEY",
  "TOGETHER_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "MINIMAX_API_KEY",
  "MOONSHOT_API_KEY",
  "KIMI_API_KEY",
  "AWS_PROFILE",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_REGION",
]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "interrupted", "canceled"]);
const MAX_CONTROL_OUTPUT_BYTES = 1024 * 1024;
const { MESSAGE_BYTES } = require("./runtime-capacity");
const MAX_CREDENTIAL_FILE_BYTES = 1024 * 1024;
const MAX_MODELS = 512;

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

function safeString(value, maxBytes = 1024, { empty = false } = {}) {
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
        ...(input.thinkingLevel != null ? { thinkingLevel: input.thinkingLevel } : {}),
      }),
    )
    .digest("hex");
}

function workspaceShardId(controlInstance, workspace) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify([
        controlInstance ? "control" : "execution",
        controlInstance ? null : workspace,
      ]),
    )
    .digest("hex");
}

function parseModelRef(value) {
  if (!safeString(value, 640)) return null;
  const separator = value.indexOf("/");
  if (separator < 1 || separator === value.length - 1) return null;
  return { provider: value.slice(0, separator), modelId: value.slice(separator + 1) };
}

function addUsage(left, right) {
  const output = {};
  for (const key of Object.keys(emptyDeepSeekHarnessUsage())) {
    const candidate = left[key] + right[key];
    if (!Number.isSafeInteger(candidate) || candidate < 0) {
      throw hostError("DEEPSEEK_HARNESS_USAGE_INVALID", "DeepSeek token usage exceeds its limit");
    }
    output[key] = candidate;
  }
  return output;
}

function validateUsage(value) {
  const keys = Object.keys(emptyDeepSeekHarnessUsage());
  return plain(value) && keys.every((key) => Number.isSafeInteger(value[key]) && value[key] >= 0);
}

const EMPTY_MODEL_CAPABILITIES = Object.freeze({
  thinkingOptions: Object.freeze([]),
  thinkingDefault: null,
  fastTier: null,
});

function validateThinkingLevel(value) {
  if (value === undefined || value === null) return value;
  if (!effortId(value))
    throw hostError("RUNTIME_MODEL_SETTINGS_INVALID", "DeepSeek thinking level is invalid");
  return value;
}

function validateCatalog(payload) {
  if (
    !plain(payload) ||
    !Array.isArray(payload.models) ||
    payload.models.length === 0 ||
    payload.models.length > MAX_MODELS
  ) {
    throw hostError("RUNTIME_MODEL_CATALOG_INVALID", "DeepSeek model catalog is invalid");
  }
  const seen = new Set();
  const models = payload.models.map((model) => {
    if (
      !plain(model) ||
      !safeString(model.model, 640) ||
      !parseModelRef(model.model) ||
      !safeString(model.displayName, 512) ||
      (model.description !== undefined && !safeString(model.description, 2048, { empty: true })) ||
      (model.capabilities !== undefined &&
        (!validModelCapabilities(model.capabilities) || model.capabilities.fastTier !== null)) ||
      typeof model.isDefault !== "boolean" ||
      seen.has(model.model)
    ) {
      throw hostError("RUNTIME_MODEL_CATALOG_INVALID", "DeepSeek model catalog item is invalid");
    }
    seen.add(model.model);
    const capabilities = model.capabilities
      ? Object.freeze({
          thinkingOptions: Object.freeze([...model.capabilities.thinkingOptions]),
          thinkingDefault: model.capabilities.thinkingDefault,
          fastTier: null,
        })
      : EMPTY_MODEL_CAPABILITIES;
    return Object.freeze({
      model: model.model,
      displayName: model.displayName,
      description: model.description || model.model,
      isDefault: model.isDefault,
      input: Array.isArray(model.input) ? Object.freeze([...model.input]) : Object.freeze(["text"]),
      contextWindow:
        Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0
          ? model.contextWindow
          : null,
      capabilities,
    });
  });
  if (!models.some((model) => model.isDefault)) {
    models[0] = Object.freeze({ ...models[0], isDefault: true });
  }
  return Object.freeze(models);
}

function secureCredentialPresent(fileSystem, home) {
  const target = path.join(home, ".credentials.yaml");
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
    throw hostError("DEEPSEEK_HARNESS_CREDENTIAL_UNSAFE", "DeepSeek credential file is unsafe");
  }
  return true;
}

class DeepSeekHarnessRuntimeHost {
  constructor(options = {}) {
    this.paths = options.paths;
    if (!this.paths?.stateDir || !this.paths?.trustedRoot) {
      throw hostError("DEEPSEEK_HARNESS_HOST_OPTIONS_INVALID", "DeepSeek host paths are invalid");
    }
    // Hosts are created per WorkRun: the shared store keeps what each native
    // session already holds across Runs and restarts.
    this.promptLedger = new (require("./native-instruction-delivery").PromptBlockLedger)({
      store: options.promptLedgerStore ?? null,
      scope: "deepseek-harness",
    });
    this.binding = runtimeBinding(
      options.runtimeBinding || {
        runtime: DEEPSEEK_HARNESS_RUNTIME,
        runtimeProfileId: options.runtimeProfileId,
        runtimeAccountId: options.runtimeAccountId,
      },
    );
    this.runtimeProfileId = this.binding.runtimeProfileId;
    this.runtimeAccountId = this.binding.runtimeAccountId;
    this.mcpExecutionRunId = options.mcpExecutionRunId ?? null;
    this.workspaceExecutionVersion = options.workspaceExecutionVersion === 1 ? 1 : null;
    this.ledgerSlot = options.ledgerSlot || { promise: null };
    this.runtimeEnvironment = validateResolvedEnvironment(options.runtimeEnvironment, this.binding);
    this.permissionPolicy = normalizeDeepSeekHarnessPermissionPolicy(options.permissionPolicy);
    this.controlInstance = options.controlInstance === true;
    this.workspace = this.controlInstance
      ? null
      : normalizeDeepSeekHarnessWorkspace(options.workspace);
    this.modelOnlyInstance = options.modelOnlyInstance === true;
    this.binaryCandidate = options.binaryPath;
    this.bridgeCandidate = options.bridgePath;
    this.parentEnv = options.parentEnv || process.env;
    this.userHome = this.runtimeEnvironment.spawnEnv.HOME;
    this.fs = options.fs || fs;
    this.spawnProcess = options.spawnProcess || spawn;
    this.killProcessGroup = options.killProcessGroup || defaultKillProcessGroup;
    this.now = options.now || Date.now;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.onDiagnostic = typeof options.onDiagnostic === "function" ? options.onDiagnostic : null;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    this.serverRequestTimeoutMs =
      options.serverRequestTimeoutMs ?? DEFAULT_SERVER_REQUEST_TIMEOUT_MS;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 45_000;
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
      throw hostError(
        "DEEPSEEK_HARNESS_HOST_OPTIONS_INVALID",
        "DeepSeek MCP gate issuer is invalid",
      );
    }
    if (
      this.serverRequestTimeoutMs !== null &&
      (!Number.isSafeInteger(this.serverRequestTimeoutMs) ||
        this.serverRequestTimeoutMs < 100 ||
        this.serverRequestTimeoutMs > 2_147_000_000)
    ) {
      throw hostError(
        "DEEPSEEK_HARNESS_HOST_OPTIONS_INVALID",
        "DeepSeek server request timeout is invalid",
      );
    }
    for (const value of [
      this.requestTimeoutMs,
      this.startupTimeoutMs,
      this.shutdownGraceMs,
      this.killGraceMs,
    ]) {
      if (!Number.isSafeInteger(value) || value < 100 || value > 10 * 60 * 1000) {
        throw hostError(
          "DEEPSEEK_HARNESS_HOST_OPTIONS_INVALID",
          "DeepSeek host timeout is invalid",
        );
      }
    }
    this.state = "new";
    this.home = null;
    this.binaryPath = null;
    this.launch = null;
    this.integration = null;
    this.bridgePath = null;
    this.ledger = null;
    this.process = null;
    this.processFailure = null;
    this.reservationId = null;
    this.sessionConfigs = new Map();
    this.secretGateway = options.secretGateway || null;
    this.modelSecretScopes = new Map();
    this.modelSecretRoute = null;
    this.activeTurns = new Map();
    this.listeners = new Set();
    this.modelTextObservers = new Map();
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
    if (this.state !== "new") {
      throw hostError("DEEPSEEK_HARNESS_STATE_INVALID", "DeepSeek host state is invalid");
    }
    this.state = "initializing";
    try {
      this.bridgePath = assertDeepSeekHarnessBridgePath(this.bridgeCandidate, { fs: this.fs });
      this.home = this.runtimeEnvironment.home;
      this.integration = prepareDeepSeekHarnessRuntimeAccountIntegration(
        this.paths,
        this.runtimeAccountId,
        { fs: this.fs, bridgePath: this.bridgePath },
      );
      this.binaryPath = this.runtimeEnvironment.binaryPath;
      this.launch = resolveDeepSeekHarnessLaunch(this.binaryPath, {
        parentEnv: this.parentEnv,
        homedir: this.userHome,
        fs: this.fs,
      });
      const versionResult = await this._runControl(["--version"], { timeoutMs: 5_000 });
      // The bridge still establishes compatibility. Keep the prerelease label
      // for account requests that identify the calling client.
      this.cliVersion =
        versionResult.code === 0 && parseDeepSeekHarnessVersion(versionResult.stdout)
          ? versionResult.stdout.trim()
          : null;
      this.ledger = await openRuntimeLedger(this.ledgerSlot, () =>
        new DeepSeekHarnessRuntimeLedger({
          fs: this.fs,
          stateRoot: path.join(this.paths.stateDir, "runtime-ledgers", DEEPSEEK_HARNESS_RUNTIME),
          trustedRoot: this.paths.trustedRoot,
          runtimeProfileId: this.runtimeProfileId,
          workspaceShardId: workspaceShardId(this.controlInstance, this.workspace),
        }).open(),
      );
      if (this.secretGateway)
        this.modelSecretRoute = await this.secretGateway.bindLocalSessions({
          resolveScope: (id) => this.modelSecretScopes.get(id),
          assertCurrent: () => {
            if (["failed", "stopping", "stopped"].includes(this.state))
              throw hostError("SECRET_MODEL_CANCELED", "Model worker stopped");
          },
        });
      this._spawnBridge();
      let startupTimer;
      try {
        const ready = await Promise.race([
          this.process.ready,
          new Promise((_, reject) => {
            startupTimer = setTimeout(
              () =>
                reject(
                  hostError(
                    "DEEPSEEK_HARNESS_STARTUP_TIMEOUT",
                    "DeepSeek Bridge did not become ready",
                  ),
                ),
              this.startupTimeoutMs,
            );
          }),
        ]);
        if (this.workspaceExecutionVersion === 1 && ready?.workspaceExecutionVersion !== 1) {
          throw hostError(
            "WORKSPACE_RUNTIME_GUARD_UNAVAILABLE",
            "DeepSeek did not attest its workspace execution guard",
          );
        }
        if (this.secretGateway && !this.modelSecretRoute?.ready()) {
          throw hostError(
            "SECRET_MODEL_PROJECTION_UNAVAILABLE",
            "DeepSeek credential protection is unavailable",
          );
        }
      } finally {
        clearTimeout(startupTimer);
      }
      if (this.state !== "initializing") {
        throw hostError("RUNTIME_HOST_TERMINATED", "DeepSeek stopped during initialization");
      }
      this.state = "ready";
      return this;
    } catch (error) {
      if (!["stopping", "stopped"].includes(this.state)) {
        this.state = "failed";
        this.rejectTerminated(error);
      }
      this._killProcess("SIGKILL");
      this._revokeMcp();
      throw error;
    }
  }

  canRetireIdle() {
    return (
      this.state === "ready" &&
      !this.cleanupIncomplete &&
      !this.stopping &&
      this.activeTurns.size === 0 &&
      this.process?.pending.size === 0 &&
      this.process.activeServerRequests === 0 &&
      !this.process.closed &&
      this.process.child.stdin.writableLength === 0
    );
  }

  beginAcquire() {
    this._assertReady();
  }

  async authenticationState({ includeQuotaScope = false } = {}) {
    this._assertReady();
    const identity = this._modelCatalogIdentity();
    const now = this.now();
    if (
      !includeQuotaScope &&
      this.profileState.auth &&
      this.profileState.authExpiresAt > now &&
      this.profileState.authIdentity === identity
    ) {
      return this.profileState.auth;
    }
    const state = await this.process.request(
      "auth/read",
      includeQuotaScope ? { includeQuotaScope } : {},
      { timeoutMs: this.requestTimeoutMs },
    );
    if (
      !plain(state) ||
      typeof state.authenticated !== "boolean" ||
      typeof state.credentialPresent !== "boolean"
    ) {
      throw hostError(
        "DEEPSEEK_HARNESS_AUTH_STATE_INVALID",
        "DeepSeek authentication state is invalid",
      );
    }
    const local = secureCredentialPresent(this.fs, this.home);
    const result = Object.freeze({
      authenticated: state.authenticated,
      credentialPresent: state.credentialPresent || local,
    });
    this._assertReady();
    if (identity !== this._modelCatalogIdentity()) {
      throw hostError("RUNTIME_MODEL_CATALOG_CHANGED", "DeepSeek authentication identity changed");
    }
    if (!result.authenticated) this._invalidateAuthentication();
    this.profileState.auth = result;
    this.profileState.authIdentity = this._modelCatalogIdentity();
    this.profileState.authExpiresAt = now + 30_000;
    return includeQuotaScope && result.authenticated && validQuotaScope(state.quotaScope)
      ? { ...result, quotaScope: state.quotaScope }
      : result;
  }

  async accountQuotaRead() {
    this._assertReady();
    const identity = this._modelCatalogIdentity();
    const result = await this.process.request(
      "quota/read",
      { version: this.cliVersion },
      { timeoutMs: Math.min(this.requestTimeoutMs, 17_000) },
    );
    this._assertReady();
    if (identity !== this._modelCatalogIdentity()) return { status: "unavailable" };
    if (result?.status === "unsupported") return { status: "unsupported" };
    if (result?.status !== "available") return { status: "unavailable" };
    return quotaSnapshot([], {
      accountName: result.accountName,
      quotaScope: result.quotaScope,
      credits: { kind: "wallets", wallets: result.wallets },
      checkedAt: this.now(),
    });
  }

  subscribe(listener) {
    if (typeof listener !== "function") {
      throw hostError("DEEPSEEK_HARNESS_SUBSCRIBER_INVALID", "DeepSeek listener is invalid");
    }
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  registerServerRequestHandler(method, handler) {
    if (!safeString(method, 256) || typeof handler !== "function") {
      throw hostError("DEEPSEEK_HARNESS_HANDLER_INVALID", "DeepSeek request handler is invalid");
    }
    this.serverRequestHandlers.set(method, handler);
    return () => {
      if (this.serverRequestHandlers.get(method) === handler)
        this.serverRequestHandlers.delete(method);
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
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek session input is invalid");
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const permissionMode = input.permissionMode || "workspace-write";
    if (!["workspace-write", "danger-full-access"].includes(permissionMode)) {
      throw hostError("RUNTIME_PERMISSION_POLICY_INVALID", "DeepSeek permission mode is invalid");
    }
    const cwd = this._sessionCwd(input.cwd);
    const model = this._validateModel(input.model, models);
    const snapshot = this.ledger.snapshot();
    const existing = snapshot.sessions.find((session) => session.source === input.source);
    if (existing) {
      this.sessionConfigs.set(existing.id, {
        developerInstructions: input.developerInstructions || "",
        model,
        permissionMode,
      });
      this._bindModelScope(existing.remoteSessionId, input.modelSecretScope);
      await this._bridgeSession("session/start", existing);
      return { session: this._projectSession(existing) };
    }
    const createdAt = this.now();
    const session = {
      id: `deepseek-harness-session-${this.randomUUID()}`,
      remoteSessionId: this.randomUUID(),
      source: input.source,
      cwd,
      title: null,
      archived: false,
      createdAt,
      updatedAt: createdAt,
      turns: [],
    };
    if (!safeString(session.id, 512) || !safeString(session.remoteSessionId, 256)) {
      throw hostError("RUNTIME_SESSION_ID_INVALID", "DeepSeek session id is invalid");
    }
    this.ledger.update((data) => data.sessions.push(session));
    this.sessionConfigs.set(session.id, {
      developerInstructions: input.developerInstructions || "",
      model,
      permissionMode,
    });
    this._bindModelScope(session.remoteSessionId, input.modelSecretScope);
    await this._bridgeSession("session/start", session);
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
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek resume input is invalid");
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const permissionMode = input.permissionMode || "workspace-write";
    if (!["workspace-write", "danger-full-access"].includes(permissionMode)) {
      throw hostError("RUNTIME_PERMISSION_POLICY_INVALID", "DeepSeek permission mode is invalid");
    }
    const session = this._requireSession(input.sessionId);
    if (session.archived) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session is archived");
    }
    if (this.activeTurns.has(session.id)) {
      throw hostError("RUNTIME_SESSION_BUSY", "DeepSeek session is active");
    }
    if (this._sessionCwd(input.cwd) !== session.cwd) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session workspace does not match");
    }
    this.sessionConfigs.set(session.id, {
      developerInstructions: input.developerInstructions || "",
      model: this._validateModel(input.model, models),
      permissionMode,
    });
    this._bindModelScope(session.remoteSessionId, input.modelSecretScope);
    await this._bridgeSession("session/resume", session);
    return { session: this._projectSession(session) };
  }

  sessionRead(input) {
    const settled = settledRuntimeSession(this, input?.sessionId);
    if (!settled) this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512)) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek read input is invalid"),
      );
    }
    const session = settled || sessionById(this.ledger.snapshot(), input.sessionId);
    if (!session) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session was not found"),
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
      return Promise.reject(
        hostError("RUNTIME_SESSION_CURSOR_INVALID", "DeepSeek cursor is invalid"),
      );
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
        hostError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek rename input is invalid"),
      );
    }
    this.ledger.update((data) => {
      const session = sessionById(data, input.sessionId);
      if (!session) {
        throw hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session was not found");
      }
      session.title = input.name;
      session.updatedAt = Math.max(session.updatedAt, this.now());
    });
    return Promise.resolve({});
  }

  sessionArchive(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id)) {
      return Promise.reject(hostError("RUNTIME_SESSION_BUSY", "DeepSeek session is active"));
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

  async sessionDelete(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id)) {
      throw hostError("RUNTIME_SESSION_BUSY", "DeepSeek session is active");
    }
    await this.process.request("session/delete", { remoteSessionId: session.remoteSessionId });
    this.ledger.update((data) => {
      const index = data.sessions.findIndex((candidate) => candidate.id === session.id);
      if (index < 0) {
        throw hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session was not found");
      }
      data.sessions.splice(index, 1);
    });
    this.sessionConfigs.delete(session.id);
    return {};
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
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "DeepSeek turn input is invalid");
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const session = this._requireSession(input.sessionId);
    if (session.archived) {
      throw hostError("RUNTIME_SESSION_ARCHIVED", "DeepSeek session is archived");
    }
    if (this._sessionCwd(input.cwd) !== session.cwd) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek turn workspace does not match");
    }
    const model = this._validateModel(requestedModel, models);
    const modelRow = models.find((entry) =>
      model === null ? entry.isDefault : entry.model === model,
    );
    const thinkingLevel = validateThinkingLevel(input.thinkingLevel);
    const fingerprint = inputFingerprint({ ...input, model, thinkingLevel });
    const existing = turnByOperation(session, input.operationId);
    if (existing && existing.fingerprint !== fingerprint) {
      throw hostError("RUNTIME_OPERATION_CONFLICT", "DeepSeek operationId input changed");
    }
    const currentActive = this.activeTurns.get(session.id);
    if (currentActive) {
      if (existing && currentActive.turnId === existing.id) return currentActive.acceptance.promise;
      throw hostError("RUNTIME_SESSION_BUSY", "DeepSeek session is active");
    }
    if (existing?.acceptance === "failed") {
      throw hostError(existing.errorCode || "DEEPSEEK_HARNESS_TURN_FAILED", "DeepSeek turn failed");
    }
    if (existing && existing.acceptance === "accepted" && TERMINAL_STATUSES.has(existing.status)) {
      return { turn: { id: existing.id, status: existing.status, items: [] } };
    }
    if (thinkingLevel != null) {
      if (!modelRow?.capabilities?.thinkingOptions?.includes(thinkingLevel)) {
        throw hostError(
          "RUNTIME_MODEL_SETTINGS_INVALID",
          "DeepSeek thinking level is unavailable for this model",
        );
      }
    }
    // Native commands can mutate state without creating a model user/message.
    // Never replay an ambiguous dispatch against a restarted bridge.
    if (existing && input.prompt.trimStart().startsWith("/")) {
      throw hostError(
        "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
        "DeepSeek command acceptance is unknown; it will not be repeated",
      );
    }
    let turnId = existing?.id;
    if (!existing) {
      turnId = `deepseek-harness-turn-${this.randomUUID()}`;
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
          usageResponseIds: [],
          responseId: null,
          provider: null,
          model: null,
          usage: emptyDeepSeekHarnessUsage(),
          createdAt,
          updatedAt: createdAt,
        });
        current.updatedAt = Math.max(current.updatedAt, createdAt);
      });
    }
    const active = {
      sessionId: session.id,
      remoteSessionId: session.remoteSessionId,
      turnId,
      operationId: input.operationId,
      model,
      modelContext: modelRow?.contextWindow
        ? { model: modelRow.model, window: modelRow.contextWindow }
        : null,
      thinkingLevel,
      acceptance: makeDeferred(),
      terminal: makeDeferred(),
      accepted: false,
      settled: false,
      promptDispatched: false,
      interruptRequested: false,
      bufferedEvents: [],
    };
    this.activeTurns.set(session.id, active);
    void this._beginTurn(active, input).catch((error) => {
      this._failActive(active, error, {
        definitelyRejected:
          !active.promptDispatched ||
          !["DEEPSEEK_HARNESS_REQUEST_TIMEOUT", "DEEPSEEK_HARNESS_PROCESS_CLOSED"].includes(
            error?.code,
          ),
      });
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
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "DeepSeek steer input is invalid");
    }
    const active = this.activeTurns.get(input.sessionId);
    if (!active || active.turnId !== input.turnId || !active.accepted || active.settled) {
      throw hostError("RUNTIME_TURN_NOT_ACTIVE", "DeepSeek turn is not active");
    }
    await this.process.request("turn/steer", {
      remoteSessionId: active.remoteSessionId,
      turnId: active.turnId,
      operationId: input.operationId,
      message: input.message,
    });
    return { turnId: active.turnId };
  }

  async turnInterrupt(input) {
    this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512) || !safeString(input.turnId, 512)) {
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "DeepSeek interrupt input is invalid");
    }
    const session = this._requireSession(input.sessionId);
    const turn = turnById(session, input.turnId);
    if (!turn) throw hostError("RUNTIME_TURN_STALE", "DeepSeek turn is stale");
    const active = this.activeTurns.get(session.id);
    if (!active) {
      if (["canceled", "interrupted"].includes(turn.status)) return {};
      throw hostError("RUNTIME_TURN_NOT_ACTIVE", "DeepSeek turn is no longer active");
    }
    if (active.turnId !== input.turnId) {
      throw hostError("RUNTIME_TURN_STALE", "DeepSeek turn is stale");
    }
    active.interruptRequested = true;
    if (!active.promptDispatched) {
      this._failActive(
        active,
        hostError("WORK_RUN_COORDINATOR_STALE_RUN", "DeepSeek turn canceled before submission"),
        { definitelyRejected: true },
      );
      return {};
    }
    await this.process.request("turn/interrupt", {
      remoteSessionId: active.remoteSessionId,
      turnId: active.turnId,
    });
    let terminalTimer;
    let terminal;
    try {
      terminal = await Promise.race([
        active.terminal.promise,
        new Promise((resolve) => {
          terminalTimer = setTimeout(() => resolve(null), this.requestTimeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(terminalTimer);
    }
    if (!terminal || !["canceled", "interrupted"].includes(terminal.status)) {
      throw hostError("RUNTIME_TURN_CANCEL_UNKNOWN", "DeepSeek did not confirm interruption");
    }
    return {};
  }

  async resolveModelOnly(input) {
    return require("./runtime-model-resolution").runBoundedModelResolution(
      input,
      async (signal) => {
        this._assertReady();
        if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model discovery canceled");
        const explicit = input.model !== undefined;
        const abort = () => {
          if (explicit)
            void Promise.resolve()
              .then(() =>
                this.process.request(
                  "model/cancel",
                  { operationId: input.operationId },
                  { timeoutMs: 1_000 },
                ),
              )
              .catch(() => {});
        };
        signal.addEventListener("abort", abort, { once: true });
        try {
          let result;
          try {
            result = await this.process.request(
              "model/resolve",
              explicit ? { model: input.model, operationId: input.operationId } : {},
              { timeoutMs: 4_000 },
            );
          } catch (error) {
            // A transport timeout does not prove the adapter's metadata lookup
            // ended. Only terminal bridge replies release that control task.
            if (
              explicit &&
              ![
                "MODEL_ONLY_CANCELED",
                "RUNTIME_MODEL_UNAVAILABLE",
                "MODEL_RESOLUTION_INVALID",
              ].includes(error?.code)
            ) {
              abort();
              throw hostError("RUNTIME_STOP_UNCONFIRMED", "Model discovery completion is unknown");
            }
            throw error;
          }
          this._assertReady();
          if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model discovery canceled");
          return result;
        } finally {
          signal.removeEventListener("abort", abort);
        }
      },
    );
  }

  async generateModelOnly(input) {
    this._assertReady();
    return require("./runtime-model-only").runBoundedModelOnly(input, async (signal) => {
      let model = input.model,
        settings;
      if (input.execution) {
        const description = await this.process.request(
          "model/describe",
          { model },
          { timeoutMs: 4_000 },
        );
        this._assertReady();
        input.assertCurrent?.();
        if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model task canceled");
        if (
          !plain(description) ||
          Object.keys(description).some(
            (key) => !["model", "provider", "capabilities"].includes(key),
          )
        ) {
          throw hostError("MODEL_ONLY_SETTINGS_UNAVAILABLE", "Model settings unavailable");
        }
        const selection = require("./runtime-model-resolution").validateModelResolution({
          model: description.model,
          provider: description.provider,
        });
        if (model && model !== selection.model)
          throw hostError("RUNTIME_MODEL_UNAVAILABLE", "Model route changed");
        if (
          !require("./chat-model-settings").validModelCapabilities(description.capabilities) ||
          description.capabilities.fastTier !== null
        ) {
          throw hostError("MODEL_ONLY_SETTINGS_UNAVAILABLE", "Model settings unavailable");
        }
        const resolved = require("./memory-model-settings").resolveMemoryModelExecution(
          input.execution,
          description.capabilities,
        );
        model = selection.model;
        settings = {
          ...(resolved.thinkingLevel === undefined
            ? {}
            : { reasoningEffort: resolved.thinkingLevel }),
        };
      }
      if (this.modelTextObservers.has(input.operationId))
        throw hostError("MODEL_ONLY_INVALID", "Duplicate model request");
      let streamError = null,
        streamedText = "";
      const cancel = () => {
        void this.process
          .request("model/cancel", { operationId: input.operationId })
          .catch(() => {});
      };
      const onText = (delta) => {
        if (signal.aborted || streamError || !input.onText) return;
        try {
          if (
            !safeString(delta, 32 * 1024, { empty: true }) ||
            Buffer.byteLength(streamedText) + Buffer.byteLength(delta) > 32 * 1024
          ) {
            throw modelOnlyOutputError(delta, Buffer.byteLength(streamedText));
          }
          streamedText += delta;
          input.onText(streamedText);
        } catch (error) {
          streamError = error;
          cancel();
        }
      };
      this.modelTextObservers.set(input.operationId, {
        onText,
        onProgress: () => {
          if (!signal.aborted) input.onProgress?.();
        },
      });
      signal.addEventListener("abort", cancel, { once: true });
      const secretSessionId = `model-only:${input.operationId}`;
      try {
        input.assertCurrent?.();
        if (signal.aborted) throw hostError("MODEL_ONLY_CANCELED", "Model task canceled");
        this._bindModelScope(secretSessionId, input.modelSecretScope);
        const result = await this.process.request(
          "model/generate",
          {
            operationId: input.operationId,
            prompt: input.prompt,
            model,
            ...(this.secretGateway ? { secretSessionId } : {}),
            ...(settings ? { settings } : {}),
            ...(input.onText ? { streamText: true } : {}),
            ...(input.onProgress ? { streamProgress: true } : {}),
          },
          { timeoutMs: 60 * 60_000 + 5_000 },
        );
        if (streamError) throw streamError;
        return result;
      } catch (error) {
        if (streamError) throw streamError;
        if (error.code === "MODEL_ONLY_OUTPUT_TOO_LARGE") {
          throw Object.assign(hostError("MODEL_ONLY_OUTPUT_INVALID", "Model output too large"), {
            outputTooLarge: true,
          });
        }
        throw error;
      } finally {
        signal.removeEventListener("abort", cancel);
        this.modelTextObservers.delete(input.operationId);
        this.modelSecretScopes.delete(secretSessionId);
      }
    });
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
      throw hostError("RUNTIME_MODEL_CURSOR_INVALID", "DeepSeek model cursor is invalid");
    }
    const page = models.slice(offset, offset + limit).map((model) => ({
      model: model.model,
      displayName: model.displayName,
      description: model.description,
      isDefault: model.isDefault,
      hidden: false,
      contextWindow: model.contextWindow,
      capabilities: model.capabilities
        ? {
            thinkingOptions: [...model.capabilities.thinkingOptions],
            thinkingDefault: model.capabilities.thinkingDefault,
            fastTier: model.capabilities.fastTier,
          }
        : { thinkingOptions: [], thinkingDefault: null, fastTier: null },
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
      try {
        await this.process?.request("shutdown", {}, { timeoutMs: this.shutdownGraceMs });
      } catch {}
      this.process?.endInput();
      if (this.process && !this.process.closed) {
        await Promise.race([this.process.closedPromise, delay(this.shutdownGraceMs)]);
      }
      if (this.process && !this.process.closed) this._killProcess("SIGTERM");
      if (this.process && !this.process.closed) {
        await Promise.race([this.process.closedPromise, delay(this.killGraceMs)]);
      }
      if (this.process && !this.process.closed) {
        this._killProcess("SIGKILL");
        await delay(this.killGraceMs);
      }
      if (this.process && !this.process.closed) this.cleanupIncomplete = true;
      for (const active of [...this.activeTurns.values()]) {
        this._failActive(
          active,
          hostError(
            this.process?.closed
              ? "RUNTIME_HOST_TERMINATED"
              : "DEEPSEEK_HARNESS_PROCESS_CLOSE_TIMEOUT",
            this.process?.closed ? "DeepSeek host stopped" : "DeepSeek process did not terminate",
          ),
        );
      }
      this._revokeMcp();
      this.state = "stopped";
      this.resolveTerminated();
      if (this.cleanupIncomplete) {
        const error = hostError(
          "DEEPSEEK_HARNESS_PROCESS_CLOSE_TIMEOUT",
          "DeepSeek process cleanup is incomplete",
        );
        error.cleanupIncomplete = true;
        throw error;
      }
    })();
    return this.stopping;
  }

  async _bridgeSession(command, session) {
    const config = this.sessionConfigs.get(session.id) || {
      developerInstructions: "",
      model: null,
    };
    await this.process.request(command, {
      remoteSessionId: session.remoteSessionId,
      cwd: session.cwd,
      developerInstructions: config.developerInstructions,
      model: config.model,
      permissionMode: config.permissionMode || "workspace-write",
    });
  }

  _bindModelScope(remoteSessionId, scope) {
    if (!this.secretGateway) return;
    if (
      !scope ||
      !safeString(scope.profileId, 256) ||
      !safeString(scope.sessionId, 512) ||
      !this.modelSecretRoute?.ready()
    )
      throw hostError("SECRET_MODEL_IDENTITY_UNAVAILABLE", "Model session identity is unavailable");
    const existing = this.modelSecretScopes.get(remoteSessionId);
    if (
      existing &&
      (existing.profileId !== scope.profileId || existing.sessionId !== scope.sessionId)
    ) {
      throw hostError("SECRET_MODEL_IDENTITY_UNAVAILABLE", "Model session identity changed");
    }
    this.modelSecretScopes.set(
      remoteSessionId,
      Object.freeze({ profileId: scope.profileId, sessionId: scope.sessionId }),
    );
  }

  async _beginTurn(active, input) {
    // The system section keeps only rules that persist across turns; the Run ID
    // and memory context ride in the injected context message, which stays in
    // history, so unchanged memory is not injected again (see PromptBlockLedger).
    const delivery = require("./native-instruction-delivery");
    const turn = delivery.splitTurnInstructions(delivery.turnInstructions(input));
    const command = input.prompt.trimStart().startsWith("/");
    if (command) this.promptLedger?.reset(active.sessionId);
    const context = command
      ? { blocks: [input.context || "", turn.run].filter(Boolean), commit() {} }
      : delivery.promptBlocks(this.promptLedger, active.sessionId, {
          context: input.context || "",
          contextIndex: input.contextIndex ?? null,
          run: turn.run,
        });
    active.promptCommit = context.commit;
    await guardRuntimeTurnSubmission(input, "turn", () => {
      if (active.settled || active.interruptRequested || input.signal?.aborted) {
        throw hostError(
          "WORK_RUN_COORDINATOR_STALE_RUN",
          "DeepSeek turn canceled before submission",
        );
      }
      this._assertExecutionInstance();
      active.promptDispatched = true;
      return this.process.request(
        "turn/start",
        {
          remoteSessionId: active.remoteSessionId,
          sessionId: active.sessionId,
          turnId: active.turnId,
          operationId: active.operationId,
          prompt: input.prompt,
          context: context.blocks.join("\n\n"),
          turnDeveloperInstructions: turn.rules,
          ...(active.modelContext ? { modelContext: active.modelContext } : {}),
          ...(active.thinkingLevel !== undefined ? { reasoningEffort: active.thinkingLevel } : {}),
        },
        { timeoutMs: this.startupTimeoutMs },
      );
    });
    this._acceptActive(active);
  }

  _acceptActive(active) {
    if (active.settled || active.accepted) return;
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      if (!turn || !["unknown", "accepted"].includes(turn.acceptance)) {
        throw hostError("RUNTIME_TURN_RECEIPT_CONFLICT", "DeepSeek receipt is inconsistent");
      }
      turn.acceptance = "accepted";
      turn.status = "inProgress";
      turn.errorCode = null;
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    active.accepted = true;
    active.promptCommit?.();
    active.acceptance.resolve({ turn: { id: active.turnId, status: "inProgress", items: [] } });
    for (const event of active.bufferedEvents.splice(0)) this._handleEvent(active, event);
  }

  _onEvent(event) {
    if (
      plain(event) &&
      event.known === true &&
      event.type === "model_text" &&
      event.method === "deepseek-harness/model_text" &&
      safeString(event.operationId, 256)
    ) {
      this.modelTextObservers.get(event.operationId)?.onText(event.delta);
      return;
    }
    if (
      plain(event) &&
      event.known === true &&
      event.type === "model_progress" &&
      event.method === "deepseek-harness/model_progress" &&
      safeString(event.operationId, 256)
    ) {
      this.modelTextObservers.get(event.operationId)?.onProgress();
      return;
    }
    if (
      !plain(event) ||
      event.known !== true ||
      !safeString(event.sessionId, 512) ||
      !safeString(event.turnId, 512) ||
      !safeString(event.type, 128)
    )
      return;
    const active = this.activeTurns.get(event.sessionId);
    if (!active || active.turnId !== event.turnId || active.settled) return;
    if (!active.accepted) {
      active.bufferedEvents.push(event);
      return;
    }
    this._handleEvent(active, event);
  }

  _handleEvent(active, event) {
    if (active.settled) return;
    if (event.type === "complete") {
      const { failure, ...terminal } = event;
      const detail =
        event.status === "failed" ? runtimeFailureDetail(failure, this.registeredSecrets) : null;
      event = { ...terminal, ...(detail ? { failure: detail } : {}) };
    }
    if (["tool_start", "tool_result"].includes(event.type) && event.tool) {
      const { contextOutput, ...visible } = event;
      const original =
        event.type === "tool_result" && contextOutput !== undefined
          ? { ...event.tool, output: contextOutput }
          : event.tool;
      event = event.contextIncomplete
        ? visible
        : {
            ...visible,
            ...require("./context-tool-content").contextToolContent(
              original,
              this.registeredSecrets,
            ),
          };
      // Keep the original once in contextTool. Doubling a full tool result
      // into the UI event would exceed its ordinary envelope budget.
      if (
        event.type === "tool_result" &&
        event.contextTool &&
        event.tool.output != null &&
        Buffer.byteLength(JSON.stringify(event.tool.output)) > 64 * 1024
      ) {
        const output = require("./codex-event-snapshot").safeSnapshot(event.tool.output, {
          registeredSecrets: this.registeredSecrets,
          maxSnapshotBytes: 64 * 1024,
        });
        event = { ...event, tool: { ...event.tool, output } };
      }
    }
    if (
      event.type === "text" &&
      safeString(event.itemId, 512) &&
      safeString(event.text, MESSAGE_BYTES, { empty: true })
    ) {
      const timestamp = this.now();
      this.ledger.update((data) => {
        const session = sessionById(data, active.sessionId);
        const turn = turnById(session, active.turnId);
        if (!turn.assistantMessages.some((message) => message.id === event.itemId)) {
          turn.assistantMessages.push({
            id: event.itemId,
            text: event.text,
            phase: event.phase === "commentary" ? "commentary" : "final_answer",
          });
        }
        turn.updatedAt = Math.max(turn.updatedAt, timestamp);
        session.updatedAt = Math.max(session.updatedAt, timestamp);
      });
    } else if (
      event.type === "usage" &&
      safeString(event.responseId, 512) &&
      validateUsage(event.usage)
    ) {
      const selected = parseModelRef(active.model || "");
      const provider = safeString(event.provider, 128)
        ? event.provider
        : selected?.provider || null;
      const model = safeString(event.model, 512) ? event.model : selected?.modelId || null;
      const timestamp = this.now();
      this.ledger.update((data) => {
        const session = sessionById(data, active.sessionId);
        const turn = turnById(session, active.turnId);
        if (!turn.usageResponseIds.includes(event.responseId)) {
          turn.usageResponseIds.push(event.responseId);
          turn.usage = addUsage(turn.usage, event.usage);
        }
        turn.responseId = event.responseId;
        turn.provider = provider;
        turn.model = model;
        turn.updatedAt = Math.max(turn.updatedAt, timestamp);
        session.updatedAt = Math.max(session.updatedAt, timestamp);
      });
      event = { ...event, provider, model };
    }
    this._publish(event);
    if (event.type === "complete" && TERMINAL_STATUSES.has(event.status)) {
      this._finishActive(active, event.status, event.errorCode || null);
    }
  }

  _finishActive(active, status, errorCode) {
    if (active.settled) return;
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      turn.acceptance = "accepted";
      turn.status = status;
      turn.errorCode = errorCode;
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    if (["AUTH_REQUIRED", "RUNTIME_AUTH_REQUIRED", "RUNTIME_ACCOUNT_BLOCKED"].includes(errorCode)) {
      this._invalidateAuthentication();
    }
    active.settled = true;
    if (this.activeTurns.get(active.sessionId) === active)
      this.activeTurns.delete(active.sessionId);
    active.terminal.resolve({ status });
  }

  _failActive(active, error, options = {}) {
    if (!active || active.settled) return;
    const failure = error?.code
      ? error
      : hostError("DEEPSEEK_HARNESS_TURN_FAILED", "DeepSeek turn failed");
    const definitelyRejected = options.definitelyRejected === true;
    const timestamp = this.now();
    const acceptance = active.accepted ? "accepted" : definitelyRejected ? "failed" : "unknown";
    const status = active.interruptRequested || active.accepted ? "interrupted" : "failed";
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
      // Do not leave an unsettled in-memory turn after its worker is gone.
      // No terminal event is published without a durable ledger result.
      active.settled = true;
      if (this.activeTurns.get(active.sessionId) === active)
        this.activeTurns.delete(active.sessionId);
      active.acceptance.reject(ledgerFailure);
      active.terminal.resolve({ status: "interrupted" });
      this._killProcess("SIGKILL");
      return;
    }
    if (
      ["AUTH_REQUIRED", "RUNTIME_AUTH_REQUIRED", "RUNTIME_ACCOUNT_BLOCKED"].includes(failure.code)
    ) {
      this._invalidateAuthentication();
    }
    active.settled = true;
    if (this.activeTurns.get(active.sessionId) === active)
      this.activeTurns.delete(active.sessionId);
    if (!active.accepted) active.acceptance.reject(failure);
    else
      this._publish({
        known: true,
        method: "deepseek-harness/error",
        type: "complete",
        sessionId: active.sessionId,
        turnId: active.turnId,
        status,
        errorCode: failure.code,
      });
    active.terminal.resolve({ status });
  }

  _onServerRequest(method, params) {
    const handler = this.serverRequestHandlers.get(method);
    if (!handler) {
      throw hostError(
        "RUNTIME_SERVER_REQUEST_UNAVAILABLE",
        "DeepSeek request handler is unavailable",
      );
    }
    return handler(params);
  }

  _spawnBridge() {
    // Catalog/auth/command discovery has no execution authority. A locked MCP
    // helper must not prevent those reads from reaching the native CLI.
    // A model-only host is tool-free and also runs without the MCP helper.
    const withoutMcp = this.controlInstance || this.modelOnlyInstance;
    const reservation = withoutMcp
      ? null
      : this.mcpGateIssuer.reserveMcpServer({
          runtimeProfileId: this.runtimeProfileId,
          runtimeAccountId: this.runtimeAccountId,
          executionRunId: this.mcpExecutionRunId,
          parentExecutable: this.launch.command,
          parentLauncherExecutable: "/bin/sh",
          toolExposure: require("./product-tool-exposure").toolExposureFor("deepseek-harness"),
        });
    this.reservationId = reservation?.reservationId || null;
    const mcpEnv = Object.fromEntries(
      (reservation?.env || []).map((entry) => [entry.name, entry.value]),
    );
    const mcpConfig = reservation
      ? {
          transport: "stdio",
          serverName: reservation.name,
          command: reservation.command,
          args: [...reservation.args],
          env: mcpEnv,
          cwd: this.workspace || this.userHome,
          toolCallTimeoutMs: DEFAULT_MCP_TOOL_TIMEOUT_MS,
          failOnStartupError: true,
        }
      : {};
    const env = this._spawnEnvironment(reservation?.env || [], {
      DSH_HOME: this.runtimeEnvironment.spawnEnv.DSH_HOME,
      DSH_PERMISSION_MODE: this.permissionPolicy.sandbox,
      SHOGGOTH_DSH_APPROVAL_POLICY:
        this.permissionPolicy.approvalPolicy === "never" ? "never" : "ask",
      SHOGGOTH_DSH_CONTROL_INSTANCE: withoutMcp ? "1" : "0",
      ...(this.modelSecretRoute
        ? { SHOGGOTH_DSH_SECRET_PROJECTION: this.modelSecretRoute.baseUrl }
        : {}),
      SHOGGOTH_DSH_WORKSPACE_EXECUTION_VERSION: this.workspaceExecutionVersion === 1 ? "1" : "0",
      ...(this.launch.argsPrefix[0] ? { SHOGGOTH_DSH_ENTRYPOINT: this.launch.argsPrefix[0] } : {}),
      SHOGGOTH_DSH_MCP_CONFIG: JSON.stringify(mcpConfig),
      DSH_TELEMETRY_DISABLED: "1",
      DO_NOT_TRACK: "1",
    });
    const launcherArgs = [
      "-c",
      'IFS= read -r _ <&3 || exit 125; exec "$@"',
      "shoggoth-deepseek-harness-launcher",
      this.launch.command,
      ...this.launch.argsPrefix,
      "--profile",
      this.integration.profile,
      "--patch",
      this.integration.patchPath,
    ];
    let child;
    try {
      child = this.spawnProcess("/bin/sh", launcherArgs, {
        cwd: this.workspace || this.userHome,
        env,
        detached: true,
        stdio: ["pipe", "pipe", "pipe", "pipe"],
      });
    } catch {
      this._revokeMcp();
      throw hostError("DEEPSEEK_HARNESS_PROCESS_SPAWN_FAILED", "DeepSeek process could not start");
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
      this._revokeMcp();
      throw hostError(
        "DEEPSEEK_HARNESS_PROCESS_SPAWN_FAILED",
        "DeepSeek process pipes are invalid",
      );
    }
    this.process = new DeepSeekHarnessProcess({
      child,
      requestTimeoutMs: this.requestTimeoutMs,
      serverRequestTimeoutMs: this.serverRequestTimeoutMs,
      maxFrameBytes: this.maxFrameBytes,
      maxStreamBytes: this.maxStreamBytes,
      randomUUID: this.randomUUID,
      onEvent: (event) => this._onEvent(event),
      onServerRequest: (method, params) => this._onServerRequest(method, params),
      onFatal: (error) => {
        this.processFailure ||= error;
        try {
          this.onDiagnostic?.({ code: error?.code || "DEEPSEEK_HARNESS_PROCESS_FAILED" });
        } catch {}
      },
    });
    void this.process.closedPromise.then((result) => this._onProcessClosed(result)).catch(() => {});
    try {
      if (reservation)
        this.mcpGateIssuer.bindMcpServer({
          reservationId: reservation.reservationId,
          parentPid: child.pid,
        });
      child.stdio[3].end("go\n");
    } catch (error) {
      this._killProcess("SIGKILL");
      this._revokeMcp();
      throw error;
    }
  }

  _onProcessClosed(result) {
    this._revokeMcp();
    if (["stopping", "stopped"].includes(this.state)) return;
    this._invalidateAuthentication();
    const protocolFailure =
      result?.error?.code === "DEEPSEEK_HARNESS_PROCESS_CLOSED" ? null : result?.error;
    const error =
      this.processFailure ||
      protocolFailure ||
      hostError(
        /auth|credential|api[ -]?key|unauthorized/iu.test(result?.stderr || "")
          ? "AUTH_REQUIRED"
          : "DEEPSEEK_HARNESS_PROCESS_CLOSED",
        "DeepSeek process closed unexpectedly",
      );
    for (const active of [...this.activeTurns.values()]) this._failActive(active, error);
    this.state = "failed";
    this.rejectTerminated(error);
  }

  _killProcess(signal) {
    const pid = this.process?.child?.pid;
    if (Number.isSafeInteger(pid) && pid > 1) {
      try {
        this.killProcessGroup(pid, signal);
      } catch {
        try {
          this.onDiagnostic?.({ code: "DEEPSEEK_HARNESS_PROCESS_GROUP_KILL_FAILED", signal });
        } catch {}
      }
    }
    this.process?.kill(signal);
  }

  _revokeMcp() {
    this.modelSecretRoute?.close();
    this.modelSecretScopes.clear();
    if (!this.reservationId) return;
    try {
      this.mcpGateIssuer.revokeMcpServer({ reservationId: this.reservationId });
    } catch {}
    this.reservationId = null;
  }

  _modelCatalogIdentity() {
    return modelCatalogIdentity({
      fs: this.fs,
      values: [
        this.runtimeEnvironment,
        this.cliVersion,
        this.profileState.authGeneration || 0,
        PARENT_ENV_ALLOWLIST.map((key) => [key, this.parentEnv[key] ?? null]),
      ],
      files: [
        this.binaryPath,
        ...[".credentials.yaml", "settings.yaml", "settings.yml", "settings.json"].map((name) =>
          path.join(this.home, name),
        ),
      ],
      directories: [path.join(this.home, "profiles")],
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
      // Revalidate only read-only discovery after an identity/generation race.
      // Session creation and turn dispatch are never repeated here.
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
      load: async () =>
        validateCatalog(
          await this.process.request(
            "models/list",
            {},
            {
              timeoutMs: this.requestTimeoutMs,
            },
          ),
        ),
    });
    this._assertReady();
    if (key !== this._modelCatalogIdentity()) {
      throw hostError("RUNTIME_MODEL_CATALOG_CHANGED", "DeepSeek model catalog identity changed");
    }
    this.profileState.models = models;
    return models;
  }

  async commandsList(input = {}) {
    this._assertReady();
    const session = input.sessionId == null ? null : this._requireSession(input.sessionId);
    this._sessionCwd(input.cwd);
    const payload = await this.process.request(
      "commands/list",
      {
        remoteSessionId: session?.remoteSessionId || null,
      },
      { timeoutMs: this.requestTimeoutMs },
    );
    const commands = mergeNativeCommands(
      "deepseek-harness",
      (payload?.commands || []).map((entry) => ({
        ...entry,
        source: "DeepSeek registry",
        // Permissions must update the application’s durable session policy too.
        execution: entry.name === "permission" ? "client" : "runtime",
      })),
    );
    return { supported: true, reason: null, commands };
  }

  async commandExecute(input) {
    this._assertExecutionInstance();
    const catalog = await this.commandsList(input);
    const parsed = requireRuntimeCommand(input?.text, catalog.commands, "deepseek-harness");
    return { kind: "send", text: parsed.text, warning: null };
  }

  _validateModel(model, models = this.profileState.models) {
    if (model === undefined || model === null) return null;
    if (
      !safeString(model, 640) ||
      !parseModelRef(model) ||
      !models?.some((candidate) => candidate.model === model)
    ) {
      throw hostError("RUNTIME_MODEL_UNAVAILABLE", "DeepSeek model is unavailable");
    }
    return model;
  }

  _sessionCwd(value) {
    const cwd =
      value === undefined || value === null
        ? this.workspace || this.userHome
        : normalizeDeepSeekHarnessWorkspace(value);
    if (this.workspace !== null && cwd !== this.workspace) {
      throw hostError("DEEPSEEK_HARNESS_WORKSPACE_INVALID", "DeepSeek workspace route changed");
    }
    try {
      const stat = this.fs.lstatSync(cwd);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("unsafe cwd");
    } catch {
      throw hostError("DEEPSEEK_HARNESS_WORKSPACE_INVALID", "DeepSeek workspace is unavailable");
    }
    return cwd;
  }

  _assertInputPermissionPolicy(value) {
    return normalizeDeepSeekHarnessPermissionPolicy(value);
  }

  _requireSession(sessionId) {
    if (!safeString(sessionId, 512)) {
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek session id is invalid");
    }
    const session = sessionById(this.ledger.snapshot(), sessionId);
    if (!session) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session was not found");
    }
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
              errorCode: turn.errorCode || undefined,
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
                        phase: message.phase === "commentary" ? "commentary" : "final_answer",
                        delivery: "local",
                      })),
                    ],
            })),
          }
        : {}),
    });
  }

  _spawnEnvironment(entries = [], reserved = {}) {
    const env = Object.create(null);
    for (const key of PARENT_ENV_ALLOWLIST) {
      const value = this.parentEnv[key];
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
    for (const entry of entries) {
      if (
        !plain(entry) ||
        !/^[A-Z][A-Z0-9_]{0,63}$/u.test(entry.name) ||
        !safeString(entry.value, 4096, { empty: true })
      ) {
        throw hostError(
          "DEEPSEEK_HARNESS_MCP_CONFIG_INVALID",
          "DeepSeek MCP environment is invalid",
        );
      }
      env[entry.name] = entry.value;
    }
    for (const [key, value] of Object.entries(reserved)) {
      if (!/^[A-Z][A-Z0-9_]{0,63}$/u.test(key) || !safeString(value, 128 * 1024)) {
        throw hostError(
          "DEEPSEEK_HARNESS_CONFIG_INVALID",
          "DeepSeek Bridge environment is invalid",
        );
      }
      env[key] = value;
    }
    return env;
  }

  _runControl(args, options = {}) {
    if (!Array.isArray(args) || args.length === 0 || args.some((arg) => !safeString(arg, 4096))) {
      return Promise.reject(
        hostError("DEEPSEEK_HARNESS_CONTROL_INVALID", "DeepSeek control command is invalid"),
      );
    }
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnProcess(this.launch.command, [...this.launch.argsPrefix, ...args], {
          cwd: this.userHome,
          env: this._spawnEnvironment([], {
            DSH_HOME: this.runtimeEnvironment.spawnEnv.DSH_HOME,
          }),
          stdio: ["ignore", "pipe", "pipe"],
        });
      } catch {
        reject(
          hostError("DEEPSEEK_HARNESS_PROCESS_SPAWN_FAILED", "DeepSeek control process failed"),
        );
        return;
      }
      let stdout = "";
      let stderr = "";
      let settled = false;
      const append = (current, chunk) => {
        const next = `${current}${Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk)}`;
        if (Buffer.byteLength(next, "utf8") > MAX_CONTROL_OUTPUT_BYTES) {
          throw hostError(
            "DEEPSEEK_HARNESS_CONTROL_OUTPUT_TOO_LARGE",
            "DeepSeek control output is too large",
          );
        }
        return next;
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          killStartedChild(child, "SIGKILL");
        } catch {}
        reject(hostError("DEEPSEEK_HARNESS_CONTROL_TIMEOUT", "DeepSeek control command timed out"));
      }, timeoutMs);
      timer.unref?.();
      const fail = (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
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
      child.on("error", () =>
        fail(hostError("DEEPSEEK_HARNESS_PROCESS_FAILED", "DeepSeek control process failed")),
      );
      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ code, signal, stdout, stderr });
      });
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
    if (this.state !== "ready") {
      throw hostError("DEEPSEEK_HARNESS_NOT_READY", "DeepSeek runtime is not ready");
    }
  }

  _assertExecutionInstance() {
    this._assertReady();
    if (this.controlInstance || this.modelOnlyInstance) {
      throw hostError(
        "RUNTIME_CAPABILITY_UNSUPPORTED",
        "DeepSeek control hosts cannot run sessions",
      );
    }
  }
}

module.exports = {
  DeepSeekHarnessRuntimeHost,
  addUsage,
  secureCredentialPresent,
  validateCatalog,
};
