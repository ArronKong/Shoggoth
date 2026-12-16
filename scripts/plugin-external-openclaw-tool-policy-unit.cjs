"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadOpenClawPluginTools, planOpenClawToolGrants, reconcileManagedOpenClawToolGrants } = require("../app/external-plugin-openclaw-tool-policy");

const toolNames = ["mcp_server_list", "mcp_server_call"];
const agentEntries = {
  main: { name: "Main", tools: { alsoAllow: ["feishu_chat"], deny: ["mcp_server_call"],
    profile: "coding", sandbox: { tools: { allow: ["read"] } } }, identity: { emoji: "M" } },
  empty: { tools: { alsoAllow: [] } },
  inherited: { tools: { profile: "full" }, model: { primary: "test/model" } },
  limited: { tools: { allow: ["read"], deny: ["write"] } },
};
const input = { globalAlsoAllow: ["existing"], agentEntries, toolNames };
const before = JSON.stringify(input);
const operations = planOpenClawToolGrants(input);
assert.equal(JSON.stringify(input), before, "planning must not mutate the source snapshot");
assert.deepEqual(operations.map(operation => operation.path), ["tools.alsoAllow", "agents.entries"]);
assert.deepEqual(operations[0], { path: "tools.alsoAllow", value: ["existing", ...toolNames],
  expectedValue: ["existing"], replace: false });
const roster = operations[1];
assert.equal(roster.replace, true);
assert.deepEqual(roster.expectedValue, agentEntries);
assert.deepEqual(roster.value.main.tools.alsoAllow, ["feishu_chat", ...toolNames]);
assert.deepEqual(roster.value.empty.tools.alsoAllow, toolNames, "an empty Agent list still shadows global grants");
assert.deepEqual(roster.value.inherited, agentEntries.inherited, "do not create an Agent override");
assert.deepEqual(roster.value.limited, agentEntries.limited, "preserve explicit allow-only restrictions");
const expectedRoster = JSON.parse(before).agentEntries;
expectedRoster.main.tools.alsoAllow.push(...toolNames);
expectedRoster.empty.tools.alsoAllow.push(...toolNames);
assert.deepEqual(roster.value, expectedRoster, "all other policy and Agent fields must stay unchanged");
assert.deepEqual(planOpenClawToolGrants({ globalAlsoAllow: operations[0].value,
  agentEntries: roster.value, toolNames }), [], "a verified second reconciliation is idempotent");
assert.deepEqual(planOpenClawToolGrants({ toolNames }), [{ path: "tools.alsoAllow", value: toolNames,
  expectAbsent: true, replace: false }]);
assert.deepEqual(planOpenClawToolGrants({ globalAlsoAllow: [], toolNames })[0].expectedValue, []);
assert.deepEqual(planOpenClawToolGrants({ globalAlsoAllow: ["existing", "existing"], toolNames })[0].value,
  ["existing", "existing", ...toolNames], "preserve the authored existing list exactly");

const agentList = [{ id: "first", tools: { alsoAllow: ["existing"] }, name: "First" },
  { id: "second", tools: { deny: ["mcp_server_list"] } }];
const legacy = planOpenClawToolGrants({ globalAlsoAllow: toolNames, agentList, toolNames });
assert.equal(legacy.length, 1);
assert.equal(legacy[0].path, "agents.list");
assert.equal(legacy[0].replace, true);
assert.deepEqual(legacy[0].expectedValue, agentList);
assert.deepEqual(legacy[0].value[0].tools.alsoAllow, ["existing", ...toolNames]);
assert.deepEqual(legacy[0].value[1], agentList[1]);
const reordered = [...agentList].reverse();
assert.notDeepEqual(reordered, legacy[0].expectedValue, "the roster CAS must detect reordered Agent identities");
roster.expectedValue.main.tools.alsoAllow.push("caller-edit");
assert.deepEqual(agentEntries.main.tools.alsoAllow, ["feishu_chat"], "CAS expectations must be detached snapshots");

for (const patch of [
  { globalAlsoAllow: null }, { globalAlsoAllow: "mcp_server_list" }, { globalAlsoAllow: [""] },
  { globalAlsoAllow: [null] }, { globalAlsoAllow: ["bad\0name"] },
  { toolNames: [] }, { toolNames: ["*"] }, { toolNames: ["group:plugins"] },
  { toolNames: ["tool.with.path"] }, { agentEntries: null }, { agentEntries: [] },
  { agentEntries: { "bad.id": {} } }, { agentEntries: { main: { id: "other" } } },
  { agentEntries: { main: { tools: null } } },
  { agentEntries: { main: { tools: { alsoAllow: "invalid" } } } },
  { agentEntries: { main: { tools: { alsoAllow: [""] } } } },
  { agentEntries: { main: { futureField: Infinity } } },
  { agentEntries: { main: { futureField: undefined } } },
  { agentList: [null] }, { agentList: [{}] }, { agentList: [{ id: "main" }, { id: "main" }] },
  { agentList: [{ id: "main" }], agentEntries: { main: {} } },
]) assert.throws(() => planOpenClawToolGrants({ toolNames, ...patch }), /snapshot invalid/);
const sparse = new Array(1);
assert.throws(() => planOpenClawToolGrants({ globalAlsoAllow: sparse, toolNames }), /snapshot invalid/);
const accessor = { toolNames };
Object.defineProperty(accessor, "globalAlsoAllow", { enumerable: true, get() { throw Error("must not run"); } });
assert.throws(() => planOpenClawToolGrants(accessor), /snapshot invalid/);
const overCapacity = Array.from({ length: 1024 }, (_, index) => `existing_${index}`);
assert.throws(() => planOpenClawToolGrants({ globalAlsoAllow: overCapacity, toolNames }), /capacity/);

