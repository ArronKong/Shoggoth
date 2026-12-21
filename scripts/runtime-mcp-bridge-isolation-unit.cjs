#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const test = require("node:test");
const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { MCP_STDIO_PROTOCOL_VERSION } = require("../app/shoggoth-mcp-helper");
const { FakeHost } = require("./shoggoth-work-run-coordinator-unit.cjs");
const { RuntimeMcpGateIssuer } = require("../app/agent-service/runtime-mcp-gate");
const {
  RESIDENT_PRODUCT_TOOLS,
  PRODUCT_TOOL_SEARCH,
  PRODUCT_TOOL_CALL,
} = require("../app/agent-service/product-tool-exposure");
const { PRODUCT_RESULT_READ } = require("../app/agent-service/product-tool-results");
const { waitUntil } = require("./fixtures/runtime-bridge-harness.cjs");

function conversation(socketPath) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(socketPath);
    const frames = [];
    let buffer = "";
    let waiter = null;
    socket.on("error", (error) => {
      reject(error);
      waiter?.reject(error);
    });
    socket.on("data", (bytes) => {
      buffer += bytes.toString();
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      for (let end; (end = buffer.indexOf("\n")) !== -1; ) {
        const value = JSON.parse(buffer.slice(0, end));
        buffer = buffer.slice(end + 1);
        if (waiter) {
          const current = waiter;
          waiter = null;
          current.resolve(value);
        } else frames.push(value);
      }
    });
    socket.once("connect", () =>
      resolve({
        send: (value) => socket.write(`${JSON.stringify(value)}\n`),
        next: () =>
          frames.length
            ? Promise.resolve(frames.shift())
            : new Promise((yes, no) => {
                const timer = setTimeout(() => {
                  waiter = null;
                  no(new Error("bridge response timed out"));
                }, 2000);
                waiter = {
                  resolve: (value) => {
                    clearTimeout(timer);
                    yes(value);
                  },
                  reject: (error) => {
                    clearTimeout(timer);
                    no(error);
                  },
                };
              }),
        close: () => socket.destroy(),
      }),
    );
  });
}

