#!/usr/bin/env node
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const http = require("node:http");
const {
  NativeMcpClientManager,
  RemoteMcpClient,
} = require("../app/agent-service/native-mcp-client-manager");
const { McpOAuthClient } = require("../app/agent-service/mcp-oauth-client");
const { McpConnectorSecrets } = require("../app/agent-service/mcp-connector-secrets");
const { startFixture, CANARY } = require("./fixtures/mcp-connector-http-fixture.cjs");

function memorySecrets() {
  const values = new Map();
  const secretStore = {
    get: async (id) => values.get(id) ?? null,
    put: async (id, raw) => values.set(id, raw),
    delete: async (id) => values.delete(id),
  };
  return new McpConnectorSecrets({ secretStore });
}

async function freePort() {
  const s = http.createServer();
  await new Promise((resolve) => s.listen(0, "127.0.0.1", resolve));
  const { port } = s.address();
  await new Promise((resolve) => s.close(resolve));
  return port;
}

function remote(id, url, auth = "none", protocol = "streamable-http") {
  return {
    id,
    name: id,
    enabled: true,
    secretRef: null,
    transport: { kind: "remote", protocol, url },
    auth: { kind: auth },
    updatedAt: 1,
  };
}

function storeOf(...items) {
  const map = new Map(items.map((item) => [item.id, item]));
  return {
    revision: 1,
    get: (id) => map.get(id),
    getPrivate: (id) => map.get(id),
    map,
    update({ id, patch }) {
      map.set(id, { ...map.get(id), ...patch });
      this.revision += 1;
    },
  };
}

async function login(oauth, id) {
  const start = await oauth.start(id);
  const authURL = new URL(start.authorizationUrl);
  const response = await fetch(authURL, { redirect: "manual" });
  const callback = response.headers.get("location");
  assert.equal((await fetch(callback)).status, 200);
  assert.equal(oauth.get(start.signInId).status, "authorized");
  return start;
}

