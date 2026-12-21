"use strict";

const { assertRuntimeAdapter, runtimeBinding, runtimeCapabilities } = require("./runtime-adapter");
const { serviceError } = require("./security");
const { runtimeStageError } = require("./runtime-stage-error");
const { normalizeRuntimeCommands } = require("./runtime-commands");
const { mergeNativeCommands, requireRuntimeCommand } = require("./native-cli-commands");
const { codexRuntimeContextUsage, unknownRuntimeContextUsage } = require("./runtime-context-usage");
const { modelSecretProviderConfig } = require("./codex-runtime-config");
const {
  SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
  NATIVE_CODEX_RUNTIME_ACCOUNT_ID,
} = require("./runtime-account");
const crypto = require("node:crypto");
// Ledger key of the developer instructions a thread holds (hash only).
const APPLIED_INSTRUCTIONS_KEY = "developer-instructions";

const CODEX_COMMANDS = normalizeRuntimeCommands([
  { name: "compact", description: "Compact the current Codex conversation" },
  {
    name: "goal",
    description: "Show, set, pause, resume, or clear the current Codex goal",
    args: "[objective|edit <objective>|pause|resume|clear]",
  },
  { name: "mcp", description: "List MCP servers and tools available to Codex", args: "[verbose]" },
  { name: "skills", description: "List or select an available Codex skill", args: "[skill]" },
  { name: "pwd", description: "Show the current working directory", aliases: ["cwd"] },
]);

const CODEX_CAPABILITIES = runtimeCapabilities(
  Object.fromEntries(
    [
      "session.start",
      "session.resume",
      "session.read",
      "session.read.scoped",
      "session.list",
      "session.rename",
      "session.archive",
      "session.unarchive",
      "session.delete",
      "turn.start",
      "turn.steer",
      "turn.interrupt",
      "models.list",
      "model.session.release",
      "model.resolve.toolFree",
      "model.resolve.explicit",
      "model.generate.settings",
      "commands.list",
      "commands.execute",
      "account.read",
      "account.quota.read",
      "account.login",
      "account.logout",
      "events",
      "serverRequests",
      "context.usage.exact",
      "context.compact.native",
      "context.compact.auto",
    ].map((key) => [key, true]),
  ),
);

function adapterError(code, message) {
  return serviceError(code, message);
}

// Stable presentation/routing flags can be forced on by the Runtime. None adds
// a model tool; MCP inventories are checked separately.
const PRESENTATION_FEATURES = Object.freeze([
  "item_ids",
  "terminal_resize_reflow",
  "resize_all_images",
  "tool_search_always_defer_mcp_tools",
  "tui_app_server",
]);
// These builds leave removed markers enabled. The 0.177 builds also force
// daemon_updates on. Extend only after checking the actual Responses tools.
const ISOLATION_PROFILES = new Map([
  ["0.167.1", {}],
  ["0.170.0", { blockedModels: ["gpt-5.4"] }],
  ["0.177.0", { daemonUpdates: true, models: ["gpt-6.1-sol", "gpt-6.2-sol"] }],
  [
    "0.177.4",
    {
      daemonUpdates: true,
      models: [
        "gpt-6.3-astra",
        "gpt-6.2-sol",
        "gpt-6.2-astra",
        "gpt-6.1-terra",
        "gpt-6.1-sol",
        "gpt-6-astra",
        "gpt-6-sol",
        "gpt-6-luna",
        "gpt-5.6-sol",
        "gpt-5.6-terra",
        "gpt-5.6-luna",
      ],
    },
  ],
]);

function isCodexRetiredFeatureMarker(feature, runtimeVersion) {
  return (
    ISOLATION_PROFILES.has(runtimeVersion) &&
    feature.stage === "removed" &&
    ["worktrees", "realtime_conversation"].includes(feature.name)
  );
}

function isCodexNonToolFeature(feature, runtimeVersion) {
  return (
    PRESENTATION_FEATURES.includes(feature.name) ||
    isCodexRetiredFeatureMarker(feature, runtimeVersion) ||
    (feature.name === "daemon_updates" &&
      feature.stage === "stable" &&
      ISOLATION_PROFILES.get(runtimeVersion)?.daemonUpdates === true)
  );
}

function hasIsolatedFeatures(features, runtimeVersion) {
  // unified_exec can also stay enabled in the inventory. With shell_tool
  // disabled, Codex does not expose the execution tools.
  return (
    features.some((feature) => feature.name === "shell_tool" && feature.enabled === false) &&
    !features.some(
      (feature) =>
        feature.enabled &&
        feature.name !== "unified_exec" &&
        !isCodexNonToolFeature(feature, runtimeVersion),
    )
  );
}

// Codex 0.159.2 advertises its native request_user_input tool even when the
// feature and MCP inventories pass the isolated generation checks.
function isolatedGenerationVerified(runtimeVersion) {
  return runtimeVersion !== "0.159.2";
}

const runtimeVersionKey = (binding) =>
  JSON.stringify([binding.runtimeProfileId, binding.runtimeAccountId]);
const DASHBOARD_SCOPE =
  /^dashboard_design:dashboard-design-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function definedProperties(value) {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== null && item !== undefined),
  );
}

function codexApprovalPolicy(policy) {
  return policy === "on-failure" ? "on-request" : policy;
}

function approvalsReviewer(mode, fixedReviewer) {
  if (fixedReviewer) return fixedReviewer;
  return mode == null ? undefined : mode === "auto-review" ? "auto_review" : "user";
}

function assertApprovalsReviewer(mode, fixedReviewer, permission, response) {
  if (
    (fixedReviewer || mode === "auto-review") &&
    response?.approvalsReviewer !== permission.approvalsReviewer
  ) {
    throw adapterError(
      "RUNTIME_APPROVAL_UNAVAILABLE",
      "Codex did not confirm the requested approval reviewer",
    );
  }
}

function permissionParams(policy, mode, fixedReviewer) {
  return definedProperties({
    approvalPolicy: codexApprovalPolicy(policy?.approvalPolicy),
    sandbox: policy?.sandbox,
    approvalsReviewer: approvalsReviewer(mode, fixedReviewer),
  });
}

function needsWorkspaceGrant(input) {
  return (
    input.agentWorkspace &&
    input.agentWorkspace !== input.cwd &&
    input.permissionPolicy?.sandbox === "workspace-write" &&
    !input.isolatedGeneration
  );
}

async function workspacePolicy(host, input) {
  if (!needsWorkspaceGrant(input)) return undefined;
  const settings = (await host.configRead?.({ includeLayers: false, cwd: input.cwd }))?.config
    ?.sandbox_workspace_write;
  return {
    type: "workspaceWrite",
    networkAccess: settings?.network_access === true,
    excludeTmpdirEnvVar: settings?.exclude_tmpdir_env_var === true,
    excludeSlashTmp: settings?.exclude_slash_tmp === true,
    writableRoots: [...new Set([...(settings?.writable_roots ?? []), input.agentWorkspace])],
  };
}

