#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  NativeMcpClientManager,
  StdioMcpClient,
  RemoteMcpClient,
  CALL_TIMEOUT_MS,
  MCP_PROGRESS_IDLE_TIMEOUT_MS,
  MAX_CALL_TOTAL_TIMEOUT_MS,
  CONSECUTIVE_TIMEOUT_THRESHOLD,
} = require("../app/agent-service/native-mcp-client-manager");
const { McpProductToolController } = require("../app/agent-service/mcp-product-tool-controller");
const { startFixture } = require("./fixtures/mcp-connector-http-fixture.cjs");

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

function storeOf(...items) {
  const map = new Map(items.map(item => [item.id, item]));
  return {
    revision: 1,
    get: id => map.get(id),
    getPrivate: id => map.get(id),
    list: () => ({ revision: 1, servers: [...map.values()] }),
    map,
    update({ id, patch }) {
      map.set(id, { ...map.get(id), ...patch });
      this.revision += 1;
    },
  };
}

function remoteSpec(id, url, updatedAt = 1) {
  return {
    id, name: id, enabled: true, secretRef: null,
    transport: { kind: "remote", protocol: "streamable-http", url },
    auth: { kind: "none" },
    updatedAt,
  };
}

function stdioSpec(id, file, cwd, updatedAt = 1) {
  return {
    id, name: id, enabled: true, secretRef: null,
    transport: { kind: "stdio-command", command: process.execPath, args: [file], cwd },
    auth: { kind: "none" },
    updatedAt,
  };
}

