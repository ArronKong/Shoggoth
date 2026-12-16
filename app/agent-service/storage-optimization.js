"use strict";

// The service is the only writer. The worker never converts an authority
// format: old versions can open every file, even halfway through a pass.
const { Worker, isMainThread, workerData, parentPort } = require("node:worker_threads");

const STOP = 0,
  CANCEL_RUNTIME = 1,
  REPLACING = 2;
const INTERVAL = 6 * 60 * 60 * 1000;

class StorageOptimization {
  constructor(paths, { delayMs = 15_000, onResult } = {}) {
    this.paths = paths;
    this.delayMs = delayMs;
    this.onResult = onResult;
    this.users = new Map();
  }
  start() {
    if (process.platform !== "darwin" || this.open) return;
    this.open = true;
    this.schedule(this.delayMs);
  }
  schedule(delay) {
    if (!this.open) return;
    const due = Date.now() + delay;
    if (this.timer && this.due <= due) return;
    clearTimeout(this.timer);
    this.due = due;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.running) this.retry = true;
      else this.run();
    }, delay);
    this.timer.unref();
  }
  run() {
    if (!this.open || this.running) return;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const flags = (this.flags = new Int32Array(new SharedArrayBuffer(12)));
    let worker;
    try {
      worker = new Worker(__filename, {
        workerData: {
          storageOptimization: true,
          stateDir: this.paths.stateDir,
          trustedRoot: this.paths.trustedRoot,
          flags,
          excluded: [...this.users.keys()],
        },
      });
    } catch {
      this.schedule(INTERVAL);
      return;
    }
    this.running = new Promise((resolve) => {
      let result;
      worker.on("message", (value) => {
        result = value;
      });
      worker.on("error", () => {});
      worker.once("exit", () => {
        this.flags = null;
        this.running = null;
        resolve();
        if (!this.open) return;
        this.schedule(this.retry || Atomics.load(flags, CANCEL_RUNTIME) ? 60_000 : INTERVAL);
        this.retry = false;
        if (!result || result.deferred)
          console.warn("[agent-service] storage optimization deferred");
        this.onResult?.(result);
      });
    });
    worker.unref();
  }
  async useRuntime(directory, terminated) {
    // Existing hosts are excluded from enumeration. A new host cancels just
    // the runtime pass and waits only for an in-flight atomic replacement.
    this.users.set(directory, (this.users.get(directory) || 0) + 1);
    const release = () => {
      const count = this.users.get(directory) - 1;
      if (count) this.users.set(directory, count);
      else this.users.delete(directory);
      this.schedule(60_000);
    };
    terminated.then(release, release);
    const flags = this.flags;
    if (!flags) return;
    Atomics.store(flags, CANCEL_RUNTIME, 1);
    while (this.flags === flags && Atomics.load(flags, REPLACING)) {
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
  }
  async stop() {
    this.open = false;
    clearTimeout(this.timer);
    this.timer = null;
    if (this.flags) Atomics.store(this.flags, STOP, 1);
    await this.running;
  }
}

if (!isMainThread && workerData?.storageOptimization === true) {
  const { stateDir, trustedRoot, flags, excluded } = workerData;
  const { optimizeStorage } = require("./storage-optimization-pass");
  const result = optimizeStorage({
    stateDir,
    trustedRoot,
    excluded,
    stopped: (runtime) =>
      Atomics.load(flags, STOP) || (runtime && Atomics.load(flags, CANCEL_RUNTIME)),
    replacing: (value) => Atomics.store(flags, REPLACING, Number(value)),
  });
  parentPort.postMessage(result);
}

module.exports = { StorageOptimization };
