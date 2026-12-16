"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
  path = require("node:path"),
  os = require("node:os");
const { randomUUID } = require("node:crypto");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { McpConnectorController } = require("../app/agent-service/mcp-connector-controller");
const { NativeMcpStore } = require("../app/agent-service/native-mcp-store");
const { NativeExtensionService } = require("../app/agent-service/native-extension-service");
const {
  MCP_PRODUCT_TOOL_DEFINITIONS,
  validateMcpProductToolArguments,
} = require("../app/agent-service/mcp-product-tool-controller");
const { searchProductTools } = require("../app/agent-service/product-tool-exposure");
const { secretReference } = require("../app/core/chat-secret-contract");
const {
  makeFixture,
  authority,
  run,
  PROFILE_ID,
  OTHER_PROFILE_ID,
  RUN_ID,
  cleanupFixtures,
} = require("./shoggoth-mcp-product-tool-controller-unit.cjs");

const serverId = "ext.units",
  text = "hello";
const input = { serverId, toolName: "echo", arguments: { text } };
const page = { serverId, cursor: 0, limit: 10 };
const manifest = {
  id: "units",
  name: "Units",
  description: "Controller fixture",
  version: "1.0.0",
  schemaVersion: 1,
  tools: [
    {
      name: "echo",
      description: "Echo text",
      source: "module.exports = args => args.text",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "Text" } },
        required: ["text"],
        additionalProperties: false,
      },
    },
  ],
};
const caller = (overrides) => authority({ callId: randomUUID(), ...overrides });
const scope = { runId: RUN_ID, assertCurrent() {}, signal: new AbortController().signal };
const denied = { code: "MCP_CONNECTOR_ACCESS_DENIED" };

async function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-extension-mcp-"));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
  });
  const store = new NativeMcpStore({ paths });
  store.open();
  const manager = {
    async listTools() {
      assert.fail("private tool entered native registry");
    },
    async callTool() {
      assert.fail("private call entered native transport");
    },
    async probe() {
      assert.fail();
    },
    async closeServer() {},
  };
  const connector = new McpConnectorController({ paths, store, manager }).open();
  t.after(async () => {
    await connector.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    cleanupFixtures();
  });
  const dispatches = [],
    receipts = [];
  const f = makeFixture({
    nativeMcpStore: store,
    nativeMcpClientManager: manager,
    mcpConnectorController: connector,
    isSensitiveValue: (value) => value.includes("fixture-secret-canary"),
    getSecretScope: () => ({}),
    secretExecution: {
      async execute(opts) {
        receipts.push(opts.resolve);
        opts.assertCurrent();
        opts.assertArguments(opts.args);
        return { receiptId: "receipt", result: await opts.invoke(opts.args) };
      },
      async projectForModel(_scope, value) {
        return value;
      },
    },
  });
  const extensions = new NativeExtensionService({
    paths,
    profiles: () => [...f.profiles.values()],
    assertSecretSafe() {},
    processHost: {
      available: () => true,
      async run(_definition, args, options) {
        options.assertCurrent();
        dispatches.push(args);
        return args.text;
      },
    },
  });
  connector.nativeExtensions = extensions;
  await extensions.handle("nativeExtension.install", { manifest, expectedRevision: 0 });
  const assign = (expectedRevision, ...profileIds) =>
    extensions.handle("nativeExtension.assign", { id: manifest.id, profileIds, expectedRevision });
  await assign(1, PROFILE_ID);
  connector.captureRun(run());
  const call = (args = input, auth = caller(), current = scope) =>
    f.controller.handle("mcp_server_call", args, auth, current);
  return { ...f, call, assign, dispatches, receipts, connector, extensions, store };
}

