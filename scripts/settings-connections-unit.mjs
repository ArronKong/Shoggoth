import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "app/manage-ui/package.json"));
const React = require("react");
const { create, act } = require("react-test-renderer");
const ts = require("typescript");
const releasePolicy = JSON.parse(
  fs.readFileSync(path.join(root, "app/release-policy.json"), "utf8"),
);
const ids = ["openclaw", "hermes", "shoggoth"].filter(
  (id) => !releasePolicy.disabledRuntimes.includes(id),
);
let disabledBackends = [];
const api = {
  getConfig: async () => ({ disabledBackends }),
  getBackendDescriptors: async () => [],
};
function load(file, stubs = {}, desktop = { getConfig: () => ({ disabledBackends }) }) {
  const source = fs.readFileSync(path.join(root, file), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(
    `(function(require, module, exports) { ${compiled}\n})(require, module, module.exports);`,
    {
      module: mod,
      require: (name) =>
        stubs[name] ||
        (name === "./usePageCache"
          ? { invalidatePageCache() {} }
          : name.endsWith("/backendTabOrder")
            ? load("app/manage-ui/src/lib/backendTabOrder.ts")
            : name === "../../../release-policy.json"
              ? releasePolicy
              : require(name)),
      window: { openclawDesktop: desktop },
    },
  );
  return mod.exports;
}
const loadBackends = () =>
  load("app/manage-ui/src/lib/backends.ts", {
    "../api/client": api,
    "./useStickyState": { useStickyState: (_key, initial) => React.useState(initial) },
  });
const { FALLBACK_BACKEND_DESCRIPTORS } = loadBackends();
assert.deepEqual(
  Array.from(FALLBACK_BACKEND_DESCRIPTORS, (d) => d.id),
  ids,
);
const toggleIds = Array.from(
  FALLBACK_BACKEND_DESCRIPTORS.filter((d) => d.disconnectable),
  (d) => d.id,
);
assert.deepEqual(toggleIds, ids);
assert.equal(FALLBACK_BACKEND_DESCRIPTORS.find((d) => d.id === "shoggoth")?.disconnectable, true);
const BackendTabIcon = load("app/manage-ui/src/components/BackendTabIcon.tsx", {
  "./BackendTabIcon.module.css": {},
});
const translations = { useTranslation: () => ({ t: (key) => key }) };
const Overview = load("app/manage-ui/src/pages/settings/BackendOverview.tsx", {
  "react-i18next": translations,
  "./SettingsUpdateButton": load("app/manage-ui/src/pages/settings/SettingsUpdateButton.tsx", {
    "react-i18next": translations,
  }),
  "../../lib/connectionOptions": { REMOTE_CONNECTIONS_ENABLED: false },
  "../../components/BackendTabIcon": BackendTabIcon,
}).default;
const descriptors = new Map(FALLBACK_BACKEND_DESCRIPTORS.map((d) => [d.id, d]));
const render = async (disabled, extra = {}) => {
  let renderer;
  await act(async () => {
    renderer = create(
      React.createElement(Overview, {
        backends: ids.map((id) => ({
          id,
          name: id,
          connected: !disabled.includes(id),
          disabled: disabled.includes(id),
          info: {},
        })),
        descriptors,
        versions: new Map(),
        loading: false,
        configFailed: false,
        attention: () => false,
        renderDetails: () => null,
        isDisconnectable: (b) => descriptors.get(b.id).disconnectable,
        enabledCount: ids.length - disabled.length,
        onToggle: () => {},
        onConfigure: () => {},
        ...extra,
      }),
    );
  });
  return renderer;
};
const row = (renderer, id) =>
  renderer.root
    .findAllByType("article")
    .find((node) => node.findByType("h4").children.join("") === id);
const toggle = (renderer, id) =>
  row(renderer, id)
    .findAllByType("button")
    .find((node) => ["settings.disconnect", "settings.reconnect"].includes(node.children.join("")));
// Unlike a historical failed run, a required repair or review still needs attention.
{
  const renderer = await render([], {
    onUpdate() {},
    updates: [
      {
        id: "hermes",
        supported: true,
        actions: ["repair"],
        status: { running: false, ok: false, phase: "repair_required" },
      },
      {
        id: "openclaw",
        supported: true,
        status: { running: false, ok: false, phase: "capability_review_required" },
      },
    ],
  });
  for (const [id, key] of [
    ["hermes", "updateRepairRequired"],
    ["openclaw", "capabilityReviewRequired"],
  ]) {
    assert.equal(
      row(renderer, id).findByProps({ role: "status" }).children.join(""),
      "settings." + key,
    );
  }
  await act(async () => renderer.unmount());
}
// The guard follows the enabled count supplied by Settings, including for the
// built-in Shoggoth service, which can be disconnected like the others.
{
  const renderer = await render([], { enabledCount: 1 });
  for (const id of toggleIds) {
    assert.equal(toggle(renderer, id).props.disabled, true, `protect last connection ${id}`);
    assert.equal(toggle(renderer, id).props.title, "settings.disconnectLastHint");
  }
  await act(async () => renderer.unmount());
}
for (const disconnected of toggleIds) {
  disabledBackends = [disconnected];
  const renderer = await render(disabledBackends, { enabledCount: 1 });
  assert.equal(toggle(renderer, disconnected).children.join(""), "settings.reconnect");
  assert.equal(
    toggle(renderer, disconnected).props.disabled,
    false,
    `allow ${disconnected} to reconnect`,
  );
  await act(async () => renderer.unmount());

  const { useEnabledBackends } = loadBackends();
  function Enabled() {
    return React.createElement("output", { ids: useEnabledBackends("chat") });
  }
  let enabled;
  await act(async () => {
    enabled = create(React.createElement(Enabled));
  });
  assert.deepEqual(
    Array.from(enabled.root.findByType("output").props.ids),
    ids.filter((id) => id !== disconnected),
    "external switches must update mounted backend selectors",
  );
  await act(async () => enabled.unmount());
}
for (const disabled of [[], ["hermes"], ["openclaw"], ["openclaw", "hermes"]]) {
  const renderer = await render(disabled);
  // Only the last enabled connection is locked; reconnect always stays available.
  const lastEnabled = ids.length - disabled.length <= 1;
  for (const id of toggleIds) {
    assert.equal(toggle(renderer, id).props.disabled, lastEnabled && !disabled.includes(id));
  }
  await act(async () => renderer.unmount());
}
for (const blocked of [{ loading: true }, { configFailed: true }]) {
  const renderer = await render([], blocked);
  for (const id of toggleIds) {
    assert.equal(toggle(renderer, id).props.disabled, true);
    assert.equal(
      toggle(renderer, id).props.title,
      undefined,
      "loading/error is not a last-connection warning",
    );
  }
  await act(async () => renderer.unmount());
}

// Mounted backend switches and newly mounted pages must update without a reload.
disabledBackends = [];
{
  const { useEnabledBackends, applyDisabledBackends } = loadBackends();
  function Enabled() {
    return React.createElement("output", { ids: useEnabledBackends("chat") });
  }
  let mounted, later;
  await act(async () => {
    mounted = create(React.createElement(Enabled));
  });
  await act(async () => applyDisabledBackends(["openclaw", "hermes"]));
  assert.deepEqual(Array.from(mounted.root.findByType("output").props.ids), ["shoggoth"]);
  await act(async () => {
    later = create(React.createElement(Enabled));
  });
  assert.deepEqual(
    Array.from(later.root.findByType("output").props.ids),
    Array.from(mounted.root.findByType("output").props.ids),
  );
  await act(async () => applyDisabledBackends([]));
  for (const renderer of [mounted, later]) {
    assert.deepEqual(Array.from(renderer.root.findByType("output").props.ids), ids);
    await act(async () => renderer.unmount());
  }
}
{
  let resolveConfig;
  const pendingConfig = new Promise((resolve) => {
    resolveConfig = resolve;
  });
  const { useEnabledBackends, applyDisabledBackends } = load(
    "app/manage-ui/src/lib/backends.ts",
    {
      "../api/client": { ...api, getConfig: () => pendingConfig },
      "./useStickyState": { useStickyState: (_key, initial) => React.useState(initial) },
    },
    {},
  );
  function Enabled() {
    return React.createElement("output", { ids: useEnabledBackends() });
  }
  let renderer;
  await act(async () => {
    renderer = create(React.createElement(Enabled));
  });
  await act(async () => applyDisabledBackends(["openclaw"]));
  await act(async () => resolveConfig({ disabledBackends: [] }));
  assert.deepEqual(
    Array.from(renderer.root.findByType("output").props.ids),
    ids.filter((id) => id !== "openclaw"),
    "an old config request must not undo a saved disconnect",
  );
  await act(async () => renderer.unmount());
}

// Exercise the actual desktop configuration reaction with isolated adapters.
const source = fs.readFileSync(path.join(root, "app/ui-entry.js"), "utf8");
const ast = ts.createSourceFile(
  "ui-entry.js",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.JS,
);
const functions = ast.statements
  .filter(
    (node) =>
      ts.isFunctionDeclaration(node) &&
      ["connectionFieldsChanged", "applyConfigChange"].includes(node.name?.text),
  )
  .map((node) => node.getText(ast))
  .join("\n");
const calls = [];
let config = { gatewayUrl: "", hermesMode: "local", hermesRemotes: [], disabledBackends: [] };
const backends = new Map(
  ids.map((id) => [
    id,
    {
      getBackendDescriptor: () => descriptors.get(id),
      stop: async () => calls.push([id, "stop"]),
      start: async () => calls.push([id, "start"]),
    },
  ]),
);
const context = vm.createContext({
  configStore: { read: () => config },
  appliedConfig: config,
  configApplyQueue: Promise.resolve(),
  managedOpenClawProductHost: null,
  managedHermesProductHost: null,
  appFederationMcpRegistrar: null,
  appExternalPluginAdapterRegistrar: null,
  openClawEndpointGeneration: 0,
  gatewayProxy: null,
  appBackendRegistry: {
    backends,
    start: (id) => backends.get(id).start(),
    keepsRunningWhenDisconnected: (id) => descriptors.get(id).connectionMode === "builtin-service",
    notifyConnectionsChanged: () => calls.push(["registry", "notify"]),
  },
  nativeTheme: {},
  appIconController: null,
  buildMenu() {},
  mainWindow: { webContents: { reload: () => calls.push(["window", "reload"]) } },
  console,
});
vm.runInContext(functions, context);
for (const id of toggleIds) {
  // A disconnected built-in service is only hidden: it keeps running because
  // other backends use its plugins and Inspiration.
  const keepsRunning = descriptors.get(id).connectionMode === "builtin-service";
  config = { ...config, disabledBackends: [id] };
  calls.length = 0;
  await context.applyConfigChange();
  assert.deepEqual(
    calls,
    [...(keepsRunning ? [] : [[id, "stop"]]), ["registry", "notify"]],
    "disconnect must not reload the settings page",
  );
  config = { ...config, disabledBackends: [] };
  calls.length = 0;
  await context.applyConfigChange();
  assert.deepEqual(
    calls,
    [...(keepsRunning ? [] : [[id, "start"]]), ["registry", "notify"]],
    "reconnect must not reload the settings page",
  );
}
// Endpoint autosaves refresh the affected transport without reloading the form.
config = { ...config, gatewayUrl: "ws://127.0.0.1:18793" };
calls.length = 0;
await context.applyConfigChange();
assert.deepEqual(calls, [["openclaw", "stop"]]);
backends.get("hermes").reconfigure = async () => calls.push(["hermes", "reconfigure"]);
config = { ...config, hermesMode: "remote" };
calls.length = 0;
await context.applyConfigChange();
assert.deepEqual(calls, [["hermes", "reconfigure"]]);

// Execute the production discovery reconciliation effect with controlled
// status samples. It must refresh a stale form without overwriting a draft.
const settingsSource = fs.readFileSync(
  path.join(root, "app/manage-ui/src/pages/SettingsPage.tsx"),
  "utf8",
);
const settingsAst = ts.createSourceFile(
  "SettingsPage.tsx",
  settingsSource,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
let discoveryEffect;
function visit(node) {
  if (
    ts.isCallExpression(node) &&
    node.expression.getText(settingsAst) === "useEffect" &&
    node.arguments[0]?.getText(settingsAst).includes("!cfg.gatewayAutoDiscover")
  )
    discoveryEffect = node.getText(settingsAst);
  ts.forEachChild(node, visit);
}
visit(settingsAst);
assert.ok(discoveryEffect);
const discoveryJs = ts.transpileModule(discoveryEffect, {
  compilerOptions: {
    module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022,
  },
}).outputText;
function reconcileDiscovery({
  connected = true,
  automatic = true,
  edited = false,
  disabled = false,
  managed = false,
} = {}) {
  const cfg = {
    gatewayUrl: "ws://127.0.0.1:18792",
    gatewayAutoDiscover: automatic,
    disabledBackends: disabled ? ["openclaw"] : [],
  };
  const state = { cfg, reconnecting: [], writes: 0 };
  const bindings = {
    cfg,
    cfgRef: { current: cfg },
    savedConfigRef: { current: { ...cfg } },
    managedModes: { openclaw: managed },
    editVersionsRef: { current: edited ? { gatewayUrl: 1 } : {} },
    backends: [
      { id: "openclaw", connected, disabled, info: { gatewayUrl: "ws://127.0.0.1:18789" } },
    ],
    useEffect: (fn) => fn(),
    setCfg: (next) => {
      state.cfg = next;
    },
    setReconnectingBackends: (update) => {
      state.reconnecting = update(state.reconnecting);
    },
    updateConfig: () => {
      state.writes++;
    },
  };
  vm.runInNewContext(discoveryJs, bindings);
  return { ...state, saved: bindings.savedConfigRef.current };
}
let reconciled = reconcileDiscovery();
assert.equal(reconciled.cfg.gatewayUrl, "ws://127.0.0.1:18789");
assert.equal(reconciled.saved.gatewayUrl, reconciled.cfg.gatewayUrl);
assert.equal(reconciled.writes, 0, "discovery was already saved by the Host");
assert.deepEqual(Array.from(reconcileDiscovery({ connected: false }).reconnecting), ["openclaw"]);
for (const options of [
  { edited: true },
  { automatic: false },
  { disabled: true },
  { managed: true },
]) {
  reconciled = reconcileDiscovery(options);
  assert.equal(reconciled.cfg.gatewayUrl, "ws://127.0.0.1:18792");
  assert.equal(reconciled.writes, 0);
}
console.log(
  `PASS settings: ${toggleIds.length} disconnectable backend controls, built-in service kept running when hidden, final connection guard, reconnect, backend filtering and live endpoint changes`,
);
console.log(
  "PASS settings: automatic discovery refreshes the saved address and retries while preserving manual drafts and managed/disabled connections",
);
