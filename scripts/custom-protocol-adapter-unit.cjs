"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { CustomProtocolAdapter } = require("../app/agent-service/custom-protocol-adapter");
const { discoverCustomResponseModels } = require("../app/agent-service/custom-response-models");
const { CustomEndpointService } = require("../app/agent-service/custom-endpoint-service");
const { validateCustomEndpointResult } = require("../app/agent-service/custom-endpoint-protocol");
const { ProviderService } = require("../app/agent-service/codex-provider-service");
const { ProviderRuntimeBridge } = require("../app/agent-service/provider-runtime-bridge");
const { CodexRuntimeConfigWriter } = require("../app/agent-service/codex-runtime-config");
const { createProfileServiceController } = require("../app/agent-service/profile-service-controller");
const { JsonlProductStore, DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const { resolveServicePaths } = require("../app/agent-service/paths");

function sseResponse(events) {
  const payload = events.map(({ event, data }) =>
    `${event ? `event: ${event}\n` : ""}data: ${typeof data === "string" ? data : JSON.stringify(data)}\n\n`
  ).join("");
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(payload));
      controller.close();
    },
  }), { status: 200, headers: { "Content-Type": "text/event-stream" } });
}

test("CustomProtocolAdapter binds strictly to 127.0.0.1 and enforces per-process secret token", async () => {
  const adapter = new CustomProtocolAdapter({
    request: async () => Response.json({
      id: "chatcmpl-1",
      model: "deepseek-chat",
      choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 5, completion_tokens: 2 },
    }),
  });
  await adapter.open();
  try {
    const addr = adapter.server.address();
    assert.equal(addr.address, "127.0.0.1");
    const route = adapter.registerRoute({
      routeId: "deepseek-route",
      api: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-deepseek-secret-canary",
    });
    assert.ok(route.baseUrl.startsWith(`http://127.0.0.1:${addr.port}/p/deepseek-route/v1`));

    // Missing token -> 401
    const noAuth = await fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "deepseek-chat", input: "hi" }),
    });
    assert.equal(noAuth.status, 401);

    // Wrong token -> 401
    const badAuth = await fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token" },
      body: JSON.stringify({ model: "deepseek-chat", input: "hi" }),
    });
    assert.equal(badAuth.status, 401);

    // Valid token -> 200
    const ok = await fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${route.token}` },
      body: JSON.stringify({ model: "deepseek-chat", input: "hi" }),
    });
    assert.equal(ok.status, 200);
    const json = await ok.json();
    assert.equal(json.object, "response");
    assert.equal(json.output[0].content[0].text, "Hello");
  } finally {
    await adapter.close();
  }
});

test("CustomProtocolAdapter translates openai-completions streaming text and tool calls", async () => {
  const seen = [];
  const adapter = new CustomProtocolAdapter({
    request: async (url, options) => {
      seen.push({ url, headers: options.headers, body: JSON.parse(options.body) });
      return sseResponse([
        { data: { id: "c1", model: "deepseek-chat", choices: [{ delta: { content: "Checking " } }] } },
        { data: { id: "c1", model: "deepseek-chat", choices: [{ delta: { content: "weather." } }] } },
        { data: { id: "c1", model: "deepseek-chat", choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_weather", arguments: '{"city":' } }] } }] } },
        { data: { id: "c1", model: "deepseek-chat", choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"SF"}' } }] } }] } },
        { data: { id: "c1", model: "deepseek-chat", choices: [], usage: { prompt_tokens: 12, completion_tokens: 9 } } },
        { data: "[DONE]" },
      ]);
    },
  });
  await adapter.open();
  try {
    const route = adapter.registerRoute({
      routeId: "completions-stream",
      api: "openai-completions",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-completions-canary",
    });
    const res = await fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${route.token}` },
      body: JSON.stringify({
        model: "deepseek-chat",
        instructions: "Be helpful",
        input: [{ role: "user", content: [{ type: "input_text", text: "Weather in SF?" }] }],
        tools: [{ type: "function", name: "get_weather", parameters: { type: "object" } }],
        stream: true,
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(seen[0].url, "https://api.deepseek.com/v1/chat/completions");
    assert.equal(seen[0].headers.authorization, "Bearer sk-completions-canary");
    assert.equal(seen[0].body.messages[0].role, "system");
    assert.equal(seen[0].body.tools[0].function.name, "get_weather");

    const text = await res.text();
    assert.match(text, /event: response\.output_text\.delta/);
    assert.match(text, /event: response\.function_call_arguments\.done/);
    assert.match(text, /event: response\.completed/);
    assert.ok(text.includes("Checking "));
    assert.ok(text.includes("get_weather"));
  } finally {
    await adapter.close();
  }
});

