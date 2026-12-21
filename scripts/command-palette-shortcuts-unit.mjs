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
const clone = (value) => JSON.parse(JSON.stringify(value));

function loadTs(relative, requireFn = uiRequire, globals = {}) {
  const module = { exports: {} };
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
    { module, require: requireFn, console, ...globals },
    { filename: relative },
  );
  return module.exports;
}

const PRIMARY_ROUTES = [
  "/dashboard",
  "/chat",
  "/inspirations",
  "/cron",
  "/agents",
  "/token",
  "/models",
  "/skills",
  "/connectors",
];

function keyEvent(overrides) {
  return {
    key: "",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    isComposing: false,
    keyCode: 0,
    ...overrides,
  };
}

test("matchAppShortcut binds Cmd+K, Cmd+N, Shift+Cmd+N, Cmd+F, Cmd+1..9, and Cmd+, on macOS and Ctrl on non-macOS", () => {
  const cmds = loadTs("lib/appCommands.ts");

  assert.deepEqual(clone(cmds.matchAppShortcut(keyEvent({ key: "k", metaKey: true }), PRIMARY_ROUTES, true)), {
    type: "toggle-command-palette",
  });
  assert.deepEqual(clone(cmds.matchAppShortcut(keyEvent({ key: "K", ctrlKey: true }), PRIMARY_ROUTES, false)), {
    type: "toggle-command-palette",
  });
  assert.deepEqual(clone(cmds.matchAppShortcut(keyEvent({ key: "n", metaKey: true }), PRIMARY_ROUTES, true)), {
    type: "new-assistant",
  });
  assert.deepEqual(clone(cmds.matchAppShortcut(keyEvent({ key: "N", metaKey: true, shiftKey: true }), PRIMARY_ROUTES, true)), {
    type: "create-group",
  });
  assert.deepEqual(clone(cmds.matchAppShortcut(keyEvent({ key: "f", metaKey: true }), PRIMARY_ROUTES, true)), {
    type: "search-chats",
  });
  assert.deepEqual(clone(cmds.matchAppShortcut(keyEvent({ key: ",", metaKey: true }), PRIMARY_ROUTES, true)), {
    type: "navigate",
    path: "/settings",
  });

  PRIMARY_ROUTES.forEach((route, idx) => {
    assert.deepEqual(
      clone(cmds.matchAppShortcut(keyEvent({ key: String(idx + 1), metaKey: true }), PRIMARY_ROUTES, true)),
      { type: "navigate", path: route },
    );
  });
});

test("matchAppShortcut ignores IME composition, native text editing shortcuts, and Alt+S", () => {
  const cmds = loadTs("lib/appCommands.ts");

  assert.equal(cmds.matchAppShortcut(keyEvent({ key: "k", metaKey: true, isComposing: true }), PRIMARY_ROUTES, true), null);
  assert.equal(cmds.matchAppShortcut(keyEvent({ key: "k", metaKey: true, keyCode: 229 }), PRIMARY_ROUTES, true), null);
  for (const editKey of ["c", "v", "a", "z", "x"]) {
    assert.equal(cmds.matchAppShortcut(keyEvent({ key: editKey, metaKey: true }), PRIMARY_ROUTES, true), null);
    assert.equal(cmds.matchAppShortcut(keyEvent({ key: editKey, ctrlKey: true }), PRIMARY_ROUTES, false), null);
  }
  assert.equal(cmds.matchAppShortcut(keyEvent({ key: "s", altKey: true }), PRIMARY_ROUTES, true), null);
  assert.equal(cmds.matchAppShortcut(keyEvent({ key: "k", ctrlKey: true }), PRIMARY_ROUTES, true), null);
  assert.equal(cmds.matchAppShortcut(keyEvent({ key: "k", metaKey: true }), PRIMARY_ROUTES, false), null);
});

