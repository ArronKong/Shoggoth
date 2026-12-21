#!/usr/bin/env node
"use strict";
// Request lifecycle through actual product tools, Service REST, Controller,
// owner RPC, native WorkRun confirmation and external durable ACK ledger.
// Native model and external Host/broker are controlled; no paid provider used.
const assert = require("node:assert/strict"),
  crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http"),
  { pathToFileURL } = require("node:url"),
  { WebSocketServer } = require("ws");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const { startFixture, CANARY } = require("./fixtures/mcp-connector-http-fixture.cjs");
const { ControlledHost, startHermes, until } = require("./mcp-connector-agent-lanes-e2e.cjs");
const { createFederationHostServer } = require("../app/federation-host-server");
const { MCP_CONNECTION_CONFIRMATION } = require("../app/mcp-connection-host");
const { ensureCredential, readCredential } = require("../app/agent-service/external-host-pairing");
const { requestService } = require("../app/agent-service/client");
const { authenticateMcpSession, createMcpStdioHandler } = require("../app/shoggoth-mcp-helper");
const { PROTOCOL_VERSION } = require("../app/agent-service/server");
const { mcpConnectorSubjectId } = require("../app/core/mcp-connector-identity");
const uuid = () => crypto.randomUUID();
class RequestHost extends ControlledHost {
  async resolveMcpConnectionSession({ agentId, sessionId }) {
    await this.getAgent(agentId);
    return [this.id + "-p5-session", `agent:${agentId}:canonical`].includes(sessionId)
      ? { sessionKey: `agent:${agentId}:canonical`, kind: "direct" }
      : null;
  }
}
async function main() {
  let f,
    host,
    helper,
    hermes,
    nowOffset = 0;
  const ocHost = new RequestHost("openclaw"),
    hermesHost = new RequestHost("hermes"),
    provider = await startFixture(),
    broker = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise((resolve) => broker.once("listening", resolve));
  const origin = `http://127.0.0.1:${broker.address().port}`,
    confirmations = [];
  let drop = false,
    failProbe = false;
  broker.on("connection", (socket, request) => {
    assert.equal(request.url, "/__chatws");
    assert.equal(request.headers.origin, origin);
    socket.on("message", (raw) => {
      const frame = JSON.parse(raw);
      confirmations.push(frame);
      assert.equal(frame.params.message, MCP_CONNECTION_CONFIRMATION);
      if (drop) return socket.terminate();
      socket.send(
        JSON.stringify({
          type: "res",
          id: frame.id,
          ok: true,
          payload: { runId: "controlled-ack", status: "started" },
        }),
      );
    });
  });
  const proxy = http.createServer(async (req, res) => {
    try {
      if (failProbe) {
        res.writeHead(503, { "content-type": "application/json" });
        return res.end("{}");
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const response = await fetch(provider.origin + "/public", {
        method: req.method,
        headers: Object.fromEntries(
          Object.entries(req.headers).filter(
            ([name]) =>
              !["host", "connection", "content-length", "transfer-encoding"].includes(name),
          ),
        ),
        ...(!["GET", "HEAD"].includes(req.method) ? { body: Buffer.concat(chunks) } : {}),
      });
      res.writeHead(response.status, {
        "content-type": response.headers.get("content-type") || "application/json",
      });
      res.end(Buffer.from(await response.arrayBuffer()));
    } catch {
      res.writeHead(502);
      res.end();
    }
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  const mcpUrl = `http://127.0.0.1:${proxy.address().port}/mcp`;
  try {
    f = await startInspirationFixture({
      groupControlledRuntime: true,
      extraBackends: [ocHost, hermesHost],
      serviceOptions: {
        now: () => Date.now() + nowOffset,
        prewarmMcpAuth: false,
        autoSparkNotes: false,
        setCronTimer: () => 1,
        clearCronTimer() {},
        setProactiveTimer: () => 1,
        clearProactiveTimer() {},
      },
    });
    await f.desktopHost.stop();
    const startHost = async () => {
      host = createFederationHostServer({
        paths: f.paths,
        registry: f.registry,
        mcpConnectionOrigin: origin,
      });
      await host.start();
    };
    await startHost();
    const rest = async (endpoint, body, code) => {
      const response = await fetch(
          f.url + "/__api/connectors/mcp/" + endpoint,
          body === undefined
            ? {}
            : {
                method: "POST",
                headers: { Origin: f.url, "Content-Type": "application/json" },
                body: JSON.stringify(body),
              },
        ),
        result = await response.json();
      assert.equal(JSON.stringify(result).includes(CANARY), false);
      if (code) assert.equal(result.code, code, JSON.stringify(result));
      else assert.equal(response.status, 200, JSON.stringify(result));
      return result;
    };
    const list = () => rest("list"),
      added = await rest("add", {
        source: { kind: "custom" },
        name: "Lifecycle fixture",
        option: { kind: "remote", protocol: "streamable-http", url: mcpUrl },
        fields: { headers: { "X-Api-Key": CANARY } },
        expectedRevision: (await list()).revision,
      }),
      serverId = added.server.id;
    assert.equal(added.server.status, "ready", JSON.stringify(added.server));
    const created = await f.ipc("agent.create", {
        operationId: uuid(),
        backendId: "shoggoth",
        name: "Request lifecycle",
        defaultCwd: null,
        createdAt: Date.now(),
      }),
      profile = f.service.productStore.getAgentProfile(created.profile.id),
      session = (
        await f.ipc("chat.session.create", {
          operationId: uuid(),
          profileId: profile.id,
          workspace: f.paths.defaultWorkspaceDir,
          createdAt: Date.now(),
        })
      ).session;
    let context;
    const control = async (action, params) => {
      const id = uuid(),
        dir = path.join(f.root, "group-control"),
        file = path.join(dir, id + ".response.json");
      fs.writeFileSync(
        path.join(dir, id + ".request.json"),
        JSON.stringify({ id, action, threadId: context.threadId, turnId: context.turnId, params }),
        { mode: 0o600 },
      );
      const value = await until(
        () => {
          try {
            return JSON.parse(fs.readFileSync(file));
          } catch {
            return null;
          }
        },
        (v) => v !== null,
        action,
      );
      assert.equal(value.error, undefined);
      return value.result;
    };
    const { run } = await f.ipc("chat.send", {
      operationId: uuid(),
      sessionKey: session.sessionKey,
      prompt: "Request a secure MCP setup card.",
      createdAt: Date.now(),
    });
    context = await until(
      () => f.service.workRunCoordinator.runContexts.get(run.id),
      (v) => v?.threadId && v?.turnId,
      "native runtime",
    );
    const auth = await authenticateMcpSession({
      paths: f.paths,
      runtimeProfileId: profile.runtimeProfileId,
      runtimeAccountId: profile.runtimeAccountId,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (v) => Buffer.from(v),
        decryptString: (v) => v.toString(),
      },
    });
    helper = createMcpStdioHandler({
      paths: f.paths,
      runtimeProfileId: profile.runtimeProfileId,
      runtimeAccountId: profile.runtimeAccountId,
      sessionToken: auth.token,
      bindRuntimeCalls: true,
      requestService,
    });
    await helper({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: { elicitation: {} },
        clientInfo: { name: "request-lifecycle", version: "1" },
      },
    });
    const nativeCall = async (name, args) => {
      const response = await helper(
        { jsonrpc: "2.0", id: uuid(), method: "tools/call", params: { name, arguments: args } },
        {
          requestClient: async (method, params) => {
            assert.equal(method, "elicitation/create");
            assert.ok(params._meta?.["shoggoth/runtime-call-binding"]);
            return control("binding", params);
          },
        },
      );
      const value = response.result.structuredContent;
      assert.equal(value.error, undefined, JSON.stringify(value));
      return value;
    };
    const secretArgs = {
        serverId,
        field: "header:X-Api-Key",
        purpose: "Fill this credential securely",
      },
      native = await nativeCall("mcp_server_request_secret", secretArgs),
      nativeAgain = await nativeCall("mcp_server_request_secret", secretArgs),
      nativePending = await nativeCall("mcp_server_request_secret", {
        ...secretArgs,
        purpose: "Leave this request pending until expiry",
      });
    assert.equal(nativeAgain.requestId, native.requestId);
    assert.equal(native.status, "pending");
    assert.equal(native.expiresAt - native.createdAt, 86400000);
    const nativeOwner = {
      profileId: profile.id,
      sessionKey: session.sessionKey,
      transcriptSessionId: session.id,
    };
    assert.equal(f.service.chatUiStore.listConnectionRequests(nativeOwner).length, 2);
    assert.equal(
      f.service.mcpConnectorController.requests.get(native.requestId).owner.runId,
      run.id,
    );
    await control("complete");
    await f.service.workRunCoordinator.waitForTerminal(run.id);
    const gatewayQuery = new URLSearchParams({
      backendId: "shoggoth",
      agentId: profile.agentId,
      sessionKey: `agent:${profile.agentId}:${session.sessionKey}`,
    });
    const cards = await rest(`requests?${gatewayQuery}`);
    assert.deepEqual(
      cards.items.find((item) => item.requestId === nativePending.requestId),
      nativePending,
    );
    gatewayQuery.set("agentId", "other-agent");
    await rest(`requests?${gatewayQuery}`, undefined, "MCP_REQUEST_ACCESS_DENIED");
    failProbe = true;
    await rest(
      "request-complete",
      {
        requestId: native.requestId,
        fields: { headers: { "X-Api-Key": CANARY } },
        expectedRevision: (await list()).revision,
      },
      "MCP_SERVER_PROBE_FAILED",
    );
    assert.equal(f.service.mcpConnectorController.requests.get(native.requestId).status, "pending");
    assert.equal(
      f.service.workRunCoordinator.getChatRunByOperation(native.requestId, session.sessionKey),
      null,
    );
    failProbe = false;
    const complete = await rest("request-complete", {
      requestId: native.requestId,
      fields: { headers: { "X-Api-Key": CANARY } },
      expectedRevision: (await list()).revision,
    });
    assert.equal(complete.status, "completed");
    const ack = await until(
      () =>
        f.service.workRunCoordinator.getChatRunByOperation(native.requestId, session.sessionKey),
      (v) => v !== null,
      "native completion run",
    );
    context = await until(
      () => f.service.workRunCoordinator.runContexts.get(ack.id),
      (v) => v?.threadId && v?.turnId,
      "native confirmation context",
    );
    await control("complete");
    await f.service.workRunCoordinator.waitForTerminal(ack.id);
    const nativeRunCount = f.service.productStore.listWorkRuns().length;
    assert.deepEqual(await rest("request-complete", { requestId: native.requestId }), complete);
    assert.equal(f.service.productStore.listWorkRuns().length, nativeRunCount);
    assert.equal(
      f.service.chatUiStore.getConnectionRequest(nativeOwner, native.requestId).status,
      "completed",
    );
    console.log(
      "PASS native request: actual helper+Runtime owner, duplicate pending idempotent, real probe failure retry, UI projection, one actual confirmation WorkRun",
    );
    ensureCredential(f.paths, "openclaw");
    ensureCredential(f.paths, "hermes");
    ocHost.addAgent("oc-p5-new");
    hermesHost.addAgent("hermes-p5-new");
    const { createAdapter } = await import(
        pathToFileURL(
          path.join(__dirname, "../resources/external-plugin-adapters/openclaw/index.mjs"),
        ).href
      ),
      adapter = createAdapter({
        instanceId: "openclaw-request-host",
        credential: () => readCredential(f.paths, "openclaw"),
        requestService: (method, params, options) =>
          requestService(
            f.paths,
            { id: uuid(), version: PROTOCOL_VERSION, method, params },
            options,
          ),
      }),
      tools = new Map();
    let before;
    adapter.register({
      on(name, fn) {
        if (name === "before_tool_call") before = fn;
      },
      registerTool(factory, { name }) {
        tools.set(name, factory);
      },
    });
    const ocCall = async (name, args, turn) => {
      const ctx = { agentId: "oc-p5-new", sessionId: "openclaw-p5-session", runId: turn },
        id = uuid();
      before({ toolName: name, toolCallId: id }, ctx);
      return (await tools.get(name)(ctx).execute(id, args)).details;
    };
    hermes = startHermes(f);
    await hermes.ready;
    const cases = [];
    for (const lane of [
      { backend: "openclaw", agent: "oc-p5-new", call: ocCall },
      { backend: "hermes", agent: "hermes-p5-new", call: hermes.call },
    ]) {
      const args = { url: mcpUrl, purpose: "Connect this MCP service" },
        request = await lane.call("mcp_server_request_connection", args, "request-turn"),
        duplicate = await lane.call("mcp_server_request_connection", args, "request-turn");
      assert.ok(request.requestId, JSON.stringify(request));
      assert.equal(duplicate.requestId, request.requestId);
      const owner = f.service.mcpConnectorController.requests.get(request.requestId).owner;
      assert.equal(owner.profileId, mcpConnectorSubjectId(lane.backend, lane.agent));
      assert.equal(owner.sessionKey, `agent:${lane.agent}:canonical`);
      assert.equal(owner.backendId, lane.backend);
      assert.equal(owner.agentId, lane.agent);
      const query =
        "requests?" +
        new URLSearchParams({
          backendId: lane.backend,
          agentId: lane.agent,
          sessionKey: owner.sessionKey,
        });
      assert.equal((await rest(query)).items[0].requestId, request.requestId);
      const done = await rest("request-complete", { requestId: request.requestId, serverId });
      assert.equal(done.status, "completed");
      assert.equal(confirmations.filter((frame) => frame.id === request.requestId).length, 1);
      assert.equal(
        confirmations.find((frame) => frame.id === request.requestId).params.sessionKey,
        owner.sessionKey,
      );
      await rest("request-complete", { requestId: request.requestId, serverId });
      assert.equal(confirmations.filter((frame) => frame.id === request.requestId).length, 1);
      const pending = await lane.call(
          "mcp_server_request_connection",
          { ...args, purpose: "Keep pending across restart" },
          "request-turn",
        ),
        lost = await lane.call(
          "mcp_server_request_connection",
          { ...args, purpose: "Uncertain confirmation" },
          "request-turn",
        );
      drop = true;
      await rest(
        "request-complete",
        { requestId: lost.requestId, serverId },
        "MCP_REQUEST_ACK_UNKNOWN",
      );
      drop = false;
      await rest(
        "request-complete",
        { requestId: lost.requestId, serverId },
        "MCP_REQUEST_ACK_UNKNOWN",
      );
      assert.equal(confirmations.filter((frame) => frame.id === lost.requestId).length, 1);
      assert.equal(f.service.mcpConnectorController.requests.get(lost.requestId).status, "pending");
      cases.push({ lane, request, pending, lost, owner, query });
      console.log(
        "PASS " +
          lane.backend +
          " requests: actual adapter -> trusted canonical owner -> Service REST completion -> one fixed broker confirmation; lost ACK stays pending and is not replayed",
      );
    }
    await host.stop();
    await startHost();
    await f.backend.stop();
    await f.service.stop();
    await f.service.start();
    await f.backend.start();
    for (const entry of cases) {
      const items = (await rest(entry.query)).items;
      assert.equal(items.find((v) => v.requestId === entry.request.requestId).status, "completed");
      assert.equal(items.find((v) => v.requestId === entry.pending.requestId).status, "pending");
      await rest("request-complete", { requestId: entry.request.requestId, serverId });
      await rest(
        "request-complete",
        { requestId: entry.lost.requestId, serverId },
        "MCP_REQUEST_ACK_UNKNOWN",
      );
      assert.equal(confirmations.filter((frame) => frame.id === entry.request.requestId).length, 1);
      assert.equal(confirmations.filter((frame) => frame.id === entry.lost.requestId).length, 1);
    }
    const nativeQuery =
      "requests?" +
      new URLSearchParams({
        backendId: "shoggoth",
        agentId: profile.id,
        sessionKey: session.sessionKey,
      });
    assert.equal(
      (await rest(nativeQuery)).items.find((v) => v.requestId === native.requestId).status,
      "completed",
    );
    assert.equal(
      f.service.chatUiStore.getConnectionRequest(nativeOwner, native.requestId).status,
      "completed",
    );
    assert.equal(
      f.service.chatUiStore.getConnectionRequest(nativeOwner, nativePending.requestId).status,
      "pending",
    );
    await rest("request-complete", { requestId: native.requestId });
    assert.equal(f.service.productStore.listWorkRuns().length, nativeRunCount);
    nowOffset = 86400001;
    for (const { pending, query } of cases) {
      assert.equal(
        (await rest(query)).items.find((v) => v.requestId === pending.requestId).status,
        "expired",
      );
      await rest(
        "request-complete",
        { requestId: pending.requestId, serverId },
        "MCP_REQUEST_EXPIRED",
      );
    }
    assert.equal(
      (await rest(nativeQuery)).items.find((v) => v.requestId === nativePending.requestId).status,
      "expired",
    );
    assert.equal(
      f.service.chatUiStore.getConnectionRequest(nativeOwner, nativePending.requestId).status,
      "expired",
    );
    await rest(
      "request-complete",
      { requestId: nativePending.requestId, serverId },
      "MCP_REQUEST_EXPIRED",
    );
    for (const entry of cases) {
      assert.equal(
        (await rest("request-complete", { requestId: entry.request.requestId, serverId })).status,
        "completed",
      );
      await rest(
        "request-complete",
        { requestId: entry.lost.requestId, serverId },
        "MCP_REQUEST_EXPIRED",
      );
      assert.equal(confirmations.filter((frame) => frame.id === entry.request.requestId).length, 1);
      assert.equal(confirmations.filter((frame) => frame.id === entry.lost.requestId).length, 1);
    }
    assert.equal(
      (await rest("request-complete", { requestId: native.requestId })).status,
      "completed",
    );
    assert.equal(f.service.productStore.listWorkRuns().length, nativeRunCount);
    const checkTree = (dir) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) checkTree(file);
        else if (entry.isFile()) assert.equal(fs.readFileSync(file).includes(CANARY), false, file);
      }
    };
    checkTree(f.paths.nativeMcpDir);
    checkTree(path.join(f.paths.stateDir, "agents"));
    assert.ok(confirmations.every((frame) => !JSON.stringify(frame).includes(CANARY)));
    assert.equal(confirmations.length, 4);
    assert.equal(
      provider.state.calls,
      0,
      "setup card verification must never execute business tools/call",
    );
    console.log(
      "PASS actual Service+App Host restart: pending/completed retained, unknown ACK remains fenced, no repeat confirmations, native+federation 24h expiry and credential-free cards/transcripts",
    );
  } finally {
    const failures = [];
    for (const action of [
      () => hermes?.close(),
      () => helper?.close(),
      () => host?.stop(),
      () => f?.close(),
      () => provider.close(),
      () => {
        for (const socket of broker.clients) socket.terminate();
        return new Promise((resolve) => broker.close(resolve));
      },
      () =>
        new Promise((resolve) => {
          proxy.closeAllConnections();
          proxy.close(resolve);
        }),
    ])
      try {
        await action();
      } catch (error) {
        failures.push(error);
      }
    // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
    if (failures.length) throw new AggregateError(failures, "request fixture cleanup");
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.stack);
    process.exitCode = 1;
  });
module.exports = { run: main };
