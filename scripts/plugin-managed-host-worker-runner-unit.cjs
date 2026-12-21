"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { MessageChannel, Worker } = require("node:worker_threads");
const { runManagedHostWorker } = require("../app/managed-host-worker-runner");
const { _protocol: hermesProtocol } = require("../app/managed-hermes-host-client");
const { _protocol: openclawProtocol } = require("../app/managed-openclaw-host-client");
const hermesPins = require("../app/managed-hermes-runtime-pins.json");
const openclawPins = require("../app/managed-openclaw-runtime-pins.json");

const repo = path.resolve(__dirname, "..");
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-worker-runner-unit-")));
fs.chmodSync(root, 0o700);

const HERMES_INIT_KEYS = [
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
];

const OPENCLAW_INIT_KEYS = [
  "stateDir",
  "supervisorStateDir",
  "resourcesRoot",
  "adapterResourcesRoot",
  "sourceRoot",
  "interpreterPath",
  "architecture",
  "gatewayConfiguration",
  "serviceUserDataRoot",
];

function mkPrivateDir(name) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function makeOpenClawInit(label) {
  const stateDir = mkPrivateDir("state-" + label);
  const supervisorStateDir = mkPrivateDir("host-" + label);
  const sourceRoot = mkPrivateDir("src-" + label);
  return {
    stateDir,
    supervisorStateDir,
    resourcesRoot: path.join(repo, "resources/external-plugin-host-patches"),
    adapterResourcesRoot: path.join(repo, "resources/external-plugin-adapters"),
    sourceRoot,
    interpreterPath: process.execPath,
    architecture: "arm64",
    gatewayConfiguration: {},
    serviceUserDataRoot: root,
  };
}

function makeHermesInit(label) {
  const stateDir = mkPrivateDir("hstate-" + label);
  const supervisorStateDir = mkPrivateDir("hhost-" + label);
  const sourceRoot = mkPrivateDir("hsrc-" + label);
  return {
    stateDir,
    supervisorStateDir,
    resourcesRoot: path.join(repo, "resources/external-plugin-host-patches"),
    adapterResourcesRoot: path.join(repo, "resources/external-plugin-adapters"),
    sourceRoot,
    interpreterPath: process.execPath,
    architecture: "arm64",
    hermesConfiguration: {},
    inputMode: "normalized",
    serviceUserDataRoot: root,
  };
}

function stubSupervisor(dataRoot, overrides = {}) {
  return {
    controller: {
      inspectWriter: async () => ({ ownership: "absent" }),
      acquireDrain: async () => ({ assertValid() {}, release() {} }),
      stopWriter: async () => ({ ownership: "absent" }),
      claimExclusiveDataFence: async () => {},
      startPaused: async () => ({ pid: 100, startIdentity: "x", nonce: "a".repeat(64) }),
      waitHealthy: async () => {},
      assertIdle: async () => {},
      resume: async () => {},
      failClosed: async () => {},
      abortAndWait: async () => {},
    },
    getStatus: () => ({
      backendId: "openclaw",
      state: "absent",
      ownership: "absent",
      dataRoot,
      identity: null,
      runtimeRoot: null,
      candidateId: null,
      generation: null,
      selectionSupported: false,
      adapterGeneration: null,
      adapterInstanceId: null,
      counts: null,
      operationId: null,
    }),
    getEndpoint: () => null,
    getExecution: () => null,
    stopOwned: async () => ({ ownership: "absent" }),
    ...overrides,
  };
}

function waitForFrame(port, predicate, timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      port.off("message", onMessage);
      reject(new Error("Timed out waiting for MessagePort frame"));
    }, timeoutMs);
    function onMessage(frame) {
      if (predicate(frame)) {
        clearTimeout(timer);
        port.off("message", onMessage);
        resolve(frame);
      }
    }
    port.on("message", onMessage);
  });
}

async function testInitAndOverlapValidation() {
  const { port1, port2 } = new MessageChannel();
  try {
    const channelId = crypto.randomBytes(32).toString("hex");
    assert.throws(
      () =>
        runManagedHostWorker({
          protocol: openclawProtocol,
          pins: openclawPins,
          initKeys: OPENCLAW_INIT_KEYS,
          parseConfig: JSON.parse,
          workerData: { version: 2, channelId, init: makeOpenClawInit("badver"), port: port2 },
          createSupervisor: () => stubSupervisor(root),
          snapshot: () => ({}),
          observe: async () => ({}),
          execute: async () => null,
        }),
      (e) => e.code === "MANAGED_WORKER_INIT_INVALID"
    );

    const overlapInit = makeOpenClawInit("overlap");
    overlapInit.supervisorStateDir = overlapInit.sourceRoot;
    assert.throws(
      () =>
        runManagedHostWorker({
          protocol: openclawProtocol,
          pins: openclawPins,
          initKeys: OPENCLAW_INIT_KEYS,
          parseConfig: JSON.parse,
          workerData: { version: 1, channelId, init: overlapInit, port: port2 },
          createSupervisor: () => stubSupervisor(root),
          snapshot: () => ({}),
          observe: async () => ({}),
          execute: async () => null,
        }),
      (e) => e.code === "MANAGED_WORKER_SOURCE_STATE_OVERLAP"
    );
  } finally {
    port1.close();
    port2.close();
  }
}

