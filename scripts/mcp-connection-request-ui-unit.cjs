#!/usr/bin/env node
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ChatUiStore } = require("../app/agent-service/chat-ui-store");
const { resolveServicePaths } = require("../app/agent-service/paths");
const c = require("../app/agent-service/chat-ui-contract");
const owner = {
  profileId: "request-profile",
  transcriptSessionId: "transcript",
  sessionKey: "session",
};
const request = (now = 1000) => ({
  requestId: "request",
  kind: "secret",
  serverId: "server",
  registryName: null,
  url: null,
  title: "Configure connector",
  purpose: "Read the selected repository",
  status: "pending",
  requiredFields: [{ name: "TOKEN", label: "API token", kind: "env" }],
  createdAt: now,
  updatedAt: now,
  expiresAt: now + 86400000,
});
test("connection request contract rejects credentials and invalid expiry", () => {
  assert.throws(() =>
    c.normalizeConnectionRequest({ ...request(), fields: { env: { TOKEN: "secret-canary" } } }),
  );
  assert.throws(() => c.normalizeConnectionRequest({ ...request(), expiresAt: 86401001 }));
  assert.throws(() =>
    c.normalizeConnectionRequest({
      ...request(),
      url: "https://example.test/mcp?token=secret-canary",
    }),
  );
  assert.throws(() =>
    c.normalizeConnectionRequest({
      ...request(),
      requiredFields: [{ name: "TOKEN", label: "API token", kind: "env", value: "secret-canary" }],
    }),
  );
});
test("request projection survives compact/restart; scope, expiry, terminal status are durable", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-request-ui-"));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({
    homeDir: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
    profileRoot: path.join(root, "profile"),
    trustedRoot: root,
  });
  let now = 1000,
    store;
  try {
    store = new ChatUiStore({ paths, now: () => now });
    store.open();
    assert.deepEqual(store.upsertConnectionRequest(owner, request()), request());
    assert.deepEqual(store.upsertConnectionRequest(owner, request()), request());
    assert.equal(store.listConnectionRequests(owner).length, 1);
    assert.throws(
      () => store.upsertConnectionRequest(owner, { ...request(), purpose: "changed target" }),
      { code: "UI_STORAGE_CORRUPT" },
    );
    assert.throws(() => store.listConnectionRequests({ ...owner, sessionKey: "foreign" }), {
      code: "UI_SCOPE_MISMATCH",
    });
    store.compact(owner);
    store.close();
    store = new ChatUiStore({ paths, now: () => now });
    store.open();
    assert.equal(store.getConnectionRequest(owner, "request").status, "pending");
    now = 86401000;
    assert.equal(store.getConnectionRequest(owner, "request").status, "expired");
    const done = { ...request(), status: "completed", updatedAt: now };
    store.upsertConnectionRequest(owner, done);
    assert.throws(
      () => store.upsertConnectionRequest(owner, { ...request(), updatedAt: now + 1 }),
      { code: "UI_STORAGE_CORRUPT" },
    );
    store.compact(owner);
    store.close();
    store = new ChatUiStore({ paths, now: () => now });
    store.open();
    assert.equal(store.getConnectionRequest(owner, "request").status, "completed");
    const log = fs.readFileSync(
      path.join(
        paths.agentsDir,
        owner.profileId,
        "chat-ui",
        owner.transcriptSessionId,
        "journal.jsonl",
      ),
      "utf8",
    );
    assert.equal(log.includes("secret-canary"), false);
    assert.equal(store.connectionRequestPart(done).type, "connectionRequest");
  } finally {
    store?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
