"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { NativeMcpClientManager, StdioMcpClient, RemoteMcpClient } = require("../app/agent-service/native-mcp-client-manager");
const { McpProductToolController } = require("../app/agent-service/mcp-product-tool-controller");

const STDIO_MULTI_BEHAVIOR_SERVER = `
const readline = require("node:readline");
const cancelled = [];
readline.createInterface({ input: process.stdin }).on("line", line => {
  const m = JSON.parse(line);
  if (!Object.hasOwn(m, "id")) {
    if (m.method === "notifications/cancelled") {
      cancelled.push(m.params?.requestId);
    }
    return;
  }
  const send = obj => process.stdout.write(JSON.stringify(obj) + "\\n");
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } });
    return;
  }
  if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "op", inputSchema: { type: "object" } }] } });
    return;
  }
  const args = m.params?.arguments || {};
  const mode = args.mode || "ok";
  if (mode === "silent") {
    return;
  }
  if (mode === "get_cancelled") {
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: JSON.stringify(cancelled) }] } });
    return;
  }
  if (mode === "fail_call") {
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32000, message: "boom" } });
    return;
  }
  if (mode === "invalid_params") {
    send({ jsonrpc: "2.0", id: m.id, error: { code: -32602, message: "bad args" } });
    return;
  }
  if (mode === "oversized_result") {
    send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "x".repeat(300 * 1024) }] } });
    return;
  }
  if (mode === "progress_then_ok") {
    const token = m.params?._meta?.progressToken;
    let count = 0;
    const total = args.ticks || 3;
    const interval = setInterval(() => {
      count += 1;
      send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: count, total } });
      if (count >= total) {
        clearInterval(interval);
        setTimeout(() => {
          send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: "progress-done" }] } });
        }, args.intervalMs || 40);
      }
    }, args.intervalMs || 40);
    return;
  }
  if (mode === "bad_framing") {
    process.stdout.write("not-json-rpc\\n");
    return;
  }
  send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: args.tag || "ok" }] } });
});
`;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-mcp-idle-"));
  const file = path.join(root, "server.cjs");
  fs.writeFileSync(file, STDIO_MULTI_BEHAVIOR_SERVER);
  const spec = { id: "stdio", enabled: true, auth: { kind: "none" }, updatedAt: 1,
    transport: { kind: "stdio-command", command: process.execPath, args: [file], cwd: root } };
  const manager = new NativeMcpClientManager({ store: { get: () => spec }, callTimeoutMs: 180 });
  t.after(async () => {
    await manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const call = (mode, args = {}, options) => manager.callTool("stdio", "op", { mode, ...args }, options);
  return { manager, call, spec };
}

test("stdio only renews a matching advancing progress token and preserves official metadata", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const client = new StdioMcpClient({});
  client.ready = Promise.resolve();
  client.trustedOfficialBridge = true;
  const writes = [];
  client._write = msg => writes.push(msg);
  const result = assert.rejects(client.callTool("op", {}, { officialAccountAction: true }), { code: "MCP_SERVER_RESULT_UNKNOWN" });
  await Promise.resolve();
  const [{ id, params }] = writes;
  assert.deepEqual(params._meta, { progressToken: id, "shoggoth/official-account-action": true });
  const progress = (progressToken, value) => client._consume(JSON.stringify({ jsonrpc: "2.0",
    method: "notifications/progress", params: { progressToken, progress: value } }) + "\n");
  for (let i = 0; i < 8; i++) {
    t.mock.timers.tick(110_000);
    assert.equal(client.pending.size, 1);
    progress(id, i);
  }
  t.mock.timers.tick(119_999);
  assert.equal(client.pending.size, 1);
  progress(id + 1, 100);
  progress(id, "bad");
  progress(id, 7);
  t.mock.timers.tick(1);
  await result;
  assert.deepEqual(writes.map(m => m.method), ["tools/call", "notifications/cancelled"]);
  assert.equal(writes[1].params.requestId, id);
  assert.equal(client.pending.size, 0);
  client._consume(JSON.stringify({ jsonrpc: "2.0", id, result: {} }) + "\n");
  assert.equal(writes.length, 2);
});

