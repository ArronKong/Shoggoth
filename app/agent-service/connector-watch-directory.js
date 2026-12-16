"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { fail } = require("./condition-watch-protocol");
const inside = (root, p) => p === root || p.startsWith(root + path.sep);
function identity(dir) {
  const stat = fs.lstatSync(dir, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || fs.realpathSync(dir) !== dir)
    fail("WATCH_SOURCE_DENIED");
  return stat.dev + ":" + stat.ino;
}
async function authorizedDirectory(row, manager, paths, signal) {
  const root = row.resource;
  if (
    typeof root !== "string" ||
    !path.isAbsolute(root) ||
    path.normalize(root) !== root ||
    root === path.parse(root).root ||
    root === paths.homeDir ||
    root.split(path.sep).some((s) => s.startsWith(".")) ||
    [paths.stateDir, paths.cacheDir, paths.runtimeDir, path.join(paths.homeDir, "Library")]
      .filter(Boolean)
      .some((p) => inside(p, root) || inside(root, p))
  )
    fail("WATCH_SOURCE_DENIED");
  const call = (tool, args) => manager.callTool(row.serverId, tool, args, { signal });
  let approved;
  if (row.provider === "filesystem") {
    const result = await call("list_allowed_directories", {});
    approved =
      result?.isError !== true &&
      result.content
        ?.filter((x) => x.type === "text")
        .some((x) =>
          x.text
            .split(/\r?\n/u)
            .filter((p) => path.isAbsolute(p))
            .some((p) => inside(p, root)),
        );
  } else {
    // The installed official bridge uses Obsidian's own vault selection and path.
    const result = await call("vault_info", { vault: row.vault });
    const content = result?.isError !== true && result.content?.find((x) => x.type === "text");
    let data;
    try {
      data = JSON.parse(content.text).data;
    } catch {}
    const verified =
      data?.path ??
      data?.output
        ?.split(/\r?\n/u)
        .map((line) => line.match(/^\s*path[\s:\t]+(\/.*)$/iu)?.[1])
        .find(Boolean);
    approved = typeof verified === "string" && path.isAbsolute(verified) && inside(verified, root);
  }
  if (!approved) fail("WATCH_SOURCE_DENIED");
  return identity(root);
}
function allowedName(row, name) {
  return (
    typeof name === "string" &&
    name &&
    !path.isAbsolute(name) &&
    name.split(path.sep).every((part) => part && !part.startsWith(".")) &&
    (row.provider !== "obsidian" || name.toLowerCase().endsWith(".md"))
  );
}
function checkRoot(row) {
  if (identity(row.resource) !== row.dirIdentity) fail("WATCH_SOURCE_DENIED");
}

// macOS can omit changes immediately after fs.watch returns. Compare two
// bounded sets of direct children only during startup. Never open a file,
// follow a link, or infer additions/deletions from an incomplete listing.
const STARTUP_LIMIT = 512;
const version = (stat) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
async function startupFiles(row, signal) {
  checkRoot(row);
  const files = new Map();
  let count = 0;
  try {
    const before = await fs.promises.lstat(row.resource, { bigint: true });
    if (!before.isDirectory() || before.dev + ":" + before.ino !== row.dirIdentity) return null;
    const dir = await fs.promises.opendir(row.resource);
    for await (const entry of dir) {
      if (signal.aborted || ++count > STARTUP_LIMIT) return null;
      if (!entry.isFile() || !allowedName(row, entry.name)) continue;
      checkRoot(row);
      const stat = await fs.promises.lstat(path.join(row.resource, entry.name), { bigint: true });
      if (!stat.isFile()) return null;
      files.set(entry.name, version(stat));
    }
    if (version(await fs.promises.lstat(row.resource, { bigint: true })) !== version(before))
      return null;
  } catch {
    return null;
  }
  checkRoot(row);
  return files;
}

async function watchDirectory(row, signal, ready, deliver) {
  signal.throwIfAborted();
  const baseline = process.platform === "darwin" ? await startupFiles(row, signal) : null;
  if (signal.aborted) return;
  checkRoot(row);
  return new Promise((resolve, reject) => {
    const watcher = fs.watch(row.resource, { recursive: true, signal });
    let stopped = false,
      timer,
      starting = !!baseline;
    const seen = new Map();
    const finishStartup = () => {
      starting = false;
      seen.clear();
      baseline?.clear();
    };
    const stop = (error) => {
      if (stopped) return;
      stopped = true;
      clearTimeout(timer);
      finishStartup();
      if (error) {
        watcher.close();
        reject(error);
      } else resolve();
    };
    function emit(change, name, expected) {
      if (
        stopped ||
        signal.aborted ||
        (expected !== undefined && !starting) ||
        !allowedName(row, name)
      )
        return;
      checkRoot(row);
      const parent = path.dirname(path.join(row.resource, name));
      if (!fs.existsSync(parent) || fs.realpathSync(parent) !== parent) return;
      if (starting && parent === row.resource) {
        const stat = fs.lstatSync(path.join(parent, name), { bigint: true, throwIfNoEntry: false });
        if (stat && !stat.isFile()) {
          // Directory events have no file version. Forward native changes
          // separately and never mistake an existing directory for a deletion.
          if (expected !== undefined) return;
          seen.delete(name);
        } else {
          const current = stat ? version(stat) : null;
          if (expected !== undefined && expected !== current) return;
          if (seen.get(name) === current) return;
          if (seen.size < STARTUP_LIMIT || seen.has(name)) seen.set(name, current);
          else finishStartup();
        }
      }
      deliver({ id: randomUUID(), data: { name, change } });
    }
    watcher.on("error", stop);
    watcher.on("close", () => stop());
    watcher.on("change", (change, name) => {
      try {
        emit(change, name);
      } catch (error) {
        stop(error);
      }
    });
    async function reconcile() {
      const files = await startupFiles(row, signal);
      if (stopped || signal.aborted || !starting) return;
      checkRoot(row);
      if (files) {
        for (const [name, stamp] of files) {
          if (baseline.get(name) !== stamp)
            emit(baseline.has(name) ? "change" : "rename", name, stamp);
        }
        for (const name of baseline.keys()) if (!files.has(name)) emit("rename", name, null);
      }
      baseline.clear();
      if (!stopped && starting) timer = setTimeout(finishStartup, 500);
    }
    const announce = () => {
      if (stopped || signal.aborted) return;
      try {
        checkRoot(row);
        ready();
        if (!stopped && starting) timer = setTimeout(() => reconcile().catch(stop), 250);
      } catch (error) {
        stop(error);
      }
    };
    // A synchronous ready callback can run before the native FSEvents
    // stream is active. Keep listening while it starts, including on abort.
    if (process.platform === "darwin") timer = setTimeout(announce, 75);
    else announce();
  });
}
module.exports = { authorizedDirectory, watchDirectory };