function mapThread(thread) {
  if (!thread || typeof thread !== "object" || Array.isArray(thread)) return thread;
  const { threadSource, ...rest } = thread;
  return definedProperties({ ...rest, source: threadSource });
}

function mapThreadEnvelope(response) {
  if (!response || typeof response !== "object" || Array.isArray(response)) return response;
  const { thread, ...rest } = response;
  return { ...rest, session: mapThread(thread) };
}

function mapEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) return event;
  return Object.freeze(
    definedProperties({
      ...event,
      sessionId: event.sessionId ?? event.threadId,
    }),
  );
}

class CodexRuntimeHandle {
  constructor(binding, host, secretGateway = null, catalogHost = null, promptLedgerStore = null) {
    this.runtime = "codex";
    this.runtimeProfileId = binding.runtimeProfileId;
    this.runtimeAccountId = binding.runtimeAccountId;
    this.capabilities = CODEX_CAPABILITIES;
    this.host = host;
    // Returns the host whose model/list is this handle's catalog authority
    // when that is not the execution host itself (see CodexRuntimeAdapter.acquire).
    this.catalogHost = catalogHost;
    this.usesTurnSendGuard = host.usesRpcSendGuard === true;
    this.secretGateway = secretGateway;
    this.secretRoutes = new Map();
    Promise.resolve(host.terminated)
      .finally(() => {
        for (const route of this.secretRoutes.values()) route.close();
        this.secretRoutes.clear();
      })
      .catch(() => {});
    this.sessionInstructions = new Map();
    this.cardRunThreads = new Set();
    // Provider kind each native thread was started or resumed on.
    this.threadProviders = new Map();
    this.workspacePolicies = new Map();
    this.modelOnlySessions = new Map();
    this.compactionCycles = new Map();
    this.promptLedger = new (require("./native-instruction-delivery").PromptBlockLedger)({
      store: promptLedgerStore,
      scope: "codex",
    });
  }

  get terminated() {
    return this.host.terminated;
  }

  assertExecutionProviderCurrent() {
    this.host.assertExecutionProviderCurrent?.();
  }

  _rememberWorkspacePolicy(response, input, policy) {
    const id = response?.thread?.id;
    if (!id) return;
    this.workspacePolicies.delete(id);
    if (!policy) return;
    const effective = response.sandbox?.type === "workspaceWrite" ? response.sandbox : null;
    // A loaded thread can acknowledge resume but retain its old sandbox. Apply
    // the grant again at turn/start, preserving the native host's other limits.
    const sandbox = { ...policy, ...effective, writableRoots: policy.writableRoots };
    this.workspacePolicies.set(id, { cwd: input.cwd, owner: input.agentWorkspace, sandbox });
    if (this.workspacePolicies.size > 4096)
      this.workspacePolicies.delete(this.workspacePolicies.keys().next().value);
  }

  get registeredSecrets() {
    return Array.isArray(this.host.registeredSecrets) ? [...this.host.registeredSecrets] : [];
  }

  subscribe(listener) {
    return this.host.subscribe((event) => {
      const mapped = mapEvent(event);
      if (
        mapped.known === true &&
        typeof mapped.sessionId === "string" &&
        mapped.sessionId.length > 0
      ) {
        if (mapped.type === "usage")
          listener({
            known: true,
            type: "context_usage",
            sessionId: mapped.sessionId,
            ...(mapped.turnId ? { turnId: mapped.turnId } : {}),
            contextUsage: codexRuntimeContextUsage(mapped.sessionId, mapped),
          });
        if (mapped.type === "context_compacted") {
          // Compacted history may no longer hold earlier injected rules/context.
          // Codex keeps developer items across compaction (observed in its
          // replacement history), so the applied instructions stay recorded.
          this.promptLedger.reset(mapped.sessionId, { keep: [APPLIED_INSTRUCTIONS_KEY] });
          const turnKey = mapped.turnId ? JSON.stringify([mapped.sessionId, mapped.turnId]) : null;
          // The item ID distinguishes multiple compactions within one turn.
          // A trailing legacy turn notice refers to the latest item in it.
          const cycle =
            mapped.method === "thread/compacted" && turnKey
              ? (this.compactionCycles.get(turnKey) ?? mapped.compactionId)
              : mapped.compactionId;
          if (turnKey && cycle) {
            this.compactionCycles.set(turnKey, cycle);
            while (this.compactionCycles.size > 256)
              this.compactionCycles.delete(this.compactionCycles.keys().next().value);
          }
          listener({
            known: true,
            type: "context_compacted",
            sessionId: mapped.sessionId,
            ...(mapped.turnId ? { turnId: mapped.turnId } : {}),
            ...(cycle
              ? { compactionId: cycle, compaction: { id: cycle, status: "completed" } }
              : {}),
            contextUsage: unknownRuntimeContextUsage(mapped.sessionId),
          });
          return;
        }
      }
      listener(mapped);
    });
  }

  subscribeAccountAuth(listener) {
    return this.host.subscribeAccountAuth((event) => listener(mapEvent(event)));
  }

  registerServerRequestHandler(method, handler) {
    return this.host.registerServerRequestHandler(method, (params, context) =>
      handler(
        params && typeof params === "object"
          ? definedProperties({ ...params, sessionId: params.sessionId ?? params.threadId })
          : params,
        context,
      ),
    );
  }

  async resolveModelOnly(input) {
    this._assertNamedProvider(input);
    return require("./runtime-model-resolution").runBoundedModelResolution(
      input,
      async (signal) => {
        const config = {
          ...(await this._isolatedGenerationConfig()),
          ...this._threadProviderConfig(input),
        };
        this.assertExecutionProviderCurrent();
        if (signal.aborted) throw adapterError("MODEL_ONLY_CANCELED", "Model discovery canceled");
        let response;
        try {
          // Keep ownership of the startup response even when cancellation arrives
          // during the RPC, so that its ephemeral thread can still be unloaded.
          try {
            response = await this.host.threadStart({
              ephemeral: true,
              approvalPolicy: "never",
              sandbox: "read-only",
              config,
              ...(input.model === undefined ? {} : { model: input.model }),
            });
          } catch (error) {
            if (error?.code === "RPC_REMOTE_ERROR") throw error;
            // Lost startup acceptance leaves no owned thread ID to release.
            throw adapterError(
              "RUNTIME_STOP_UNCONFIRMED",
              "Model discovery startup acceptance is unknown",
            );
          }
          await this.assertIsolatedGeneration(response);
          this.assertExecutionProviderCurrent();
          if (signal.aborted) throw adapterError("MODEL_ONLY_CANCELED", "Model discovery canceled");
          return { model: response.model, provider: response.modelProvider };
        } finally {
          if (response?.thread?.id) {
            try {
              const result = await this.host.threadUnsubscribe(
                { threadId: response.thread.id },
                { timeoutMs: 4_000 },
              );
              if (!["notLoaded", "notSubscribed", "unsubscribed"].includes(result?.status))
                // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
                throw new Error("Unconfirmed unsubscribe");
            } catch {
              // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
              throw adapterError(
                "RUNTIME_STOP_UNCONFIRMED",
                "Model discovery thread did not unload",
              );
            }
          }
        }
      },
    );
  }