test("parallel bridges retain independent tokens and terminal authority never revives for another run", async () => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/sgmbi-"));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
    profileRoot: path.join(root, "profile"),
  });
  let calls = 0;
  let bridgeRunId = null;
  const host = new FakeHost([]);
  const service = createAgentService({
    paths,
    version: "bridge-isolation-fixture",
    runtimePool: {
      async get() {
        return host;
      },
      async stop() {},
      async stopAll() {},
    },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptString: (value) => value.toString(),
    },
    runtimeMcpGateIssuer: {
      open() {
        return this;
      },
      close() {},
      createMcpServer() {
        throw new Error("fixture does not launch real runtimes");
      },
      consume() {
        return { consumed: true, executionRunId: bridgeRunId };
      },
    },
    mcpProductToolController: {
      async handle(name) {
        assert.equal(name, "app_status");
        calls += 1;
        return { fixture: true };
      },
    },
  });
  let bridge;
  let secondBridge;
  try {
    await service.start();
    const profile = service.productStore.listAgentProfiles()[0];
    // Both sessions share the Agent workspace even with sibling directories.
    // The second bridge only reads app_status, so it needs no writer lease.
    const firstWorkspace = path.join(root, "first-workspace");
    fs.mkdirSync(firstWorkspace);
    const session = service.chatSessionStore.createSession({
      operationId: "bridge-fixture-session",
      profileId: profile.id,
      workspace: firstWorkspace,
      createdAt: Date.now(),
    });
    const secondWorkspace = path.join(root, "second-workspace");
    fs.mkdirSync(secondWorkspace);
    const secondSession = service.chatSessionStore.createSession({
      operationId: "bridge-second-session",
      profileId: profile.id,
      workspace: secondWorkspace,
      permissionMode: "read-only",
      createdAt: Date.now(),
    });
    const start = async (operationId, selectedSession = session) => {
      const ack = await service.workRunCoordinator.send({
        operationId,
        sessionKey: selectedSession.sessionKey,
        prompt: "local fixture only",
      });
      await service.workRunCoordinator.waitForIdle(ack.run.id);
      assert.equal(service.workRunCoordinator.getRun(ack.run.id).status, "running");
      return ack.run.id;
    };
    const openBridge = async (runId) => {
      bridgeRunId = runId;
      const connection = await conversation(paths.socketPath);
      connection.send({
        version: PROTOCOL_VERSION,
        method: "mcp.runtime.bridge.open",
        params: {
          runtimeProfileId: profile.runtimeProfileId,
          runtimeAccountId: profile.runtimeAccountId,
          gatePath: path.join(paths.runtimeDir, "fixture.gate"),
          nonce: "a".repeat(64),
          parentPid: process.pid,
        },
      });
      assert.deepEqual(await connection.next(), { ok: true, result: { bridged: true } });
      connection.send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: MCP_STDIO_PROTOCOL_VERSION,
          capabilities: {},
          clientInfo: { name: "isolation-fixture", version: "1" },
        },
      });
      assert.equal((await connection.next()).result.protocolVersion, MCP_STDIO_PROTOCOL_VERSION);
      return connection;
    };
    const firstRunId = await start("bridge-run-one");
    bridge = await openBridge(firstRunId);
    const call = async (id, connection = bridge) => {
      connection.send({
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: "app_status", arguments: {} },
      });
      return connection.next();
    };
    assert.equal((await call(2)).result.isError, false);
    assert.equal(calls, 1);
    const secondRunId = await start("bridge-run-two", secondSession);
    secondBridge = await openBridge(secondRunId);
    assert.equal(
      (await call(3)).result.isError,
      false,
      "opening another bridge must not revoke the first token",
    );
    assert.equal((await call(2, secondBridge)).result.isError, false);
    assert.equal(calls, 3);
    await service.workRunCoordinator.abort({
      operationId: "cancel-first",
      sessionKey: session.sessionKey,
      runId: firstRunId,
    });
    const afterTerminal = await call(4);
    assert.equal(
      afterTerminal.result?.isError === true || Boolean(afterTerminal.error),
      true,
      "a terminal run's established bridge must not reach the product controller",
    );
    assert.equal(calls, 3);
    assert.equal(
      (await call(3, secondBridge)).result.isError,
      false,
      "canceling run one must preserve run two's bridge",
    );
    const thirdRunId = await start("bridge-run-three");
    const duringNextRun = await call(5);
    assert.equal(
      duringNextRun.result?.isError === true || Boolean(duringNextRun.error),
      true,
      "starting another run must not reactivate the completed run's bridge",
    );
    assert.equal(calls, 4);
    await service.workRunCoordinator.abort({
      operationId: "cancel-second",
      sessionKey: secondSession.sessionKey,
      runId: secondRunId,
    });
    await service.workRunCoordinator.abort({
      operationId: "cancel-third",
      sessionKey: session.sessionKey,
      runId: thirdRunId,
    });
  } finally {
    bridge?.close();
    secondBridge?.close();
    await service.stop({ notify: false });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("resident bridge lists only resident and entry tools, supports search/call, and preserves Coordinator confirmation", async () => {
  const root = fs.realpathSync(fs.mkdtempSync("/tmp/sgmbi-res-"));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
    profileRoot: path.join(root, "profile"),
  });
  const helper = path.join(root, "Shoggoth");
  const parentBin = path.join(root, "pi-runtime");
  const bootstrap = path.join(root, "bootstrap.js");
  fs.writeFileSync(helper, "#!/bin/sh\n", { mode: 0o700 });
  fs.writeFileSync(parentBin, "#!/bin/sh\n", { mode: 0o700 });
  fs.writeFileSync(bootstrap, "bootstrap\n", { mode: 0o600 });
  const realParentBin = fs.realpathSync(parentBin);
  const gateIssuer = new RuntimeMcpGateIssuer({
    paths,
    mcpHelperLaunch: { command: helper, argsPrefix: [] },
    bootstrapPath: bootstrap,
    getProcessIdentity: (pid) => (pid === process.pid ? "resident-bridge-parent" : ""),
    getProcessLink: (pid) =>
      pid === process.pid
        ? { ppid: 1, executable: realParentBin, command: `${realParentBin} --stdio` }
        : { ppid: 0, executable: "", command: "" },
  });
  const productCalls = [];
  const host = new FakeHost([]);
  const service = createAgentService({
    paths,
    version: "resident-bridge-fixture",
    runtimePool: {
      async get() {
        return host;
      },
      async stop() {},
      async stopAll() {},
    },
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString: (value) => Buffer.from(value),
      decryptString: (value) => value.toString(),
    },
    runtimeMcpGateIssuer: gateIssuer,
    mcpProductToolController: {
      async handle(name, _args, authority) {
        productCalls.push({ name, confirmed: authority.confirmation === true });
        if (name === "app_status") return { fixture: true };
        if (name === "browser_status") return { available: true, reason: null, sessions: [] };
        if (name === "browser_session_open") return { opened: true };
        throw new Error(`unexpected tool call: ${name}`);
      },
    },
  });
  let bridge;
  try {
    await service.start();
    const profile = service.productStore.listAgentProfiles()[0];
    const workspace = path.join(root, "workspace");
    fs.mkdirSync(workspace);
    const session = service.chatSessionStore.createSession({
      operationId: "resident-bridge-session",
      profileId: profile.id,
      workspace,
      createdAt: Date.now(),
    });
    const ack = await service.workRunCoordinator.send({
      operationId: "resident-bridge-run",
      sessionKey: session.sessionKey,
      prompt: "resident bridge fixture",
    });
    await service.workRunCoordinator.waitForIdle(ack.run.id);
    const runId = ack.run.id;
    assert.equal(service.workRunCoordinator.getRun(runId).status, "running");

    const descriptor = gateIssuer.createMcpServer({
      runtimeProfileId: profile.runtimeProfileId,
      runtimeAccountId: profile.runtimeAccountId,
      parentPid: process.pid,
      parentExecutable: parentBin,
      executionRunId: runId,
      toolExposure: "resident",
    });
    const env = Object.fromEntries(descriptor.env.map(({ name, value }) => [name, value]));
    const gateRaw = fs.readFileSync(env.SHOGGOTH_RUNTIME_MCP_GATE_FILE, "utf8");
    assert.equal(gateRaw.includes("toolExposure"), false);
    assert.equal(gateRaw.includes("resident"), false);

    bridge = await conversation(paths.socketPath);
    bridge.send({
      version: PROTOCOL_VERSION,
      method: "mcp.runtime.bridge.open",
      params: {
        runtimeProfileId: profile.runtimeProfileId,
        runtimeAccountId: profile.runtimeAccountId,
        gatePath: env.SHOGGOTH_RUNTIME_MCP_GATE_FILE,
        nonce: env.SHOGGOTH_RUNTIME_MCP_GATE_NONCE,
        parentPid: process.pid,
      },
    });
    assert.deepEqual(await bridge.next(), { ok: true, result: { bridged: true } });
    bridge.send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: MCP_STDIO_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "resident-runtime-fixture", version: "1" },
      },
    });
    assert.equal((await bridge.next()).result.protocolVersion, MCP_STDIO_PROTOCOL_VERSION);

    let seq = 10;
    const listedTools = [];
    let cursor;
    do {
      bridge.send({
        jsonrpc: "2.0",
        id: ++seq,
        method: "tools/list",
        ...(cursor ? { params: { cursor } } : {}),
      });
      const page = (await bridge.next()).result;
      listedTools.push(...page.tools.map((tool) => tool.name));
      cursor = page.nextCursor;
    } while (cursor);
    const expectedTools = [
      ...RESIDENT_PRODUCT_TOOLS,
      PRODUCT_TOOL_SEARCH,
      PRODUCT_TOOL_CALL,
      PRODUCT_RESULT_READ,
    ].sort();
    assert.deepEqual([...listedTools].sort(), expectedTools);
    assert.equal(
      listedTools.includes("app_status"),
      false,
      "non-resident tool must not be in resident tools/list",
    );

    bridge.send({
      jsonrpc: "2.0",
      id: ++seq,
      method: "tools/call",
      params: {
        name: PRODUCT_TOOL_SEARCH,
        arguments: { query: "cron", limit: 5 },
      },
    });
    const searchReply = (await bridge.next()).result;
    assert.equal(searchReply.isError, false);
    assert.equal(
      searchReply.structuredContent.tools.some((tool) => tool.name.startsWith("cron_")),
      true,
    );

    bridge.send({
      jsonrpc: "2.0",
      id: ++seq,
      method: "tools/call",
      params: {
        name: PRODUCT_TOOL_CALL,
        arguments: { name: "app_status", arguments: {} },
      },
    });
    const appStatusReply = (await bridge.next()).result;
    assert.equal(appStatusReply.isError, false);
    assert.deepEqual(appStatusReply.structuredContent, { fixture: true });
    assert.deepEqual(productCalls, [{ name: "app_status", confirmed: false }]);

    const run = () => service.workRunCoordinator.getRun(runId);
    const answerPrompt = async (action, answers) => {
      await waitUntil(
        () => ["waiting_approval", "waiting_input"].includes(run().status),
        "Coordinator confirmation prompt",
      );
      await service.workRunCoordinator.respondInput({
        operationId: `resident-answer-${++seq}`,
        runId,
        requestId: run().waitingRequestId,
        action,
        answers,
      });
      await waitUntil(() => run().status === "running", "run to resume after confirmation");
    };

    const browserArgs = { source: "chat", sourceId: session.sessionKey };
    bridge.send({
      jsonrpc: "2.0",
      id: ++seq,
      method: "tools/call",
      params: {
        name: PRODUCT_TOOL_CALL,
        arguments: { name: "browser_session_open", arguments: browserArgs },
      },
    });
    const cancelReplyPromise = bridge.next();
    await answerPrompt("cancel", {});
    const cancelReply = (await cancelReplyPromise).result;
    assert.equal(cancelReply.isError, false);
    assert.equal(cancelReply.structuredContent.canceled, true);
    assert.deepEqual(
      productCalls.filter((call) => call.name === "browser_session_open"),
      [],
      "cancelling confirmation via product_tool_call must prevent execution",
    );

    bridge.send({
      jsonrpc: "2.0",
      id: ++seq,
      method: "tools/call",
      params: {
        name: PRODUCT_TOOL_CALL,
        arguments: { name: "browser_session_open", arguments: browserArgs },
      },
    });
    const confirmReplyPromise = bridge.next();
    await answerPrompt("submit", { confirm_product_action: "确认执行" });
    const confirmReply = (await confirmReplyPromise).result;
    assert.equal(confirmReply.isError, false);
    assert.deepEqual(
      productCalls.filter((call) => call.name === "browser_session_open"),
      [{ name: "browser_session_open", confirmed: true }],
    );

    await service.workRunCoordinator.abort({
      operationId: "cancel-resident-run",
      sessionKey: session.sessionKey,
      runId,
    });
  } finally {
    bridge?.close();
    await service.stop({ notify: false });
    fs.rmSync(root, { recursive: true, force: true });
  }
});
