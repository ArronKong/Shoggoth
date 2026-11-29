"use strict";

const path = require("node:path");
const { Worker } = require("node:worker_threads");

const WORKER_SCRIPT = path.join(__dirname, "page-compiler-worker.js");
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * Off-thread TypeScript type-checker, AST policy auditor, and transpiler for
 * Shoggoth Page `.canvas.tsx` modules. Keeps the Agent Service main loop free
 * from synchronous compiler stalls.
 */
class PageCompiler {
  constructor({ timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.timeoutMs = timeoutMs;
    this.worker = null;
    this.seq = 0;
    this.inflight = new Map();
    this.closed = false;
  }

  _ensureWorker() {
    if (this.closed) throw new Error("PAGE_COMPILER_CLOSED");
    if (this.worker) return this.worker;
    const worker = new Worker(WORKER_SCRIPT);
    worker.unref();
    worker.on("message", (msg) => {
      const pending = this.inflight.get(msg.id);
      if (!pending) return;
      this.inflight.delete(msg.id);
      clearTimeout(pending.timer);
      pending.resolve(msg.result);
    });
    worker.on("error", (err) => {
      this._failAll(err);
      this.worker = null;
    });
    worker.on("exit", (code) => {
      if (this.worker === worker) this.worker = null;
      if (code !== 0) {
        this._failAll(new Error(`Page compiler worker exited with code ${code}`));
      }
    });
    this.worker = worker;
    return worker;
  }

  _failAll(error) {
    for (const [id, pending] of this.inflight) {
      this.inflight.delete(id);
      clearTimeout(pending.timer);
      pending.resolve({
        ok: false,
        diagnostics: [
          {
            stage: "compiler",
            line: 1,
            column: 1,
            code: "PAGE_COMPILER_CRASHED",
            message: error instanceof Error ? error.message : String(error),
          },
        ],
        durationMs: 0,
      });
    }
  }

  compile(source) {
    return new Promise((resolve) => {
      let worker;
      try {
        worker = this._ensureWorker();
      } catch (err) {
        resolve({
          ok: false,
          diagnostics: [
            {
              stage: "compiler",
              line: 1,
              column: 1,
              code: "PAGE_COMPILER_UNAVAILABLE",
              message: err instanceof Error ? err.message : String(err),
            },
          ],
          durationMs: 0,
        });
        return;
      }

      const id = ++this.seq;
      const timer = setTimeout(() => {
        this.inflight.delete(id);
        const stale = this.worker;
        this.worker = null;
        if (stale) void stale.terminate();
        resolve({
          ok: false,
          diagnostics: [
            {
              stage: "compiler",
              line: 1,
              column: 1,
              code: "PAGE_COMPILE_TIMEOUT",
              message: `页面编译超时（>${this.timeoutMs}ms），已终止编译进程。`,
            },
          ],
          durationMs: this.timeoutMs,
        });
      }, this.timeoutMs);

      this.inflight.set(id, { resolve, timer });
      worker.postMessage({ id, source });
    });
  }

  async close() {
    this.closed = true;
    this._failAll(new Error("PAGE_COMPILER_CLOSED"));
    if (this.worker) {
      const w = this.worker;
      this.worker = null;
      await w.terminate();
    }
  }
}

module.exports = { PageCompiler };