test("parseAppCommand validates IPC command payloads and rejects malformed input", () => {
  const cmds = loadTs("lib/appCommands.ts");

  assert.deepEqual(clone(cmds.parseAppCommand({ type: "toggle-command-palette" })), { type: "toggle-command-palette" });
  assert.deepEqual(clone(cmds.parseAppCommand({ type: "search-chats" })), { type: "search-chats" });
  assert.deepEqual(clone(cmds.parseAppCommand({ type: "new-assistant" })), { type: "new-assistant" });
  assert.deepEqual(clone(cmds.parseAppCommand({ type: "create-group" })), { type: "create-group" });
  assert.deepEqual(clone(cmds.parseAppCommand({ type: "navigate", path: "/models" })), { type: "navigate", path: "/models" });

  assert.equal(cmds.parseAppCommand(null), null);
  assert.equal(cmds.parseAppCommand("search-chats"), null);
  assert.equal(cmds.parseAppCommand({ type: "navigate", path: "https://evil.example" }), null);
  assert.equal(cmds.parseAppCommand({ type: "unknown-command" }), null);
});

test("chat command bridge queues commands until ChatPage mounts and supports cancellation", () => {
  const cmds = loadTs("lib/appCommands.ts");
  const received = [];

  cmds.dispatchChatCommand({ type: "search-chats" });
  cmds.clearPendingChatCommand();
  const stop1 = cmds.registerChatCommandHandler((c) => received.push(c));
  assert.deepEqual(received, []);
  stop1();

  cmds.dispatchChatCommand({ type: "new-assistant" });
  const stop2 = cmds.registerChatCommandHandler((c) => received.push(c));
  assert.deepEqual(received, [{ type: "new-assistant" }]);

  cmds.dispatchChatCommand({ type: "open-chat", sessionKey: "agent:alpha:main" });
  assert.deepEqual(received, [
    { type: "new-assistant" },
    { type: "open-chat", sessionKey: "agent:alpha:main" },
  ]);
  stop2();
});