async function startAsyncMcpServer(handler) {
  const streams = new Map();
  const connections = new Set();
  const state = {
    inFlight: 0,
    peakInFlight: 0,
    toolCalls: 0,
    requestIds: [],
    initializeCount: 0,
  };
  let origin;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, origin);
    const json = (status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    };
    const read = async () => {
      let text = "";
      for await (const chunk of req) text += chunk;
      return text;
    };
    try {
      if (url.pathname === "/sse") {
        if (req.method === "POST") return json(404, { error: "use sse" });
        const id = crypto.randomUUID();
        streams.set(id, res);
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.write(`event: endpoint\ndata: /messages?sessionId=${id}\n\n`);
        req.on("close", () => streams.delete(id));
        return;
      }
      if (req.method === "GET") {
        res.writeHead(405);
        return res.end();
      }
      if (req.method === "DELETE") {
        res.writeHead(200);
        return res.end();
      }
      const msg = JSON.parse(await read());
      if (msg.id === undefined) {
        res.writeHead(202);
        return res.end();
      }
      const sendRpc = (message, status = 200, streamed = false, extraHeaders = {}) => {
        if (url.pathname === "/messages" && status === 200) {
          streams
            .get(url.searchParams.get("sessionId"))
            ?.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
          res.writeHead(202);
          return res.end();
        }
        if (streamed) {
          res.writeHead(status, { "content-type": "text/event-stream", ...extraHeaders });
          return res.end(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
        }
        return json(status, message, extraHeaders);
      };
      if (msg.method === "initialize") {
        state.initializeCount += 1;
        return sendRpc({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "concurrency-fixture", version: "1" },
          },
        });
      }
      if (msg.method === "tools/list") {
        return sendRpc({
          jsonrpc: "2.0",
          id: msg.id,
          result: { tools: [{ name: "echo", inputSchema: { type: "object" } }] },
        });
      }
      if (msg.method === "tools/call") {
        state.toolCalls += 1;
        state.requestIds.push(msg.id);
        state.inFlight += 1;
        if (state.inFlight > state.peakInFlight) state.peakInFlight = state.inFlight;
        try {
          const reply = await handler(msg, { req, res, url, state });
          if (reply?.handled) return;
          if (reply?.disconnect) {
            req.socket.destroy();
            return;
          }
          if (reply?.rawStatus) {
            res.writeHead(reply.rawStatus, reply.headers || {});
            return res.end(reply.body || "");
          }
          if (reply?.error) {
            return sendRpc(
              { jsonrpc: "2.0", id: reply.id ?? msg.id, error: reply.error },
              reply.status ?? 200,
              reply.streamed === true,
            );
          }
          return sendRpc({
            jsonrpc: "2.0",
            id: msg.id,
            result: reply?.result || {
              content: [{ type: "text", text: String(msg.params?.arguments?.value ?? "ok") }],
            },
          });
        } finally {
          state.inFlight -= 1;
        }
      }
      return sendRpc({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32601, message: "Unknown method" },
      });
    } catch {
      if (!res.headersSent) json(400, {});
      else res.end();
    }
  });
  server.on("connection", (socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    state,
    async close() {
      for (const stream of streams.values()) stream.end();
      for (const socket of connections) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("concurrent callTool invocations overlap on streamable-http and sse transports without head-of-line blocking", async () => {
  for (const [protocol, pathname] of [
    ["streamable-http", "/mcp"],
    ["sse", "/sse"],
  ]) {
    let releaseFirst;
    const bothArrived = new Promise((resolve) => {
      releaseFirst = resolve;
    });
    const fixture = await startAsyncMcpServer(async (msg) => {
      const value = msg.params.arguments.value;
      if (value === "first") {
        await Promise.race([bothArrived, new Promise((resolve) => setTimeout(resolve, 600))]);
      } else if (value === "second") {
        releaseFirst();
      } else if (msg.params.arguments.delayMs) {
        await new Promise((resolve) => setTimeout(resolve, msg.params.arguments.delayMs));
      }
      return { result: { content: [{ type: "text", text: value }] } };
    });
    const manager = new NativeMcpClientManager({
      store: storeOf(remote("srv", `${fixture.origin}${pathname}`, "none", protocol)),
    });
    try {
      await manager.listTools("srv");
      const [first, second] = await Promise.all([
        manager.callTool("srv", "echo", { value: "first" }),
        manager.callTool("srv", "echo", { value: "second" }),
      ]);
      assert.equal(first.content[0].text, "first");
      assert.equal(second.content[0].text, "second");
      assert.ok(
        fixture.state.peakInFlight >= 2,
        `${protocol}: expected overlapping in-flight calls, got peak=${fixture.state.peakInFlight}`,
      );
      assert.equal(
        fixture.state.initializeCount,
        1,
        `${protocol}: shared session should not re-handshake`,
      );

      // Head-of-line isolation: 1000ms slow call must not block 50ms fast call
      let slowDone = false;
      const t0 = performance.now();
      const slowPromise = manager
        .callTool("srv", "echo", { value: "slow", delayMs: 1000 })
        .then((r) => {
          slowDone = true;
          return r;
        });
      const fastResult = await manager.callTool("srv", "echo", { value: "fast", delayMs: 50 });
      const fastMs = performance.now() - t0;
      assert.equal(fastResult.content[0].text, "fast");
      assert.equal(
        slowDone,
        false,
        `${protocol}: fast call must resolve while slow call is still in flight`,
      );
      assert.ok(fastMs < 300, `${protocol}: fast call took ${Math.round(fastMs)}ms`);
      const slowResult = await slowPromise;
      assert.equal(slowResult.content[0].text, "slow");
    } finally {
      await manager.close();
      await fixture.close();
    }
  }
});

test("concurrent calls with identical tool name and arguments complete independently with distinct requestIds", async () => {
  let arrived = 0;
  let releaseBoth;
  const barrier = new Promise((resolve) => {
    releaseBoth = resolve;
  });
  const fixture = await startAsyncMcpServer(async (msg) => {
    arrived += 1;
    if (arrived === 2) releaseBoth();
    await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 600))]);
    return {
      result: { content: [{ type: "text", text: `id:${msg.id}:${msg.params.arguments.value}` }] },
    };
  });
  const manager = new NativeMcpClientManager({
    store: storeOf(remote("same", `${fixture.origin}/mcp`)),
  });
  try {
    await manager.listTools("same");
    const [a, b] = await Promise.all([
      manager.callTool("same", "echo", { value: "duplicate-payload" }),
      manager.callTool("same", "echo", { value: "duplicate-payload" }),
    ]);
    assert.equal(fixture.state.peakInFlight, 2);
    assert.equal(fixture.state.requestIds.length, 2);
    assert.notEqual(fixture.state.requestIds[0], fixture.state.requestIds[1]);
    assert.equal(a.content[0].text, `id:${fixture.state.requestIds[0]}:duplicate-payload`);
    assert.equal(b.content[0].text, `id:${fixture.state.requestIds[1]}:duplicate-payload`);
    const client = await manager._clientFor("same");
    assert.equal(client.inFlightCalls.size, 0);
  } finally {
    await manager.close();
    await fixture.close();
  }
});