test("CustomProtocolAdapter translates anthropic-messages streaming text, tool_use, and redacts upstream errors", async () => {
  const seen = [];
  const adapter = new CustomProtocolAdapter({
    request: async (url, options) => {
      seen.push({ url, headers: options.headers, body: JSON.parse(options.body) });
      if (seen.length === 2) {
        return new Response("upstream error echoing sk-ant-secret-canary", { status: 401 });
      }
      return sseResponse([
        { event: "message_start", data: { type: "message_start", message: { id: "msg_01", model: "claude-sonnet-4-5", usage: { input_tokens: 15, output_tokens: 0 } } } },
        { event: "content_block_start", data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "Hello from Claude" } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
        { event: "content_block_start", data: { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "read_file" } } },
        { event: "content_block_delta", data: { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"path":"README.md"}' } } },
        { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
        { event: "message_delta", data: { type: "message_delta", usage: { output_tokens: 10 } } },
        { event: "message_stop", data: { type: "message_stop" } },
      ]);
    },
  });
  await adapter.open();
  try {
    const route = adapter.registerRoute({
      routeId: "anthropic-route",
      api: "anthropic-messages",
      baseUrl: "https://api.anthropic.com/v1",
      apiKey: "sk-ant-secret-canary",
    });
    const res = await fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${route.token}` },
      body: JSON.stringify({
        model: "claude-sonnet-4-5",
        instructions: "System prompt",
        input: [{ role: "user", content: "Read README" }],
        tools: [{ type: "function", name: "read_file", parameters: { type: "object" } }],
        stream: true,
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(seen[0].url, "https://api.anthropic.com/v1/messages");
    assert.equal(seen[0].headers["x-api-key"], "sk-ant-secret-canary");
    assert.equal(seen[0].headers["anthropic-version"], "2023-06-01");
    assert.equal(seen[0].headers.authorization, undefined);
    assert.equal(seen[0].body.system, "System prompt");
    assert.equal(seen[0].body.tools[0].input_schema.type, "object");

    const text = await res.text();
    assert.ok(text.includes("Hello from Claude"));
    assert.ok(text.includes("read_file"));
    assert.match(text, /event: response\.completed/);

    // Upstream error must never leak API key
    const errRes = await fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${route.token}` },
      body: JSON.stringify({ model: "claude-sonnet-4-5", input: "hi" }),
    });
    assert.equal(errRes.status, 401);
    const errBody = await errRes.text();
    assert.equal(errBody.includes("sk-ant-secret-canary"), false);
  } finally {
    await adapter.close();
  }
});

