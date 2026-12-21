"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const exposure = require("../app/agent-service/product-tool-exposure");
const { DEFAULT_TOOL_REGISTRY, MCP_PRODUCT_TOOL_DEFINITIONS, validateMcpProductToolArguments } =
  require("../app/agent-service/mcp-product-tool-controller");
const { RuntimeMcpGateIssuer } = require("../app/agent-service/runtime-mcp-gate");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { estimateContextTokens } = require("../app/agent-service/conversation-context-budget");

test("resident exposure lists core tools plus the two entry tools and much less schema text", () => {
  const names = new Set(MCP_PRODUCT_TOOL_DEFINITIONS.map((tool) => tool.name));
  for (const name of exposure.RESIDENT_PRODUCT_TOOLS)
    assert.equal(names.has(name), true, `${name} is a product tool`);
  const resident = exposure.residentToolDefinitions(MCP_PRODUCT_TOOL_DEFINITIONS);
  assert.deepEqual(
    resident.slice(-2).map((tool) => tool.name),
    ["product_tool_search", "product_tool_call"],
  );
  assert.equal(resident.length, exposure.RESIDENT_PRODUCT_TOOLS.size + 2);
  for (const name of [
    "group_member_role_read",
    "group_messages_read",
    "request_user_input",
    "workspace_execute",
    "page_send",
  ]) {
    assert.equal(
      exposure.RESIDENT_PRODUCT_TOOLS.has(name),
      true,
      `${name} must not need a search first`,
    );
  }
  const size = (tools) =>
    estimateContextTokens(
      JSON.stringify(
        tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })),
      ),
    );
  assert.ok(
    size(resident) * 2 < size(MCP_PRODUCT_TOOL_DEFINITIONS),
    "resident definitions are well under half the full list",
  );
});

test("page_send accepts only an existing Page reference and an optional positive revision", () => {
  const pageId = "page-abcdef12";
  const valid = (args) => validateMcpProductToolArguments("page_send", args);
  assert.ok(valid({ pageId }));
  assert.ok(valid({ pageId, revision: 3 }));
  for (const args of [
    {},
    { pageId: "../page" },
    { pageId, source: "new" },
    { pageId, sourceFile: "new.tsx" },
    { pageId, sessionKey: "another" },
    { pageId, profileId: "another" },
    { pageId, revision: "3" },
    { pageId, revision: 0 },
    { pageId, revision: 1.5 },
  ]) {
    assert.equal(valid(args), false, JSON.stringify(args));
  }
});

test("only Runtimes that load every definition up front use resident exposure", () => {
  for (const runtime of ["pi", "deepseek-harness", "opencode"])
    assert.equal(exposure.toolExposureFor(runtime), "resident");
  for (const runtime of ["codex", "grok-build", "claude-code", "antigravity", "future"]) {
    assert.equal(exposure.toolExposureFor(runtime), "all", runtime);
  }
});

test("search ranks names, then domains, then descriptions, and an empty query lists names by domain", () => {
  const search = (query) =>
    exposure
      .searchProductTools(MCP_PRODUCT_TOOL_DEFINITIONS, { query, limit: 3 })
      .tools.map((tool) => tool.name);
  assert.equal(search("cron create")[0], "cron_create");
  assert.deepEqual(search("kanban"), []);
  assert.equal(
    search("kanban card").some((name) => name.startsWith("kanban_")),
    false,
  );
  assert.equal(search("heartbeat interval")[0], "heartbeat_settings_set");
  assert.equal(search("federation agent run")[0], "federation_agent_run");
  assert.equal(
    search("memory save").some((name) => exposure.RESIDENT_PRODUCT_TOOLS.has(name)),
    false,
    "resident tools are already listed, so they are not search results",
  );
  assert.deepEqual(search("zz"), []);
  const index = exposure.searchProductTools(MCP_PRODUCT_TOOL_DEFINITIONS, { query: "" }).index;
  assert.equal(index.cron.includes("cron_create"), true);
  assert.equal(Object.values(index).flat().includes("memory_save"), false);
  const match = exposure.searchProductTools(MCP_PRODUCT_TOOL_DEFINITIONS, {
    query: "plugin",
    limit: 1,
  }).tools[0];
  assert.match(match.description, /plugin_create|plugin/u);
  assert.equal(typeof match.inputSchema, "object");
});

