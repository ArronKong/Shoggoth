"use strict";
const { poolLedgerSlot } = require("./runtime-shared-ledger");
const {
  preparePoolHostIdentity,
  reusePoolHost,
  poolRuntimeIdentityKey,
  cleanupFailedPoolHost,
} = require("./runtime-pool-upgrade");

const { ClaudeCodeRuntimeHost } = require("./claude-code-runtime-host");
const { ClaudeCodeLiveSessions } = require("./claude-code-live-sessions");
const {
  CLAUDE_CODE_RUNTIME,
  claudeCodePermissionFingerprint,
  normalizeClaudeCodePermissionPolicy,
  normalizeClaudeCodeWorkspace,
} = require("./claude-code-runtime-paths");
const { runtimeBinding, validRuntimeProfileId } = require("./runtime-adapter");
const { NATIVE_CLAUDE_CODE_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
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
      "CLAUDE_CODE_RUNTIME_PROFILE_INVALID",
      "Claude Code runtime profile id is invalid",
    );
  }
  return value;
}

function poolBinding(value) {
  const binding =
    typeof value === "string"
      ? runtimeBinding({
          runtime: CLAUDE_CODE_RUNTIME,
          runtimeProfileId: value,
          runtimeAccountId: NATIVE_CLAUDE_CODE_RUNTIME_ACCOUNT_ID,
        })
      : runtimeBinding(value);
  if (binding.runtime !== CLAUDE_CODE_RUNTIME) {
    throw poolError("RUNTIME_UNSUPPORTED", `Claude Code pool cannot run ${binding.runtime}`);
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
  if (error.code === "CLAUDE_CODE_PROCESS_CLOSE_TIMEOUT") return true;
  return (
    Array.isArray(error.errors) &&
    error.errors.some((nested) => containsCleanupTimeout(nested, seen))
  );
}

class ClaudeCodeRuntimePool {
  constructor(options = {}) {
    this.options = { ...options };
    this.hostOptions = { ...(options.hostOptions || {}) };
    this.hostFactory =
      options.hostFactory || ((hostOptions) => new ClaudeCodeRuntimeHost(hostOptions));
    this.runtimeAccountLookup = options.runtimeAccountLookup || defaultRuntimeAccountLookup;
    this.runtimeAccountResolver =
      options.runtimeAccountResolver ||
      new RuntimeAccountResolver({
        paths: options.paths ?? options.hostOptions?.paths,
        fs: options.fs ?? options.hostOptions?.fs,
        parentEnv: options.parentEnv ?? options.hostOptions?.parentEnv,
        homedir: options.homedir ?? options.hostOptions?.homedir,
      });
    configurePoolCapacity(this, options, "CLAUDE_CODE_POOL_OPTIONS_INVALID");
    // Execution Hosts are per WorkRun; resident session processes outlive them.
    this.liveSessions =
      options.liveSessions ||
      new ClaudeCodeLiveSessions({
        idleMs: options.liveIdleMs ?? this.hostOptions.liveIdleMs,
      });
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
    const workspace = controlInstance ? null : normalizeClaudeCodeWorkspace(options.workspace);
    let executionRunId;
    try {
      executionRunId = executionRunIdForPool(options);
    } catch (error) {
      return Promise.reject(error);
    }
    const key = routeKey(id, accountId, controlInstance, workspace, executionRunId);
    const permissionPolicy = normalizeClaudeCodePermissionPolicy(options.permissionPolicy);
    const policyFingerprint = claudeCodePermissionFingerprint(permissionPolicy);
    if (this.blockedProfiles.has(id)) {
      return Promise.reject(
        poolError(
          "CLAUDE_CODE_RUNTIME_CLEANUP_INCOMPLETE",
          "Claude Code cleanup is incomplete for this profile",
        ),
      );
    }
    if (this.closing || this.stoppingProfiles.has(id)) {
      return Promise.reject(poolError("CLAUDE_CODE_POOL_STOPPING", "Claude Code pool is stopping"));
    }
    const conflicting = [...this.entries.values()].find(
      (entry) => entry.runtimeProfileId === id && entry.runtimeAccountId !== accountId,
    );
    if (conflicting) {
      return Promise.reject(
        poolError(
          "RUNTIME_ACCOUNT_BINDING_CONFLICT",
          "Stop the Claude Code runtime before changing its RuntimeAccount",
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
            "Stop the Claude Code runtime before changing its permission policy",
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
        runtimeExecutableIdentity: executableIdentity,
        authenticated: false,
        credentialPresent: false,
        authCheckedAt: 0,
        models: null,
        modelsExpiresAt: 0,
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
      requestTimeoutMs: this.options.requestTimeoutMs ?? this.hostOptions.requestTimeoutMs,
      serverRequestTimeoutMs:
        this.options.serverRequestTimeoutMs ?? this.hostOptions.serverRequestTimeoutMs,
      acceptanceTimeoutMs: this.options.acceptanceTimeoutMs ?? this.hostOptions.acceptanceTimeoutMs,
      shutdownGraceMs: this.options.shutdownGraceMs ?? this.hostOptions.shutdownGraceMs,
      killGraceMs: this.options.killGraceMs ?? this.hostOptions.killGraceMs,
      killProcessGroup: this.options.killProcessGroup ?? this.hostOptions.killProcessGroup,
      now: this.options.now ?? this.hostOptions.now,
      randomUUID: this.options.randomUUID ?? this.hostOptions.randomUUID,
      onDiagnostic: this.options.onDiagnostic ?? this.hostOptions.onDiagnostic,
      mcpGateIssuer: this.options.mcpGateIssuer ?? this.hostOptions.mcpGateIssuer,
      sdk: this.options.sdk ?? this.hostOptions.sdk,
      liveSessions: this.liveSessions,
      runtimeProfileId: id,
      runtimeAccountId: accountId,
      runtimeBinding: binding,
      mcpExecutionRunId: executionRunId,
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
            () => {
              if (this.entries.get(key) !== entry || entry.retiring) return;
              if (host.cleanupIncomplete) this.blockedProfiles.add(id);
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
    const hasLive = [...this.liveSessions.entries.values()].some(
      (live) => live.runtimeProfileId === id,
    );
    if (entries.length === 0 && !hasLive) return Promise.resolve();
    for (const [key] of entries) this.entries.delete(key);
    this.stoppingProfiles.add(id);
    const stopping = this._stopEntries(
      entries.map(([, entry]) => entry),
      id,
    ).finally(() => {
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
        await this._stopEntries(
          entries.map(([, entry]) => entry),
          null,
        );
      } catch (error) {
        failures.push(...(Array.isArray(error?.errors) ? error.errors : [error]));
      }
      const inFlight = await Promise.allSettled([...this.stopPromises.values()]);
      for (const result of inFlight) if (result.status === "rejected") failures.push(result.reason);
      if (failures.length > 0) {
        const aggregate = new AggregateError(failures, "Claude Code runtime pool stop failed");
        aggregate.code = "CLAUDE_CODE_RUNTIME_POOL_STOP_FAILED";
        throw aggregate;
      }
    })().finally(() => {
      for (const id of profileIds) this.stoppingProfiles.delete(id);
      this.closing = false;
      this.stopAllPromise = null;
    });
    return this.stopAllPromise;
  }

  // runtimeProfileId null stops every resident session process.
  async _stopEntries(entries, runtimeProfileId) {
    const failures = [];
    const releasing = (async () => {
      // Active turns are interrupted by their Host's stop; idle resident
      // processes are released here.
      const incomplete =
        runtimeProfileId === null
          ? await this.liveSessions.closeAll()
          : await this.liveSessions.closeProfile(runtimeProfileId);
      for (const live of incomplete) {
        this.blockedProfiles.add(live.runtimeProfileId);
        const error = poolError(
          "CLAUDE_CODE_PROCESS_CLOSE_TIMEOUT",
          "Claude Code process did not terminate",
        );
        error.cleanupIncomplete = true;
        failures.push(error);
      }
    })();
    await Promise.all([
      releasing,
      ...entries.map(async (entry) => {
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
    ]);
    if (failures.length > 0) {
      const aggregate = new AggregateError(failures, "Claude Code runtime pool stop failed");
      aggregate.code = "CLAUDE_CODE_RUNTIME_POOL_STOP_FAILED";
      throw aggregate;
    }
  }
}

module.exports = { ClaudeCodeRuntimePool };