function writeStdioServer(root, filename, body) {
  const file = path.join(root, filename);
  fs.writeFileSync(file, body, "utf8");
  return file;
}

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
  if (mode === "slow_ok") {
    setTimeout(() => {
      send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: args.tag || "ok" }] } });
    }, args.delayMs || 120);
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
  if (mode === "progress_forever") {
    const token = m.params?._meta?.progressToken;
    let count = 0;
    const interval = setInterval(() => {
      count += 1;
      send({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: count } });
    }, args.intervalMs || 30);
    interval.unref();
    return;
  }
  if (mode === "bad_framing") {
    process.stdout.write("not-json-rpc\\n");
    return;
  }
  if (mode === "stdout_overflow") {
    process.stdout.write("a".repeat(1100 * 1024));
    return;
  }
  if (mode === "exit_now") {
    process.exit(1);
  }
  send({ jsonrpc: "2.0", id: m.id, result: { content: [{ type: "text", text: args.tag || "ok" }] } });
});
`;

test("default timeout constants are bounded and aligned", () => {
  assert.equal(CALL_TIMEOUT_MS, 120_000);
  assert.equal(MCP_PROGRESS_IDLE_TIMEOUT_MS, CALL_TIMEOUT_MS);
  assert.ok(Number.isSafeInteger(MAX_CALL_TOTAL_TIMEOUT_MS) && MAX_CALL_TOTAL_TIMEOUT_MS > CALL_TIMEOUT_MS);
  assert.ok(MAX_CALL_TOTAL_TIMEOUT_MS <= 15 * 60_000);
  assert.ok(Number.isSafeInteger(CONSECUTIVE_TIMEOUT_THRESHOLD) && CONSECUTIVE_TIMEOUT_THRESHOLD >= 2);
});

test("silent stdio server times out with MCP_SERVER_RESULT_UNKNOWN, sends notifications/cancelled, and preserves shared client on single timeout", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-stdio-timeout-"));
  const file = writeStdioServer(root, "server.cjs", STDIO_MULTI_BEHAVIOR_SERVER);
  const pids = [];
  const manager = new NativeMcpClientManager({
    store: storeOf(stdioSpec("stdio", file, root)),
    callTimeoutMs: 80,
    maxCallTotalTimeoutMs: 400,
    consecutiveTimeoutThreshold: 3,
    spawn: (cmd, args, opts) => { const c = spawn(cmd, args, opts); pids.push(c.pid); return c; },
  });
  try {
    await manager.listTools("stdio");
    assert.equal(pids.length, 1);
    const started = Date.now();
    await assert.rejects(manager.callTool("stdio", "op", { mode: "silent" }), { code: "MCP_SERVER_RESULT_UNKNOWN" });
    assert.ok(Date.now() - started < 1500, "silent stdio call must fail within bounded timeout");
    // Shared client should still be alive after a single isolated timeout and have received notifications/cancelled.
    const cancelledRes = await manager.callTool("stdio", "op", { mode: "get_cancelled" });
    const cancelledIds = JSON.parse(cancelledRes.content[0].text);
    assert.equal(cancelledIds.length, 1);
    assert.equal(pids.length, 1, "isolated single timeout must not recycle the shared client");
  } finally {
    await manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("stdio progress notifications renew idle timer up to finite total cap", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-stdio-progress-"));
  const file = writeStdioServer(root, "server.cjs", STDIO_MULTI_BEHAVIOR_SERVER);
  const manager = new NativeMcpClientManager({
    store: storeOf(stdioSpec("stdio", file, root)),
    callTimeoutMs: 90,
    maxCallTotalTimeoutMs: 260,
    consecutiveTimeoutThreshold: 3,
  });
  try {
    await manager.listTools("stdio");
    // 3 ticks * 45ms + 45ms = ~180ms > 90ms idle timeout, but < 260ms total cap -> succeeds!
    const ok = await manager.callTool("stdio", "op", { mode: "progress_then_ok", ticks: 3, intervalMs: 45 });
    assert.equal(ok.content[0].text, "progress-done");
    // Infinite progress every 30ms must still hit maxCallTotalTimeoutMs (260ms).
    const started = Date.now();
    await assert.rejects(
      manager.callTool("stdio", "op", { mode: "progress_forever", intervalMs: 30 }),
      { code: "MCP_SERVER_RESULT_UNKNOWN" },
    );
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 200 && elapsed < 1500, `expected total cap timeout around 260ms, got ${elapsed}ms`);
  } finally {
    await manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parallel stdio calls survive sibling MCP_SERVER_CALL_FAILED, -32602, oversized result, cancellation, and isolated single timeout", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-stdio-parallel-"));
  const file = writeStdioServer(root, "server.cjs", STDIO_MULTI_BEHAVIOR_SERVER);
  const pids = [];
  const manager = new NativeMcpClientManager({
    store: storeOf(stdioSpec("stdio", file, root)),
    callTimeoutMs: 90,
    maxCallTotalTimeoutMs: 500,
    consecutiveTimeoutThreshold: 3,
    spawn: (cmd, args, opts) => { const c = spawn(cmd, args, opts); pids.push(c.pid); return c; },
  });
  try {
    await manager.listTools("stdio");
    assert.equal(pids.length, 1);

    // 1. Sibling fails with MCP_SERVER_CALL_FAILED
    const [healthy1] = await Promise.all([
      manager.callTool("stdio", "op", { mode: "slow_ok", delayMs: 50, tag: "s1" }),
      assert.rejects(manager.callTool("stdio", "op", { mode: "fail_call" }), { code: "MCP_SERVER_CALL_FAILED" }),
    ]);
    assert.equal(healthy1.content[0].text, "s1");

    // 2. Sibling fails with -32602
    const [healthy2] = await Promise.all([
      manager.callTool("stdio", "op", { mode: "slow_ok", delayMs: 50, tag: "s2" }),
      assert.rejects(manager.callTool("stdio", "op", { mode: "invalid_params" }), { code: "MCP_SERVER_ARGUMENTS_REJECTED" }),
    ]);
    assert.equal(healthy2.content[0].text, "s2");

    // 3. Sibling fails with MCP_SERVER_RESPONSE_TOO_LARGE
    const [healthy3] = await Promise.all([
      manager.callTool("stdio", "op", { mode: "slow_ok", delayMs: 50, tag: "s3" }),
      assert.rejects(manager.callTool("stdio", "op", { mode: "oversized_result" }), { code: "MCP_SERVER_RESPONSE_TOO_LARGE" }),
    ]);
    assert.equal(healthy3.content[0].text, "s3");

    // 4. Sibling is cancelled via AbortSignal
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 20);
    const [healthy4] = await Promise.all([
      manager.callTool("stdio", "op", { mode: "slow_ok", delayMs: 60, tag: "s4" }),
      assert.rejects(manager.callTool("stdio", "op", { mode: "silent" }, { signal: ac.signal }), { code: "MCP_SERVER_RESULT_UNKNOWN" }),
    ]);
    assert.equal(healthy4.content[0].text, "s4");

    // 5. Sibling hits an isolated single timeout while healthy sibling resolves after it
    const [healthy5] = await Promise.all([
      manager.callTool("stdio", "op", { mode: "progress_then_ok", ticks: 2, intervalMs: 55 }),
      assert.rejects(manager.callTool("stdio", "op", { mode: "silent" }), { code: "MCP_SERVER_RESULT_UNKNOWN" }),
    ]);
    assert.equal(healthy5.content[0].text, "progress-done");

    assert.equal(pids.length, 1, "all call-scoped errors must keep the same shared stdio child process");
  } finally {
    await manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("transport-fatal errors and consecutive timeouts exceeding threshold recycle shared stdio client", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-stdio-fatal-"));
  const file = writeStdioServer(root, "server.cjs", STDIO_MULTI_BEHAVIOR_SERVER);
  const pids = [];
  const manager = new NativeMcpClientManager({
    store: storeOf(stdioSpec("stdio", file, root)),
    callTimeoutMs: 60,
    maxCallTotalTimeoutMs: 300,
    consecutiveTimeoutThreshold: 2,
    spawn: (cmd, args, opts) => { const c = spawn(cmd, args, opts); pids.push(c.pid); return c; },
  });
  try {
    await manager.listTools("stdio");
    assert.equal(pids.length, 1);

    // 2 consecutive timeouts hit threshold=2 -> closes & recycles client
    await assert.rejects(manager.callTool("stdio", "op", { mode: "silent" }), { code: "MCP_SERVER_RESULT_UNKNOWN" });
    assert.equal(manager.clients.size, 1);
    await assert.rejects(manager.callTool("stdio", "op", { mode: "silent" }), { code: "MCP_SERVER_RESULT_UNKNOWN" });
    assert.equal(manager.clients.size, 0, "consecutive timeouts at threshold must recycle client");
    assert.throws(() => process.kill(pids[0], 0), e => e.code === "ESRCH");

    // Next call spawns a fresh child (#2)
    assert.equal((await manager.callTool("stdio", "op", { mode: "ok", tag: "fresh" })).content[0].text, "fresh");
    assert.equal(pids.length, 2);

    // Framing corruption -> transport-fatal -> recycles client
    await assert.rejects(manager.callTool("stdio", "op", { mode: "bad_framing" }), { code: "MCP_SERVER_RESPONSE_INVALID" });
    assert.equal(manager.clients.size, 0);

    // Next call spawns child (#3); stdout overflow -> transport-fatal -> recycles client
    assert.equal((await manager.callTool("stdio", "op", { mode: "ok", tag: "fresh2" })).content[0].text, "fresh2");
    assert.equal(pids.length, 3);
    await assert.rejects(manager.callTool("stdio", "op", { mode: "stdout_overflow" }), { code: "MCP_SERVER_RESPONSE_TOO_LARGE" });
    assert.equal(manager.clients.size, 0);
  } finally {
    await manager.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("silent remote server times out within bounded idle window while progress-emitting server continues up to total cap", async () => {
  const timers = new Set();
  const server = http.createServer((req, res) => {
    if (req.method === "GET") { res.writeHead(405); res.end(); return; }
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const msg = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (msg.method === "initialize") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "remote-fixture", version: "1" } } }));
        return;
      }
      if (msg.method === "notifications/initialized" || msg.method === "notifications/cancelled") {
        res.writeHead(202); res.end(); return;
      }
      if (msg.method === "tools/list") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "op", inputSchema: { type: "object" } }] } }));
        return;
      }
      if (msg.method === "tools/call") {
        const mode = msg.params?.arguments?.mode;
        const token = msg.params?._meta?.progressToken;
        if (mode === "silent") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          res.write(": keep-open\n\n");
          res.on("close", () => { if (!res.writableEnded) res.end(); });
          return;
        }
        if (mode === "progress_then_ok") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          res.flushHeaders();
          let count = 0;
          const iv = setInterval(() => {
            count += 1;
            if (!res.writableEnded) {
              res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: count, total: 4 } })}\n\n`);
            }
            if (count >= 4) {
              clearInterval(iv); timers.delete(iv);
              const t = setTimeout(() => {
                timers.delete(t);
                if (!res.writableEnded) {
                  res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: "remote-progress-ok" }] } })}\n\n`);
                  res.end();
                }
              }, 50);
              timers.add(t);
            }
          }, 50);
          timers.add(iv);
          res.on("close", () => { clearInterval(iv); timers.delete(iv); });
          return;
        }
        if (mode === "progress_forever") {
          res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
          res.flushHeaders();
          let count = 0;
          const iv = setInterval(() => {
            count += 1;
            if (!res.writableEnded) {
              res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: token, progress: count } })}\n\n`);
            }
          }, 30);
          timers.add(iv);
          res.on("close", () => { clearInterval(iv); timers.delete(iv); });
          return;
        }
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const manager = new NativeMcpClientManager({
    store: storeOf(remoteSpec("rem", `${origin}/mcp`)),
    callTimeoutMs: 150,
    maxCallTotalTimeoutMs: 550,
    consecutiveTimeoutThreshold: 3,
  });
  try {
    await manager.listTools("rem");

    // Silent remote server fails within bounded idle window (~150ms), not 1 hour.
    const t0 = Date.now();
    await assert.rejects(manager.callTool("rem", "op", { mode: "silent" }), { code: "MCP_SERVER_RESULT_UNKNOWN" });
    assert.ok(Date.now() - t0 < 1500, "silent remote call must time out promptly");

    // Progress-emitting remote server succeeds past 150ms idle window (< 550ms total cap).
    const ok = await manager.callTool("rem", "op", { mode: "progress_then_ok" });
    assert.equal(ok.content[0].text, "remote-progress-ok");

    // Progress-forever remote server still fails at maxCallTotalTimeoutMs (550ms).
    const t1 = Date.now();
    await assert.rejects(manager.callTool("rem", "op", { mode: "progress_forever" }), { code: "MCP_SERVER_RESULT_UNKNOWN" });
    const elapsed = Date.now() - t1;
    assert.ok(elapsed >= 400 && elapsed < 2000, `expected remote total cap around 550ms, got ${elapsed}ms`);
  } finally {
    for (const t of timers) clearInterval(t);
    await manager.close();
    await new Promise(r => server.close(r));
  }
});

