"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const {
  atomicWritePrivateFile,
  fsyncPrivateParent,
  preparePrivateParent,
  readPrivateFile,
} = require("./private-file");
const { serviceError } = require("./security");

const digest = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const fail = () => {
  throw serviceError("MCP_EXTERNAL_APPROVAL_INVALID", "此工具审批已失效或需要重新核对");
};
const TTL = 24 * 60 * 60 * 1000;
const LIMIT = 32;

// One private Service writer. Adapters are local objects installed at startup.
// The sealed intent never contains a transport request, callback, grant or
// account credential. Opening a new Service issues fresh review IDs only.
class DeferredApprovalBroker {
  #pending = new Map();
  #draining = new Map();
  #jobs = new Set();
  #closed = false;
  constructor({ paths, cryptoBroker, now = Date.now, adapter, assertOpen, timeoutMs }) {
    this.paths = paths;
    this.crypto = cryptoBroker;
    this.now = now;
    this.adapter = adapter;
    this.assertOpen = assertOpen;
    this.ttl = Math.min(timeoutMs ?? TTL, TTL);
    this.dir = path.join(paths.stateDir, "deferred-approvals");
  }

  #file(id) {
    return path.join(this.dir, id + ".pending");
  }

  #version(intent) {
    return this.adapter.versionFor ? this.adapter.versionFor(intent) : this.adapter.version;
  }

  #current(row, phase) {
    this.assertOpen();
    if (
      this.#closed ||
      row?.version !== 1 ||
      row.adapter !== this.#version(row.intent) ||
      !Number.isSafeInteger(row.createdAt) ||
      !Number.isSafeInteger(row.expiresAt) ||
      this.now() < row.createdAt ||
      row.expiresAt <= this.now() ||
      row.expiresAt > row.createdAt + this.ttl ||
      row.fingerprint !== digest(row.intent)
    )
      fail();
    this.adapter.check(row.intent, phase);
  }

  async open() {
    if (!fs.existsSync(this.dir)) return;
    preparePrivateParent(this.#file("probe"), this.paths.trustedRoot);
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^[a-f0-9]{64}\.pending$/u.test(name) || this.#pending.size >= LIMIT) continue;
      const id = name.slice(0, 64);
      let plain;
      try {
        const bytes = readPrivateFile(this.#file(id), { maxBytes: 65536 });
        plain = await this.crypto.decrypt(bytes);
        if (!Buffer.isBuffer(plain) || plain.length > 32768) continue;
        const row = JSON.parse(plain.toString("utf8"));
        if (digest(row) !== id) continue;
        if (row.expiresAt <= this.now()) {
          this.#consume(id, bytes);
          continue;
        }
        this.#publish(row, bytes);
      } catch {
        /* Never reconstruct approval authority from incomplete data. */
      } finally {
        plain?.fill?.(0);
      }
    }
  }

  // No durable approval is actionable until the native refusal, physical
  // process exit, revoked capability and writer release are all confirmed.
  async prepare(intent) {
    if (this.#pending.size + this.#draining.size >= LIMIT || this.#draining.has(intent.runId))
      fail();
    const createdAt = this.now();
    const row = {
      version: 1,
      adapter: this.#version(intent),
      intent: structuredClone(intent),
      fingerprint: digest(intent),
      createdAt,
      expiresAt: createdAt + this.ttl,
    };
    this.#current(row, "running");
    const plain = Buffer.from(JSON.stringify(row));
    let bytes;
    try {
      if (plain.length > 32768) fail();
      bytes = await this.crypto.encrypt(plain);
      if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 65536 || bytes.equals(plain))
        fail();
    } finally {
      plain.fill(0);
    }
    this.#current(row, "running");
    if (this.#draining.has(intent.runId) || this.#draining.size + this.#pending.size >= LIMIT)
      fail();
    this.#draining.set(intent.runId, { row, bytes, stopped: false });
  }

  stopped(runId, history = null) {
    const entry = this.#draining.get(runId);
    if (!entry || entry.stopped) fail();
    this.#current(entry.row, "running");
    // Seal before the terminal receipt. Recovery also requires a completed
    // Run, so a crash before that receipt cannot make this intent actionable.
    const target = this.#file(digest(entry.row));
    if (fs.existsSync(target)) fail();
    atomicWritePrivateFile(target, entry.bytes, { trustedRoot: this.paths.trustedRoot });
    entry.stopped = true;
    entry.history = history;
  }

  stoppedHistory(runId, sessionId) {
    const entry = this.#draining.get(runId);
    return entry?.stopped && entry.history?.id === sessionId ? entry.history : null;
  }

  released(runId) {
    const entry = this.#draining.get(runId);
    this.#draining.delete(runId);
    if (!entry?.stopped || this.#closed) return;
    const { row, bytes } = entry;
    try {
      this.#publish(row, bytes);
    } catch {
      this.#consume(digest(row), bytes);
    }
  }

  #publish(row, bytes) {
    this.#current(row, "completed");
    const requestId = "deferred-" + randomUUID(),
      id = digest(row);
    const details = {
      ...this.adapter.display(row.intent),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      requestId,
    };
    details.argumentDigest = digest([id, details]);
    this.#pending.set(requestId, { row, id, bytes, details, busy: false });
  }

  list() {
    const items = [];
    for (const [key, entry] of this.#pending) {
      try {
        this.#current(entry.row, "completed");
        items.push({ ...entry.details });
      } catch {
        if (!entry.busy && !this.#closed) {
          this.#pending.delete(key);
          try {
            this.#consume(entry.id, entry.bytes);
          } catch {}
        }
      }
    }
    return items;
  }

  // Durably remove the pending ciphertext BEFORE the one side effect. A
  // crash on either side never causes automatic dispatch or a second claim.
  #consume(id, bytes) {
    const target = this.#file(id);
    preparePrivateParent(target, this.paths.trustedRoot);
    if (!readPrivateFile(target, { maxBytes: 65536 }).equals(bytes)) fail();
    fs.unlinkSync(target);
    fsyncPrivateParent(this.dir);
  }

  async resolve({ requestId, argumentDigest, approved }, verifyDesktop) {
    const entry = this.#pending.get(requestId);
    if (
      !entry ||
      entry.busy ||
      argumentDigest !== entry.details.argumentDigest ||
      typeof approved !== "boolean"
    )
      fail();
    this.#current(entry.row, "completed");
    let confirmed = false;
    const consume = () => {
      if (!confirmed || entry !== this.#pending.get(requestId) || !entry.busy) fail();
      this.#current(entry.row, "completed");
      this.#pending.delete(requestId);
      this.#consume(entry.id, entry.bytes);
    };
    entry.busy = true;
    const job = Promise.resolve().then(async () => {
      if (typeof verifyDesktop !== "function" || (await verifyDesktop(false)) !== true) fail();
      this.#current(entry.row, "completed");
      const confirm = async () => {
        if (confirmed || (await verifyDesktop(true)) !== true) fail();
        this.#current(entry.row, "completed");
        confirmed = true;
      };
      if (!approved) {
        await confirm();
        consume();
      } else await this.adapter.restore(entry.row.intent, confirm, consume);
      if (this.#pending.has(requestId)) fail();
      return { resolved: true, approved };
    });
    this.#jobs.add(job);
    try {
      return await job;
    } finally {
      entry.busy = false;
      this.#jobs.delete(job);
    }
  }

  async close() {
    this.#closed = true;
    this.#draining.clear();
    this.#pending.clear();
    await Promise.allSettled([...this.#jobs]);
  }
}

module.exports = { DeferredApprovalBroker };
