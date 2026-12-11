"use strict";
const { execFile, spawnSync } = require("node:child_process");
const path = require("node:path");
const { serviceError } = require("./security");

// These are the vendors' documented MCP entry points, not a general allowance
// for /Applications or /usr/local. Check the Apple signing chain at each launch.
const DESKTOP_PRESETS = Object.freeze([
  Object.freeze({
    command:
      "/Applications/Fantastical.app/Contents/Helpers/FantasticalMCP.app/Contents/MacOS/FantasticalMCP",
    args: Object.freeze([]),
    team: "85C27NK92C",
  }),
  Object.freeze({
    command: "/usr/local/bin/dayone",
    args: Object.freeze(["mcp"]),
    team: "5U8NS4GX82",
  }),
  Object.freeze({
    command: "/usr/local/bin/1password-mcp",
    args: Object.freeze([]),
    team: "2BUA8C4S2C",
  }),
  Object.freeze({
    command: "/usr/local/bin/gwscli",
    args: Object.freeze([]),
    team: "EQHXZ8M8AV",
    identifier: "gwscli",
  }),
]);

function desktopPreset(command, args) {
  // 1Password installs a PATH entry rather than documenting one absolute path.
  // Accept only that executable name with no arguments, then verify its vendor
  // signature below. Other binaries from the same publisher are not matched.
  const base =
    typeof command === "string" && path.isAbsolute(command) ? path.basename(command) : "";
  const knownCommand = ["1password-mcp", "gwscli"].includes(base)
    ? `/usr/local/bin/${base}`
    : command;
  return DESKTOP_PRESETS.find(
    (value) =>
      value.command === knownCommand &&
      Array.isArray(args) &&
      value.args.length === args.length &&
      value.args.every((arg, index) => args[index] === arg),
  );
}

function desktopPresetRequirement(preset) {
  // A TeamIdentifier string alone is insufficient: require an Apple-trusted
  // signature with the pinned publisher as well as the exact MCP arguments.
  return (
    `=anchor apple generic and certificate leaf[subject.OU] = "${preset.team}"` +
    (preset.identifier ? ` and identifier "${preset.identifier}"` : "")
  );
}

function validateDesktopPreset(command, args, realPath, options = {}) {
  const preset = desktopPreset(command, args);
  if (!preset || (options.platform || process.platform) !== "darwin")
    throw serviceError("MCP_SERVER_PATH_INVALID");
  const run = options.spawnSync || spawnSync;
  const requirement = desktopPresetRequirement(preset);
  let result;
  try {
    result = run(
      "/usr/bin/codesign",
      ["--verify", "--strict", "--test-requirement", requirement, realPath],
      {
        encoding: "utf8",
        timeout: 20000,
        maxBuffer: 64 * 1024,
      },
    );
  } catch {
    throw serviceError("MCP_SERVER_PATH_INVALID");
  }
  if (!result || result.error || result.status !== 0) throw serviceError("MCP_SERVER_PATH_INVALID");
}

function validateDesktopPresetAsync(command, args, realPath, options = {}) {
  const preset = desktopPreset(command, args);
  if (!preset || (options.platform || process.platform) !== "darwin") {
    return Promise.reject(serviceError("MCP_SERVER_PATH_INVALID"));
  }
  const run = options.execFile || execFile;
  const requirement = desktopPresetRequirement(preset);
  return new Promise((resolve, reject) => {
    try {
      run(
        "/usr/bin/codesign",
        ["--verify", "--strict", "--test-requirement", requirement, realPath],
        {
          encoding: "utf8",
          timeout: 20000,
          maxBuffer: 64 * 1024,
        },
        (error) => {
          if (error) reject(serviceError("MCP_SERVER_PATH_INVALID"));
          else resolve();
        },
      );
    } catch {
      reject(serviceError("MCP_SERVER_PATH_INVALID"));
    }
  });
}

module.exports = {
  DESKTOP_PRESETS,
  desktopPreset,
  validateDesktopPreset,
  validateDesktopPresetAsync,
};
