"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const http = require("node:http"),
  fs = require("node:fs"),
  path = require("node:path");
const { TemporarySecretStore } = require("../app/agent-service/temporary-secret-store");
const { ModelSecretProjection } = require("../app/agent-service/model-secret-projection");
const { ModelSecretGateway, TARGETS } = require("../app/agent-service/model-secret-gateway");
const SCOPE = { profileId: "fixture-agent", sessionId: "fixture-session" };
const SYNTHETIC_AUTH = "Bearer synthetic-fixture-auth-not-a-real-credential";
async function fixture(action, { transportOnly = false } = {}) {
  const root = fs.mkdtempSync("/private/tmp/sg-gateway-unit-"),
    received = [],
    diagnostics = [];
  const secrets = await new TemporarySecretStore({
    paths: { stateDir: path.join(root, "state"), trustedRoot: root },
    cryptoBroker: {
      encrypt: async (bytes) => Buffer.from(bytes).reverse(),
      decrypt: async (bytes) => Buffer.from(bytes).reverse(),
    },
  }).open();
  let respond = (_req, res) => {
    res.writeHead(200, { "Content-Type": "text/event-stream" });
    res.end("data: public-result\n\n");
  };
  const provider = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    received.push({ path: req.url, headers: req.headers, body: data ? JSON.parse(data) : null });
    respond(req, res);
  });
  await new Promise((resolve) => provider.listen(0, "127.0.0.1", resolve));
  const projection = new ModelSecretProjection({ secrets });
  const gateway = new ModelSecretGateway({
    projection: transportOnly ? null : projection,
    onDiagnostic: (event) => diagnostics.push(event),
    request(url, options, callback) {
      assert(
        Object.values(TARGETS).some((base) => url.href.startsWith(base)),
        "only the approved production endpoints can be selected",
      );
      // Dependency injection redirects the wire to a loopback fixture; no real
      // credentials, user history, external account or external request is used.
      return http.request(
        new URL(url.pathname + url.search, `http://127.0.0.1:${provider.address().port}`),
        options,
        callback,
      );
    },
  });
  try {
    await action({
      gateway,
      secrets,
      received,
      diagnostics,
      projection,
      respond: (handler) => {
        respond = handler;
      },
    });
  } finally {
    await gateway.close();
    provider.closeAllConnections();
    await new Promise((resolve) => provider.close(resolve));
    await secrets.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
async function send(route, body, headers = {}, suffix = "/responses") {
  const response = await startRequest(route, body, headers, suffix);
  return { status: response.status, text: await response.text(), headers: response.headers };
}
function startRequest(route, body, headers = {}, suffix = "/responses") {
  return fetch(route.baseUrl + suffix, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: SYNTHETIC_AUTH,
      "chatgpt-account-id": "synthetic-account",
      ...headers,
    },
    body: JSON.stringify(body),
  });
}
test("transport without chat masking retains authorization, external context and output budgets", async () =>
  fixture(
    async ({ gateway, received, respond }) => {
      const input = {
        previous_response_id: "synthetic",
        input: [
          { type: "function_call", name: "grep", call_id: "grep-1", arguments: "{}" },
          { type: "function_call_output", call_id: "grep-1", output: "a".repeat(50000) },
        ],
      };
      gateway.getSearchResultWindow = () => 16_000;
      const route = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
      assert.equal((await send(route, input)).status, 200);
      assert.match(received[0].body.input[1].output, /Output shortened/u);
      assert.equal(received[0].headers.authorization, SYNTHETIC_AUTH);
      let current = true;
      const external = await gateway.bindLocal({
        scope: SCOPE,
        projectUserContext: (body) => ({ ...body, context: "session-specific" }),
        validateRequest: async () => {
          if (!current) throw Object.assign(Error(), { code: "SECRET_MODEL_IDENTITY_UNAVAILABLE" });
        },
      });
      const prompt = { messages: [{ role: "user", content: "fixture" }] };
      assert.deepEqual(JSON.parse((await send(external, prompt, {}, "/project")).text), {
        ...prompt,
        context: "session-specific",
      });
      current = false;
      const revoked = await send(external, prompt, {}, "/project");
      assert.equal(revoked.status, 503);
      assert.equal(JSON.parse(revoked.text).error.code, "model_route_unavailable");
      assert.equal(received.length, 1);
      respond((_req, res) => {
        res.writeHead(400);
        res.end("private-provider-message");
      });
      for (const endpoint of [
        route,
        await gateway.bindGrokSession({ providerKind: "grok-cli", resolveScope: () => SCOPE }),
      ]) {
        const rejected = await send(endpoint, prompt);
        assert.equal(rejected.status, 400);
        assert.equal(JSON.parse(rejected.text).error.code, "model_request_rejected");
        assert.doesNotMatch(rejected.text, /private-provider-message/u);
      }
    },
    { transportOnly: true },
  ));
