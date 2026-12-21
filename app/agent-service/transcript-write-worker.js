"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const { isMainThread, parentPort, workerData, Worker } = require("node:worker_threads");
const {
  atomicWritePrivateFile,
  fsyncPrivateParent,
  readPrivateFile,
  validatePrivateStat,
  writeFully,
} = require("./private-file");
const {
  ensurePrivateDirectoryTree,
  lstatIfExists,
  serviceError,
} = require("./security");

const { MEDIA_BYTES, ENVELOPE_BYTES } = require("./runtime-capacity");

const MAX_CONTEXT_CONTENT_BYTES = MEDIA_BYTES + ENVELOPE_BYTES;

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function fileIdentity(stat) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
}

function readFileIdentity(target, fileSystem = fs) {
  const stat = fileSystem === fs ? lstatIfExists(target) : (() => {
    try { return fileSystem.lstatSync(target); }
    catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  })();
  return stat ? fileIdentity(validatePrivateStat(stat, target)) : null;
}

function executeTranscriptBatch(batch, fileSystem = fs) {
  const {
    trustedRoot,
    sessionDir,
    logPath,
    manifestPath,
    maxLogBytes,
    contextContentDir,
    contextContents,
    lines,
    manifestContent,
  } = batch;

  ensurePrivateDirectoryTree(sessionDir, trustedRoot);

  let contextFileFsyncs = 0;
  let contextParentFsyncs = 0;
  if (Array.isArray(contextContents) && contextContents.length > 0) {
    ensurePrivateDirectoryTree(contextContentDir, trustedRoot);
    let wroteAnyContext = false;
    const seen = new Set();
    for (const item of contextContents) {
      if (seen.has(item.file)) continue;
      seen.add(item.file);
      const existing = fileSystem === fs ? lstatIfExists(item.file) : (() => {
        try { return fileSystem.lstatSync(item.file); }
        catch (error) { if (error?.code === "ENOENT") return null; throw error; }
      })();
      if (existing) {
        const saved = readPrivateFile(item.file, { fs: fileSystem, maxBytes: MAX_CONTEXT_CONTENT_BYTES });
        if (sha256(saved) !== item.hash) {
          throw serviceError("CONTEXT_CONTENT_CORRUPT", "可迁移正文校验失败");
        }
      } else {
        atomicWritePrivateFile(item.file, item.encoded, {
          fs: fileSystem,
          trustedRoot,
          parentPrepared: true,
          skipParentFsync: true,
        });
        wroteAnyContext = true;
        contextFileFsyncs += 1;
      }
    }
    if (wroteAnyContext) {
      fsyncPrivateParent(contextContentDir, fileSystem);
      contextParentFsyncs = 1;
    }
  }

  const currentStat = fileSystem === fs ? lstatIfExists(logPath) : (() => {
    try { return fileSystem.lstatSync(logPath); }
    catch (error) { if (error?.code === "ENOENT") return null; throw error; }
  })();
  const currentSize = currentStat?.size || 0;
  const lineBytes = Buffer.byteLength(lines, "utf8");
  if (currentSize + lineBytes > maxLogBytes) {
    throw serviceError("TRANSCRIPT_LOG_TOO_LARGE", "Transcript journal 超过容量限制");
  }

  const noFollow = fileSystem.constants.O_NOFOLLOW || 0;
  const flags = fileSystem.constants.O_CREAT | fileSystem.constants.O_APPEND
    | fileSystem.constants.O_WRONLY | noFollow;
  let fd;
  let failure = null;
  let writeAttempted = false;
  try {
    fd = fileSystem.openSync(logPath, flags, 0o600);
    const stat = validatePrivateStat(fileSystem.fstatSync(fd), logPath);
    if ((stat.mode & 0o077) !== 0) fileSystem.fchmodSync(fd, 0o600);
    writeAttempted = true;
    writeFully(fileSystem, fd, lines, "TRANSCRIPT_WRITE_FAILED");
    fileSystem.fsyncSync(fd);
  } catch (error) {
    failure = error;
  } finally {
    if (fd !== undefined) {
      try { fileSystem.closeSync(fd); }
      catch (error) { failure ||= error; writeAttempted = true; }
    }
  }
  if (failure) {
    if (writeAttempted) {
      const uncertain = serviceError(
        "TRANSCRIPT_COMMIT_UNCERTAIN",
        "Transcript journal 写入结果不确定，需重启后核实原事件",
      );
      uncertain.cause = failure;
      uncertain.committedUncertain = true;
      throw uncertain;
    }
    if (failure.code === "ELOOP") {
      throw serviceError("UNSAFE_SYMLINK", "拒绝 Transcript journal symlink");
    }
    throw failure;
  }

  let manifestFsyncs = 0;
  let journalIdentity;
  let manifestIdentity;
  try {
    const manifestExisted = Boolean(fileSystem === fs ? lstatIfExists(manifestPath) : (() => {
      try { return fileSystem.lstatSync(manifestPath); }
      catch (error) { if (error?.code === "ENOENT") return null; throw error; }
    })());
    atomicWritePrivateFile(manifestPath, manifestContent, {
      fs: fileSystem,
      trustedRoot,
      parentPrepared: true,
    });
    manifestFsyncs = manifestExisted ? 3 : 2;
    journalIdentity = readFileIdentity(logPath, fileSystem);
    manifestIdentity = readFileIdentity(manifestPath, fileSystem);
  } catch (cause) {
    const uncertain = serviceError(
      "TRANSCRIPT_COMMIT_UNCERTAIN",
      "Transcript journal 已同步但 manifest 提交不确定",
    );
    uncertain.cause = cause;
    uncertain.committedUncertain = true;
    throw uncertain;
  }

  return {
    journalIdentity,
    manifestIdentity,
    stats: {
      contextFileFsyncs,
      contextParentFsyncs,
      journalFsyncs: 1,
      manifestFsyncs,
      totalFsyncs: contextFileFsyncs + contextParentFsyncs + 1 + manifestFsyncs,
    },
  };
}

