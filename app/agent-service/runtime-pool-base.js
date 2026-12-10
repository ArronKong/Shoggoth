"use strict";

const { poolLedgerSlot } = require("./runtime-shared-ledger");
const {
  preparePoolHostIdentity,
  reusePoolHost,
  poolRuntimeIdentityKey,
  cleanupFailedPoolHost,
} = require("./runtime-pool-upgrade");
const { runtimeBinding, validRuntimeProfileId } = require("./runtime-adapter");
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

function assertProfileId(value, code, message) {
  if (!validRuntimeProfileId(value)) throw poolError(code, message);
  return value;
}

function resolvePoolBinding(value, config) {
  const binding = typeof value === "string" ? runtimeBinding({
    runtime: config.runtime,
    runtimeProfileId: value,
    runtimeAccountId: config.nativeAccountId,
  }) : runtimeBinding(value);
  if (binding.runtime !== config.runtime) {
    throw poolError("RUNTIME_UNSUPPORTED", `${config.label} pool cannot run ${binding.runtime}`);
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

function containsCleanupTimeout(error, timeoutCode, seen = new Set()) {
  if (!error || typeof error !== "object" || seen.has(error)) return false;
  seen.add(error);
  if (error.code === timeoutCode) return true;
  return Array.isArray(error.errors)
    && error.errors.some((nested) => containsCleanupTimeout(nested, timeoutCode, seen));
}

class ManagedRuntimePool {
  constructor(options = {}) {
    const config = this._config;
    this.options = { ...options };
    this.hostOptions = { ...(options.hostOptions || {}) };
    this.hostFactory = options.hostFactory || config.defaultHostFactory;
    this.runtimeAccountLookup = options.runtimeAccountLookup || defaultRuntimeAccountLookup;
    this.runtimeAccountResolver = options.runtimeAccountResolver || new RuntimeAccountResolver({
      paths: options.paths ?? options.hostOptions?.paths,
      fs: options.fs ?? options.hostOptions?.fs,
      parentEnv: options.parentEnv ?? options.hostOptions?.parentEnv,
      homedir: options.homedir ?? options.hostOptions?.homedir,
    });
    configurePoolCapacity(this, options, config.errors.poolOptionsInvalid);
    this.entries = new Map();
    if (config.createProfileState) this.profileStates = new Map();
    this.stopPromises = new Map();
    this.stoppingProfiles = new Set();
    this.blockedProfiles = new Set();
    this.closing = false;
    this.stopAllPromise = null;
  }

  get _config() { return this.constructor.poolConfig; }
  runtimeIdentityKey(binding) { return poolRuntimeIdentityKey(this, binding); }
  _prepareRequestContext(context) { return context; }
  _validateExistingEntry() { return null; }
  _buildExtraHostOptions() { return null; }
  _augmentEntry() {}
  _hasAdditionalProfileResources() { return false; }
  _clearCachedStateOnStopAll() { this.profileStates?.clear(); }

  get(value, options = {}) {
    const config = this._config;
    const { errors } = config;
    let binding;
    try { binding = resolvePoolBinding(value, config); } catch (error) { return Promise.reject(error); }
    const id = binding.runtimeProfileId;
    const accountId = binding.runtimeAccountId;
    const controlInstance = !Object.prototype.hasOwnProperty.call(options, "workspace");
    const workspace = controlInstance ? null : config.normalizeWorkspace(options.workspace);
    let executionRunId;
    try { executionRunId = executionRunIdForPool(options); } catch (error) { return Promise.reject(error); }
    const permissionPolicy = config.normalizePermissionPolicy(options.permissionPolicy);
    const modelOnlyInstance = config.supportsModelOnly ? options.modelOnly === true : false;
    const baseRouteKey = routeKey(id, accountId, controlInstance, workspace, executionRunId);
    const context = this._prepareRequestContext({
      binding, id, accountId, controlInstance, workspace, executionRunId, permissionPolicy,
      modelOnlyInstance, baseRouteKey,
      key: config.supportsModelOnly ? JSON.stringify([baseRouteKey, modelOnlyInstance]) : baseRouteKey,
    }, options);
    const { key } = context;
    if (config.supportsModelOnly && modelOnlyInstance
      && (controlInstance || workspace !== null || permissionPolicy.approvalPolicy !== "never"
        || permissionPolicy.sandbox !== "read-only")) {
      return Promise.reject(poolError("MODEL_ONLY_TOOLS_FORBIDDEN", "Model-only policy is invalid"));
    }
    const workspaceExecutionVersion = config.supportsWorkspaceExecution
      ? (require("./workspace-execution-tools").workspaceAutoExecution(options.executionContract) ? 1 : null)
      : undefined;
    const policyFingerprint = config.supportsWorkspaceExecution
      ? JSON.stringify([config.permissionFingerprint(permissionPolicy), workspaceExecutionVersion])
      : config.permissionFingerprint(permissionPolicy);
    if (this.blockedProfiles.has(id)) {
      return Promise.reject(poolError(...errors.cleanupIncomplete));
    }
    if (this.closing || this.stoppingProfiles.has(id)) {
      return Promise.reject(poolError(...errors.poolStopping));
    }
    const conflicting = [...this.entries.values()].find((entry) => (
      entry.runtimeProfileId === id && entry.runtimeAccountId !== accountId
    ));
    if (conflicting) {
      return Promise.reject(poolError("RUNTIME_ACCOUNT_BINDING_CONFLICT", errors.accountBindingConflict));
    }
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.retiring) return existing.retiring.then(() => this.get(binding, options));
      if (existing.policyFingerprint !== policyFingerprint) {
        return Promise.reject(poolError("RUNTIME_PERMISSION_POLICY_CONFLICT", errors.permissionPolicyConflict));
      }
      const conflictError = this._validateExistingEntry(existing, context);
      if (conflictError) return Promise.reject(conflictError);
      return reusePoolHost(this, existing, options, () => this.get(binding, options)).then((host) => {
        host.beginAcquire();
        return host;
      });
    }
    let hostLimit;
    try { hostLimit = poolHostLimit(this); } catch (error) { return Promise.reject(error); }
    if (this.entries.size >= hostLimit) {
      return retirePoolHost(this).then(() => this.get(binding, options));
    }
    let profileState;
    if (config.createProfileState) {
      let executableIdentity;
      try { executableIdentity = poolRuntimeIdentityKey(this, binding, options); } catch (error) { return Promise.reject(error); }
      profileState = this.profileStates.get(accountId);
      if (!profileState || profileState.runtimeExecutableIdentity !== executableIdentity) {
        profileState = config.createProfileState(executableIdentity);
        this.profileStates.set(accountId, profileState);
      }
    }
    let runtimeEnvironment;
    try {
      runtimeEnvironment = validateResolvedEnvironment(this.runtimeAccountResolver.resolve(
        binding,
        this.runtimeAccountLookup(accountId),
        { binaryPath: options.binaryPath ?? this.options.binaryPath ?? this.hostOptions.binaryPath },
      ), binding);
    } catch (error) {
      return Promise.reject(error);
    }
    const ledgerKey = routeKey(id, accountId, controlInstance, workspace, null);
    const ledgerSlot = poolLedgerSlot(this, ledgerKey);
    let extraHostOptions;
    try { extraHostOptions = this._buildExtraHostOptions(context, options); } catch (error) { return Promise.reject(error); }
    const hostOptions = { ...this.hostOptions };
    for (const optKey of config.forwardedHostOptionKeys) {
      hostOptions[optKey] = this.options[optKey] ?? this.hostOptions[optKey];
    }
    Object.assign(hostOptions, {
      runtimeProfileId: id,
      runtimeAccountId: accountId,
      runtimeBinding: binding,
      mcpExecutionRunId: executionRunId,
      ledgerSlot,
      runtimeEnvironment,
      permissionPolicy,
      controlInstance,
      workspace,
      ...(config.supportsWorkspaceExecution ? { workspaceExecutionVersion } : null),
      ...(config.supportsModelOnly ? { modelOnlyInstance } : null),
      ...(config.createProfileState ? { profileState } : null),
      ...extraHostOptions,
    });
    const host = this.hostFactory(hostOptions);
    const entry = {
      runtimeEnvironment, ledgerKey, ledgerSlot, host, key,
      runtimeProfileId: id, runtimeAccountId: accountId, policyFingerprint, promise: null,
    };
    this._augmentEntry(entry, context);
    trackPoolHost(entry, binding);
    entry.promise = Promise.resolve().then(async () => {
      await preparePoolHostIdentity(this, entry, binding, options);
      await host.initialize();
      host.assertRuntimeIdentityCurrent?.();
    }).then(() => {
      entry.capacity.ready = true;
      if (host.terminated && typeof host.terminated.then === "function") {
        Promise.resolve(host.terminated).then(
          () => { if (this.entries.get(key) === entry && !entry.retiring) this.entries.delete(key); },
          (error) => {
            if (this.entries.get(key) !== entry || entry.retiring) return;
            if ((config.checkErrorCleanupIncompleteOnTermination && error?.cleanupIncomplete)
              || host.cleanupIncomplete) {
              this.blockedProfiles.add(id);
            }
            this.entries.delete(key);
          },
        );
      }
      return host;
    }).catch(async (error) => {
      await cleanupFailedPoolHost(this, entry, id);
      throw error;
    });
    this.entries.set(key, entry);
    return entry.promise;
  }

  stop(runtimeProfileId) {
    const id = assertProfileId(runtimeProfileId, ...this._config.errors.profileInvalid);
    const existing = this.stopPromises.get(id);
    if (existing) return existing;
    const entries = [...this.entries.entries()].filter(([, entry]) => entry.runtimeProfileId === id);
    if (entries.length === 0 && !this._hasAdditionalProfileResources(id)) return Promise.resolve();
    for (const [key] of entries) this.entries.delete(key);
    this.stoppingProfiles.add(id);
    const stopping = this._stopEntries(entries.map(([, entry]) => entry), id).finally(() => {
      this.stopPromises.delete(id);
      this.stoppingProfiles.delete(id);
    });
    this.stopPromises.set(id, stopping);
    return stopping;
  }

  stopAll() {
    if (this.stopAllPromise) return this.stopAllPromise;
    this.closing = true;
    this._clearCachedStateOnStopAll();
    const entries = [...this.entries.entries()];
    this.entries.clear();
    const profileIds = new Set(entries.map(([, entry]) => entry.runtimeProfileId));
    for (const id of profileIds) this.stoppingProfiles.add(id);
    const entryList = entries.map(([, entry]) => entry);
    const [stopFailedCode, stopFailedMessage] = this._config.errors.poolStopFailed;
    const work = this._config.awaitInFlightStopsOnStopAll
      ? (async () => {
        const failures = [];
        try { await this._stopEntries(entryList, null); } catch (error) {
          failures.push(...(Array.isArray(error?.errors) ? error.errors : [error]));
        }
        const inFlight = await Promise.allSettled([...this.stopPromises.values()]);
        for (const result of inFlight) if (result.status === "rejected") failures.push(result.reason);
        if (failures.length > 0) {
          const aggregate = new AggregateError(failures, stopFailedMessage);
          aggregate.code = stopFailedCode;
          throw aggregate;
        }
      })()
      : this._stopEntries(entryList, null);
    this.stopAllPromise = work.finally(() => {
      for (const id of profileIds) this.stoppingProfiles.delete(id);
      this.closing = false;
      this.stopAllPromise = null;
    });
    return this.stopAllPromise;
  }

  async _stopEntries(entries, runtimeProfileId) {
    const { processCloseTimeout, poolStopFailed } = this._config.errors;
    const failures = [];
    const tasks = [];
    if (typeof this._releaseAdditionalResources === "function") {
      tasks.push(this._releaseAdditionalResources(runtimeProfileId, failures));
    }
    for (const entry of entries) {
      tasks.push((async () => {
        const [result] = await Promise.allSettled([
          Promise.resolve().then(() => entry.host.stop()),
          entry.promise,
        ]);
        if (result.status === "rejected") {
          if (entry.host.cleanupIncomplete
            || containsCleanupTimeout(result.reason, processCloseTimeout)) {
            this.blockedProfiles.add(entry.runtimeProfileId);
          }
          failures.push(result.reason);
        }
      })());
    }
    await Promise.all(tasks);
    if (failures.length > 0) {
      const aggregate = new AggregateError(failures, poolStopFailed[1]);
      aggregate.code = poolStopFailed[0];
      throw aggregate;
    }
  }
}

module.exports = {
  ManagedRuntimePool,
  assertProfileId,
  resolvePoolBinding,
  routeKey,
  containsCleanupTimeout,
  poolError,
};