test("stdio isolates timeout, rejection, cancellation and oversized replies from a progressing sibling", async t => {
  const { manager, call } = fixture(t);
  await manager.listTools("stdio");
  const client = await manager._clientFor("stdio");
  const ac = new AbortController();
  const requests = [
    call("progress_then_ok", { ticks: 8 }),
    assert.rejects(call("silent"), { code: "MCP_SERVER_RESULT_UNKNOWN" }),
    assert.rejects(call("silent", {}, { signal: ac.signal }), { code: "MCP_SERVER_RESULT_UNKNOWN" }),
    assert.rejects(call("fail_call"), { code: "MCP_SERVER_CALL_FAILED" }),
    assert.rejects(call("invalid_params"), { code: "MCP_SERVER_ARGUMENTS_REJECTED" }),
    assert.rejects(call("oversized_result"), { code: "MCP_SERVER_RESPONSE_TOO_LARGE" }),
  ];
  setTimeout(() => ac.abort(), 40);
  const [reply] = await Promise.all(requests);
  assert.equal(reply.content[0].text, "progress-done");
  const cancelled = JSON.parse((await call("get_cancelled")).content[0].text);
  assert.equal(cancelled.length, 2);
  assert.equal(new Set(cancelled).size, 2);
  assert.equal(await manager._clientFor("stdio"), client);
  assert.equal(client.pending.size, 0);
});

test("three consecutive timeouts drain other calls before recycling, fatal frames close immediately", async t => {
  const { manager, call } = fixture(t);
  await manager.listTools("stdio");
  const client = await manager._clientFor("stdio");
  const timeout = () => assert.rejects(call("silent"), { code: "MCP_SERVER_RESULT_UNKNOWN" });
  await Promise.all([timeout(), timeout()]);
  await call("ok");
  await Promise.all([timeout(), timeout()]);
  assert.equal(await manager._clientFor("stdio"), client);
  const slow = call("progress_then_ok", { ticks: 7 });
  await timeout();
  assert.equal(client.closed, false);
  assert.equal((await slow).content[0].text, "progress-done");
  assert.equal(manager.clients.size, 0);
  assert.equal(client.closed, true);
  assert.equal((await call("ok")).content[0].text, "ok");
  await assert.rejects(call("bad_framing"), { code: "MCP_SERVER_RESPONSE_INVALID" });
  assert.equal(manager.clients.size, 0);
});

test("concurrent signature changes share one replacement and close waits for creation", async t => {
  const { manager, call, spec } = fixture(t);
  await call("ok");
  const old = await manager._clientFor("stdio");
  spec.updatedAt++;
  await Promise.all([call("ok"), call("ok")]);
  assert.equal(old.closed, true);
  const create = manager._create.bind(manager);
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  let creations = 0;
  manager._create = async current => {
    creations++;
    started.resolve();
    await release.promise;
    return create(current);
  };
  spec.updatedAt++;
  const calls = [call("ok"), call("ok")].map(p => assert.rejects(p, { code: "MCP_REGISTRY_CLOSED" }));
  await started.promise;
  const closing = manager.close();
  release.resolve();
  await Promise.all([closing, ...calls]);
  assert.equal(creations, 1);
  assert.equal(manager.clients.size, 0);
});

test("remote SDK renews progress without retrying a silent call or imposing a total deadline", async t => {
  const spec = { id: "remote", enabled: true, auth: { kind: "none" },
    transport: { kind: "remote", protocol: "streamable-http", url: "http://127.0.0.1:1/mcp" } };
  let calls = 0, interval;
  const fetch = async (_url, init) => {
    if (!init.body) return new Response(null, { status: 405 });
    const { method, id, params } = JSON.parse(init.body);
    if (method === "initialize") return Response.json({ jsonrpc: "2.0", id, result: {
      protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "1" } } });
    if (method !== "tools/call") return new Response(null, { status: 202 });
    calls++;
    const stream = new ReadableStream({
      start(controller) {
        if (calls === 1) return;
        const send = obj => controller.enqueue(Buffer.from("event: message\ndata: " + JSON.stringify(obj) + "\n\n"));
        let progress = 0;
        interval = setInterval(() => {
          if (++progress <= 6) return send({ jsonrpc: "2.0", method: "notifications/progress",
            params: { progressToken: params._meta.progressToken, progress } });
          clearInterval(interval);
          send({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "ok" }] } });
          controller.close();
        }, 40);
      },
      cancel() { clearInterval(interval); },
    });
    return new Response(stream, { headers: { "content-type": "text/event-stream" } });
  };
  assert.equal(new RemoteMcpClient(spec, { fetch }).callTimeoutMs, 120_000);
  const manager = new NativeMcpClientManager({ store: { get: () => spec }, fetch, callTimeoutMs: 180 });
  t.after(async () => { clearInterval(interval); await manager.close(); });
  const client = await manager._clientFor("remote");
  await assert.rejects(manager.callTool("remote", "op", {}), { code: "MCP_SERVER_RESULT_UNKNOWN" });
  assert.equal(calls, 1);
  assert.equal(await manager._clientFor("remote"), client);
  assert.equal((await manager.callTool("remote", "op", {})).content[0].text, "ok");
  assert.equal(calls, 2);
  await manager.close();
  await assert.rejects(client.callTool("op", {}), { code: "MCP_SERVER_EXITED" });
});

