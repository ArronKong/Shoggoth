#!/usr/bin/env node
"use strict";

// A reviewed offline manifest runner, never a glob over scripts/.
// Modeled on scripts/core-tests.cjs to keep offline CI coverage explicit and deterministic.
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const DEFAULT_MANIFEST_PATH = path.join(__dirname, "ci-test-suites.json");
const VALID_RUNNERS = new Set(["node", "node-test", "python3"]);
const SCRIPT_NAME_RE = /^[a-z0-9._-]+\.(?:cjs|mjs|py)$/u;
const DOMAIN_NAME_RE = /^[a-z0-9-]+$/u;
const DEFAULT_TIMEOUT_MS = 180_000;

function loadManifest(manifestPath = DEFAULT_MANIFEST_PATH) {
  return JSON.parse(fs.readFileSync(manifestPath, "utf8"));
}

function validateManifest(manifest, { root = ROOT } = {}) {
  if (!manifest || typeof manifest !== "object" || !Array.isArray(manifest.domains) || !manifest.domains.length) {
    throw new Error("CI test suites manifest must define a non-empty domains array");
  }
  const seenDomains = new Set();
  const seenScripts = new Set();
  for (const domain of manifest.domains) {
    if (!domain || typeof domain.name !== "string" || !DOMAIN_NAME_RE.test(domain.name)) {
      throw new Error(`CI test suites manifest contains invalid domain name: ${String(domain?.name)}`);
    }
    if (seenDomains.has(domain.name)) {
      throw new Error(`CI test suites manifest contains duplicate domain: ${domain.name}`);
    }
    seenDomains.add(domain.name);
    if (!Array.isArray(domain.entries) || !domain.entries.length) {
      throw new Error(`CI test suites manifest domain "${domain.name}" must contain non-empty entries`);
    }
    for (const entry of domain.entries) {
      if (!entry || typeof entry.script !== "string" || !SCRIPT_NAME_RE.test(entry.script) || entry.script.includes("..")) {
        throw new Error(`CI test suites manifest contains invalid script name: ${String(entry?.script)}`);
      }
      if (!VALID_RUNNERS.has(entry.runner)) {
        throw new Error(`CI test suites manifest contains unsupported runner "${String(entry.runner)}" for ${entry.script}`);
      }
      if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some(arg => typeof arg !== "string"))) {
        throw new Error(`CI test suites manifest contains invalid args for ${entry.script}`);
      }
      const key = `${entry.script}\0${(entry.args || []).join("\0")}`;
      if (seenScripts.has(key)) {
        throw new Error(`CI test suites manifest contains duplicate entry: ${entry.script}`);
      }
      seenScripts.add(key);
      const scriptPath = path.join(root, "scripts", entry.script);
      if (!fs.statSync(scriptPath, { throwIfNoEntry: false })?.isFile()) {
        throw new Error(`CI test suites manifest references missing script: scripts/${entry.script}`);
      }
    }
  }
  return true;
}

function selectEntries(manifest, { domains = [] } = {}) {
  if (!domains.length) {
    return manifest.domains.flatMap(domain =>
      domain.entries.map(entry => ({ ...entry, domain: domain.name })));
  }
  const byName = new Map(manifest.domains.map(domain => [domain.name, domain]));
  const selected = [];
  const addedDomains = new Set();
  for (const rawName of domains) {
    const name = rawName.trim();
    if (!name) continue;
    const domain = byName.get(name);
    if (!domain) {
      const available = manifest.domains.map(item => item.name).join(", ");
      throw new Error(`Unknown CI test domain "${name}". Available domains: ${available}`);
    }
    if (addedDomains.has(name)) continue;
    addedDomains.add(name);
    for (const entry of domain.entries) {
      selected.push({ ...entry, domain: domain.name });
    }
  }
  if (!selected.length) {
    throw new Error("No CI test domains selected");
  }
  return selected;
}

