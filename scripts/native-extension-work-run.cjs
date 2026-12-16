"use strict";
// Real Service/IPC, chat WorkRun, Helper binding, Hook pipeline, secret
// receipt broker and macOS sandbox. The model transport is deterministic.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { randomUUID } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { requestService, readClientToken } = require("../app/agent-service/client");
const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const {
  createMcpStdioHandler,
  authenticateMcpSession,
  MCP_STDIO_PROTOCOL_VERSION,
} = require("../app/shoggoth-mcp-helper");
const { InspirationRuntime } = require("./fixtures/inspiration-runtime.cjs");

const lengthManifest = {
  schemaVersion: 1,
  id: "units",
  name: "Length converter",
  description: "Convert meters to centimeters.",
  version: "1.0.0",
  tools: [
    {
      name: "centimeters",
      description: "Convert meters to centimeters.",
      inputSchema: {
        type: "object",
        required: ["meters"],
        additionalProperties: false,
        properties: { meters: { type: "number", description: "Length in meters" } },
      },
      source: "module.exports = args => String(100 * args.meters) + ' cm';",
    },
  ],
};
const profileId = DEFAULT_AGENT_PROFILE_ID;

async function startPluginRunFixture(t, manifest, prompt) {
  const serverId = "ext." + manifest.id;
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-ext-ipc-"));
  const paths = resolveServicePaths({
    homeDir: root,
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  const host = new InspirationRuntime(),
    turns = [];
  for (const name of ["threadStart", "threadInjectItems", "turnStart"]) {
    const original = host[name].bind(host);
    host[name] = (input) => {
      turns.push(structuredClone(input));
      return original(input);
    };
  }
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => value.toString(),
  };
  const service = createAgentService({
    paths,
    safeStorage,
    autoSparkNotes: false,
    prewarmMcpAuth: false,
    runtimePool: {
      async get() {
        return host;
      },
      async stopAll() {},
    },
    setCronTimer: () => 1,
    clearCronTimer() {},
    setProactiveTimer: () => 1,
    clearProactiveTimer() {},
  });
  let helper, session, current;
  t.after(async () => {
    await helper?.close();
    session?.close?.();
    await service.stop({ notify: false });
    fs.rmSync(root, { recursive: true, force: true });
  });
  await service.start();
  const ipc = (method, params) =>
    requestService(
      paths,
      {
        id: randomUUID(),
        token: readClientToken(paths),
        version: PROTOCOL_VERSION,
        method,
        params,
      },
      { timeoutMs: 10_000 },
    );
  const catalog = await ipc("nativeExtension.list", {});
  assert.equal(
    catalog.available,
    true,
    "Requires macOS sandbox-exec with a successful isolation probe",
  );
  const installed = await ipc("nativeExtension.install", {
    expectedRevision: catalog.revision,
    manifest,
  });
  assert.deepEqual(installed.items[0].profileIds, []);
  const assign = (expectedRevision, ...profileIds) =>
    ipc("nativeExtension.assign", { expectedRevision, id: manifest.id, profileIds });
  const profile = service.productStore.getAgentProfile(profileId);
  const identity = {
    paths,
    runtimeProfileId: profile.runtimeProfileId,
    runtimeAccountId: profile.runtimeAccountId,
    requestService,
  };
  session = await authenticateMcpSession({ ...identity, safeStorage });
  helper = createMcpStdioHandler({
    ...identity,
    sessionToken: session.token,
    bindRuntimeCalls: true,
  });
  await helper({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: MCP_STDIO_PROTOCOL_VERSION,
      capabilities: { elicitation: {} },
      clientInfo: { name: "native-extension-fixture", version: "1" },
    },
  });
  const { sessions } = await ipc("chat.session.list", {
    profileId,
    includeArchived: false,
    cursor: null,
    limit: 20,
  });
  const send = async () => {
    turns.length = 0;
    const { run } = await ipc("chat.send", {
      operationId: randomUUID(),
      sessionKey: sessions[0].sessionKey,
      prompt,
      createdAt: Date.now(),
    });
    const deadline = Date.now() + 12000;
    do {
      current = service.workDispatcher.getRun(run.id);
      if (current.status === "running" && current.runtimeTurnRef) return;
      assert.ok(
        ["queued", "starting", "running"].includes(current.status),
        JSON.stringify(current),
      );
      await delay(20);
    } while (Date.now() < deadline);
    assert.fail("Timed out waiting for WorkRun");
  };
  const complete = async () => {
    host.complete(current, "Done");
    await service.workRunCoordinator.waitForTerminal(current.id);
    await service.workRunCoordinator.waitForIdle(current.id);
    assert.equal(service.workDispatcher.getRun(current.id).status, "completed");
  };
  const call = async (name, args) => {
    const response = await helper(
      { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } },
      {
        requestClient: async (method, proof) => {
          assert.equal(method, "elicitation/create");
          if (proof.requestedSchema?.properties?.confirm_product_action) {
            assert.equal(name, "hook_grant");
            return { action: "accept", content: { confirm_product_action: "确认执行" } };
          }
          return host.request("mcpServer/elicitation/request", {
            ...proof,
            serverName: "shoggoth",
            threadId: current.runtimeSessionRef.sessionId,
            turnId: current.runtimeTurnRef.turnId,
          });
        },
      },
    );
    assert.ok(response.result?.structuredContent, JSON.stringify(response));
    return response.result.structuredContent;
  };
  const listed = async () =>
    (await call("mcp_server_list", {})).servers.some((item) => item.id === serverId);
  return { serverId, host, service, turns, installed, assign, send, complete, call, listed };
}