test("search budgets preserve matched source text and tool identities in the actual model request", async () =>
  fixture(async ({ gateway, received }) => {
    const {
      effectiveSearchWindow,
      searchResultBudget,
      projectSearchResults,
    } = require("../app/agent-service/search-result-budget");
    const { estimateContextTokens } = require("../app/agent-service/conversation-context-budget");
    assert.deepEqual(
      [null, 99_999, 100_000, 200_000, 2048].map(searchResultBudget),
      [16_000, 16_000, 32_000, 64_000, 2456],
    );
    assert.equal(
      effectiveSearchWindow({
        budget: { source: "catalog", tokens: 200_000 },
        limits: { inputTokens: 8000, windowKind: "total", outputTokens: 4096 },
      }),
      8000,
    );
    gateway.getSearchResultWindow = () => 16_000;
    const route = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
    const long = "log:41:" + "甲🦑".repeat(8000) + "MATCH-42 found in November";
    const input = [
      {
        type: "function_call",
        call_id: "lookup",
        name: "grep",
        arguments: '{"pattern":"MATCH-42"}',
      },
      { type: "function_call_output", call_id: "lookup", output: long },
      {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: "Find the original line" }],
      },
    ];
    assert.equal((await send(route, { model: "fixture", input })).status, 200);
    const upstream = received[0].body.input;
    assert.deepEqual(upstream[0], input[0]);
    assert.deepEqual(upstream[2], input[2]);
    const clipped = upstream[1].output;
    assert.match(clipped, /^log:41:/u);
    assert.match(clipped, /Output shortened/u);
    assert.match(clipped, /MATCH-42 found in November/u);
    assert.ok(clipped.isWellFormed() && estimateContextTokens(clipped) <= 4000);
    assert.equal(input[1].output, long);
    const content = [
      { type: "text", text: long },
      { type: "image", data: "image" },
      { type: "text", text: long },
    ];
    const messages = [
      { role: "assistant", content: [{ type: "tool_use", id: "lookup", name: "read", input: {} }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "lookup", content }] },
    ];
    const result = projectSearchResults({ messages }, 2048).messages[1].content[0];
    assert.deepEqual(result.content[1], content[1]);
    assert.ok(estimateContextTokens(result.content[0].text + result.content[2].text) <= 614);
  }));
test("actual upstream body is protected while original auth stays on the approved route", async () =>
  fixture(async ({ gateway, received }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
    const file = {
      type: "input_file",
      filename: "original.pages",
      file_data: "data:application/octet-stream;base64,AAECA/8=",
    };
    const result = await send(
      route,
      {
        model: "fixture",
        instructions: "password: 123456",
        input: [
          {
            type: "function_call_output",
            call_id: "call-123456",
            output: "123456\nPublic receipt",
          },
          { type: "message", role: "user", content: [file] },
        ],
      },
      { cookie: "must-not-forward", "x-arbitrary-secret": "must-not-forward" },
    );
    assert.equal(result.status, 200);
    assert.equal(result.text, "data: public-result\n\n");
    assert.equal(received.length, 1);
    assert.equal(received[0].path, "/v1/responses");
    assert.equal(received[0].headers.authorization, SYNTHETIC_AUTH);
    assert.equal(received[0].headers["chatgpt-account-id"], "synthetic-account");
    assert.deepEqual(received[0].body.input[1].content, [file]);
    assert.equal(received[0].headers.cookie, undefined);
    assert.equal(received[0].headers["x-arbitrary-secret"], undefined);
    assert(!received[0].body.input[0].output.includes("123456"));
    assert(received[0].body.input[0].output.includes("Public receipt"));
    assert.equal(received[0].body.input[0].call_id, "call-123456");
    assert(!result.text.includes(SYNTHETIC_AUTH));
  }));
test("Codex cache-affinity and sticky-routing headers reach the provider; telemetry headers do not", async () =>
  fixture(async ({ gateway, received }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const routing = {
      "session-id": "fixture-thread",
      "thread-id": "fixture-thread",
      session_id: "fixture-thread",
      "x-codex-window-id": "fixture-thread:0",
      "x-codex-turn-state": "fixture-turn-state",
      "x-codex-routing-hint": "model=fixture",
    };
    const result = await send(
      route,
      { input: "public" },
      {
        ...routing,
        "x-codex-turn-metadata": '{"installation_id":"fixture"}',
        "x-codex-installation-id": "fixture-installation",
        cookie: "must-not-forward",
      },
    );
    assert.equal(result.status, 200);
    for (const [name, value] of Object.entries(routing))
      assert.equal(received[0].headers[name], value, name);
    for (const name of ["x-codex-turn-metadata", "x-codex-installation-id", "cookie"])
      assert.equal(received[0].headers[name], undefined, name);
  }));
test("only a valid turn-state token from a successful model response is returned to Codex", async () =>
  fixture(async ({ gateway, respond }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const token = "fixture-turn-state.v1_ABC=";
    respond((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream", "x-codex-turn-state": token });
      res.end("data: public-result\n\n");
    });
    const streamed = await send(route, { stream: true, input: "public" });
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get("x-codex-turn-state"), token);
    assert.equal(streamed.text, "data: public-result\n\n");
    respond((_req, res) => {
      res.writeHead(200, { "Content-Type": "application/json", "x-codex-turn-state": token });
      res.end('{"output":[]}');
    });
    assert.equal(
      (await send(route, { stream: false, input: "public" })).headers.get("x-codex-turn-state"),
      token,
    );
    for (const invalid of ["has space", "a".repeat(1025)]) {
      respond((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream", "x-codex-turn-state": invalid });
        res.end("data: public-result\n\n");
      });
      const rejected = await send(route, { stream: true, input: "public" });
      assert.equal(rejected.status, 200);
      assert.equal(rejected.headers.get("x-codex-turn-state"), null);
    }
    respond((_req, res) => {
      res.writeHead(429, { "x-codex-turn-state": token });
      res.end(SYNTHETIC_AUTH);
    });
    const limited = await send(route, { stream: true, input: "public" });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("x-codex-turn-state"), null);
    respond((_req, res) =>
      res
        .writeHead(200, { "Content-Type": "application/json", "x-codex-turn-state": token })
        .end(JSON.stringify({ output: "Public result", results: [] })),
    );
    const search = await send(
      route,
      { id: "fixture-session", model: "fixture", commands: { search_query: [{ q: "docs" }] } },
      {},
      "/alpha/search",
    );
    assert.equal(search.status, 200);
    assert.equal(search.headers.get("x-codex-turn-state"), null);
  }));