async function testOnCloseStopQueuing() {
  // 1. With onClose hook (Hermes behavior): stopOwned is queued after in-flight command
  const { port1, port2 } = new MessageChannel();
  const channelId = crypto.randomBytes(32).toString("hex");
  const events = [];
  let releaseInFlight;
  const inFlightStarted = new Promise((r) => {
    releaseInFlight = r;
  });
  let finishInFlight;
  const inFlightGate = new Promise((r) => {
    finishInFlight = r;
  });
  let stopDone;
  const stopPromise = new Promise((r) => {
    stopDone = r;
  });

  const init = makeHermesInit("onclose");
  const readyPromise = waitForFrame(port1, (f) => f.type === "ready");
  runManagedHostWorker({
    protocol: hermesProtocol,
    pins: hermesPins,
    initKeys: HERMES_INIT_KEYS,
    parseConfig: (raw) => JSON.parse(raw),
    workerData: { version: 1, channelId, init, port: port2 },
    createSupervisor: ({ hostState }) =>
      stubSupervisor(path.join(hostState, "data"), {
        async stopOwned(args) {
          events.push("stopOwned:" + args.operationId + ":" + args.timeoutMs);
          stopDone(args);
          return { ownership: "absent" };
        },
      }),
    snapshot: ({ supervisor }) => ({ status: supervisor.getStatus(), endpoint: null, execution: null, observedAt: Date.now() }),
    observe: async () => ({}),
    async execute(command, _args, runtime) {
      events.push("execute-start:" + command);
      releaseInFlight();
      await inFlightGate;
      events.push("execute-aborted:" + runtime.getActive().abort.signal.aborted);
      return null;
    },
    onClose({ enqueue, supervisor }) {
      events.push("onClose-called");
      enqueue(() =>
        supervisor.stopOwned({ operationId: "private-port-disconnected", timeoutMs: 60000 })
      );
    },
  });
  await readyPromise;

  port1.postMessage({
    type: "command",
    channelId,
    id: "host-1",
    command: "observe",
    args: {},
    deadlineAt: Date.now() + 10000,
  });
  await inFlightStarted;
  port1.close();
  // Wait a tick for close event to fire on port2
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(events.includes("onClose-called"), "onClose should run on disconnect");
  assert.ok(
    !events.some((e) => e.startsWith("stopOwned:")),
    "stopOwned must wait behind in-flight command in queue"
  );
  finishInFlight();
  const stopArgs = await stopPromise;
  assert.deepEqual(stopArgs, { operationId: "private-port-disconnected", timeoutMs: 60000 });
  assert.deepEqual(events, [
    "execute-start:observe",
    "onClose-called",
    "execute-aborted:true",
    "stopOwned:private-port-disconnected:60000",
  ]);

  // 2. Without onClose hook (OpenClaw behavior): stopOwned is NOT called on disconnect
  const ch2 = new MessageChannel();
  const channelId2 = crypto.randomBytes(32).toString("hex");
  let openclawStopCalls = 0;
  const ready2 = waitForFrame(ch2.port1, (f) => f.type === "ready");
  runManagedHostWorker({
    protocol: openclawProtocol,
    pins: openclawPins,
    initKeys: OPENCLAW_INIT_KEYS,
    parseConfig: JSON.parse,
    workerData: { version: 1, channelId: channelId2, init: makeOpenClawInit("noclose"), port: ch2.port2 },
    createSupervisor: ({ hostState }) =>
      stubSupervisor(path.join(hostState, "data"), {
        async stopOwned() {
          openclawStopCalls += 1;
          return { ownership: "absent" };
        },
      }),
    snapshot: ({ supervisor }) => ({ status: supervisor.getStatus(), endpoint: null, execution: null, observedAt: Date.now() }),
    observe: async () => ({}),
    execute: async () => null,
  });
  await ready2;
  ch2.port1.close();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(openclawStopCalls, 0, "disconnect without onClose must not call stopOwned");
}

