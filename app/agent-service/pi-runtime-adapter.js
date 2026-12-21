"use strict";

const { assertRuntimeAdapter, runtimeBinding, runtimeCapabilities } = require("./runtime-adapter");
const { PI_RUNTIME } = require("./pi-runtime-paths");
const { serviceError } = require("./security");

const PI_CAPABILITIES = runtimeCapabilities({
  "session.start": true,
  "session.resume": true,
  "session.read": true,
  "session.read.scoped": true,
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

function adapterError(code, message) {
  return serviceError(code, message);
}

class PiRuntimeHandle {
  constructor(binding, host, secretGateway) {
    this.runtime = PI_RUNTIME;
    this.runtimeProfileId = binding.runtimeProfileId;
    this.runtimeAccountId = binding.runtimeAccountId;
    this.capabilities = PI_CAPABILITIES;
    this.usesTurnSendGuard = true;
    this.host = host;
    this.secretGateway = secretGateway;
    this.secretRoutes = new Map();
    this.host.modelSecretEndpoints = new Map();
    Promise.resolve(host.terminated).then(
      () => this.closeSecretRoutes(),
      () => this.closeSecretRoutes(),
    );
    this.workspace = host.workspace;
    this.controlInstance = host.controlInstance === true;
  }

  get terminated() {
    return this.host.terminated;
  }
  get registeredSecrets() {
    return [];
  }
  nativeHookCapabilities() {
    return require("./pi-hook-contract").piNativeHookCapabilities(this.host);
  }
  authenticationState() {
    return this.host.authenticationState();
  }
  generateModelOnly(input) {
    return this.host.generateModelOnly(input);
  }
  resolveModelOnly(input) {
    return this.host.resolveModelOnly(input);
  }
  subscribe(listener) {
    return this.host.subscribe(listener);
  }
  registerServerRequestHandler(method, handler) {
    return this.host.registerServerRequestHandler(method, handler);
  }
  closeSecretRoutes() {
    for (const route of this.secretRoutes.values()) route.close();
    this.secretRoutes.clear();
    this.host.modelSecretEndpoints.clear();
  }
  async bindSecretScope(input, invoke) {
    if (!this.secretGateway || !input.modelSecretScope) return invoke();
    const route = await this.secretGateway.bindLocal({ scope: input.modelSecretScope });
    try {
      const response = await invoke(),
        id = response.session.id;
      this.secretRoutes.get(id)?.close();
      this.secretRoutes.set(id, route);
      this.host.modelSecretEndpoints.set(id, route.baseUrl);
      return response;
    } catch (error) {
      route.close();
      throw error;
    }
  }
  sessionStart(input) {
    return this.bindSecretScope(input, () => this.host.sessionStart(input));
  }
  sessionResume(input) {
    return this.bindSecretScope(input, () => this.host.sessionResume(input));
  }
  sessionRead(input) {
    return this.host.sessionRead(input);
  }
  sessionList(input) {
    return this.host.sessionList(input);
  }
  sessionRename(input) {
    return this.host.sessionRename(input);
  }
  sessionArchive(input) {
    return this.host.sessionArchive(input);
  }
  sessionUnarchive(input) {
    return this.host.sessionUnarchive(input);
  }
  sessionDelete(input) {
    return this.host.sessionDelete(input);
  }
  turnStart(input) {
    return this.host.turnStart(input);
  }
  turnSteer(input) {
    return this.host.turnSteer(input);
  }
  turnInterrupt(input) {
    return this.host.turnInterrupt(input);
  }
  modelsList(input) {
    return this.host.modelsList(input);
  }
  commandsList(input) {
    return this.host.commandsList(input);
  }
  commandExecute(input) {
    return this.host.commandExecute(input);
  }
}

class PiRuntimeAdapter {
  constructor(options = {}) {
    if (
      !options.runtimePool ||
      typeof options.runtimePool.get !== "function" ||
      typeof options.runtimePool.stop !== "function" ||
      typeof options.runtimePool.stopAll !== "function"
    ) {
      throw adapterError("RUNTIME_ADAPTER_INVALID", "Pi adapter requires a PiRuntimePool");
    }
    this.runtimePool = options.runtimePool;
    this.secretGateway = options.secretGateway || null;
    this.modelOnly = true;
    this.chatInlineImages = true;
    this.handles = new Map();
    assertRuntimeAdapter(this);
  }

  runtimeIdentityKey(value) {
    return this.runtimePool.runtimeIdentityKey?.(runtimeBinding(value)) ?? null;
  }

  async acquire(value, options = {}) {
    const binding = runtimeBinding(value);
    if (binding.runtime !== PI_RUNTIME) {
      throw adapterError("RUNTIME_UNSUPPORTED", `Pi adapter cannot run ${binding.runtime}`);
    }
    const host = await this.runtimePool.get(binding, options);
    const existing = this.handles.get(host);
    if (existing) return existing.handle;
    const handle = Object.freeze(new PiRuntimeHandle(binding, host, this.secretGateway));
    const entry = { host, handle };
    this.handles.set(host, entry);
    if (host.terminated && typeof host.terminated.then === "function") {
      Promise.resolve(host.terminated).then(
        () => {
          if (this.handles.get(host) === entry) this.handles.delete(host);
        },
        () => {
          if (this.handles.get(host) === entry) this.handles.delete(host);
        },
      );
    }
    return handle;
  }

  stop(value) {
    let id;
    if (typeof value === "string") id = value;
    else {
      const binding = runtimeBinding(value);
      if (binding.runtime !== PI_RUNTIME) {
        throw adapterError("RUNTIME_UNSUPPORTED", `Pi adapter cannot stop ${binding.runtime}`);
      }
      id = binding.runtimeProfileId;
    }
    for (const [host, entry] of this.handles) {
      if (entry.handle.runtimeProfileId === id) this.handles.delete(host);
    }
    return this.runtimePool.stop(id);
  }

  stopAll() {
    this.handles.clear();
    return this.runtimePool.stopAll();
  }
}

module.exports = { PI_CAPABILITIES, PiRuntimeAdapter };
