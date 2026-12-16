"use strict";

const { assertRuntimeAdapter, runtimeBinding } = require("./runtime-adapter");
const { serviceError } = require("./security");

class PooledRuntimeHandle {
  #exposeRegisteredSecrets;

  constructor({ runtime, binding, host, capabilities, exposeRegisteredSecrets = false }) {
    this.#exposeRegisteredSecrets = exposeRegisteredSecrets === true;
    this.runtime = runtime;
    this.runtimeProfileId = binding.runtimeProfileId;
    this.runtimeAccountId = binding.runtimeAccountId;
    this.capabilities = capabilities;
    this.host = host;
    this.workspace = host.workspace;
    this.controlInstance = host.controlInstance === true;
  }

  get terminated() { return this.host.terminated; }
  get registeredSecrets() {
    if (!this.#exposeRegisteredSecrets) return [];
    return Array.isArray(this.host.registeredSecrets) ? [...this.host.registeredSecrets] : [];
  }

  subscribe(listener) { return this.host.subscribe(listener); }
  registerServerRequestHandler(method, handler) {
    return this.host.registerServerRequestHandler(method, handler);
  }
  sessionStart(input) { return this.host.sessionStart(input); }
  sessionResume(input) { return this.host.sessionResume(input); }
  sessionRead(input) { return this.host.sessionRead(input); }
  sessionList(input) { return this.host.sessionList(input); }
  sessionRename(input) { return this.host.sessionRename(input); }
  sessionArchive(input) { return this.host.sessionArchive(input); }
  sessionUnarchive(input) { return this.host.sessionUnarchive(input); }
  sessionDelete(input) { return this.host.sessionDelete(input); }
  turnStart(input) { return this.host.turnStart(input); }
  turnSteer(input) { return this.host.turnSteer(input); }
  turnInterrupt(input) { return this.host.turnInterrupt(input); }
  modelsList(input) { return this.host.modelsList(input); }
  commandsList(input) { return this.host.commandsList(input); }
  commandExecute(input) { return this.host.commandExecute(input); }
}

class PooledRuntimeAdapter {
  #runtime;
  #adapterName;

  constructor(options = {}, { runtime, adapterName, invalidPoolMessage }) {
    if (!options.runtimePool || typeof options.runtimePool.get !== "function"
      || typeof options.runtimePool.stop !== "function"
      || typeof options.runtimePool.stopAll !== "function") {
      throw serviceError("RUNTIME_ADAPTER_INVALID", invalidPoolMessage);
    }
    this.#runtime = runtime;
    this.#adapterName = adapterName;
    this.runtimePool = options.runtimePool;
    this.modelOnly = true;
    this.handles = new Map();
    assertRuntimeAdapter(this);
  }

  createHandle() {
    throw serviceError("RUNTIME_ADAPTER_INVALID", "Pooled runtime adapter must implement createHandle");
  }

  runtimeIdentityKey(value) {
    return this.runtimePool.runtimeIdentityKey?.(runtimeBinding(value)) ?? null;
  }

  async acquire(value, options = {}) {
    const binding = runtimeBinding(value);
    if (binding.runtime !== this.#runtime) {
      throw serviceError(
        "RUNTIME_UNSUPPORTED",
        `${this.#adapterName} adapter cannot run ${binding.runtime}`,
      );
    }
    const host = await this.runtimePool.get(binding, options);
    const existing = this.handles.get(host);
    if (existing) return existing.handle;
    const handle = Object.freeze(this.createHandle(binding, host));
    const entry = { host, handle };
    this.handles.set(host, entry);
    if (host.terminated && typeof host.terminated.then === "function") {
      Promise.resolve(host.terminated).then(
        () => { if (this.handles.get(host) === entry) this.handles.delete(host); },
        () => { if (this.handles.get(host) === entry) this.handles.delete(host); },
      );
    }
    return handle;
  }

  stop(value) {
    let id;
    if (typeof value === "string") id = value;
    else {
      const binding = runtimeBinding(value);
      if (binding.runtime !== this.#runtime) {
        throw serviceError(
          "RUNTIME_UNSUPPORTED",
          `${this.#adapterName} adapter cannot stop ${binding.runtime}`,
        );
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

module.exports = {
  PooledRuntimeHandle,
  PooledRuntimeAdapter,
};
