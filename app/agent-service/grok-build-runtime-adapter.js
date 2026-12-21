"use strict";

const { runtimeCapabilities } = require("./runtime-adapter");
const { GROK_BUILD_RUNTIME } = require("./grok-build-runtime-paths");
const { PooledRuntimeAdapter, PooledRuntimeHandle } = require("./pooled-runtime-adapter");

const GROK_BUILD_CAPABILITIES = runtimeCapabilities({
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
  "account.quota.read": true,
  "account.login": false,
  "account.logout": false,
  events: true,
  serverRequests: true,
  "context.usage.exact": true,
  "context.usage.estimated": true,
  "context.compact.native": true,
  "context.compact.auto": true,
});

class GrokBuildRuntimeHandle extends PooledRuntimeHandle {
  constructor(binding, host) {
    super({
      runtime: GROK_BUILD_RUNTIME,
      binding,
      host,
      capabilities: runtimeCapabilities({
        ...GROK_BUILD_CAPABILITIES,
        "model.generate.toolFree": host.modelOnlyInstance === true,
      }),
      exposeRegisteredSecrets: true,
    });
    this.modelOnlyStopsHost = host.modelOnlyInstance === true;
  }

  authenticationState(input) { return this.host.authenticationState(input); }
  accountQuotaRead() { return this.host.accountQuotaRead(); }
  generateModelOnly(input) { return require("./acp-model-only").generateAcpModelOnly(this.host, input); }
}

class GrokBuildRuntimeAdapter extends PooledRuntimeAdapter {
  constructor(options = {}) {
    super(options, {
      runtime: GROK_BUILD_RUNTIME,
      adapterName: "Grok Build",
      invalidPoolMessage: "Grok Build adapter requires a GrokBuildRuntimePool",
    });
    this.modelOnlyPurposes = Object.freeze(["memory_review", "memory_dreaming", "condition_watch_review", "conversation_compaction", "dashboard_design"]);
  }

  createHandle(binding, host) {
    return new GrokBuildRuntimeHandle(binding, host);
  }
}

module.exports = {
  GROK_BUILD_CAPABILITIES,
  GrokBuildRuntimeAdapter,
};
