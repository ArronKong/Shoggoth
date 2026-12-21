"use strict";

// Locks ARCHITECTURE.md §6 rule 1: the UI, static-server and proxy branch on
// capabilities, not on backend or runtime names. Existing comparisons are a
// baseline that may only shrink. `--update` rewrites the baseline.
const test = require("node:test"),
  assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const BASELINE = path.join(__dirname, "backend-name-branch-baseline.json");
const UPDATE = "node scripts/backend-name-branch-ratchet-unit.cjs --update";
const SCOPE = ["app/static-server.js", "app/core/proxy-gateway.js", "app/manage-ui/src"];
// Backend ids, plus the native runtime ids that §8.1 keeps out of UI/static-server/proxy.
const NAMES = [
  "openclaw",
  "hermes",
  "shoggoth",
  "codex",
  "grok-build",
  "antigravity",
  "pi",
  "claude-code",
  "opencode",
  "deepseek-harness",
];
const LITERAL = `["'\`](?:${NAMES.join("|")})["'\`]`;
const BRANCH = new RegExp(
  `[!=]==?\\s*${LITERAL}|${LITERAL}\\s*[!=]==?|\\bcase\\s+${LITERAL}\\s*:`,
  "gu",
);

function countBranches() {
  const counts = {};
  const visit = (rel) => {
    const abs = path.join(ROOT, rel);
    if (fs.statSync(abs).isDirectory()) {
      for (const entry of fs.readdirSync(abs).sort()) {
        if (entry !== "node_modules" && entry !== "dist") visit(path.posix.join(rel, entry));
      }
    } else if (/\.(?:[cm]?js|tsx?)$/u.test(rel)) {
      const found = fs.readFileSync(abs, "utf8").match(BRANCH)?.length ?? 0;
      if (found) counts[rel] = found;
    }
  };
  SCOPE.forEach(visit);
  return counts;
}

if (process.argv.includes("--update")) {
  const counts = countBranches();
  fs.writeFileSync(BASELINE, `${JSON.stringify(counts, null, 2)}\n`);
  console.log(
    `Baseline: ${Object.values(counts).reduce((a, b) => a + b, 0)} comparisons in ${Object.keys(counts).length} files`,
  );
} else {
  const baseline = JSON.parse(fs.readFileSync(BASELINE, "utf8")),
    current = countBranches();
  const changed = (direction) =>
    [...new Set([...Object.keys(baseline), ...Object.keys(current)])]
      .filter((file) => Math.sign((current[file] ?? 0) - (baseline[file] ?? 0)) === direction)
      .map((file) => `  ${file}: ${baseline[file] ?? 0} -> ${current[file] ?? 0}`);

  test("the counter sees each comparison form once", () => {
    const sample = `a === "hermes"; 'openclaw' !== b; c == \`pi\`; switch (d) { case "codex": }
      const e = "hermes"; f === "pilot"; g === hermes;`;
    assert.equal(sample.match(BRANCH).length, 4);
  });

  test("UI, static-server and proxy add no backend or runtime name branches", () => {
    const added = changed(1);
    if (added.length)
      assert.fail(
        [
          "New backend/runtime name comparisons:",
          ...added,
          "Branch on a capability declared through the AgentBackend contract instead (ARCHITECTURE.md §6 rule 1).",
          `An authoritative identity check may stay: run \`${UPDATE}\` and say why in the commit.`,
        ].join("\n"),
      );
  });

  test("removed comparisons are locked into the baseline", () => {
    const removed = changed(-1);
    if (removed.length)
      assert.fail(
        [
          "Comparisons were removed:",
          ...removed,
          `Lock the improvement so the slack cannot be refilled: run \`${UPDATE}\`.`,
        ].join("\n"),
      );
  });
}
