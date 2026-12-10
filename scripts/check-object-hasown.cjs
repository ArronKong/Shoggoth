#!/usr/bin/env node
"use strict";

// Guard against reintroducing Object.prototype.hasOwnProperty.call( in app/.
// Runtime and TypeScript configs target ES2022 where Object.hasOwn(obj, prop) is built in.
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const LEGACY_PATTERN = "Object.prototype.hasOwnProperty.call(";
const EXCLUDED_DIRS = new Set(["node_modules", "dist"]);
const EXCLUDED_APP_FILES = new Set(["agent-service/shoggoth-memory/core.cjs"]);

function findLegacyHasOwnPropertyCalls({ root = ROOT } = {}) {
  const appDir = path.join(path.resolve(root), "app");
  if (!fs.statSync(appDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`Expected app/ directory at ${appDir}`);
  }

  const findings = [];

  function walk(dir) {
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(entry.name)) continue;
        walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      const relFromApp = path.relative(appDir, fullPath).split(path.sep).join("/");
      if (EXCLUDED_APP_FILES.has(relFromApp)) continue;

      const bytes = fs.readFileSync(fullPath);
      if (!bytes.includes(LEGACY_PATTERN)) continue;

      const lines = bytes.toString("utf8").split(/\r?\n/u);
      for (let i = 0; i < lines.length; i += 1) {
        if (lines[i].includes(LEGACY_PATTERN)) {
          findings.push({
            file: `app/${relFromApp}`,
            line: i + 1,
            snippet: lines[i].trim(),
          });
        }
      }
    }
  }

  walk(appDir);
  return findings;
}

function runObjectHasOwnCheck({ root = ROOT, log = console.log, error = console.error } = {}) {
  const findings = findLegacyHasOwnPropertyCalls({ root });
  if (findings.length > 0) {
    error(
      `Found ${findings.length} legacy Object.prototype.hasOwnProperty.call( occurrence(s) in app/. `
      + "Use Object.hasOwn(obj, prop) instead:",
    );
    for (const finding of findings) {
      error(`  ${finding.file}:${finding.line}: ${finding.snippet}`);
    }
    return false;
  }
  log("Object.hasOwn guard: PASS (0 legacy Object.prototype.hasOwnProperty.call occurrences in app/)");
  return true;
}

if (require.main === module) {
  const rootArgIndex = process.argv.indexOf("--root");
  const root = rootArgIndex >= 0 && process.argv[rootArgIndex + 1]
    ? process.argv[rootArgIndex + 1]
    : ROOT;
  try {
    process.exitCode = runObjectHasOwnCheck({ root }) ? 0 : 1;
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  }
}

module.exports = {
  EXCLUDED_APP_FILES,
  EXCLUDED_DIRS,
  LEGACY_PATTERN,
  findLegacyHasOwnPropertyCalls,
  runObjectHasOwnCheck,
};
