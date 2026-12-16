"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { poolLedgerSlot } = require("./runtime-shared-ledger");
const {
  preparePoolHostIdentity,
  reusePoolHost,
  poolRuntimeIdentityKey,
  cleanupFailedPoolHost,
} = require("./runtime-pool-upgrade");

const { AntigravityAcpRuntimeHost } = require("./antigravity-acp-runtime-host");
const {
  ANTIGRAVITY_RUNTIME,
  antigravityPermissionFingerprint,
  normalizeAntigravityPermissionPolicy,
  normalizeAntigravityWorkspace,
} = require("./antigravity-runtime-paths");
const { runtimeBinding, validRuntimeProfileId } = require("./runtime-adapter");
const { NATIVE_ANTIGRAVITY_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const {
  RuntimeAccountResolver,
  defaultRuntimeAccountLookup,
  runtimeAccountIntegrationRoot,
  validateResolvedEnvironment,
} = require("./runtime-account-resolver");
const { resolveAntigravityAcpServer } = require("./antigravity-acp-distribution");
const { AntigravityNativeToolResults } = require("./antigravity-native-tool-results");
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
      "ANTIGRAVITY_RUNTIME_PROFILE_INVALID",
      "Antigravity runtime profile id is invalid",
    );
  }
  return value;
}

