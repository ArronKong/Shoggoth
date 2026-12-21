"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const path = require("node:path");

test("desktop Google setup and provider detection do not initialize the OAuth SDK", async () => {
  const sdk = require.resolve("@modelcontextprotocol/client");
  const { GoogleWorkspaceSetup } = require("../app/google-workspace-setup");
  const {
    isGeminiNotebookOAuth,
    startGeminiNotebookAuthorization,
  } = require("../app/agent-service/gemini-notebook-oauth");
  const setup = new GoogleWorkspaceSetup({ homeDir: "/fixture" });
  setup.close();
  assert.equal(
    isGeminiNotebookOAuth({
      auth: { kind: "oauth-client" },
      transport: {
        kind: "remote",
        protocol: "streamable-http",
        url: "https://notebook.googleapis.com/mcp",
      },
    }),
    true,
  );
  assert.ok(!require.cache[sdk], "creating the local UI server must not load the OAuth client");
  const { authorizationUrl } = await startGeminiNotebookAuthorization(
    { client_id: "fixture.apps.googleusercontent.com" },
    "http://127.0.0.1/callback",
    "test-state",
  );
  assert.equal(authorizationUrl.searchParams.get("state"), "test-state");
  assert.ok(require.cache[sdk]);
});

test("external adapter startup skips the product tool registry without a usable local host", async () => {
  const registry = require.resolve("../app/agent-service/mcp-product-tool-controller");
  const {
    createExternalPluginAdapterRegistrar,
  } = require("../app/external-plugin-adapter-registrar");
  assert.ok(!require.cache[registry], "importing the registrar must not build product tools");
  let calls = 0;
  for (const options of [
    { packaged: false },
    { isOpenClawEnabled: () => false, isHermesEnabled: () => false },
    { getOpenClawMode: () => "managed", getHermesMode: () => "remote" },
  ]) {
    const registrar = createExternalPluginAdapterRegistrar({
      paths: { stateDir: "/fixture/state", trustedRoot: "/fixture" },
      resourcesRoot: path.resolve(__dirname, "../resources/external-plugin-adapters"),
      execFile(_bin, _args, _opts, done) {
        calls++;
        done(new Error("unexpected external host"));
      },
      packaged: true,
      ...options,
    });
    const result = await registrar.reconcile();
    assert.equal(result.openclaw, false);
    assert.deepEqual(result.hermes, []);
    assert.equal(calls, 0);
    assert.ok(!require.cache[registry], "skipping registration must not build product tools");
  }
});

test("OpenClaw loads the pinyin dictionary only when deriving an ID from a Chinese name", () => {
  const dictionary = require.resolve("pinyin-pro");
  const { normalizeOpenClawAgentId } = require("../app/core/openclaw-backend");
  assert.equal(normalizeOpenClawAgentId("Travel Planner"), "travel-planner");
  assert.ok(!require.cache[dictionary], "startup and Latin names leave the dictionary unloaded");
  assert.equal(normalizeOpenClawAgentId("测试"), "ceshi");
  assert.ok(require.cache[dictionary]);
});