test("only MCP discovery and call accept strict virtual IDs; resident runtimes can find plugins", () => {
  const search = searchProductTools(MCP_PRODUCT_TOOL_DEFINITIONS, { query: "plugin" });
  assert.ok(search.tools.some((t) => t.name === "mcp_server_list"));
  for (const [name, args] of [
    ["mcp_server_tools", page],
    ["mcp_server_call", input],
  ]) {
    const schema = MCP_PRODUCT_TOOL_DEFINITIONS.find((t) => t.name === name).inputSchema.properties
      .serverId;
    assert.ok(new RegExp(schema.pattern).test(serverId));
    assert.ok(validateMcpProductToolArguments(name, args));
    for (const id of [
      "ext.",
      "ext.Z",
      "ext.1",
      "ext.bad.id",
      "ext." + "a".repeat(49),
      [serverId],
      "plugin." + "a".repeat(64),
    ]) {
      assert.equal(validateMcpProductToolArguments(name, { ...args, serverId: id }), false);
    }
  }
  assert.equal(
    validateMcpProductToolArguments("mcp_server_register", {
      id: serverId,
      name: "fake",
      expectedRevision: 1,
      command: "/bin/echo",
      args: [],
      cwd: "/",
      enabled: true,
    }),
    false,
  );
  assert.equal(
    validateMcpProductToolArguments("mcp_server_remove", { id: serverId, expectedRevision: 1 }),
    false,
  );
  assert.equal(
    validateMcpProductToolArguments("mcp_server_request_secret", {
      serverId,
      field: "env:API_KEY",
      purpose: "fake",
    }),
    false,
  );
});

test("native WorkRun discovery, credential-free calls, exact replay and immediate revocation", async (t) => {
  const f = await setup(t),
    c = f.controller;
  assert.deepEqual(f.store.list().servers, []);
  assert.deepEqual(f.connector.available(PROFILE_ID, RUN_ID), []);
  const list = () => c.handle("mcp_server_list", {}, caller(), scope);
  assert.deepEqual(
    (await list()).servers.map((s) => s.id),
    [serverId],
  );
  const tools = await c.handle("mcp_server_tools", page, caller(), scope);
  assert.deepEqual(
    tools.items.map((t) => t.name),
    ["echo"],
  );
  assert.equal(Object.hasOwn(tools.items[0], "source"), false);
  const auth = caller();
  const result = await f.call(input, auth);
  assert.equal(result.result.content[0].text, text);
  assert.deepEqual(await f.call(input, auth), result);
  assert.deepEqual(f.receipts, [false]);
  assert.deepEqual(f.dispatches, [{ text }]);
  await f.assign(2);
  await assert.rejects(f.call(input, auth), denied);
  await f.assign(3, PROFILE_ID);
  assert.deepEqual((await list()).servers, []);
  await assert.rejects(f.call(), denied);
  const next = run({ id: "next" });
  f.runs.set(next.id, next);
  f.connector.captureRun(next);
  const nextScope = { ...scope, runId: next.id };
  assert.equal((await f.call(input, caller(), nextScope)).result.content[0].text, text);
  f.connector.releaseRun(next.id);
  await assert.rejects(f.call(input, caller(), nextScope), denied);
  assert.equal(f.dispatches.length, 2);
});

test("federation, lost bindings, disabled permissions, bad arguments and secrets cannot dispatch", async (t) => {
  const f = await setup(t),
    c = f.controller;
  for (const backend of ["openclaw", "hermes"]) {
    await assert.rejects(f.call(input, caller({ federationClient: backend })), denied);
  }
  await assert.rejects(c.handle("mcp_server_call", input, caller()), denied);
  await assert.rejects(f.call(input, caller({ profileId: OTHER_PROFILE_ID })), denied);
  await assert.rejects(f.call(input, caller(), { ...scope, mcpRun: run() }), denied);
  await assert.rejects(f.call({ ...input, serverId: "plugin." + "a".repeat(64) }), {
    code: "PLUGIN_PLATFORM_RETIRED",
  });
  await assert.rejects(f.call({ ...input, toolName: "missing" }), { code: "MCP_TOOL_NOT_FOUND" });
  await assert.rejects(f.call({ ...input, arguments: { text: 2 } }), {
    code: "MCP_TOOL_INVALID_ARGUMENTS",
  });
  for (const value of ["fixture-secret-canary", secretReference("1".repeat(32))]) {
    await assert.rejects(f.call({ ...input, arguments: { text: value } }), {
      code: "MCP_TOOL_SECRET_REJECTED",
    });
  }
  c.permissionEngine.setProfileOverride(PROFILE_ID, "mcp_server_call", "deny");
  await assert.rejects(f.call(), { code: "MCP_TOOL_FORBIDDEN" });
  f.runs.get(RUN_ID).status = "completed";
  await assert.rejects(f.call(), denied);
  assert.equal(f.receipts.length, 0);
  assert.equal(f.dispatches.length, 0);
});