test("RemoteMcpClient rejects start and queued callTool immediately with MCP_SERVER_EXITED after close without touching closed SDK client", async () => {
  const fixture = await startFixture();
  const client = new RemoteMcpClient(remoteSpec("rem-close", `${fixture.origin}/public`), {
    callTimeoutMs: 500,
    maxCallTotalTimeoutMs: 2000,
  });
  try {
    await client.start();
    let sdkCallCount = 0;
    let releaseFirst;
    const origSdkCall = client.client.callTool.bind(client.client);
    client.client.callTool = async (params, opts) => {
      sdkCallCount += 1;
      if (sdkCallCount === 1) {
        return new Promise((_resolve, reject) => {
          releaseFirst = () => reject(new Error("transport-closed"));
          opts.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }
      return origSdkCall(params, opts);
    };

    const first = client.callTool("echo", { value: "first" });
    const second = client.callTool("echo", { value: "second" });
    const third = client.callTool("echo", { value: "third" });

    // Wait a tick so first call enters sdkClient.callTool
    await new Promise(r => setTimeout(r, 20));
    await client.close();
    releaseFirst?.();

    await assert.rejects(first, e => ["MCP_SERVER_EXITED", "MCP_SERVER_RESULT_UNKNOWN"].includes(e.code));
    await assert.rejects(second, { code: "MCP_SERVER_EXITED" });
    await assert.rejects(third, { code: "MCP_SERVER_EXITED" });
    await assert.rejects(client.start(), { code: "MCP_SERVER_EXITED" });
    await assert.rejects(client.callTool("echo", { value: "after-close" }), { code: "MCP_SERVER_EXITED" });
    assert.equal(sdkCallCount, 1, "queued calls must never invoke the closed SDK client");
  } finally {
    await client.close();
    await fixture.close();
  }
});

test("concurrent _clientFor signature updates and NativeMcpClientManager.close leave zero clients and zero live child processes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-lifecycle-"));
  const file = writeStdioServer(root, "server.cjs", STDIO_MULTI_BEHAVIOR_SERVER);
  const store = storeOf(stdioSpec("srv", file, root, 1));
  const pids = [];
  let releaseSecret;
  let blockNextSecret = false;
  const secrets = {
    get: async () => {
      if (blockNextSecret) {
        blockNextSecret = false;
        await new Promise(r => { releaseSecret = r; });
      }
      return { env: {} };
    },
  };
  store.update({ id: "srv", patch: { secretRef: "sec-1", updatedAt: 1 } });
  const manager = new NativeMcpClientManager({
    store,
    secrets,
    spawn: (cmd, args, opts) => { const c = spawn(cmd, args, opts); pids.push(c.pid); return c; },
  });
  try {
    // Establish initial client
    assert.equal((await manager.callTool("srv", "op", { mode: "ok", tag: "v1" })).content[0].text, "v1");
    assert.equal(pids.length, 1);

    // Update signature and fire two concurrent calls + mid-flight close()
    blockNextSecret = true;
    store.update({ id: "srv", patch: { updatedAt: 2 } });
    const callA = manager.callTool("srv", "op", { mode: "ok", tag: "v2a" });
    const callB = manager.callTool("srv", "op", { mode: "ok", tag: "v2b" });
    // Wait until _create is suspended awaiting secrets.get
    while (!releaseSecret) await new Promise(r => setTimeout(r, 5));

    let closeResolved = false;
    const closing = manager.close().then(() => { closeResolved = true; });
    await new Promise(r => setTimeout(r, 20));
    assert.equal(closeResolved, false, "manager.close() must await in-flight per-ID transitions");

    releaseSecret();
    await closing;
    await assert.rejects(callA, { code: "MCP_REGISTRY_CLOSED" });
    await assert.rejects(callB, { code: "MCP_REGISTRY_CLOSED" });

    assert.equal(manager.clients.size, 0, "this.clients must be empty after close()");
    assert.equal(manager.transitions.size, 0, "this.transitions must be empty after close()");
    for (const pid of pids) {
      assert.throws(() => process.kill(pid, 0), e => e.code === "ESRCH");
    }
  } finally {
    await manager.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("McpProductToolController bounds non-approval mcp_server_call while exempting interactive user approvals", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "sgh-mcp-ctrl-"));
  const profile = { id: "profile-a", enabled: true, runtime: "codex", permissionPolicy: { approvalPolicy: "never" } };
  const run = { id: "run-a", profileId: "profile-a" };
  let capturedSignal = null;
  let approvalInvoked = false;
  const nativeMcpStore = {
    ...storeOf(remoteSpec("srv-a", "https://example.test/mcp")),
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
        // After approval resolves, complete quickly within remaining execution budget.
        return { content: [{ type: "text", text: "approved-and-done" }] };
      }
      // Stalled non-approval tool
      return new Promise((_resolve, reject) => {
        opts.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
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
      // Wait longer than mcpServerCallTimeoutMs (70ms) to prove approval waits are exempt!
      await new Promise(r => setTimeout(r, 150));
      return { approved: true };
    },
  });
  const authority = { profileId: "profile-a", callId: "00000000-0000-4000-8000-000000000001", confirmation: true };
  const scope = { runId: "run-a", assertCurrent: () => {} };

  try {
    // 1. Stalled non-approval mcp_server_call times out cleanly with MCP_SERVER_TIMEOUT
    await assert.rejects(
      controller.executionContext.run(scope, () => controller.handle("mcp_server_call", {
        serverId: "srv-a", toolName: "slow_tool", arguments: {},
      }, authority)),
      { code: "MCP_SERVER_TIMEOUT" },
    );
    assert.equal(capturedSignal.aborted, true);

    // 2. Interactive approval wait exceeding mcpServerCallTimeoutMs still succeeds!
    const approvedResult = await controller.executionContext.run(scope, () => controller.handle("mcp_server_call", {
      serverId: "srv-a", toolName: "approval_tool", arguments: { service: "gmail", action: "send", parameters: {} },
    }, { ...authority, callId: "00000000-0000-4000-8000-000000000002" }));
    assert.equal(approvalInvoked, true);
    assert.equal(approvedResult.result.content[0].text, "approved-and-done");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`PASS ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`FAIL ${name}`);
      console.error(error);
    }
  }
  console.log(`\n${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
})();
