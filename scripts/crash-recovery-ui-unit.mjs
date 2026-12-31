import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const uiRequire = createRequire(path.join(root, "app/manage-ui/package.json"));
const ts = uiRequire("typescript");
const React = uiRequire("react");
const { create, act } = uiRequire("react-test-renderer");

function loadTs(relative, customRequire = uiRequire, globals = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(
    fs.readFileSync(path.join(root, "app/manage-ui/src", relative), "utf8"),
    {
      fileName: relative,
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
        esModuleInterop: true,
      },
    },
  ).outputText;
  vm.runInNewContext(
    `(function(require,module,exports){${code}\n})(require,module,module.exports);`,
    { module: mod, require: customRequire, console, ...globals },
    { filename: relative },
  );
  return mod.exports;
}

function makeT(locale = "en") {
  const dict = loadTs(`i18n/locales/${locale}.ts`, (name) => {
    if (name === "../dashboardDesignResources") return loadTs("i18n/dashboardDesignResources.ts");
    if (name === "../productToolLabels") return loadTs("i18n/productToolLabels.ts");
    if (name === "../gatewayErrors.en") return loadTs("i18n/gatewayErrors.en.ts");
    return uiRequire(name);
  }).default;
  return (key) => key.split(".").reduce((acc, part) => acc?.[part], dict) ?? key;
}

test("UiResourceBoundary displays error details, collapsible stack trace, writes ui.log, and supports Try Again / Copy / Open Logs / Reload", async () => {
  const t = makeT("en");
  const openLogsCalls = [];
  const crashRecords = [];
  const clipboardWrites = [];
  const publishedIssues = [];
  let reloads = 0;

  const win = {
    location: {
      hash: "#/chat",
      pathname: "/chat",
      reload() { reloads += 1; },
    },
    setTimeout: () => 1,
    clearTimeout: () => {},
    openclawDesktop: {
      openLogsFolder: async (file) => { openLogsCalls.push(file); return "opened"; },
      recordUiCrash: async (payload) => { crashRecords.push(payload); return true; },
    },
  };
  const nav = { clipboard: { writeText: async (text) => { clipboardWrites.push(text); } } };

  const Boundary = loadTs(
    "components/UiResourceBoundary.tsx",
    (name) => {
      if (name.endsWith(".css")) return {};
      if (name === "react-i18next") return { useTranslation: () => ({ t }) };
      if (name.endsWith("/lib/system-issues")) return { publishSystemIssue: (c) => publishedIssues.push(c) };
      return uiRequire(name);
    },
    { window: win, navigator: nav },
  ).default;

  let shouldThrow = true;
  let resetCalls = 0;
  function FlakyChat() {
    if (shouldThrow) {
      throw new Error("Cannot read properties of undefined (reading 'messages') Bearer secret_token_12345");
    }
    return React.createElement("div", { id: "healthy-chat" }, "Chat recovered");
  }

  let tree;
  const origError = console.error;
  try {
    console.error = () => {};
    act(() => {
      tree = create(
        React.createElement(
          Boundary,
          { scope: "chat", resetKey: "chat-0", onReset: () => { resetCalls += 1; } },
          React.createElement(FlakyChat),
        ),
      );
    });
  } finally {
    console.error = origError;
  }

  // System issue published & crash sent to ui.log IPC
  assert.deepEqual(publishedIssues, ["UI_RESOURCE_UNAVAILABLE"]);
  assert.equal(crashRecords.length, 1);
  assert.equal(crashRecords[0].route, "#/chat");
  assert.doesNotMatch(crashRecords[0].message, /secret_token_12345/);

  // Collapsible stack trace exists
  const details = tree.root.findByType("details");
  assert.ok(details);

  // All 4 buttons exist
  const buttons = tree.root.findAllByType("button");
  const byAction = Object.fromEntries(buttons.map((b) => [b.props["data-crash-action"], b]));
  assert.ok(byAction["try-again"]);
  assert.ok(byAction.copy);
  assert.ok(byAction["open-logs"]);
  assert.ok(byAction.reload);

  // Copy Error Details
  await act(async () => { await byAction.copy.props.onClick(); });
  assert.equal(clipboardWrites.length, 1);
  assert.match(clipboardWrites[0], /Cannot read properties of undefined/);
  assert.doesNotMatch(clipboardWrites[0], /secret_token_12345/);

  // Open Logs Folder
  act(() => { byAction["open-logs"].props.onClick(); });
  assert.deepEqual(openLogsCalls, ["ui.log"]);

  // Reload Window
  act(() => { byAction.reload.props.onClick(); });
  assert.equal(reloads, 1);

  // Try Again clears the boundary without reloading the window
  shouldThrow = false;
  act(() => { byAction["try-again"].props.onClick(); });
  assert.equal(resetCalls, 1);
  assert.ok(JSON.stringify(tree.toJSON()).includes("Chat recovered"));

  act(() => tree.unmount());
});

test("SettingsProject renders Repository, Documentation, and Report an Issue links", () => {
  const t = makeT("en");
  const SettingsProject = loadTs(
    "pages/settings/SettingsProject.tsx",
    (name) => {
      if (name === "react-i18next") return { useTranslation: () => ({ t }) };
      if (name === "./SettingsIcons") return { SettingsIcon: () => null };
      return uiRequire(name);
    },
  ).default;

  let tree;
  act(() => { tree = create(React.createElement(SettingsProject)); });
  const hrefs = tree.root.findAllByType("a").map((a) => a.props.href);
  assert.ok(hrefs.includes("https://github.com/ArronKong/Shoggoth"));
  assert.ok(hrefs.includes("https://github.com/ArronKong/Shoggoth#readme"));
  assert.ok(hrefs.includes("https://github.com/ArronKong/Shoggoth/issues/new"));
  act(() => tree.unmount());
});

test("BackendOverview renders Reveal Log button on failed backend cards and targets backend-<id>.log", () => {
  const t = makeT("en");
  const opened = [];
  const win = {
    openclawDesktop: {
      openLogsFolder: async (file) => { opened.push(file); return "opened"; },
    },
  };
  const BackendOverview = loadTs(
    "pages/settings/BackendOverview.tsx",
    (name) => {
      if (name === "react-i18next") return { useTranslation: () => ({ t }) };
      if (name === "../../components/BackendTabIcon") {
        return { __esModule: true, default: () => null, sortBackendTabs: (items) => items };
      }
      if (name === "./SettingsUpdateButton") return { __esModule: true, default: () => null };
      return uiRequire(name);
    },
    { window: win },
  ).default;

  let tree;
  act(() => {
    tree = create(
      React.createElement(BackendOverview, {
        backends: [
          { id: "openclaw", name: "OpenClaw", connected: false, info: { error: "Connection refused" } },
          { id: "hermes", name: "Hermes", connected: true, info: {} },
        ],
        descriptors: new Map(),
        versions: new Map(),
        loading: false,
        isDisconnectable: () => false,
        enabledCount: 2,
        configFailed: false,
        onToggle: () => {},
      }),
    );
  });

  const revealButtons = tree.root.findAllByType("button").filter((b) => b.props["data-reveal-backend-log"]);
  assert.equal(revealButtons.length, 1);
  assert.equal(revealButtons[0].props["data-reveal-backend-log"], "openclaw");
  act(() => { revealButtons[0].props.onClick(); });
  assert.deepEqual(opened, ["backend-openclaw.log"]);
  act(() => tree.unmount());
});
