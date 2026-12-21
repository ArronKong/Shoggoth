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

function loadTs(relative, requireFn = uiRequire, globals = {}) {
  const mod = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, "app/manage-ui/src", relative), "utf8"), {
    fileName: relative,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  vm.runInNewContext(`(function(require,module,exports){${code}\n})(require,module,module.exports);`, {
    module: mod,
    require: requireFn,
    console,
    ...globals,
  }, { filename: relative });
  return mod.exports;
}

async function silenceConsoleError(fn) {
  const orig = console.error;
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.error = orig;
  }
}

test("RootErrorBoundary catches root App crashes without Router/i18n/UiProvider and supports Retry and Reload", () => {
  let reloads = 0;
  const mockWindow = { location: { reload() { reloads++; } } };
  const RootErrorBoundary = loadTs("components/RootErrorBoundary.tsx", uiRequire, {
    window: mockWindow,
    document: { documentElement: { lang: "en" } },
    navigator: { language: "en-US" },
  }).default;

  let fail = true;
  function ExplodingApp() {
    if (fail) throw new Error("root provider crash with private stack");
    return React.createElement("main", null, "App recovered");
  }

  let tree;
  silenceConsoleError(() => {
    act(() => {
      tree = create(React.createElement(RootErrorBoundary, null, React.createElement(ExplodingApp)));
    });
  });

  const text = JSON.stringify(tree.toJSON());
  assert.ok(text.includes("Something went wrong"), "shows plain English fallback heading");
  assert.equal(text.includes("private stack"), false, "must not expose raw error messages or stack traces");
  const buttons = tree.root.findAllByType("button");
  assert.equal(buttons.length, 2, "renders Retry and Reload buttons");
  const retryBtn = buttons.find(b => b.props.children === "Retry");
  const reloadBtn = buttons.find(b => b.props.children === "Reload");
  assert.ok(retryBtn && reloadBtn);

  act(() => reloadBtn.props.onClick());
  assert.equal(reloads, 1);

  fail = false;
  act(() => retryBtn.props.onClick());
  assert.ok(JSON.stringify(tree.toJSON()).includes("App recovered"));
  act(() => tree.unmount());
});