const canonicalTools = loadOpenClawPluginTools();
const manifestTools = JSON.parse(fs.readFileSync(
  path.join(__dirname, "../resources/external-plugin-adapters/openclaw/openclaw.plugin.json"), "utf8")).contracts.tools;
assert.equal(canonicalTools.length, 29);
assert.equal(Object.isFrozen(canonicalTools), true);
assert.deepEqual(canonicalTools, manifestTools);

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-openclaw-tool-policy-"));
try {
  fs.mkdirSync(path.join(tempRoot, "openclaw"), { recursive: true });
  const manifestPath = path.join(tempRoot, "openclaw", "openclaw.plugin.json");
  for (const badManifest of [
    "{not-json",
    JSON.stringify({ contracts: { tools: [] } }),
    JSON.stringify({ contracts: { tools: ["mcp_server_list", "mcp_server_list"] } }),
    JSON.stringify({ contracts: { tools: ["*"] } }),
    JSON.stringify({ contracts: { tools: ["group:plugins"] } }),
  ]) {
    fs.writeFileSync(manifestPath, badManifest);
    assert.throws(() => loadOpenClawPluginTools(tempRoot), /snapshot invalid/);
  }
} finally {
  fs.rmSync(tempRoot, { recursive: true, force: true });
}

// Upgraded managed OpenClaw config: 13 previous tools -> 29 canonical tools without altering models/auth/meta/deny.
const legacyThirteenTools = [
  ...canonicalTools.filter(name => name.startsWith("mcp_server_")),
  "shoggoth_capability_search", "shoggoth_skill_read", "shoggoth_skill_file_read",
];
assert.equal(legacyThirteenTools.length, 13);
const upgradedConfig = {
  models: { providers: { openai: { baseUrl: "https://api.openai.com/v1" } } },
  agents: {
    defaults: { workspace: "/managed/workspace", model: { primary: "openai/gpt-4o" } },
    entries: {
      main: { tools: { alsoAllow: ["custom_agent_tool", ...legacyThirteenTools], deny: ["mcp_server_remove"] } },
      inherited: { tools: { profile: "minimal" } },
    },
  },
  tools: {
    alsoAllow: [...legacyThirteenTools, "custom_global_tool"],
    deny: ["exec"],
    allow: ["read"],
  },
  auth: { profiles: { default: { mode: "api_key" } } },
  meta: { schemaVersion: 1 },
};
const beforeUpgraded = JSON.parse(JSON.stringify(upgradedConfig));
reconcileManagedOpenClawToolGrants(upgradedConfig, { tools: { alsoAllow: [...canonicalTools] } });
assert.equal(upgradedConfig.tools.alsoAllow.length, 30);
assert.equal(upgradedConfig.tools.alsoAllow[13], "custom_global_tool");
for (const name of canonicalTools) {
  assert.ok(upgradedConfig.tools.alsoAllow.includes(name), `global alsoAllow missing ${name}`);
  assert.ok(upgradedConfig.agents.entries.main.tools.alsoAllow.includes(name), `agent alsoAllow missing ${name}`);
}
assert.deepEqual(upgradedConfig.models, beforeUpgraded.models);
assert.deepEqual(upgradedConfig.auth, beforeUpgraded.auth);
assert.deepEqual(upgradedConfig.meta, beforeUpgraded.meta);
assert.deepEqual(upgradedConfig.agents.defaults, beforeUpgraded.agents.defaults);
assert.deepEqual(upgradedConfig.agents.entries.main.tools.deny, ["mcp_server_remove"]);
assert.deepEqual(upgradedConfig.agents.entries.inherited, beforeUpgraded.agents.entries.inherited);
assert.deepEqual(upgradedConfig.tools.deny, ["exec"]);
assert.deepEqual(upgradedConfig.tools.allow, ["read"]);

const snapshotAfterFirst = JSON.stringify(upgradedConfig);
reconcileManagedOpenClawToolGrants(upgradedConfig, { tools: { alsoAllow: [...canonicalTools] } });
assert.equal(JSON.stringify(upgradedConfig), snapshotAfterFirst, "managed reconciliation must be idempotent");

const listConfig = {
  agents: {
    defaults: { workspace: "/managed/workspace" },
    list: [
      { id: "coder", tools: { alsoAllow: [...legacyThirteenTools], deny: ["apple_calendar_delete"] } },
      { id: "viewer", tools: { profile: "minimal" } },
    ],
  },
  tools: { deny: ["exec"] },
};
reconcileManagedOpenClawToolGrants(listConfig, { tools: { alsoAllow: [...canonicalTools] } });
assert.deepEqual(listConfig.tools.alsoAllow, [...canonicalTools]);
assert.deepEqual(listConfig.tools.deny, ["exec"]);
assert.equal(listConfig.agents.list[0].tools.alsoAllow.length, 29);
assert.deepEqual(listConfig.agents.list[0].tools.deny, ["apple_calendar_delete"]);
assert.deepEqual(listConfig.agents.list[1], { id: "viewer", tools: { profile: "minimal" } });
assert.deepEqual(listConfig.agents.defaults, { workspace: "/managed/workspace" });

const untouched = { models: { providers: {} } };
reconcileManagedOpenClawToolGrants(untouched, {});
assert.deepEqual(untouched, { models: { providers: {} } });

console.log("plugin-external-openclaw-tool-policy-unit: ok");