test("concurrent Invalid params (-32602) replies reject only the matching call while sibling calls succeed", async () => {
  const modes = [
    {
      name: "json-200",
      protocol: "streamable-http",
      pathname: "/mcp",
      reply: { status: 200, streamed: false },
    },
    {
      name: "streamed-sse",
      protocol: "streamable-http",
      pathname: "/mcp",
      reply: { status: 200, streamed: true },
    },
    {
      name: "http-400-json",
      protocol: "streamable-http",
      pathname: "/mcp",
      reply: { status: 400, streamed: false },
    },
    {
      name: "legacy-sse",
      protocol: "sse",
      pathname: "/sse",
      reply: { status: 200, streamed: false },
    },
  ];
  for (const mode of modes) {
    let arrived = 0;
    let release;
    const barrier = new Promise((resolve) => {
      release = resolve;
    });
    const fixture = await startAsyncMcpServer(async (msg) => {
      arrived += 1;
      if (arrived === 2) release();
      await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 600))]);
      if (msg.params.arguments.value === "bad") {
        return { ...mode.reply, error: { code: -32602, message: `invalid ${CANARY}` } };
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
      return { result: { content: [{ type: "text", text: "good-ok" }] } };
    });
    const manager = new NativeMcpClientManager({
      store: storeOf(remote("inv", `${fixture.origin}${mode.pathname}`, "none", mode.protocol)),
    });
    try {
      await manager.listTools("inv");
      const clientBefore = await manager._clientFor("inv");
      const [badResult, goodResult] = await Promise.allSettled([
        manager.callTool("inv", "echo", { value: "bad" }),
        manager.callTool("inv", "echo", { value: "good" }),
      ]);
      assert.equal(fixture.state.peakInFlight, 2, `${mode.name}: expected overlap`);
      assert.equal(badResult.status, "rejected", `${mode.name}: bad call must reject`);
      assert.equal(
        badResult.reason.code,
        "MCP_SERVER_ARGUMENTS_REJECTED",
        `${mode.name}: wrong error code`,
      );
      assert.equal(badResult.reason.message.includes(CANARY), false, `${mode.name}: leaked canary`);
      assert.equal(goodResult.status, "fulfilled", `${mode.name}: sibling call must succeed`);
      assert.equal(goodResult.value.content[0].text, "good-ok");
      assert.equal(
        await manager._clientFor("inv"),
        clientBefore,
        `${mode.name}: argument rejection should not evict client`,
      );
      assert.equal(clientBefore.inFlightCalls.size, 0);
    } finally {
      await manager.close();
      await fixture.close();
    }
  }
});

test("concurrent disconnect, 401, and 403 reject only the affected call with zero replays and drain sibling calls before close", async () => {
  const cases = [
    { name: "disconnect", failReply: { disconnect: true } },
    { name: "http-401", failReply: { rawStatus: 401, headers: { "www-authenticate": "Bearer" } } },
    {
      name: "http-403-no-challenge",
      failReply: { rawStatus: 403, headers: { "content-type": "text/plain" }, body: "denied" },
    },
    {
      name: "http-403-challenge",
      failReply: {
        rawStatus: 403,
        headers: { "www-authenticate": 'Bearer error="insufficient_scope"' },
      },
    },
  ];
  for (const tc of cases) {
    let siblingArrivedResolve;
    const siblingArrived = new Promise((resolve) => {
      siblingArrivedResolve = resolve;
    });
    let releaseSibling;
    const siblingGate = new Promise((resolve) => {
      releaseSibling = resolve;
    });
    let failDispatches = 0;
    const fixture = await startAsyncMcpServer(async (msg) => {
      if (msg.params.arguments.value === "sibling") {
        siblingArrivedResolve();
        await siblingGate;
        return { result: { content: [{ type: "text", text: "sibling-survived" }] } };
      }
      failDispatches += 1;
      return tc.failReply;
    });
    const manager = new NativeMcpClientManager({
      store: storeOf(remote("err", `${fixture.origin}/mcp`)),
    });
    try {
      await manager.listTools("err");
      const oldClient = await manager._clientFor("err");
      const siblingPromise = manager.callTool("err", "echo", { value: "sibling" });
      await siblingArrived;
      // Failing call rejects immediately without waiting for sibling, with zero replays
      await assert.rejects(
        manager.callTool("err", "echo", { value: "fail" }),
        { code: "MCP_SERVER_RESULT_UNKNOWN" },
        `${tc.name}: expected MCP_SERVER_RESULT_UNKNOWN`,
      );
      assert.equal(failDispatches, 1, `${tc.name}: failing call must not be replayed`);
      assert.equal(
        manager.clients.has("err"),
        false,
        `${tc.name}: failed client must be evicted immediately`,
      );
      assert.equal(
        oldClient.closed,
        false,
        `${tc.name}: evicted client must stay open while sibling is draining`,
      );

      // A new call creates a fresh client while the old client is still draining
      const freshClient = await manager._clientFor("err");
      assert.notEqual(freshClient, oldClient, `${tc.name}: new calls must get a fresh client`);

      // Release sibling on the old client and verify it succeeds and then triggers deferred close
      releaseSibling();
      const siblingResult = await siblingPromise;
      assert.equal(siblingResult.content[0].text, "sibling-survived");
      await new Promise((resolve) => setImmediate(resolve));
      assert.equal(
        oldClient.closed,
        true,
        `${tc.name}: old client must close after sibling drains`,
      );
      assert.equal(oldClient.inFlightCalls.size, 0);
      assert.equal(manager.drainingClients.size, 0);
    } finally {
      releaseSibling?.();
      await manager.close();
      await fixture.close();
    }
  }
});