test("CommandPalette renders grouped sections, filters items, and supports Arrow/Enter/Escape navigation", () => {
  const dictionary = loadTs("i18n/locales/en.ts", (name) => {
    if (name === "../dashboardDesignResources") return loadTs("i18n/dashboardDesignResources.ts");
    if (name === "../productToolLabels") return loadTs("i18n/productToolLabels.ts");
    if (name === "../gatewayErrors.en") return { gwErrors: {} };
    return uiRequire(name);
  }).default;
  const t = (key) => key.split(".").reduce((acc, part) => acc?.[part], dictionary) ?? key;

  const mockWindow = {
    requestAnimationFrame: (cb) => { cb(); return 1; },
    cancelAnimationFrame: () => {},
  };
  const mockDocument = {
    activeElement: null,
  };
  const cmds = loadTs("lib/appCommands.ts", uiRequire, {
    navigator: { platform: "MacIntel", userAgent: "Macintosh" },
  });

  cmds.publishChatPaletteSnapshot({
    canCreateAgent: true,
    groupChatEnabled: true,
    items: [
      {
        kind: "agent",
        id: "agent:research",
        title: "Product Research Assistant",
        time: Date.now() - 120_000,
        sessionKey: "agent:research:main",
        agentId: "research",
      },
      {
        kind: "group",
        id: "group:launch",
        title: "Launch War Room",
        subtitle: "Drafting release notes",
        time: Date.now() - 600_000,
        groupId: "launch",
      },
    ],
  });

  const pass = ({ children }) => children ?? null;
  const Dialog = {
    Root: ({ open, children }) => (open ? React.createElement(React.Fragment, null, children) : null),
    Portal: pass,
    Backdrop: () => null,
    Popup: ({ children, ...props }) => React.createElement("div", { role: "dialog", ...props }, children),
    Title: ({ children }) => React.createElement("h2", null, children),
  };

  const localRequire = (name) => {
    if (name.endsWith(".css")) return new Proxy({}, { get: (_t, prop) => String(prop) });
    if (name === "react-i18next") return { useTranslation: () => ({ t }) };
    if (name === "@base-ui/react/dialog") return { Dialog };
    if (name === "./NavIcons") return { NAV_ICON_COMPONENTS: {} };
    if (name === "../lib/appCommands") return cmds;
    return uiRequire(name);
  };

  const { default: CommandPalette } = loadTs("components/CommandPalette.tsx", localRequire, {
    window: mockWindow,
    document: mockDocument,
    HTMLElement: class MockHTMLElement {},
  });

  const navEntries = [
    { to: "/dashboard", labelKey: "nav.dashboard", iconSrc: "dash.svg", shortcutKey: "1" },
    { to: "/chat", labelKey: "nav.chat", iconSrc: "chat.svg", shortcutKey: "2" },
    { to: "/settings", labelKey: "nav.settings", iconSrc: "settings.svg", shortcutKey: "," },
  ];

  const executedCommands = [];
  const executedChatCommands = [];
  let closedCount = 0;

  let tree;
  act(() => {
    tree = create(
      React.createElement(CommandPalette, {
        open: true,
        onClose: () => { closedCount += 1; },
        navEntries,
        onExecuteCommand: (c) => executedCommands.push(c),
        onExecuteChatCommand: (c) => executedChatCommands.push(c),
      }),
    );
  });

  assert.equal(cmds.isCommandPaletteOpen(), true);
  const options = tree.root.findAllByProps({ role: "option" });
  // 3 Quick Actions + 2 Recent Chats + 3 Nav entries = 8 options
  assert.equal(options.length, 8);
  assert.equal(options[0].props["aria-selected"], true);

  const input = tree.root.findByProps({ role: "combobox" });

  // ArrowDown moves selection to Search chats, Enter executes it
  act(() => {
    input.props.onKeyDown({
      key: "ArrowDown",
      preventDefault() {},
      stopPropagation() {},
      nativeEvent: { isComposing: false },
      keyCode: 40,
    });
  });
  const afterDown = tree.root.findAllByProps({ role: "option" });
  assert.equal(afterDown[1].props["aria-selected"], true);

  act(() => {
    input.props.onKeyDown({
      key: "Enter",
      preventDefault() {},
      stopPropagation() {},
      nativeEvent: { isComposing: false },
      keyCode: 13,
    });
  });
  assert.deepEqual(clone(executedCommands), [{ type: "search-chats" }]);
  assert.equal(closedCount, 1);

  // Filter for "Launch" and press Enter -> opens group chat
  act(() => {
    input.props.onChange({ target: { value: "Launch" } });
  });
  const filteredOptions = tree.root.findAllByProps({ role: "option" });
  assert.equal(filteredOptions.length, 1);
  act(() => {
    input.props.onKeyDown({
      key: "Enter",
      preventDefault() {},
      stopPropagation() {},
      nativeEvent: { isComposing: false },
      keyCode: 13,
    });
  });
  assert.deepEqual(clone(executedChatCommands), [{ type: "open-group", groupId: "launch" }]);

  // Escape closes palette
  let stopped = false;
  act(() => {
    input.props.onKeyDown({
      key: "Escape",
      preventDefault() {},
      stopPropagation() { stopped = true; },
      nativeEvent: { isComposing: false },
      keyCode: 27,
    });
  });
  assert.equal(stopped, true);
  assert.equal(closedCount, 3);

  act(() => {
    tree.unmount();
  });
  assert.equal(cmds.isCommandPaletteOpen(), false);
});

test("Electron preload exposes onCommand and ui-entry registers all required menu accelerators", () => {
  const preloadSrc = fs.readFileSync(path.join(root, "app/preload.js"), "utf8");
  assert.match(preloadSrc, /onCommand:\s*\(cb\)\s*=>/);
  assert.match(preloadSrc, /ipcRenderer\.on\("openclaw:command"/);
  assert.match(preloadSrc, /ipcRenderer\.removeListener\("openclaw:command"/);

  const uiEntrySrc = fs.readFileSync(path.join(root, "app/ui-entry.js"), "utf8");
  for (const acc of [
    "CmdOrCtrl+K",
    "CmdOrCtrl+N",
    "CmdOrCtrl+Shift+N",
    "CmdOrCtrl+F",
    "CmdOrCtrl+,",
    "CmdOrCtrl+1",
    "CmdOrCtrl+2",
    "CmdOrCtrl+3",
    "CmdOrCtrl+4",
    "CmdOrCtrl+5",
    "CmdOrCtrl+6",
    "CmdOrCtrl+7",
    "CmdOrCtrl+8",
    "CmdOrCtrl+9",
  ]) {
    assert.ok(uiEntrySrc.includes(`"${acc}"`), `Expected accelerator ${acc} in app/ui-entry.js`);
  }
  assert.ok(uiEntrySrc.includes(`webContents.send("openclaw:command"`));
});