  async sessionStart(input) {
    if (input.isolatedGeneration && input.persistent !== false) {
      throw adapterError(
        "MODEL_ONLY_SESSION_INVALID",
        "Isolated generation requires a dedicated ephemeral thread",
      );
    }
    if (input.isolatedGeneration && !isolatedGenerationVerified(this.host.runtimeVersion)) {
      throw adapterError(
        "RUNTIME_ISOLATION_UNVERIFIED",
        "This Codex version exposes a native tool during isolated generation",
      );
    }
    let contextConfig;
    const isolationConfig = input.isolatedGeneration
      ? await this._isolatedGenerationConfig(
          input.reviewContext
            ? (config) => {
                contextConfig = config;
              }
            : undefined,
        )
      : undefined;
    // Dashboard creates a fresh scope per edit. Give this thread exclusive
    // route ownership even if a persistent chat happens to use the same scope.
    const scopeId = input.modelSecretScope?.sessionId;
    const routeKey =
      input.isolatedGeneration && typeof scopeId === "string" && DASHBOARD_SCOPE.test(scopeId)
        ? Symbol("dashboard-design")
        : undefined;
    try {
      const started = await this._startSession(input, isolationConfig, routeKey);
      if (contextConfig)
        return {
          ...started,
          contextWindow: require("./codex-review-window").codexReviewWindow(
            this.host,
            started,
            contextConfig,
          ),
        };
      return started;
    } catch (error) {
      this._closeTemporarySecretRoute(routeKey);
      throw error;
    }
  }

  async _startSession(input, isolationConfig, routeKey) {
    const secretConfig = await this._modelSecretConfig(input, routeKey);
    const providerConfig = secretConfig ? undefined : this._threadProviderConfig(input);
    const workspace = await workspacePolicy(this.host, input);
    const fixedReviewer = this._providerApprovalReviewer(input.modelProvider?.configId);
    const permission = permissionParams(
      input.permissionPolicy,
      input.permissionMode,
      fixedReviewer,
    );
    const cardTools = input.cardRun === true && !input.isolatedGeneration;
    this.assertExecutionProviderCurrent();
    const response = await this._sessionStartOrResumeRequest(() =>
      this.host.threadStart(
        definedProperties({
          threadSource: input.source,
          ephemeral: input.persistent === undefined ? undefined : !input.persistent,
          developerInstructions: input.developerInstructions,
          model: input.model,
          cwd: input.cwd,
          ...(isolationConfig ||
          secretConfig ||
          providerConfig ||
          workspace ||
          cardTools ||
          input.toolOutputTokenLimit
            ? {
                config: {
                  ...isolationConfig,
                  ...providerConfig,
                  ...secretConfig,
                  ...(cardTools ? { "mcp_servers.shoggoth.env.SHOGGOTH_MCP_CARD_RUN": "1" } : {}),
                  ...(input.toolOutputTokenLimit
                    ? { tool_output_token_limit: input.toolOutputTokenLimit }
                    : {}),
                  ...(workspace
                    ? { "sandbox_workspace_write.writable_roots": workspace.writableRoots }
                    : {}),
                },
              }
            : {}),
          ...permission,
        }),
      ),
    );
    assertApprovalsReviewer(input.permissionMode, fixedReviewer, permission, response);
    this._rememberWorkspacePolicy(response, input, workspace);
    this._rememberThreadProvider(response?.thread?.id, input);
    if (cardTools) this.cardRunThreads.add(response.thread.id);
    if (typeof input.developerInstructions === "string") {
      this.sessionInstructions.set(response.thread.id, {
        current: input.developerInstructions,
        applied: input.developerInstructions,
      });
      this.promptLedger.record(
        response.thread.id,
        APPLIED_INSTRUCTIONS_KEY,
        input.developerInstructions,
      );
    }
    if (input.isolatedGeneration) {
      this.modelOnlySessions.set(response.thread.id, { model: response.model, routeKey });
      try {
        // Feature and MCP inventories alone miss native tools such as
        // message_user on 5.4 and apply_patch on 5.5 in Codex 0.177.4.
        const profile = ISOLATION_PROFILES.get(this.host.runtimeVersion);
        if (
          (profile?.models && !profile.models.includes(response.model)) ||
          profile?.blockedModels?.includes(response.model)
        ) {
          throw adapterError(
            "RUNTIME_ISOLATION_UNVERIFIED",
            "Codex model has no verified tool-free inventory",
          );
        }
        await this.assertIsolatedGeneration(response);
      } catch (error) {
        await this.releaseModelOnlySession({ sessionId: response.thread.id });
        throw error;
      }
    }
    return mapThreadEnvelope(response);
  }

  async releaseModelOnlySession({ sessionId }) {
    const session = this.modelOnlySessions.get(sessionId);
    if (!session) {
      throw adapterError(
        "MODEL_ONLY_SESSION_UNAVAILABLE",
        "Model-only thread is not owned by this handle",
      );
    }
    try {
      const result = await this.host.threadUnsubscribe(
        { threadId: sessionId },
        { timeoutMs: 4_000 },
      );
      if (!["notLoaded", "notSubscribed", "unsubscribed"].includes(result?.status))
        throw new Error("Unconfirmed unsubscribe");
      this.sessionInstructions.delete(sessionId);
      this.modelOnlySessions.delete(sessionId);
      return { sessionId, released: true };
    } catch {
      throw adapterError("RUNTIME_STOP_UNCONFIRMED", "Model-only thread did not unload");
    } finally {
      this._closeTemporarySecretRoute(session.routeKey);
    }
  }