test("Protocol-aware model discovery sends x-api-key + anthropic-version for anthropic-messages", async () => {
  const seen = [];
  const res = await discoverCustomResponseModels({
    baseUrl: "https://api.anthropic.com/v1",
    apiKey: "sk-ant-discovery-canary",
    api: "anthropic-messages",
  }, async (url, options) => {
    seen.push({ url, headers: options.headers });
    return Response.json({ data: [{ id: "claude-sonnet-4-5" }, { id: "claude-opus-4-1" }] });
  });
  assert.equal(res.ok, true);
  assert.deepEqual(res.models, ["claude-sonnet-4-5", "claude-opus-4-1"]);
  assert.equal(seen[0].url, "https://api.anthropic.com/v1/models");
  assert.equal(seen[0].headers["x-api-key"], "sk-ant-discovery-canary");
  assert.equal(seen[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(seen[0].headers.authorization, undefined);
});

test("CustomEndpointService persists multi-protocol endpoints and ProviderRuntimeBridge routes non-responses through CustomProtocolAdapter", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-multi-proto-"));
  const paths = resolveServicePaths({ stateRoot: path.join(root, "state"), cacheRoot: path.join(root, "cache") });
  const productStore = new JsonlProductStore({ paths });
  productStore.open();
  const secrets = new Map();
  const secretStore = {
    put: async (id, value, meta) => secrets.set(id, { value, ...meta }),
    get: async (id) => secrets.get(id)?.value,
    delete: async (id) => secrets.delete(id),
    listMetadata: () => [...secrets].map(([credentialRef, { kind }]) => ({ credentialRef, kind })),
    getCredentialRevision: (id) => (secrets.has(id) ? 1 : undefined),
  };
  const providerService = new ProviderService({
    productStore,
    secretStore,
    protocolValidator: async () => ({ parsedBy: "codex-0.170.0" }),
    runtimePool: { stop: async () => {} },
  });
  const profileServiceController = createProfileServiceController({
    productStore,
    providerBootstrap: providerService.profileBootstrapCapability,
    runtimeManager: { stop: async () => {}, acquire: async () => { throw new Error("unused"); } },
    accountAuthManager: { read: async () => ({ account: null }) },
  });
  const service = new CustomEndpointService({ productStore, secretStore, providerService, profileServiceController });
  const protocolAdapter = new CustomProtocolAdapter();
  const configWriter = new CodexRuntimeConfigWriter({ paths });
  const bridge = new ProviderRuntimeBridge({ productStore, secretStore, configWriter, protocolAdapter });

  try {
    await profileServiceController.open();
    const saved = await service.save(null, {
      id: "anthropic-prod",
      name: "Anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      api: "anthropic-messages",
      model: "claude-sonnet-4-5",
      models: ["claude-sonnet-4-5", "claude-opus-4-1"],
      apiKey: "sk-ant-fixture-key-1234",
    });
    assert.deepEqual(saved.form.apiOptions, ["openai-responses", "openai-completions", "anthropic-messages"]);
    assert.equal(saved.endpoints[0].api, "anthropic-messages");
    assert.deepEqual(validateCustomEndpointResult("provider.endpoints.save", saved), saved);

    // Reject unsupported protocol with CUSTOM_ENDPOINT_REJECTED
    await assert.rejects(
      service.save(null, {
        id: "bad-proto",
        name: "Bad",
        baseUrl: "https://example.com/v1",
        api: "unsupported-api",
        model: "m1",
        models: ["m1"],
      }),
      { code: "CUSTOM_ENDPOINT_REJECTED" },
    );

    const profile = productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID);
    const prepared = await bridge.prepareRuntime({
      runtimeProfileId: profile.runtimeProfileId,
      runtimeAccountId: profile.runtimeAccountId,
    });
    const extra = prepared.runtimeConfig.extraProviders.find((p) => p.id === "anthropic-prod");
    assert.ok(extra, "anthropic-prod should be in extraProviders");
    assert.ok(extra.baseUrl.startsWith("http://127.0.0.1:"), "should route through loopback adapter");
    assert.equal(prepared.spawnEnv[extra.credentialEnv], protocolAdapter.token);
    assert.notEqual(prepared.spawnEnv[extra.credentialEnv], "sk-ant-fixture-key-1234");
  } finally {
    await bridge.close();
    await profileServiceController.close();
    await providerService.close();
    productStore.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CustomProtocolAdapter propagates client cancellation to upstream requests", async () => {
  let upstreamAborted = false;
  let resolveUpstreamStarted;
  const upstreamStarted = new Promise((resolve) => {
    resolveUpstreamStarted = resolve;
  });
  let resolveUpstreamAborted;
  const upstreamAbortedPromise = new Promise((resolve) => {
    resolveUpstreamAborted = resolve;
  });

  const adapter = new CustomProtocolAdapter({
    request: async (_url, init) => {
      resolveUpstreamStarted();
      return await new Promise((_resolve, reject) => {
        const onAbort = () => {
          upstreamAborted = true;
          resolveUpstreamAborted();
          const err = new Error("Aborted");
          err.name = "AbortError";
          reject(err);
        };
        if (init?.signal?.aborted) onAbort();
        else init?.signal?.addEventListener("abort", onAbort, { once: true });
      });
    },
  });
  await adapter.open();
  try {
    const route = adapter.registerRoute({
      api: "openai-completions",
      upstreamBaseUrl: "https://api.example.com/v1",
      apiKey: "sk-cancel-secret",
    });

    const controller = new AbortController();
    const fetchPromise = fetch(`${route.baseUrl}/responses`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${adapter.token}`,
      },
      body: JSON.stringify({ model: "gpt-4o-mini", stream: true, input: "hello" }),
      signal: controller.signal,
    }).catch(() => null);

    await upstreamStarted;
    controller.abort();
    await fetchPromise;

    await Promise.race([
      upstreamAbortedPromise,
      new Promise((_, reject) => setTimeout(() => reject(new Error("upstream did not abort in time")), 3000)),
    ]);
    assert.equal(upstreamAborted, true);
  } finally {
    await adapter.close();
  }
});

