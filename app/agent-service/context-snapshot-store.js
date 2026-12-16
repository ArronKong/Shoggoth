"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { atomicWritePrivateFile, readPrivateFile } = require("./private-file");
const { ensurePrivateDirectoryTree, lstatIfExists, serviceError } = require("./security");
const {
  extractBorrowedMemoryRefs,
  mergeBorrowedMemoryRefs,
  borrowedMemoryPlaceholder,
} = require("./shoggoth-memory/borrowed-memory-provenance.cjs");

function referenceOnlyMaterial(material) {
  const canonical = structuredClone(material);
  const noteBlock = canonical.blocks.find((item) => item.kind === "inspiration-recall");
  if (noteBlock?.content) {
    for (const field of ["dynamicContext", "dynamicContextWithoutTranscript"]) {
      if (typeof canonical[field] !== "string") continue;
      canonical[field] =
        canonical[field] === noteBlock.content
          ? ""
          : canonical[field].replace("\n\n" + noteBlock.content, "");
    }
    for (const key of ["full", "continuing"]) {
      if (canonical.contextIndex?.[key])
        canonical.contextIndex[key] = canonical.contextIndex[key].filter(
          (entry) => entry.key !== noteBlock.id,
        );
    }
    noteBlock.content = "";
    noteBlock.persistPolicy = "reference_only";
  }
  const refs = mergeBorrowedMemoryRefs(
    extractBorrowedMemoryRefs(material),
    ...material.blocks.map(extractBorrowedMemoryRefs),
  );
  if (!refs.length) return canonical;
  canonical.borrowedMemoryRefs = refs;
  for (const item of canonical.blocks) {
    const ownRefs = extractBorrowedMemoryRefs(item);
    // A caller that has only a joined-context dependency cannot prove which
    // portion is derived. Conservatively redact the complete dynamic block.
    const affected =
      ownRefs.length ||
      ["memory", "transcript", "checkpoint", "handoff", "hook-data"].includes(item.kind);
    if (!affected || !item.content) continue;
    const original = item.content,
      references = ownRefs.length ? ownRefs : refs;
    const placeholder = borrowedMemoryPlaceholder(references);
    item.borrowedMemoryRefs = references;
    item.persistPolicy = "reference_only";
    item.content = placeholder;
    for (const field of [
      "dynamicContext",
      "dynamicContextWithoutTranscript",
      "developerInstructions",
      "stableDeveloperInstructions",
      "turnDeveloperInstructions",
    ]) {
      if (typeof canonical[field] === "string")
        canonical[field] = canonical[field].split(original).join(placeholder);
    }
  }
  // Joined projections may have been truncated independently of their blocks.
  // Keep no unproven tail in a disk snapshot; in-memory dispatch is unaffected.
  canonical.dynamicContext = borrowedMemoryPlaceholder(refs);
  if (canonical.dynamicContextWithoutTranscript !== undefined)
    canonical.dynamicContextWithoutTranscript = borrowedMemoryPlaceholder(refs);
  return canonical;
}

// Native context fields currently accept 4 MiB. Snapshots contain both blocks
// and their joined projection; JSON escaping also consumes space.
const MAX_CONTEXT_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const SNAPSHOT_ID_PATTERN = /^ctx-[a-f0-9]{64}$/u;
const PROFILE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