function poolBinding(value) {
  const binding =
    typeof value === "string"
      ? runtimeBinding({
          runtime: ANTIGRAVITY_RUNTIME,
          runtimeProfileId: value,
          runtimeAccountId: NATIVE_ANTIGRAVITY_RUNTIME_ACCOUNT_ID,
        })
      : runtimeBinding(value);
  if (binding.runtime !== ANTIGRAVITY_RUNTIME) {
    throw poolError("RUNTIME_UNSUPPORTED", `Antigravity pool cannot run ${binding.runtime}`);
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
  if (error.code === "ANTIGRAVITY_PROCESS_CLOSE_TIMEOUT") return true;
  return (
    Array.isArray(error.errors) &&
    error.errors.some((nested) => containsCleanupTimeout(nested, seen))
  );
}

class AntigravityRuntimePool {
  constructor(options = {}) {
    this.options = { ...options };
    this.hostOptions = { ...(options.hostOptions || {}) };
    this.hostFactory =
      options.hostFactory || ((hostOptions) => new AntigravityAcpRuntimeHost(hostOptions));
    this.runtimeAccountLookup = options.runtimeAccountLookup || defaultRuntimeAccountLookup;
    this.runtimeAccountResolver =
      options.runtimeAccountResolver ||
      new RuntimeAccountResolver({
        paths: options.paths ?? options.hostOptions?.paths,
        fs: options.fs ?? options.hostOptions?.fs,
        parentEnv: options.parentEnv ?? options.hostOptions?.parentEnv,
        homedir: options.homedir ?? options.hostOptions?.homedir,
      });
    configurePoolCapacity(this, options, "ANTIGRAVITY_POOL_OPTIONS_INVALID");
    this.entries = new Map();
    this.profileStates = new Map();
    this.stopPromises = new Map();
    this.stoppingProfiles = new Set();
    this.blockedProfiles = new Set();
    this.closing = false;
    this.stopAllPromise = null;
  }

  runtimeIdentityKey(binding) {
    return poolRuntimeIdentityKey(this, binding);
  }

  hasFailedContextCheckpoint(value, sessionId) {
    try {
      const binding = poolBinding(value);
      const paths = this.options.paths ?? this.hostOptions.paths;
      const fileSystem = this.options.fs ?? this.hostOptions.fs ?? fs;
      const server = resolveAntigravityAcpServer({ paths, fs: fileSystem });
      if (server.contracts?.nativeToolResults !== 1) return false;
      const home = path.join(
        runtimeAccountIntegrationRoot(paths, binding.runtime, binding.runtimeAccountId),
        "home",
      );
      if (fileSystem.realpathSync(home) !== home) return false;
      return new AntigravityNativeToolResults({ home }).hasFailedContextCheckpoint(sessionId);
    } catch {
      return false;
    }
  }

  get(value, options = {}) {
    let binding;
    try {
      binding = poolBinding(value);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = binding.runtimeProfileId;
    const accountId = binding.runtimeAccountId;
    const controlInstance = !Object.prototype.hasOwnProperty.call(options, "workspace");
    const workspace = controlInstance ? null : normalizeAntigravityWorkspace(options.workspace);
    let executionRunId;
    try {
      executionRunId = executionRunIdForPool(options);
    } catch (error) {
      return Promise.reject(error);
    }
    const modelOnlyInstance = options.modelOnly === true;
    const key = JSON.stringify([
      routeKey(id, accountId, controlInstance, workspace, executionRunId),
      modelOnlyInstance,
    ]);
    const permissionPolicy = normalizeAntigravityPermissionPolicy(options.permissionPolicy);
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
    const workspaceExecutionVersion = require("./workspace-execution-tools").workspaceAutoExecution(
      options.executionContract,
    )
      ? 1
      : null;
    const policyFingerprint = JSON.stringify([
      antigravityPermissionFingerprint(permissionPolicy),
      workspaceExecutionVersion,
    ]);
    if (this.blockedProfiles.has(id)) {
      return Promise.reject(
        poolError(
          "ANTIGRAVITY_RUNTIME_CLEANUP_INCOMPLETE",
          "Antigravity cleanup is incomplete for this profile",
        ),
      );
    }
    if (this.closing || this.stoppingProfiles.has(id)) {
      return Promise.reject(poolError("ANTIGRAVITY_POOL_STOPPING", "Antigravity pool is stopping"));
    }
    const conflicting = [...this.entries.values()].find(
      (entry) => entry.runtimeProfileId === id && entry.runtimeAccountId !== accountId,
    );
    if (conflicting) {
      return Promise.reject(
        poolError(
          "RUNTIME_ACCOUNT_BINDING_CONFLICT",
          "Stop the Antigravity runtime before changing its RuntimeAccount",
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
            "Stop the Antigravity runtime before changing its permission policy",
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
    let executableIdentity;
    try {
      executableIdentity = poolRuntimeIdentityKey(this, binding, options);
    } catch (error) {
      return Promise.reject(error);
    }
    let profileState = this.profileStates.get(accountId);
    if (!profileState || profileState.runtimeExecutableIdentity !== executableIdentity) {
      profileState = {
        authenticated: false,
        authCheckedAt: 0,
        models: null,
        modelsExpiresAt: 0,
        runtimeExecutableIdentity: executableIdentity,
      };
      this.profileStates.set(accountId, profileState);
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
    const host = this.hostFactory({
      ...this.hostOptions,
      paths: this.options.paths ?? this.hostOptions.paths,
      binaryPath: this.options.binaryPath ?? this.hostOptions.binaryPath,
      fs: this.options.fs ?? this.hostOptions.fs,
      spawnProcess: this.options.spawnProcess ?? this.hostOptions.spawnProcess,
      parentEnv: this.options.parentEnv ?? this.hostOptions.parentEnv,
      homedir: this.options.homedir ?? this.hostOptions.homedir,
      platform: this.options.platform ?? this.hostOptions.platform,
      securityExecFileSync:
        this.options.securityExecFileSync ?? this.hostOptions.securityExecFileSync,
      initializeTimeoutMs: this.options.initializeTimeoutMs ?? this.hostOptions.initializeTimeoutMs,
      requestTimeoutMs: this.options.requestTimeoutMs ?? this.hostOptions.requestTimeoutMs,
      promptTimeoutMs: this.options.promptTimeoutMs ?? this.hostOptions.promptTimeoutMs,
      acceptanceTimeoutMs: this.options.acceptanceTimeoutMs ?? this.hostOptions.acceptanceTimeoutMs,
      shutdownGraceMs: this.options.shutdownGraceMs ?? this.hostOptions.shutdownGraceMs,
      killGraceMs: this.options.killGraceMs ?? this.hostOptions.killGraceMs,
      maxFrameBytes: this.options.maxFrameBytes ?? this.hostOptions.maxFrameBytes,
      killProcessGroup: this.options.killProcessGroup ?? this.hostOptions.killProcessGroup,
      processGroupExists: this.options.processGroupExists ?? this.hostOptions.processGroupExists,
      verifyServer: this.options.verifyServer ?? this.hostOptions.verifyServer,
      packageVersion: this.options.packageVersion ?? this.hostOptions.packageVersion,
      now: this.options.now ?? this.hostOptions.now,
      randomUUID: this.options.randomUUID ?? this.hostOptions.randomUUID,
      onDiagnostic: this.options.onDiagnostic ?? this.hostOptions.onDiagnostic,
      mcpGateIssuer: this.options.mcpGateIssuer ?? this.hostOptions.mcpGateIssuer,
      runtimeProfileId: id,
      runtimeAccountId: accountId,
      runtimeBinding: binding,
      mcpExecutionRunId: executionRunId,
      workspaceExecutionVersion,
      modelOnlyInstance,
      ledgerSlot,
      runtimeEnvironment,
      permissionPolicy,
      controlInstance,
      workspace,
      profileState,
    });
    const entry = {
      runtimeEnvironment,
      ledgerKey,
      ledgerSlot,
      host,
      key,
      runtimeProfileId: id,
      runtimeAccountId: accountId,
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
    this.profileStates.clear();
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
        const aggregate = new AggregateError(failures, "Antigravity runtime pool stop failed");
        aggregate.code = "ANTIGRAVITY_RUNTIME_POOL_STOP_FAILED";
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
        const [result] = await Promise.allSettled([
          Promise.resolve().then(() => entry.host.stop()),
          entry.promise,
        ]);
        if (result.status === "rejected") {
          if (entry.host.cleanupIncomplete || containsCleanupTimeout(result.reason)) {
            this.blockedProfiles.add(entry.runtimeProfileId);
          }
          failures.push(result.reason);
        }
      }),
    );
    if (failures.length > 0) {
      const aggregate = new AggregateError(failures, "Antigravity runtime pool stop failed");
      aggregate.code = "ANTIGRAVITY_RUNTIME_POOL_STOP_FAILED";
      throw aggregate;
    }
  }
}

module.exports = { AntigravityRuntimePool };
