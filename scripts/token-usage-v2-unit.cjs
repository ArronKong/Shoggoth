#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  Module = require("node:module");
const { test } = require("node:test");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { TokenUsageStore, recordChecksum } = require("../app/agent-service/token-usage-store");
const { atomicWritePrivateFile } = require("../app/agent-service/private-file");
function input(overrides = {}) {
  return {
    profileId: "profile",
    agentId: "agent",
    agentName: "Agent",
    source: "chat",
    sourceId: "chat",
    threadId: "thread",
    turnId: "turn",
    responseId: "response",
    runId: "run",
    runtime: "codex",
    runtimeAccountId: "account",
    model: null,
    provider: null,
    usage: {
      totalTokens: 3,
      inputTokens: 1,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
      outputTokens: 2,
      reasoningOutputTokens: 0,
    },
    createdAt: 100,
    ...overrides,
  };
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-usage2-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  const open = (extra) => new TokenUsageStore({ paths, now: () => 100, ...extra }).open();
  return { paths, open };
}
function legacy(f) {
  const store = f.open();
  const record = store.record(input());
  store.close();
  for (const key of ["identityVersion", "runId", "runtime", "runtimeAccountId", "responseId"])
    delete record[key];
  record.id = `usage-${crypto
    .createHash("sha256")
    .update(JSON.stringify(["thread", "turn", "response"]))
    .digest("hex")}`;
  const bytes = `${JSON.stringify({ version: 1, record, checksum: recordChecksum(record) })}\n`;
  fs.writeFileSync(f.paths.tokenUsagePath, bytes, { mode: 0o600 });
  return { record, bytes };
}
test("same CLI identifiers on distinct runtimes/accounts count separately; exact retry is idempotent", (t) => {
  const f = fixture(t),
    store = f.open();
  const a = store.record(input());
  const b = store.record(input({ runtime: "pi", runtimeAccountId: "pi-account", runId: "run-pi" }));
  const c = store.record(input({ runtimeAccountId: "account-two", runId: "run-two" }));
  assert.equal(new Set([a.id, b.id, c.id]).size, 3);
  assert.deepEqual(store.record(input()), a);
  assert.equal(store.summarize("all").series.totals.totalTokens, 9);
  assert.equal(store.summarize("all").breakdown.runtimes.length, 3);
  const bad = input();
  delete bad.runId;
  assert.throws(() => store.record(bad), { code: "TOKEN_USAGE_INVALID" });
  store.close();
  assert.equal(f.open().list().length, 3);
});
