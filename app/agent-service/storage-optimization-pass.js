"use strict";

// Synchronous by design, for a single background worker under the Service lock.
// Replacements are per file. Neither a receipt nor a partial batch is required
// to read a snapshot, boot an old build, or recover from an interrupted upgrade.
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { assertPrivateDirectory } = require("./security");
const {
  readPrivateFile,
  atomicWritePrivateFile,
  recoverInterruptedPrivateFile,
} = require("./private-file");
const { validateCanonicalOwnedDirectory } = require("./runtime-storage-inspector");
const {
  SNAPSHOT_ID_PATTERN,
  MAX_CONTEXT_SNAPSHOT_BYTES,
  parseContextSnapshot,
} = require("./context-snapshot-store");

const MiB = 1024 * 1024;
const MAX_BATCH = 16 * MiB;
const VALID_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u;
const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
const identity = (s) =>
  [s.dev, s.ino, s.uid, s.gid, s.mode, s.nlink, s.size, s.mtimeMs, s.ctimeMs].join("/");
const options = { timeout: 15_000, stdio: "ignore", env: { PATH: "/usr/bin:/bin", LC_ALL: "C" } };
const owned = (s) => s && s.uid === process.getuid() && !(s.mode & 0o022);

function directory(root, dir) {
  if (fs.realpathSync.native(dir) !== dir || !dir.startsWith(root + path.sep))
    throw new Error("unsafe directory");
  const s = fs.lstatSync(dir);
  if (!owned(s) || !s.isDirectory()) throw new Error("unsafe directory");
  return s;
}

function candidate(target, limit = MAX_CONTEXT_SNAPSHOT_BYTES) {
  const s = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!owned(s) || !s.isFile() || s.nlink !== 1 || s.size < 1 || s.size > limit || s.mode & 0o7000)
    return null;
  return { target, stat: s, key: identity(s) };
}

function checkedBytes(file) {
  const fd = fs.openSync(
    file.target,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
  );
  try {
    if (identity(fs.fstatSync(fd)) !== file.key) throw new Error("file changed");
    const bytes = fs.readFileSync(fd);
    if (bytes.length !== file.stat.size || identity(fs.fstatSync(fd)) !== file.key)
      throw new Error("file changed");
    return bytes;
  } finally {
    fs.closeSync(fd);
  }
}

