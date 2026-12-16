"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createManagedHermesHostSupervisor } = require("./managed-hermes-host-supervisor");
const { _protocol: p } = require("./managed-hermes-host-client");
const pins = require("./managed-hermes-runtime-pins.json");
const { prepareManagedHermesProductInput } = require("./managed-hermes-product-inputs");
const { runManagedHostWorker } = require("./managed-host-worker-runner");

const failure = (code) => Object.assign(new Error(code), { code });
const inside = (root, value) => value === root || value.startsWith(root + path.sep);

let configuration = null;
let normalizedInput = null;

function preserveConfiguration(runtime) {
  const file = path.join(runtime.supervisor.getStatus().dataRoot, "config.yaml");
  if (fs.existsSync(file)) {
    const current = runtime.readOwnedConfig(file);
    configuration = p.clone(
      Object.fromEntries(
        ["model", "auxiliary"].filter((key) => Object.hasOwn(current, key)).map((key) => [key, current[key]])
      )
    );
  }
}

function snapshot({ supervisor }) {
  const status = supervisor.getStatus();
  const usable =
    status.ownership === "managed" &&
    status.state === "running" &&
    status.selectionSupported === true;
  return {
    status,
    endpoint: usable ? supervisor.getEndpoint() : null,
    execution: usable ? supervisor.getExecution() : null,
    observedAt: Date.now(),
  };
}

async function observe({ supervisor, getActive }) {
  return supervisor.observe({
    operationId: "observe-" + crypto.randomUUID(),
    timeoutMs: 10000,
    signal: getActive()?.abort.signal,
  });
}

async function sourceArgs(runtime) {
  const { init, hostState, sourceRoot, assertOperation, send, getActive } = runtime;
  assertOperation();
  if (init.inputMode === "original" && !normalizedInput) {
    const inputStateDir = path.join(
      path.dirname(path.resolve(init.stateDir)),
      path.basename(init.stateDir) + ".hermes-normalized-inputs"
    );
    if (
      inside(sourceRoot, inputStateDir) ||
      inside(inputStateDir, sourceRoot) ||
      inside(path.resolve(init.stateDir), inputStateDir) ||
      inside(inputStateDir, path.resolve(init.stateDir)) ||
      inside(hostState, inputStateDir) ||
      inside(inputStateDir, hostState)
    ) {
      throw failure("MANAGED_WORKER_SOURCE_STATE_OVERLAP");
    }
    normalizedInput = await prepareManagedHermesProductInput({
      sourceRoot,
      inputStateDir,
      resourcesRoot: init.resourcesRoot,
      architecture: init.architecture,
      assertCurrent: assertOperation,
      signal: getActive().abort.signal,
      onProgress: (state) => send({ type: "progress", state: "normalize_" + state }),
    });
    assertOperation();
  }
  const input = normalizedInput || init;
  return {
    backendId: "hermes",
    sourceRoot: input.sourceRoot,
    interpreterPath: input.interpreterPath,
    architecture: input.architecture,
  };
}

async function execute(command, args, runtime) {
  const { init, supervisor, manager, assertOperation, getActive } = runtime;
  assertOperation();
  const active = getActive();
  switch (command) {
    case "inspectSource":
      return manager.inspectSource(await sourceArgs(runtime));
    case "normalizeInput":
      return {
        ...(await sourceArgs(runtime)),
        inputMode: init.inputMode,
        inputTreeSha256: normalizedInput?.inputTreeSha256 || null,
        reused: normalizedInput?.reused || false,
      };
    case "prepareCandidate":
      return manager.prepareCandidate(await sourceArgs(runtime));
    case "getCandidate":
      return manager.getCandidate("hermes");
    case "getActive":
      return manager.getActive("hermes");
    case "activateCandidate":
      preserveConfiguration(runtime);
      return manager.activateCandidate({ backendId: "hermes", ...args });
    case "observe":
      return observe(runtime);
    case "recover":
      return {
        status: await observe(runtime),
        active: manager.getActive("hermes"),
        adoptionSupported: false,
      };
    case "stopOwned": {
      const timeoutMs = Math.min(args.timeoutMs, active.deadlineAt - Date.now());
      if (timeoutMs <= 0) throw failure("MANAGED_WORKER_OPERATION_RETIRED");
      return supervisor.stopOwned({
        operationId: args.operationId,
        timeoutMs,
        signal: active.abort.signal,
      });
    }
    case "request": {
      if (args.method.startsWith("runtime.managed.")) {
        return supervisor.manage(args.method.slice("runtime.managed.".length), {
          operationId: args.params.operationId,
          timeoutMs: Math.min(args.timeoutMs, active.deadlineAt - Date.now()),
          signal: active.abort.signal,
        });
      }
      return supervisor.request(args.method, args.params, {
        timeoutMs: Math.min(args.timeoutMs, active.deadlineAt - Date.now()),
        signal: active.abort.signal,
      });
    }
    default:
      throw failure("MANAGED_WORKER_COMMAND_INVALID");
  }
}

runManagedHostWorker({
  protocol: p,
  pins,
  initKeys: [
    "stateDir",
    "supervisorStateDir",
    "resourcesRoot",
    "adapterResourcesRoot",
    "sourceRoot",
    "interpreterPath",
    "architecture",
    "hermesConfiguration",
    "inputMode",
    "serviceUserDataRoot",
  ],
  parseConfig: (raw) => require("js-yaml").load(raw),
  createSupervisor({ init, hostState }) {
    configuration = p.clone(init.hermesConfiguration);
    return createManagedHermesHostSupervisor({
      stateDir: hostState,
      adapterResourcesRoot: init.adapterResourcesRoot,
      getHermesConfiguration: () => configuration,
      serviceUserDataRoot: init.serviceUserDataRoot,
    });
  },
  snapshot,
  observe,
  execute,
  onClose({ enqueue, supervisor }) {
    enqueue(() =>
      supervisor.stopOwned({ operationId: "private-port-disconnected", timeoutMs: 60000 })
    );
  },
});
