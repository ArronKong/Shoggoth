"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const MAX_OPEN_PATH_LENGTH = 4096;

// macOS bundle directories that LaunchServices executes/installs instead of
// opening as a regular folder in Finder.
const BLOCKED_BUNDLE_DIR_EXTS = Object.freeze(new Set([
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
]));

// Executable, script, installer, or launcher extensions that must never be
// launched directly via shell.openPath.
const BLOCKED_EXECUTABLE_FILE_EXTS = Object.freeze(new Set([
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
  ".pkg",
  ".mpkg",
  ".app",
  ".bundle",
  ".framework",
  ".prefpane",
  ".scpt",
  ".scptd",
  ".applescript",
  ".workflow",
  ".action",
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
]));

function isBlockedOpenPathExtension(target) {
  if (typeof target !== "string" || !target) return false;
  const trimmed = target.replace(/[/\\]+$/, "");
  const ext = path.extname(trimmed).toLowerCase();
  return BLOCKED_EXECUTABLE_FILE_EXTS.has(ext) || BLOCKED_BUNDLE_DIR_EXTS.has(ext);
}

function hasBundleDirectorySegment(realPath) {
  return realPath
    .split(path.sep)
    .some((segment) => segment && BLOCKED_BUNDLE_DIR_EXTS.has(path.extname(segment).toLowerCase()));
}

function defaultOpenFileRoots(options = {}) {
  const homeDir = path.resolve(options.homeDir || os.homedir());
  const userDataRoot = path.resolve(
    options.userDataRoot || path.join(homeDir, "Library", "Application Support", "Shoggoth"),
  );
  const stateDir = path.resolve(options.stateRoot || path.join(userDataRoot, "shoggoth-core"));
  const roots = [
    path.join(stateDir, "agents"),
    path.join(stateDir, "workspaces"),
    path.join(homeDir, ".openclaw"),
    path.join(homeDir, ".hermes"),
  ];
  if (Array.isArray(options.allowedFileRoots)) {
    for (const root of options.allowedFileRoots) {
      if (typeof root === "string" && root && !root.includes("\0")) {
        roots.push(path.resolve(root));
      }
    }
  }
  return roots;
}

function isInsideRealRoot(realTarget, rootPath) {
  let realRoot;
  try {
    realRoot = fs.realpathSync(rootPath);
  } catch {
    return false;
  }
  const relative = path.relative(realRoot, realTarget);
  return relative !== ""
    && relative !== ".."
    && !relative.startsWith(`..${path.sep}`)
    && !path.isAbsolute(relative);
}

/**
 * Validate a target path before passing it to Electron's shell.openPath.
 *
 * Allows:
 *  - Real directories (excluding macOS bundle directories such as .app/.pkg/.bundle/.framework/.prefPane)
 *  - Non-executable regular files inside allowlisted workspace or managed-file roots,
 *    with no executable permission bits and no executable/launcher extension.
 *
 * Expands leading ~/ before fs.realpathSync so symlinks to bundles or outside
 * allowlisted roots are caught.
 */
function resolveSafeOpenPath(target, options = {}) {
  if (
    typeof target !== "string"
    || !target
    || target.length > MAX_OPEN_PATH_LENGTH
    || /[\0\r\n]/.test(target)
  ) {
    return { ok: false, error: "missing or invalid path" };
  }

  const homeDir = path.resolve(options.homeDir || os.homedir());
  const expanded = target === "~" || target.startsWith("~/")
    ? path.join(homeDir, target.slice(1))
    : target;

  if (!path.isAbsolute(expanded)) {
    return { ok: false, error: "path must be absolute" };
  }

  let realPath;
  try {
    realPath = fs.realpathSync(expanded);
  } catch {
    return { ok: false, error: "path not found or inaccessible" };
  }

  let stat;
  try {
    stat = fs.statSync(realPath);
  } catch {
    return { ok: false, error: "path not found or inaccessible" };
  }

  if (hasBundleDirectorySegment(realPath)) {
    return { ok: false, error: "opening macOS bundles is not allowed" };
  }

  if (stat.isDirectory()) {
    return { ok: true, path: realPath, kind: "directory" };
  }

  if (!stat.isFile()) {
    return { ok: false, error: "unsupported file type" };
  }

  if ((stat.mode & 0o111) !== 0) {
    return { ok: false, error: "opening executable files is not allowed" };
  }

  const ext = path.extname(realPath).toLowerCase();
  if (BLOCKED_EXECUTABLE_FILE_EXTS.has(ext) || BLOCKED_BUNDLE_DIR_EXTS.has(ext)) {
    return { ok: false, error: "opening executable or launcher file types is not allowed" };
  }

  const roots = defaultOpenFileRoots(options);
  if (!roots.some((root) => isInsideRealRoot(realPath, root))) {
    return { ok: false, error: "file is outside allowed workspace or managed-file roots" };
  }

  return { ok: true, path: realPath, kind: "file" };
}

module.exports = {
  BLOCKED_BUNDLE_DIR_EXTS,
  BLOCKED_EXECUTABLE_FILE_EXTS,
  defaultOpenFileRoots,
  isBlockedOpenPathExtension,
  resolveSafeOpenPath,
};
