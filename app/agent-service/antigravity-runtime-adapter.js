"use strict";

const { runtimeCapabilities } = require("./runtime-adapter");
const { ANTIGRAVITY_RUNTIME } = require("./antigravity-runtime-paths");
const { PooledRuntimeAdapter, PooledRuntimeHandle } = require("./pooled-runtime-adapter");

// Session ids minted by the retired agy CLI transport. The official ACP server
// cannot continue them; the conversation moves to a fresh native session.
const RETIRED_SESSION_PREFIX = "antigravity-session-";

const ANTIGRAVITY_CAPABILITIES = runtimeCapabilities({
  "session.start": true,
  "session.resume": true,
  "session.read": true, "session.read.scoped": true,
  "session.list": true,
  "session.rename": true,
  "session.archive": true,
  "session.unarchive": true,
  "session.delete": false,
  "turn.start": true,
  "turn.steer": false,
  "turn.interrupt": true,
  "models.list": true,
  "commands.list": true,
  "commands.execute": true,
  "account.read": false,
  "account.login": false,
  "account.logout": false,
  "context.usage.exact": true,
  events: true,
  serverRequests: false,
});

class AntigravityRuntimeHandle extends PooledRuntimeHandle {
  constructor(binding, host) {
    super({
      runtime: ANTIGRAVITY_RUNTIME,
      binding,
      host,
      capabilities: runtimeCapabilities({
        ...ANTIGRAVITY_CAPABILITIES,
        serverRequests: host.nativeApprovalsAvailable === true,
        "model.generate.toolFree": host.modelOnlyInstance === true,
      }),
    });
    this.modelOnlyStopsHost = host.modelOnlyInstance === true;
  }

  authenticationState(options) { return this.host.authenticationState(options); }
  generateModelOnly(input) { return require("./acp-model-only").generateAcpModelOnly(this.host, input); }
}

class AntigravityRuntimeAdapter extends PooledRuntimeAdapter {
  constructor(options = {}) {
    super(options, {
      runtime: ANTIGRAVITY_RUNTIME,
      adapterName: "Antigravity",
      invalidPoolMessage: "Antigravity adapter requires an AntigravityRuntimePool",
    });
    this.modelOnlyPurposes = Object.freeze(["memory_review", "memory_dreaming", "condition_watch_review", "conversation_compaction", "dashboard_design"]);
  }

  createHandle(binding, host) {
    return new AntigravityRuntimeHandle(binding, host);
  }

  isRetiredSessionId(sessionId) {
    return typeof sessionId === "string" && sessionId.startsWith(RETIRED_SESSION_PREFIX);
  }

  hasFailedContextCheckpoint(binding, sessionId) {
    return this.runtimePool.hasFailedContextCheckpoint?.(binding, sessionId) === true;
  }
}

module.exports = {
  ANTIGRAVITY_CAPABILITIES,
  AntigravityRuntimeAdapter,
};