test("chat WorkRun receives the plugin only on grant, calls through MCP and honors Hooks and revocation", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const { serverId, host, service, turns, installed, assign, send, complete, call, listed } =
    await startPluginRunFixture(t, lengthManifest, "Convert a length using the enabled tool.");
  const invoke = (meters) =>
    call("mcp_server_call", { serverId, toolName: "centimeters", arguments: { meters } });
  await send();
  assert.equal(await listed(), false);
  const granted = await assign(installed.revision, profileId);
  assert.equal(await listed(), false);
  await complete();
  await send();
  assert.match(JSON.stringify(turns), /ext\.units/u, "per-run connector projection");
  assert.equal(await listed(), true);
  const tools = await call("mcp_server_tools", { serverId, cursor: 0, limit: 10 });
  assert.deepEqual(
    tools.items.map((tool) => tool.name),
    ["centimeters"],
  );
  assert.doesNotMatch(JSON.stringify(tools), /module\.exports/u);
  const result = await invoke(1.25);
  assert.equal(result.result?.content?.[0].text, "125 cm", JSON.stringify(result));
  assert.equal(result.operationStatus, "completed");
  assert.equal(result.retryAllowed, false);
  assert.equal((await invoke("invalid")).error.requestSent, false);
  const hook = await call("hook_register", {
    definition: {
      schemaVersion: 1,
      name: "Length guard",
      event: "tool.before",
      kind: "guard",
      scope: { workspace: "profile", sources: ["chat"] },
      matcher: { toolScopes: ["native_mcp"], toolNames: ["centimeters"], serverId },
      handler: {
        type: "builtin",
        name: "guard.condition",
        config: {
          conditions: [{ path: "arguments.meters", op: "gt", value: 5 }],
          decision: "block",
          reason: "Length limit",
        },
      },
    },
  });
  assert.ok(hook.hookId, JSON.stringify(hook));
  const ref = { hookId: hook.hookId, version: 1 };
  assert.equal(
    (await call("hook_test", { ...ref, payload: { arguments: { meters: 6 } } })).passed,
    true,
  );
  await call("hook_grant", ref);
  await call("hook_enable", { ...ref, expectedRevision: hook.revision });
  await complete();
  await send();
  assert.equal((await invoke(6)).error.code, "HOOK_BLOCKED");
  assert.equal((await invoke(2)).result.content[0].text, "200 cm");
  const revoked = await assign(granted.revision);
  assert.equal(await listed(), false);
  assert.equal((await invoke(2)).error.code, "MCP_CONNECTOR_ACCESS_DENIED");
  await assign(revoked.revision, profileId);
  assert.equal(await listed(), false);
  await complete();
  const rounds = Number(process.env.EXTENSION_WORK_RUN_ROUNDS || 3);
  assert.ok(Number.isSafeInteger(rounds) && rounds >= 3 && rounds <= 50);
  for (let turn = 4; turn <= rounds; turn++) {
    await send();
    assert.equal(await listed(), true);
    const meters = (turn % 5) + 1;
    assert.equal((await invoke(meters)).result.content[0].text, meters * 100 + " cm");
    await complete();
    assert.equal(service.mcpConnectorController.nativeExtensions.runs.size, 0);
    assert.equal(service.mcpConnectorController.nativeExtensions.active.size, 0);
  }
  assert.equal(host.turnStarts, rounds);
});

