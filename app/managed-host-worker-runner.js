"use strict";

const defaultFs = require("node:fs");
const path = require("node:path");
const workerThreads = require("node:worker_threads");
const {
  createManagedPluginHostRuntimeManager,
  createManagedHostRuntimeAuthority,
} = require("./managed-plugin-host-runtime");

const failure = (code) => Object.assign(new Error(code), { code });
const inside = (root, value) => value === root || value.startsWith(root + path.sep);

function runManagedHostWorker(config) {
  const {
    protocol: p,
    pins,
    initKeys,
    parseConfig,
    createSupervisor,
    execute,
    snapshot,
    observe,
    onDispatchError,
    onClose,
    onObserveError,
    workerData = workerThreads.workerData,
    fs = defaultFs,
    pollIntervalMs = 3000,
  } = config;
  const { MessagePort, receiveMessageOnPort } = workerThreads;

  if (
    !p.exact(workerData, ["version", "channelId", "init", "port"]) ||
    workerData.version !== 1 ||
    !/^[a-f0-9]{64}$/.test(workerData.channelId) ||
    !(workerData.port instanceof MessagePort) ||
    !p.exact(workerData.init, initKeys)
  ) {
    throw failure("MANAGED_WORKER_INIT_INVALID");
  }

  const init = p.initFor(workerData.init);
  const port = workerData.port;
  const channelId = workerData.channelId;

  let active = null;
  let connected = true;
  let queue = Promise.resolve();
  let pumping = false;

  const send = (value) => {
    if (connected) port.postMessage({ channelId, ...value });
  };

  function readOwnedConfig(file) {
    const before = fs.lstatSync(file);
    if (
      !before.isFile() ||
      before.isSymbolicLink() ||
      before.nlink !== 1 ||
      before.size > 1024 * 1024 ||
      (before.mode & 0o077) !== 0 ||
      (process.getuid && before.uid !== process.getuid())
    ) {
      throw failure("MANAGED_WORKER_CONFIG_UNSAFE");
    }
    const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      const start = fs.fstatSync(fd);
      if (start.dev !== before.dev || start.ino !== before.ino) {
        throw failure("MANAGED_WORKER_CONFIG_CHANGED");
      }
      const value = parseConfig(fs.readFileSync(fd, "utf8"));
      const end = fs.fstatSync(fd);
      if (
        end.size !== start.size ||
        end.mtimeMs !== start.mtimeMs ||
        end.ctimeMs !== start.ctimeMs
      ) {
        throw failure("MANAGED_WORKER_CONFIG_CHANGED");
      }
      p.data(value);
      return value;
    } finally {
      fs.closeSync(fd);
    }
  }

  const hostState = path.resolve(init.supervisorStateDir);
  const sourceRoot = fs.realpathSync(init.sourceRoot);
  if (
    inside(sourceRoot, hostState) ||
    inside(hostState, sourceRoot) ||
    inside(path.join(path.resolve(init.stateDir), "external-plugin-host-runtimes"), hostState)
  ) {
    throw failure("MANAGED_WORKER_SOURCE_STATE_OVERLAP");
  }

  // The supervisor checks canonical UID-owned 0700/no-symlink directories and
  // captures only its own data-root fence. Manager candidates remain fixed-policy
  // immutable code; separating these two trusted roots does not adopt a writer.
  const supervisor = createSupervisor({ init, hostState, sourceRoot });

  // Hash/copy work is synchronous inside this Worker. Pull cancellation frames at
  // every effect boundary so queued microtasks cannot start a retired operation
  // before the event loop delivers its normal MessagePort callbacks.
  function pumpMessages() {
    if (pumping) return;
    pumping = true;
    try {
      let frame;
      while ((frame = receiveMessageOnPort(port))) handleFrame(frame.message);
    } finally {
      pumping = false;
    }
  }

  function assertOperation() {
    pumpMessages();
    if (!active || active.abort.signal.aborted || !connected || active.deadlineAt <= Date.now()) {
      throw failure("MANAGED_WORKER_OPERATION_RETIRED");
    }
  }

  function contextFor(context, cleanup = false) {
    if (cleanup) return context;
    assertOperation();
    const command = active;
    return {
      ...context,
      deadlineAt: Math.min(context.deadlineAt, command.deadlineAt),
      signal: AbortSignal.any([context.signal, command.abort.signal]),
      assertCurrent() {
        assertOperation();
        context.assertCurrent();
        if (
          command !== active ||
          command.abort.signal.aborted ||
          !connected ||
          command.deadlineAt <= Date.now()
        ) {
          throw failure("MANAGED_WORKER_OPERATION_RETIRED");
        }
      },
    };
  }

  const wrapped = {};
  for (const [name, method] of Object.entries(supervisor.controller)) {
    wrapped[name] = async (context) => {
      const cleanup = ["failClosed", "abortAndWait"].includes(name);
      const guarded = contextFor(context, cleanup);
      const result = await method(guarded);
      if (!cleanup) assertOperation();
      if (!cleanup && result && typeof result.assertValid === "function") {
        return {
          assertValid: (ctx) => result.assertValid(contextFor(ctx)),
          release: (ctx) => result.release(ctx),
        };
      }
      if (!cleanup) send({ type: "progress", state: name });
      return result;
    };
  }

  const manager = createManagedPluginHostRuntimeManager({
    stateDir: init.stateDir,
    resourcesRoot: init.resourcesRoot,
    inputPins: pins,
    activationAuthority: createManagedHostRuntimeAuthority(wrapped),
    stageTimeoutMs: 60000,
  });

  function enqueue(task) {
    queue = queue.then(task).catch(() => {});
    return queue;
  }

  const runtime = {
    init,
    hostState,
    sourceRoot,
    supervisor,
    manager,
    readOwnedConfig,
    assertOperation,
    send,
    getActive: () => active,
    enqueue,
  };

  const canceled = new Set();

  async function dispatch(frame) {
    if (canceled.delete(frame.id)) return;
    const abort = new AbortController();
    active = { id: frame.id, deadlineAt: frame.deadlineAt, abort };
    send({ type: "progress", state: frame.command });
    let result = null;
    let error = null;
    try {
      assertOperation();
      result = await execute(frame.command, frame.args, runtime);
      assertOperation();
      p.data(result);
    } catch (caught) {
      if (typeof onDispatchError === "function") {
        try {
          await onDispatchError({ frame, result, error: caught, runtime });
        } catch {}
      }
      error = {
        code:
          caught && typeof caught.code === "string" && /^[A-Za-z0-9_]+$/.test(caught.code)
            ? caught.code
            : "MANAGED_WORKER_OPERATION_FAILED",
      };
    } finally {
      active = null;
    }
    send({
      type: "response",
      id: frame.id,
      ok: error === null,
      result: error === null ? result : null,
      error,
      snapshot: snapshot(runtime),
    });
  }

  function handleFrame(frame) {
    try {
      if (!p.plain(frame) || frame.channelId !== channelId) {
        throw failure("MANAGED_WORKER_PROTOCOL_INVALID");
      }
      if (frame.type === "cancel") {
        if (!p.exact(frame, ["type", "channelId", "id"]) || typeof frame.id !== "string") {
          throw failure("MANAGED_WORKER_PROTOCOL_INVALID");
        }
        if (active?.id === frame.id) {
          active.abort.abort(failure("MANAGED_WORKER_OPERATION_RETIRED"));
        } else {
          canceled.add(frame.id);
          if (canceled.size > 128) throw failure("MANAGED_WORKER_PROTOCOL_INVALID");
        }
        return;
      }
      if (
        frame.type !== "command" ||
        !p.exact(frame, ["type", "channelId", "id", "command", "args", "deadlineAt"]) ||
        typeof frame.id !== "string" ||
        !/^host-\d+$/.test(frame.id) ||
        !Number.isSafeInteger(frame.deadlineAt) ||
        frame.deadlineAt > Date.now() + p.maxDeadlineMsFor(frame.command)
      ) {
        throw failure("MANAGED_WORKER_PROTOCOL_INVALID");
      }
      p.argsFor(frame.command, frame.args);
      if (frame.deadlineAt <= Date.now()) {
        send({
          type: "response",
          id: frame.id,
          ok: false,
          result: null,
          error: { code: "MANAGED_WORKER_OPERATION_RETIRED" },
          snapshot: snapshot(runtime),
        });
        return;
      }
      enqueue(() => dispatch(frame));
    } catch (error) {
      send({ type: "protocol-error", code: error.code });
      connected = false;
      active?.abort.abort(error);
      port.close();
    }
  }

  const pollTimer = setInterval(() => {
    if (!connected || active) return;
    enqueue(async () => {
      try {
        await observe(runtime);
        send({ type: "snapshot", snapshot: snapshot(runtime) });
      } catch (caught) {
        if (typeof onObserveError === "function") onObserveError(caught, runtime);
        send({
          type: "snapshot",
          snapshot: {
            status: { ...supervisor.getStatus(), state: "needs_verification", operationId: null },
            endpoint: null,
            execution: null,
            observedAt: Date.now(),
          },
        });
      }
    });
  }, pollIntervalMs);
  pollTimer.unref();

  port.on("message", handleFrame);
  port.on("close", () => {
    connected = false;
    clearInterval(pollTimer);
    active?.abort.abort(failure("MANAGED_WORKER_DISCONNECTED"));
    if (typeof onClose === "function") onClose(runtime);
  });
  port.on("messageerror", () => {
    connected = false;
    active?.abort.abort(failure("MANAGED_WORKER_MESSAGE_INVALID"));
  });

  send({ type: "ready", snapshot: snapshot(runtime) });

  return runtime;
}

module.exports = { runManagedHostWorker };