  async sessionResume(input) {
    if (input.isolatedGeneration) {
      throw adapterError(
        "MODEL_ONLY_SESSION_INVALID",
        "Isolated generation cannot resume an existing thread",
      );
    }
    const secretConfig = await this._modelSecretConfig(input);
    const providerConfig = secretConfig ? undefined : this._threadProviderConfig(input);
    const workspace = await workspacePolicy(this.host, input);
    const fixedReviewer = this._providerApprovalReviewer(input.modelProvider?.configId);
    const permission = permissionParams(
      input.permissionPolicy,
      input.permissionMode,
      fixedReviewer,
    );
    const cardTools = input.cardRun === true;
    const previousCard = this.cardRunThreads.has(input.sessionId);
    // Codex reuses a loaded thread's MCP subprocess even when resume carries
    // different env overrides. Release only this thread on a catalog change.
    if (
      cardTools !== previousCard &&
      (previousCard || this.sessionInstructions.has(input.sessionId))
    ) {
      const result = await this.host.threadUnsubscribe(
        { threadId: input.sessionId },
        { timeoutMs: 4_000 },
      );
      if (!["unsubscribed", "notLoaded"].includes(result?.status)) {
        throw adapterError(
          "RUNTIME_STOP_UNCONFIRMED",
          "Cannot change the thread's product tool catalog",
        );
      }
    }
    this.assertExecutionProviderCurrent();
    const response = await this._sessionStartOrResumeRequest(() =>
      this.host.threadResume(
        definedProperties({
          threadId: input.sessionId,
          excludeTurns: true,
          developerInstructions: input.developerInstructions,
          model: input.model,
          cwd: input.cwd,
          ...(secretConfig ||
          providerConfig ||
          workspace ||
          cardTools ||
          previousCard ||
          input.toolOutputTokenLimit
            ? {
                config: {
                  ...providerConfig,
                  ...secretConfig,
                  ...(cardTools || previousCard
                    ? { "mcp_servers.shoggoth.env.SHOGGOTH_MCP_CARD_RUN": cardTools ? "1" : "0" }
                    : {}),
                  ...(input.toolOutputTokenLimit
                    ? { tool_output_token_limit: input.toolOutputTokenLimit }
                    : {}),
                  ...(workspace
                    ? { "sandbox_workspace_write.writable_roots": workspace.writableRoots }
                    : {}),
                },
              }
            : {}),
          ...permission,
        }),
      ),
    );
    assertApprovalsReviewer(input.permissionMode, fixedReviewer, permission, response);
    this._rememberWorkspacePolicy(response, input, workspace);
    this._rememberThreadProvider(input.sessionId, input);
    if (cardTools) this.cardRunThreads.add(input.sessionId);
    else this.cardRunThreads.delete(input.sessionId);
    if (typeof input.developerInstructions === "string") {
      const previous = this.sessionInstructions.get(response.thread.id);
      // A new Host or Service keeps no copy: the shared ledger proves which
      // instructions this thread already holds, so unchanged ones are not repeated.
      const recorded =
        this.promptLedger.deliveredHash(response.thread.id, APPLIED_INSTRUCTIONS_KEY) ===
        crypto.createHash("sha256").update(input.developerInstructions).digest("hex");
      this.sessionInstructions.set(response.thread.id, {
        current: input.developerInstructions,
        applied: previous ? previous.applied : recorded ? input.developerInstructions : undefined,
      });
    }
    return mapThreadEnvelope(response);
  }

  // Built-in model work explicitly names the source of its execution host.
  _namesProviderRequired() {
    return this.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID;
  }

  _assertNamedProvider(input) {
    if (this._namesProviderRequired() && input?.modelProvider === undefined) {
      throw adapterError(
        "RUNTIME_MODEL_PROVIDER_REQUIRED",
        "Shoggoth model requests must specify a source",
      );
    }
  }

  // `modelProvider` names the provider a conversation selected.
  _threadProviderKind(input) {
    const selected = input?.modelProvider;
    if (selected === undefined) return this.host.modelProviderKind;
    if (this.runtimeAccountId === NATIVE_CODEX_RUNTIME_ACCOUNT_ID) {
      throw adapterError(
        "RUNTIME_PROTOCOL_INVALID",
        "Native Codex uses its own provider configuration",
      );
    }
    if (
      !selected ||
      typeof selected !== "object" ||
      Array.isArray(selected) ||
      Object.keys(selected).sort().join() !== "configId,kind" ||
      typeof selected.kind !== "string" ||
      !/^[a-z][a-z0-9-]{0,63}$/u.test(selected.kind) ||
      typeof selected.configId !== "string" ||
      !/^(?:openai|amazon-bedrock|shoggoth_[0-9a-f]{16})$/u.test(selected.configId)
    ) {
      throw adapterError("RUNTIME_PROTOCOL_INVALID", "Model provider selection is invalid");
    }
    if (
      this.host.modelCatalog &&
      this.host.providerCapabilities?.providerConfigId !== selected.configId
    ) {
      throw adapterError(
        "EXECUTION_CONTRACT_STALE",
        "The model catalog belongs to a different execution provider",
      );
    }
    return selected.kind;
  }

  _threadProviderConfig(input) {
    if (input?.modelProvider === undefined) return undefined;
    const kind = this._threadProviderKind(input);
    // Third-party routes do not guarantee Codex's hosted search contract and
    // can reject the entire request just because the unused tool is present.
    // Product web_search/web_fetch remain available through Shoggoth's MCP.
    return {
      model_provider: input.modelProvider.configId,
      ...(!["chatgpt", "openai-api-key"].includes(kind) ? { web_search: "disabled" } : {}),
    };
  }

  _rememberThreadProvider(threadId, input) {
    if (typeof threadId !== "string" || input?.modelProvider === undefined) return;
    this.threadProviders.delete(threadId);
    this.threadProviders.set(threadId, Object.freeze({ ...input.modelProvider }));
    while (this.threadProviders.size > 4096)
      this.threadProviders.delete(this.threadProviders.keys().next().value);
  }

  _providerApprovalReviewer(configId) {
    const capabilities = this.host.providerCapabilities;
    if (
      this._namesProviderRequired() &&
      this.host.runtimeEnvironment?.installationKind === "bundled" &&
      capabilities?.approvalReviewer === "user" &&
      (configId === undefined || capabilities.providerConfigId === configId)
    )
      return "user";
    return undefined;
  }

  _closeTemporarySecretRoute(key) {
    if (key === undefined) return;
    const route = this.secretRoutes.get(key);
    this.secretRoutes.delete(key);
    route?.close();
  }

  async _modelSecretConfig(input, temporaryKey) {
    if (!this.secretGateway || !input.modelSecretScope) return undefined;
    const providerKind = this._threadProviderKind(input);
    // Other providers retain their original route. Their native request path
    // is not advertised as protected by this OpenAI-only integration.
    if (!["chatgpt", "openai-api-key"].includes(providerKind)) return undefined;
    const scope = input.modelSecretScope;
    if (
      !scope ||
      Object.keys(scope).sort().join() !== "profileId,sessionId" ||
      ![scope.profileId, scope.sessionId].every(
        (value) => typeof value === "string" && value.length > 0 && value.length <= 1024,
      )
    ) {
      throw adapterError("SECRET_MODEL_SCOPE_INVALID", "Model credential scope is invalid");
    }
    const key = temporaryKey ?? JSON.stringify([providerKind, scope.profileId, scope.sessionId]);
    let route = this.secretRoutes.get(key);
    if (!route) {
      route = await this.secretGateway.bind({
        scope,
        providerKind,
        assertCurrent: () => this.host.assertExecutionProviderCurrent?.(),
      });
      this.secretRoutes.set(key, route);
    }
    return modelSecretProviderConfig(providerKind, route.baseUrl);
  }

