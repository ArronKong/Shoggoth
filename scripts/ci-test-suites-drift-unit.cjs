"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {
  loadManifest,
  validateManifest,
  selectEntries,
  parseArgs,
  runCiTestSuites,
} = require("./run-ci-test-suites.cjs");

const ROOT = path.resolve(__dirname, "..");

function readRepoFixtures() {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const manifest = loadManifest();
  const ciYaml = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const coreScripts = JSON.parse(fs.readFileSync(path.join(ROOT, "scripts/core-test-scripts.json"), "utf8"));
  return { pkg, manifest, ciYaml, coreScripts };
}

function assertNoTestScriptDrift(pkgScripts, manifest) {
  const packageTestScripts = new Set(
    Object.keys(pkgScripts || {}).filter(name => name.startsWith("test:")),
  );
  const workflowScripts = new Set(Object.keys(manifest.ciWorkflowScripts || {}));
  const domainScripts = new Set(
    (manifest.domains || []).flatMap(domain => domain.coversScripts || []),
  );
  const excludedScripts = new Set(Object.keys(manifest.excludedScripts || {}));

  const seen = new Map();
  for (const [source, names] of [
    ["ciWorkflowScripts", workflowScripts],
    ["domains[*].coversScripts", domainScripts],
    ["excludedScripts", excludedScripts],
  ]) {
    for (const name of names) {
      if (seen.has(name)) {
        throw new Error(
          `Test script "${name}" is registered in both ${seen.get(name)} and ${source} in scripts/ci-test-suites.json`,
        );
      }
      seen.set(name, source);
    }
  }

  const missing = [...packageTestScripts].filter(name => !seen.has(name)).sort();
  if (missing.length) {
    throw new Error(
      `Unaccounted package.json test:* script(s): ${missing.join(", ")}. `
      + "Add each script to scripts/ci-test-suites.json (under domains, ciWorkflowScripts, or excludedScripts with a reason).",
    );
  }

  const stale = [...seen.keys()].filter(name => !packageTestScripts.has(name)).sort();
  if (stale.length) {
    throw new Error(
      `Stale script(s) in scripts/ci-test-suites.json not found in package.json: ${stale.join(", ")}. `
      + "Remove them from scripts/ci-test-suites.json.",
    );
  }

  for (const [name, meta] of Object.entries(manifest.excludedScripts || {})) {
    if (!meta || typeof meta.category !== "string" || !meta.category.trim()
      || typeof meta.reason !== "string" || !meta.reason.trim()) {
      throw new Error(`Excluded script "${name}" in scripts/ci-test-suites.json must specify non-empty category and reason`);
    }
  }
}

test("every package.json test:* script is accounted for in scripts/ci-test-suites.json", () => {
  const { pkg, manifest } = readRepoFixtures();
  assert.doesNotThrow(() => validateManifest(manifest, { root: ROOT }));
  assert.doesNotThrow(() => assertNoTestScriptDrift(pkg.scripts, manifest));
});

test("adding an unaccounted dummy test:example script fails the drift guard with an actionable error", () => {
  const { pkg, manifest } = readRepoFixtures();
  const mutatedScripts = { ...pkg.scripts, "test:example": "node --test scripts/example-unit.cjs" };
  assert.throws(
    () => assertNoTestScriptDrift(mutatedScripts, manifest),
    error => {
      assert.match(error.message, /test:example/u);
      assert.match(error.message, /scripts\/ci-test-suites\.json/u);
      return true;
    },
  );
});

test("manifest entries are deduplicated and do not overlap existing CI workflow, test:core, or test:memory-core files", () => {
  const { pkg, manifest, ciYaml, coreScripts } = readRepoFixtures();
  const existingCiFiles = new Set([
    ...[...ciYaml.matchAll(/scripts\/([a-z0-9._-]+\.(?:cjs|mjs|py))/gi)].map(m => m[1]),
    ...coreScripts,
  ]);
  for (const scriptName of ["test:memory-core", "test:hooks", "test:hooks:pi", "test:mcp-connectors", "test:mcp-connectors:history", "test:icons:ui", "test:icons:brand"]) {
    for (const match of (pkg.scripts[scriptName] || "").matchAll(/scripts\/([a-z0-9._-]+\.(?:cjs|mjs|py))/gi)) {
      existingCiFiles.add(match[1]);
    }
  }

  const seen = new Set();
  for (const domain of manifest.domains) {
    for (const entry of domain.entries) {
      assert.equal(seen.has(entry.script), false, `duplicate manifest script: ${entry.script}`);
      seen.add(entry.script);
      assert.equal(
        existingCiFiles.has(entry.script),
        false,
        `manifest script scripts/${entry.script} duplicates an existing CI workflow/core/memory-core file`,
      );
    }
  }

  for (const [scriptFile, reason] of Object.entries(manifest.knownLinuxBlockers || {})) {
    assert.equal(typeof reason, "string");
    assert.ok(reason.trim().length > 0, `knownLinuxBlockers.${scriptFile} must include a reason`);
    assert.equal(
      fs.statSync(path.join(ROOT, "scripts", scriptFile), { throwIfNoEntry: false })?.isFile(),
      true,
      `knownLinuxBlockers references missing script: scripts/${scriptFile}`,
    );
  }
});