async function testOnDispatchErrorLateCancellationWithdrawal() {
  const { port1, port2 } = new MessageChannel();
  const channelId = crypto.randomBytes(32).toString("hex");
  const binding = {
    token: "a".repeat(64),
    operationId: "op-late-cancel",
    requestDigest: "b".repeat(64),
    generation: "gen-1",
    writerNonce: "c".repeat(64),
  };

  let withdrawn = null;
  let activeDuringErrorHook = null;
  let resultDuringErrorHook = null;
  let errorCodeDuringErrorHook = null;
  let refreshedModelOp = null;

  const readyPromise = waitForFrame(port1, (f) => f.type === "ready");
  const runtime = runManagedHostWorker({
    protocol: openclawProtocol,
    pins: openclawPins,
    initKeys: OPENCLAW_INIT_KEYS,
    parseConfig: JSON.parse,
    workerData: { version: 1, channelId, init: makeOpenClawInit("latecancel"), port: port2 },
    createSupervisor: ({ hostState }) =>
      stubSupervisor(path.join(hostState, "data"), {
        modelController: {
          async withdrawCredentialTerminal(b) {
            withdrawn = b;
          },
          getOperationId() {
            return "op-withdrawn-state";
          },
        },
      }),
    snapshot: ({ supervisor }) => ({ status: supervisor.getStatus(), endpoint: null, execution: null, observedAt: Date.now() }),
    observe: async () => ({}),
    async execute(command, _args) {
      assert.equal(command, "modelTerminalRecover");
      // Enqueue a cancel frame right before returning a non-null result.
      // Post-execute assertOperation() must synchronously pump this cancel via receiveMessageOnPort.
      port1.postMessage({ type: "cancel", channelId, id: "host-7" });
      await new Promise((r) => setImmediate(r));
      return { outcome: "applied", paused: false, resumed: true, healthVerified: true };
    },
    async onDispatchError({ frame, result, error, runtime: rt }) {
      activeDuringErrorHook = rt.getActive();
      resultDuringErrorHook = result;
      errorCodeDuringErrorHook = error?.code;
      if (result !== null && frame.command === "modelTerminalRecover") {
        await rt.supervisor.modelController.withdrawCredentialTerminal(frame.args.binding);
        refreshedModelOp = rt.supervisor.modelController.getOperationId();
      }
    },
  });
  await readyPromise;

  const responsePromise = waitForFrame(port1, (f) => f.type === "response" && f.id === "host-7");
  port1.postMessage({
    type: "command",
    channelId,
    id: "host-7",
    command: "modelTerminalRecover",
    args: { binding },
    deadlineAt: Date.now() + 10000,
  });

  const response = await responsePromise;
  assert.equal(response.ok, false);
  assert.deepEqual(response.error, { code: "MANAGED_WORKER_OPERATION_RETIRED" });
  assert.ok(activeDuringErrorHook !== null, "onDispatchError must run before active resets to null");
  assert.equal(activeDuringErrorHook.id, "host-7");
  assert.equal(runtime.getActive(), null, "active must reset to null in finally");
  assert.deepEqual(resultDuringErrorHook, {
    outcome: "applied",
    paused: false,
    resumed: true,
    healthVerified: true,
  });
  assert.equal(errorCodeDuringErrorHook, "MANAGED_WORKER_OPERATION_RETIRED");
  assert.deepEqual(withdrawn, binding);
  assert.equal(refreshedModelOp, "op-withdrawn-state");

  port1.close();
}