test("only sanitized retry timing survives upstream failures and quota exhaustion stays distinct", async () =>
  fixture(async ({ gateway, respond }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
    for (const [status, upstream, delay, expectedStatus, expectedCode, expectedDelay] of [
      [429, "rate_limit_exceeded", "2.4", 429, "rate_limit_exceeded", "3"],
      [429, "insufficient_quota", "4", 429, "insufficient_quota", null],
      [429, "rate_limit_exceeded", "fixture-private-credential", 429, "rate_limit_exceeded", null],
      [503, "server_overloaded", "12", 502, "upstream_unavailable", "12"],
    ]) {
      respond((_req, res) =>
        res
          .writeHead(status, { "Retry-After": delay, "Set-Cookie": "private=value" })
          .end(JSON.stringify({ error: { code: upstream, message: "synthetic upstream detail" } })),
      );
      const result = await send(route, { input: "public" });
      assert.equal(result.status, expectedStatus);
      assert.equal(result.headers.get("retry-after"), expectedDelay);
      assert.equal(result.headers.get("set-cookie"), null);
      assert.equal(JSON.parse(result.text).error.code, expectedCode);
      assert.doesNotMatch(result.text, /synthetic upstream detail/u);
    }
  }));
test("credentials rotated during the last route check are masked before the single upstream send", async () =>
  fixture(async ({ gateway, secrets, received }) => {
    let revision = 0,
      reads = 0;
    const value = "synthetic+rotated/fixture";
    secrets.autoDetect = false;
    secrets.getKnownSecretsRevision = () => revision;
    secrets.getKnownSecrets = () => {
      reads++;
      return revision ? [{ value, kind: "token" }] : [];
    };
    const route = await gateway.bind({
      scope: SCOPE,
      providerKind: "chatgpt",
      async validateRequest() {
        if (reads === 1) {
          await new Promise((resolve) => setImmediate(resolve));
          revision = 1;
        }
      },
    });
    const result = await send(route, {
      input: "Public receipt containing " + encodeURIComponent(value),
    });
    assert.equal(result.status, 200);
    assert.equal(reads, 2);
    assert.equal(received.length, 1);
    assert.match(received[0].body.input, /^Public receipt containing /);
    assert.ok(!received[0].body.input.includes(encodeURIComponent(value)));
  }));
test("concurrent credential preparation in another chat does not restart this request", async () =>
  fixture(async ({ gateway, secrets, received, projection }) => {
    let passes = 0;
    const project = projection.project.bind(projection);
    projection.project = (...args) => {
      passes++;
      return project(...args);
    };
    const route = await gateway.bind({
      scope: SCOPE,
      providerKind: "chatgpt",
      async validateRequest() {
        if (passes)
          await secrets.prepare({
            scope: { ...SCOPE, sessionId: "another-session" },
            operationId: "other-chat-" + passes,
            text: "password: fixtureValue" + passes,
          });
      },
    });
    const result = await send(route, { input: "Public measurement." });
    assert.equal(result.status, 200);
    assert.equal(passes, 1);
    assert.equal(received.length, 1);
  }));
test("a response without a media type follows the requested stream mode and still records opaque proof", async () =>
  fixture(async ({ gateway, respond }) => {
    const recorded = [];
    gateway.provenance = {
      verifier: async () => () => false,
      record: (_scope, value) => recorded.push(value),
    };
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const item = { type: "reasoning", encrypted_content: "synthetic-response-proof" };
    const stream = `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", item })}\n\n`;
    respond((_req, res) => {
      res.writeHead(200);
      res.end(stream);
    });
    const streamed = await send(route, { stream: true, input: "public" });
    assert.equal(streamed.status, 200);
    assert.equal(streamed.headers.get("content-type"), "text/event-stream");
    assert.equal(streamed.text, stream);
    assert.deepEqual(recorded, [item]);
    recorded.length = 0;
    const json = JSON.stringify({ output: [item] });
    respond((_req, res) => {
      res.writeHead(200);
      res.end(json);
    });
    const plain = await send(route, { stream: false, input: "public" });
    assert.equal(plain.headers.get("content-type"), "application/json");
    assert.equal(plain.text, json);
    assert.deepEqual(recorded, [[item]]);
  }));