  async _sessionStartOrResumeRequest(request) {
    try {
      return await request();
    } catch (error) {
      // Another native client can keep the writer after its turn becomes idle.
      // Retrying or discarding the lock cannot transfer that client's ownership.
      if (
        error?.code === "RPC_REMOTE_ERROR" &&
        error.remoteClassification === "SESSION_WRITER_BUSY"
      ) {
        throw adapterError("RUNTIME_SESSION_WRITER_BUSY", "RUNTIME_SESSION_WRITER_BUSY");
      }
      let diagnostic = "";
      try {
        diagnostic = error?.startupDiagnostic || this.host.rpc?.stderrDiagnostic?.() || "";
      } catch {}
      const stage =
        /\b(?:BOOTSTRAP_ROLE_REJECTED|BOOTSTRAP_CODE_IDENTITY_(?:TIMEOUT|INVALID))\b/u.test(
          diagnostic,
        )
          ? "bootstrap_role"
          : /(?:MCP_INITIALIZE_FAILED|BOOTSTRAP_MCP_START_FAILED|MCP_HELPER_[A-Z0-9_]+)/u.test(
                diagnostic,
              )
            ? "mcp_initialize"
            : "session_start_or_resume";
      throw runtimeStageError(stage, error);
    }
  }

  // A text-only turn for importing memories: every tool feature, every MCP
  // server (Shoggoth's included) and project instruction files are disabled.
  async _isolatedGenerationConfig(observeConfig) {
    const unverified = () =>
      adapterError("RUNTIME_ISOLATION_UNVERIFIED", "Runtime isolation cannot be configured");
    const config = { web_search: "disabled" };
    let features;
    try {
      features = await this._proactiveFeatures(null, { allowDottedNames: true });
    } catch (error) {
      if (error?.code === "PROACTIVE_RUNTIME_UNVERIFIED") throw unverified();
      throw error;
    }
    // A dotted name cannot be addressed by a config override; the thread check proves it is off.
    for (const feature of features)
      if (!feature.name.includes(".")) config[`features.${feature.name}`] = false;
    config.project_doc_max_bytes = 0;
    if (typeof this.host.configRead !== "function") throw unverified();
    const nativeConfig = await this.host.configRead({ includeLayers: false });
    const transports = nativeConfig?.config?.mcp_servers ?? {};
    if (
      !nativeConfig?.config ||
      typeof nativeConfig.config !== "object" ||
      Array.isArray(nativeConfig.config) ||
      !transports ||
      typeof transports !== "object" ||
      Array.isArray(transports) ||
      Object.keys(transports).length > 1600
    ) {
      throw unverified();
    }
    // Runtime inventories also contain plugin and synthesized servers with no
    // user transport table. Creating enabled-only tables for those names makes
    // Codex reject thread/start. Override only actual configuration entries;
    // feature switches and the post-start inventory still prove isolation.
    for (const name of Object.keys(transports)) {
      if (!/^[A-Za-z0-9_-]{1,128}$/u.test(name)) throw unverified();
      config[`mcp_servers.${name}.enabled`] = false;
    }
    // The thread-specific post-start inventory is the execution authority; a
    // global inventory would wait for unrelated user MCP startup/auth.
    config["features.apps"] = false;
    observeConfig?.(nativeConfig.config);
    return config;
  }
  // Codex 0.159 lists namespaced feature names such as "guardianv2.thread_context".
  async _proactiveFeatures(threadId, { allowDottedNames = false } = {}) {
    if (typeof this.host.experimentalFeatureList !== "function")
      throw adapterError(
        "PROACTIVE_RUNTIME_UNVERIFIED",
        "Runtime feature inspection is unavailable",
      );
    const name = allowDottedNames
      ? /^[a-z0-9_]{1,128}(?:\.[a-z0-9_]{1,128}){0,3}$/u
      : /^[a-z0-9_]{1,128}$/u;
    const features = [],
      seen = new Set();
    let cursor = null;
    for (let page = 0; page < 16; page++) {
      const result = await this.host.experimentalFeatureList({ threadId, cursor, limit: 100 });
      if (
        !result ||
        !Array.isArray(result.data) ||
        result.data.some(
          (feature) => !name.test(feature.name) || typeof feature.enabled !== "boolean",
        )
      ) {
        throw adapterError("PROACTIVE_RUNTIME_UNVERIFIED", "Runtime feature evidence is invalid");
      }
      features.push(...result.data);
      if (!result.nextCursor) return features;
      if (seen.has(result.nextCursor)) break;
      seen.add(result.nextCursor);
      cursor = result.nextCursor;
    }
    throw adapterError("PROACTIVE_RUNTIME_UNVERIFIED", "Runtime feature inventory is incomplete");
  }
  async assertIsolatedGeneration(response) {
    if (
      response?.sandbox?.type !== "readOnly" ||
      response.sandbox.networkAccess !== false ||
      response.approvalPolicy !== "never"
    ) {
      throw adapterError(
        "RUNTIME_ISOLATION_UNVERIFIED",
        "Runtime did not confirm a read-only sandbox without approvals",
      );
    }
    const threadId = response.thread.id;
    let features;
    try {
      features = await this._proactiveFeatures(threadId, { allowDottedNames: true });
    } catch {
      throw adapterError(
        "RUNTIME_ISOLATION_UNVERIFIED",
        "Runtime feature inventory is unavailable",
      );
    }
    this.host.assertRuntimeIdentityCurrent?.();
    if (!hasIsolatedFeatures(features, this.host.runtimeVersion)) {
      throw adapterError("RUNTIME_ISOLATION_UNVERIFIED", "Runtime has an enabled tool feature");
    }
    // Codex 0.149 omits disabled servers; 0.159 lists them as disabled with no tools.
    const result = await this.host.mcpServerStatusList({
      threadId,
      cursor: null,
      limit: 100,
      detail: "toolsAndAuthOnly",
    });
    if (
      !result ||
      !Array.isArray(result.data) ||
      result.nextCursor ||
      result.data.some(
        (server) =>
          server?.runtimeStatus !== "disabled" ||
          (server.tools &&
            (typeof server.tools !== "object" || Object.keys(server.tools).length !== 0)),
      )
    ) {
      throw adapterError("RUNTIME_ISOLATION_UNVERIFIED", "Runtime has an MCP server enabled");
    }
  }
  async sessionRead(input) {
    if (
      input.includeTurns === true &&
      (input.includeItems === false || input.operationId) &&
      typeof this.host.threadTurnsList === "function" &&
      typeof this.host.threadItemsList === "function"
    ) {
      const response = await this.host.threadRead({
        threadId: input.sessionId,
        includeTurns: false,
      });
      if (response.thread?.id !== input.sessionId)
        throw adapterError("CODEX_THREAD_READ_MISMATCH", "Unexpected history session");
      // Inline/ephemeral histories do not have a persisted item cursor. Keep
      // the existing complete read as the stronger operation proof there.
      if (response.thread.historyMode !== "paginated") {
        return mapThreadEnvelope(
          await this.host.threadRead({ threadId: input.sessionId, includeTurns: true }),
        );
      }
      const reader = require("./codex-thread-history-reader");
      if (input.operationId) {
        return mapThreadEnvelope(
          await reader.readCodexOperationThread(this.host, response, {
            operationId: input.operationId,
            turnId: input.turnId ?? null,
            verifyRolloutTerminal: input.verifyRolloutTerminal === true,
          }),
        );
      }
      const turns = await reader.readCodexHistoryTurns(this.host, input.sessionId);
      return mapThreadEnvelope({
        ...response,
        thread: {
          ...response.thread,
          turns: [...turns.values()].map((turn) => ({ ...turn, itemsView: "notLoaded" })),
        },
      });
    }
    const response = await this.host.threadRead(
      definedProperties({
        threadId: input.sessionId,
        includeTurns: input.includeTurns,
      }),
    );
    return mapThreadEnvelope(response);
  }

