import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const require = createRequire(path.join(root, "app/manage-ui/package.json"));
const React = require("react"), { create, act } = require("react-test-renderer");
const ts = require("typescript"), i18next = require("i18next");

function load(file, stubs = {}, globals = {}) {
  const compiled = ts.transpileModule(fs.readFileSync(path.join(root, file), "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(`(function(require,module,exports){${compiled}\n})(require,module,module.exports);`, {
    module,
    require(name) {
      if (Object.hasOwn(stubs, name)) return stubs[name];
      if (["../productToolLabels", "../gatewayErrors.en", "../dashboardDesignResources"].includes(name)) {
        return load(`app/manage-ui/src/i18n/${name.slice(3)}.ts`);
      }
      return require(name);
    },
    ...globals,
  });
  return module.exports;
}

let checks = 0;
for (const language of ["en", "zh-CN"]) {
  const translator = i18next.createInstance();
  await translator.init({
    lng: language,
    resources: { [language]: { translation: load(`app/manage-ui/src/i18n/locales/${language}.ts`).default } },
    interpolation: { escapeValue: false },
  });

  const surface = {
    visibilityState: "visible",
    addEventListener() {},
    removeEventListener() {},
  };

  let sessions = [{
    id: "sess-1",
    profileId: "agent-a",
    workRunId: "run-1",
    browser: "chrome",
    headless: false,
    isolated: false,
    status: "ready",
    expiresAt: null,
  }];
  let previewData = {
    sessionId: "sess-1",
    status: "ready",
    headless: false,
    isolated: false,
    url: "https://app.example.com/login",
    title: "Billing Portal",
    mimeType: "image/jpeg",
    imageBase64: Buffer.from("jpeg").toString("base64"),
    width: 1280,
    height: 800,
    secretMasked: false,
    recentActions: [
      { toolName: "browser_navigate", summary: "Navigate to app.example.com/login", timestamp: 1700000000000, status: "ok" },
    ],
    updatedAt: 1700000001000,
  };
  const calls = [];
  const api = {
    desktopBrowserAvailable: () => true,
    getDesktopBrowserState: async () => ({
      available: true, reason: null, engineVersion: "0.0.82", browser: "chrome", sessions,
    }),
    getDesktopBrowserSessionPreview: async (id) => {
      calls.push(["preview", id]);
      return previewData;
    },
    takeoverDesktopBrowserSession: async (id) => {
      calls.push(["takeover", id]);
      sessions = [{ ...sessions[0], status: "paused_by_user" }];
      previewData = { ...previewData, status: "paused_by_user" };
      return { session: sessions[0], focused: true };
    },
    resumeDesktopBrowserSession: async (id) => {
      calls.push(["resume", id]);
      sessions = [{ ...sessions[0], status: "ready" }];
      previewData = { ...previewData, status: "ready" };
      return { session: sessions[0], snapshot: { content: [{ type: "text", text: "snap" }], isError: false, untrusted: true, outputTruncated: false } };
    },
    reopenDesktopBrowserSessionHeaded: async (id) => {
      calls.push(["reopen", id]);
      sessions = [{ ...sessions[0], headless: false, status: "paused_by_user" }];
      previewData = { ...previewData, headless: false, status: "paused_by_user" };
      return { session: sessions[0] };
    },
    closeDesktopBrowserSession: async (id) => {
      calls.push(["close", id]);
      sessions = [];
      return { closed: true, sessionId: id };
    },
  };

  const Drawer = load("app/manage-ui/src/pages/ChatBrowserDrawer.tsx", {
    "../api/client": api,
    "react-i18next": { useTranslation: () => ({ t: translator.t.bind(translator) }) },
    "./ChatBrowserDrawer.module.css": { __esModule: true, default: new Proxy({}, { get: (_, key) => String(key) }) },
  }, { document: surface, setInterval: () => 1, clearInterval() {} }).default;

  let tree;
  await act(async () => {
    tree = create(React.createElement(Drawer, { agentId: "agent-a", open: true }));
  });

  // Live preview image + Take control button
  assert.equal(tree.root.findAllByType("img").length, 1);
  assert.equal(tree.root.findAll(n => n.props["data-testid"] === "browser-takeover-btn").length, 1);
  checks++;

  // Click Take control -> switches to Return to agent + Focus Chrome
  await act(async () => {
    await tree.root.find(n => n.props["data-testid"] === "browser-takeover-btn").props.onClick();
  });
  assert.equal(tree.root.findAll(n => n.props["data-testid"] === "browser-resume-btn").length, 1);
  assert.equal(tree.root.findAll(n => n.props["data-testid"] === "browser-focus-btn").length, 1);
  checks++;

  // Click Return to agent -> returns to ready
  await act(async () => {
    await tree.root.find(n => n.props["data-testid"] === "browser-resume-btn").props.onClick();
  });
  assert.equal(tree.root.findAll(n => n.props["data-testid"] === "browser-takeover-btn").length, 1);
  checks++;

  // Secret masked preview hides image and shows privacy banner
  previewData = { ...previewData, secretMasked: true, imageBase64: null, mimeType: null };
  await act(async () => {
    tree.update(React.createElement(Drawer, { agentId: "agent-a", open: false }));
  });
  await act(async () => {
    tree.update(React.createElement(Drawer, { agentId: "agent-a", open: true }));
  });
  assert.equal(tree.root.findAll(n => n.props["data-testid"] === "browser-secret-banner").length, 1);
  assert.equal(tree.root.findAllByType("img").length, 0);
  checks++;

  // Headless session shows Reopen visible window
  sessions = [{ ...sessions[0], headless: true, status: "ready" }];
  previewData = { ...previewData, headless: true, status: "ready", secretMasked: false };
  await act(async () => {
    tree.update(React.createElement(Drawer, { agentId: "agent-a", open: false, sessions }));
  });
  await act(async () => {
    tree.update(React.createElement(Drawer, { agentId: "agent-a", open: true, sessions }));
  });
  assert.equal(tree.root.findAll(n => n.props["data-testid"] === "browser-reopen-headed-btn").length, 1);
  await act(async () => {
    await tree.root.find(n => n.props["data-testid"] === "browser-reopen-headed-btn").props.onClick();
  });
  assert.ok(calls.some(([name]) => name === "reopen"));
  checks++;

  // Close session clears session
  await act(async () => {
    await tree.root.find(n => n.props["data-testid"] === "browser-close-btn").props.onClick();
  });
  assert.ok(calls.some(([name]) => name === "close"));
  checks++;

  await act(async () => tree.unmount());
}
console.log(`PASS Browser Takeover Drawer UI (${checks} checks, en and zh-CN, live preview, takeover/resume, secret mask, headless reopen, close)`);