test("concurrent OAuth-authenticated calls against an expired token trigger exactly 1 token refresh", async () => {
  const fixture = await startFixture();
  const secrets = memorySecrets();
  const store = storeOf(remote("oauth-concurrent", `${fixture.origin}/mcp`, "oauth-dcr"));
  const oauth = new McpOAuthClient({ store, secrets, callbackPort: await freePort() });
  const manager = new NativeMcpClientManager({ store, secrets, oauth });
  try {
    await login(oauth, "oauth-concurrent");
    await manager.listTools("oauth-concurrent");
    const saved = await secrets.read("oauth-concurrent");
    await secrets.write("oauth-concurrent", { oauthToken: { ...saved.oauthToken, expiresAt: 0 } });
    assert.equal(fixture.state.refreshes, 0);

    const results = await Promise.all([
      manager.callTool("oauth-concurrent", "echo", { value: "call-1" }),
      manager.callTool("oauth-concurrent", "echo", { value: "call-2" }),
      manager.callTool("oauth-concurrent", "echo", { value: "call-3" }),
      manager.callTool("oauth-concurrent", "echo", { value: "call-4" }),
    ]);
    assert.deepEqual(
      results.map((r) => r.content[0].text),
      ["call-1", "call-2", "call-3", "call-4"],
    );
    assert.equal(
      fixture.state.refreshes,
      1,
      "concurrent expired-token calls must share a single OAuth refresh",
    );
  } finally {
    await manager.close();
    await oauth.close();
    await fixture.close();
  }
});

test("concurrent checkAccount: true call does not alter error classification for a sibling checkAccount: false call", async () => {
  const endpoint = "https://notebook.googleapis.com/mcp";
  let arrived = 0;
  let releaseBoth;
  const barrier = new Promise((resolve) => {
    releaseBoth = resolve;
  });
  const client = new RemoteMcpClient(remote("gemini-notebook", endpoint, "none"), {
    readinessTimeoutMs: 1000,
    fetch: async (_url, init) => {
      if (init.method === "DELETE") return new Response(null, { status: 200 });
      if (init.method !== "POST") return new Response(null, { status: 405 });
      const msg = JSON.parse(init.body);
      if (msg.id === undefined) return new Response(null, { status: 202 });
      if (msg.method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            protocolVersion: "2025-11-25",
            capabilities: { tools: {} },
            serverInfo: { name: "Notebook", version: "1" },
          },
        });
      }
      if (msg.method === "tools/call") {
        arrived += 1;
        if (arrived === 2) releaseBoth();
        await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 600))]);
        return Response.json(
          {
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              isError: true,
              content: [
                {
                  type: "text",
                  text: "Gemini Notebook API has not been used in project 123456 before or it is disabled.",
                },
              ],
            },
          },
          { status: 403 },
        );
      }
      return Response.json({ jsonrpc: "2.0", id: msg.id, result: { tools: [] } });
    },
  });
  try {
    await client.start();
    const [accountCheck, businessCall] = await Promise.allSettled([
      client.callTool("list_notebooks", { pageSize: 1 }, { checkAccount: true }),
      client.callTool("list_notebooks", { pageSize: 1 }, { checkAccount: false }),
    ]);
    assert.equal(arrived, 2, "both calls must overlap in flight");
    assert.equal(accountCheck.status, "rejected");
    assert.equal(accountCheck.reason.code, "MCP_GEMINI_NOTEBOOK_API_DISABLED");
    assert.equal(businessCall.status, "rejected");
    assert.equal(businessCall.reason.code, "MCP_SERVER_RESULT_UNKNOWN");
    assert.equal(client.inFlightCalls.size, 0);
  } finally {
    await client.close();
  }
});

