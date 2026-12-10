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
function watchDirectory(row, signal, ready, deliver) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    if (identity(row.resource) !== row.dirIdentity) fail("WATCH_SOURCE_DENIED");
    const watcher = fs.watch(row.resource, { recursive: true, signal });
    watcher.on("error", reject);
    watcher.on("close", resolve);
    watcher.on("change", (change, name) => {
      try {
        if (
          !name ||
          path.isAbsolute(name) ||
          name.split(path.sep).some((s) => !s || s.startsWith("."))
        )
          return;
        if (identity(row.resource) !== row.dirIdentity) fail("WATCH_SOURCE_DENIED");
        const parent = path.dirname(path.join(row.resource, name));
        if (!fs.existsSync(parent) || fs.realpathSync(parent) !== parent) return;
        if (row.provider === "obsidian" && !name.toLowerCase().endsWith(".md")) return;
        deliver({ id: randomUUID(), data: { name, change } });
      } catch (e) {
        watcher.close();
        reject(e);
      }
    });
    ready();
  });
}
module.exports = { authorizedDirectory, watchDirectory };
