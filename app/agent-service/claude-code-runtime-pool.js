"use strict";

const { ClaudeCodeRuntimeHost } = require("./claude-code-runtime-host");
const { ClaudeCodeLiveSessions } = require("./claude-code-live-sessions");
const {
  CLAUDE_CODE_RUNTIME,
  claudeCodePermissionFingerprint,
  normalizeClaudeCodePermissionPolicy,
  normalizeClaudeCodeWorkspace,
} = require("./claude-code-runtime-paths");
const { NATIVE_CLAUDE_CODE_RUNTIME_ACCOUNT_ID } = require("./runtime-account");
const { ManagedRuntimePool, poolError } = require("./runtime-pool-base");

const CLAUDE_CODE_POOL_CONFIG = {
  runtime: CLAUDE_CODE_RUNTIME,
  nativeAccountId: NATIVE_CLAUDE_CODE_RUNTIME_ACCOUNT_ID,
  label: "Claude Code",
  defaultHostFactory: (hostOptions) => new ClaudeCodeRuntimeHost(hostOptions),
  normalizeWorkspace: normalizeClaudeCodeWorkspace,
  normalizePermissionPolicy: normalizeClaudeCodePermissionPolicy,
  permissionFingerprint: claudeCodePermissionFingerprint,
  supportsModelOnly: false,
  supportsWorkspaceExecution: false,
  awaitInFlightStopsOnStopAll: true,
  checkErrorCleanupIncompleteOnTermination: false,
  createProfileState: (runtimeExecutableIdentity) => ({
    runtimeExecutableIdentity, authenticated: false, credentialPresent: false,
    authCheckedAt: 0, models: null, modelsExpiresAt: 0,
  }),
  forwardedHostOptionKeys: [
    "paths", "binaryPath", "fs", "spawnProcess", "parentEnv", "homedir", "requestTimeoutMs",
    "serverRequestTimeoutMs", "acceptanceTimeoutMs", "shutdownGraceMs", "killGraceMs",
    "killProcessGroup", "now", "randomUUID", "onDiagnostic", "mcpGateIssuer", "sdk",
  ],
  errors: {
    profileInvalid: ["CLAUDE_CODE_RUNTIME_PROFILE_INVALID", "Claude Code runtime profile id is invalid"],
    poolOptionsInvalid: "CLAUDE_CODE_POOL_OPTIONS_INVALID",
    cleanupIncomplete: ["CLAUDE_CODE_RUNTIME_CLEANUP_INCOMPLETE", "Claude Code cleanup is incomplete for this profile"],
    poolStopping: ["CLAUDE_CODE_POOL_STOPPING", "Claude Code pool is stopping"],
    accountBindingConflict: "Stop the Claude Code runtime before changing its RuntimeAccount",
    permissionPolicyConflict: "Stop the Claude Code runtime before changing its permission policy",
    processCloseTimeout: "CLAUDE_CODE_PROCESS_CLOSE_TIMEOUT",
    poolStopFailed: ["CLAUDE_CODE_RUNTIME_POOL_STOP_FAILED", "Claude Code runtime pool stop failed"],
  },
};

class ClaudeCodeRuntimePool extends ManagedRuntimePool {
  constructor(options = {}) {
    super(options);
    // Execution Hosts are per WorkRun; resident session processes outlive them.
    this.liveSessions = options.liveSessions || new ClaudeCodeLiveSessions({
      idleMs: options.liveIdleMs ?? this.hostOptions.liveIdleMs,
    });
  }

  _buildExtraHostOptions() {
    return { liveSessions: this.liveSessions };
  }

  _hasAdditionalProfileResources(runtimeProfileId) {
    return [...this.liveSessions.entries.values()].some((live) => live.runtimeProfileId === runtimeProfileId);
  }

  // runtimeProfileId null stops every resident session process.
  async _releaseAdditionalResources(runtimeProfileId, failures) {
    // Active turns are interrupted by their Host's stop; idle resident
    // processes are released here.
    const incomplete = runtimeProfileId === null
      ? await this.liveSessions.closeAll()
      : await this.liveSessions.closeProfile(runtimeProfileId);
    for (const live of incomplete) {
      this.blockedProfiles.add(live.runtimeProfileId);
      const error = poolError("CLAUDE_CODE_PROCESS_CLOSE_TIMEOUT", "Claude Code process did not terminate");
      error.cleanupIncomplete = true;
      failures.push(error);
    }
  }
}

ClaudeCodeRuntimePool.poolConfig = CLAUDE_CODE_POOL_CONFIG;

module.exports = { ClaudeCodeRuntimePool };