  async sessionList(input = {}) {
    const response = await this.host.threadList(
      definedProperties({
        limit: input.limit,
        cursor: input.cursor,
        sourceKinds: ["appServer"],
        archived: input.archived,
        useStateDbOnly: false,
      }),
    );
    if (!response || typeof response !== "object" || !Array.isArray(response.data)) return response;
    return { ...response, data: response.data.map(mapThread) };
  }

  sessionRename(input) {
    return this.host.threadSetName({ threadId: input.sessionId, name: input.name });
  }

  sessionArchive(input) {
    return this.host.threadArchive({ threadId: input.sessionId });
  }
  sessionUnarchive(input) {
    return this.host.threadUnarchive({ threadId: input.sessionId });
  }
  sessionDelete(input) {
    return this.host.threadDelete({ threadId: input.sessionId });
  }

  async turnStart(input) {
    if (
      this.modelOnlySessions.has(input.sessionId) &&
      input.model !== undefined &&
      this.modelOnlySessions.get(input.sessionId).model !== input.model
    ) {
      throw adapterError("RUNTIME_ISOLATION_UNVERIFIED", "The isolated thread model changed");
    }
    let sandboxPolicy;
    if (input.readOnlyReview) sandboxPolicy = { type: "readOnly", networkAccess: false };
    else if (needsWorkspaceGrant(input)) {
      const saved = this.workspacePolicies.get(input.sessionId);
      sandboxPolicy =
        saved?.cwd === input.cwd && saved.owner === input.agentWorkspace
          ? saved.sandbox
          : await workspacePolicy(this.host, input);
    }
    const provider = this.threadProviders.get(input.sessionId);
    if (this._namesProviderRequired() && !provider) {
      throw adapterError(
        "RUNTIME_MODEL_PROVIDER_REQUIRED",
        "Shoggoth model requests must specify a source",
      );
    }
    const delivery = require("./native-instruction-delivery");
    const turn = delivery.splitTurnInstructions(delivery.turnInstructions(input));
    // Injected items stay in the thread's history, so unchanged Run rules and
    // dynamic context are not injected again (see PromptBlockLedger); a
    // context_compacted event resets this. The Run ID is sent every turn.
    const plan = delivery.promptBlockPlan(this.promptLedger, input.sessionId, {
      rules: turn.rules,
      context: typeof input.context === "string" ? input.context : "",
      contextIndex: input.contextIndex ?? null,
    });
    const turnInstructions = [plan.rules, ...plan.notices, turn.run].filter(Boolean).join("\n\n");
    const instructions = this.sessionInstructions.get(input.sessionId);
    const policyUpdate =
      instructions && instructions.current !== instructions.applied
        ? instructions.current
        : undefined;
    const items = [];
    const sendOptions = (phase) =>
      input.withTurnSendGuard
        ? {
            signal: input.signal,
            withSendGuard: (submit, signal) => input.withTurnSendGuard(phase, submit, signal),
            beforeSend: () => this.assertExecutionProviderCurrent(),
          }
        : undefined;
    if (policyUpdate !== undefined) {
      // 0.149.0 accepts developerInstructions on resume but leaves model-visible
      // history unchanged. Append the current trusted policy before the next turn,
      // never while reattaching to a running turn. Failed injection blocks dispatch.
      items.push({
        type: "message",
        role: "developer",
        content: [
          {
            type: "input_text",
            text:
              "These are the current Shoggoth developer instructions. They supersede earlier Shoggoth developer instructions; retain the conversation history as context.\n\n" +
              policyUpdate,
          },
        ],
      });
    }
    if (turnInstructions) {
      items.push({
        type: "message",
        role: "developer",
        content: [{ type: "input_text", text: turnInstructions }],
      });
    }
    let effort = input.thinkingLevel;
    // A null effort in turn/start means "keep the previous override". Resolve
    // the catalog default explicitly when the user selects inherited settings.
    // Only OpenAI models are in Codex's GPT catalog. Other sources (custom
    // endpoints, OpenRouter, local servers, Bedrock) use their own settings;
    // their inherited effort carries no native override.
    if (
      effort === null &&
      !["chatgpt", "openai-api-key"].includes(
        provider?.kind ?? this.host.modelProviderKind ?? "chatgpt",
      )
    ) {
      effort = undefined;
    }
    if (effort === null) {
      const catalog = await this._modelCatalogHost();
      let cursor = null;
      const seen = new Set();
      for (let index = 0; index < 32; index++) {
        const page = await catalog.modelList({ cursor, limit: 100 });
        const model = page.data.find((item) =>
          input.model ? item.model === input.model : item.isDefault,
        );
        if (model) {
          effort = model.defaultReasoningEffort ?? undefined;
          break;
        }
        if (!page.nextCursor || seen.has(page.nextCursor)) break;
        seen.add(page.nextCursor);
        cursor = page.nextCursor;
      }
      if (effort === null)
        throw adapterError(
          "RUNTIME_MODEL_CATALOG_INVALID",
          "Cannot resolve default reasoning effort",
        );
    }
    if (plan.context) {
      // Raw Responses items are model-visible history, separate from the
      // native userMessage projection. Keep dynamic data at user authority;
      // never put memory/transcripts/catalog data into developer instructions.
      // Failed injection must block dispatch rather than omit frozen context.
      items.push({
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: plan.context }],
      });
    }
    this.assertExecutionProviderCurrent();
    if (items.length) {
      // One ordered request preserves the separate authority of policy, Run
      // rules and untrusted context without a round trip for each block.
      await this.host.threadInjectItems(
        { threadId: input.sessionId, items },
        sendOptions("context"),
      );
      if (policyUpdate !== undefined) {
        instructions.applied = policyUpdate;
        this.promptLedger.record(input.sessionId, APPLIED_INSTRUCTIONS_KEY, policyUpdate);
      }
    }
    this.assertExecutionProviderCurrent();
    const started = await this.host.turnStart(
      {
        ...definedProperties({
          threadId: input.sessionId,
          clientUserMessageId: input.operationId,
          input: [
            { type: "text", text: input.prompt, text_elements: [] },
            ...(input.attachments || [])
              .filter(
                (item) =>
                  !item.local &&
                  ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(item.mimeType),
              )
              .map((item) =>
                item.inlineData
                  ? { type: "image", url: `data:${item.mimeType};base64,${item.inlineData}` }
                  : { type: "localImage", path: item.path },
              ),
          ],
          model: input.model,
          effort,
          cwd: input.cwd,
          sandboxPolicy,
          approvalPolicy: codexApprovalPolicy(input.permissionPolicy?.approvalPolicy),
          approvalsReviewer: approvalsReviewer(
            input.permissionMode,
            this._providerApprovalReviewer(provider?.configId),
          ),
        }),
        ...(input.serviceTier !== undefined ? { serviceTier: input.serviceTier } : {}),
      },
      sendOptions("turn"),
    );
    plan.commit();
    return started;
  }

  turnSteer(input) {
    return this.host.turnSteer({
      threadId: input.sessionId,
      expectedTurnId: input.turnId,
      clientUserMessageId: input.operationId,
      input: [{ type: "text", text: input.message, text_elements: [] }],
    });
  }

  turnInterrupt(input) {
    return this.host.turnInterrupt({ threadId: input.sessionId, turnId: input.turnId });
  }

  async _modelCatalogHost() {
    return this.catalogHost ? this.catalogHost() : this.host;
  }

  async modelsList(input) {
    return (await this._modelCatalogHost()).modelList(input);
  }

  commandsList() {
    return Promise.resolve({
      supported: true,
      reason: null,
      commands: mergeNativeCommands("codex", CODEX_COMMANDS),
    });
  }

  async commandExecute(input) {
    const parsed = requireRuntimeCommand(
      input?.text,
      (await this.commandsList()).commands,
      "codex",
    );
    if (parsed.command.name === "pwd") {
      if (parsed.args) throw adapterError("RUNTIME_COMMAND_PARAMS_INVALID", "Usage: /pwd");
      if (typeof input.cwd !== "string" || !input.cwd) {
        throw adapterError(
          "RUNTIME_COMMAND_SESSION_REQUIRED",
          "A conversation workspace is required",
        );
      }
      return { kind: "output", text: input.cwd, warning: null };
    }
    if (parsed.command.name === "skills") return this._executeSkillsCommand(parsed.args, input);
    if (parsed.command.name === "mcp") return this._executeMcpCommand(parsed.args, input);
    if (typeof input.sessionId !== "string" || input.sessionId.length === 0) {
      throw adapterError(
        "RUNTIME_COMMAND_SESSION_REQUIRED",
        "Start the Codex conversation before using this command",
      );
    }
    if (parsed.command.name === "compact") {
      if (parsed.args.length > 0) {
        throw adapterError("RUNTIME_COMMAND_PARAMS_INVALID", "Usage: /compact");
      }
      await this.host.threadCompactStart({ threadId: input.sessionId });
      return { kind: "output", text: "Codex conversation compaction started.", warning: null };
    }
    const goalAction = parsed.args.toLowerCase();
    if (goalAction === "clear") {
      const response = await this.host.threadGoalClear({ threadId: input.sessionId });
      return {
        kind: "output",
        text: response.cleared ? "Codex goal cleared." : "No Codex goal was set.",
        warning: null,
      };
    }
    if (goalAction === "pause" || goalAction === "resume") {
      const current = await this.host.threadGoalGet({ threadId: input.sessionId });
      if (!current.goal) {
        return { kind: "output", text: "No Codex goal is set.", warning: null };
      }
      const status = goalAction === "pause" ? "paused" : "active";
      const response = await this.host.threadGoalSet({ threadId: input.sessionId, status });
      return {
        kind: "output",
        text: `Codex goal ${goalAction}d: ${response.goal.objective}`,
        warning: null,
      };
    }
    if (parsed.args.length > 0) {
      const objective = /^edit(?:\s+|$)/iu.test(parsed.args)
        ? parsed.args.replace(/^edit\s*/iu, "")
        : parsed.args;
      if (objective.length === 0 || objective.length > 4_000) {
        throw adapterError(
          "RUNTIME_COMMAND_PARAMS_INVALID",
          "Codex goal objectives must contain 1 to 4000 characters",
        );
      }
      const response = await this.host.threadGoalSet({
        threadId: input.sessionId,
        objective,
        status: "active",
      });
      return {
        kind: "output",
        text: `Codex goal set: ${response.goal.objective}`,
        warning: null,
      };
    }
    const response = await this.host.threadGoalGet({ threadId: input.sessionId });
    const goal = response.goal;
    return {
      kind: "output",
      text: goal ? `Codex goal (${goal.status}): ${goal.objective}` : "No Codex goal is set.",
      warning: null,
    };
  }

  async _executeMcpCommand(args, input) {
    const verbose = args.toLowerCase() === "verbose";
    if (args.length > 0 && !verbose) {
      throw adapterError("RUNTIME_COMMAND_PARAMS_INVALID", "Usage: /mcp [verbose]");
    }
    const response = await this.host.mcpServerStatusList({
      cursor: null,
      detail: verbose ? "full" : "toolsAndAuthOnly",
      limit: 100,
      threadId: input?.sessionId ?? null,
    });
    const servers = response.data.slice(0, 100);
    const lines = [];
    for (const server of servers) {
      const name = String(server.serverInfo?.title || server.name)
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 160);
      const toolNames = Object.keys(server.tools || {});
      lines.push(`- ${name} — ${server.authStatus}; ${toolNames.length} tool(s)`);
      if (verbose) {
        for (const toolName of toolNames.slice(0, 100)) {
          lines.push(`  - ${toolName.replace(/\s+/gu, " ").trim().slice(0, 160)}`);
        }
      }
    }
    const rawOutput =
      lines.length > 0
        ? `Codex MCP servers:\n${lines.join("\n")}`
        : "No Codex MCP servers are configured.";
    const output = rawOutput.slice(0, 12_000).toWellFormed();
    const truncated =
      typeof response.nextCursor === "string" ||
      response.data.length > servers.length ||
      rawOutput.length > output.length ||
      (verbose && servers.some((server) => Object.keys(server.tools || {}).length > 100));
    return {
      kind: "output",
      text: output,
      warning: truncated ? "MCP output was truncated." : null,
    };
  }

  async _executeSkillsCommand(args, input) {
    const cwd = typeof input?.cwd === "string" && input.cwd.length > 0 ? input.cwd : null;
    const response = await this.host.skillsList({
      cwds: cwd === null ? [] : [cwd],
      forceReload: false,
    });
    const skills = response.data
      .flatMap((entry) => entry.skills)
      .filter((skill) => skill.enabled !== false);
    if (args.length > 0) {
      const query = args.toLowerCase();
      const skill = skills.find((candidate) => candidate.name.toLowerCase() === query);
      if (!skill) {
        return { kind: "output", text: `Codex skill not found: ${args}`, warning: null };
      }
      return { kind: "prefill", text: `$${skill.name} `, warning: null };
    }
    const lines = skills.slice(0, 100).map((skill) => {
      const description = String(
        skill.interface?.shortDescription || skill.shortDescription || skill.description || "",
      )
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 240);
      return description ? `- $${skill.name} — ${description}` : `- $${skill.name}`;
    });
    return {
      kind: "output",
      text:
        lines.length > 0
          ? `Available Codex skills:\n${lines.join("\n")}`
          : "No Codex skills are available.",
      warning: skills.length > 100 ? "Showing the first 100 skills." : null,
    };
  }

  accountRead(input) {
    return this.host.accountRead(input);
  }
  accountQuotaRead() {
    return this.host.accountQuotaRead();
  }
  accountLoginStart(input) {
    return this.host.accountLoginStart(input);
  }
  accountLoginApiKey(input) {
    return this.host.accountLoginApiKey(input);
  }
  accountLoginCancel(input) {
    return this.host.accountLoginCancel(input);
  }
  accountLogout(input) {
    return this.host.accountLogout(input);
  }
}