function sync(target) {
  const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

// Unknown contents, links, and foreign files are never swept on recovery.
function discardBatch(root, dir) {
  directory(root, dir);
  assertPrivateDirectory(dir);
  const names = fs.readdirSync(dir);
  if (!names.length) return fs.rmdirSync(dir);
  const manifest = path.join(dir, ".items");
  const expected = JSON.parse(readPrivateFile(manifest, { maxBytes: 64 * 1024 }));
  if (
    !Array.isArray(expected) ||
    expected.length > 48 ||
    !names.every((n) => n === ".items" || expected.includes(n))
  ) {
    throw new Error("unrecognized stage");
  }
  for (const name of names) {
    if (name === ".items") continue;
    const target = path.join(dir, name);
    const s = fs.lstatSync(target);
    if (!s.isFile() || !owned(s) || s.nlink !== 1) throw new Error("unsafe stage");
    fs.unlinkSync(target);
  }
  fs.unlinkSync(manifest);
  fs.rmdirSync(dir);
}

function optimizeStorage({
  stateDir,
  trustedRoot,
  excluded = [],
  stopped = () => false,
  replacing = () => {},
  beforeReplace,
  runTool = execFileSync,
}) {
  const result = { compressed: 0, compressedBytesSaved: 0, cloned: 0, clonedBytes: 0, deferred: 0 };
  if (process.platform !== "darwin" || stopped(false)) return result;
  validateCanonicalOwnedDirectory(stateDir, { trustedRoot });
  assertPrivateDirectory(stateDir);
  // cp -c can silently fall back to a regular copy on other filesystems.
  try {
    execFileSync("/bin/df", ["-t", "apfs", stateDir], options);
  } catch {
    result.deferred++;
    return result;
  }
  const base = path.join(stateDir, ".storage-optimization-v1");
  if (!fs.existsSync(base)) fs.mkdirSync(base, { mode: 0o700 });
  directory(stateDir, base);
  assertPrivateDirectory(base);
  for (const name of fs.readdirSync(base)) {
    if (!/^batch-[0-9a-f]{32}$/u.test(name)) continue;
    try {
      discardBatch(base, path.join(base, name));
    } catch {
      result.deferred++;
    }
  }
  const skip = new Set(excluded);
  const visit = (root, action) => {
    if (!fs.existsSync(root)) return;
    directory(stateDir, root);
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (stopped(false)) return;
      if (!entry.isDirectory() || !VALID_NAME.test(entry.name)) continue;
      try {
        const dir = path.join(root, entry.name);
        directory(stateDir, dir);
        action(dir, entry.name);
      } catch {
        result.deferred++;
      }
    }
  };

  function replace(dir, file, clone, runtime) {
    const { target, stat, key } = file;
    const temp = path.join(dir, path.basename(target));
    const copy = candidate(temp);
    if (
      !copy ||
      copy.stat.size !== stat.size ||
      copy.stat.dev !== stat.dev ||
      copy.stat.ino === stat.ino ||
      copy.stat.gid !== stat.gid ||
      !checkedBytes(file).equals(checkedBytes(copy))
    ) {
      throw new Error("copy verification failed");
    }
    if (!clone && copy.stat.blocks >= stat.blocks) return;
    if (stat.mode !== copy.stat.mode) fs.chmodSync(temp, stat.mode & 0o777);
    if (clone) fs.utimesSync(temp, stat.atimeMs / 1000, stat.mtimeMs / 1000);
    sync(temp);
    const ready = candidate(temp);
    if (!ready || ready.stat.mode !== stat.mode || ready.stat.ino !== copy.stat.ino)
      throw new Error("unsafe stage");
    beforeReplace?.(target, temp);
    if (runtime) replacing(true);
    try {
      if (stopped(runtime)) return;
      directory(stateDir, path.dirname(target));
      directory(base, dir);
      if (candidate(target)?.key !== key || candidate(temp)?.key !== ready.key)
        throw new Error("replacement changed");
      fs.renameSync(temp, target);
      if (clone) {
        result.cloned++;
        result.clonedBytes += stat.blocks * 512;
      } else {
        result.compressed++;
        result.compressedBytesSaved += (stat.blocks - ready.stat.blocks) * 512;
      }
    } finally {
      if (runtime) replacing(false);
    }
  }

  function flush(files, clone, runtime) {
    if (!files.length || stopped(runtime)) return;
    const volume = fs.statfsSync(base);
    if (volume.bavail * volume.bsize < 64 * MiB) throw new Error("low disk space");
    const dir = path.join(base, "batch-" + crypto.randomBytes(16).toString("hex"));
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      fs.writeFileSync(
        path.join(dir, ".items"),
        JSON.stringify(files.map((f) => path.basename(f.target))),
        { flag: "wx", mode: 0o600, flush: true },
      );
      const sources = files.map((file) => {
        const source = clone ? file.source : file;
        directory(stateDir, path.dirname(source.target));
        if (candidate(source.target)?.key !== source.key) throw new Error("source changed");
        return source.target;
      });
      runTool(
        clone ? "/bin/cp" : "/usr/bin/ditto",
        [clone ? "-c" : "--hfsCompression", ...sources, dir],
        options,
      );
      const parents = new Set();
      for (const file of files) {
        if (stopped(runtime)) break;
        replace(dir, file, clone, runtime);
        parents.add(path.dirname(file.target));
      }
      for (const parent of parents) sync(parent);
    } finally {
      discardBatch(base, dir);
    }
  }

  function batches(items, clone, runtime) {
    // The tools preserve basenames. Spread repeated names over separate batches.
    const buckets = [];
    for (const file of items) {
      const name = path.basename(file.target).normalize().toLowerCase();
      let bucket = buckets.find(
        (b) => !b.names.has(name) && b.items.length < 48 && b.size + file.stat.size <= MAX_BATCH,
      );
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      if (!bucket) buckets.push((bucket = { names: new Set(), items: [], size: 0 }));
      bucket.names.add(name);
      bucket.items.push(file);
      bucket.size += file.stat.size;
    }
    for (const batch of buckets) {
      if (stopped(runtime)) return;
      flush(batch.items, clone, runtime);
    }
  }

  visit(path.join(stateDir, "agents"), (profile, profileId) => {
    const dir = path.join(profile, "context-snapshots");
    if (!fs.existsSync(dir)) return;
    directory(stateDir, dir);
    assertPrivateDirectory(dir);
    const files = [];
    for (const name of fs.readdirSync(dir)) {
      if (stopped(false)) return;
      if (!name.endsWith(".json") || !SNAPSHOT_ID_PATTERN.test(name.slice(0, -5))) continue;
      const f = candidate(path.join(dir, name));
      if (!f || f.stat.mode !== 0o100600 || f.stat.size < 8192 || f.stat.blocks * 512 < f.stat.size)
        continue;
      try {
        parseContextSnapshot(checkedBytes(f), profileId, name.slice(0, -5));
        files.push(f);
      } catch {
        result.deferred++;
      }
    }
    batches(files, false, false);
  });

  visit(path.join(stateDir, "runtime-integration", "opencode"), (account) => {
    // Only ordinary dependency files in the same account can share blocks.
    // Never copy a profile, config, auth, lock file, native session or ledger.
    const samples = new Map();
    visit(account, (profile) =>
      visit(profile, (shard) => {
        if (stopped(true) || skip.has(shard) || !/^[0-9a-f]{64}$/u.test(path.basename(shard)))
          return;
        const catalog = path.join(shard, "cache", "opencode", "models.json");
        if (fs.existsSync(catalog)) {
          directory(stateDir, path.dirname(catalog));
          const f = candidate(catalog);
          if (f && f.stat.size >= 8192 && f.stat.blocks * 512 >= f.stat.size)
            batches([f], false, true);
        }
        const root = path.join(shard, "config", "opencode", "node_modules");
        if (!fs.existsSync(root) || stopped(true)) return;
        directory(stateDir, root);
        const entries = [];
        function walk(dir, depth) {
          if (depth > 32 || entries.length > 50_000) throw new Error("dependency tree too large");
          for (const child of fs.readdirSync(dir, { withFileTypes: true })) {
            if (stopped(true)) return;
            // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
            if (child.name.startsWith(".") || /[\x00-\x1f]/u.test(child.name)) continue;
            const target = path.join(dir, child.name);
            if (child.isDirectory()) {
              directory(stateDir, target);
              walk(target, depth + 1);
            } else if (child.isFile()) {
              const f = candidate(target, MAX_BATCH);
              if (f && !(f.stat.mode & 0o111)) entries.push(f);
            }
          }
        }
        walk(root, 0);
        if (!entries.length || stopped(true)) return;
        // Checkpoint small groups so a host starting halfway through a large
        // install does not cause the same prefix to be cloned on every retry.
        const fingerprint = (f) => (f.hash ??= hash(checkedBytes(f)));
        for (let i = 0; i < entries.length; i += 256) {
          if (stopped(true)) return;
          const group = entries.slice(i, i + 256);
          const receipt = path.join(
            base,
            hash(JSON.stringify([path.relative(stateDir, root), i])) + ".done",
          );
          const stamp = () =>
            hash(JSON.stringify(group.map((f) => [path.relative(root, f.target), f.key])));
          if (fs.lstatSync(receipt, { throwIfNoEntry: false })?.nlink === 2) {
            recoverInterruptedPrivateFile(receipt, { trustedRoot: stateDir });
          }
          const previous = fs.existsSync(receipt)
            ? readPrivateFile(receipt, { maxBytes: 64 }).toString()
            : null;
          const unchanged = previous === stamp();
          const copies = [];
          for (const file of group) {
            if (stopped(true)) return;
            const key = JSON.stringify([
              path.relative(root, file.target),
              file.stat.size,
              file.stat.mode,
              file.stat.gid,
            ]);
            const variants = samples.get(key);
            if (!variants) samples.set(key, [file]);
            else {
              const source =
                !unchanged && variants.find((v) => fingerprint(v) === fingerprint(file));
              if (source) copies.push({ ...file, source });
              else variants.push(file);
            }
          }
          if (!copies.length) continue;
          batches(copies, true, true);
          if (stopped(true)) return;
          for (const f of group) f.key = candidate(f.target, MAX_BATCH).key;
          atomicWritePrivateFile(receipt, stamp(), { trustedRoot: stateDir });
        }
      }),
    );
  });
  if (!stopped(false)) {
    atomicWritePrivateFile(
      path.join(base, "status.json"),
      JSON.stringify({
        checkedAt: Date.now(),
        pending: Boolean(result.deferred || stopped(true) || skip.size),
      }),
      { trustedRoot: stateDir },
    );
  }
  return result;
}

module.exports = { optimizeStorage };
