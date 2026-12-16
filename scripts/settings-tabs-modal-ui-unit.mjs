#!/usr/bin/env node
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
const i18next = require("i18next");

function load(file, stubs = {}, globals = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${compiled}\n})(require,module,module.exports);`, {
    module: mod,
    require: (name) => {
      if (name in stubs) return stubs[name];
      if (name === "../productToolLabels" || name === "../gatewayErrors.en") {
        return load(path.join(path.dirname(file), `${name}.ts`));
      }
      if (name.endsWith(".css")) return new Proxy({}, { get: (_, prop) => String(prop) });
      return require(name);
    },
    ...globals,
  });
  return mod.exports;
}

for (const language of ["en", "zh-CN"]) {
  const dictionary = load(`app/manage-ui/src/i18n/locales/${language}.ts`).default;
  const translator = i18next.createInstance();
  await translator.init({
    lng: language,
    resources: { [language]: { translation: dictionary } },
    interpolation: { escapeValue: false },
  });

  let storedConfig = {
    gatewayUrl: "ws://127.0.0.1:18789",
    token: "local-token",
    locale: language,
    theme: "light",
    appIcon: "shoggoth-ip",
    hermesMode: "local",
    hermesRemotes: [],
    hermesKeepAlive: true,
    stopBackendOnQuit: false,
    disabledBackends: [],
    notifications: { chat: true, cron: true, task: true, proactive: true },
    setupCompletedAt: 1,
  };
  let serviceHealthy = false;
  const writes = [];
  const confirmCalls = [];
  let nextConfirmResult = true;

  const api = {
    getConfig: async () => ({ ...storedConfig, notifications: { ...storedConfig.notifications } }),
    updateConfig: async (patch) => {
      writes.push(patch);
      storedConfig = { ...storedConfig, ...patch };
      return { ...storedConfig, notifications: { ...storedConfig.notifications } };
    },
    getStatus: async () => [
      { id: "openclaw", name: "OpenClaw", connected: true, disabled: false, info: { connectionMode: "gateway" } },
      { id: "shoggoth", name: "Shoggoth", connected: true, disabled: false, info: { connectionMode: "builtin-service" } },
    ],
    getRuntimeStatuses: async () => [],
    listStandingGrants: async () => ({ supported: false, grants: [] }),
    revokeStandingGrant: async () => ({ supported: false }),
    getShoggothProductStatus: async () => ({
      service: {
        healthy: serviceHealthy,
        pendingCommandsLocked: false,
        serviceVersion: "1.0.0",
        domainAvailability: { kanban: true, cron: true },
      },
      background: { supported: true, installed: true, loaded: true, needsRepair: !serviceHealthy },
    }),
    runShoggothBackgroundAction: async () => ({}),
    getLanDiscovery: async () => null,
    setLanDiscovery: async () => ({ enabled: false, requiresRestart: false }),
    testConnection: async () => ({ ok: true }),
  };

  const FieldStub = {
    Field: ({ label, error, errorId, children }) => React.createElement("div", { className: "field" },
      React.createElement("label", null, label),
      children,
      error ? React.createElement("div", { id: errorId, role: "alert", className: "field-error" }, error) : null,
    ),
    Switch: ({ checked, onChange, label, ariaLabel }) => React.createElement("button", {
      type: "button",
      role: "switch",
      "aria-checked": checked,
      "aria-label": ariaLabel,
      onClick: () => onChange(!checked),
    }, label),
    TextInput: (props) => React.createElement("input", props),
  };

  const ModalStub = ({ open, title, onClose, footer, children }) => open
    ? React.createElement("div", { role: "dialog", "aria-label": String(title || "") },
      React.createElement("button", { type: "button", "data-modal-close": "true", onClick: () => onClose?.("escape-key") }, "X"),
      React.createElement("div", { className: "modal-body" }, children),
      footer ? React.createElement("footer", { className: "modal-footer" }, footer) : null,
    )
    : null;

  const SettingsWorkspaceStub = ({ sections, detail, closeDetail, error }) => React.createElement(
    "div",
    { className: "settings-workspace-stub" },
    error,
    detail
      ? React.createElement(
          "div",
          { className: "settings-detail-pane", "data-detail-title": detail.title },
          React.createElement("button", { type: "button", "data-detail-back": "true", onClick: closeDetail }, "Back"),
          detail.body,
        )
      : null,
    React.createElement(
      "div",
      { className: "settings-sections-stub" },
      Object.entries(sections).map(([key, node]) =>
        React.createElement("div", { key, "data-topic": key }, node)),
    ),
  );

  const stableBackendUpdates = { versions: [], updates: [], pending: [], failed: [], refresh() {}, start() {} };
  const stableBackendCatalog = [];
  const stableToast = { success() {}, error() {}, info() {} };
  const stableConfirm = async (opts) => { confirmCalls.push(opts); return nextConfirmResult; };
  const stableTranslation = { t: translator.t.bind(translator), i18n: translator };

  const stubs = {
    "@base-ui/react/alert-dialog": { AlertDialog: { Description: ({ children }) => React.createElement("div", null, children) } },
    "react-i18next": { useTranslation: () => stableTranslation },
    "../lib/managedPluginHostSettings": { filterLegacyHostSettings: (patch) => patch },
    "../api/client": api,
    "../components/Field": FieldStub,
    "../components/ui": {
      useConfirm: () => stableConfirm,
      useToast: () => stableToast,
    },
    "../i18n": { applyConfiguredLocale: async () => {} },
    "../lib/theme": { setTheme() {} },
    "../lib/lowUiLifecycle": load("app/manage-ui/src/lib/lowUiLifecycle.ts"),
    "../lib/connectionOptions": load("app/manage-ui/src/lib/connectionOptions.ts", {}, { URL }),
    "../lib/shoggothStartupRecovery": { shouldRecoverShoggothStartup: () => false, recoverShoggothStartup: async () => {} },
    "../components/debug/store": { SHOW_UI_TOOLS: false, useDebugEnabled: () => false, setDebugEnabled() {} },
    "../components/Modal": { __esModule: true, default: ModalStub },
    "./settings/SettingsWorkspace": { __esModule: true, default: SettingsWorkspaceStub },
    "./settings/SettingsCompanion": { __esModule: true, default: () => React.createElement("section", { id: "settings-companion" }) },
    "./settings/SettingsStorage": {
      __esModule: true,
      default: () => React.createElement("section", { id: "settings-storage" }),
      StorageUsage: () => React.createElement("section", { id: "settings-storage-usage" }),
    },
    "./settings/SettingsAppUpdate": { __esModule: true, default: () => React.createElement("section", { id: "settings-app-update" }) },
    "./settings/SettingsPreferences": {
      __esModule: true,
      default: ({ cfg, onChange }) => React.createElement("div", { id: "settings-preferences-stub" },
        React.createElement("section", { id: "settings-general" }),
        React.createElement("section", { id: "settings-notif" },
          React.createElement("button", {
            type: "button",
            "data-toggle-chat-notif": "true",
            onClick: () => onChange({ notifications: { ...cfg.notifications, chat: !cfg.notifications.chat } }),
          }, String(cfg.notifications.chat)),
        ),
      ),
    },
    "./settings/SettingsTelemetry": { __esModule: true, default: () => React.createElement("section", { id: "settings-telemetry" }) },
    "./settings/SettingsProject": { __esModule: true, default: () => React.createElement("section", { id: "settings-project" }) },
    "./settings/SettingsComputerUse": { __esModule: true, default: () => React.createElement("section", { id: "settings-computer-use" }) },
    "./settings/SettingsBrowserUse": { __esModule: true, default: () => React.createElement("section", { id: "settings-browser-use" }) },
    "./settings/SettingsWeb": { __esModule: true, default: () => React.createElement("section", { id: "settings-web" }) },
    "./settings/BackendOverview": {
      __esModule: true,
      default: ({ renderManage }) => React.createElement("section", { id: "settings-conn" }, renderManage?.("openclaw")),
      BackendMark: () => null,
    },
    "./settings/useBackendUpdates": { useBackendUpdates: () => stableBackendUpdates },
    "./settings/ServiceSettings": { __esModule: true, default: () => React.createElement("section", { id: "settings-shoggoth" }) },
    "./settings/RuntimeStatusList": { __esModule: true, default: () => null },
    "./settings/BackgroundStopDialog": { __esModule: true, default: () => null },
    "../lib/page-refresh": { useRegisterPageRefresh() {}, useRegisterPageLoading() {} },
    "../lib/backends": { applyDisabledBackends() {}, useBackendCatalog: () => stableBackendCatalog },
  };

  const windowStub = {
    dispatchEvent() {},
    setTimeout,
    clearTimeout,
  };
  const SettingsPage = load("app/manage-ui/src/pages/SettingsPage.tsx", stubs, {
    window: windowStub,
    CustomEvent: class CustomEvent { constructor(type) { this.type = type; } },
    AbortController,
    setTimeout,
    clearTimeout,
  }).default;

  let renderer;
  await act(async () => {
    renderer = create(React.createElement(SettingsPage));
  });

  // 1. SettingsWorkspace receives all expected sections.
  assert.ok(renderer.root.findByProps({ id: "settings-general" }));
  assert.ok(renderer.root.findByProps({ id: "settings-notif" }));
  assert.ok(renderer.root.findByProps({ id: "settings-connections" }));
  assert.ok(renderer.root.findByProps({ id: "settings-service" }));
  assert.ok(renderer.root.findByProps({ id: "settings-computer-use" }));
  assert.ok(renderer.root.findByProps({ id: "settings-browser-use" }));
  assert.ok(renderer.root.findByProps({ id: "settings-telemetry" }));
  assert.ok(renderer.root.findByProps({ id: "settings-project" }));

  // 2. Non-modal preferences still instant auto-save.
  await act(async () => {
    renderer.root.findByProps({ "data-toggle-chat-notif": "true" }).props.onClick();
  });
  assert.equal(writes.length, 1);
  assert.equal(writes[0].notifications.chat, false);

  // 3. Open OpenClaw connection detail and verify explicit Save / Cancel + validation + unsaved close guard.
  await act(async () => { renderer.root.findByProps({ "data-manage": "openclaw" }).props.onClick(); });

  const detailPane = () => renderer.root.findAllByProps({ className: "settings-detail-pane" })[0];
  assert.ok(detailPane(), "OpenClaw connection detail opens");
  const footerButtons = () => detailPane().findByProps({ className: "settings-modal-footer" }).findAllByType("button");
  const cancelBtn = () => footerButtons().find((b) => b.children.join("") === translator.t("common.cancel"));
  const saveBtn = () => footerButtons().find((b) => b.children.join("") === translator.t("common.save"));
  assert.ok(cancelBtn() && saveBtn(), "connection detail footer renders explicit Cancel and Save buttons");

  // Invalid gateway URL -> Save keeps detail open with inline error and does NOT write.
  const writesBeforeModal = writes.length;
  await act(async () => {
    detailPane().findByProps({ id: "settings-gateway-url" }).props.onChange({ target: { value: "https://remote.example.com" } });
  });
  await act(async () => { saveBtn().props.onClick(); });
  assert.ok(detailPane(), "connection detail stays open on invalid gateway URL");
  assert.equal(detailPane().findByProps({ id: "settings-gateway-url-error" }).children.join(""),
    translator.t("settings.localGatewayUrlRequired"));
  assert.equal(writes.length, writesBeforeModal, "invalid gateway URL is never saved");

  // Attempting to close with unsaved invalid edit prompts confirmation; cancelling keeps detail open.
  nextConfirmResult = false;
  await act(async () => { cancelBtn().props.onClick(); });
  assert.equal(confirmCalls.length, 1, "closing with unsaved invalid edits prompts confirmation");
  assert.ok(detailPane(), "declining discard keeps connection detail open");

  // Confirming discard via back/Escape closes detail without writing.
  nextConfirmResult = true;
  await act(async () => { detailPane().findByProps({ "data-detail-back": "true" }).props.onClick(); });
  assert.equal(confirmCalls.length, 2);
  assert.equal(detailPane(), undefined, "confirming discard closes connection detail");
  assert.equal(writes.length, writesBeforeModal, "discarded edits are not saved");

  // Reopen, enter valid local gateway URL, and save explicitly.
  await act(async () => { renderer.root.findByProps({ "data-manage": "openclaw" }).props.onClick(); });
  assert.equal(detailPane().findByProps({ id: "settings-gateway-url" }).props.value, "ws://127.0.0.1:18789",
    "reopening detail restores persisted gateway URL");
  await act(async () => {
    detailPane().findByProps({ id: "settings-gateway-url" }).props.onChange({ target: { value: "ws://127.0.0.1:18799" } });
  });
  // Closing with unsaved valid edit also prompts confirmation.
  nextConfirmResult = false;
  await act(async () => { cancelBtn().props.onClick(); });
  assert.equal(confirmCalls.length, 3, "closing with unsaved valid edits prompts confirmation");
  assert.ok(detailPane());

  // Clicking Save persists and closes detail.
  await act(async () => {
    saveBtn().props.onClick();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  assert.equal(writes.length, writesBeforeModal + 1);
  assert.equal(writes[writes.length - 1].gatewayUrl, "ws://127.0.0.1:18799");
  assert.equal(detailPane(), undefined, "connection detail closes after successful Save");

  await act(async () => { renderer.unmount(); });
}

console.log("Settings workspace & explicit connection save UI: PASS (en + zh-CN, sections, validation, confirm discard, explicit save)");