test("a Hook cannot inject a secret reference or use a grant revoked during approval", async (t) => {
  const f = await setup(t);
  let mutated = true;
  f.controller.hookToolExecution = {
    async execute(context, invoke) {
      assert.equal(context.tool.scope, "native_mcp");
      assert.equal(context.tool.serverId, serverId);
      if (mutated) return invoke({ text: secretReference("2".repeat(32)) });
      await f.assign(2);
      return invoke(context.args);
    },
  };
  await assert.rejects(f.call(), { code: "MCP_TOOL_SECRET_REJECTED" });
  mutated = false;
  await assert.rejects(f.call(), denied);
  assert.equal(f.dispatches.length, 0);
});

test("an initially empty snapshot stays empty if captureRun runs again after an assignment", async (t) => {
  const f = await setup(t);
  const late = run({ id: "initially-empty" });
  f.runs.set(late.id, late);
  await f.assign(2);
  f.connector.captureRun(late);
  await f.assign(3, PROFILE_ID);
  f.connector.captureRun(late);
  f.extensions.captureRun(late);
  const current = { ...scope, runId: late.id };
  const list = await f.controller.handle("mcp_server_list", {}, caller(), current);
  assert.deepEqual(list.servers, []);
  await assert.rejects(f.call(input, caller(), current), denied);
  assert.equal(f.dispatches.length, 0);
});

test("OpenClaw and Hermes cannot see, approve or invoke a native Agent's granted plugin", async (t) => {
  const f = await setup(t);
  const { McpExternalToolService } = require("../app/agent-service/mcp-external-tool-service");
  const {
    McpExternalApprovalBroker,
  } = require("../app/agent-service/mcp-external-approval-broker");
  const approvalBroker = new McpExternalApprovalBroker();
  f.controller.resolveMcpSubject = (_authority, context) => context?.mcpSubject;
  const identities = [
    {
      backendId: "openclaw",
      agentId: "alpha",
      instanceId: "host-one",
      sessionId: "a",
      runId: RUN_ID,
    },
    {
      backendId: "hermes",
      agentId: "hermes-default",
      instanceId: "host-two",
      sessionId: "b",
      taskId: "x",
      turnId: "t",
    },
  ];
  const external = new McpExternalToolService({
    paths: f.connector.paths,
    connector: f.connector,
    toolController: f.controller,
    approvalBroker,
    authorize: (_paths, _backend, token) => token === "paired",
    getPermissionProfile: () => f.profiles.get(PROFILE_ID),
    getSubjects: async () => ({ items: identities, unavailableBackends: [] }),
  });
  try {
    for (const identity of identities) {
      const request = (name, args) =>
        external.handle("mcp.external.tool", {
          identity: { ...identity, toolCallId: randomUUID() },
          credentialToken: "paired",
          name,
          arguments: args,
        });
      assert.deepEqual((await request("mcp_server_list", {})).servers, []);
      await assert.rejects(request("mcp_server_tools", page), denied);
      await assert.rejects(request("mcp_server_call", input), denied);
    }
    assert.deepEqual(approvalBroker.list().items, []);
    assert.equal(f.dispatches.length, 0);
    assert.deepEqual([...f.extensions.runs.keys()], [RUN_ID]);
  } finally {
    external.close();
  }
});
