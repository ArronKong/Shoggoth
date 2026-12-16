"use strict";

const fs = require("node:fs");
const { execFile, execFileSync } = require("node:child_process");
const { promisify } = require("node:util");
const { serviceError } = require("../security");

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu;
const isVolumeIdentity = (value) =>
  typeof value === "string" &&
  ((/^darwin-volume:[A-F0-9-]{36}$/u.test(value) && UUID.test(value.slice(14))) ||
    /^device:[0-9]+$/u.test(value));

// st_dev identifies the current mount. macOS can assign a different device
// number after reboot, so persistent authority uses the filesystem's UUID.
// The cache is process-local and keyed by the live device, never a saved dev.
function createMemoryVolumeIdentityResolver(options = {}) {
  const platform = options.platform || process.platform;
  const run = options.execFileSync || execFileSync;
  const runAsync = options.execFileAsync || promisify(execFile);
  const fileSystem = options.fs || fs;
  const cache = new Map();
  const limits = { encoding: "utf8", timeout: 2_000, maxBuffer: 64 * 1024 };
  const commandOptions = { ...limits, stdio: ["pipe", "pipe", "ignore"] };
  const deviceFor = (target) => {
    const lines = run("/bin/df", ["-P", target], commandOptions).trim().split(/\r?\n/u);
    const device = lines.at(-1)?.trim().split(/\s+/u)[0];
    if (!/^\/dev\/disk[0-9]+(?:s[0-9]+)*$/u.test(device || ""))
      throw new Error("Invalid filesystem device");
    return device;
  };
  const remember = (target, dev, plist) => {
    const uuid = run("/usr/bin/plutil", ["-extract", "VolumeUUID", "raw", "-o", "-", "-"], {
      ...commandOptions,
      input: plist,
    }).trim();
    if (!UUID.test(uuid) || fileSystem.lstatSync(target).dev !== dev)
      throw new Error("Filesystem identity changed");
    const identity = `darwin-volume:${uuid.toUpperCase()}`;
    cache.set(dev, identity);
    return identity;
  };
  const resolve = (target) => {
    const before = fileSystem.lstatSync(target);
    if (platform !== "darwin") return `device:${before.dev}`;
    if (cache.has(before.dev)) return cache.get(before.dev);
    try {
      const plist = run(
        "/usr/sbin/diskutil",
        ["info", "-plist", deviceFor(target)],
        commandOptions,
      );
      return remember(target, before.dev, plist);
    } catch {
      throw serviceError("MEMORY_VOLUME_IDENTITY_UNAVAILABLE", "无法验证记忆目录所在卷的身份");
    }
  };
  // diskutil can take hundreds of milliseconds. Overlap the read with store
  // initialization, but validate exactly as on a synchronous cache miss.
  resolve.prewarm = async (target) => {
    if (platform !== "darwin" || (options.execFileSync && !options.execFileAsync)) return;
    try {
      const { dev } = fileSystem.lstatSync(target);
      if (cache.has(dev)) return;
      const result = await runAsync(
        "/usr/sbin/diskutil",
        ["info", "-plist", deviceFor(target)],
        limits,
      );
      if (!cache.has(dev)) remember(target, dev, result.stdout);
    } catch {
      // No evidence was cached. Profile validation will use the normal lookup.
    }
  };
  return resolve;
}

module.exports = { createMemoryVolumeIdentityResolver, isVolumeIdentity };
