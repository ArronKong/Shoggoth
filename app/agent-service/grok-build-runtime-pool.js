"use strict";
const { poolLedgerSlot } = require("./runtime-shared-ledger");
const {
  preparePoolHostIdentity,
  reusePoolHost,
  poolRuntimeIdentityKey,
  cleanupFailedPoolHost,
} = require("./runtime-pool-upgrade");

const { GrokBuildRuntimeHost, buildGrokSpawnEnv } = require("./grok-build-runtime-host");
const { readGrokUsage } = require("./grok-build-usage");
const { readGrokSessionContext } = require("./grok-build-session-context");
const {
  GROK_BUILD_RUNTIME,
  grokBuildPermissionFingerprint,
  normalizeGrokBuildPermissionPolicy,
  normalizeGrokBuildWorkspace,
} = require("./grok-build-runtime-paths");
const { runtimeBinding, validRuntimeProfileId } = require("./runtime-adapter");
const { NATIVE_GROK_BUILD_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const {
  RuntimeAccountResolver,
  defaultRuntimeAccountLookup,
  validateResolvedEnvironment,
} = require("./runtime-account-resolver");
const { serviceError } = require("./security");
const {
  configurePoolCapacity,
  poolHostLimit,
  retirePoolHost,
  trackPoolHost,
  executionRunIdForPool,
} = require("./runtime-pool-capacity");

function poolError(code, message) {
  return serviceError(code, message);
}

function profileId(value) {
  if (!validRuntimeProfileId(value)) {
    throw poolError(
      "GROK_BUILD_RUNTIME_PROFILE_INVALID",
      "Grok Build runtime profile id is invalid",
    );
  }
  return value;
}

function poolBinding(value) {
  const binding =
    typeof value === "string"
      ? runtimeBinding({
          runtime: GROK_BUILD_RUNTIME,
          runtimeProfileId: value,
          runtimeAccountId: NATIVE_GROK_BUILD_RUNTIME_ACCOUNT_ID,
        })
      : runtimeBinding(value);
  if (binding.runtime !== GROK_BUILD_RUNTIME) {
    throw poolError("RUNTIME_UNSUPPORTED", `Grok Build pool cannot run ${binding.runtime}`);
  }
  return binding;
}

function routeKey(runtimeProfileId, runtimeAccountId, controlInstance, workspace, executionRunId) {
  return JSON.stringify([
    runtimeProfileId,
    runtimeAccountId,
    controlInstance ? "control" : "execution",
    workspace,
    executionRunId,
  ]);
}

function containsCleanupTimeout(error, seen = new Set()) {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  if (error.code === "GROK_BUILD_PROCESS_CLOSE_TIMEOUT") return true;
  return (
    Array.isArray(error.errors) &&
    error.errors.some((nested) => containsCleanupTimeout(nested, seen))
  );
}

class GrokBuildRuntimePool {
  constructor(options = {}) {
    this.options = { ...options };
    this.hostOptions = { ...(options.hostOptions || {}) };
    this.hostFactory =
      options.hostFactory || ((hostOptions) => new GrokBuildRuntimeHost(hostOptions));
    this.runtimeAccountLookup = options.runtimeAccountLookup || defaultRuntimeAccountLookup;
    this.runtimeAccountResolver =
      options.runtimeAccountResolver ||
      new RuntimeAccountResolver({
        paths: options.paths ?? options.hostOptions?.paths,
        fs: options.fs ?? options.hostOptions?.fs,
        parentEnv: options.parentEnv ?? options.hostOptions?.parentEnv,
        homedir: options.homedir ?? options.hostOptions?.homedir,
      });
    configurePoolCapacity(this, options, "GROK_BUILD_POOL_OPTIONS_INVALID");
    this.entries = new Map();
    this.stopPromises = new Map();
    this.stoppingProfiles = new Set();
    this.blockedProfiles = new Set();
    this.authProofs = new Map();
    this.closing = false;
    this.stopAllPromise = null;
  }

  _accountEnvironment(value) {
    const binding = poolBinding(value);
    return validateResolvedEnvironment(
      this.runtimeAccountResolver.resolve(
        binding,
        this.runtimeAccountLookup(binding.runtimeAccountId),
        { binaryPath: this.options.binaryPath ?? this.hostOptions.binaryPath },
      ),
      binding,
    );
  }

  async readUsage(value, options = {}) {
    const environment = this._accountEnvironment(value);
    const env = await buildGrokSpawnEnv(environment, { ...this.hostOptions, ...this.options });
    return readGrokUsage({ ...options, binaryPath: environment.binaryPath, env });
  }

  readStoredContext(session, profile, runs, previous, now) {
    const sessionId = session.runtimeSessionId;
    const last = runs
      .filter((run) => run.runtimeSessionRef?.sessionId === sessionId)
      .sort((a, b) => b.startedAt - a.startedAt)[0];
    if (
      last?.status !== "completed" ||
      !Number.isSafeInteger(last.startedAt) ||
      !Number.isSafeInteger(last.finishedAt) ||
      last.runtimeSessionRef.runtime !== "grok-build" ||
      last.runtimeSessionRef.runtimeAccountId !== profile.runtimeAccountId ||
      last.runtimeSessionRef.runtimeProfileId !== profile.runtimeProfileId ||
      last.workspace !== session.workspace ||
      previous?.observedAt > last.finishedAt
    )
      return null;
    try {
      const environment = this._accountEnvironment({
        runtime: profile.runtime,
        runtimeProfileId: profile.runtimeProfileId,
        runtimeAccountId: profile.runtimeAccountId,
      });
      return readGrokSessionContext({
        home: environment.home,
        cwd: session.workspace,
        sessionId,
        model: session.modelOverride ?? profile.defaultModel,
        sinceMs: Math.max(last.startedAt, session.updatedAt, now - 7 * 24 * 60 * 60_000),
        untilMs: Math.min(last.finishedAt, now),
      });
    } catch {
      return null;
    }
  }

  runtimeIdentityKey(binding) {
    return poolRuntimeIdentityKey(this, binding);
  }

  get(value, options = {}) {
    let binding;
    try {
      binding = poolBinding(value);
    } catch (error) {
      return Promise.reject(error);
    }
    return this._get(binding, options);
  }

  _get(binding, options) {
    const id = binding.runtimeProfileId;
    const accountId = binding.runtimeAccountId;
    const controlInstance = !Object.prototype.hasOwnProperty.call(options, "workspace");
    const workspace = controlInstance ? null : normalizeGrokBuildWorkspace(options.workspace);
    let executionRunId;
    try {
      executionRunId = executionRunIdForPool(options);
    } catch (error) {
      return Promise.reject(error);
    }
    const modelOnlyInstance = options.modelOnly === true;
    const permissionPolicy = normalizeGrokBuildPermissionPolicy(options.permissionPolicy);
    const agentWorkspace =
      !controlInstance &&
      !modelOnlyInstance &&
      permissionPolicy.sandbox === "workspace-write" &&
      options.executionContract?.agentWorkspace &&
      options.executionContract.agentWorkspace !== workspace
        ? normalizeGrokBuildWorkspace(options.executionContract.agentWorkspace)
        : null;
    const key = JSON.stringify([
      routeKey(id, accountId, controlInstance, workspace, executionRunId),
      modelOnlyInstance,
      agentWorkspace,
    ]);
    if (
      modelOnlyInstance &&
      (controlInstance ||
        workspace !== null ||
        permissionPolicy.approvalPolicy !== "never" ||
        permissionPolicy.sandbox !== "read-only")
    )
      return Promise.reject(
        poolError("MODEL_ONLY_TOOLS_FORBIDDEN", "Model-only policy is invalid"),
      );
    const policyFingerprint = grokBuildPermissionFingerprint(permissionPolicy);
    if (this.blockedProfiles.has(id)) {
      return Promise.reject(
        poolError(
          "GROK_BUILD_RUNTIME_CLEANUP_INCOMPLETE",
          "Grok Build runtime cleanup is incomplete for this profile",
        ),
      );
    }
    if (this.closing || this.stoppingProfiles.has(id)) {
      return Promise.reject(
        poolError("GROK_BUILD_POOL_STOPPING", "Grok Build runtime pool is stopping"),
      );
    }
    const conflicting = [...this.entries.values()].find(
      (entry) => entry.runtimeProfileId === id && entry.runtimeAccountId !== accountId,
    );
    if (conflicting) {
      return Promise.reject(
        poolError(
          "RUNTIME_ACCOUNT_BINDING_CONFLICT",
          "Stop the existing Grok Build runtime before changing its RuntimeAccount",
        ),
      );
    }
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.retiring) return existing.retiring.then(() => this.get(binding, options));
      if (existing.policyFingerprint !== policyFingerprint) {
        return Promise.reject(
          poolError(
            "RUNTIME_PERMISSION_POLICY_CONFLICT",
            "Stop the existing Grok Build runtime before changing its permission policy",
          ),
        );
      }
      return reusePoolHost(this, existing, options, () => this.get(binding, options)).then(
        (host) => {
          host.beginAcquire();
          return host;
        },
      );
    }
    let hostLimit;
    try {
      hostLimit = poolHostLimit(this);
    } catch (error) {
      return Promise.reject(error);
    }
    if (this.entries.size >= hostLimit) {
      return retirePoolHost(this).then(() => this.get(binding, options));
    }

    let runtimeEnvironment;
    try {
      runtimeEnvironment = validateResolvedEnvironment(
        this.runtimeAccountResolver.resolve(binding, this.runtimeAccountLookup(accountId), {
          binaryPath: options.binaryPath ?? this.options.binaryPath ?? this.hostOptions.binaryPath,
        }),
        binding,
      );
    } catch (error) {
      return Promise.reject(error);
    }
    const ledgerKey = routeKey(id, accountId, controlInstance, workspace, null);
    const ledgerSlot = poolLedgerSlot(this, ledgerKey);
    let authKey;
    try {
      authKey = JSON.stringify([accountId, poolRuntimeIdentityKey(this, binding, options)]);
    } catch (error) {
      return Promise.reject(error);
    }
    const host = this.hostFactory({
      ...this.hostOptions,
      paths: this.options.paths ?? this.hostOptions.paths,
      stateRoot: this.options.stateRoot ?? this.hostOptions.stateRoot,
      trustedRoot: this.options.trustedRoot ?? this.hostOptions.trustedRoot,
      binaryPath: this.options.binaryPath ?? this.hostOptions.binaryPath,
      fs: this.options.fs ?? this.hostOptions.fs,
      spawnProcess: this.options.spawnProcess ?? this.hostOptions.spawnProcess,
      resolveProxy: this.options.resolveProxy ?? this.hostOptions.resolveProxy,
      parentEnv: this.options.parentEnv ?? this.hostOptions.parentEnv,
      homedir: this.options.homedir ?? this.hostOptions.homedir,
      spawnEnv: this.options.spawnEnv ?? this.hostOptions.spawnEnv,
      secretGateway: this.options.secretGateway ?? this.hostOptions.secretGateway,
      packageVersion: this.options.packageVersion ?? this.hostOptions.packageVersion,
      initializeTimeoutMs: this.options.initializeTimeoutMs ?? this.hostOptions.initializeTimeoutMs,
      requestTimeoutMs: this.options.requestTimeoutMs ?? this.hostOptions.requestTimeoutMs,
      serverRequestTimeoutMs:
        this.options.serverRequestTimeoutMs ?? this.hostOptions.serverRequestTimeoutMs,
      promptTimeoutMs: this.options.promptTimeoutMs ?? this.hostOptions.promptTimeoutMs,
      acceptanceTimeoutMs: this.options.acceptanceTimeoutMs ?? this.hostOptions.acceptanceTimeoutMs,
      shutdownGraceMs: this.options.shutdownGraceMs ?? this.hostOptions.shutdownGraceMs,
      killGraceMs: this.options.killGraceMs ?? this.hostOptions.killGraceMs,
      maxFrameBytes: this.options.maxFrameBytes ?? this.hostOptions.maxFrameBytes,
      killProcessGroup: this.options.killProcessGroup ?? this.hostOptions.killProcessGroup,
      processGroupExists: this.options.processGroupExists ?? this.hostOptions.processGroupExists,
      now: this.options.now ?? this.hostOptions.now,
      randomUUID: this.options.randomUUID ?? this.hostOptions.randomUUID,
      onDiagnostic: this.options.onDiagnostic ?? this.hostOptions.onDiagnostic,
      mcpServers: options.mcpServers ?? this.options.mcpServers ?? this.hostOptions.mcpServers,
      mcpServersFactory:
        options.mcpServersFactory ??
        this.options.mcpServersFactory ??
        this.hostOptions.mcpServersFactory,
      createMcpServer:
        options.createMcpServer ?? this.options.createMcpServer ?? this.hostOptions.createMcpServer,
      runtimeProfileId: id,
      runtimeAccountId: accountId,
      runtimeBinding: binding,
      mcpExecutionRunId: executionRunId,
      ledgerSlot,
      runtimeEnvironment,
      permissionPolicy,
      controlInstance,
      workspace,
      agentWorkspace,
      modelOnlyInstance,
      authProof: Object.freeze({
        read: () => this.authProofs.get(authKey) || null,
        verify: (fingerprint) => {
          if (
            typeof fingerprint !== "string" ||
            fingerprint.length === 0 ||
            Buffer.byteLength(fingerprint, "utf8") > 1024
          ) {
            throw poolError("GROK_BUILD_AUTH_PROOF_INVALID", "Grok Build auth proof is invalid");
          }
          this.authProofs.set(authKey, fingerprint);
          while (this.authProofs.size > 512)
            this.authProofs.delete(this.authProofs.keys().next().value);
        },
        invalidate: (fingerprint) => {
          if (
            typeof fingerprint !== "string" ||
            fingerprint.length === 0 ||
            Buffer.byteLength(fingerprint, "utf8") > 1024
          ) {
            throw poolError("GROK_BUILD_AUTH_PROOF_INVALID", "Grok Build auth proof is invalid");
          }
          if (this.authProofs.get(authKey) === fingerprint) this.authProofs.delete(authKey);
        },
        clear: (fingerprint) => {
          if (
            typeof fingerprint !== "string" ||
            fingerprint.length === 0 ||
            Buffer.byteLength(fingerprint, "utf8") > 1024
          ) {
            throw poolError("GROK_BUILD_AUTH_PROOF_INVALID", "Grok Build auth proof is invalid");
          }
          if (this.authProofs.get(authKey) === fingerprint) this.authProofs.delete(authKey);
        },
      }),
    });
    const entry = {
      runtimeEnvironment,
      ledgerKey,
      ledgerSlot,
      host,
      key,
      runtimeProfileId: id,
      runtimeAccountId: accountId,
      workspace,
      controlInstance,
      policyFingerprint,
      promise: null,
    };
    trackPoolHost(entry, binding);
    entry.promise = Promise.resolve()
      .then(async () => {
        await preparePoolHostIdentity(this, entry, binding, options);
        await host.initialize();
        host.assertRuntimeIdentityCurrent?.();
      })
      .then(() => {
        entry.capacity.ready = true;
        if (host.terminated && typeof host.terminated.then === "function") {
          Promise.resolve(host.terminated).then(
            () => {
              if (this.entries.get(key) === entry && !entry.retiring) this.entries.delete(key);
            },
            (error) => {
              if (this.entries.get(key) !== entry || entry.retiring) return;
              if (error?.cleanupIncomplete || host.cleanupIncomplete) this.blockedProfiles.add(id);
              this.entries.delete(key);
            },
          );
        }
        return host;
      })
      .catch(async (error) => {
        await cleanupFailedPoolHost(this, entry, id);
        throw error;
      });
    this.entries.set(key, entry);
    return entry.promise;
  }

  stop(runtimeProfileId) {
    const id = profileId(runtimeProfileId);
    const existing = this.stopPromises.get(id);
    if (existing) return existing;
    const entries = [...this.entries.entries()].filter(
      ([, entry]) => entry.runtimeProfileId === id,
    );
    if (entries.length === 0) return Promise.resolve();
    for (const [key] of entries) this.entries.delete(key);
    this.stoppingProfiles.add(id);
    const stopping = this._stopEntries(entries.map(([, entry]) => entry)).finally(() => {
      this.stopPromises.delete(id);
      this.stoppingProfiles.delete(id);
    });
    this.stopPromises.set(id, stopping);
    return stopping;
  }

  stopAll() {
    if (this.stopAllPromise) return this.stopAllPromise;
    this.closing = true;
    this.authProofs.clear();
    const entries = [...this.entries.entries()];
    this.entries.clear();
    const profileIds = new Set(entries.map(([, entry]) => entry.runtimeProfileId));
    for (const id of profileIds) this.stoppingProfiles.add(id);
    this.stopAllPromise = (async () => {
      const failures = [];
      try {
        await this._stopEntries(entries.map(([, entry]) => entry));
      } catch (error) {
        failures.push(...(Array.isArray(error?.errors) ? error.errors : [error]));
      }
      const inFlight = await Promise.allSettled([...this.stopPromises.values()]);
      for (const result of inFlight) if (result.status === "rejected") failures.push(result.reason);
      if (failures.length > 0) {
        const aggregate = new AggregateError(failures, "Grok Build runtime pool stop failed");
        aggregate.code = "GROK_BUILD_RUNTIME_POOL_STOP_FAILED";
        throw aggregate;
      }
    })().finally(() => {
      for (const id of profileIds) this.stoppingProfiles.delete(id);
      this.closing = false;
      this.stopAllPromise = null;
    });
    return this.stopAllPromise;
  }

  async _stopEntries(entries) {
    const failures = [];
    await Promise.all(
      entries.map(async (entry) => {
        const [stopResult] = await Promise.allSettled([
          Promise.resolve().then(() => entry.host.stop()),
          entry.promise,
        ]);
        if (stopResult.status === "rejected") {
          if (entry.host.cleanupIncomplete || containsCleanupTimeout(stopResult.reason)) {
            this.blockedProfiles.add(entry.runtimeProfileId);
          }
          failures.push(stopResult.reason);
        }
      }),
    );
    if (failures.length > 0) {
      const aggregate = new AggregateError(failures, "Grok Build runtime pool stop failed");
      aggregate.code = "GROK_BUILD_RUNTIME_POOL_STOP_FAILED";
      throw aggregate;
    }
  }
}

module.exports = { GrokBuildRuntimePool };
