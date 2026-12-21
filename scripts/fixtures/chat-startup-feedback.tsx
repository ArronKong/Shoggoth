import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import TurnProcess from "../../app/manage-ui/src/components/TurnTimeline/TurnProcess";
import type { TurnStep } from "../../app/manage-ui/src/lib/turnTimeline";
import type { ChatStartupStage } from "../../app/manage-ui/src/lib/chatRunWait";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage from "../../app/manage-ui/src/pages/ChatPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import ScrollbarProvider from "../../app/manage-ui/src/components/ScrollbarProvider";
import { FALLBACK_BACKEND_DESCRIPTORS } from "../../app/manage-ui/src/lib/backends";
import { writeXHighCache } from "../../app/manage-ui/src/lib/thinkingCapability";
import { createChatReadStateFixture } from "./chat-read-state";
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
    ],
  },
};
const models = ["current-model", "next-model"].map((id) => ({
  id,
  name: id,
  provider: runtime,
  backendId: backend,
  bindingId,
  runtime,
  isDefault: id === "current-model",
  thinkingOptions: ["low", "high"],
  thinkingDefault: "low",
  fast: true,
  reasoning: true,
}));
let selection = {
  sessionKey: key,
  revision: 1,
  bindingId,
  runtime,
  model: "current-model",
  canSwitch: true,
  candidates: [
    {
      bindingId,
      support: { supported: true },
      adjustments: { clearModelOverride: false, permissionMode: "ask" },
    },
  ],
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
let currentRunId = "fixture-run",
  currentRunStatus = "running",
  releaseSend: (() => void) | null = null;
let preparationCalls = 0;
const requests: any[] = [],
  sockets = new Set<FixtureSocket>();
const history: any[] = [
  { role: "user", content: "帮我整理这个项目的进展", timestamp: Date.now() - 10000 },
  { role: "assistant", content: "我正在检查当前的项目进展。", timestamp: Date.now() - 5000 },
];
const checkSessionReturn = runtime === "codex" && innerWidth >= 800;
const otherKey = `agent:${agentId}:33333333-3333-4333-8333-333333333333`;
const otherHistory: any[] = [
  { role: "assistant", content: "另一个话题的记录", timestamp: Date.now() - 8000 },
];
const sessionHistory = (session: string) => (session === otherKey ? otherHistory : history);
const readState = createChatReadStateFixture(Date.now() - 1000);
let sendingKey = key;
if (checkSessionReturn)
  sessions.push({
    ...sessions[0],
    key: otherKey,
    title: "另一个话题",
    updatedAt: Date.now() - 8000,
  });
localStorage.clear();
document.documentElement.dataset.theme = query.get("theme") || "light";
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
      payload: { sessionKey: sendingKey, runId: currentRunId, ...payload },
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
      payload = {
        messages: sessionHistory(frame.params.sessionKey),
        hasMore: false,
        nextCursor: null,
        sourceId: `fixture-${frame.params.sessionKey}`,
      };
    if (frame.method === "chat.operation.get")
      payload = {
        status: "found",
        stateAuthority: "native-service",
        admissionAccepted: true,
        run: { id: currentRunId, status: currentRunStatus },
      };
    if (frame.method === "sessions.patch") {
      Object.assign(sessions[0], frame.params);
      selection = { ...selection, revision: selection.revision + 1 };
      payload = {
        entry: frame.params,
        resolved: { model: frame.params.model || sessions[0].model },
        scope: "session",
      };
    }
    if (frame.method === "chat.steer") payload = { accepted: true };
    if (frame.method === "chat.send") {
      currentRunId = frame.params.idempotencyKey;
      sendingKey = frame.params.sessionKey;
      currentRunStatus = "running";
      sessionHistory(sendingKey).push({
        role: "user",
        content: frame.params.message,
        timestamp: Date.now(),
        idempotencyKey: `${currentRunId}:user`,
      });
      releaseSend = () =>
        this.emit({
          type: "res",
          id: frame.id,
          ok: true,
          payload: { status: "started", runId: currentRunId },
        });
      return;
    }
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
  if (checkSessionReturn && url.pathname === "/__api/chat-read-state")
    return readState(input, init)!;
  if (url.pathname === "/__api/chat/secrets/prepare") {
    preparationCalls++;
    throw Error("disabled chat privacy must not be a send dependency");
  }
  if (url.pathname === "/__api/backends") payload = { backends: FALLBACK_BACKEND_DESCRIPTORS };
  if (url.pathname === "/__api/status")
    payload = {
      backends: FALLBACK_BACKEND_DESCRIPTORS.map((b) => ({
        id: b.id,
        connected: true,
        info: { readyAgentIds: [agentId] },
      })),
    };
  // Real ChatPage also loads group state and MCP request cards. Return their
  // actual empty-list DTOs; a generic {} is not a successful list response.
  if (url.pathname === "/__api/group-chats")
    payload = { groups: [], enabled: true, internalSessions: [] };
  if (
    ["/__api/connectors/mcp/requests", "/__api/connectors/mcp/watch-connect"].includes(url.pathname)
  )
    payload = { items: [] };
  if (url.pathname === "/__api/chat/capabilities") payload = caps;
  if (url.pathname === "/__api/models") payload = { models, catalogRevision: "a".repeat(64) };
  if (url.pathname === "/__api/chat/cache-scope")
    payload = { backendId: backend, cacheScope: `startup-${runtime}-${immersive}` };
  if (url.pathname === "/__api/chat/slash") payload = { supported: false, commands: [] };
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
      selection = { ...selection, model: body.model, revision: selection.revision + 1 };
      sessions[0].model = body.model;
      payload = selection;
    } else
      payload = {
        selection,
        models,
        runtimes: [{ runtime, bindingId, name: runtime, available: true, capabilities: caps }],
        capabilities: caps,
      };
  }
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
const wait = async (predicate: () => unknown, label: string) => {
  const end = Date.now() + 7000;
  while (!predicate()) {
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

const tick = () => new Promise((r) => setTimeout(r, 60));
const waitNode = () => visible<HTMLElement>('[data-testid="chat-run-wait"]');
const loadingSelector =
  (immersive ? '[data-testid="immersive-chat"]' : ".chat-thread") +
  ` [data-live-activity-bubble="waiting"] [role="status"][aria-label="${i18n.t("chat.liveStatus.running")}"]`;
const maintenanceScope = immersive ? '[data-testid="immersive-chat"]' : ".chat-thread";
const maintenanceLoadingSelector = `${maintenanceScope} [data-live-activity-bubble="activity"] [role="status"][aria-label="${i18n.t("chat.liveStatus.running")}"]`;
const checkLoadingBubble = (maintenance = false) => {
  const selector = maintenance ? maintenanceLoadingSelector : loadingSelector;
  const loader = visible<HTMLElement>(selector);
  check(!!loader, "pending reply must show its loading bubble");
  check(
    document.querySelectorAll(selector).length === 1,
    "only one reply loading animation is shown",
  );
  check(
    loader!.querySelectorAll("circle").length === 2,
    "reply uses the existing two-ball animation",
  );
  check(
    loader!.getAttribute("aria-label") === i18n.t("chat.liveStatus.running"),
    "loading animation announces its status",
  );
  check(
    loader!.getAnimations({ subtree: true }).some((animation) => animation.playState === "running"),
    "reply loading animation is running",
  );
};
const stage = async (value: string, statusKind = "starting") => {
  const waitingLoader = document.querySelector(loadingSelector);
  emit({ state: "status", statusKind, stage: value });
  await tick();
  const maintenance = value === "reconnecting" || value === "compacting";
  if (maintenance) {
    await wait(
      () => waitNode()?.dataset.stage === value,
      "maintenance progress appears in live activity",
    );
    check(
      waitNode()!.textContent?.includes(i18n.t(`chat.runWait.${value}`)),
      "maintenance uses its translated status",
    );
    check(
      !!waitNode()!.closest('[data-live-activity-bubble="activity"]'),
      "maintenance belongs to the existing live activity bubble",
    );
    check(
      waitNode()!.closest("[data-chat-activity-preview] li"),
      "maintenance is a row of the real activity timeline",
    );
    check(
      document.querySelectorAll(`${maintenanceScope} [data-testid="chat-run-wait"]`).length === 1,
      "one live maintenance status is visible",
    );
  } else {
    check(
      !document.querySelector(`${maintenanceScope} [data-testid="chat-run-wait"]`),
      `${value} stays out of the waiting bubble`,
    );
    if (waitingLoader)
      check(
        document.querySelector(loadingSelector) === waitingLoader,
        `${value} keeps the same loader`,
      );
  }
  checkLoadingBubble(maintenance);
  const bounds = visible<HTMLElement>(
    maintenance ? maintenanceLoadingSelector : loadingSelector,
  )!.getBoundingClientRect();
  check(bounds.left >= 0 && bounds.right <= innerWidth + 1, "the loader fits the viewport");
  if (!immersive) {
    const thread = document.querySelector<HTMLElement>(".chat-thread")!;
    const style = getComputedStyle(thread);
    const visibleBottom =
      thread.getBoundingClientRect().bottom -
      parseFloat(style.getPropertyValue("--chat-fade-bottom")) -
      parseFloat(style.getPropertyValue("--chat-fade"));
    check(bounds.bottom <= visibleBottom + 1, "the loader is visible above the composer fade");
  }
};
const send = async (
  byButton = false,
  message = `继续检查项目进展 ${requests.filter((r) => r.method === "chat.send").length + 1}`,
) => {
  await wait(() => {
    const input = visible<HTMLTextAreaElement>("textarea");
    return input && !input.disabled && sockets.size;
  }, "composer ready");
  await tick();
  const input = visible<HTMLTextAreaElement>("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
    input,
    message,
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await tick();
  // A visible composer can precede the asynchronous Agent/status readiness.
  // Dispatch Enter only when the same send gate presented to a user is ready.
  const sendButton = () =>
    visible<HTMLButtonElement>(
      `[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]`,
    );
  await wait(() => {
    const button = sendButton();
    return button && !button.disabled;
  }, "send control ready");
  const count = requests.filter((r) => r.method === "chat.send").length;
  if (byButton) sendButton()!.click();
  else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  await wait(() => requests.filter((r) => r.method === "chat.send").length > count, "actual send");
  await wait(() => visible(loadingSelector), "immediate loader before receipt");
  check(
    !document.querySelector(".chat-queue__chip"),
    "idle send shows a queue chip before receipt",
  );
  check(preparationCalls === 0, "chat called the disabled privacy endpoint");
  check(
    requests.filter((r) => r.method === "chat.send").length === count + 1,
    "the message must be sent exactly once",
  );
  check(
    !document.querySelector("[data-chat-process]") && !waitNode(),
    "startup only shows the reply loader",
  );
  checkLoadingBubble();
  check(!!releaseSend, "request must still await acceptance");
  releaseSend!();
  releaseSend = null;
  emit({ state: "accepted", backendId: backend, agentId });
  await tick();
};
const finish = async (state = "final", text = "这次检查已完成。") => {
  currentRunStatus = state === "final" ? "completed" : state === "aborted" ? "canceled" : "failed";
  if (state === "final")
    sessionHistory(sendingKey).push({ role: "assistant", content: text, timestamp: Date.now() });
  emit({
    state,
    message:
      state === "final" ? { role: "assistant", content: [{ type: "text", text }] } : undefined,
    errorMessage: state === "error" ? "Fixture failure" : undefined,
  });
  await wait(
    () => !document.querySelector(loadingSelector) && !waitNode(),
    "terminal clears waiting",
  );
  await tick();
  check(!document.querySelector(loadingSelector), "terminal removes the reply loading animation");
  check(!document.querySelector(".chat-thread .chat-cursor"), "terminal removes the reply cursor");
};
async function checkCompletedReplyScroll(onStage?: (name: string) => Promise<void>) {
  const thread = document.querySelector<HTMLElement>(".chat-thread")!;
  const bottomGap = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop;
  const opening = "我会对照两个岗位的日常工作、交付内容和发展方向。";
  const openingGap = () => {
    const bubble = thread.querySelector("[data-chat-reply-message] > .chat-bubble.chat-md");
    if (bubble?.textContent?.trim() !== opening) return NaN;
    return (
      bubble.getBoundingClientRect().top -
      document.querySelector(".chat-header")!.getBoundingClientRect().bottom
    );
  };
  const addReport = async (id: string, text: string) => {
    history.push({
      id,
      role: "assistant",
      timestamp: Date.now(),
      content: text,
      shoggoth: {
        backgroundTaskReport: { taskId: id, title: "岗位研究", status: "completed", generation: 1 },
      },
    });
    sockets.forEach((socket) => {
      socket.emit({
        type: "event",
        event: "background.tasks.changed",
        payload: { sessionKey: key },
      });
    });
    const lastLine = text.slice(text.lastIndexOf("\n") + 1);
    await wait(
      () => thread.textContent?.includes(lastLine),
      "background report rendered from refreshed history",
    );
    await tick();
  };

  await send(true, "设计工程师和产品设计师平时分别做什么？");
  const interim = {
    role: "assistant",
    timestamp: Date.now(),
    content: [{ type: "text", text: opening }],
  };
  history.push(interim);
  emit({ state: "interim", message: interim });
  await wait(() => openingGap() > 24 && bottomGap() < 2, "opening is below the reading limit");
  const answer =
    "**设计工程师**会把交互原型做成可运行的组件，验证键盘、触控和动画在实际产品中的表现。\n\n**产品设计师**会明确用户问题，梳理流程和例外状态，并和工程师一起验收上线体验。";
  // Both frames arrive before React commits the longer body.
  emit({
    state: "delta",
    replyPhase: "final_answer",
    message: { role: "assistant", content: answer },
  });
  await finish("final", answer);
  await wait(
    () => thread.textContent?.includes("验收上线体验。") && openingGap() > 24 && bottomGap() < 2,
    "completed answer remains above the composer before the reading limit",
  );
  await onStage?.("completed-reply");

  const findings = [
    "1. **确定问题**　产品设计师通过访谈，找出用户在哪一步放弃搜索。",
    "2. **选择方案**　两人一起试用原型，比较直接搜索和先选分类两种流程。",
    "3. **实现组件**　设计工程师把选定方案做成组件，接入真实数据。",
    "4. **键盘操作**　用方向键切换结果，Enter 确认，Esc 返回输入框。",
    "5. **异常状态**　两人逐项验收加载、无结果、断网和重试时的反馈。",
    "6. **小屏适配**　在触屏上检查弹层高度、手势和长标题换行。",
    "7. **上线验收**　产品设计师看搜索完成率，设计工程师核对响应速度。",
    "8. **沉淀规范**　把验证过的交互、组件用法和测试写入设计系统。",
  ];
  await addReport(
    "report-1",
    ["**后台研究结果**", ...findings, "岗位比较已整理完成。"].join("\n\n"),
  );
  await wait(
    () => Math.abs(openingGap() - 24) <= 1 && bottomGap() > 0,
    "late report follows up to the first bubble's 24px limit",
  );
  await onStage?.("background-report");
  const atLimit = thread.scrollTop;
  await addReport("report-2", "补充资料已整理完成。");
  check(
    Math.abs(thread.scrollTop - atLimit) <= 1 && Math.abs(openingGap() - 24) <= 1,
    "another report preserves the first bubble at the reading limit",
  );
  thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
  thread.scrollTop -= 120;
  await tick();
  const readingTop = thread.scrollTop;
  await addReport("report-3", "最后一份岗位说明已送达。");
  check(
    Math.abs(thread.scrollTop - readingTop) <= 1,
    "late reports preserve manual reading position",
  );

  await send(true, "怎么验收搜索框的键盘操作？");
  emit({ state: "delta", message: { role: "assistant", content: "可以从输入焦点开始检查。" } });
  await wait(
    () => thread.textContent?.includes("可以从输入焦点开始检查。") && bottomGap() < 2,
    "next turn follows again",
  );
  thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -16, bubbles: true }));
  thread.scrollTop -= 16;
  await tick();
  const beforeFinal = thread.scrollTop;
  await finish("final", "按方向键切换结果，按 Enter 选中当前项，再用 Esc 检查焦点是否回到输入框。");
  check(
    Math.abs(thread.scrollTop - beforeFinal) <= 1,
    "finishing preserves even a small intentional upward scroll",
  );
  thread.scrollTop = thread.scrollHeight;
  await tick();
  await addReport("report-4", "键盘操作示例已补齐。");
  check(bottomGap() < 2, "returning to the bottom resumes following new reports");

  await send(true, "请用一句话总结验收标准。");
  const settledAnswer = "全程用键盘完成搜索、选择和退出，焦点始终可见。";
  emit({ state: "delta", message: { role: "assistant", content: settledAnswer } });
  await wait(
    () => thread.textContent?.includes(settledAnswer) && bottomGap() < 2,
    "entire reply is already visible",
  );
  const settledTop = thread.scrollTop;
  await finish("final", settledAnswer);
  check(
    Math.abs(thread.scrollTop - settledTop) <= 4,
    "an already visible reply stays in place when finalized",
  );
}
const preview = async () => {
  await send();
  if (!query.has("all-stages")) await stage("restoring");
};
Object.assign(window, {
  startupFeedbackFixture: {
    runtime,
    backend,
    immersive,
    requests,
    preview,
    checkCompletedReplyScroll,
  },
  runStartupFeedbackFixture: async () => {
    await send(true);
    for (const value of [
      "context",
      "capabilities",
      "compacting",
      "reconnecting",
      "compacting",
      "connecting",
      "restoring",
      "opening",
    ])
      await stage(value);
    check(
      !document
        .querySelector(".chat-header .chat-status__label")
        ?.textContent?.includes(i18n.t("chat.liveStatus.queued")),
      "context maintenance must not claim a queue",
    );
    await stage("waiting", "running");
    emit({ state: "delta", message: { role: "assistant", content: [{ type: "text", text: "" }] } });
    await tick();
    checkLoadingBubble();
    emit({ state: "thinking", thinking: "   " });
    await tick();
    emit({ state: "plan", plan: [] });
    await tick();
    emit({ state: "status", statusKind: "running", stage: "waiting" });
    await tick();
    check(
      !document.querySelector("[data-chat-activity-preview]"),
      "empty thinking and plan do not create activity",
    );
    checkLoadingBubble();
    if (runtime === "antigravity" && !immersive) {
      await new Promise((resolve) => setTimeout(resolve, 3_200));
      checkLoadingBubble();
    }
    const thread = document.querySelector<HTMLElement>(
      immersive ? '[data-testid="immersive-chat"] [data-chat-media-viewport]' : ".chat-thread",
    )!;
    const bottomGap = () => thread.scrollHeight - thread.clientHeight - thread.scrollTop;
    const firstReply = () =>
      thread.querySelector(
        immersive
          ? "[data-chat-reply-bubble]"
          : "[data-chat-reply-message] > :is(.chat-bubble.chat-md, .chat-bubble.is-streaming:has(> .chat-md))",
      );
    const replyTopGap = () =>
      (firstReply()?.getBoundingClientRect().top ?? NaN) -
      (immersive
        ? thread.getBoundingClientRect().top
        : document.querySelector(".chat-header")!.getBoundingClientRect().bottom);
    const streamText = (text: string) =>
      emit({ state: "delta", message: { role: "assistant", content: [{ type: "text", text }] } });
    check(
      !thread.querySelector("[data-chat-stream-spacer]"),
      "sending leaves no reserved reply space",
    );
    const openingText = "正在查看相关文件。";
    streamText(openingText);
    await wait(
      () => !document.querySelector(loadingSelector) && !waitNode() && bottomGap() < 2,
      "first text replaces waiting at the bottom",
    );
    check(!document.querySelector(loadingSelector), "first text replaces the loading animation");
    if (!immersive) {
      check(
        document.querySelectorAll(".chat-thread .chat-cursor").length === 1,
        "streaming text has one output cursor",
      );
      if (thread.scrollTop > 1) {
        const composer = document.querySelector(".chat-composer")!;
        const footer = firstReply()!.closest(".chat-group")!.querySelector(".chat-group__footer")!;
        const composerGap =
          composer.getBoundingClientRect().top - footer.getBoundingClientRect().bottom;
        check(
          Math.abs(composerGap - 40) <= 1,
          "the message footer sits 40px above the composer at the bottom",
        );
      }
    }
    const splitReply = !immersive && backend === "openclaw";
    if (splitReply) {
      emit({
        state: "interim",
        message: { role: "assistant", content: [{ type: "text", text: openingText }] },
      });
      await wait(
        () => !!document.querySelector(loadingSelector),
        "first reply bubble settles while waiting for the next",
      );
    }
    const longReply =
      (splitReply ? "以下是本次项目记录。" : openingText) +
      "\n\n" +
      "继续检查项目相关文件。\n\n".repeat(48) +
      "已经读取项目记录。";
    streamText(longReply);
    await wait(
      () =>
        thread.textContent?.includes("已经读取项目记录。") &&
        bottomGap() > 80 &&
        Math.abs(replyTopGap() - 24) <= 1,
      "long reply stops with its first bubble 24px below the top",
    );
    if (splitReply)
      check(
        firstReply()?.textContent?.trim() === openingText,
        "a second reply bubble keeps the first one's position",
      );
    const stoppedAt = thread.scrollTop;
    streamText(longReply + "\n\n准备核对结论。");
    await wait(
      () => thread.textContent?.includes("准备核对结论。"),
      "another paragraph arrives after the stop",
    );
    check(Math.abs(thread.scrollTop - stoppedAt) <= 1, "reply growth no longer moves the viewport");
    thread.dispatchEvent(new WheelEvent("wheel", { deltaY: -140, bubbles: true }));
    thread.scrollTop -= Math.min(140, thread.scrollTop);
    await tick();
    const readingTop = thread.scrollTop;
    check(bottomGap() >= 80, "the reader moved away from the bottom");
    streamText(longReply + "\n\n继续核对项目状态。");
    await wait(
      () => thread.textContent?.includes("继续核对项目状态。"),
      "more reply text arrives after manual scroll",
    );
    check(
      Math.abs(thread.scrollTop - readingTop) <= 1,
      "output preserves the user's reading position",
    );
    emit({ state: "status", statusKind: "running", stage: "waiting" });
    await tick();
    check(
      !waitNode() && !document.querySelector(loadingSelector),
      "late running cannot revive the loader",
    );
    if (checkSessionReturn) {
      const select = async (target: string, expected: string) => {
        const picker = immersive ? '[data-testid="immersive-chat"]' : ".session-menu";
        document
          .querySelector<HTMLButtonElement>(
            immersive ? picker + ' button[class*="identity"]' : ".chat-session-select",
          )!
          .click();
        const button = () =>
          document.querySelector<HTMLButtonElement>(`${picker} button[title="${target}"]`);
        await wait(button, "session in picker");
        button()!.click();
        await wait(() => thread.textContent?.includes(expected), "selected session content");
        await tick();
      };
      const atOpening = () => bottomGap() > 80 && Math.abs(replyTopGap() - 24) <= 1;
      thread.scrollTop = thread.scrollHeight;
      await tick();
      const finalText = longReply + "\n\n继续核对项目状态。\n\n核对完成。";
      streamText(finalText);
      await wait(
        () => thread.textContent?.includes("核对完成。") && atOpening(),
        "returning to bottom restores the reply limit",
      );
      await select(otherKey, "另一个话题的记录");
      await select(key, "核对完成。");
      await wait(atOpening, "restore the live reply after switching sessions");
      await select(otherKey, "另一个话题的记录");
      await finish("final", finalText);
      await send(true, "确认另一个话题");
      await finish("final", "收到。");
      await select(key, "核对完成。");
      await wait(
        atOpening,
        "restore a reply completed offscreen after sending in a different session",
      );
      await tick();
      check(atOpening(), "the unread landing and canonical history respect the reply limit");
      await select(otherKey, "收到。");
      history.push(
        { role: "user", id: "remote-user", content: "另一台设备发来的问题", timestamp: Date.now() },
        { role: "assistant", id: "remote-reply", content: "另一轮回复。", timestamp: Date.now() },
      );
      await select(key, "另一轮回复。");
      check(!firstReply(), "a different user turn does not inherit the previous reply limit");
    } else await finish();
    const activity = () => visible("[data-chat-activity-preview]");
    await send();
    await stage("context");
    await stage("waiting", "running");
    emit({ state: "thinking", thinking: "Checking the project structure." });
    await wait(
      () => activity() && !document.querySelector(loadingSelector),
      "first thinking expands the waiting bubble",
    );
    await finish();
    await send();
    const sendsBeforeQueue = requests.filter((r) => r.method === "chat.send").length;
    emit({
      state: "status",
      statusKind: "queued",
      reason: "RUNTIME_ACCOUNT_ACTIVE_LIMIT",
      queuedAt: Date.now(),
    });
    await wait(() => waitNode()?.dataset.kind === "queued", "account capacity wait is visible");
    await tick();
    check(
      waitNode()?.textContent?.includes(i18n.t("chat.runWait.account")),
      "account capacity has a specific translated explanation",
    );
    check(
      !document.querySelector('[data-testid="chat-queue-status"]'),
      "queued status must not leave an empty message row",
    );
    for (const label of [i18n.t("chat.liveStatus.queued"), i18n.t("chat.runWait.queued")]) {
      check(!document.body.innerText.includes(label), "chat must not show a queued status");
      check(
        !Array.from(document.querySelectorAll<HTMLElement>("[title],[aria-label]")).some(
          (node) => node.title.includes(label) || node.getAttribute("aria-label")?.includes(label),
        ),
        "queued status must not remain in tooltips or accessible labels",
      );
    }
    check(
      requests.filter((r) => r.method === "chat.send").length === sendsBeforeQueue,
      "account wait does not resend the message",
    );
    const stopWhileQueued = visible<HTMLButtonElement>(
      'button[title="' + i18n.t("chat.stopGenerating") + '"]',
    );
    check(stopWhileQueued && !stopWhileQueued.disabled, "a queued run remains stoppable");
    checkLoadingBubble(true);
    emit({ state: "status", statusKind: "retrying", reason: "RUNTIME_RATE_LIMITED" });
    await wait(() => waitNode()?.dataset.kind === "retrying", "retry shown");
    checkLoadingBubble();
    await stage("compacting");
    await stage("waiting", "running");
    sockets.forEach((s) => {
      s.emit({
        type: "event",
        event: "session.tool",
        payload: {
          sessionKey: key,
          runId: currentRunId,
          data: {
            toolCallId: "fixture-tool",
            name: "read_file",
            phase: "start",
            args: { path: "README.md" },
          },
        },
      });
    });
    await wait(
      () => activity() && !document.querySelector(loadingSelector),
      "tool activity replaces waiting",
    );
    emit({ state: "status", statusKind: "running", stage: "waiting" });
    await tick();
    check(
      activity() && !waitNode() && !document.querySelector(loadingSelector),
      "late status cannot hide the activity bubble",
    );
    await finish();
    for (const kind of ["approval", "clarify"]) {
      await send();
      emit({
        state: "prompt",
        prompt: {
          kind,
          requestId: `fixture-${kind}`,
          question: "继续检查吗？",
          choices: ["once", "deny"],
        },
      });
      await wait(() => document.querySelector(".chat-prompt"), "blocking prompt appears");
      check(
        !document.querySelector(loadingSelector),
        "blocking prompt replaces the loading animation",
      );
      await finish("aborted");
    }
    await send();
    emit({
      state: "status",
      statusKind: "queued",
      reason: "CHAT_SESSION_BUSY",
      queuedAt: Date.now(),
    });
    await wait(() => !waitNode(), "queue remains hidden before stopping");
    await wait(
      () => visible('button[title="' + i18n.t("chat.stopGenerating") + '"]'),
      "stop ready",
    );
    visible<HTMLButtonElement>('button[title="' + i18n.t("chat.stopGenerating") + '"]')!.click();
    await wait(() => requests.some((r) => r.method === "chat.abort"), "stop request");
    await finish("aborted");
    await send();
    await finish("error");
    if (runtime === "codex" && !immersive && innerWidth >= 900) await checkCompletedReplyScroll();
    return {
      runtime,
      immersive,
      lang: i18n.language,
      width: innerWidth,
      immediate: true,
      replyLoadingBubble: true,
      activityReplacesLoader: true,
      firstReplyTopGap: 24,
      splitReply,
      manualScrollPreserved: true,
      sessionReturn: checkSessionReturn,
      stages: true,
      emptyEvents: true,
      firstOutput: true,
      lateStatus: true,
      accountWaitVisible: true,
      sessionQueueHidden: true,
      retry: true,
      blockingPrompts: true,
      stopQueued: true,
      error: true,
    };
  },
});
// Preview-only comparison: reuse the real activity renderer without inventing
// completed phases in the product's live event stream.
function AllStartupStages() {
  const [target, setTarget] = useState<Element | null>(null);
  useEffect(() => {
    const locate = () => {
      const bubble = document.querySelector(".chat-thread .chat-bubble.is-streaming");
      if (bubble) setTarget(bubble.closest(".chat-group__stack"));
    };
    const observer = new MutationObserver(locate);
    observer.observe(document.getElementById("root")!, { childList: true, subtree: true });
    locate();
    return () => observer.disconnect();
  }, []);
  const stages: ChatStartupStage[] = ["preparing", "connecting", "restoring", "opening", "waiting"];
  const steps: TurnStep[] = stages.map((value, index) => ({
    id: `preview:${value}`,
    kind: "status",
    status: index === 4 ? "running" : "ok",
    startTs: 0,
    statusKind: "starting",
    startupWait: { kind: "starting", stage: value, reason: null, since: Date.now() },
  }));
  if (!target) return null;
  return createPortal(
    <div className="startup-stage-comparison" data-preview-stages>
      <style>{`
      .startup-stage-comparison { width: 100%; }
      .startup-stage-comparison__note { margin: 0 0 12px; color: var(--ui-text-2); font-size: 12px; line-height: 1.7; }
      .startup-stage-comparison [data-testid="chat-run-wait"] > [aria-hidden="true"] { display: none; }
    `}</style>
      <p className="startup-stage-comparison__note">
        全部启动阶段 · 文案预览
        <br />
        “接上之前的对话”和“开始这次对话”分别对应继续旧会话、新建会话，实际运行按情况出现。
      </p>
      <TurnProcess steps={steps} live defaultOpen />
    </div>,
    target,
  );
}
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <UiProvider>
      <ScrollbarProvider />
      <ChatPage />
      {query.has("all-stages") && <AllStartupStages />}
    </UiProvider>
  </HashRouter>,
);
if (query.has("preview")) void preview();