test(".github/workflows/ci.yml preserves release job names and wires manifest runner, drift guard, and apple-device", () => {
  const { manifest, ciYaml } = readRepoFixtures();
  assert.match(ciYaml, /^\s{2}isolated-checks:\s*$/mu);
  assert.match(ciYaml, /^\s{2}macos-hook-checks:\s*$/mu);
  assert.match(ciYaml, /npm run build:apple-device/u);
  assert.match(ciYaml, /npm run test:apple-device/u);
  assert.match(ciYaml, /MANAGED_HOST_FIXTURE_NODE=/u);
  assert.match(ciYaml, /MANAGED_HOST_FIXTURE_PYTHON=/u);

  for (const [scriptName, meta] of Object.entries(manifest.ciWorkflowScripts)) {
    if (meta.aliasOf) continue;
    assert.ok(
      ciYaml.includes(`npm run ${scriptName}`),
      `ciWorkflowScripts entry "${scriptName}" is not invoked via "npm run ${scriptName}" in .github/workflows/ci.yml`,
    );
  }
});

test("runCiTestSuites preserves exit, signal, and spawn failures without masking subsequent scripts", () => {
  const sampleManifest = {
    domains: [
      {
        name: "sample",
        entries: [
          { script: "core-test-runner-unit.cjs", runner: "node-test" },
          { script: "ci-test-suites-drift-unit.cjs", runner: "node-test" },
        ],
      },
    ],
  };

  for (const failed of [{ status: 1 }, { status: null, signal: "SIGTERM" }, { status: 0, error: new Error("spawn failed") }]) {
    const called = [];
    const passed = runCiTestSuites(sampleManifest, {
      root: ROOT,
      log() {},
      run(command, args) {
        assert.equal(command, process.execPath);
        assert.equal(args[0], "--test");
        called.push(args[1]);
        return called.length === 1 ? failed : { status: 0 };
      },
    });
    assert.equal(passed, false);
    assert.equal(called.length, 2, "a failure must not hide subsequent scripts' outcomes");
  }

  assert.equal(runCiTestSuites(sampleManifest, { root: ROOT, log() {}, run: () => ({ status: 0 }) }), true);
});

test("validateManifest, selectEntries, and parseArgs reject invalid manifests, unknown domains, and bad flags", () => {
  const invalidManifests = [
    null,
    { domains: [] },
    { domains: [{ name: "Bad Name", entries: [{ script: "core-test-runner-unit.cjs", runner: "node" }] }] },
    { domains: [{ name: "dup", entries: [{ script: "core-test-runner-unit.cjs", runner: "node" }, { script: "core-test-runner-unit.cjs", runner: "node" }] }] },
    { domains: [{ name: "missing", entries: [{ script: "does-not-exist-unit.cjs", runner: "node" }] }] },
    { domains: [{ name: "escape", entries: [{ script: "../package.json", runner: "node" }] }] },
    { domains: [{ name: "bad-runner", entries: [{ script: "core-test-runner-unit.cjs", runner: "bash" }] }] },
  ];
  for (const bad of invalidManifests) {
    assert.throws(() => validateManifest(bad, { root: ROOT }));
  }

  const { manifest } = readRepoFixtures();
  assert.throws(() => selectEntries(manifest, { domains: ["nonexistent-domain"] }), /Unknown CI test domain/u);
  assert.deepEqual(parseArgs(["--domain", "chat-secrets,managed-hosts"]), {
    list: false,
    domains: ["chat-secrets", "managed-hosts"],
  });
  assert.throws(() => parseArgs(["--unknown"]), /Unknown argument/u);
});

module.exports = { assertNoTestScriptDrift };