async function testReadOwnedConfigToctouChecks() {
  const { port1, port2 } = new MessageChannel();
  const channelId = crypto.randomBytes(32).toString("hex");
  const cfgDir = mkPrivateDir("cfg");

  const validFile = path.join(cfgDir, "valid.json");
  fs.writeFileSync(validFile, JSON.stringify({ controlToken: "ok" }), { mode: 0o600 });

  const symlinkFile = path.join(cfgDir, "link.json");
  fs.symlinkSync(validFile, symlinkFile);

  const wideModeFile = path.join(cfgDir, "wide.json");
  fs.writeFileSync(wideModeFile, "{}", { mode: 0o600 });
  fs.chmodSync(wideModeFile, 0o644);

  const hardlinkTarget = path.join(cfgDir, "hard1.json");
  const hardlinkAlias = path.join(cfgDir, "hard2.json");
  fs.writeFileSync(hardlinkTarget, "{}", { mode: 0o600 });
  fs.linkSync(hardlinkTarget, hardlinkAlias);

  const oversizedFile = path.join(cfgDir, "big.json");
  fs.writeFileSync(oversizedFile, Buffer.alloc(1024 * 1024 + 1, 0x20), { mode: 0o600 });

  const readyPromise = waitForFrame(port1, (f) => f.type === "ready");
  const runtime = runManagedHostWorker({
    protocol: openclawProtocol,
    pins: openclawPins,
    initKeys: OPENCLAW_INIT_KEYS,
    parseConfig: JSON.parse,
    workerData: { version: 1, channelId, init: makeOpenClawInit("cfgreal"), port: port2 },
    createSupervisor: ({ hostState }) => stubSupervisor(path.join(hostState, "data")),
    snapshot: ({ supervisor }) => ({ status: supervisor.getStatus(), endpoint: null, execution: null, observedAt: Date.now() }),
    observe: async () => ({}),
    execute: async () => null,
  });
  await readyPromise;

  assert.deepEqual(runtime.readOwnedConfig(validFile), { controlToken: "ok" });
  assert.throws(() => runtime.readOwnedConfig(symlinkFile), (e) => e.code === "MANAGED_WORKER_CONFIG_UNSAFE");
  assert.throws(() => runtime.readOwnedConfig(wideModeFile), (e) => e.code === "MANAGED_WORKER_CONFIG_UNSAFE");
  assert.throws(() => runtime.readOwnedConfig(hardlinkTarget), (e) => e.code === "MANAGED_WORKER_CONFIG_UNSAFE");
  assert.throws(() => runtime.readOwnedConfig(oversizedFile), (e) => e.code === "MANAGED_WORKER_CONFIG_UNSAFE");
  port1.close();

  // Simulated TOCTOU: dev/ino mismatch between lstatSync and first fstatSync,
  // and mtimeMs/size mismatch between first and second fstatSync.
  for (const mode of ["ino-changed", "mtime-changed", "size-changed", "wrong-uid"]) {
    const ch = new MessageChannel();
    const cid = crypto.randomBytes(32).toString("hex");
    let fstatCall = 0;
    const baseStat = {
      isFile: () => true,
      isSymbolicLink: () => false,
      nlink: 1,
      size: 16,
      mode: 0o100600,
      uid: mode === "wrong-uid" ? (process.getuid ? process.getuid() + 1 : 99999) : process.getuid ? process.getuid() : 0,
      dev: 1,
      ino: 100,
      mtimeMs: 1000,
      ctimeMs: 1000,
    };
    const fakeFs = {
      ...fs,
      lstatSync(file) {
        if (file === validFile) return { ...baseStat };
        return fs.lstatSync(file);
      },
      openSync(file, flags) {
        if (file === validFile) return 9999;
        return fs.openSync(file, flags);
      },
      fstatSync(fd) {
        if (fd === 9999) {
          fstatCall += 1;
          if (fstatCall === 1 && mode === "ino-changed") return { ...baseStat, ino: 101 };
          if (fstatCall === 2 && mode === "mtime-changed") return { ...baseStat, mtimeMs: 2000 };
          if (fstatCall === 2 && mode === "size-changed") return { ...baseStat, size: 32 };
          return { ...baseStat };
        }
        return fs.fstatSync(fd);
      },
      readFileSync(fd, enc) {
        if (fd === 9999) return JSON.stringify({ controlToken: "ok" });
        return fs.readFileSync(fd, enc);
      },
      closeSync(fd) {
        if (fd === 9999) return;
        return fs.closeSync(fd);
      },
    };
    const rdy = waitForFrame(ch.port1, (f) => f.type === "ready");
    const rt = runManagedHostWorker({
      protocol: openclawProtocol,
      pins: openclawPins,
      initKeys: OPENCLAW_INIT_KEYS,
      parseConfig: JSON.parse,
      fs: fakeFs,
      workerData: { version: 1, channelId: cid, init: makeOpenClawInit("toctou-" + mode), port: ch.port2 },
      createSupervisor: ({ hostState }) => stubSupervisor(path.join(hostState, "data")),
      snapshot: ({ supervisor }) => ({ status: supervisor.getStatus(), endpoint: null, execution: null, observedAt: Date.now() }),
      observe: async () => ({}),
      execute: async () => null,
    });
    await rdy;
    const expected = mode === "wrong-uid" ? "MANAGED_WORKER_CONFIG_UNSAFE" : "MANAGED_WORKER_CONFIG_CHANGED";
    assert.throws(() => rt.readOwnedConfig(validFile), (e) => e.code === expected);
    ch.port1.close();
  }
}