test("OverlayBoundary isolates crashes in all 5 global overlays without unmounting sidebar or active route", async () => {
  const OverlayBoundary = loadTs("components/OverlayBoundary.tsx", uiRequire).default;
  const UiResourceBoundary = loadTs("components/UiResourceBoundary.tsx", name => {
    if (name === "react-i18next") return { useTranslation: () => ({ t: k => k }) };
    if (name === "../lib/system-issues") return { publishSystemIssue: () => {} };
    return uiRequire(name);
  }).default;
  const agentServiceRestart = loadTs("lib/agentServiceRestart.ts", uiRequire);

  const overlaysToCrash = new Set([
    "./components/Notifier",
    "./components/SetupOverlay",
    "./components/debug/DebugInspector",
    "./components/AppUpdateReminder",
    "./components/McpApprovalInbox",
  ]);

  let pathname = "/chat";
  let chatShouldCrash = false;
  let chatMounts = 0;
  let chatUnmounts = 0;
  let statusCalls = 0;
  let statusResponse = {
    service: { healthy: true, startedAt: 100, domainAvailability: { kanban: true, cron: true }, pendingCommandsLocked: false },
    background: { supported: true, installed: true, enabled: true, loaded: true, needsRepair: false },
  };

  function ChatPageFixture() {
    if (chatShouldCrash) throw new Error("Chat render exploded");
    React.useEffect(() => {
      chatMounts++;
      return () => { chatUnmounts++; };
    }, []);
    return React.createElement("div", { "data-testid": "chat-live" }, "Chat workspace active");
  }

  function CrashingOverlay({ label }) {
    throw new Error(`Overlay ${label} crashed`);
  }

  const stableT = k => k;
  const stableToast = { error() {}, info() {}, success() {} };
  let deferredCb = null;
  const localRequire = name => {
    if (name === "react") {
      return {
        ...React,
        lazy: loader => {
          const src = String(loader);
          if (src.includes("ChatPage")) return ChatPageFixture;
          for (const overlayPath of overlaysToCrash) {
            if (src.includes(overlayPath)) return () => React.createElement(CrashingOverlay, { label: overlayPath });
          }
          return () => React.createElement("div", { "data-testid": "route-page" }, `Route ${pathname}`);
        },
      };
    }
    if (name === "react-router-dom") {
      return {
        useLocation: () => ({ pathname, search: "" }),
        useNavigate: () => () => {},
        NavLink: ({ to, children, "aria-label": ariaLabel }) =>
          React.createElement("a", { href: to, "aria-label": ariaLabel, "data-nav": to }, children),
        Navigate: () => null,
        Route: () => null,
        Routes: () => React.createElement("div", { "data-testid": "routes-active" }, `Route:${pathname}`),
      };
    }
    if (name === "react-i18next") return { useTranslation: () => ({ t: stableT }) };
    if (name === "./components/UiResourceBoundary") return { __esModule: true, default: UiResourceBoundary };
    if (name === "./components/OverlayBoundary") return { __esModule: true, default: OverlayBoundary };
    if (name === "./components/ScrollbarProvider") return { __esModule: true, default: () => null };
    if (name === "./components/ScrollBlur") return { __esModule: true, default: () => null };
    if (name === "./components/FusionLoader") return { __esModule: true, default: () => null };
    if (name === "./components/ui") return { useToast: () => stableToast };
    if (name === "./api/client") {
      return {
        getConfig: async () => ({ setupCompletedAt: null, token: "" }),
        getShoggothProductStatus: async () => { statusCalls++; return statusResponse; },
        subscribeHealthCheckTrigger: () => () => {},
      };
    }
    if (name === "./lib/agentServiceRestart") return agentServiceRestart;
    if (name === "./lib/inspiration-navigation") return { useInspirationReturnTarget: () => "/inspirations" };
    if (name === "./lib/pinnedPages") return { usePinnedPages: () => [], usePagePinNotice: () => undefined, pinnedPagePath: id => `/pinned/${id}` };
    if (name === "./lib/useScrollFade") return { useScrollFade: () => ({}) };
    if (name === "./lib/usePinnedPageReorder") return { usePinnedPageReorder: () => ({}) };
    if (name === "./lib/navigation-guard") return { useNavigationRequest: () => () => {} };
    if (name === "./lib/page-refresh") return { useHasPageRefresh: () => false, usePageLoading: () => false };
    if (name === "./components/debug/store") return { useDebugEnabled: () => true };
    if (name === "./components/NavIcons") return { NAV_ICON_COMPONENTS: {} };
    if (name === "./lib/productTelemetry") return { installProductActivityListener: () => () => {} };
    if (name === "./pages/inspiration-fonts") return { loadInspirationFonts: async () => {} };
    if (name.endsWith(".svg")) return name;
    return uiRequire(name);
  };

  let timerId = 0;
  const intervals = new Map();
  const App = loadTs("App.tsx", localRequire, {
    document: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    AbortSignal,
    window: {
      localStorage: { getItem: () => null },
      setInterval: cb => { const id = ++timerId; intervals.set(id, cb); return id; },
      clearInterval: id => intervals.delete(id),
      setTimeout: (cb, ms) => { if (ms === 1500) deferredCb = cb; return ++timerId; },
      clearTimeout: () => {},
      location: { reload() {} },
    },
  }).default;

  let tree;
  await silenceConsoleError(async () => {
    await act(async () => {
      tree = create(React.createElement(App));
      await new Promise(setImmediate);
    });
    // Trigger deferred overlays (Notifier + AppUpdateReminder) so all 5 overlays throw!
    if (deferredCb) {
      await act(async () => {
        deferredCb();
        await new Promise(setImmediate);
      });
    }
  });

  // Sidebar and ChatPage must still be mounted even though all 5 overlays crashed.
  assert.ok(tree.root.findByType("aside"), "sidebar remains mounted when all overlays crash");
  assert.ok(tree.root.findByProps({ "data-testid": "chat-live" }), "ChatPage remains active when all overlays crash");
  assert.equal(chatMounts, 1);
  assert.equal(chatUnmounts, 0);

  // Healthy route switch preserves ChatPage keep-alive (no unmount/remount).
  pathname = "/settings";
  await act(async () => { tree.update(React.createElement(App)); await new Promise(setImmediate); });
  pathname = "/chat";
  await act(async () => { tree.update(React.createElement(App)); await new Promise(setImmediate); });
  assert.equal(chatMounts, 1, "healthy navigation must keep ChatPage mounted");
  assert.equal(chatUnmounts, 0, "healthy navigation must not unmount ChatPage");

  // Crash ChatPage -> sidebar stays clickable, recovery card shown inside main.content, Retry recovers.
  chatShouldCrash = true;
  await silenceConsoleError(async () => {
    await act(async () => {
      // Trigger a re-render of App while on /chat with ChatPage throwing.
      statusResponse = {
        service: { healthy: false, domainAvailability: { kanban: false, cron: false }, pendingCommandsLocked: true },
        background: { supported: true, installed: true, enabled: true, loaded: false, needsRepair: false },
      };
      for (const cb of intervals.values()) cb();
      await new Promise(setImmediate);
    });
  });

  assert.ok(tree.root.findByType("aside"), "sidebar stays mounted when ChatPage crashes");
  const banner = tree.root.findByProps({ "data-testid": "service-outage-banner" });
  assert.ok(banner, "persistent outage banner is shown when service enters outage");

  // Clicking Retry now on outage banner immediately calls getShoggothProductStatus.
  const callsBeforeRetryNow = statusCalls;
  const retryNowBtn = banner.findByType("button");
  await act(async () => {
    retryNowBtn.props.onClick();
    await new Promise(setImmediate);
  });
  assert.equal(statusCalls, callsBeforeRetryNow + 1, "Retry now immediately polls getShoggothProductStatus");

  // Recovery clears outage banner automatically.
  statusResponse = {
    service: { healthy: true, startedAt: 200, domainAvailability: { kanban: true, cron: true }, pendingCommandsLocked: false },
    background: { supported: true, installed: true, enabled: true, loaded: true, needsRepair: false },
  };
  await act(async () => {
    for (const cb of intervals.values()) cb();
    await new Promise(setImmediate);
  });
  assert.equal(tree.root.findAllByProps({ "data-testid": "service-outage-banner" }).length, 0,
    "outage banner clears automatically once service is healthy");

  // Clicking Retry on ChatPage's UiResourceBoundary restores ChatPage.
  chatShouldCrash = false;
  const chatRetryBtn = tree.root.findAllByType("button").find(b => b.props.children === "common.retry");
  assert.ok(chatRetryBtn, "Chat recovery card renders Retry button");
  await act(async () => {
    chatRetryBtn.props.onClick();
    await new Promise(setImmediate);
  });
  assert.ok(tree.root.findByProps({ "data-testid": "chat-live" }), "clicking Retry restores ChatPage");

  // Crash ChatPage again, then leave /chat and return -> dynamic reset key restores ChatPage.
  chatShouldCrash = true;
  await silenceConsoleError(async () => {
    await act(async () => {
      statusResponse = { ...statusResponse };
      pathname = "/chat";
      // Force re-render via serviceNeedsApplicationsFolder or route state change.
      statusResponse = {
        service: { healthy: false, domainAvailability: { kanban: false, cron: false }, pendingCommandsLocked: true },
        background: { supported: false, reason: "unstable-install-location" },
      };
      for (const cb of intervals.values()) cb();
      await new Promise(setImmediate);
    });
  });
  assert.equal(tree.root.findAllByProps({ "data-testid": "chat-live" }).length, 0, "ChatPage is in crashed state");

  chatShouldCrash = false;
  pathname = "/dashboard";
  await act(async () => { tree.update(React.createElement(App)); await new Promise(setImmediate); });
  pathname = "/chat";
  await act(async () => { tree.update(React.createElement(App)); await new Promise(setImmediate); });
  assert.ok(tree.root.findByProps({ "data-testid": "chat-live" }),
    "leaving and returning to /chat resets the crashed Chat boundary");

  await act(async () => { tree.unmount(); });
});