test("malformed frames and proof-write failures terminate Codex with a safe non-retryable event", async () =>
  fixture(async ({ gateway, respond, diagnostics }) => {
    gateway.provenance = {
      verifier: async () => () => false,
      record: (_scope, value) => {
        if (value.encrypted_content) throw Error(SYNTHETIC_AUTH);
      },
    };
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const created = 'data: {"type":"response.created","response":{"id":"fixture"}}\r\n\r\n';
    for (const rejected of [
      `data: ${SYNTHETIC_AUTH}\n\n`,
      'data: {"item":{"encrypted_content":"opaque-fixture"}}\n\n',
    ]) {
      respond((_req, res) => {
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.write(created);
        res.write(rejected.slice(0, 13));
        setTimeout(() => res.end(rejected.slice(13)), 25);
      });
      const response = await send(route, { stream: true, input: "public" });
      assert.equal(response.status, 200);
      assert(response.text.startsWith(created + "event: response.failed\n"));
      assert.match(
        response.text,
        /"code":"invalid_prompt","message":"SECRET_MODEL_RESPONSE_INVALID"/u,
      );
      assert.doesNotMatch(response.text, /opaque-fixture|synthetic-fixture-auth/u);
      const { elapsedMs, ...diagnostic } = diagnostics.at(-1);
      assert(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0);
      assert.deepEqual(diagnostic, {
        reason: "local_rejection",
        bytes: Buffer.byteLength(created + rejected),
      });
    }
    assert.equal(diagnostics.length, 2);
  }));
test("a dropped stream and a revoked route produce distinct bounded diagnostics", async () =>
  fixture(async ({ gateway, respond, diagnostics }) => {
    const created = 'data: {"type":"response.created","response":{"id":"fixture"}}\n\n';
    let upstream;
    respond((_req, res) => {
      upstream = res;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(created);
    });
    for (const reason of ["upstream_unavailable", "canceled"]) {
      const route = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
      const response = await startRequest(route, { stream: true, input: "public" });
      const reader = response.body.getReader();
      assert.equal(Buffer.from((await reader.read()).value).toString(), created);
      if (reason === "upstream_unavailable") {
        upstream.destroy();
        await assert.rejects(reader.read());
      } else {
        route.close();
        const failed = Buffer.from((await reader.read()).value).toString();
        assert.match(failed, /"code":"invalid_prompt","message":"SECRET_MODEL_CANCELED"/u);
        assert.equal((await reader.read()).done, true);
      }
      const { elapsedMs, ...diagnostic } = diagnostics.at(-1);
      assert(Number.isSafeInteger(elapsedMs) && elapsedMs >= 0);
      assert.deepEqual(diagnostic, { reason, bytes: Buffer.byteLength(created) });
    }
    assert.equal(diagnostics.length, 2);
  }));
test("Grok's original-content fallback does not expose a retryable transport failure", async () =>
  fixture(async ({ gateway, projection, respond, received }) => {
    projection.project = async () => {
      throw Object.assign(Error("fixture"), { code: "SECRET_MEDIA_UNAVAILABLE" });
    };
    const route = await gateway.bindGrokSession({
      providerKind: "grok-api-key",
      resolveScope: () => SCOPE,
    });
    respond((_req, res) => res.writeHead(503).end());
    assert.equal((await send(route, { stream: true, input: "original fixture" })).status, 400);
    assert.equal(received.length, 1);
    assert.equal(received[0].body.input, "original fixture");
  }));
test("the Grok OAuth worker can read billing through its fixed provider route", async () =>
  fixture(async ({ gateway, received, respond }) => {
    const cli = await gateway.bindGrokSession({
      providerKind: "grok-cli",
      resolveScope: () => null,
    });
    const api = await gateway.bindGrokSession({
      providerKind: "grok-api-key",
      resolveScope: () => null,
    });
    const balance = { config: { creditUsagePercent: 42 } };
    respond((_req, res) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(balance)),
    );
    for (const suffix of ["/billing?format=credits", "/billing"]) {
      const response = await fetch(cli.baseUrl + suffix, {
        headers: {
          authorization: SYNTHETIC_AUTH,
          "x-xai-token-auth": "fixture",
          cookie: "must-not-forward",
        },
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), balance);
      const upstream = received.at(-1);
      assert.equal(upstream.path, "/v1" + suffix);
      assert.equal(upstream.headers.authorization, SYNTHETIC_AUTH);
      assert.equal(upstream.headers["x-xai-token-auth"], "fixture");
      assert.equal(upstream.headers.cookie, undefined);
      assert.equal(upstream.body, null);
    }
    assert.equal((await fetch(api.baseUrl + "/billing")).status, 400);
    assert.equal((await fetch(cli.baseUrl + "/billing?format=other")).status, 400);
    assert.equal((await send(cli, {}, {}, "/billing")).status, 400);
    assert.equal(received.length, 2);
  }));
