"use strict";

const { runtimeCapabilities } = require("./runtime-adapter");
const { CLAUDE_CODE_RUNTIME } = require("./claude-code-runtime-paths");
const { PooledRuntimeAdapter, PooledRuntimeHandle } = require("./pooled-runtime-adapter");

const CLAUDE_CODE_CAPABILITIES = runtimeCapabilities({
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

class ClaudeCodeRuntimeHandle extends PooledRuntimeHandle {
  constructor(binding, host) {
    super({
      runtime: CLAUDE_CODE_RUNTIME,
      binding,
      host,
      capabilities: CLAUDE_CODE_CAPABILITIES,
      exposeRegisteredSecrets: true,
    });
  }

  authenticationState() { return this.host.authenticationState(); }
  accountQuotaRead() { return this.host.accountQuotaRead(); }
  generateModelOnly(input) { return this.host.generateModelOnly(input); }
  resolveModelOnly(input) { return this.host.resolveModelOnly(input); }
}

class ClaudeCodeRuntimeAdapter extends PooledRuntimeAdapter {
  constructor(options = {}) {
    super(options, {
      runtime: CLAUDE_CODE_RUNTIME,
      adapterName: "Claude Code",
      invalidPoolMessage: "Claude Code adapter requires a ClaudeCodeRuntimePool",
    });
    this.chatInlineImages = true;
  }

  createHandle(binding, host) {
    return new ClaudeCodeRuntimeHandle(binding, host);
  }
}

module.exports = {
  CLAUDE_CODE_CAPABILITIES,
  ClaudeCodeRuntimeAdapter,
};