test("McpProductToolController bounds non-approval mcp_server_call while exempting interactive user approvals", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-ctrl-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = { id: "profile-a", enabled: true, runtime: "codex", permissionPolicy: { approvalPolicy: "never" } };
  const run = { id: "run-a", profileId: "profile-a" };
  let capturedSignal = null;
  let approvalInvoked = false;
  const spec = {
    id: "srv-a",
    name: "srv-a",
    enabled: true,
    secretRef: null,
    transport: { kind: "remote", protocol: "streamable-http", url: "https://example.test/mcp" },
    auth: { kind: "none" },
    updatedAt: 1,
  };
  const nativeMcpStore = {
    revision: 1,
    list: () => [spec],
    get: id => (id === spec.id ? spec : null),
    getPrivate: id => (id === spec.id ? spec : null),
    prepare: s => s,
    register: () => ({}),
    remove: () => ({}),
  };
  const nativeMcpClientManager = {
    probe: async () => [],
    closeServer: async () => {},
    listTools: async () => [{ name: "slow_tool", inputSchema: { type: "object" } }],
    callTool: async (_id, toolName, _args, opts) => {
      capturedSignal = opts.signal;
      if (toolName === "approval_tool") {
        approvalInvoked = true;
        const approved = await opts.requestApproval("Confirm action?", opts.signal);
        assert.equal(approved, true);
        return { content: [{ type: "text", text: "approved-and-done" }] };
      }
      return new Promise((_resolve, reject) => {
        const activeIo = setTimeout(() => {}, 5000);
        opts.signal?.addEventListener("abort", () => {
          clearTimeout(activeIo);
          reject(new Error("aborted"));
        }, { once: true });
      });
    },
  };
  const controller = new McpProductToolController({
    productStore: {
      getAgentProfile: () => profile,
      listAgentProfiles: () => [profile],
      addRunNote: () => {},
      lookupMcpToolCall: () => null,
      beginMcpToolCall: () => {},
      completeMcpToolCall: () => {},
    },
    domainController: { handle: async () => ({}) },
    kanbanStore: {
      getBoard: () => null, getCard: () => null, listCardRunLinks: () => [],
      getCardRunLinkByRunId: () => null, addComment: () => {}, addArtifact: () => {}, listArtifacts: () => [],
    },
    kanbanRunService: { requestCompletionFromAgent: async () => ({}) },
    cronStore: { getJob: () => null },
    workDispatcher: { getRun: () => run },
    toolRegistry: { get: () => ({ name: "mcp_server_call", risk: "write" }), publicProjection: () => ({ tools: [] }) },
    permissionEngine: { authorize: () => true, profileProjection: () => ({ tools: [] }) },
    notificationSender: async () => {},
    isSensitiveValue: () => false,
    artifactRoot: root,
    nativeMcpStore,
    nativeMcpClientManager,
    mcpServerCallTimeoutMs: 70,
    requestGoogleWorkspaceApproval: async () => {
      await new Promise(r => setTimeout(r, 150));
      return { approved: true };
    },
  });
  const authority = { profileId: "profile-a", callId: "00000000-0000-4000-8000-000000000001", confirmation: true };
  const scope = { runId: "run-a", assertCurrent: () => {} };

  await assert.rejects(
    controller.executionContext.run(scope, () => controller.handle("mcp_server_call", {
      serverId: "srv-a", toolName: "slow_tool", arguments: {},
    }, authority)),
    { code: "MCP_SERVER_TIMEOUT" },
  );
  assert.equal(capturedSignal.aborted, true);

  const approvedResult = await controller.executionContext.run(scope, () => controller.handle("mcp_server_call", {
    serverId: "srv-a", toolName: "approval_tool", arguments: { service: "gmail", action: "send", parameters: {} },
  }, { ...authority, callId: "00000000-0000-4000-8000-000000000002" }));
  assert.equal(approvalInvoked, true);
  assert.equal(approvedResult.result.content[0].text, "approved-and-done");
});