test("table-kit example runs through the chat MCP helper and stops immediately on revocation", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const manifest = require("../app/manage-ui/src/examples/table-kit.shoggoth.json");
  assert.equal(manifest.id, "table-kit");
  assert.equal(manifest.name, "表格速算");
  const table =
    "渠道,订单号,销售额\n官网,A01,129\n小红书,A02,299\n官网,A03,89\n微信,A04,199\n小红书,A05,100";
  const { serverId, service, turns, installed, assign, send, complete, call, listed } =
    await startPluginRunFixture(t, manifest, "用表格速算按渠道汇总销售额。\n" + table);
  const granted = await assign(installed.revision, profileId);
  await send();
  assert.match(JSON.stringify(turns), /ext\.table-kit/u);
  for (const tool of manifest.tools) {
    assert.ok(tool.view.title && tool.view.action && tool.view.inputLabel && tool.view.sample);
    assert.equal(JSON.stringify(turns).includes(tool.view.title), false);
    assert.equal(JSON.stringify(turns).includes(JSON.stringify(tool.view.sample)), false);
  }
  assert.equal(await listed(), true);
  const tools = await call("mcp_server_tools", { serverId, cursor: 0, limit: 10 });
  assert.deepEqual(tools.items.map((tool) => tool.name).sort(), [
    "find_duplicates",
    "summarize_table",
  ]);
  for (const tool of tools.items) {
    assert.deepEqual(tool.inputSchema.required, ["table"]);
    assert.equal(tool.inputSchema.properties.table.type, "string");
    assert.equal(Object.hasOwn(tool, "source"), false);
    assert.equal(Object.hasOwn(tool, "view"), false);
  }
  const summarize = () =>
    call("mcp_server_call", { serverId, toolName: "summarize_table", arguments: { table } });
  const result = await summarize();
  assert.equal(result.operationStatus, "completed", JSON.stringify(result));
  assert.equal(result.retryAllowed, false);
  const summary = result.result.content[0].text;
  assert.deepEqual(JSON.parse(summary), {
    type: "report",
    title: "销售额合计",
    value: "816.00",
    subtitle: "5 条记录 · 按渠道分为 3 组",
    columns: ["渠道", "记录数", "销售额"],
    rows: [
      ["小红书", "2", "399.00"],
      ["官网", "2", "218.00"],
      ["微信", "1", "199.00"],
    ],
  });
  t.diagnostic(summary);
  const duplicates = await call("mcp_server_call", {
    serverId,
    toolName: "find_duplicates",
    arguments: { table },
  });
  assert.equal(duplicates.operationStatus, "completed", JSON.stringify(duplicates));
  const duplicateRows = duplicates.result.content[0].text;
  assert.deepEqual(JSON.parse(duplicateRows), {
    type: "report",
    title: "重复渠道",
    value: "2",
    subtitle: "共 5 条记录 · 涉及 4 行",
    columns: ["渠道", "出现次数", "原始行号"],
    rows: [
      ["官网", "2", "2、4"],
      ["小红书", "2", "3、6"],
    ],
  });
  t.diagnostic(duplicateRows);
  await assign(granted.revision);
  assert.equal(await listed(), false);
  assert.equal((await summarize()).error.code, "MCP_CONNECTOR_ACCESS_DENIED");
  await complete();
  assert.equal(service.mcpConnectorController.nativeExtensions.runs.size, 0);
  assert.equal(service.mcpConnectorController.nativeExtensions.active.size, 0);
});
