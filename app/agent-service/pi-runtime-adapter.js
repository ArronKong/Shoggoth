"use strict";

const { runtimeCapabilities } = require("./runtime-adapter");
const { PI_RUNTIME } = require("./pi-runtime-paths");
const { PooledRuntimeAdapter, PooledRuntimeHandle } = require("./pooled-runtime-adapter");

const PI_CAPABILITIES = runtimeCapabilities({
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
  "account.login": false,
  "account.logout": false,
  events: true,
  serverRequests: true,
  "context.usage.estimated": true,
  "context.compact.native": true,
  "context.compact.auto": true,
  "model.generate.toolFree": true,
  "model.generate.settings": true,
  "model.resolve.toolFree": true,
  "model.resolve.explicit": true,
});

class PiRuntimeHandle extends PooledRuntimeHandle {
  constructor(binding, host, secretGateway) {
    super({
      runtime: PI_RUNTIME,
      binding,
      host,
      capabilities: PI_CAPABILITIES,
    });
    this.usesTurnSendGuard = true;
    this.secretGateway = secretGateway;
    this.secretRoutes = new Map();
    this.host.modelSecretEndpoints = new Map();
    Promise.resolve(host.terminated).then(() => this.closeSecretRoutes(), () => this.closeSecretRoutes());
  }

  nativeHookCapabilities() { return require("./pi-hook-contract").piNativeHookCapabilities(this.host); }
  authenticationState() { return this.host.authenticationState(); }
  generateModelOnly(input) { return this.host.generateModelOnly(input); }
  resolveModelOnly(input) { return this.host.resolveModelOnly(input); }
  closeSecretRoutes() { for (const route of this.secretRoutes.values()) route.close(); this.secretRoutes.clear(); this.host.modelSecretEndpoints.clear(); }
  async bindSecretScope(input, invoke) {
    if (!this.secretGateway || !input.modelSecretScope) return invoke();
    const route = await this.secretGateway.bindLocal({ scope: input.modelSecretScope });
    try {
      const response = await invoke(), id = response.session.id;
      this.secretRoutes.get(id)?.close(); this.secretRoutes.set(id, route);
      this.host.modelSecretEndpoints.set(id, route.baseUrl);
      return response;
    } catch (error) { route.close(); throw error; }
  }
  sessionStart(input) { return this.bindSecretScope(input, () => this.host.sessionStart(input)); }
  sessionResume(input) { return this.bindSecretScope(input, () => this.host.sessionResume(input)); }
}

class PiRuntimeAdapter extends PooledRuntimeAdapter {
  constructor(options = {}) {
    super(options, {
      runtime: PI_RUNTIME,
      adapterName: "Pi",
      invalidPoolMessage: "Pi adapter requires a PiRuntimePool",
    });
    this.secretGateway = options.secretGateway || null;
    this.chatInlineImages = true;
  }

  createHandle(binding, host) {
    return new PiRuntimeHandle(binding, host, this.secretGateway);
  }
}

module.exports = { PI_CAPABILITIES, PiRuntimeAdapter };
