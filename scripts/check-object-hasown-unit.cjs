"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  findLegacyHasOwnPropertyCalls,
  runObjectHasOwnCheck,
} = require("./check-object-hasown.cjs");

const SCRIPT_PATH = path.resolve(__dirname, "check-object-hasown.cjs");

function writeFixtureFile(root, relPath, content) {
  const fullPath = path.join(root, relPath);
  fs.mkdirSync(path.dirname(fullPath), { recursive: true });
  fs.writeFileSync(fullPath, content, "utf8");
}

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-object-hasown-guard-"));
try {
  // 1. Clean tree with Object.hasOwn and excluded paths containing legacy calls passes.
  writeFixtureFile(scratch, "app/clean.js", "export const ok = (o, k) => Object.hasOwn(o, k);\n");
  writeFixtureFile(
    scratch,
    "app/node_modules/pkg/index.js",
    "export const legacy = (o, k) => Object.prototype.hasOwnProperty.call(o, k);\n",
  );
  writeFixtureFile(
    scratch,
    "app/manage-ui/dist/bundle.js",
    "var x = Object.prototype.hasOwnProperty.call(a, b);\n",
  );
  writeFixtureFile(
    scratch,
    "app/agent-service/shoggoth-memory/core.cjs",
    "module.exports = (o, k) => Object.prototype.hasOwnProperty.call(o, k);\n",
  );

  assert.deepEqual(findLegacyHasOwnPropertyCalls({ root: scratch }), []);
  const logs = [];
  const errors = [];
  assert.equal(
    runObjectHasOwnCheck({ root: scratch, log: (m) => logs.push(m), error: (m) => errors.push(m) }),
    true,
  );
  assert.equal(errors.length, 0);
  assert.match(logs[0], /PASS/u);

  const passCli = spawnSync(process.execPath, [SCRIPT_PATH, "--root", scratch], { encoding: "utf8" });
  assert.equal(passCli.status, 0, passCli.stderr);

  // 2. Adding a legacy call under app/ fails with file path, line number, and Object.hasOwn guidance.
  writeFixtureFile(
    scratch,
    "app/core/legacy-fixture.js",
    [
      "const ok = Object.hasOwn(obj, 'a');",
      "const badSingle = Object.prototype.hasOwnProperty.call(obj, 'b');",
      "const badMulti = Object.prototype.hasOwnProperty.call(",
      "  obj,",
      "  'c',",
      ");",
    ].join("\n") + "\n",
  );

  const findings = findLegacyHasOwnPropertyCalls({ root: scratch });
  assert.equal(findings.length, 2);
  assert.equal(findings[0].file, "app/core/legacy-fixture.js");
  assert.equal(findings[0].line, 2);
  assert.equal(findings[1].file, "app/core/legacy-fixture.js");
  assert.equal(findings[1].line, 3);

  const failCli = spawnSync(process.execPath, [SCRIPT_PATH, "--root", scratch], { encoding: "utf8" });
  assert.notEqual(failCli.status, 0);
  assert.match(failCli.stderr, /Object\.hasOwn/u);
  assert.match(failCli.stderr, /app\/core\/legacy-fixture\.js:2:/u);
  assert.match(failCli.stderr, /app\/core\/legacy-fixture\.js:3:/u);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}

console.log("Object.hasOwn CI guard unit test: PASS");
