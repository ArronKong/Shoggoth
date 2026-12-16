import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import { useTranslation } from "react-i18next";
import SettingsPage from "../../app/manage-ui/src/pages/SettingsPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import { NavigationGuardProvider } from "../../app/manage-ui/src/lib/navigation-guard";
import i18n, { applyConfiguredLocale } from "../../app/manage-ui/src/i18n";
import { toSanitizedMarkdownHtml } from "../../app/manage-ui/src/lib/markdown";
import {
  FALLBACK_BACKEND_DESCRIPTORS,
  useEnabledBackends,
} from "../../app/manage-ui/src/lib/backends";
import { runPageRefresh } from "../../app/manage-ui/src/lib/page-refresh";
import {
  installModelAccountsFixture,
  ModelsSettingsPreview,
  runModelAccountsFixture,
} from "./model-accounts";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

// Real settings, translations and navigation guard; all APIs are in-memory.
const state = window as any;
const accounts = new URLSearchParams(location.search).has("accounts");
const connections = accounts || new URLSearchParams(location.search).has("connections");
const configKey = connections ? "fixture.settings.connections.config" : "fixture.settings.config";
let config = JSON.parse(localStorage.getItem(configKey) || "null") || {
  gatewayUrl: "ws://127.0.0.1:1",
  token: "",
  locale: "zh-CN",
  theme: "light",
  hermesMode: "local",
  hermesRemotes: [],
  hermesKeepAlive: true,
  disabledBackends: [],
  notifications: { chat: true, cron: true, task: true },
  setupCompletedAt: 1,
};
const standalone = new URLSearchParams(location.search).has("standalone");
const useSessions = new URLSearchParams(location.search).has("use-sessions");
let fixtureChromeInstalled = !new URLSearchParams(location.search).has("browser-missing");
if (!standalone) state.openclawDesktop = {};
// Optional Computer Use preview: every operation stays in memory and never
// touches TCC, launchd, the installed App, or a real desktop session.
if (new URLSearchParams(location.search).has("computer") && !standalone) {
  let computer = {
    supported: true,
    available: true,
    driverVersion: "0.22.0",
    contractVersion: "0.7.0",
    permissions: { accessibility: false, screenRecording: false },
    sessions: useSessions
      ? [
          {
            id: "computer-preview",
            profileId: "agent-preview",
            workRunId: "run-preview",
            allowedApplications: ["com.apple.TextEdit"],
            status: "paused",
            createdAt: 1000,
            updatedAt: 1000,
            expiresAt: null,
            pauseReason: "system_suspended",
          },
        ]
      : [],
  };
  state.openclawDesktop = {
    getComputerState: async () => ({ ok: true, value: structuredClone(computer) }),
    requestComputerPermissions: async () => ({ ok: true, value: { ...computer.permissions } }),
    reloadComputerPermissions: async () => {
      computer = { ...computer, permissions: { accessibility: true, screenRecording: true } };
      return { ok: true, value: structuredClone(computer) };
    },
    openComputerAccessibilitySettings: async () => ({ ok: true, value: { opened: true } }),
    openComputerScreenRecordingSettings: async () => ({ ok: true, value: { opened: true } }),
  };
}
state.fixtureConfig = () => ({ ...config });
if (new URLSearchParams(location.search).has("browser")) {
  config.browserUse = {
    enabled: true,
    headless: false,
    isolated: true,
    ...config.browserUse,
    browser: "chrome",
  };
  if (!standalone)
    state.openclawDesktop.getBrowserState = async () => ({
      ok: true,
      value: {
        available: config.browserUse.enabled && fixtureChromeInstalled,
        reason: !config.browserUse.enabled
          ? "BROWSER_DISABLED"
          : !fixtureChromeInstalled
            ? "BROWSER_EXECUTABLE_UNAVAILABLE"
            : null,
        engineVersion: "0.0.82",
        browser: config.browserUse.browser,
        sessions: useSessions
          ? [
              {
                id: "browser-preview",
                profileId: "agent-preview",
                workRunId: "run-preview",
                browser: "chrome",
                headless: false,
                isolated: true,
                status: "ready",
                expiresAt: null,
              },
            ]
          : [],
      },
    });
}
state.fixtureWrites = 0;
state.fixtureConfigReads = 0;
state.fixtureConfigEvents = 0;
state.fixtureRequests = [];
state.activeWrites = 0;
state.maxActiveWrites = 0;
const readyAt = new Map<string, number>();
let statusReads = 0;
let statusGate: Promise<void> | undefined;
let blockVersionReads = false;
let failStatusReads = false;
let disconnectedFixtureBackend: string | undefined;
function holdConnectionStatus() {
  let release!: () => void;
  statusGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return () => {
    statusGate = undefined;
    release();
  };
}
const releaseInitialStatus = connections && !accounts ? holdConnectionStatus() : undefined;
window.addEventListener("openclaw:config-changed", () => state.fixtureConfigEvents++);
window.addEventListener("error", (event) => {
  state.fixtureError = event.error?.stack || event.message;
});
window.addEventListener("unhandledrejection", (event) => {
  state.fixtureError = String(event.reason?.stack || event.reason);
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const accountFixture = accounts ? installModelAccountsFixture(state) : null;
state.runModelAccountsFixture = () => runModelAccountsFixture(state);
state.fetch = async (input: unknown, init?: RequestInit) => {
  const url = new URL(String(input), location.href);
  let payload: unknown;
  if (url.pathname === "/__api/config") {
    if (init?.method === "PUT") {
      state.fixtureRequests.push(JSON.parse(String(init.body)));
      state.activeWrites++;
      state.maxActiveWrites = Math.max(state.maxActiveWrites, state.activeWrites);
      await pause(state.saveDelay || 25);
      state.activeWrites--;
      if (state.failNextSave) {
        state.failNextSave = false;
        return new Response(JSON.stringify({ error: "fixture save failed" }), { status: 500 });
      }
      const next = { ...config, ...JSON.parse(String(init.body)) };
      for (const id of config.disabledBackends) {
        if (!next.disabledBackends.includes(id)) readyAt.set(id, Date.now() + 500);
      }
      config = next;
      localStorage.setItem(configKey, JSON.stringify(config));
      state.fixtureWrites++;
      if (!standalone) state.fixtureHost?.configSaved(config);
    } else {
      state.fixtureConfigReads++;
      if (state.failConfigReads)
        return new Response(JSON.stringify({ error: "fixture load failed" }), { status: 500 });
    }
    payload = { config };
  } else if (connections && url.pathname === "/__api/backends") {
    payload = { backends: FALLBACK_BACKEND_DESCRIPTORS };
  } else if (connections && url.pathname === "/__api/status") {
    statusReads++;
    await statusGate;
    if (failStatusReads) return new Response("{}", { status: 503 });
    payload = {
      backends: FALLBACK_BACKEND_DESCRIPTORS.map((backend) => ({
        id: backend.id,
        name: backend.name,
        connected:
          backend.id !== disconnectedFixtureBackend &&
          !config.disabledBackends.includes(backend.id) &&
          Date.now() >= (readyAt.get(backend.id) || 0),
        disabled: config.disabledBackends.includes(backend.id),
        info: { connectionMode: backend.connectionMode, agents: 1 },
      })),
    };
  } else if (connections && !accounts && url.pathname === "/__api/versions") {
    if (blockVersionReads) await statusGate;
    payload = {
      versions: FALLBACK_BACKEND_DESCRIPTORS.map(({ id, name }) => ({
        id,
        name,
        current: "1.0.0",
      })),
    };
  } else if (connections && url.pathname === "/__api/shoggoth/status") {
    payload = {
      service: {
        healthy: true,
        serviceVersion: "0.8.151",
        domainAvailability: { kanban: true, cron: true },
        pendingCommandsLocked: false,
        mcpCredentialsLocked: false,
      },
      background: {
        supported: true,
        installed: true,
        enabled: true,
        loaded: true,
        needsRepair: false,
      },
    };
  } else if (connections && url.pathname === "/__api/runtime-status") {
    payload = {
      runtimes: ["Codex", "Pi", "Antigravity"].map((name) => ({
        backendId: "shoggoth",
        runtime: name.toLowerCase(),
        name,
        runtimeAccountId: `fixture-${name.toLowerCase()}`,
        enabled: true,
        releaseEnabled: true,
        installation: "available",
        serviceConnected: true,
      })),
    };
  } else if (
    ["/__api/backends", "/__api/status", "/__api/versions", "/__api/self-updates"].includes(
      url.pathname,
    )
  ) {
    payload = { backends: [], versions: [], updates: [] };
  } else {
    const accountResponse = await accountFixture?.(url, init);
    if (accountResponse) return accountResponse;
    return new Response(JSON.stringify({ error: "unavailable in fixture" }), { status: 501 });
  }
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};

function PersistentLabel() {
  const { t } = useTranslation();
  return (
    <>
      <span id="persistent-label">{t("settings.pageTitle")}</span>
      <div
        id="persistent-markdown"
        dangerouslySetInnerHTML={{
          __html: toSanitizedMarkdownHtml("```js\nconst message = 'language test';\n```"),
        }}
      />
    </>
  );
}
function EnabledBackendsProbe() {
  return (
    <output hidden id="fixture-enabled-backends">
      {useEnabledBackends().join(",")}
    </output>
  );
}
await applyConfiguredLocale(config.locale);
const fixtureRoot = createRoot(document.getElementById("root")!);
const renderSettings = () => {
  const page = accounts ? <ModelsSettingsPreview /> : <SettingsPage />;
  fixtureRoot.render(
    <React.StrictMode>
      <HashRouter>
        <NavigationGuardProvider>
          <UiProvider>
            {connections ? <EnabledBackendsProbe /> : <PersistentLabel />}
            {connections && !accounts ? (
              <div className="app">
                <main className="content">{page}</main>
              </div>
            ) : (
              page
            )}
          </UiProvider>
        </NavigationGuardProvider>
      </HashRouter>
    </React.StrictMode>,
  );
};

renderSettings();
const check = (value: unknown, message: string) => {
  if (!value) throw Error(message);
};
const wait = async (predicate: () => unknown, label: string) => {
  const deadline = performance.now() + 5_000;
  while (!predicate()) {
    if (state.fixtureError) throw Error(state.fixtureError);
    if (performance.now() > deadline)
      throw Error(
        `Timed out: ${label}; ${JSON.stringify({
          locale: config.locale,
          requests: state.fixtureRequests,
          writes: state.fixtureWrites,
          picker: document.querySelector("#settings-appearance [role=combobox]")?.outerHTML,
        })}`,
      );
    await pause(10);
  }
};
const noSaveActions = () => !document.querySelector(".page-head-actions button, .settings-savebar");
const editInput = (input: HTMLInputElement, value: string) => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const unloadBlocked = () => !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
const settingsTitle = () => {
  const id = document
    .querySelector('[data-modal-variant="settings"]')
    ?.getAttribute("aria-labelledby");
  return id ? document.getElementById(id) : null;
};
const visible = (selector: string) => !!document.querySelector(selector)?.getClientRects().length;
const selectSection = async (id: string) => {
  const button = document.querySelector<HTMLButtonElement>(
    `.settings-directory [data-section="${id}"]`,
  );
  if (button?.getAttribute("aria-current") !== "page") button?.click();
  await wait(
    () => visible(`.settings-topic[data-topic="${id}"]`),
    `visible settings section ${id}`,
  );
};
// OpenClaw connection settings are edited in the detail pane opened from its card.
const gatewayInput = () =>
  document.getElementById("settings-gateway-url") as HTMLInputElement | null;
const openGatewayEditor = async () => {
  if (!gatewayInput()) {
    await selectSection("connections");
    await wait(() => document.querySelector('[data-manage="openclaw"]'), "OpenClaw settings entry");
    document.querySelector<HTMLButtonElement>('[data-manage="openclaw"]')!.click();
  }
  await wait(gatewayInput, "OpenClaw settings dialog");
  return gatewayInput()!;
};
const closeGatewayEditor = async () => {
  (document.activeElement || document.body).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await wait(
    () => !document.getElementById("settings-openclaw"),
    "OpenClaw settings dialog closed",
  );
};
state.fixtureReady = () =>
  !!document.querySelector("#settings-appearance button[role=combobox]:not(:disabled)");
const visibleLanguageOptions = () =>
  [...document.querySelectorAll<HTMLElement>('[role="option"]')].filter(
    (node) => node.getBoundingClientRect().height > 0,
  );
state.chooseLocale = async (label: string) => {
  await wait(() => visibleLanguageOptions().length === 0, "previous language menu closed");
  document.querySelector<HTMLButtonElement>("#settings-appearance button[role=combobox]")!.click();
  await wait(
    () =>
      document
        .querySelector("#settings-appearance [role=combobox]")
        ?.getAttribute("aria-expanded") === "true" && visibleLanguageOptions().length,
    "language options",
  );
  const option = visibleLanguageOptions().find(
    (node) => node.textContent?.replace("✓", "").trim() === label,
  );
  check(option, `missing language option: ${label}`);
  option!.dispatchEvent(new PointerEvent("click", { bubbles: true, pointerType: "", detail: 0 }));
  await wait(() => visibleLanguageOptions().length === 0, "language menu dismissed");
  await new Promise(requestAnimationFrame);
};
state.checkLocale = async (locale: string, title: string, configuredLocale = locale) => {
  await wait(
    () =>
      config.locale === configuredLocale &&
      state.activeWrites === 0 &&
      state.fixtureConfigEvents === state.fixtureWrites,
    "automatic save settled",
  );
  await wait(() => settingsTitle()?.textContent === title, `visible ${locale} translation`);
  check(!unloadBlocked(), "automatic preferences must not require a discard confirmation");
  check(
    i18n.language === locale && document.documentElement.lang === locale,
    "active locale and html lang must agree",
  );
  check(
    document.title === (locale === "en" ? "Shoggoth Dashboard" : "管理 · Shoggoth"),
    "window title must follow the interface language",
  );
  check(
    document.querySelector("#persistent-label")?.textContent === title,
    "already-mounted components must translate",
  );
  check(
    document.querySelector("#persistent-markdown .code-block-copy__idle")?.textContent ===
      (locale === "en" ? "Copy" : "复制"),
    "cached Markdown controls must translate",
  );
  const notificationText = document.querySelector("#settings-notif")?.textContent || "";
  check(
    notificationText.includes(locale === "en" ? "Task activity" : "任务动态"),
    "merged notification label must translate",
  );
  check(
    notificationText.includes(
      locale === "en"
        ? "Get notified about scheduled runs, task updates, and Spark Notes activity."
        : "定时、任务或灵感有变化时提醒",
    ),
    "merged notification description must translate",
  );
  check(
    !notificationText.includes(locale === "en" ? "Scheduled job runs" : "定时任务运行"),
    "scheduled jobs must not have a separate switch",
  );
  check(
    !document.querySelector("#settings-notif .settings-notification-footer button"),
    "test notification button must stay absent",
  );
  check(
    !document.body.textContent?.includes(
      locale === "en"
        ? "Change this shortcut in the Shoggoth desktop app settings."
        : "请在 Shoggoth 桌面 App 的设置中更改快捷键。",
    ),
    "desktop-only shortcut guidance must stay absent",
  );
  check(
    !document.body.textContent?.includes(
      locale === "en"
        ? "Update controls are available in the Shoggoth desktop app."
        : "请在 Shoggoth 桌面 App 中使用更新功能。",
    ),
    "desktop-only update guidance must stay absent",
  );
  check(noSaveActions(), "settings must have no manual save or discard actions");
};
state.runBrowserSettingsFixture = async () => {
  await wait(state.fixtureReady, "settings ready");
  await selectSection("browser");
  const section = document.getElementById("settings-browser-use")!;
  const switches = () => [...section.querySelectorAll<HTMLElement>('[role="switch"]')];
  const checked = (index: number) => switches()[index].getAttribute("aria-checked") === "true";
  const status = () =>
    section.querySelector<HTMLElement>("[data-browser-state]")?.dataset.browserState;
  const refresh = () => section.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
  check(
    visible("#settings-browser-use") && !visible("#settings-computer-use"),
    "Browser Use must have its own visible settings section",
  );
  check(
    switches().length === 3 && checked(0) && !checked(1) && !checked(2),
    "Browser Use defaults must match its config",
  );
  check(state.fixtureWrites === 0, "reading Browser Use must not save defaults");
  switches()[1].click();
  await wait(
    () => config.browserUse.headless && checked(1) && state.activeWrites === 0,
    "headless click saved",
  );
  switches()[2].click();
  await wait(
    () => !config.browserUse.isolated && checked(2) && state.activeWrites === 0,
    "persistent login click saved",
  );
  check(switches().length === 3, "keeping sign-ins shares them without another setting");

  check(
    !section.querySelector('[role="combobox"]') && !section.textContent?.includes("Edge"),
    "browser picker must stay hidden on macOS",
  );
  check(config.browserUse.browser === "chrome", "macOS Browser Use must use Chrome");
  fixtureChromeInstalled = false;
  refresh();
  await wait(() => status() === "browserMissing", "missing Chrome is unavailable");
  fixtureChromeInstalled = true;
  refresh();
  await wait(() => config.browserUse.browser === "chrome" && status() === "ready", "Chrome ready");

  switches()[0].click();
  await wait(
    () => !config.browserUse.enabled && status() === "disabled" && state.activeWrites === 0,
    "feature disable saved",
  );
  check(
    switches()
      .slice(1)
      .every((node) => node.hasAttribute("data-disabled")),
    "disabled Browser Use disables dependent switches",
  );
  switches()[0].click();
  await wait(() => config.browserUse.enabled && state.activeWrites === 0, "feature enable saved");
  refresh();
  await wait(() => status() === "ready", "feature ready after enabling");
  check(
    state.maxActiveWrites === 1 && state.fixtureConfigEvents === state.fixtureWrites,
    "Browser Use shares the serialized auto-save queue",
  );
  check(noSaveActions() && !unloadBlocked(), "Browser Use settings must save automatically");
  check(
    JSON.stringify(config.notifications) === JSON.stringify({ chat: true, cron: true, task: true }),
    "Browser Use saves preserve other preferences",
  );
  return {
    locale: config.locale,
    browserUse: config.browserUse,
    writes: state.fixtureWrites,
    checks:
      "fixed Chrome / hidden browser picker / mouse clicks / automatic saves / missing Chrome / disabled controls / isolation / persistence / shared sign-ins / serialized patches",
  };
};

state.runFixture = async () => {
  await wait(state.fixtureReady, "settings ready");
  check(state.fixtureWrites === 0, "loading must not write defaults");
  check(noSaveActions(), "no save buttons on first load");
  check(
    !document.querySelector(".settings-save-state"),
    "no automatic-save hint in the page header",
  );
  check(!document.querySelector('input[name="settings-theme"]'), "theme picker must stay hidden");
  check(
    [...document.querySelectorAll<HTMLButtonElement>("#settings-notif [role=switch]")]
      .map((node) => node.getAttribute("aria-checked"))
      .join() === "true,true",
    "new notification settings default to on",
  );
  await state.chooseLocale("英文");
  await state.checkLocale("en", "Settings");
  check(
    config.locale === "en" && localStorage.getItem("openclaw.i18n.locale") === "en",
    "English saves and seeds the boot cache",
  );
  await state.chooseLocale("简体中文");
  await state.checkLocale("zh-CN", "设置");
  await state.chooseLocale("跟随系统");
  const systemLocale = navigator.language.toLowerCase().startsWith("zh") ? "zh-CN" : "en";
  await state.checkLocale(systemLocale, systemLocale === "en" ? "Settings" : "设置", "");
  check(
    config.locale === "" && localStorage.getItem("openclaw.i18n.locale") === null,
    "follow-system must clear explicit override",
  );
  const retryLocale = systemLocale === "en" ? "zh-CN" : "en";
  const retryLabel = systemLocale === "en" ? "简体中文" : "英文";
  state.failNextSave = true;
  await state.chooseLocale(retryLabel);
  await wait(() => document.body.textContent?.includes("fixture save failed"), "save error");
  check(
    config.locale === "" && i18n.language === systemLocale,
    "failed save must retain the confirmed language",
  );
  check(!unloadBlocked() && noSaveActions(), "failure must not create a manual-save workflow");
  await state.chooseLocale(retryLabel);
  await state.checkLocale(retryLocale, retryLocale === "en" ? "Settings" : "设置");

  // Slow disk/network responses must not disable or overwrite later switches.
  state.saveDelay = 120;
  const switches = () => [
    ...document.querySelectorAll<HTMLButtonElement>("#settings-notif [role=switch]"),
  ];
  check(
    switches().length === 2,
    "notifications expose only chat and the shared task/inspiration switch",
  );
  const beforeRapid = state.fixtureWrites;
  for (const index of [0, 1, 0]) {
    switches()[index].click();
    await pause(10);
  }
  await wait(() => state.fixtureWrites === beforeRapid + 3, "queued preference writes");
  await pause(30);
  check(
    JSON.stringify(config.notifications) ===
      JSON.stringify({ chat: true, cron: false, task: false }),
    "all rapid notification choices must persist, including a reversal",
  );
  check(
    switches()
      .map((node) => node.getAttribute("aria-checked"))
      .join() === "true,false",
    "old responses must not revert visible choices",
  );
  check(state.maxActiveWrites === 1, "preference requests must be serialized");

  // A failed earlier request must not roll back a later edit of the same control.
  const beforeFailure = state.fixtureWrites;
  state.failNextSave = true;
  switches()[0].click();
  await pause(10);
  switches()[0].click();
  await pause(10);
  await wait(() => state.fixtureWrites === beforeFailure + 1, "newer choice after failed save");
  check(
    config.notifications.chat && switches()[0].getAttribute("aria-checked") === "true",
    "failure rollback must respect the latest edit",
  );
  state.saveDelay = 0;

  const editorOpen = () => !!document.getElementById("settings-openclaw");
  const input = await openGatewayEditor();
  const beforeText = state.fixtureWrites;
  editInput(input, "ws://127.0.0.1:2");
  await pause(50);
  editInput(input, "ws://127.0.0.1:3");
  await pause(100);
  check(state.fixtureWrites === beforeText, "text input must debounce intermediate values");
  await wait(() => config.gatewayUrl === "ws://127.0.0.1:3", "debounced endpoint save");
  check(
    state.fixtureWrites === beforeText + 1 && editorOpen(),
    "endpoint saves once and keeps its settings dialog open",
  );
  editInput(input, "ws://");
  await pause(550);
  check(
    config.gatewayUrl === "ws://127.0.0.1:3" && input.getAttribute("aria-invalid") === "true",
    "invalid endpoint must not overwrite the working connection",
  );
  await closeGatewayEditor();
  await selectSection("general");
  switches()[1].click();
  await wait(
    () => config.notifications.task && config.notifications.cron,
    "both merged notification categories save despite incomplete endpoint",
  );
  check(config.gatewayUrl === "ws://127.0.0.1:3", "preference patch must exclude invalid endpoint");

  // Leaving immediately flushes a valid pending text edit and finishes queued writes.
  state.saveDelay = 120;
  editInput(await openGatewayEditor(), "ws://127.0.0.1:4");
  await pause(10);
  fixtureRoot.render(<div id="left-settings">Away</div>);
  await wait(() => document.getElementById("left-settings"), "left settings during debounce");
  renderSettings();
  await wait(state.fixtureReady, "settings reopened while save is pending");
  check(config.gatewayUrl === "ws://127.0.0.1:4", "immediate remount must await the pending save");
  state.saveDelay = 0;
  check(
    (await openGatewayEditor()).value === config.gatewayUrl,
    "remount reads persisted settings",
  );

  fixtureRoot.render(<div>Reload</div>);
  await pause(10);
  const beforeLoadFailure = state.fixtureWrites;
  state.failConfigReads = true;
  renderSettings();
  await wait(
    () => document.querySelector(".settings-workspace-main > .error"),
    "config load error",
  );
  check(
    document.querySelector<HTMLButtonElement>("#settings-appearance [role=combobox]")?.disabled,
    "load failure disables preferences",
  );
  check((await openGatewayEditor()).disabled, "load failure disables connection inputs");
  check(
    state.fixtureWrites === beforeLoadFailure,
    "failed load must never overwrite settings with defaults",
  );
  state.failConfigReads = false;
  check(
    state.fixtureConfigEvents === state.fixtureWrites,
    "successful autosaves must notify persistent components",
  );
  return {
    locale: config.locale,
    writes: state.fixtureWrites,
    checks:
      "automatic locale / rapid switches / rollback / serialized patches / debounce / validation / navigation / load failure / persistent UI",
  };
};

state.runConnectionsFixture = async () => {
  const cards = () => [
    ...document.querySelectorAll<HTMLElement>("#settings-conn article[data-backend]"),
  ];
  const count = () => document.querySelector("#settings-conn .settings-count")?.textContent;
  const loadError = () => document.querySelector("#settings-conn .ui-hint[role=status]");
  const position = () =>
    JSON.stringify(
      cards().map((card) => {
        const { x, y, width, height } = card.getBoundingClientRect();
        return { x, y, width, height };
      }),
    );
  const checkOrder = () =>
    check(
      cards()
        .map((card) => card.dataset.backend)
        .join(",") === "shoggoth,hermes,openclaw",
      "connections must appear in Shoggoth, Hermes, OpenClaw order",
    );
  await wait(
    () => state.fixtureReady() && statusReads > 0 && cards().length === 3,
    "connection slots during the first read",
  );
  await selectSection("connections");
  checkOrder();
  check(!count() && !loadError(), "a pending read must not show an empty count or failure");
  check(
    cards().every((card) => card.querySelector(".settings-health")?.textContent === "加载中…"),
    "cold status must be pending",
  );
  check(!document.getElementById("settings-debug"), "UI Polish must be hidden in Settings");
  await wait(
    () => document.querySelectorAll("#settings-conn .settings-backend-version").length === 3,
    "initial versions ready",
  );
  const waitForPane = () =>
    wait(
      () =>
        !document
          .querySelector(".settings-topic:not([hidden])")
          ?.getAnimations()
          .some((animation) => animation.playState === "running"),
      "settings pane positioned",
    );
  await waitForPane();
  const initialPosition = position();
  const initialCards = cards();
  releaseInitialStatus!();
  await wait(() => count() === "已连接 3 / 3", "all connections ready");
  checkOrder();
  check(
    position() === initialPosition && cards().every((card, index) => card === initialCards[index]),
    "the first status response must update the existing cards in place",
  );

  const beforeReopen = statusReads;
  const releaseStatus = holdConnectionStatus();
  blockVersionReads = true;
  fixtureRoot.render(<div id="left-settings" />);
  await wait(() => document.getElementById("left-settings"), "left settings");
  renderSettings();
  await wait(
    () => statusReads > beforeReopen && cards().length === 3,
    "reopened settings during background refresh",
  );
  await selectSection("connections");
  await waitForPane();
  checkOrder();
  check(
    count() === "已连接 3 / 3" && !loadError() && position() === initialPosition,
    "a background read must preserve the previously visible cards and count",
  );
  check(
    cards().every(
      (card) => card.querySelector(".settings-backend-version")?.textContent === "v1.0.0",
    ),
    "previous versions must remain visible while refreshing",
  );
  check(
    !document.querySelector("#settings-conn button:not([data-manage]):enabled"),
    "connection changes must wait for a current status read",
  );

  failStatusReads = true;
  blockVersionReads = false;
  releaseStatus();
  await wait(loadError, "actual status failure");
  checkOrder();
  check(
    !count() && document.querySelector('[data-manage="openclaw"]:enabled'),
    "a failed read keeps the editor available without reporting a stale count",
  );
  failStatusReads = false;
  disconnectedFixtureBackend = "hermes";
  await runPageRefresh("/settings");
  await wait(
    () => count() === "已连接 2 / 3" && !loadError(),
    "fresh connection status after retry",
  );
  disconnectedFixtureBackend = undefined;
  await runPageRefresh("/settings");
  await wait(() => count() === "已连接 3 / 3", "all connection statuses restored");
  check(
    document
      .querySelector('.settings-directory [aria-current="page"]')
      ?.getAttribute("data-section") === "connections",
    "connection settings must be selected",
  );
  await wait(
    () => document.querySelector("#settings-shoggoth.settings-service-hero--ready"),
    "shared service card ready",
  );
  const quitSwitch = document.querySelector<HTMLButtonElement>(
    '#settings-shoggoth [role="switch"][aria-label="退出 App 时停止后台"]',
  )!;
  const quitDialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]:not([inert])');
  const quitAction = (label: string) =>
    [...quitDialog()!.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent?.trim() === label,
    )!;
  const writesBeforeQuit = state.fixtureWrites;
  check(
    quitSwitch?.getAttribute("aria-checked") === "false",
    "legacy config defaults to leaving the backend running",
  );
  quitSwitch.click();
  await wait(quitDialog, "stop-on-quit disclosure");
  check(
    ["请求会失效", "定时任务和守望会暂停", "会话记录、任务和设置会保留"].every((text) =>
      quitDialog()?.textContent?.includes(text),
    ),
    "the dialog explains interruption, scheduling, and saved data",
  );
  check(
    state.fixtureWrites === writesBeforeQuit && quitSwitch.getAttribute("aria-checked") === "false",
    "opening the dialog must not enable or save",
  );
  quitAction("取消").click();
  await wait(() => !quitDialog(), "cancel stop-on-quit disclosure");
  check(state.fixtureWrites === writesBeforeQuit, "cancelling must not save");
  quitSwitch.click();
  await wait(quitDialog, "reopen stop-on-quit disclosure");
  quitAction("确认开启").click();
  await wait(
    () => config.stopBackendOnQuit === true && quitSwitch.getAttribute("aria-checked") === "true",
    "confirmed stop-on-quit preference saved",
  );
  check(
    state.fixtureWrites === writesBeforeQuit + 1 &&
      quitSwitch.getAttribute("aria-checked") === "true",
    "confirmation saves exactly once",
  );
  quitSwitch.click();
  await wait(
    () => config.stopBackendOnQuit === false && quitSwitch.getAttribute("aria-checked") === "false",
    "disable stop on quit immediately",
  );
  check(
    !quitDialog() && state.fixtureWrites === writesBeforeQuit + 2,
    "turning off needs no confirmation",
  );
  check(
    !document.getElementById("settings-local-runtimes"),
    "local tools must stay inside their dialog",
  );
  const localToolsButton = document.querySelector<HTMLButtonElement>('[data-manage="shoggoth"]');
  check(localToolsButton, "built-in connection must expose Local tools");
  localToolsButton!.click();
  await wait(
    () =>
      document.querySelectorAll('[role="dialog"] #settings-local-runtimes .settings-cli-tile')
        .length === 3,
    "local CLI tiles ready in their dialog",
  );
  (document.activeElement || document.body).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await wait(
    () => !document.getElementById("settings-local-runtimes"),
    "Local tools dialog closed",
  );
  check(
    document.getElementById("settings-conn")?.nextElementSibling?.id === "settings-service",
    "connections must precede the background service",
  );
  check(
    !document.getElementById("settings-native-capacity"),
    "native capacity must not appear in Settings",
  );
  const connectionsVisible = () =>
    visible("#settings-connections") && !visible("#settings-general");
  check(connectionsVisible(), "connections must have their own visible settings section");
  const heading = settingsTitle();
  const input = await openGatewayEditor();
  editInput(input, "ws://");
  await wait(() => input.getAttribute("aria-invalid") === "true", "incomplete endpoint");
  await closeGatewayEditor();
  const reads = state.fixtureConfigReads;
  const row = (id: string) => document.querySelector<HTMLElement>(`article[data-backend="${id}"]`)!;
  const action = (id: string) =>
    [...row(id).querySelectorAll<HTMLButtonElement>("button")].find((button) =>
      ["断开连接", "重新连接"].includes(button.textContent!.trim()),
    )!;
  const scrollArea = document.querySelector<HTMLElement>(
    ".settings-workspace-pane:not(.settings-manage-modal)",
  )!;
  scrollArea.scrollTop = 180;
  await pause(50);
  const scrollTop = scrollArea.scrollTop;
  check(
    scrollTop > 0,
    `fixture must scroll the settings card (${scrollArea.clientHeight}/${scrollArea.scrollHeight})`,
  );
  const retained = () => {
    check(settingsTitle() === heading, "document and settings must stay mounted");
    check(connectionsVisible(), "the connections pane must stay selected");
    check(
      noSaveActions() && !unloadBlocked(),
      "incomplete endpoint draft needs no manual save actions",
    );
    check(config.gatewayUrl === "ws://127.0.0.1:1", "connection toggles must not save the draft");
    check(state.fixtureConfigReads === reads, "connection toggles must not reload settings data");
    check(Math.abs(scrollArea.scrollTop - scrollTop) <= 1, "scroll position must remain unchanged");
  };
  const toggle = async (id: string, disconnect: boolean, fail = false) => {
    const before = state.fixtureWrites;
    if (fail) state.failNextSave = true;
    action(id).click();
    if (disconnect) {
      await wait(() => document.querySelector('[role="alertdialog"]'), "disconnect confirmation");
      const dialog = document.querySelector('[role="alertdialog"]')!;
      check(
        dialog.textContent!.includes("断开"),
        "dirty draft must not trigger a discard-navigation dialog",
      );
      [...dialog.querySelectorAll<HTMLButtonElement>("button")]
        .find((button) => button.textContent!.trim() === "断开连接")!
        .click();
    }
    if (fail)
      await wait(
        () => document.body.textContent?.includes("fixture save failed"),
        "connection save failure",
      );
    else await wait(() => state.fixtureWrites === before + 1, "connection saved");
    await wait(() => !action(id).disabled, "connection request settled");
    if (!fail) {
      check(config.disabledBackends.includes(id) === disconnect, "saved connection intent");
      const enabled = document.getElementById("fixture-enabled-backends")!.textContent!.split(",");
      check(
        enabled.includes(id) !== disconnect,
        "mounted backend selectors must update immediately",
      );
      if (!disconnect)
        await wait(
          () => row(id).querySelector(".settings-health")?.textContent === "已连接",
          "reconnected status converged",
        );
    } else {
      check(
        state.fixtureWrites === before && config.disabledBackends.includes(id),
        "failed reconnect must preserve the previous connection state",
      );
    }
    retained();
  };
  const actualDisconnectable = FALLBACK_BACKEND_DESCRIPTORS.filter(
    (backend) => backend.disconnectable,
  ).map((backend) => backend.id);
  check(
    actualDisconnectable.includes("openclaw") && actualDisconnectable.includes("hermes"),
    "actual descriptors must expose both external connections",
  );
  // Keep the real native backend enabled; no unavailable CLI may become a fake row.
  for (const id of actualDisconnectable.filter((id) => id !== "shoggoth")) await toggle(id, true);
  await toggle("hermes", false);
  check(
    actualDisconnectable.includes("shoggoth"),
    "built-in connection remains independently disconnectable",
  );
  await toggle("shoggoth", true);
  check(
    document.getElementById("settings-shoggoth")?.textContent?.includes("运行正常"),
    "hiding the built-in connection must keep the background service running",
  );
  await toggle("shoggoth", false);
  await toggle("openclaw", false, true);
  await pause(900);
  retained();
  const draft = await openGatewayEditor();
  check(draft.value === "ws://", "incomplete endpoint draft survives connection changes");
  editInput(draft, "ws://127.0.0.1:9");
  await wait(() => config.gatewayUrl === draft.value, "corrected endpoint auto-saved");
  check(
    row("openclaw").textContent!.includes("未连接"),
    "endpoint save must keep the saved connection switch",
  );
  return {
    disabledBackends: config.disabledBackends,
    writes: state.fixtureWrites,
    checks:
      "hidden UI Polish / connection order / stable first paint and reopen / failed read and recovery / in-place disconnect / delayed reconnect / incomplete endpoint / automatic correction / category panes / expansion / scroll / failure / mounted selectors / stop-on-quit confirmation",
  };
};