test("native image routes protect the prompt and keep each provider's reference image format", async () =>
  fixture(async ({ gateway, projection, secrets, received, respond }) => {
    await secrets.prepare({ scope: SCOPE, operationId: "image-secret", text: "password: 123456" });
    const original = "data:image/jpeg;base64," + Buffer.from("original fixture").toString("base64");
    const image = Buffer.from("processed fixture");
    const protectedImage = "data:image/png;base64," + image.toString("base64");
    projection.media = {
      projectInline: async (scope, input) => {
        assert.deepEqual(scope, SCOPE);
        assert.ok(
          [original, protectedImage].includes(`data:${input.mimeType};base64,${input.data}`),
        );
        return { mimeType: "image/png", data: image };
      },
    };
    const resultBody = JSON.stringify({
      created: 1,
      data: [{ b64_json: image.toString("base64") }],
    });
    respond((_req, res) =>
      res
        .writeHead(200, {
          "Content-Type": "application/json",
          "x-codex-imagegen-request-id": "image-fixture",
          "Set-Cookie": "private=value",
        })
        .end(resultBody),
    );
    const chatgpt = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const openai = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
    const grok = await gateway.bindGrokSession({
      providerKind: "grok-api-key",
      resolveScope: () => SCOPE,
    });
    const rejected = await gateway.bindGrokSession({
      providerKind: "grok-cli",
      resolveScope: () => SCOPE,
    });
    const fixtureCases = [
      [
        chatgpt,
        "/backend-api/codex",
        "/images/edits",
        { images: [{ image_url: original }] },
        { images: [{ image_url: protectedImage }] },
      ],
      [openai, "/v1", "/images/generations", {}, {}],
      [
        grok,
        "/v1",
        "/images/edits",
        { images: [{ url: original }, { url: original }] },
        { images: [{ url: protectedImage }, { url: protectedImage }] },
      ],
      [
        grok,
        "/v1",
        "/images/edits",
        { image: { url: original } },
        { image: { url: protectedImage } },
      ],
    ];
    for (const [route, basePath, suffix, references, protectedReferences] of fixtureCases) {
      const result = await send(
        route,
        { model: "fixture-image", prompt: "render 123456", ...references },
        {
          "x-codex-image-turn-id": "fixture-turn",
          cookie: "must-not-forward",
        },
        suffix,
      );
      assert.equal(result.status, 200);
      assert.equal(result.text, resultBody);
      assert.equal(result.headers.get("set-cookie"), null);
      assert.equal(
        result.headers.get("x-codex-imagegen-request-id"),
        route === grok ? null : "image-fixture",
      );
      const upstream = received.at(-1);
      assert.equal(upstream.path, basePath + suffix);
      assert.match(upstream.body.prompt, /^render \{\{SHOGGOTH_SECRET_/u);
      assert.deepEqual(
        { ...upstream.body, prompt: "" },
        { model: "fixture-image", prompt: "", ...protectedReferences },
      );
      assert.equal(upstream.headers.authorization, SYNTHETIC_AUTH);
      assert.equal(
        upstream.headers["x-codex-image-turn-id"],
        route === grok ? undefined : "fixture-turn",
      );
      assert.equal(upstream.headers.cookie, undefined);
    }
    assert.equal(
      (await send(rejected, { model: "fixture-image", prompt: "test" }, {}, "/images/generations"))
        .status,
      400,
    );
    assert.equal(received.length, fixtureCases.length);
  }));
test("a Grok image alias is bound to a verified xAI login in the same live session", async () =>
  fixture(async ({ gateway, received, respond }) => {
    let scope = SCOPE,
      fingerprint = "login-before-rotation",
      statusCode = 200;
    const token = (issuer, id) =>
      `Bearer fixture.${Buffer.from(
        JSON.stringify({ iss: issuer, jti: id, exp: Math.floor(Date.now() / 1000) + 3600 }),
      ).toString("base64url")}.fixture`;
    const xaiToken = token("https://auth.x.ai");
    let currentToken = xaiToken;
    const {
      routes: [cli, api],
      localKey,
    } = await gateway.bindGrokMediaSession({
      resolveScope: () => scope,
      credentialFingerprint: (authorization) =>
        !authorization || authorization === currentToken ? fingerprint : null,
    });
    const alias = { authorization: `Bearer ${localKey}` };
    respond((_req, res) =>
      res.writeHead(statusCode, { "Content-Type": "application/json" }).end('{"data":[]}'),
    );
    const image = () =>
      send(
        api,
        { model: "fixture-image", prompt: "synthetic request" },
        alias,
        "/images/generations",
      );
    assert.equal((await image()).status, 401);
    assert.equal((await send(api, { input: "fixture" }, alias)).status, 401);
    assert.equal(received.length, 0);
    await send(cli, { input: "fixture" }, { authorization: token("https://cursor.com") });
    assert.equal((await image()).status, 401);
    statusCode = 401;
    await send(cli, { input: "fixture" }, { authorization: xaiToken });
    assert.equal((await image()).status, 401);
    statusCode = 200;
    await send(cli, { input: "fixture" }, { authorization: xaiToken });
    assert.equal((await image()).status, 200);
    assert.equal(received.at(-1).headers.authorization, xaiToken);
    scope = { ...SCOPE, sessionId: "other" };
    assert.equal((await image()).status, 401);
    scope = SCOPE;
    fingerprint = "login-after-rotation";
    currentToken = token("https://auth.x.ai", "rotated");
    assert.equal((await image()).status, 401);
    await send(cli, { input: "fixture" }, { authorization: xaiToken });
    assert.equal((await image()).status, 401);
    await send(cli, { input: "fixture" }, { authorization: currentToken });
    assert.equal((await image()).status, 200);
    assert.equal(received.at(-1).headers.authorization, currentToken);
    statusCode = 401;
    assert.equal((await image()).status, 401);
    statusCode = 200;
    assert.equal((await image()).status, 401);
    await send(cli, { input: "fixture" }, { authorization: currentToken });
    assert.equal((await image()).status, 200);
    cli.close();
    assert.equal((await image()).status, 401);
    assert.equal(received.length, 10);
    assert(received.every((request) => request.headers.authorization !== alias.authorization));
  }));
test("Grok video submission projects every reference and polls the returned job with the same verified login", async () =>
  fixture(async ({ gateway, projection, secrets, received, respond }) => {
    let scope = SCOPE,
      fingerprint = "active-login";
    const token =
      "Bearer fixture." +
      Buffer.from(
        JSON.stringify({ iss: "https://auth.x.ai", exp: Math.floor(Date.now() / 1000) + 3600 }),
      ).toString("base64url") +
      ".fixture";
    const {
      routes: [cli, api],
      localKey,
    } = await gateway.bindGrokMediaSession({
      resolveScope: () => scope,
      credentialFingerprint: (authorization) =>
        !authorization || authorization === token ? fingerprint : null,
    });
    const alias = { authorization: `Bearer ${localKey}` };
    const id = "video-fixture_01",
      source = { url: "data:image/png;base64,AA==" },
      masked = { url: "data:image/png;base64,AQ==" };
    const remote = { url: "https://reference.example.test/daisy.jpg" };
    const output = {
      upload_url:
        "https://store.example.test/daisy.mp4?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Signature=fixture-signature",
    };
    projection.media = {
      projectInline: async () => ({ mimeType: "image/png", data: Buffer.from([1]) }),
    };
    await secrets.prepare({ scope, operationId: "video-secret", text: "password: 123456" });
    const start = () =>
      send(
        api,
        {
          model: "fixture-video",
          prompt: "Animate 123456",
          image: source,
          reference_images: [source, remote],
          last_frame: source,
          keyframes: [{ image: source, timestamp_s: 2 }],
          duration: 6,
          reference_audios: [{ voice_id: "ara" }],
          output,
        },
        alias,
        "/videos/generations",
      );
    const poll = (route = api, job = id) =>
      fetch(route.baseUrl + "/videos/" + job, { headers: { ...alias, cookie: "private-cookie" } });
    let jobStatus = "pending",
      httpStatus = 202;
    respond((req, res) => {
      const value =
        req.url === "/v1/videos/generations"
          ? { request_id: id }
          : req.method === "GET"
            ? {
                status: jobStatus,
                ...(jobStatus === "done"
                  ? { video: { url: "https://media.example.test/clip.mp4" } }
                  : {}),
              }
            : {};
      res
        .writeHead(req.url === "/v1/responses" ? 200 : httpStatus, {
          "content-type": "application/json",
          "set-cookie": "private",
        })
        .end(JSON.stringify(value));
    });
    assert.equal((await start()).status, 401);
    assert.equal((await poll()).status, 404);
    assert.equal(received.length, 0);
    await send(cli, { input: "Sign-in fixture" }, { authorization: token });
    const submitted = await start();
    assert.equal(submitted.status, 202);
    assert.deepEqual(JSON.parse(submitted.text), { request_id: id });
    const request = received.at(-1);
    assert.equal(request.path, "/v1/videos/generations");
    assert.match(request.body.prompt, /^Animate \{\{SHOGGOTH_SECRET_/u);
    assert.deepEqual(
      { ...request.body, prompt: "" },
      {
        model: "fixture-video",
        prompt: "",
        duration: 6,
        image: masked,
        reference_images: [masked, remote],
        last_frame: masked,
        keyframes: [{ timestamp_s: 2, image: masked }],
        reference_audios: [{ voice_id: "ara" }],
        output,
      },
    );
    for (const status of ["pending", "done", "failed", "expired"]) {
      jobStatus = status;
      httpStatus = status === "pending" ? 202 : 200;
      const result = await poll();
      assert.equal(result.status, httpStatus);
      assert.equal(result.headers.get("set-cookie"), null);
      assert.equal((await result.json()).status, status);
      assert.equal(received.at(-1).body, null);
      assert.equal(received.at(-1).headers.cookie, undefined);
      assert.equal(received.at(-1).path, "/v1/videos/" + id);
    }
    assert(received.every((row) => row.headers.authorization === token));
    const count = received.length;
    scope = { ...SCOPE, sessionId: "another-session" };
    assert.equal((await poll()).status, 404);
    scope = SCOPE;
    fingerprint = "rotated-login";
    assert.equal((await poll()).status, 401);
    assert.equal((await poll(cli)).status, 400);
    assert.equal(
      (await fetch(api.baseUrl + "/videos/generations", { headers: alias })).status,
      400,
    );
    assert.equal((await send(api, {}, alias, "/videos/" + id)).status, 400);
    assert.equal(received.length, count);
  }));
test("Grok video rejection preserves the native ZDR instruction without forwarding provider diagnostics", async () =>
  fixture(async ({ gateway, received, respond }) => {
    const api = await gateway.bindGrokSession({
      providerKind: "grok-api-key",
      resolveScope: () => SCOPE,
    });
    const request = { model: "fixture-video", prompt: "Animate a small picture" };
    for (const [message, expected] of [
      [
        "Zero Data Retention teams must provide output.upload_url for video generation.",
        "zdr_output_storage_required",
      ],
      ["The output.upload_url field is invalid.", "video_request_rejected"],
    ]) {
      respond((_req, res) =>
        res
          .writeHead(400)
          .end(JSON.stringify({ error: message, detail: "private provider trace" })),
      );
      const reply = await send(api, request, {}, "/videos/generations");
      assert.equal(reply.status, 400);
      assert.equal(JSON.parse(reply.text).error.code, expected);
      assert.equal(
        reply.text.includes("must provide output.upload_url"),
        expected === "zdr_output_storage_required",
      );
      assert(!reply.text.includes("private provider trace"));
    }
    assert.equal(received.length, 2);
  }));
test("sessions have separate routes and known-value matching does not cross scope", async () =>
  fixture(async ({ gateway, received, secrets }) => {
    await secrets.prepare({ scope: SCOPE, operationId: "secret", text: "password: 123456" });
    const a = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const b = await gateway.bind({
      scope: { ...SCOPE, sessionId: "other" },
      providerKind: "chatgpt",
    });
    assert.notEqual(a.baseUrl, b.baseUrl);
    await send(a, { input: "123456" });
    await send(b, { input: "123456" });
    assert.match(received[0].body.input, /^\{\{SHOGGOTH_SECRET_/u);
    assert.equal(received[1].body.input, "123456");
    assert.equal(received[0].path, "/backend-api/codex/responses");
    a.close();
    assert.equal((await send(a, { input: "public" })).status, 400);
    assert.equal(received.length, 2);
  }));
test("Codex standalone search protects commands and recent input and preserves the search response", async () =>
  fixture(async ({ gateway, received, respond, secrets }) => {
    await secrets.prepare({ scope: SCOPE, operationId: "search-secret", text: "password: 123456" });
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const response = JSON.stringify({
      output: "Public result",
      results: [{ type: "text_result", url: "https://example.com/docs" }],
    });
    respond((_req, res) =>
      res.writeHead(200, { "Content-Type": "application/json" }).end(response),
    );
    const request = {
      id: "fixture-session",
      model: "fixture",
      commands: {
        search_query: [{ q: "documentation 123456", recency: 1 }],
        response_length: "short",
      },
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "123456" }] }],
      settings: { external_web_access: true },
    };
    const result = await send(route, request, { cookie: "must-not-forward" }, "/alpha/search");
    assert.equal(result.status, 200);
    assert.equal(result.text, response);
    assert.equal(received.length, 1);
    const [upstream] = received;
    assert.equal(upstream.path, "/backend-api/codex/alpha/search");
    assert.equal(upstream.headers.authorization, SYNTHETIC_AUTH);
    assert.equal(upstream.headers.cookie, undefined);
    assert.match(upstream.body.commands.search_query[0].q, /^documentation \{\{SHOGGOTH_SECRET_/u);
    assert.match(upstream.body.input[0].content[0].text, /^\{\{SHOGGOTH_SECRET_/u);
    assert.equal(upstream.body.commands.search_query[0].recency, 1);
    assert.equal(upstream.body.commands.response_length, "short");
    assert.deepEqual(upstream.body.settings, request.settings);
  }));
test("standalone search rejects other routes, failed projection, redirects and invalid responses", async () =>
  fixture(async ({ gateway, received, projection, respond }) => {
    const chatgpt = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const apiKey = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
    const local = await gateway.bindLocal({ scope: SCOPE });
    const input = { commands: { search_query: [{ q: "public documentation" }] } };
    for (const route of [apiKey, local]) {
      assert((await send(route, input, {}, "/alpha/search")).status >= 400);
    }
    const project = projection.project.bind(projection);
    projection.project = async () => {
      throw Object.assign(Error("fixture"), { code: "SECRET_PROCESSING_UNAVAILABLE" });
    };
    assert.equal((await send(chatgpt, input, {}, "/alpha/search")).status, 400);
    assert.equal(received.length, 0);
    projection.project = project;
    respond((_req, res) =>
      res
        .writeHead(307, { location: "https://untrusted.invalid/", "set-cookie": "private" })
        .end(SYNTHETIC_AUTH),
    );
    const redirected = await send(chatgpt, input, {}, "/alpha/search");
    assert.equal(redirected.status, 502);
    assert.equal(redirected.headers.get("location"), null);
    assert.equal(redirected.headers.get("set-cookie"), null);
    assert(!redirected.text.includes(SYNTHETIC_AUTH));
    respond((_req, res) => res.writeHead(200).end("{}"));
    const invalid = await send(chatgpt, input, {}, "/alpha/search");
    assert.equal(invalid.status, 502);
    assert.equal(JSON.parse(invalid.text).error.code, "CODEX_WEB_SEARCH_UNAVAILABLE");
    assert.equal(received.length, 2);
  }));
test("browser requests, arbitrary destinations and unverified remote history never dispatch", async () =>
  fixture(async ({ gateway, received }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    for (const [body, headers, suffix] of [
      [{ input: "public" }, { origin: "https://untrusted.invalid" }, "/responses"],
      [{ input: "public" }, {}, "/responses?upstream=https://untrusted.invalid"],
      [{ input: "public" }, {}, "/v1/models"],
      [{ input: "public", previous_response_id: "unverified" }, {}, "/responses"],
    ])
      assert.equal((await send(route, body, headers, suffix)).status, 400);
    await assert.rejects(gateway.bind({ scope: SCOPE, providerKind: "custom-responses" }), {
      code: "SECRET_MODEL_ROUTE_UNSUPPORTED",
    });
    assert.equal(received.length, 0);
  }));
test("unverified opaque history continues unchanged under the original-content policy", async () =>
  fixture(async ({ gateway, received }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const original = { input: [{ type: "reasoning", encrypted_content: "old-opaque-value" }] };
    assert.equal((await send(route, original)).status, 200);
    assert.deepEqual(received[0].body, original);
    assert.equal(received.length, 1);
  }));
test("redirects and upstream diagnostics cannot disclose auth or create a second request", async () =>
  fixture(async ({ gateway, received, respond }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "openai-api-key" });
    respond((_req, res) => {
      res.writeHead(307, { location: "https://untrusted.invalid/steal", "set-cookie": "private" });
      res.end(SYNTHETIC_AUTH);
    });
    const result = await send(route, { input: "public" });
    assert.equal(result.status, 400);
    assert.equal(result.headers.get("location"), null);
    assert.equal(result.headers.get("set-cookie"), null);
    assert(!result.text.includes(SYNTHETIC_AUTH));
    assert.equal(received.length, 1);
    respond((_req, res) => {
      res.writeHead(401);
      res.end(SYNTHETIC_AUTH);
    });
    const denied = await send(route, { input: "public" });
    assert.equal(denied.status, 401);
    assert(!denied.text.includes(SYNTHETIC_AUTH));
    assert.equal(received.length, 2);
  }));
test("revocation while projection awaits cannot reach the upstream", async () =>
  fixture(async ({ gateway, projection, received }) => {
    let began, finish;
    const started = new Promise((resolve) => {
      began = resolve;
    });
    projection.project = async () => {
      began();
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    const pending = send(route, { input: "public" });
    await started;
    route.close();
    finish({ input: "public" });
    assert.equal((await pending).status, 400);
    assert.equal(received.length, 0);
  }));
test("closing and restarting invalidates every old route", async () =>
  fixture(async ({ gateway, received }) => {
    const route = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    await gateway.close();
    gateway.reset();
    const current = await gateway.bind({ scope: SCOPE, providerKind: "chatgpt" });
    assert.notEqual(current.baseUrl, route.baseUrl);
    assert.equal((await send(current, { input: "public" }, {}, "/responses/compact")).status, 200);
    assert.equal(received[0].path, "/backend-api/codex/responses/compact");
  }));

test("local diagnostics expose closed causes only, including wrapped disk failures", async () =>
  fixture(async ({ gateway, projection, received, diagnostics }) => {
    const route = await gateway.bindLocalSessions({ resolveScope: () => SCOPE });
    const canary = "PrivateDiagnosticCanary";
    for (const [error, reason, status = 503] of [
      [Object.assign(Error(canary), { code: canary }), "SECRET_MODEL_PROJECTION_FAILED"],
      [
        Object.assign(Error(canary), { code: "SECRET_DISCLOSURE_CANCELED" }),
        "SECRET_DISCLOSURE_CANCELED",
        400,
      ],
      [
        Object.assign(Error(canary), { code: "SECRET_DISCLOSURE_EXPIRED" }),
        "SECRET_DISCLOSURE_EXPIRED",
        400,
      ],
      [
        Object.assign(Error(canary), {
          code: "SECRET_STORE_UNCERTAIN",
          cause: { code: "ECONNRESET" },
        }),
        "SECRET_STORE_UNCERTAIN",
      ],
      [
        Object.assign(Error(canary), {
          code: "SECRET_PROCESSING_UNAVAILABLE",
          cause: { code: "ENOSPC" },
        }),
        "ENOSPC",
      ],
    ]) {
      projection.project = async () => {
        throw error;
      };
      const result = await send(
        route,
        { sessionId: "fixture", payload: { input: canary } },
        { "x-shoggoth-projection-retry": "1:" + canary },
        "/project",
      );
      assert.equal(result.status, status);
      assert.equal(result.headers.get("x-shoggoth-projection-error"), reason);
      assert(!JSON.stringify([result.text, [...result.headers], diagnostics]).includes(canary));
    }
    assert.equal(received.length, 0);
  }));

test("a local multi-session runtime cannot project unbound sessions or change ownership in flight", async () =>
  fixture(async ({ gateway, secrets, projection, received }) => {
    await secrets.prepare({ scope: SCOPE, operationId: "secret", text: "password: 123456" });
    const scopes = new Map([
      ["native-a", SCOPE],
      ["native-b", { ...SCOPE, sessionId: "other" }],
    ]);
    const route = await gateway.bindLocalSessions({ resolveScope: (id) => scopes.get(id) });
    assert.equal(route.ready(), false);
    assert.equal((await send(route, { protocol: 1 }, {}, "/ready")).status, 200);
    assert.equal(route.ready(), true);
    const project = (id) =>
      send(route, { sessionId: id, payload: { input: "123456" } }, {}, "/project");
    assert(!(await project("native-a")).text.includes("123456"));
    assert.equal(JSON.parse((await project("native-b")).text).input, "123456");
    const unbound = await project("forged");
    assert.equal(unbound.status, 503);
    assert.equal(
      unbound.headers.get("x-shoggoth-projection-error"),
      "SECRET_MODEL_IDENTITY_UNAVAILABLE",
    );
    assert.equal((await send(route, { input: "public" })).status, 503);
    let began, finish;
    const started = new Promise((resolve) => {
      began = resolve;
    });
    projection.project = async () => {
      began();
      return new Promise((resolve) => {
        finish = resolve;
      });
    };
    const waiting = project("native-a");
    await started;
    scopes.set("native-a", scopes.get("native-b"));
    finish({ input: "public" });
    assert.equal((await waiting).status, 503);
    assert.equal(received.length, 0);
    route.close();
    assert.equal(route.ready(), false);
  }));