test("entry tool arguments are strict and the call target can never be an entry tool", () => {
  assert.equal(exposure.validSearchArguments({ query: "cron" }), true);
  assert.equal(exposure.validSearchArguments({ query: "cron", limit: 10 }), true);
  for (const bad of [
    null,
    [],
    {},
    { query: 1 },
    { query: "x".repeat(201) },
    { query: "x", limit: 0 },
    { query: "x", limit: 11 },
    { query: "x", extra: true },
  ])
    assert.equal(exposure.validSearchArguments(bad), false, JSON.stringify(bad));
  assert.equal(exposure.validCallArguments({ name: "cron_list", arguments: {} }), true);
  for (const bad of [
    { name: "cron_list" },
    { name: "", arguments: {} },
    { name: "cron_list", arguments: [] },
    { name: "product_tool_call", arguments: {} },
    { name: "product_tool_search", arguments: {} },
    { name: "cron_list", arguments: {}, extra: 1 },
  ])
    assert.equal(exposure.validCallArguments(bad), false, JSON.stringify(bad));
});

test("the runtime MCP gate adds the resident flag only when asked and rejects unknown exposures", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-exposure-")));
  fs.chmodSync(root, 0o700);
  try {
    const paths = resolveServicePaths({ homeDir: root });
    fs.mkdirSync(paths.runtimeDir, { recursive: true, mode: 0o700 });
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin, { mode: 0o700 });
    const helper = path.join(bin, "Shoggoth");
    fs.writeFileSync(helper, "#!/bin/sh\n", { mode: 0o755 });
    const bootstrap = path.join(root, "app.asar", "app", "bootstrap.js");
    fs.mkdirSync(path.dirname(bootstrap), { recursive: true });
    fs.writeFileSync(bootstrap, "bootstrap\n", { mode: 0o600 });
    const realHelper = fs.realpathSync(helper);
    const issuer = new RuntimeMcpGateIssuer({
      paths,
      mcpHelperLaunch: { command: helper, argsPrefix: [] },
      bootstrapPath: bootstrap,
      getProcessIdentity: () => "stable-parent",
      getProcessLink: () => ({ ppid: 1, executable: realHelper, command: realHelper }),
      setTimeout: () => ({ unref() {} }),
      clearTimeout: () => {},
    }).open();
    const input = {
      runtimeProfileId: "pi-main",
      runtimeAccountId: "pi-account",
      parentExecutable: helper,
    };
    const flag = "--shoggoth-tool-exposure=resident";
    const defaultTicket = issuer.reserveMcpServer(input);
    const allTicket = issuer.reserveMcpServer({ ...input, toolExposure: "all" });
    const residentTicket = issuer.reserveMcpServer({ ...input, toolExposure: "resident" });
    assert.equal(defaultTicket.args.includes(flag), false);
    assert.equal(allTicket.args.includes(flag), false);
    assert.equal(residentTicket.args.includes(flag), true);
    const bindAndConsume = (ticket) => {
      issuer.bindMcpServer({ reservationId: ticket.reservationId, parentPid: 9527 });
      const env = Object.fromEntries(ticket.env.map(({ name, value }) => [name, value]));
      const gateRaw = fs.readFileSync(env.SHOGGOTH_RUNTIME_MCP_GATE_FILE, "utf8");
      assert.equal(gateRaw.includes("toolExposure"), false);
      assert.equal(gateRaw.includes("resident"), false);
      return issuer.consume({
        runtimeProfileId: input.runtimeProfileId,
        runtimeAccountId: input.runtimeAccountId,
        gatePath: env.SHOGGOTH_RUNTIME_MCP_GATE_FILE,
        nonce: env.SHOGGOTH_RUNTIME_MCP_GATE_NONCE,
        parentPid: 9527,
      });
    };
    assert.deepEqual(bindAndConsume(defaultTicket), { consumed: true });
    assert.deepEqual(bindAndConsume(allTicket), { consumed: true });
    assert.deepEqual(bindAndConsume(residentTicket), { consumed: true, toolExposure: "resident" });
    assert.throws(() => issuer.reserveMcpServer({ ...input, toolExposure: "everything" }), {
      code: "RUNTIME_MCP_GATE_INPUT_INVALID",
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("background dispatch is resident and its instruction reaches only chat runs on background Runtimes", () => {
  const manifest = require("../app/agent-service/product-capability-manifest");
  const { BACKGROUND_TASK_RUNTIMES } = require("../app/agent-service/background-task-protocol");
  const line = manifest.BACKGROUND_TASK_DISPATCH_INSTRUCTION;
  assert.equal(
    exposure.RESIDENT_PRODUCT_TOOLS.has("background_task_start"),
    true,
    "dispatch must not need a search first",
  );
  assert.match(line, /background_task_start/u);
  const instructions = (source, runtime) =>
    manifest.shoggothProductDeveloperInstructions({
      source,
      sourceId: "source-1",
      profileName: "Agent",
      backendId: "shoggoth",
      runtime,
    });
  for (const runtime of BACKGROUND_TASK_RUNTIMES)
    assert.equal(instructions("chat", runtime).includes(line), true, runtime);
  for (const runtime of ["hermes"])
    assert.equal(instructions("chat", runtime).includes(line), false, runtime);
  for (const source of ["cron", "kanban", "inspiration", "proactive"])
    assert.equal(instructions(source, "codex").includes(line), false, source);
  assert.equal(manifest.SHOGGOTH_PRODUCT_DEVELOPER_INSTRUCTIONS.includes(line), false);
  assert.equal(manifest.SHOGGOTH_EXTERNAL_PRODUCT_DEVELOPER_INSTRUCTIONS.includes(line), false);
  // The session-stable policy is identical for chat and proactive turns of one
  // native thread; the chat-only line travels with the turn instructions.
  const stable = (source) =>
    manifest.shoggothProductDeveloperInstructions(
      {
        source,
        sourceId: "source-1",
        profileName: "Agent",
        backendId: "shoggoth",
        runtime: "codex",
      },
      { includeWorkSource: false },
    );
  assert.equal(stable("chat").includes(line), false);
  assert.equal(stable("chat"), stable("proactive"));
  assert.deepEqual(manifest.backgroundTaskInstructions({ source: "chat", runtime: "codex" }), [
    line,
  ]);
  assert.deepEqual(
    manifest.backgroundTaskInstructions({ source: "proactive", runtime: "codex" }),
    [],
  );
  assert.deepEqual(manifest.backgroundTaskInstructions({ source: "chat", runtime: "hermes" }), []);
});

test("native chat can combine immediate work and different triggers without advertising native tools to external agents", () => {
  const manifest = require("../app/agent-service/product-capability-manifest");
  const instructions = manifest.SHOGGOTH_PRODUCT_DEVELOPER_INSTRUCTIONS;
  assert.match(instructions, /Combine available tools.*one-time lookup/u);
  assert.match(instructions, /hourly.*check interval.*threshold.*trigger/u);
  assert.match(instructions, /preview alone.*Read back uncertain writes/iu);
  const summaries = DEFAULT_TOOL_REGISTRY.toolsMarkdown();
  for (const query of ["follow up", "follow-up"]) {
    const found = exposure.searchProductTools(MCP_PRODUCT_TOOL_DEFINITIONS, {
      query,
      limit: 2,
    }).tools;
    assert.deepEqual(
      found.map((tool) => tool.name),
      ["watch_prepare", "watch_create"],
    );
  }
  for (const [name, guidance] of [
    ["cron_create", /once or repeatedly/u],
    ["watch_create", /checkable condition/u],
    ["watch_prepare", /follow-up/u],
  ]) {
    assert.ok(instructions.includes(name));
    assert.ok(!manifest.SHOGGOTH_EXTERNAL_PRODUCT_DEVELOPER_INSTRUCTIONS.includes(name));
    assert.match(
      summaries.split("\n").find((line) => line.includes("`" + name + "`")),
      guidance,
    );
    const [found] = exposure.searchProductTools(MCP_PRODUCT_TOOL_DEFINITIONS, {
      query: name,
      limit: 1,
    }).tools;
    assert.equal(found.name, name);
    assert.match(found.description, guidance);
    assert.equal(found.description, manifest.productToolDescription(name));
    for (const args of found.inputSchema.examples ?? [])
      assert.ok(validateMcpProductToolArguments(name, args));
  }
});

test("the same hourly cadence supports independent price reports, threshold alerts and optional review", () => {
  const { productToolDescription } = require("../app/agent-service/product-capability-manifest");
  const hour = 3_600_000;
  assert.ok(
    validateMcpProductToolArguments("cron_create", {
      name: "Price report",
      prompt: "Report the price every hour.",
      schedule: { kind: "every", everyMs: hour, anchorMs: 0 },
    }),
  );
  const sourceQuote = "Check hourly and tell me only when the price drops below USD 99.";
  const source = {
    kind: "product_offer",
    url: "https://shop.example.com/bag",
    sku: "bag",
    currency: "USD",
  };
  const predicate = { op: "lt", value: 9900, unit: "USD" };
  const definition = {
    name: "Price drop",
    source,
    predicate,
    intervalMs: hour,
    action: "rule_notify",
  };
  assert.ok(productToolDescription("watch_create").includes(JSON.stringify(predicate)));
  assert.ok(validateMcpProductToolArguments("watch_create", { sourceQuote, definition }));
  const reviewInstruction = "Compare it with my target budget.";
  const review = {
    sourceQuote: sourceQuote + " " + reviewInstruction,
    definition: { ...definition, reviewInstruction },
  };
  assert.ok(!validateMcpProductToolArguments("watch_create", review));
  assert.ok(
    validateMcpProductToolArguments("watch_create", {
      ...review,
      definition: { ...review.definition, action: "agent_review" },
    }),
  );
});

test("follow-up tool guidance matches draft and activation boundaries", () => {
  const { productToolDescription } = require("../app/agent-service/product-capability-manifest");
  assert.match(
    productToolDescription("watch_prepare"),
    /native_gmail.*local drafts.*body access.*No sending/u,
  );
  assert.match(
    productToolDescription("watch_create"),
    /setupId.*sourceQuote.*followUp.*sourceRef/u,
  );
  const sourceQuote = "Analyze any reply and otherwise prepare a local draft using native Gmail.";
  const followUp = {
    name: "Quote",
    account: "work",
    source: "native_gmail",
    messageId: "a14",
    deadlineAt: 2_000_000_000_000,
    timeZone: "Asia/Shanghai",
    recipient: "test@example.test",
    onReply: "analyze",
    ifNoReply: "draft",
  };
  assert.ok(validateMcpProductToolArguments("watch_prepare", { sourceQuote, followUp }));
  assert.ok(
    !validateMcpProductToolArguments("watch_prepare", {
      sourceQuote,
      followUp: { ...followUp, ifNoReply: "draft_for_approval" },
    }),
  );
  const activation = { sourceQuote: "确认", followUp: { sourceRef: "mail-ref-" + "b".repeat(64) } };
  assert.ok(!validateMcpProductToolArguments("watch_create", activation));
  assert.ok(
    validateMcpProductToolArguments("watch_create", {
      ...activation,
      setupId: "setup-" + "a".repeat(64),
    }),
  );
});

test("Watching descriptions distinguish public GitHub activity windows from event subscriptions", () => {
  const manifest = require("../app/agent-service/product-capability-manifest");
  const connector = manifest.productToolDescription("watch_connector_events");
  assert.match(connector, /new push events use PUSH/u);
  assert.match(connector, /latest stable release.*releases\/latest.*predicate changed/u);
  assert.match(connector, /github_activity for a fixed window/u);
  const prepare = manifest.productToolDescription("watch_prepare");
  assert.match(prepare, /only \{kind:github_activity\} as top-level source/u);
  assert.match(prepare, /exact repository and branch wording in sourceQuote/u);
  assert.match(prepare, /full source in definition\.source/u);
  assert.match(prepare, /no_commits\. Confirm the exact branch/u);
  assert.match(prepare, /Deleted releases and commits removed by rewritten history/u);
});
