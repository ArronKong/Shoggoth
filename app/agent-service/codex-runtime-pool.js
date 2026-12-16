"use strict";

const { CodexRuntimeHost } = require("./codex-runtime-host");
const { assertRuntimeProfileId, runtimeError } = require("./codex-runtime-paths");
const { runtimeBinding } = require("./runtime-adapter");
const { SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const {
  RuntimeAccountResolver,
  defaultRuntimeAccountLookup,
  validateResolvedEnvironment,
} = require("./runtime-account-resolver");
const { runtimeStageError, runtimeStageFromError } = require("./runtime-stage-error");
const {
  preparePoolHostIdentity,
  reusePoolHost,
  poolRuntimeIdentityKey,
  cleanupFailedPoolHost,
} = require("./runtime-pool-upgrade");

function containsErrorCode(error, code, seen = new Set()) {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  if (error.code === code) return true;
  const nested = error instanceof AggregateError ? error.errors : error.errors;
  return Array.isArray(nested) && nested.some((entry) => containsErrorCode(entry, code, seen));
}

function permissionFingerprint(policy) {
  if (policy === undefined) return null;
  if (
    !policy ||
    Object.keys(policy).sort().join(",") !== "approvalPolicy,sandbox" ||
    !["untrusted", "on-failure", "on-request", "never"].includes(policy.approvalPolicy) ||
    !["read-only", "workspace-write", "danger-full-access"].includes(policy.sandbox)
  ) {
    throw runtimeError("RUNTIME_PERMISSION_POLICY_INVALID", "Runtime permission policy is invalid");
  }
  return JSON.stringify([policy.approvalPolicy, policy.sandbox]);
}

function cleanupIncompleteError() {
  return runtimeError(
    "CODEX_RUNTIME_CLEANUP_INCOMPLETE",
    "Previous Codex process cleanup is unconfirmed",
  );
}

class CodexRuntimePool {
  constructor(options = {}) {
    this.options = { ...options };
    this.paths = options.paths;
    this.runtimeAccountLookup = options.runtimeAccountLookup || defaultRuntimeAccountLookup;
    this.runtimeAccountResolver =
      options.runtimeAccountResolver ||
      new RuntimeAccountResolver({
        ...options.hostOptions,
        paths: options.paths,
        fs: options.fs ?? options.hostOptions?.fs,
        parentEnv: options.parentEnv ?? options.hostOptions?.parentEnv,
        homedir: options.homedir ?? options.hostOptions?.homedir,
        repoRoot: options.repoRoot ?? options.hostOptions?.repoRoot,
        packaged: options.packaged ?? options.hostOptions?.packaged,
        resourcesPath: options.resourcesPath ?? options.hostOptions?.resourcesPath,
      });
    this.hostFactory = options.hostFactory || ((hostOptions) => new CodexRuntimeHost(hostOptions));
    this.now = options.now || Date.now;
    this.failureThreshold = options.failureThreshold ?? 3;
    this.failureWindowMs = options.failureWindowMs ?? 60_000;
    this.cooldownMs = options.cooldownMs ?? 30_000;
    this.entries = new Map();
    this.startingHomes = new Map();
    this.circuits = new Map();
    this.stoppingProfiles = new Set();
    this.stopPromises = new Map();
    this.blockedProfiles = new Map();
    this.closing = false;
    this.stopAllPromise = null;
  }

  runtimeIdentityKey(binding) {
    return poolRuntimeIdentityKey(this, binding);
  }

  recordIncompleteCleanup(entry) {
    let pending = this.blockedProfiles.get(entry.runtimeProfileId);
    if (!pending) {
      pending = new Set();
      this.blockedProfiles.set(entry.runtimeProfileId, pending);
    }
    pending.add(entry);
    return cleanupIncompleteError();
  }

  _confirmProfileCleanup(profileId) {
    const pending = this.blockedProfiles.get(profileId);
    if (!pending) return true;
    // Check and release synchronously, before get() reserves a replacement.
    for (const entry of pending) {
      try {
        if (entry.host.checkStoppedCleanup?.() !== true) continue;
      } catch {
        continue;
      }
      pending.delete(entry);
      if (this.entries.get(entry.key) === entry) this.entries.delete(entry.key);
    }
    if (pending.size) return false;
    this.blockedProfiles.delete(profileId);
    return true;
  }

  get(value, options = {}) {
    const binding =
      typeof value === "string"
        ? runtimeBinding({
            runtime: "codex",
            runtimeProfileId: value,
            runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
          })
        : runtimeBinding(value);
    if (binding.runtime !== "codex") {
      return Promise.reject(
        runtimeError("RUNTIME_UNSUPPORTED", `Codex pool cannot run ${binding.runtime}`),
      );
    }
    const { runtimeProfileId, runtimeAccountId } = binding;
    assertRuntimeProfileId(runtimeProfileId);
    if (this.closing || this.stoppingProfiles.has(runtimeProfileId)) {
      return Promise.reject(runtimeError("CODEX_POOL_STOPPING", "Codex runtime pool is stopping"));
    }
    if (!this._confirmProfileCleanup(runtimeProfileId))
      return Promise.reject(cleanupIncompleteError());
    const bundled = runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID;
    const providerRef = bundled ? (options.executionContract?.provider?.providerRef ?? null) : null;
    const modelSecretProviderKind = bundled ? (options.modelSecretProviderKind ?? null) : null;
    const key = JSON.stringify([
      runtimeProfileId,
      runtimeAccountId,
      providerRef,
      modelSecretProviderKind,
    ]);
    const siblings = [...this.entries.values()].filter(
      (entry) => entry.runtimeProfileId === runtimeProfileId,
    );
    const conflicting = siblings.some((entry) => entry.runtimeAccountId !== runtimeAccountId);
    if (conflicting) {
      return Promise.reject(
        runtimeError(
          "RUNTIME_ACCOUNT_BINDING_CONFLICT",
          "Stop the existing Codex runtime before changing its RuntimeAccount",
        ),
      );
    }
    const existing = this.entries.get(key);
    const permissionKey = permissionFingerprint(options.permissionPolicy);
    if (
      permissionKey !== null &&
      siblings.some(
        (entry) => entry.permissionKey !== null && entry.permissionKey !== permissionKey,
      )
    ) {
      return Promise.reject(
        runtimeError(
          "RUNTIME_PERMISSION_POLICY_CONFLICT",
          "Stop the existing Runtime before changing permissions",
        ),
      );
    }
    if (existing) {
      if (permissionKey !== null) existing.permissionKey = permissionKey;
      return reusePoolHost(this, existing, options, () => this.get(value, options)).then(
        async (host) => {
          try {
            host.assertExecutionProviderCurrent?.();
          } catch (error) {
            if (
              error?.code !== "EXECUTION_CONTRACT_STALE" ||
              this.options.canRetireStaleHost?.(binding, host, options.executionContract?.runId) !==
                true
            )
              throw error;
            existing.retiring ??= cleanupFailedPoolHost(this, existing, runtimeProfileId);
            await existing.retiring;
            return this.get(value, options);
          }
          return host;
        },
      );
    }
    const now = this.now();
    const circuit = this.circuits.get(runtimeProfileId);
    if (circuit?.openUntil > now) {
      return Promise.reject(
        runtimeError("CODEX_CIRCUIT_OPEN", "Codex runtime circuit breaker is open"),
      );
    }
    let account;
    let runtimeEnvironment;
    try {
      account = this.runtimeAccountLookup(runtimeAccountId);
      runtimeEnvironment = validateResolvedEnvironment(
        this.runtimeAccountResolver.resolve(binding, account, {
          binaryPath: options.binaryPath ?? this.options.binaryPath,
          repoRoot: this.options.repoRoot ?? this.options.hostOptions?.repoRoot,
          packaged: this.options.packaged ?? this.options.hostOptions?.packaged,
          resourcesPath: this.options.resourcesPath ?? this.options.hostOptions?.resourcesPath,
        }),
        binding,
      );
    } catch (error) {
      return Promise.reject(error);
    }
    const host = this.hostFactory({
      ...this.options.hostOptions,
      paths: this.paths,
      parentEnv: this.options.parentEnv ?? this.options.hostOptions?.parentEnv,
      homedir: this.options.homedir ?? this.options.hostOptions?.homedir,
      runtimeProfileId,
      runtimeAccountId,
      runtimeBinding: binding,
      runtimeEnvironment,
      spawnEnv: options.spawnEnv,
      nativeAuth: this.options.nativeAuth,
      executionContract: options.executionContract,
      modelSecretProviderKind,
    });
    this.options.nativeAuth?.open();
    const entry = {
      host,
      key,
      runtimeEnvironment,
      runtimeProfileId,
      runtimeAccountId,
      permissionKey,
      promise: null,
    };
    // Several provider hosts can share one Home. Serialize their startup so
    // Codex's SQLite initialization completes before the next process opens it.
    const home = bundled ? runtimeEnvironment.home : null;
    const previousStartup = home === null ? null : this.startingHomes.get(home);
    entry.promise = Promise.resolve(previousStartup)
      .catch(() => {})
      .then(async () => {
        await preparePoolHostIdentity(this, entry, binding, options);
        // A sibling using this Home may have failed while this startup was queued.
        if (!this._confirmProfileCleanup(runtimeProfileId)) throw cleanupIncompleteError();
        await host.initialize();
        host.assertRuntimeIdentityCurrent?.();
      })
      .then(() => {
        this.circuits.delete(runtimeProfileId);
        if (host.terminated && typeof host.terminated.then === "function") {
          host.terminated.then(
            () => {
              if (this.entries.get(key) === entry && !entry.retiring) this.entries.delete(key);
            },
            (error) => {
              if (this.entries.get(key) !== entry || entry.retiring) return;
              if (error?.cleanupIncomplete || host.cleanupIncomplete)
                this.recordIncompleteCleanup(entry);
              this.entries.delete(key);
              this._recordFailure(runtimeProfileId);
            },
          );
        }
        return host;
      })
      .catch(async (error) => {
        // Keep the exact entry until cleanup settles, including identity changes
        // detected after initialization. A new writer must not overtake stop().
        await cleanupFailedPoolHost(this, entry, runtimeProfileId);
        const credentialsLocked = error?.code === "credentials_locked";
        if (
          !credentialsLocked &&
          error?.code !== "CODEX_RUNTIME_CLEANUP_INCOMPLETE" &&
          !this.closing &&
          !this.stoppingProfiles.has(runtimeProfileId)
        ) {
          this._recordFailure(runtimeProfileId);
        }
        if (this.blockedProfiles.has(runtimeProfileId)) throw cleanupIncompleteError();
        if (
          credentialsLocked ||
          error?.code === "CODEX_RUNTIME_CLEANUP_INCOMPLETE" ||
          runtimeStageFromError(error)
        )
          throw error;
        throw runtimeStageError(
          host.startupStage === "rpc_initialize" ? "rpc_initialize" : "process_spawn",
          error,
        );
      });
    this.entries.set(key, entry);
    if (home !== null) {
      this.startingHomes.set(home, entry.promise);
      entry.promise
        .finally(() => {
          if (this.startingHomes.get(home) === entry.promise) this.startingHomes.delete(home);
        })
        .catch(() => {});
    }
    return entry.promise;
  }

  _recordFailure(runtimeProfileId) {
    const now = this.now();
    const previous = this.circuits.get(runtimeProfileId);
    const failures = (previous?.failures || []).filter(
      (timestamp) => now - timestamp <= this.failureWindowMs,
    );
    failures.push(now);
    const openUntil = failures.length >= this.failureThreshold ? now + this.cooldownMs : 0;
    this.circuits.set(runtimeProfileId, { failures, openUntil });
  }

  async _stopEntry(entry) {
    const hostStop = Promise.resolve().then(() => entry.host.stop());
    const [result] = await Promise.allSettled([hostStop, entry.promise]);
    if (
      entry.host.cleanupIncomplete ||
      containsErrorCode(result.reason, "CODEX_PROCESS_CLOSE_TIMEOUT")
    ) {
      this.recordIncompleteCleanup(entry);
    }
    return result;
  }

  async stop(runtimeProfileId) {
    assertRuntimeProfileId(runtimeProfileId);
    const existingStop = this.stopPromises.get(runtimeProfileId);
    if (existingStop) return existingStop;
    const entries = [...this.entries.entries()].filter(
      ([, entry]) => entry.runtimeProfileId === runtimeProfileId,
    );
    if (entries.length === 0) return;
    this.stoppingProfiles.add(runtimeProfileId);
    for (const [key] of entries) this.entries.delete(key);
    const stopping = (async () => {
      const failures = [];
      await Promise.all(
        entries.map(async ([, entry]) => {
          const result = await this._stopEntry(entry);
          if (result.status === "rejected") failures.push(result.reason);
        }),
      );
      if (failures.length > 0) {
        const aggregate = new AggregateError(failures, "Codex runtime profile stop failed");
        aggregate.code = "CODEX_RUNTIME_STOP_FAILED";
        throw aggregate;
      }
    })().finally(() => {
      this.stopPromises.delete(runtimeProfileId);
      this.stoppingProfiles.delete(runtimeProfileId);
    });
    this.stopPromises.set(runtimeProfileId, stopping);
    return stopping;
  }

  stopAll() {
    if (this.stopAllPromise) return this.stopAllPromise;
    this.closing = true;
    const entries = [...this.entries.entries()];
    this.entries.clear();
    this.stopAllPromise = (async () => {
      const errors = [];
      await Promise.all(
        entries.map(async ([, entry]) => {
          this.stoppingProfiles.add(entry.runtimeProfileId);
          const result = await this._stopEntry(entry);
          if (result.status === "rejected") errors.push(result.reason);
          this.stoppingProfiles.delete(entry.runtimeProfileId);
        }),
      );
      const inFlightStops = await Promise.allSettled([...this.stopPromises.values()]);
      for (const result of inFlightStops)
        if (result.status === "rejected") errors.push(result.reason);
      try {
        await this.options.nativeAuth?.close();
      } catch (error) {
        errors.push(error);
      }
      if (errors.length > 0) {
        const aggregate = new AggregateError(errors, "Codex runtime pool stop failed");
        aggregate.code = "CODEX_RUNTIME_POOL_STOP_FAILED";
        throw aggregate;
      }
    })().finally(() => {
      this.closing = false;
      this.stopAllPromise = null;
    });
    return this.stopAllPromise;
  }
}

module.exports = { CodexRuntimePool };