test("a queued cancellation releases only that waiter, preserving order across sessions", {
  timeout: 6000,
}, async (t) => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const seen = [];
  const fixture = await startAsyncMcpServer(async (msg) => {
    const value = msg.params.arguments.value;
    seen.push(value);
    if (value === "first") {
      entered.resolve();
      await release.promise;
    }
    return { result: { content: [{ type: "text", text: value }] } };
  });
  const manager = new NativeMcpClientManager({
    store: storeOf(remote("ordered", fixture.origin + "/mcp")),
  });
  t.after(async () => {
    release.resolve();
    await manager.close();
    await fixture.close();
  });
  const call = (value, session, signal) =>
    manager.callTool("ordered", "echo", { value }, { orderKey: ["profile", session], signal });
  const first = call("first", "a");
  await entered.promise;
  const controller = new AbortController();
  const canceled = assert.rejects(call("canceled", "a", controller.signal), {
    code: "MCP_SERVER_CALL_FAILED",
  });
  const last = call("last", "a");
  controller.abort();
  await canceled;
  assert.equal((await call("other", "b")).content[0].text, "other");
  assert.deepEqual(seen, ["first", "other"]);
  release.resolve();
  await Promise.all([first, last]);
  assert.deepEqual(seen, ["first", "other", "last"]);
  assert.equal(manager.orderedCalls.size, 0);
});

test("cancel during OAuth authorization cannot issue a delayed tool POST", {
  timeout: 6000,
}, async (t) => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const fixture = await startAsyncMcpServer(async () => ({ result: { content: [] } }));
  const oauth = { authorization: async () => ({}) };
  const client = new RemoteMcpClient(remote("auth", fixture.origin + "/mcp", "oauth-client"), {
    oauth,
  });
  t.after(async () => {
    release.resolve({});
    await client.close();
    await fixture.close();
  });
  await client.start();
  oauth.authorization = async () => {
    entered.resolve();
    return release.promise;
  };
  const controller = new AbortController();
  const canceled = assert.rejects(client.callTool("echo", {}, { signal: controller.signal }), {
    code: "MCP_SERVER_CALL_FAILED",
  });
  await entered.promise;
  controller.abort();
  release.resolve({});
  await canceled;
  await client.listTools();
  assert.equal(fixture.state.toolCalls, 0);
  assert.equal(client.inFlightCalls.size, 0);
});

test("three idle remote calls retire the client after a progressing sibling finishes", {
  timeout: 8000,
}, async (t) => {
  let dispatched = 0,
    progressTimer,
    finish;
  const fetch = async (_url, init) => {
    if (!init.body) return new Response(null, { status: 405 });
    const { id, method, params } = JSON.parse(init.body);
    if (method === "initialize")
      return Response.json({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "fixture", version: "1" },
        },
      });
    if (method !== "tools/call") return new Response(null, { status: 202 });
    dispatched++;
    const stream = new ReadableStream({
      start(controller) {
        if (params.name !== "work") return;
        let progress = 0;
        const send = (message) =>
          controller.enqueue(
            Buffer.from("event: message\ndata: " + JSON.stringify(message) + "\n\n"),
          );
        progressTimer = setInterval(
          () =>
            send({
              jsonrpc: "2.0",
              method: "notifications/progress",
              params: { progressToken: params._meta.progressToken, progress: ++progress },
            }),
          40,
        );
        finish = () => {
          clearInterval(progressTimer);
          send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "done" }] } });
          controller.close();
        };
      },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  };
  const manager = new NativeMcpClientManager({
    store: storeOf(remote("timed", "http://127.0.0.1:1/mcp")),
    fetch,
    callTimeoutMs: 320,
  });
  t.after(async () => {
    clearInterval(progressTimer);
    await manager.close();
  });
  const client = await manager._clientFor("timed");
  const work = manager.callTool("timed", "work", {});
  await Promise.all(
    [1, 2, 3].map(() =>
      assert.rejects(manager.callTool("timed", "silent", {}), {
        code: "MCP_SERVER_RESULT_UNKNOWN",
      }),
    ),
  );
  assert.equal(client.closed, false);
  assert.equal(client.inFlightCalls.size, 1);
  finish();
  assert.equal((await work).content[0].text, "done");
  assert.equal(dispatched, 4);
  assert.equal(client.closed, true);
  assert.equal(client.inFlightCalls.size, 0);
});