function buildCommand(entry, env) {
  const scriptRel = path.join("scripts", entry.script);
  const extraArgs = entry.args || [];
  if (entry.runner === "node-test") {
    return { command: process.execPath, args: ["--test", scriptRel, ...extraArgs] };
  }
  if (entry.runner === "python3") {
    return { command: env.MANAGED_HOST_FIXTURE_PYTHON || "python3", args: ["-B", scriptRel, ...extraArgs] };
  }
  return { command: process.execPath, args: [scriptRel, ...extraArgs] };
}

function buildChildEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  if (!env.MANAGED_HOST_FIXTURE_NODE) env.MANAGED_HOST_FIXTURE_NODE = process.execPath;
  if (!env.SHOGGOTH_TEST_OPENCLAW_NODE) env.SHOGGOTH_TEST_OPENCLAW_NODE = env.MANAGED_HOST_FIXTURE_NODE;
  if (!env.MANAGED_HOST_FIXTURE_PYTHON) env.MANAGED_HOST_FIXTURE_PYTHON = "python3";
  return env;
}

function parseArgs(argv) {
  const options = { list: false, domains: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") {
      options.list = true;
    } else if (arg === "--domain") {
      const value = argv[i + 1];
      if (!value || value.startsWith("-")) {
        throw new Error("Usage: node scripts/run-ci-test-suites.cjs [--list] [--domain <name>[,<name>...]]");
      }
      options.domains.push(...value.split(",").map(s => s.trim()).filter(Boolean));
      i += 1;
    } else if (arg.startsWith("--domain=")) {
      options.domains.push(...arg.slice("--domain=".length).split(",").map(s => s.trim()).filter(Boolean));
    } else {
      throw new Error(`Unknown argument "${arg}". Usage: node scripts/run-ci-test-suites.cjs [--list] [--domain <name>[,<name>...]]`);
    }
  }
  return options;
}

function runCiTestSuites(manifest, {
  root = ROOT,
  domains = [],
  run = spawnSync,
  log = console.log,
  env = process.env,
} = {}) {
  validateManifest(manifest, { root });
  const entries = selectEntries(manifest, { domains });
  const childEnv = buildChildEnv(env);
  const results = [];
  const startedAll = Date.now();

  for (const entry of entries) {
    const { command, args } = buildCommand(entry, childEnv);
    const label = `${entry.domain}/${entry.script}`;
    log(`CI-SUITE START ${label}`);
    const startedAt = Date.now();
    const result = run(command, args, {
      cwd: root,
      env: childEnv,
      stdio: "inherit",
      timeout: entry.timeoutMs || DEFAULT_TIMEOUT_MS,
    });
    const durationMs = Date.now() - startedAt;
    const passed = result.status === 0 && !result.signal && !result.error;
    results.push({ domain: entry.domain, script: entry.script, passed, durationMs });
    log(`CI-SUITE ${passed ? "PASS" : "FAIL"} ${label} (${durationMs}ms)`);
  }

  const passedCount = results.filter(row => row.passed).length;
  const totalDurationMs = Date.now() - startedAll;
  log(`CI-SUITE RESULT ${passedCount}/${results.length} scripts passed in ${totalDurationMs}ms`);
  return results.every(row => row.passed);
}

if (require.main === module) {
  try {
    const options = parseArgs(process.argv.slice(2));
    const manifest = loadManifest();
    validateManifest(manifest);
    if (options.list) {
      for (const domain of manifest.domains) {
        console.log(`${domain.name} (${domain.entries.length} scripts): ${domain.description}`);
        console.log(`  covers: ${(domain.coversScripts || []).join(", ")}`);
      }
      process.exitCode = 0;
    } else {
      process.exitCode = runCiTestSuites(manifest, { domains: options.domains }) ? 0 : 1;
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = {
  DEFAULT_MANIFEST_PATH,
  loadManifest,
  validateManifest,
  selectEntries,
  parseArgs,
  runCiTestSuites,
};