async function testLazyJsYamlLoading() {
  for (const kind of ["openclaw", "hermes"]) {
    const { port1, port2 } = new MessageChannel();
    const channelId = crypto.randomBytes(32).toString("hex");
    const init = kind === "openclaw" ? makeOpenClawInit("lazy-" + kind) : makeHermesInit("lazy-" + kind);
    const workerFile = path.join(
      repo,
      kind === "openclaw" ? "app/managed-openclaw-host-worker.js" : "app/managed-hermes-host-worker.js"
    );
    const code = `
      const { parentPort } = require("node:worker_threads");
      require(${JSON.stringify(workerFile)});
      const loaded = Object.keys(require.cache).some((k) => k.includes("js-yaml"));
      parentPort.postMessage({ jsYamlLoaded: loaded });
    `;
    const worker = new Worker(code, {
      eval: true,
      workerData: { version: 1, channelId, init, port: port2 },
      transferList: [port2],
    });
    const readyPromise = waitForFrame(port1, (f) => f.type === "ready");
    const checkPromise = new Promise((resolve, reject) => {
      worker.once("message", resolve);
      worker.once("error", reject);
    });
    const [readyFrame, check] = await Promise.all([readyPromise, checkPromise]);
    assert.equal(readyFrame.type, "ready");
    assert.equal(check.jsYamlLoaded, false, `${kind} worker must not eagerly load js-yaml`);
    port1.close();
    await worker.terminate();
  }
}

async function testModuleLoadInterceptCompatibility() {
  const { port1, port2 } = new MessageChannel();
  const channelId = crypto.randomBytes(32).toString("hex");
  const init = makeOpenClawInit("module-intercept");
  const managerFile = path.join(repo, "app/managed-plugin-host-runtime.js");
  const workerFile = path.join(repo, "app/managed-openclaw-host-worker.js");
  const code = `
    const Module = require("node:module");
    const originalLoad = Module._load;
    const originalResolve = Module._resolveFilename;
    const managerFile = ${JSON.stringify(managerFile)};
    const actualManager = originalLoad(managerFile, module);
    const authorities = new WeakMap();
    Module._load = function(request, parent, isMain) {
      const file = originalResolve.call(Module, request, parent, isMain);
      if (file === managerFile) {
        return {
          ...actualManager,
          createManagedHostRuntimeAuthority(controller) {
            const handle = actualManager.createManagedHostRuntimeAuthority(controller);
            authorities.set(handle, controller);
            return handle;
          },
          createManagedPluginHostRuntimeManager(options) {
            const controller = authorities.get(options.activationAuthority);
            return Object.freeze({
              inspectSource() { return null; },
              prepareCandidate() { return null; },
              getCandidate() { return { intercepted: true, hasController: typeof controller?.inspectWriter === "function" }; },
              getActive() { return null; },
              activateCandidate() { return null; },
            });
          },
        };
      }
      return originalLoad.call(Module, request, parent, isMain);
    };
    require(${JSON.stringify(workerFile)});
  `;
  const worker = new Worker(code, {
    eval: true,
    workerData: { version: 1, channelId, init, port: port2 },
    transferList: [port2],
  });
  try {
    const ready = await waitForFrame(port1, (f) => f.type === "ready");
    assert.equal(ready.type, "ready");
    const respPromise = waitForFrame(port1, (f) => f.type === "response" && f.id === "host-1");
    port1.postMessage({
      type: "command",
      channelId,
      id: "host-1",
      command: "getCandidate",
      args: {},
      deadlineAt: Date.now() + 10000,
    });
    const resp = await respPromise;
    assert.equal(resp.ok, true);
    assert.deepEqual(resp.result, { intercepted: true, hasController: true });
  } finally {
    port1.close();
    await worker.terminate();
  }
}

async function main() {
  const cases = [];
  try {
    await testInitAndOverlapValidation();
    cases.push("init validation and source/state overlap rejection");

    await testOnCloseStopQueuing();
    cases.push("onClose stop queuing on disconnect and opt-out behavior when omitted");

    await testOnDispatchErrorLateCancellationWithdrawal();
    cases.push("onDispatchError late-cancellation withdrawal runs before active resets to null");

    await testReadOwnedConfigToctouChecks();
    cases.push("readOwnedConfig rejects unsafe files and lstat/fstat TOCTOU mutations");

    await testLazyJsYamlLoading();
    cases.push("js-yaml is not eagerly loaded by OpenClaw or Hermes workers");

    await testModuleLoadInterceptCompatibility();
    cases.push("Module._load interception of managed-plugin-host-runtime works through shared worker runner");

    process.stdout.write(JSON.stringify({ status: "PASS", groups: cases.length, cases }) + "\n");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write((error && error.stack) || String(error) + "\n");
  process.exitCode = 1;
});
