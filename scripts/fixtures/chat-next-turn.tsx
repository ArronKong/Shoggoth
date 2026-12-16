import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage from "../../app/manage-ui/src/pages/ChatPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import ScrollbarProvider from "../../app/manage-ui/src/components/ScrollbarProvider";
import { FALLBACK_BACKEND_DESCRIPTORS } from "../../app/manage-ui/src/lib/backends";
import { isVisibleRuntime } from "../../app/manage-ui/src/lib/runtimeVisibility";
import { writeXHighCache } from "../../app/manage-ui/src/lib/thinkingCapability";
import i18n from "../../app/manage-ui/src/i18n";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";
const query = new URLSearchParams(location.search),
  runtime = query.get("runtime") || "codex",
  immersive = query.has("immersive");
const backend = ["openclaw", "hermes"].includes(runtime) ? runtime : "shoggoth",
  agentId = `${backend}-next-turn`;
const key = `agent:${agentId}:11111111-1111-4111-8111-111111111111`,
  bindingId = "22222222-2222-4222-8222-222222222222";
const steer = ["codex", "claude-code", "pi", "deepseek-harness", "openclaw", "hermes"].includes(
  runtime,
);
const fullAccessMode =
  backend === "hermes" ? "yolo" : backend === "openclaw" ? "full" : "full-access";
const caps = {
  attachments: {},
  steer,
  permissions: {
    scope: "session",
    apply: "next-turn",
    defaultMode: "ask",
    options: [
      { id: "read-only", label: "Read only", description: "Read files", risk: "safe" },
      { id: "ask", label: "Ask", description: "Ask before commands", risk: "standard" },
      { id: fullAccessMode, label: "Full access", risk: "danger", requiresConfirmation: true },
    ],
  },
};
// An existing chat can have a paused Runtime. Only offer a supported target to continue it.
const targetRuntime = isVisibleRuntime(runtime) ? runtime : "pi";
const targetBinding =
  runtime === targetRuntime ? bindingId : "33333333-3333-4333-8333-333333333333";
const models = (runtime === targetRuntime ? ["current-model", "next-model"] : ["next-model"]).map(
  (id) => ({
    id,
    name: id,
    provider: targetRuntime,
    backendId: backend,
    bindingId: targetBinding,
    runtime: targetRuntime,
    isDefault: id === "current-model",
    thinkingOptions: ["low", "high"],
    thinkingDefault: "low",
    fast: true,
    reasoning: true,
  }),
);
let selection = {
  sessionKey: key,
  revision: 1,
  bindingId,
  runtime,
  model: "current-model",
  canSwitch: true,
  candidates: [...new Set([bindingId, targetBinding])].map((bindingId) => ({
    bindingId,
    support: { supported: true },
    adjustments: { clearModelOverride: false, permissionMode: "ask" },
  })),
  contextUsage: null,
};
const sessions: any[] = [
  {
    key,
    agentId,
    backendId: backend,
    agentName: runtime,
    model: "current-model",
    modelProvider: runtime,
    permissionMode: "ask",
    thinkingLevel: null,
    fastMode: false,
    updatedAt: Date.now(),
  },
];
const requests: any[] = [],
  sockets = new Set<FixtureSocket>();
let pageFailure: Error | undefined;
window.addEventListener("error", (event) => {
  pageFailure = event.error ?? Error(event.message);
});
let holdThinkingWrite = false;
let finishThinkingWrite: ((success: boolean) => void) | undefined;
let modelGate: Promise<void> | undefined;
const history = [
  { role: "user", content: "帮我整理这个项目的进展", timestamp: Date.now() - 10000 },
  { role: "assistant", content: "我正在检查当前的项目进展。", timestamp: Date.now() - 5000 },
];
localStorage.clear();
// The fixture advertises only low/high; keep capability probing outside this settings check.
models.forEach((model) => {
  writeXHighCache(`${model.provider}:${model.id}`, false);
});
localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(sessions));
localStorage.setItem("shoggoth.chat.lastActive.v1", key);
localStorage.setItem("shoggoth.chat.immersive.v1", immersive ? "1" : "0");
void i18n.changeLanguage(query.get("lang") || "zh-CN");
const emit = (payload: any) =>
  sockets.forEach((s) => {
    s.emit({
      type: "event",
      event: "chat",
      payload: { sessionKey: key, runId: "current-run", ...payload },
    });
  });
class FixtureSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    sockets.add(this);
    setTimeout(() => this.onopen?.(), 0);
  }
  emit(frame: any) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  send(raw: string) {
    const frame = JSON.parse(raw);
    requests.push(frame);
    let payload: any = {};
    if (frame.method === "sessions.list") payload = { sessions, hasMore: false };
    if (frame.method === "agents.list")
      payload = { agents: [{ id: agentId, name: runtime, backendId: backend }] };
    if (frame.method === "models.list") payload = { models };
    if (frame.method === "chat.history")
      payload = { messages: history, hasMore: false, nextCursor: null, sourceId: key };
    if (frame.method === "sessions.patch") {
      const applyPatch = () => {
        Object.assign(sessions[0], frame.params);
        selection = { ...selection, revision: selection.revision + 1 };
        return {
          entry: frame.params,
          resolved: { model: frame.params.model || sessions[0].model },
          scope: "session",
        };
      };
      if (holdThinkingWrite && "thinkingLevel" in frame.params) {
        if (finishThinkingWrite) throw new Error("Overlapping effort writes");
        finishThinkingWrite = (success) => {
          finishThinkingWrite = undefined;
          this.emit(
            success
              ? { type: "res", id: frame.id, ok: true, payload: applyPatch() }
              : {
                  type: "res",
                  id: frame.id,
                  ok: false,
                  error: { message: "Effort save fixture rejected" },
                },
          );
        };
        return;
      }
      payload = applyPatch();
    }
    if (frame.method === "chat.steer") payload = { accepted: true };
    if (frame.method === "chat.send")
      payload = { status: "started", runId: frame.params.idempotencyKey };
    setTimeout(() => this.emit({ type: "res", id: frame.id, ok: true, payload }), 0);
  }
  close() {
    this.readyState = 3;
    sockets.delete(this);
    this.onclose?.();
  }
}
Object.assign(window, { WebSocket: FixtureSocket });
window.fetch = async (input, init) => {
  const url = new URL(String(input), location.href);
  let payload: any = {};
  if (url.pathname === "/__api/backends") payload = { backends: FALLBACK_BACKEND_DESCRIPTORS };
  if (url.pathname === "/__api/status")
    payload = {
      backends: FALLBACK_BACKEND_DESCRIPTORS.map((b) => ({
        id: b.id,
        connected: true,
        info: { readyAgentIds: [agentId] },
      })),
    };
  if (url.pathname === "/__api/chat/capabilities") payload = caps;
  if (url.pathname === "/__api/models") payload = { models, catalogRevision: "a".repeat(64) };
  if (url.pathname === `/__api/agents/${agentId}/models`)
    payload = { models, defaultModel: "current-model" };
  if (url.pathname === "/__api/chat/cache-scope")
    payload = { backendId: backend, cacheScope: `next-turn-${runtime}-${immersive}` };
  if (url.pathname === "/__api/chat/slash") payload = { supported: false, commands: [] };
  if (url.pathname === "/__api/chat/secrets/prepare")
    payload = { text: JSON.parse(String(init?.body)).text, references: [], version: 1 };
  if (
    ["/__api/connectors/mcp/requests", "/__api/connectors/mcp/watch-connect"].includes(url.pathname)
  )
    payload = { items: [] };
  if (url.pathname === "/__api/plugins/selection-readiness")
    payload = { version: 1, supported: false };
  if (url.pathname === "/__api/plugins")
    payload = {
      page: { supported: false, items: [], catalogRevision: "a".repeat(64), nextCursor: null },
    };
  if (url.pathname.endsWith("/runtime-models")) {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body));
      requests.push({ method: "model.pick", params: body });
      if (modelGate) await modelGate;
      selection = {
        ...selection,
        model: body.model,
        bindingId: body.bindingId,
        runtime: targetRuntime,
        revision: selection.revision + 1,
      };
      sessions[0].model = body.model;
      payload = selection;
    } else
      payload = {
        selection,
        models,
        runtimes: [
          {
            runtime: targetRuntime,
            bindingId: targetBinding,
            name: targetRuntime,
            available: true,
            capabilities: caps,
          },
        ],
        capabilities: caps,
      };
  }
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
const wait = async (predicate: () => unknown, label: string) => {
  const end = Date.now() + 7000;
  while (!predicate()) {
    if (pageFailure) throw Error(pageFailure.stack);
    if (Date.now() > end) throw Error(`timeout: ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const visible = <T extends HTMLElement>(selector: string) =>
  Array.from(document.querySelectorAll<T>(selector)).find((e) => {
    const rect = e.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return hit === e || (!!hit && e.contains(hit));
  });
const check = (cond: unknown, label: string) => {
  if (!cond) throw Error(label);
};
const checkComposerLayout = (input: HTMLTextAreaElement) => {
  const composer = input.closest("[data-chat-composer]")!;
  const controls = Array.from(composer.querySelectorAll("button"))
    .map((e) => e.getBoundingClientRect())
    .filter((e) => e.width > 0 && e.height > 0);
  controls.forEach((a, index) => {
    controls.slice(index + 1).forEach((b) => {
      check(
        a.right <= b.left + 0.5 ||
          b.right <= a.left + 0.5 ||
          a.bottom <= b.top + 0.5 ||
          b.bottom <= a.top + 0.5,
        "composer controls overlap",
      );
    });
  });
};
const running = async () => {
  await wait(() => visible("textarea") && sockets.size, "composer");
  await new Promise((r) => setTimeout(r, 400));
  emit({
    state: "delta",
    message: {
      role: "assistant",
      content: [{ type: "text", text: "我正在继续检查，请随时补充方向。" }],
    },
  });
  await wait(
    () => visible('button[title="' + i18n.t("chat.stopGenerating") + '"]'),
    "running stop action",
  );
};
async function changeWhileSending() {
  const draft = "整理一下本周的项目进展";
  const input = visible<HTMLTextAreaElement>("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, draft);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  const pick = async (id: string) => {
    const button = visible<HTMLButtonElement>(".chat-pill--model")!;
    button.click();
    const option = () => visible<HTMLButtonElement>(`button[title="${id}"]`);
    await wait(option, "model menu");
    option()!.click();
    await wait(() => button.textContent?.includes(id), "selected model");
  };
  let release!: () => void;
  modelGate = new Promise((resolve) => {
    release = resolve;
  });
  const start = requests.length;
  await pick("next-model");
  await wait(
    () => requests.slice(start).some((r) => r.method === "model.pick"),
    "model write started",
  );
  input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await new Promise((resolve) => requestAnimationFrame(resolve));
  await pick("current-model");
  modelGate = undefined;
  release();
  await wait(
    () => requests.slice(start).filter((r) => r.method === "model.pick").length === 2,
    "second model write",
  );
  await wait(() => requests.slice(start).some((r) => r.method === "sessions.list"), "list refresh");
  await new Promise((resolve) => requestAnimationFrame(resolve));
  check(
    input.value === draft && !requests.some((r) => ["chat.send", "chat.steer"].includes(r.method)),
    "model changed after Enter must keep the draft",
  );
  check(
    requests.slice(start).filter((r) => r.method === "sessions.list").length === 1,
    "rapid picks refresh the session list only once",
  );
  await wait(
    () =>
      document
        .querySelector(".chat-toast")
        ?.textContent?.includes(i18n.t("chat.modelChangedNotSent")),
    "explain why the draft was kept",
  );
}
Object.assign(window, {
  nextTurnFixture: { runtime, backend, immersive, requests, running, changeWhileSending },
  runNextTurnFixture: async () => {
    await running();
    if (runtime === "codex") await changeWhileSending();
    const model = visible<HTMLButtonElement>(".chat-pill--model")!,
      permission = visible<HTMLButtonElement>(".chat-pill--permission")!;
    check(!model.disabled && !permission.disabled, "streaming disables settings");
    if (!immersive) checkComposerLayout(visible<HTMLTextAreaElement>("textarea")!);
    model.click();
    await wait(() => visible('button[title="next-model"]'), "model menu");
    visible<HTMLButtonElement>('button[title="next-model"]')!.click();
    await wait(() => sessions[0].model === "next-model", "model pick");
    permission.click();
    await wait(() => visible(".permission-menu__item"), "permission menu");
    visible<HTMLButtonElement>(".permission-menu__item")!.click();
    await wait(
      () =>
        requests.some(
          (r) => r.method === "sessions.patch" && r.params.permissionMode === "read-only",
        ),
      "permission pick",
    );
    const permissionPatches = () =>
      requests.filter((r) => r.method === "sessions.patch" && "permissionMode" in r.params);
    await wait(
      () => permission.textContent?.includes(i18n.t("chat.permissionModes.readOnly")),
      "read-only mode reflected",
    );
    permission.click();
    await wait(() => visible(".permission-menu__item[data-risk=danger]"), "full access option");
    visible<HTMLButtonElement>(".permission-menu__item[data-risk=danger]")!.click();
    await wait(
      () => permissionPatches().some((r) => r.params.permissionMode === fullAccessMode),
      "full access saves without confirmation",
    );
    await wait(
      () => permission.textContent?.includes(i18n.t("chat.permissionModes.fullAccess")),
      "full access reflected",
    );
    check(
      !document.querySelector('[role="alertdialog"], [role="dialog"]'),
      "permission switch opens a dialog",
    );
    check(
      permissionPatches().length === 2 && permissionPatches().every((r) => r.params.key === key),
      "each choice saves once to the active session",
    );
    permission.click();
    await wait(
      () => visible(".permission-menu__item[data-risk=danger]"),
      "active full access option",
    );
    visible<HTMLButtonElement>(".permission-menu__item[data-risk=danger]")!.click();
    await wait(
      () => !document.querySelector(".permission-menu"),
      "selecting current mode closes menu",
    );
    check(permissionPatches().length === 2, "selecting current mode saves again");
    permission.click();
    await wait(() => visible(".permission-menu__item[data-risk=standard]"), "ask option");
    visible<HTMLButtonElement>(".permission-menu__item[data-risk=standard]")!.click();
    await wait(
      () => permission.textContent?.includes(i18n.t("chat.permissionModes.ask")),
      "switch back to ask reflected",
    );
    check(
      permissionPatches().length === 3 &&
        !document.querySelector('[role="alertdialog"], [role="dialog"]'),
      "switching back saves once without a dialog",
    );
    {
      await wait(() => visible(".chat-pill--think-fast"), "effort control for the selected model");
      const thinking = visible<HTMLButtonElement>(".chat-pill--think-fast")!;
      check(!thinking.disabled, "streaming disables effort/fast");
      thinking.click();
      await wait(() => visible(".think-fast-menu__slider"), "effort slider");
      const effort = visible(".think-fast-menu__slider")!;
      check(
        thinking.textContent === i18n.t("chat.thinkLevel.low") &&
          effort.getAttribute("aria-valuetext") === i18n.t("chat.thinkLevel.low"),
        "inherited mode must show its actual label",
      );
      check(
        effort.getAttribute("aria-valuenow") === "0" &&
          effort.querySelectorAll(".think-fast-menu__dots i").length === 2,
        "inherited mode must select its existing stop without an extra option",
      );
      check(
        !requests.some((r) => r.method === "sessions.patch" && "thinkingLevel" in r.params),
        "rendering inherited mode must not change stored settings",
      );
      if (backend === "shoggoth") {
        await wait(
          () => !document.querySelector(".chat-toast"),
          "previous settings feedback cleared",
        );
        holdThinkingWrite = true;
      }
      effort.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
      await wait(
        () =>
          requests.some((r) => r.method === "sessions.patch" && r.params.thinkingLevel === "high"),
        "effort write started",
      );
      if (backend === "shoggoth") {
        const effortWrites = () =>
          requests.filter((r) => r.method === "sessions.patch" && "thinkingLevel" in r.params);
        const setEffort = async (key: "Home" | "End", level: "low" | "high") => {
          effort.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
          const label = i18n.t(`chat.thinkLevel.${level}`);
          await wait(
            () => thinking.textContent === label && effort.getAttribute("aria-valuetext") === label,
            `optimistic ${level} label and slider`,
          );
        };
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const high = i18n.t("chat.thinkLevel.high");
        const low = i18n.t("chat.thinkLevel.low");
        check(
          !!finishThinkingWrite && sessions[0].thinkingLevel === null,
          "effort acknowledgement is still held",
        );
        check(
          thinking.textContent === high && effort.getAttribute("aria-valuetext") === high,
          "effort label and slider must update before acknowledgement",
        );
        check(!document.querySelector(".chat-toast"), "pending effort save shows a toast");

        await setEffort("Home", "low");
        await setEffort("End", "high");
        await setEffort("Home", "low");
        check(effortWrites().length === 1, "rapid effort picks started overlapping saves");
        finishThinkingWrite?.(true);
        await wait(
          () => effortWrites().length === 2 && finishThinkingWrite,
          "last effort written after the first acknowledgement",
        );
        check(
          effortWrites().at(-1).params.thinkingLevel === "low" && thinking.textContent === low,
          "an earlier acknowledgement replaced the latest visible choice",
        );
        finishThinkingWrite?.(true);
        await new Promise((resolve) => requestAnimationFrame(resolve));
        check(
          thinking.textContent === low && sessions[0].thinkingLevel === "low",
          "latest effort was not saved",
        );
        check(!document.querySelector(".chat-toast"), "successful effort save shows a toast");

        await setEffort("End", "high");
        await wait(
          () => effortWrites().length === 3 && finishThinkingWrite,
          "effort write awaiting rejection",
        );
        thinking.click();
        const draft = "保留这条草稿";
        await wait(() => visible("textarea"), "composer visible after closing the effort menu");
        const input = visible<HTMLTextAreaElement>("textarea")!;
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          input,
          draft,
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        const dispatched = () =>
          requests.some((r) => r.method === "chat.send" || r.method === "chat.steer");
        check(
          input.value === draft && !dispatched(),
          "sending must wait for the selected effort before consuming the draft",
        );
        finishThinkingWrite?.(false);
        holdThinkingWrite = false;
        await wait(
          () =>
            thinking.textContent === low &&
            document
              .querySelector(".chat-toast--error")
              ?.textContent?.includes("Effort save fixture rejected"),
          "failed effort switches back and reports the error",
        );
        check(
          input.value === draft && !dispatched(),
          "rejecting an effort change must leave the unsent draft in place",
        );
        thinking.click();
        await wait(() => visible(".think-fast-menu__fast-btn"), "reopened effort menu");
      }
      visible<HTMLButtonElement>(".think-fast-menu__fast-btn")!.click();
      await wait(
        () => requests.some((r) => r.method === "sessions.patch" && r.params.fastMode === true),
        "Fast saved",
      );
      thinking.click();
    }
    check(
      !!visible('button[title="' + i18n.t("chat.stopGenerating") + '"]'),
      "settings stopped current turn",
    );
    await wait(() => visible("textarea"), "composer available after menus close");
    const input = visible<HTMLTextAreaElement>("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "先聚焦聊天功能",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await new Promise((r) => setTimeout(r, 60));
    check(
      !visible(`[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]`),
      "send and stop actions must not appear together",
    );
    if (!immersive) checkComposerLayout(input);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    // All native sends now pin the selected binding and model. A message for
    // another model must wait for a new turn, even if the old turn allows steering.
    const steerAfterModelChange = steer && backend !== "shoggoth";
    if (steerAfterModelChange)
      await wait(() => requests.some((r) => r.method === "chat.steer"), "native steering request");
    else {
      await new Promise((r) => setTimeout(r, 100));
      check(
        !requests.some((r) => r.method === "chat.send" || r.method === "chat.steer"),
        "queue interrupts original",
      );
      emit({
        state: "final",
        message: { role: "assistant", content: [{ type: "text", text: "当前回复已完成。" }] },
      });
      await wait(() => requests.some((r) => r.method === "chat.send"), "queue sends next turn");
    }
    if (backend === "shoggoth") {
      const sends = requests.filter((r) => r.method === "chat.send");
      const sent = sends[0].params;
      check(
        sends.length === 1 &&
          sent.message === "先聚焦聊天功能" &&
          sent.expectedModel?.model === "next-model" &&
          sent.expectedModel.bindingId === targetBinding,
        "send once on the chosen route",
      );
      if (steer) {
        emit({
          state: "status",
          statusKind: "running",
          runId: sent.idempotencyKey,
          nativeRunId: "next-run",
          steer,
        });
        await wait(
          () => visible('button[title="' + i18n.t("chat.stopGenerating") + '"]'),
          "next turn started",
        );
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
          input,
          "再看一下排队逻辑",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((resolve) => requestAnimationFrame(resolve));
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await wait(
          () => requests.some((r) => r.method === "chat.steer"),
          "steer the matching native turn",
        );
        check(
          requests.filter((r) => r.method === "chat.send").length === 1,
          "guidance must not create a second turn",
        );
      }
    }
    check(!requests.some((r) => r.method === "chat.abort"), "guidance stops original run");
    return {
      runtime,
      backend,
      immersive,
      settingsEnabled: true,
      settingsSaved: true,
      permissionSwitchWithoutDialog: true,
      controlsVisible: true,
      sendHiddenWhileRunning: true,
      enterSends: true,
      behavior: steerAfterModelChange ? "native-steering" : "next-turn-queue",
      abort: false,
    };
  },
});
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <UiProvider>
      <ScrollbarProvider />
      <ChatPage />
    </UiProvider>
  </HashRouter>,
);
if (query.has("preview")) void running();
