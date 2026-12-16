"use strict";
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

function buildBridge(name) {
  if (process.platform !== "darwin") return;
  const root = path.resolve(__dirname, "..");
  if (!["companion-glass", "companion-ax"].includes(name)) throw Error("Unknown companion bridge");
  const source = path.join(root, "resources", name, name + ".m");
  const target = path.join(root, ".vendor", name, name + ".node");
  const headers = [
    process.env.SHOGGOTH_NODE_HEADERS,
    path.resolve(path.dirname(process.execPath), "../include/node"),
    "/opt/homebrew/include/node",
    "/usr/local/include/node",
    path.join(
      process.env.HOME || "",
      "Library/Caches/node-gyp",
      process.versions.node,
      "include/node",
    ),
    path.join(process.env.HOME || "", ".cache/node-gyp", process.versions.node, "include/node"),
  ].find((dir) => dir && fs.existsSync(path.join(dir, "node_api.h")));
  if (!headers)
    throw new Error(
      "Set SHOGGOTH_NODE_HEADERS to the Node include directory containing node_api.h",
    );
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + "." + process.pid;
  try {
    execFileSync(
      "/usr/bin/xcrun",
      [
        "--sdk",
        "macosx",
        "clang",
        "-arch",
        "arm64",
        "-arch",
        "x86_64",
        "-mmacosx-version-min=13.0",
        "-Os",
        "-fobjc-arc",
        "-fstack-protector-strong",
        "-Wall",
        "-Wextra",
        "-Werror",
        "-DNAPI_VERSION=8",
        "-I",
        headers,
        "-bundle",
        "-undefined",
        "dynamic_lookup",
        "-framework",
        "AppKit",
        "-framework",
        name === "companion-glass" ? "QuartzCore" : "ApplicationServices",
        source,
        "-o",
        temp,
      ],
      { stdio: "inherit", timeout: 120000 },
    );
    const archs = execFileSync("/usr/bin/lipo", ["-archs", temp], { encoding: "utf8" })
      .trim()
      .split(/\s+/)
      .sort();
    if (archs.join(",") !== "arm64,x86_64")
      throw new Error("Incomplete companion bridge architectures");
    fs.renameSync(temp, target);
    console.log("PASS " + name + " bridge (arm64, x86_64)");
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
if (require.main === module) buildBridge(process.argv[2]);
module.exports = { buildBridge };
