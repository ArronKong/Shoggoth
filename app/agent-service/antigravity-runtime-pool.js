"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { AntigravityAcpRuntimeHost } = require("./antigravity-acp-runtime-host");
const {
  ANTIGRAVITY_RUNTIME,
  antigravityPermissionFingerprint,
  normalizeAntigravityPermissionPolicy,
  normalizeAntigravityWorkspace,
} = require("./antigravity-runtime-paths");
const { NATIVE_ANTIGRAVITY_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const { runtimeAccountIntegrationRoot } = require("./runtime-account-resolver");
const { resolveAntigravityAcpServer } = require("./antigravity-acp-distribution");
const { AntigravityNativeToolResults } = require("./antigravity-native-tool-results");
const { ManagedRuntimePool, resolvePoolBinding } = require("./runtime-pool-base");

const ANTIGRAVITY_POOL_CONFIG = {
  runtime: ANTIGRAVITY_RUNTIME,
  nativeAccountId: NATIVE_ANTIGRAVITY_RUNTIME_ACCOUNT_ID,
  label: "Antigravity",
  defaultHostFactory: (hostOptions) => new AntigravityAcpRuntimeHost(hostOptions),
  normalizeWorkspace: normalizeAntigravityWorkspace,
  normalizePermissionPolicy: normalizeAntigravityPermissionPolicy,
  permissionFingerprint: antigravityPermissionFingerprint,
  supportsModelOnly: true,
  supportsWorkspaceExecution: true,
  awaitInFlightStopsOnStopAll: true,
  checkErrorCleanupIncompleteOnTermination: true,
  createProfileState: (runtimeExecutableIdentity) => ({
    authenticated: false, authCheckedAt: 0, models: null, modelsExpiresAt: 0, runtimeExecutableIdentity,
  }),
  forwardedHostOptionKeys: [
    "paths", "binaryPath", "fs", "spawnProcess", "parentEnv", "homedir", "platform",
    "securityExecFileSync", "initializeTimeoutMs", "requestTimeoutMs", "promptTimeoutMs",
    "acceptanceTimeoutMs", "shutdownGraceMs", "killGraceMs", "maxFrameBytes", "killProcessGroup",
    "processGroupExists", "verifyServer", "packageVersion", "now", "randomUUID", "onDiagnostic",
    "mcpGateIssuer",
  ],
  errors: {
    profileInvalid: ["ANTIGRAVITY_RUNTIME_PROFILE_INVALID", "Antigravity runtime profile id is invalid"],
    poolOptionsInvalid: "ANTIGRAVITY_POOL_OPTIONS_INVALID",
    cleanupIncomplete: ["ANTIGRAVITY_RUNTIME_CLEANUP_INCOMPLETE", "Antigravity cleanup is incomplete for this profile"],
    poolStopping: ["ANTIGRAVITY_POOL_STOPPING", "Antigravity pool is stopping"],
    accountBindingConflict: "Stop the Antigravity runtime before changing its RuntimeAccount",
    permissionPolicyConflict: "Stop the Antigravity runtime before changing its permission policy",
    processCloseTimeout: "ANTIGRAVITY_PROCESS_CLOSE_TIMEOUT",
    poolStopFailed: ["ANTIGRAVITY_RUNTIME_POOL_STOP_FAILED", "Antigravity runtime pool stop failed"],
  },
};

class AntigravityRuntimePool extends ManagedRuntimePool {
  hasFailedContextCheckpoint(value, sessionId) {
    try {
      const binding = resolvePoolBinding(value, ANTIGRAVITY_POOL_CONFIG);
      const paths = this.options.paths ?? this.hostOptions.paths;
      const fileSystem = this.options.fs ?? this.hostOptions.fs ?? fs;
      const server = resolveAntigravityAcpServer({ paths, fs: fileSystem });
      if (server.contracts?.nativeToolResults !== 1) return false;
      const home = path.join(runtimeAccountIntegrationRoot(paths, binding.runtime, binding.runtimeAccountId), "home");
      if (fileSystem.realpathSync(home) !== home) return false;
      return new AntigravityNativeToolResults({ home }).hasFailedContextCheckpoint(sessionId);
    } catch { return false; }
  }
}

AntigravityRuntimePool.poolConfig = ANTIGRAVITY_POOL_CONFIG;

module.exports = { AntigravityRuntimePool };