function snapshotError(code, message) {
  return serviceError(code, message);
}
function stable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
    .join(",")}}`;
}
function digest(value) {
  return crypto.createHash("sha256").update(stable(value)).digest("hex");
}
function parseContextSnapshot(bytes, profile, id) {
  let snapshot;
  try {
    snapshot = JSON.parse(bytes.toString("utf8"));
  } catch {
    throw snapshotError("CONTEXT_SNAPSHOT_CORRUPT", "Context Snapshot 无法读取");
  }
  const { id: storedId, contentHash, ...material } = snapshot || {};
  if (
    storedId !== id ||
    contentHash !== id.slice(4) ||
    material.profileId !== profile ||
    digest(material) !== contentHash
  ) {
    throw snapshotError("CONTEXT_SNAPSHOT_CORRUPT", "Context Snapshot hash 无效");
  }
  return snapshot;
}
function profileId(value) {
  if (typeof value !== "string" || !PROFILE_ID_PATTERN.test(value)) {
    throw snapshotError("CONTEXT_SNAPSHOT_INVALID", "Context Snapshot profileId 无效");
  }
  return value;
}

class ContextSnapshotStore {
  constructor(options = {}) {
    if (!options.paths?.agentsDir || !options.paths?.trustedRoot) {
      throw new TypeError("ContextSnapshotStore 需要 Service paths");
    }
    this.paths = options.paths;
    this.fs = options.fs || fs;
    this.opened = false;
  }
  open() {
    ensurePrivateDirectoryTree(this.paths.agentsDir, this.paths.trustedRoot);
    this.opened = true;
  }
  close() {
    this.opened = false;
  }
  _assertOpen() {
    if (!this.opened)
      throw snapshotError("CONTEXT_SNAPSHOT_CLOSED", "Context Snapshot Store 未打开");
  }
  _directory(profile) {
    return path.join(this.paths.agentsDir, profileId(profile), "context-snapshots");
  }
  create(material, stageWrite) {
    this._assertOpen();
    if (!material || !Array.isArray(material.blocks))
      throw snapshotError("CONTEXT_SNAPSHOT_INVALID", "Context Snapshot 内容无效");
    const canonical = referenceOnlyMaterial(material);
    if (
      !canonical ||
      canonical.schemaVersion !== 1 ||
      typeof canonical.runId !== "string" ||
      canonical.runId.length === 0 ||
      profileId(canonical.profileId) !== canonical.profileId ||
      !Number.isSafeInteger(canonical.createdAt) ||
      canonical.createdAt < 0 ||
      !canonical.revisions ||
      !Array.isArray(canonical.blocks) ||
      typeof canonical.developerInstructions !== "string" ||
      typeof canonical.dynamicContext !== "string"
    ) {
      throw snapshotError("CONTEXT_SNAPSHOT_INVALID", "Context Snapshot 内容无效");
    }
    const contentHash = digest(canonical);
    const snapshot = { id: `ctx-${contentHash}`, contentHash, ...canonical };
    const serialized = `${stable(snapshot)}\n`;
    if (Buffer.byteLength(serialized, "utf8") > MAX_CONTEXT_SNAPSHOT_BYTES) {
      throw snapshotError("CONTEXT_SNAPSHOT_TOO_LARGE", "Context Snapshot 超过容量");
    }
    // Freeze the already redacted bytes while the compiler's read view is valid.
    // Previews, handoffs and callers outside WorkRun admission keep their own
    // lifecycle. Never put a pending write into a serialized execution contract.
    const persist = () => this._persist(snapshot, serialized);
    if (stageWrite) stageWrite(persist);
    else persist();
    return { ...structuredClone(material), id: snapshot.id, contentHash: snapshot.contentHash };
  }
  _persist(snapshot, serialized) {
    this._assertOpen();
    const directory = this._directory(snapshot.profileId);
    ensurePrivateDirectoryTree(directory, this.paths.trustedRoot);
    const target = path.join(directory, `${snapshot.id}.json`);
    if (lstatIfExists(target)) {
      const existing = this.get(snapshot.profileId, snapshot.id);
      if (stable(existing) !== stable(snapshot)) {
        throw snapshotError("CONTEXT_SNAPSHOT_CONFLICT", "Context Snapshot hash 冲突");
      }
      return snapshot.id;
    }
    atomicWritePrivateFile(target, serialized, {
      fs: this.fs,
      trustedRoot: this.paths.trustedRoot,
    });
    return snapshot.id;
  }
  get(profile, id) {
    this._assertOpen();
    if (!SNAPSHOT_ID_PATTERN.test(id))
      throw snapshotError("CONTEXT_SNAPSHOT_INVALID", "Context Snapshot id 无效");
    const target = path.join(this._directory(profile), `${id}.json`);
    const initial = lstatIfExists(target);
    if (!initial) return null;
    const read = () =>
      readPrivateFile(target, { fs: this.fs, maxBytes: MAX_CONTEXT_SNAPSHOT_BYTES });
    let bytes;
    try {
      try {
        bytes = read();
      } catch (error) {
        // A transparent replacement can race the lstat/open or unlink an
        // already open inode. Retry once with all private-file checks intact.
        if (
          !["UNSAFE_PATH", "UNSAFE_HARDLINK"].includes(error?.code) ||
          initial.ino === lstatIfExists(target)?.ino
        )
          throw error;
        bytes = read();
      }
    } catch {
      throw snapshotError("CONTEXT_SNAPSHOT_CORRUPT", "Context Snapshot 无法读取");
    }
    return parseContextSnapshot(bytes, profile, id);
  }
}

module.exports = {
  ContextSnapshotStore,
  MAX_CONTEXT_SNAPSHOT_BYTES,
  SNAPSHOT_ID_PATTERN,
  referenceOnlyMaterial,
  parseContextSnapshot,
};
