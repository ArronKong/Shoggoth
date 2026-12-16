#!/usr/bin/env node
"use strict";

// Manual public-source smoke only. No GitHub token, model, notifications or
// mutations. Omitted from the offline test manifest. No diff text is logged.
const assert = require("node:assert/strict");
const {
  normalizePullSource,
  readPullHead,
  readPullReview,
} = require("../app/agent-service/follow-up-github");

async function main() {
  const [owner, repo, number, ...requiredChecks] = process.argv.slice(2);
  if (!requiredChecks.length || !/^[1-9][0-9]*$/u.test(number)) {
    throw Error("Usage: node scripts/follow-up-github-live.cjs owner repo PR 'exact check name'");
  }
  const source = normalizePullSource({
    kind: "github_pr",
    owner,
    repo,
    number: Number(number),
    requiredChecks,
  });
  let reads = 0;
  const signal = AbortSignal.timeout(20_000);
  const context = {
    read: async (tool, operation) => {
      assert.ok(++reads <= 5);
      console.log("Read", tool);
      return operation(signal);
    },
  };
  const head = await readPullHead(source, context);
  const result = await readPullReview(source, head, context);
  const latest = await readPullHead(source, context);
  assert.deepEqual(latest, head, "The pull request changed during verification");
  console.log(
    JSON.stringify({
      url: head.url,
      state: head.state,
      commit: head.sha,
      files: result.diff.length,
      passed: result.checks.filter((check) => check.passed).length,
      required: requiredChecks.length,
      reads,
    }),
  );
  assert.equal(head.state, "open", "Pick an open PR to verify the comparison");
  assert.equal(result.ready, true, "A required check is missing or has not passed");
  assert.equal(result.diff.length, head.changedFiles);
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.code || error.message);
    process.exitCode = 1;
  });