if (!isMainThread && workerData?.transcriptWriter === true) {
  parentPort.on("message", ({ id, batch }) => {
    try {
      const result = executeTranscriptBatch(batch, fs);
      parentPort.postMessage({ id, result });
    } catch (error) {
      parentPort.postMessage({
        id,
        error: {
          code: error?.code,
          message: error?.message || "Transcript batch write failed",
          committed: error?.committed === true,
          committedUncertain: error?.committedUncertain === true,
        },
      });
    }
  });
}

class TranscriptWriter {
  constructor() {
    this.worker = null;
    this.nextId = 0;
    this.pending = null;
    this.queue = [];
    this.closed = false;
    this.stats = {
      batches: 0,
      contextFileFsyncs: 0,
      contextParentFsyncs: 0,
      journalFsyncs: 0,
      manifestFsyncs: 0,
      totalFsyncs: 0,
    };
  }

  getStats() {
    return { ...this.stats };
  }

  #start() {
    const worker = new Worker(__filename, { workerData: { transcriptWriter: true } });
    this.worker = worker;
    worker.on("message", ({ id, result, error }) => {
      if (worker !== this.worker || this.pending?.id !== id) return;
      const current = this.pending;
      this.pending = null;
      if (error) {
        const err = new Error(error.message || "Transcript batch write failed");
        if (error.code) err.code = error.code;
        if (error.committed) err.committed = true;
        if (error.committedUncertain) err.committedUncertain = true;
        current.reject(err);
      } else {
        if (result?.stats) {
          this.stats.batches += 1;
          this.stats.contextFileFsyncs += result.stats.contextFileFsyncs;
          this.stats.contextParentFsyncs += result.stats.contextParentFsyncs;
          this.stats.journalFsyncs += result.stats.journalFsyncs;
          this.stats.manifestFsyncs += result.stats.manifestFsyncs;
          this.stats.totalFsyncs += result.stats.totalFsyncs;
        }
        current.resolve(result);
      }
      this.#pump();
    });
    const stopped = () => {
      if (worker !== this.worker) return;
      this.worker = null;
      const inFlight = this.pending;
      this.pending = null;
      const queued = this.queue.splice(0);
      const makeUncertain = () => {
        const err = serviceError(
          "TRANSCRIPT_COMMIT_UNCERTAIN",
          "Transcript writer stopped before confirmation",
        );
        err.committedUncertain = true;
        return err;
      };
      inFlight?.reject(makeUncertain());
      for (const item of queued) item.reject(makeUncertain());
    };
    // A worker emits error before exit. Keep the writer occupied until exit
    // proves that this worker can no longer touch the file or its evidence.
    worker.on("error", () => {});
    worker.on("exit", stopped);
    return worker;
  }

  #pump() {
    if (this.pending) return;
    if (this.queue.length === 0) {
      this.worker?.unref();
      return;
    }
    const next = this.queue.shift();
    const worker = this.worker || this.#start();
    worker.ref();
    this.pending = next;
    try {
      worker.postMessage({ id: next.id, batch: next.batch });
    } catch (error) {
      this.pending = null;
      if (this.queue.length === 0) worker.unref();
      next.reject(error);
      this.#pump();
    }
  }

  writeBatch(batch) {
    if (this.closed) {
      return Promise.reject(serviceError("TRANSCRIPT_STORE_CLOSED", "Transcript writer is closed"));
    }
    const id = ++this.nextId;
    const { promise, resolve, reject } = Promise.withResolvers();
    this.queue.push({ id, batch, resolve, reject });
    this.#pump();
    return promise;
  }

  async close() {
    this.closed = true;
    const worker = this.worker;
    if (!worker) return;
    await worker.terminate();
  }
}

module.exports = { TranscriptWriter, executeTranscriptBatch };
