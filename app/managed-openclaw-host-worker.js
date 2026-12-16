"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createManagedOpenClawHostSupervisor } = require("./managed-openclaw-host-supervisor");
const { _protocol: p } = require("./managed-openclaw-host-client");
const pins = require("./managed-openclaw-runtime-pins.json");
const { runManagedHostWorker } = require("./managed-host-worker-runner");

const failure = (code) => Object.assign(new Error(code), { code });

let modelOperation = null;
let configuration = null;
let observed = null;
let ownedPause = null;

function preserveConfiguration(runtime) {
  const file = path.join(runtime.supervisor.getStatus().dataRoot, "openclaw.json");
  if (fs.existsSync(file)) {
    const current = runtime.readOwnedConfig(file);
    configuration = p.clone(
      Object.fromEntries(
        ["models", "agents", "tools"].filter((key) => Object.hasOwn(current, key)).map((key) => [key, current[key]])
      )
    );
  }
}

function sameOwnedIdentity(a, b) {
  return a && b && a.pid === b.pid && a.startIdentity === b.startIdentity && a.nonce === b.nonce;
}

function snapshot({ supervisor }) {
  const base = supervisor.getStatus();
  let status = { ...base, operationId: null };
  if (
    observed &&
    base.identity &&
    observed.pid === base.identity.pid &&
    observed.nonce === base.identity.nonce &&
    !(base.state === "paused" && observed.paused !== true)
  ) {
    status = {
      ...status,
      state: observed.paused ? "paused" : base.state,
      generation: observed.generation,
      selectionSupported: observed.selectionSupported,
      adapterGeneration: observed.adapterGeneration,
      adapterInstanceId: observed.adapterInstanceId,
      counts: observed.snapshot.counts,
      operationId: observed.operationId,
    };
  }
  if (base.state === "paused" && modelOperation) status.operationId = modelOperation;
  if (
    base.state === "paused" &&
    !modelOperation &&
    ownedPause &&
    sameOwnedIdentity(ownedPause.identity, base.identity)
  ) {
    status.operationId = ownedPause.operationId;
  }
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

function proofMatches(supervisor, value) {
  const status = supervisor.getStatus();
  return (
    p.plain(value) &&
    value.version === 1 &&
    value.protocol === "openclaw-managed-v1" &&
    value.backendId === "openclaw" &&
    value.pid === status.identity?.pid &&
    value.nonce === status.identity?.nonce &&
    value.dataRoot === status.dataRoot &&
    value.runtimeRoot === status.runtimeRoot &&
    value.runtimeTreeSha256 === pins.hosts.openclaw.outputTreeSha256 &&
    value.generation === status.generation &&
    typeof value.paused === "boolean" &&
    p.plain(value.snapshot) &&
    p.plain(value.snapshot.counts)
  );
}

async function coreRequest(runtime, method, args, timeoutMs, signal) {
  const { supervisor, readOwnedConfig, getActive } = runtime;
  const status = supervisor.getStatus();
  if (!supervisor.getEndpoint()) throw failure("MANAGED_HOST_ENDPOINT_UNVERIFIED");
  const desc = readOwnedConfig(path.join(status.dataRoot, "managed-control.json"));
  const deadlineAt = Math.min(getActive()?.deadlineAt || Date.now() + timeoutMs, Date.now() + timeoutMs);
  const result = await supervisor.request(
    method,
    {
      version: 1,
      controlToken: desc.controlToken,
      nonce: status.identity.nonce,
      operationId: args.operationId,
      deadlineAt,
      generation: status.generation,
    },
    { timeoutMs, signal }
  );
  if (!proofMatches(supervisor, result)) throw failure("MANAGED_WORKER_HOST_PROOF_INVALID");
  observed = result;
  return result;
}

async function observe(runtime) {
  const { supervisor, getActive } = runtime;
  const context = {
    backendId: "openclaw",
    operationId: `observe-${crypto.randomUUID()}`,
    deadlineAt: Date.now() + 10000,
    signal: getActive()?.abort.signal || new AbortController().signal,
    assertCurrent() {},
  };
  await supervisor.controller.inspectWriter(context);
  if (supervisor.getEndpoint()) {
    await coreRequest(
      runtime,
      "gateway.shoggoth.managed.status",
      { operationId: context.operationId },
      9000,
      context.signal
    );
  }
  return snapshot(runtime).status;
}

const sourceArgs = (init) => ({
  backendId: "openclaw",
  sourceRoot: init.sourceRoot,
  interpreterPath: init.interpreterPath,
  architecture: init.architecture,
});

async function execute(command, args, runtime) {
  const { init, supervisor, manager, assertOperation, getActive } = runtime;
  assertOperation();
  const active = getActive();
  switch (command) {
    case "inspectSource":
      return manager.inspectSource(sourceArgs(init));
    case "prepareCandidate":
      return manager.prepareCandidate(sourceArgs(init));
    case "getCandidate":
      return manager.getCandidate("openclaw");
    case "getActive":
      return manager.getActive("openclaw");
    case "activateCandidate":
      if (modelOperation) throw failure("MANAGED_MODEL_UNAVAILABLE");
      preserveConfiguration(runtime);
      observed = null;
      ownedPause = null;
      return manager.activateCandidate({ backendId: "openclaw", ...args });
    case "observe":
      return observe(runtime);
    case "recover":
      return {
        status: await observe(runtime),
        active: manager.getActive("openclaw"),
        adoptionSupported: false,
      };
    case "stopOwned": {
      const status = supervisor.getStatus();
      const retainedPause =
        observed?.paused === true &&
        proofMatches(supervisor, observed) &&
        observed.pid === status.identity?.pid &&
        observed.nonce === status.identity?.nonce;
      const operationId = retainedPause
        ? observed.operationId
        : status.state === "paused" && sameOwnedIdentity(ownedPause?.identity, status.identity)
          ? ownedPause.operationId
          : args.operationId;
      const timeoutMs = Math.min(args.timeoutMs, active.deadlineAt - Date.now());
      if (timeoutMs <= 0) throw failure("MANAGED_WORKER_OPERATION_RETIRED");
      try {
        const result = await supervisor.stopOwned({ operationId, timeoutMs });
        observed = null;
        ownedPause = null;
        modelOperation = null;
        return result;
      } catch (error) {
        const after = supervisor.getStatus();
        // The supervisor changes state to paused only after authenticated pause
        // proof. Retain that exact captured owner's operation for an explicit
        // cleanup retry, without inventing adoption from persisted descriptors.
        if (after.state === "paused" && sameOwnedIdentity(status.identity, after.identity)) {
          ownedPause = { operationId, identity: { ...after.identity } };
        }
        throw error;
      }
    }
    case "modelSupported": {
      const context = {
        operationId: `model-support-${crypto.randomUUID()}`,
        deadlineAt: active.deadlineAt,
        signal: active.abort.signal,
        assertCurrent: assertOperation,
      };
      return supervisor.modelController.isSupported(context);
    }
    case "modelAcquire": {
      observed = null;
      const context = {
        operationId: args.operationId,
        deadlineAt: active.deadlineAt,
        signal: active.abort.signal,
        assertCurrent: assertOperation,
      };
      try {
        return await supervisor.modelController.acquire(args, context);
      } finally {
        modelOperation = supervisor.modelController.getOperationId();
      }
    }
    case "modelTerminalRecover": {
      observed = null;
      const context = {
        operationId: args.binding.operationId,
        deadlineAt: active.deadlineAt,
        signal: active.abort.signal,
        assertCurrent: assertOperation,
      };
      try {
        return await supervisor.modelController.recoverCredentialTerminal(args.binding, context);
      } finally {
        modelOperation = supervisor.modelController.getOperationId();
      }
    }
    case "modelAction": {
      observed = null;
      const context = {
        operationId: args.binding.operationId,
        deadlineAt: active.deadlineAt,
        signal: active.abort.signal,
        assertCurrent: assertOperation,
      };
      const result = await supervisor.modelController.action(
        args.binding,
        args.action,
        args.params,
        context
      );
      if (args.action === "finish") modelOperation = null;
      return result;
    }
    case "request": {
      if (args.method === "gateway.shoggoth.managed.resume") {
        const context = {
          backendId: "openclaw",
          operationId: args.params.operationId,
          deadlineAt: Math.min(active.deadlineAt, Date.now() + args.timeoutMs),
          signal: active.abort.signal,
          assertCurrent: assertOperation,
        };
        await supervisor.controller.assertIdle(context);
        assertOperation();
      }
      if (args.method.startsWith("gateway.shoggoth.managed.")) {
        return coreRequest(runtime, args.method, args.params, args.timeoutMs, active.abort.signal);
      }
      return supervisor.request(args.method, args.params, {
        timeoutMs: args.timeoutMs,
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
    "gatewayConfiguration",
    "serviceUserDataRoot",
  ],
  parseConfig: JSON.parse,
  createSupervisor({ init, hostState }) {
    configuration = p.clone(init.gatewayConfiguration);
    return createManagedOpenClawHostSupervisor({
      stateDir: hostState,
      adapterResourcesRoot: init.adapterResourcesRoot,
      getGatewayConfiguration: () => configuration,
      serviceUserDataRoot: init.serviceUserDataRoot,
    });
  },
  snapshot,
  observe,
  execute,
  async onDispatchError({ frame, result, runtime }) {
    // A late local cancellation after the physical resume must withdraw that
    // same captured writer; it cannot authorize another recovery dispatch.
    if (
      result !== null &&
      (frame.command === "modelTerminalRecover" ||
        (frame.command === "modelAction" && frame.args.action === "finish"))
    ) {
      try {
        await runtime.supervisor.modelController.withdrawCredentialTerminal(frame.args.binding);
      } catch {}
      modelOperation = runtime.supervisor.modelController.getOperationId();
    }
  },
  onObserveError() {
    observed = null;
  },
});
