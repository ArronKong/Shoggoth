"use strict";

const { runtimeCapabilities } = require("./runtime-adapter");
const { DEEPSEEK_HARNESS_RUNTIME } = require("./deepseek-harness-runtime-paths");
const { PooledRuntimeAdapter, PooledRuntimeHandle } = require("./pooled-runtime-adapter");

const DEEPSEEK_HARNESS_CAPABILITIES = runtimeCapabilities({
  "session.start": true,
  "session.resume": true,
  "session.read": true, "session.read.scoped": true,
  "session.list": true,
  "session.rename": true,
  "session.archive": true,
  "session.unarchive": true,
  "session.delete": true,
  "turn.start": true,
  "turn.steer": true,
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
  "context.usage.estimated": true,
  "context.compact.native": true,
  "model.generate.toolFree": true,
  "model.generate.settings": true,
  "model.resolve.toolFree": true,
  "model.resolve.explicit": true,
});

class DeepSeekHarnessRuntimeHandle extends PooledRuntimeHandle {
  constructor(binding, host) {
    super({
      runtime: DEEPSEEK_HARNESS_RUNTIME,
      binding,
      host,
      capabilities: DEEPSEEK_HARNESS_CAPABILITIES,
      exposeRegisteredSecrets: true,
    });
    this.usesTurnSendGuard = true;
  }

  authenticationState(input) { return this.host.authenticationState(input); }
  accountQuotaRead() { return this.host.accountQuotaRead(); }
  generateModelOnly(input) { return this.host.generateModelOnly(input); }
  resolveModelOnly(input) { return this.host.resolveModelOnly(input); }
}

class DeepSeekHarnessRuntimeAdapter extends PooledRuntimeAdapter {
  constructor(options = {}) {
    super(options, {
      runtime: DEEPSEEK_HARNESS_RUNTIME,
      adapterName: "DeepSeek",
      invalidPoolMessage: "DeepSeek adapter requires a DeepSeekHarnessRuntimePool",
    });
  }

  createHandle(binding, host) {
    return new DeepSeekHarnessRuntimeHandle(binding, host);
  }
}

module.exports = { DEEPSEEK_HARNESS_CAPABILITIES, DeepSeekHarnessRuntimeAdapter };