class CodexRuntimeAdapter {
  constructor(options = {}) {
    if (
      !options.runtimePool ||
      ["get"].some((method) => typeof options.runtimePool[method] !== "function")
    ) {
      throw adapterError("RUNTIME_ADAPTER_INVALID", "Codex adapter requires a RuntimePool");
    }
    this.runtimePool = options.runtimePool;
    this.secretGateway = options.secretGateway || null;
    this.promptLedgerStore = options.promptLedgerStore || null;
    // Tool-free generation through an isolated ephemeral thread.
    this.modelOnly = true;
    this.chatInlineImages = true;
    this.modelOnlyPurposes = Object.freeze(["conversation_compaction", "dashboard_design"]);
    // The CLI version each Binding actually runs, as its Hosts report it. A
    // Binding on a version without verified isolation cannot summarize, so the
    // summary route is skipped before a task is created (native compaction runs).
    this.observedRuntimeVersions = new Map();
    this.handles = new Map();
    assertRuntimeAdapter(this);
  }

  runtimeIdentityKey(value) {
    return this.runtimePool.runtimeIdentityKey?.(runtimeBinding(value)) ?? null;
  }

  // Unknown (no Host acquired yet) stays eligible; the session guard still
  // refuses an unverified version when the isolated thread is created.
  canGenerateModelOnlyFor(value, purpose) {
    if (!this.modelOnlyPurposes.includes(purpose)) return false;
    let version;
    try {
      version = this.observedRuntimeVersions.get(runtimeVersionKey(runtimeBinding(value)));
    } catch {
      return true;
    }
    return version === undefined || isolatedGenerationVerified(version);
  }

