"use strict";

const { PiRuntimeHost } = require("./pi-runtime-host");
const {
  PI_RUNTIME,
  normalizePiPermissionPolicy,
  normalizePiWorkspace,
  piPermissionFingerprint,
} = require("./pi-runtime-paths");
const { NATIVE_PI_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const { ManagedRuntimePool, poolError } = require("./runtime-pool-base");

const PI_POOL_CONFIG = {
  runtime: PI_RUNTIME,
  nativeAccountId: NATIVE_PI_RUNTIME_ACCOUNT_ID,
  label: "Pi",
  defaultHostFactory: (hostOptions) => new PiRuntimeHost(hostOptions),
  normalizeWorkspace: normalizePiWorkspace,
  normalizePermissionPolicy: normalizePiPermissionPolicy,
  permissionFingerprint: piPermissionFingerprint,
  supportsModelOnly: false,
  supportsWorkspaceExecution: true,
  awaitInFlightStopsOnStopAll: false,
  checkErrorCleanupIncompleteOnTermination: true,
  createProfileState: (runtimeExecutableIdentity) => ({
    models: null, modelsExpiresAt: 0, auth: null, authExpiresAt: 0, runtimeExecutableIdentity,
  }),
  forwardedHostOptionKeys: [
    "paths", "binaryPath", "extensionPath", "fs", "spawnProcess", "parentEnv", "homedir",
    "requestTimeoutMs", "promptTimeoutMs", "acceptanceTimeoutMs", "shutdownGraceMs",
    "killGraceMs", "maxFrameBytes", "maxStreamBytes", "killProcessGroup", "now", "randomUUID",
    "onDiagnostic", "mcpGateIssuer",
  ],
  errors: {
    profileInvalid: ["PI_RUNTIME_PROFILE_INVALID", "Pi runtime profile id is invalid"],
    poolOptionsInvalid: "PI_POOL_OPTIONS_INVALID",
    cleanupIncomplete: ["PI_RUNTIME_CLEANUP_INCOMPLETE", "Pi cleanup is incomplete"],
    poolStopping: ["PI_POOL_STOPPING", "Pi pool is stopping"],
    accountBindingConflict: "Stop the Pi runtime before changing its RuntimeAccount",
    permissionPolicyConflict: "Stop the Pi runtime before changing its permission policy",
    processCloseTimeout: "PI_PROCESS_CLOSE_TIMEOUT",
    poolStopFailed: ["PI_RUNTIME_POOL_STOP_FAILED", "Pi runtime pool stop failed"],
  },
};

class PiRuntimePool extends ManagedRuntimePool {
  _prepareRequestContext(context, options) {
    context.hookScopeFingerprint = JSON.stringify(options.nativeHookScope ?? null);
    return context;
  }

  _validateExistingEntry(existing, context) {
    if (existing.hookScopeFingerprint !== context.hookScopeFingerprint) {
      return poolError("RUNTIME_HOOK_SCOPE_CONFLICT", "A native Hook scope is frozen for this Run");
    }
    return null;
  }

  _buildExtraHostOptions(_context, options) {
    return { nativeHookScope: options.nativeHookScope ?? null };
  }

  _augmentEntry(entry, context) {
    entry.hookScopeFingerprint = context.hookScopeFingerprint;
  }
}

PiRuntimePool.poolConfig = PI_POOL_CONFIG;

module.exports = { PiRuntimePool };
