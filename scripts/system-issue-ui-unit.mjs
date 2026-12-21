import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import { test } from "node:test";

const root = path.resolve(import.meta.dirname, "..");
const uiRequire = createRequire(path.join(root, "app/manage-ui/package.json"));
const apiRequire = createRequire(path.join(root, "app/manage-ui/src/api/client.ts"));
const ts = uiRequire("typescript"), React = uiRequire("react");
const { create, act } = uiRequire("react-test-renderer");
const clone = value => JSON.parse(JSON.stringify(value));
function load(relative, require = uiRequire, globals = {}) {
  const module = { exports: {} };
  const code = ts.transpileModule(fs.readFileSync(path.join(root, "app/manage-ui/src", relative), "utf8"), {
    fileName: relative, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(`(function(require,module,exports){${code}\n})(require,module,module.exports);`, {
    module, require, console, ...globals,
  }, { filename: relative });
  return module.exports;
}
function fixture(locale = "zh-CN") {
  let now = 100_000, callback, subscriptions = 0, writes = 0, ui;
  const manager = { toasts: [], notices: [], closed: [],
    add(value) { this.notices.push(clone(value)); }, close(id) { this.closed.push(id); } };
  const dictionary = load(`i18n/locales/${locale}.ts`, name => {
    if (name === "../dashboardDesignResources") return load("i18n/dashboardDesignResources.ts");
    if (name === "../productToolLabels") return load("i18n/productToolLabels.ts");
    if (name === "../gatewayErrors.en") return load("i18n/gatewayErrors.en.ts");
    return uiRequire(name);
  }).default;
  const t = key => key.split(".").reduce((value, part) => value?.[part], dictionary) ?? key;
  const clock = { now: () => now };
  const issues = load("lib/system-issues.ts", uiRequire, { Date: clock });
  const window = { openclawDesktop: { onSystemIssue: value => {
    callback = value; subscriptions++; return () => { subscriptions--; callback = null; };
  } }, location: { reload() { window.reloads++; } }, reloads: 0 };
  const pass = ({ children }) => children ?? null;
  const Toast = { Provider: pass, Portal: pass, Viewport: pass, Root: pass, Title: () => null,
    useToastManager: () => manager };
  const localRequire = name => {
    if (name.endsWith(".css")) return {};
    if (name === "react-i18next") return { useTranslation: () => ({ t }) };
    if (name === "@base-ui/react/toast") return { Toast };
    if (name === "@base-ui/react/alert-dialog") return { AlertDialog: {
      Root: () => null, Portal: pass, Backdrop: () => null, Popup: pass, Title: pass,
    } };
    if (name.endsWith("/lib/system-issues")) return issues;
    if (name === "./ui") return ui;
    return uiRequire(name);
  };
  ui = load("components/ui.tsx", localRequire, { Date: clock, window });
  const Notices = load("components/SystemIssueToasts.tsx", localRequire, { window }).default;
  const Boundary = load("components/UiResourceBoundary.tsx", localRequire, { window }).default;
  const state = { issues, manager, t, window, Notices, Boundary, ui,
    advance: ms => { now += ms; }, notify: value => callback(value),
    subscriptions: () => subscriptions, writes: () => writes, response: null, toast: null };
  const api = load("api/client.ts", name => {
    if (name === "i18next") return { __esModule: true, default: { t } };
    if (name === "../lib/system-issues") return issues;
    if (name === "../lib/dashboardPromptResponses") return load("lib/dashboardPromptResponses.ts");
    if (name === "./memoryProviderOwnerDto" || name === "../lib/cronVisibility" || name === "../lib/runtimeVisibility") return {};
    return apiRequire(name);
  }, {
    Headers,
    fetch: async () => { writes++; return { ok: false, status: 409, text: async () => JSON.stringify(state.response) }; },
  });
  state.api = api;
  function Capture() { state.toast = ui.useToast(); return null; }
  state.render = child => React.createElement(ui.UiProvider, null,
    React.createElement(Notices), React.createElement(Capture), child);
  return state;
}

test("bootstrap queues only known notices, gives confirmed disk-full priority and tolerates notification failure", () => {
  const f = fixture();
  for (const value of [null, "STORAGE_FULL", { code: "ENOENT" }, { code: "OTHER" }]) assert.equal(f.issues.parseSystemIssue(value), null);
  assert.equal(f.issues.parseSystemIssue({ code: "STORAGE_FULL", path: "private" }), "STORAGE_FULL");
  f.issues.publishSystemIssue("UI_RESOURCE_UNAVAILABLE");
  f.issues.publishSystemIssue("STORAGE_FULL");
  f.issues.publishSystemIssue("UI_RESOURCE_UNAVAILABLE");
  const values = [], stop = f.issues.subscribeSystemIssues(code => values.push(code));
  assert.deepEqual(values, ["STORAGE_FULL"]);
  stop(); f.issues.publishSystemIssue("STORAGE_FULL");
  assert.doesNotThrow(() => f.issues.subscribeSystemIssues(() => { throw new Error("toast unavailable"); }));
});

for (const locale of ["zh-CN", "en"]) {
  test(`actual React toast and API client localize ${locale}, deduplicate IPC/request errors and preserve operation outcomes`, async () => {
    const f = fixture(locale);
    f.issues.publishSystemIssue("STORAGE_FULL");
    let tree;
    act(() => { tree = create(f.render()); });
    assert.equal(f.subscriptions(), 1);
    assert.deepEqual(f.manager.notices, [{ id: "system-STORAGE_FULL", title: f.t("common.diskFull"), type: "error", timeout: 8000 }]);
    f.notify({ code: "OTHER", message: "private stack" });
    f.notify({ code: "STORAGE_FULL", message: "private stack" });
    f.response = { systemIssue: "STORAGE_FULL", error: "private path", code: "journal_commit_unknown",
      stage: "commit", details: { operationId: "safe-operation" } };
    let error;
    try { await f.api.updateConfig({ theme: "dark" }); } catch (value) { error = value; }
    assert.ok(error instanceof f.api.ApiError);
    assert.equal(error.message, f.t("common.diskFull"));
    assert.equal(error.systemIssue, "STORAGE_FULL");
    assert.equal(error.status, 409); assert.equal(error.code, "journal_commit_unknown");
    assert.equal(error.stage, "commit"); assert.equal(error.details.operationId, "safe-operation");
    f.toast.error(`Save failed: ${error.message}`);
    assert.equal(f.manager.notices.length, 1, "request catch and IPC must show only one toast");
    assert.equal(f.writes(), 1, "notification must not replay a failed or uncertain write");
    f.advance(30_000); f.notify({ code: "STORAGE_FULL" });
    assert.equal(f.manager.notices.length, 2);
    f.toast.error("An unrelated failure");
    assert.equal(f.manager.notices.at(-1).timeout, 4200);
    act(() => tree.unmount()); assert.equal(f.subscriptions(), 0);
  });
}

test("ordinary resource errors stay generic, and failed lazy pages preserve the shell and recover on navigation", () => {
  const f = fixture(); let tree, mounts = 0, unmounts = 0;
  function Healthy() {
    React.useEffect(() => { mounts++; return () => { unmounts++; }; }, []);
    return React.createElement("p", null, "healthy page");
  }
  function Broken() { throw new Error("Failed to fetch dynamically imported module: private URL"); }
  const render = (key, child) => f.render(React.createElement(f.Boundary, { resetKey: key }, child));
  act(() => { tree = create(render("/chat", React.createElement(Healthy))); });
  act(() => tree.update(render("/settings", React.createElement(Healthy))));
  assert.equal(mounts, 1); assert.equal(unmounts, 0, "healthy children must not remount on route changes");
  const log = console.error;
  try {
    console.error = () => {};
    act(() => tree.update(render("/agents", React.createElement(Broken))));
  } finally { console.error = log; }
  assert.equal(f.manager.notices.at(-1).title, f.t("common.uiResourceUnavailable"));
  assert.equal(f.manager.notices.at(-1).id, "system-UI_RESOURCE_UNAVAILABLE");
  assert.equal(f.subscriptions(), 1, "notification bridge remains mounted after page failure");
  const buttons = tree.root.findAllByType("button");
  assert.equal(buttons.length, 2, "UiResourceBoundary should render Retry and Reload buttons");
  const retryButton = buttons.find(b => b.props.children === f.t("common.retry"));
  const reloadButton = buttons.find(b => b.props.children === f.t("common.reloadPage"));
  assert.ok(retryButton, "Retry button must be rendered");
  assert.ok(reloadButton, "Reload button must be rendered");
  act(() => reloadButton.props.onClick()); assert.equal(f.window.reloads, 1);
  // In-place Retry should reset the boundary without reloading the page.
  let shouldCrash = true;
  function Flaky() {
    if (shouldCrash) throw new Error("transient view crash");
    return React.createElement("p", null, "recovered in place");
  }
  const origErr = console.error;
  try {
    console.error = () => {};
    act(() => tree.update(render("/models", React.createElement(Flaky))));
  } finally { console.error = origErr; }
  shouldCrash = false;
  const retryFlaky = tree.root.findAllByType("button").find(b => b.props.children === f.t("common.retry"));
  assert.ok(retryFlaky);
  act(() => retryFlaky.props.onClick());
  assert.ok(JSON.stringify(tree.toJSON()).includes("recovered in place"));
  act(() => tree.update(render("/settings", React.createElement(Healthy))));
  assert.ok(JSON.stringify(tree.toJSON()).includes("healthy page"));
  f.notify({ code: "STORAGE_FULL" });
  assert.ok(f.manager.closed.includes("system-UI_RESOURCE_UNAVAILABLE"));
  assert.equal(f.manager.notices.at(-1).title, f.t("common.diskFull"));
  act(() => tree.unmount());
});

test("ENOENT API failures do not become a disk-full notice", async () => {
  const f = fixture(); let tree;
  act(() => { tree = create(f.render()); });
  f.response = { code: "ENOENT", error: "File missing" };
  await assert.rejects(f.api.updateConfig({ theme: "dark" }), error => error.message === "File missing" && error.code === "ENOENT");
  assert.equal(f.manager.notices.length, 0);
  act(() => tree.unmount());
});

test("agentServiceRecovering uses 8000ms system-issue toast duration and jsonFetch maps network rejections with throttled health probe", async () => {
  const f = fixture("en");
  let tree;
  act(() => { tree = create(f.render()); });
  f.toast.error(f.t("common.agentServiceRecovering"));
  assert.deepEqual(f.manager.notices.at(-1), {
    id: "system-AGENT_SERVICE_UNAVAILABLE",
    title: f.t("common.agentServiceRecovering"),
    type: "error",
    timeout: 8000,
  });

  // Load api/client.ts with a rejecting fetch to verify ApiError mapping and throttled health check.
  let now = 50_000;
  const fetchedUrls = [];
  const netApi = load("api/client.ts", name => {
    if (name === "i18next") return { __esModule: true, default: { t: f.t } };
    if (name === "../lib/system-issues") return f.issues;
    if (name === "../lib/dashboardPromptResponses") return load("lib/dashboardPromptResponses.ts");
    if (name === "./memoryProviderOwnerDto" || name === "../lib/cronVisibility" || name === "../lib/runtimeVisibility") return {};
    return apiRequire(name);
  }, {
    Date: { now: () => now },
    AbortSignal,
    fetch: async (url) => {
      fetchedUrls.push(url);
      throw new TypeError("Failed to fetch");
    },
  });

  let probeTriggers = 0;
  const unsub = netApi.subscribeHealthCheckTrigger(() => { probeTriggers++; });
  let err;
  try { await netApi.jsonFetch("/__api/config"); } catch (e) { err = e; }
  assert.ok(err instanceof netApi.ApiError);
  assert.equal(err.status, 0);
  assert.equal(err.code, "NETWORK_ERROR");
  assert.equal(err.message, f.t("common.networkUnavailable"));
  assert.equal(probeTriggers, 1, "first network rejection triggers an out-of-band status probe");

  // Immediate second failure within throttle window must not re-trigger probe.
  await assert.rejects(netApi.jsonFetch("/__api/config"), e => e instanceof netApi.ApiError && e.code === "NETWORK_ERROR");
  assert.equal(probeTriggers, 1, "subsequent failure inside throttle window is throttled");

  // After throttle window passes, another failure triggers again.
  now += 3_500;
  await assert.rejects(netApi.jsonFetch("/__api/config"), e => e instanceof netApi.ApiError && e.code === "NETWORK_ERROR");
  assert.equal(probeTriggers, 2, "failure after throttle window triggers a new status probe");

  // Status endpoint itself must not recursively trigger another probe.
  now += 5_000;
  await assert.rejects(netApi.jsonFetch("/__api/shoggoth/status"), e => e instanceof netApi.ApiError && e.code === "NETWORK_ERROR");
  assert.equal(probeTriggers, 2, "status endpoint failure must not recursively trigger probe");

  // Explicit AbortError must pass through unchanged without triggering probe.
  unsub();
  const abortApi = load("api/client.ts", name => {
    if (name === "i18next") return { __esModule: true, default: { t: f.t } };
    if (name === "../lib/system-issues") return f.issues;
    if (name === "../lib/dashboardPromptResponses") return load("lib/dashboardPromptResponses.ts");
    if (name === "./memoryProviderOwnerDto" || name === "../lib/cronVisibility" || name === "../lib/runtimeVisibility") return {};
    return apiRequire(name);
  }, {
    fetch: async () => { throw new DOMException("Aborted", "AbortError"); },
  });
  let abortTriggers = 0;
  abortApi.subscribeHealthCheckTrigger(() => { abortTriggers++; });
  await assert.rejects(abortApi.jsonFetch("/__api/config"), e => e?.name === "AbortError");
  assert.equal(abortTriggers, 0, "explicit AbortError must not trigger a health probe");

  act(() => tree.unmount());
});