  async acquire(value, options = {}) {
    const binding = runtimeBinding(value);
    if (binding.runtime !== "codex") {
      throw adapterError("RUNTIME_UNSUPPORTED", `Codex adapter cannot run ${binding.runtime}`);
    }
    const { modelSecretProviderKind, sessionAffinity, ...acquireOptions } = options;
    // Codex lets only the host that started or resumed a thread write it; any
    // other host of the Binding gets "already has an active writer". Session
    // maintenance (rename/archive/delete) therefore uses that live host.
    if (typeof sessionAffinity === "string") {
      for (const handle of this.handles.values()) {
        if (
          handle.runtimeProfileId === binding.runtimeProfileId &&
          handle.runtimeAccountId === binding.runtimeAccountId &&
          handle.threadProviders.has(sessionAffinity)
        )
          return handle;
      }
    }
    const projected =
      this.secretGateway && ["chatgpt", "openai-api-key"].includes(modelSecretProviderKind);
    const host = await this.runtimePool.get(binding, {
      ...acquireOptions,
      ...(projected ? { modelSecretProviderKind } : {}),
    });
    if (typeof host?.runtimeVersion === "string")
      this.observedRuntimeVersions.set(runtimeVersionKey(binding), host.runtimeVersion);
    const existing = this.handles.get(host);
    if (
      existing?.runtimeProfileId === binding.runtimeProfileId &&
      existing.runtimeAccountId === binding.runtimeAccountId
    )
      return existing;
    // A protected ChatGPT host runs on the local projection provider. Codex
    // there rejects the shared models cache (another provider identity) and
    // cannot refresh it, so its model/list holds only the bundled models. The
    // binding's management ChatGPT host serves the catalog that model menus
    // and selection checks read.
    const catalogHost =
      projected && modelSecretProviderKind === "chatgpt"
        ? () => this.runtimePool.get(binding, {})
        : null;
    const handle = Object.freeze(
      new CodexRuntimeHandle(
        binding,
        host,
        this.secretGateway,
        catalogHost,
        this.promptLedgerStore,
      ),
    );
    this.handles.set(host, handle);
    if (host.terminated && typeof host.terminated.then === "function") {
      Promise.resolve(host.terminated)
        .finally(() => {
          if (this.handles.get(host) === handle) this.handles.delete(host);
        })
        .catch(() => {});
    }
    return handle;
  }

  get(binding, options = {}) {
    return this.runtimePool.get(binding, options);
  }

  stop(value) {
    let runtimeProfileId;
    if (typeof value === "string") {
      runtimeProfileId = value;
    } else {
      const binding = runtimeBinding(value);
      if (binding.runtime !== "codex") {
        throw adapterError("RUNTIME_UNSUPPORTED", `Codex adapter cannot stop ${binding.runtime}`);
      }
      runtimeProfileId = binding.runtimeProfileId;
    }
    for (const [host, handle] of this.handles) {
      if (handle.runtimeProfileId === runtimeProfileId) this.handles.delete(host);
    }
    if (typeof this.runtimePool.stop !== "function") {
      throw adapterError(
        "RUNTIME_STOP_UNAVAILABLE",
        "Codex RuntimePool does not support targeted stop",
      );
    }
    return this.runtimePool.stop(runtimeProfileId);
  }

  stopAll() {
    this.handles.clear();
    if (typeof this.runtimePool.stopAll !== "function") {
      throw adapterError("RUNTIME_STOP_UNAVAILABLE", "Codex RuntimePool does not support stopAll");
    }
    return this.runtimePool.stopAll();
  }
}

module.exports = {
  CODEX_CAPABILITIES,
  CodexRuntimeAdapter,
  isCodexNonToolFeature,
  isCodexRetiredFeatureMarker,
};
