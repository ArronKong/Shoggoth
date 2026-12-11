"use strict";

const { DeepSeekHarnessRuntimeHost } = require("./deepseek-harness-runtime-host");
const {
  DEEPSEEK_HARNESS_RUNTIME,
  deepSeekHarnessPermissionFingerprint,
  normalizeDeepSeekHarnessPermissionPolicy,
  normalizeDeepSeekHarnessWorkspace,
} = require("./deepseek-harness-runtime-paths");
const { NATIVE_DEEPSEEK_HARNESS_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const { ManagedRuntimePool } = require("./runtime-pool-base");

const DEEPSEEK_HARNESS_POOL_CONFIG = {
  runtime: DEEPSEEK_HARNESS_RUNTIME,
  nativeAccountId: NATIVE_DEEPSEEK_HARNESS_RUNTIME_ACCOUNT_ID,
  label: "DeepSeek",
  defaultHostFactory: (hostOptions) => new DeepSeekHarnessRuntimeHost(hostOptions),
  normalizeWorkspace: normalizeDeepSeekHarnessWorkspace,
  normalizePermissionPolicy: normalizeDeepSeekHarnessPermissionPolicy,
  permissionFingerprint: deepSeekHarnessPermissionFingerprint,
  // Background memory/learning text is tool-free: like Antigravity and Grok,
  // its host gets no product MCP server and its own pool key.
  supportsModelOnly: true,
  supportsWorkspaceExecution: true,
  awaitInFlightStopsOnStopAll: false,
  checkErrorCleanupIncompleteOnTermination: true,
  createProfileState: (runtimeExecutableIdentity) => ({
    models: null, modelsExpiresAt: 0, auth: null, authExpiresAt: 0, runtimeExecutableIdentity,
  }),
  forwardedHostOptionKeys: [
    "paths", "binaryPath", "bridgePath", "secretGateway", "fs", "spawnProcess", "parentEnv",
    "homedir", "requestTimeoutMs", "serverRequestTimeoutMs", "startupTimeoutMs",
    "shutdownGraceMs", "killGraceMs", "maxFrameBytes", "maxStreamBytes", "killProcessGroup",
    "now", "randomUUID", "onDiagnostic", "mcpGateIssuer",
  ],
  errors: {
    profileInvalid: ["DEEPSEEK_HARNESS_RUNTIME_PROFILE_INVALID", "DeepSeek runtime profile id is invalid"],
    poolOptionsInvalid: "DEEPSEEK_HARNESS_POOL_OPTIONS_INVALID",
    cleanupIncomplete: ["DEEPSEEK_HARNESS_RUNTIME_CLEANUP_INCOMPLETE", "DeepSeek cleanup is incomplete"],
    poolStopping: ["DEEPSEEK_HARNESS_POOL_STOPPING", "DeepSeek pool is stopping"],
    accountBindingConflict: "Stop the DeepSeek runtime before changing its RuntimeAccount",
    permissionPolicyConflict: "Stop DeepSeek before changing its permission policy",
    processCloseTimeout: "DEEPSEEK_HARNESS_PROCESS_CLOSE_TIMEOUT",
    poolStopFailed: ["DEEPSEEK_HARNESS_RUNTIME_POOL_STOP_FAILED", "DeepSeek runtime pool stop failed"],
  },
};

class DeepSeekHarnessRuntimePool extends ManagedRuntimePool {}

DeepSeekHarnessRuntimePool.poolConfig = DEEPSEEK_HARNESS_POOL_CONFIG;

module.exports = { DeepSeekHarnessRuntimePool };
