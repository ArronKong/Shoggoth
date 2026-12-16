"use strict";

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

// Finder treats these directories as launchable bundles rather than ordinary folders.
const BUNDLES = new Set([
  ".app",
  ".pkg",
  ".mpkg",
  ".bundle",
  ".framework",
  ".prefpane",
  ".plugin",
  ".kext",
  ".xpc",
  ".appex",
  ".qlgenerator",
  ".saver",
  ".wdgt",
  ".workflow",
  ".action",
  ".scptd",
]);
const LAUNCHERS = new Set([
  ".command",
  ".terminal",
  ".sh",
  ".bash",
  ".zsh",
  ".csh",
  ".ksh",
  ".fish",
  ".tool",
  ".dmg",
  ".scpt",
  ".applescript",
  ".inetloc",
  ".webloc",
  ".fileloc",
  ".mobileconfig",
  ".exe",
  ".bat",
  ".cmd",
  ".com",
  ".msi",
  ".ps1",
  ".vbs",
  ".jar",
  ".jnlp",
  ".desktop",
]);

function extension(name) {
  return path.extname(name.trimEnd()).toLowerCase();
}

function mustReveal(target, isDirectory) {
  return (
    target.split(path.sep).some((part) => BUNDLES.has(extension(part))) ||
    (!isDirectory && LAUNCHERS.has(extension(target)))
  );
}

// Check both names, then pass only the resolved target to the host. Ordinary
// documents and custom workspaces may live outside Shoggoth's managed folders.
async function resolveHostOpenPath(target, homeDir = os.homedir()) {
  if (typeof target !== "string" || !target || target.length > 4096 || /[\0\r\n]/u.test(target))
    return null;
  const absolute =
    target === "~" || target.startsWith("~/") ? path.join(homeDir, target.slice(1)) : target;
  if (!path.isAbsolute(absolute)) return null;
  try {
    const resolved = await fs.realpath(absolute);
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory() && !stat.isFile()) return null;
    const revealOnly =
      (stat.isFile() && (stat.mode & 0o111) !== 0) ||
      mustReveal(absolute, stat.isDirectory()) ||
      mustReveal(resolved, stat.isDirectory());
    return { path: resolved, revealOnly };
  } catch {
    return null;
  }
}

module.exports = { resolveHostOpenPath };
