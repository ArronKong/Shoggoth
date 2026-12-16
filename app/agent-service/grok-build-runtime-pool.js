"use strict";

const { poolRuntimeIdentityKey } = require("./runtime-pool-upgrade");
const { GrokBuildRuntimeHost, buildGrokSpawnEnv } = require("./grok-build-runtime-host");
const { readGrokUsage } = require("./grok-build-usage");
const { readGrokSessionContext } = require("./grok-build-session-context");
const {
  GROK_BUILD_RUNTIME,
  grokBuildPermissionFingerprint,
  normalizeGrokBuildPermissionPolicy,
  normalizeGrokBuildWorkspace,
} = require("./grok-build-runtime-paths");
const { NATIVE_GROK_BUILD_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const { validateResolvedEnvironment } = require("./runtime-account-resolver");
const { ManagedRuntimePool, poolError, resolvePoolBinding } = require("./runtime-pool-base");

const GROK_BUILD_POOL_CONFIG = {
  runtime: GROK_BUILD_RUNTIME,
  nativeAccountId: NATIVE_GROK_BUILD_RUNTIME_ACCOUNT_ID,
  label: "Grok Build",
  defaultHostFactory: (hostOptions) => new GrokBuildRuntimeHost(hostOptions),
  normalizeWorkspace: normalizeGrokBuildWorkspace,
  normalizePermissionPolicy: normalizeGrokBuildPermissionPolicy,
  permissionFingerprint: grokBuildPermissionFingerprint,
  supportsModelOnly: true,
  supportsWorkspaceExecution: false,
  awaitInFlightStopsOnStopAll: true,
  checkErrorCleanupIncompleteOnTermination: true,
  createProfileState: null,
  forwardedHostOptionKeys: [
    "paths", "stateRoot", "trustedRoot", "binaryPath", "fs", "spawnProcess", "resolveProxy",
    "parentEnv", "homedir", "spawnEnv", "secretGateway", "packageVersion", "initializeTimeoutMs",
    "requestTimeoutMs", "serverRequestTimeoutMs", "promptTimeoutMs", "acceptanceTimeoutMs",
    "shutdownGraceMs", "killGraceMs", "maxFrameBytes", "killProcessGroup", "processGroupExists",
    "now", "randomUUID", "onDiagnostic",
  ],
  errors: {
    profileInvalid: ["GROK_BUILD_RUNTIME_PROFILE_INVALID", "Grok Build runtime profile id is invalid"],
    poolOptionsInvalid: "GROK_BUILD_POOL_OPTIONS_INVALID",
    cleanupIncomplete: ["GROK_BUILD_RUNTIME_CLEANUP_INCOMPLETE", "Grok Build runtime cleanup is incomplete for this profile"],
    poolStopping: ["GROK_BUILD_POOL_STOPPING", "Grok Build runtime pool is stopping"],
    accountBindingConflict: "Stop the existing Grok Build runtime before changing its RuntimeAccount",
    permissionPolicyConflict: "Stop the existing Grok Build runtime before changing its permission policy",
    processCloseTimeout: "GROK_BUILD_PROCESS_CLOSE_TIMEOUT",
    poolStopFailed: ["GROK_BUILD_RUNTIME_POOL_STOP_FAILED", "Grok Build runtime pool stop failed"],
  },
};

class GrokBuildRuntimePool extends ManagedRuntimePool {
  constructor(options = {}) {
    super(options);
    this.authProofs = new Map();
  }

  _accountEnvironment(value) {
    const binding = resolvePoolBinding(value, GROK_BUILD_POOL_CONFIG);
    return validateResolvedEnvironment(this.runtimeAccountResolver.resolve(
      binding, this.runtimeAccountLookup(binding.runtimeAccountId),
      { binaryPath: this.options.binaryPath ?? this.hostOptions.binaryPath },
    ), binding);
  }

  async readUsage(value, options = {}) {
    const environment = this._accountEnvironment(value);
    const env = await buildGrokSpawnEnv(environment, { ...this.hostOptions, ...this.options });
    return readGrokUsage({ ...options, binaryPath: environment.binaryPath, env });
  }

  readStoredContext(session, profile, runs, previous, now) {
    const sessionId = session.runtimeSessionId;
    const last = runs.filter(run => run.runtimeSessionRef?.sessionId === sessionId)
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    if (last?.status !== "completed" || !Number.isSafeInteger(last.startedAt) || !Number.isSafeInteger(last.finishedAt)
      || last.runtimeSessionRef.runtime !== "grok-build" || last.runtimeSessionRef.runtimeAccountId !== profile.runtimeAccountId
      || last.runtimeSessionRef.runtimeProfileId !== profile.runtimeProfileId || last.workspace !== session.workspace
      || previous?.observedAt > last.finishedAt) return null;
    try {
      const environment = this._accountEnvironment({ runtime: profile.runtime,
        runtimeProfileId: profile.runtimeProfileId, runtimeAccountId: profile.runtimeAccountId });
      return readGrokSessionContext({ home: environment.home, cwd: session.workspace, sessionId,
        model: session.modelOverride ?? profile.defaultModel,
        sinceMs: Math.max(last.startedAt, session.updatedAt, now - 7 * 24 * 60 * 60_000),
        untilMs: Math.min(last.finishedAt, now) });
    } catch { return null; }
  }

  _prepareRequestContext(context, options) {
    const { controlInstance, modelOnlyInstance, permissionPolicy, workspace, baseRouteKey } = context;
    const agentWorkspace = !controlInstance && !modelOnlyInstance && permissionPolicy.sandbox === "workspace-write"
      && options.executionContract?.agentWorkspace && options.executionContract.agentWorkspace !== workspace
      ? normalizeGrokBuildWorkspace(options.executionContract.agentWorkspace) : null;
    context.agentWorkspace = agentWorkspace;
    context.key = JSON.stringify([baseRouteKey, modelOnlyInstance, agentWorkspace]);
    return context;
  }

  _buildExtraHostOptions(context, options) {
    const { binding, accountId, agentWorkspace } = context;
    const authKey = JSON.stringify([accountId, poolRuntimeIdentityKey(this, binding, options)]);
    const assertFingerprint = (fingerprint) => {
      if (typeof fingerprint !== "string" || fingerprint.length === 0
        || Buffer.byteLength(fingerprint, "utf8") > 1024) {
        throw poolError("GROK_BUILD_AUTH_PROOF_INVALID", "Grok Build auth proof is invalid");
      }
    };
    return {
      mcpServers: options.mcpServers ?? this.options.mcpServers ?? this.hostOptions.mcpServers,
      mcpServersFactory: options.mcpServersFactory
        ?? this.options.mcpServersFactory ?? this.hostOptions.mcpServersFactory,
      createMcpServer: options.createMcpServer
        ?? this.options.createMcpServer ?? this.hostOptions.createMcpServer,
      agentWorkspace,
      authProof: Object.freeze({
        read: () => this.authProofs.get(authKey) || null,
        verify: (fingerprint) => {
          assertFingerprint(fingerprint);
          this.authProofs.set(authKey, fingerprint);
          while (this.authProofs.size > 512) this.authProofs.delete(this.authProofs.keys().next().value);
        },
        invalidate: (fingerprint) => {
          assertFingerprint(fingerprint);
          if (this.authProofs.get(authKey) === fingerprint) this.authProofs.delete(authKey);
        },
        clear: (fingerprint) => {
          assertFingerprint(fingerprint);
          if (this.authProofs.get(authKey) === fingerprint) this.authProofs.delete(authKey);
        },
      }),
    };
  }

  _augmentEntry(entry, context) {
    entry.workspace = context.workspace;
    entry.controlInstance = context.controlInstance;
  }

  _clearCachedStateOnStopAll() {
    this.authProofs.clear();
  }
}

GrokBuildRuntimePool.poolConfig = GROK_BUILD_POOL_CONFIG;

module.exports = { GrokBuildRuntimePool };
