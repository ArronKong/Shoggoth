import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage from "../../app/manage-ui/src/pages/ChatPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import ScrollbarProvider from "../../app/manage-ui/src/components/ScrollbarProvider";
import i18n from "../../app/manage-ui/src/i18n";
import {
  chatRecoveryCode,
  chatRecoveryCopy,
} from "../../app/manage-ui/src/components/ChatRecoveryActions";
import type { RuntimeContextUsage } from "../../app/manage-ui/src/types";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

// Real ChatPage, isolated API/WS data. No commands, providers or user stores.
const state = window as any;
const options = new URLSearchParams(location.search);
const backend = options.get("backend") || "openclaw";
const language = options.get("language") || "zh-CN";
const runtime = options.get("runtime") || "codex";
const proactive = options.get("scenario") === "proactive";
const meterScenario = options.get("scenario") === "context-meter";
const pagedRecovery =
  options.get("scenario") === "error-recovery" && options.get("code") === "CONTEXT_INPUT_TOO_LARGE";
const liveCleanup = options.get("testCase") === "CODEX_RUNTIME_CLEANUP_INCOMPLETE";
const meterCase = options.get("meterCase");
const liveMeter = meterCase === "live" || meterCase === "live-cold";
const nextMeterRun = "meter-next-turn";
const heartbeatId = `notice-${"1".repeat(64)}`,
  reviewId = `notice-${"2".repeat(64)}`;
const agentId = backend === "openclaw" ? "main" : `${backend}-activity`;
const sessionKey = proactive ? "da0087b1-1407-4806-bf91-fde0580a007f" : "main";
const key = `agent:${agentId}:${sessionKey}`;
const now = Date.now();
const sessions: Array<{
  key: string;
  agentId: string;
  agentName: string;
  backendId: string;
  updatedAt: number;
  contextUsage?: RuntimeContextUsage;
}> = [{ key, agentId, agentName: `${backend} · ${runtime}`, backendId: backend, updatedAt: now }];
const intro = {
  id: "activity-user",
  role: "user",
  content: language === "en" ? "Check Agents and scheduled tasks." : "核对助理与定时任务。",
  timestamp: now - 1000,
};
let history: any[] =
  options.get("scenario") === "openclaw-long"
    ? openClawLongToolHistory()
    : options.get("scenario") === "error-recovery"
      ? recoveryHistory()
      : options.get("scenario") === "failed-turn"
        ? failedTurnHistory()
        : options.get("scenario") === "native-progress-cold"
          ? nativeProgressHistory()
          : options.get("scenario") === "native-long"
            ? nativeLongToolHistory()
            : options.get("scenario") === "nested"
              ? nestedToolHistory()
              : proactive
                ? [
                    intro,
                    ...[heartbeatId, reviewId].map((id, index) => ({
                      id: `proactive-${id}`,
                      role: "assistant",
                      content: [
                        {
                          type: "text",
                          text:
                            index === 0 ? "Scheduled heartbeat report" : "Daily Spark Notes report",
                        },
                      ],
                      timestamp: now + index,
                      shoggoth: {
                        proactiveNotice: { id, kind: index === 0 ? "heartbeat" : "inspiration" },
                      },
                    })),
                  ]
                : [intro];
const zh = language === "zh-CN";
const contextUsage = {
  runtimeSessionId: "fixture-thread",
  usedTokens: liveMeter ? 50_000 : 403750,
  contextWindow: 475000,
  quality: runtime === "pi" ? "estimated" : "exact",
  source: "runtime_event",
  observedAt: now,
} satisfies RuntimeContextUsage;
const meterWindow =
  backend === "openclaw" ? 128000 : backend === "hermes" ? 200000 : contextUsage.contextWindow;
const gatewayUsed = backend === "openclaw" ? 76800 : 150000;
const meterPermission =
  backend === "hermes"
    ? { id: "inherit", label: "Inherit" }
    : backend === "openclaw"
      ? { id: "workspace", label: "Workspace" }
      : { id: "auto-review", label: "Approve for me" };
const meterCaps = {
  attachments: {},
  slash: true,
  permissions: {
    scope: "session",
    apply: "next-turn",
    defaultMode: meterPermission.id,
    options: [meterPermission],
  },
};
let snapshotReads = 0;
let meterOperation: { id: string; runId: string } | undefined;
let liveMeterOperationId: string | undefined;
const otherMeterKey = `agent:${agentId}:other-meter`;
const unmeasuredAgent = `${agentId}-unmeasured`;
const unmeasuredMeterKey = `agent:${unmeasuredAgent}:main`;
let releaseSnapshot: (() => void) | undefined;
if (meterScenario) {
  Object.assign(sessions[0], {
    agentName: backend === "shoggoth" ? (runtime === "pi" ? "Pi" : "Codex") : backend,
    label: "上下文预览",
    ...(backend === "shoggoth"
      ? {
          runtime,
          contextUsage,
          productContext: {
            automatic: "enabled",
            measurement: "live",
            budget: { tokens: 475000, source: "runtime", triggerTokens: 380000 },
          },
        }
      : { totalTokens: gatewayUsed, contextTokens: meterWindow, totalTokensFresh: true }),
  });
  history = [
    { ...intro, content: "看看当前会话的上下文。", timestamp: now - 60_000 },
    {
      role: "assistant",
      id: "meter-answer",
      content: "这个示例可以在输入框里查看上下文明细。",
      timestamp: now - 15_000,
      ...(backend === "shoggoth"
        ? {
            shoggoth: { nativeUiVersion: 1, runId: "meter-turn" },
            responseMetadata: {
              context: {
                usedTokens: contextUsage.usedTokens,
                windowTokens: meterWindow,
                quality: contextUsage.quality,
              },
            },
          }
        : {}),
    },
  ];
  if (meterCase === "switch") {
    sessions.push({
      ...sessions[0],
      key: otherMeterKey,
      updatedAt: now - 10000,
      contextUsage: {
        ...contextUsage,
        runtimeSessionId: "other-fixture-thread",
        usedTokens: 142500,
      },
    });
    sessions.push({
      key: unmeasuredMeterKey,
      agentId: unmeasuredAgent,
      agentName: "Unmeasured Agent",
      backendId: backend,
      updatedAt: now - 20000,
    });
  }
}
const text = {
  directory: zh ? "查看助理列表" : "View the Agent directory",
  command: zh ? "核对聊天回归" : "Check chat regressions",
  read: zh ? "读取文件 · report.md" : "Read file · report.md",
  cron: zh ? "查看定时任务" : "View scheduled tasks",
  failed: zh ? "运行 Python 脚本" : "Run Python script",
  empty: zh ? "读取技能说明" : "Read Skill instructions",
  xSemantic: zh
    ? "搜索 X 相关讨论 · AI discussions"
    : "Search related X discussions · AI discussions",
  xKeyword: zh ? "搜索 X 关键词 · AI filter:links" : "Search X keywords · AI filter:links",
  xThread: zh ? "读取 X 讨论串 · 1234567890123456789" : "Read X thread · 1234567890123456789",
};
const xCalls = [
  ["xSemantic", { operation: "x_semantic_search", query: "AI discussions" }],
  ["xKeyword", { operation: "x_keyword_search", query: "AI filter:links" }],
  ["xThread", { operation: "x_thread_fetch", post_id: "1234567890123456789" }],
] as const;
localStorage.clear();
localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(sessions));
localStorage.setItem("shoggoth.chat.lastActive.v1", key);
localStorage.setItem("shoggoth.chat.immersive.v1", options.get("immersive") === "1" ? "1" : "0");
void i18n.changeLanguage(language);
document.documentElement.setAttribute("data-theme", options.get("theme") || "light");
state.requests = [];
let restartCalls = 0;
let finishRestart: (() => void) | undefined;
if (
  options.get("code") === "CODEX_RUNTIME_CLEANUP_INCOMPLETE" &&
  options.get("testCase") !== "cleanup-web"
) {
  state.openclawDesktop = {
    getComputerState: async () => ({ ok: true, value: {} }),
    async reloadComputerPermissions() {
      restartCalls++;
      if (restartCalls === 1)
        return { ok: false, error: { code: "COMPUTER_PERMISSION_RELOAD_BUSY" } };
      await new Promise<void>((resolve) => {
        finishRestart = resolve;
      });
      return { ok: true, value: {} };
    },
  };
}
const ready = {
  type: "event",
  event: "gateway.ready",
  payload: {
    protocol: 4,
    server: { version: "2026.8.1" },
    features: { methods: [], events: [], capabilities: [] },
    auth: { role: "operator", scopes: ["operator.read", "operator.write"] },
    policy: { maxPayload: 1048576, maxBufferedBytes: 1048576 },
  },
};
class FixtureSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  constructor() {
    state.socket = this;
    setTimeout(() => {
      this.onopen?.();
      this.emit(ready);
    }, 0);
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  send(data: string) {
    const request = JSON.parse(data);
    state.requests.push(request);
    const settled =
      request.method === "chat.operation.get" &&
      request.params.idempotencyKey === meterOperation?.id
        ? meterOperation
        : null;
    const payload = settled
      ? {
          status: "found",
          stateAuthority: "native-service",
          run: { id: settled.runId, status: "completed" },
        }
      : request.method === "sessions.list"
        ? { sessions, hasMore: false }
        : request.method === "agents.list"
          ? {
              agents: [
                ...new Map(
                  sessions.map((row) => [
                    row.agentId,
                    { id: row.agentId, name: row.agentName, backendId: row.backendId },
                  ]),
                ).values(),
              ],
            }
          : request.method === "chat.history" && pagedRecovery
            ? recoveryPage(request.params.cursor)
            : request.method === "chat.history"
              ? {
                  messages:
                    request.params.sessionKey === otherMeterKey
                      ? [
                          {
                            ...history[1],
                            content: "Second meter session",
                            shoggoth: { nativeUiVersion: 1, runId: "other-meter-turn" },
                          },
                        ]
                      : request.params.sessionKey === unmeasuredMeterKey
                        ? [{ ...intro, content: "Chat without context measurements" }]
                        : history,
                  hasMore: false,
                  nextCursor: null,
                  sourceId: `fixture:${request.params.sessionKey}`,
                }
              : {};
    setTimeout(() => this.emit({ type: "res", id: request.id, ok: true, payload }), 0);
  }
  close() {
    this.readyState = 3;
  }
}
state.WebSocket = FixtureSocket;
state.fetch = async (url: unknown, init?: RequestInit) => {
  const path = String(url);
  if (meterScenario) {
    const u = new URL(path, location.href);
    if (u.pathname.endsWith("/context")) {
      const session = u.searchParams.get("sessionKey"),
        runId = u.searchParams.get("runId");
      const other = meterCase === "switch" && session === otherMeterKey;
      const next = liveMeter && runId === nextMeterRun;
      check(
        !init?.method &&
          (other
            ? runId === "other-meter-turn"
            : session === key && (runId === "meter-turn" || next)) &&
          u.searchParams.get("backend") === backend &&
          backend === "shoggoth",
        "read only the matching session and turn",
      );
      snapshotReads++;
      if ((meterCase === "switch" && !other) || next)
        await new Promise<void>((resolve) => {
          releaseSnapshot = resolve;
        });
      return Response.json({
        runId,
        snapshotId:
          other || meterCase === "missing" ? null : "ctx-" + (next ? "b" : "a").repeat(64),
        composition:
          other || meterCase === "missing"
            ? null
            : {
                historyDelivered: false,
                toolExposure: runtime === "pi" ? "resident" : "all",
                toolCount: 48,
                rulesTokens: 8550,
                definitionTokens: 3400,
                toolTokens: 21600,
                memoryTokens: 6720,
                skillTokens: 2980,
                historyTokens: 0,
                messageTokens: next ? 1280 : 640,
              },
      });
    }
    if (u.pathname === "/__api/status")
      return Response.json({
        backends: [{ id: backend, connected: true, info: { readyAgentIds: [agentId] } }],
      });
    if (u.pathname.endsWith("/runtime-models"))
      return Response.json({
        selection: {
          sessionKey: key,
          bindingId: "fixture",
          runtime,
          model: runtime === "codex" ? "gpt-5.4" : "fixture-model",
          canSwitch: false,
          candidates: [],
        },
        models: [],
        runtimes: [],
        capabilities: meterCaps,
      });
    if (u.pathname === "/__api/chat/capabilities") return Response.json(meterCaps);
    if (u.pathname === "/__api/chat/secrets/prepare")
      return Response.json({
        text: JSON.parse(String(init?.body)).text,
        references: [],
        version: 1,
      });
  }
  if (path === "/__api/proactive") {
    const request = JSON.parse(String(init?.body));
    state.proactiveRequests.push(request);
    const id = request.params.id,
      runId = id === heartbeatId ? "heartbeat-run" : "spark-notes-run";
    const activity = {
      runId,
      scheduledAt: now - 3000,
      startedAt: now - 2000,
      finishedAt: now - 500,
      publishedAt: now,
      candidateCount: 1,
      inspiration: id === heartbeatId ? { state: "complete", checked: 31, total: 31 } : null,
      web: null,
      messages: [
        {
          role: "toolResult",
          content: [
            { type: "toolResult", name: "proactive_respond", toolCallId: "receipt", content: "" },
          ],
        },
      ],
    };
    return new Response(JSON.stringify({ activity }), {
      headers: { "Content-Type": "application/json" },
    });
  }
  const payload = path.includes("/__api/status")
    ? { backends: [{ id: backend, connected: true }] }
    : path.includes("/__api/backends")
      ? { backends: [] }
      : path.includes("/__api/group-chats")
        ? { groups: [], enabled: true, internalSessions: [] }
        : path.includes("/__api/connectors/mcp/requests")
          ? { items: [] }
          : path.includes("runtime-models")
            ? {
                selection: {
                  bindingId: "fixture",
                  runtime,
                  model: null,
                  canSwitch: false,
                  candidates: [],
                },
                capabilities: { attachments: {}, slash: false },
                models: [],
                runtimes: [],
              }
            : path.includes("/archive")
              ? { archive: { supported: true, segments: [] } }
              : {};
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
window.addEventListener("error", (event) => {
  state.fixtureError = event.error?.stack || event.message;
});
window.addEventListener("unhandledrejection", (event) => {
  state.fixtureError = String(event.reason);
});
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
const wait = async (fn: () => unknown, label: string) => {
  const deadline = Date.now() + 8000;
  while (!fn()) {
    if (state.fixtureError) throw Error(state.fixtureError);
    if (Date.now() > deadline) throw Error(`Timed out: ${label}`);
    await pause(10);
  }
  await pause();
};
const check = (condition: unknown, message: string) => {
  if (!condition) throw Error(message);
};
const thread = () => document.querySelector<HTMLElement>(".chat-thread")!;
const details = () => document.querySelector<HTMLElement>('[role="dialog"]');
const titles = () =>
  Array.from(details()?.querySelectorAll<HTMLElement>('[data-action="1"]') ?? []).map(
    (element) => element.textContent,
  );
const outcome = (title: string) =>
  Array.from(details()!.querySelectorAll<HTMLElement>('[data-action="1"]'))
    .find((element) => element.textContent === title)
    ?.closest("button")
    ?.querySelector<HTMLElement>("[data-st]")?.dataset.st;
const tool = (id: string, name: string, phase: string, data: object = {}) =>
  state.socket.emit({
    type: "event",
    event: "session.tool",
    payload: {
      sessionKey: key,
      runId: "activity-run",
      data: { toolCallId: id, name, phase, ...data },
    },
  });
const activityEntries = () =>
  Array.from(
    (
      document.querySelector('[data-testid="immersive-chat"]') ?? thread()
    )?.querySelectorAll<HTMLElement>(
      `[aria-haspopup="dialog"][aria-label="${i18n.t("turnLab.processOpen")}"]`,
    ) ?? [],
  );
const entry = () =>
  activityEntries().find((node) => node.dataset.status === "running") ?? activityEntries().at(-1);
const expand = async () => {
  if (!details()) {
    await wait(entry, "activity entry");
    entry()!.click();
  }
  await wait(() => details()?.querySelector("li"), "activity dialog rows");
};
const closeDetails = async () => {
  details()
    ?.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("common.close")}"]`)
    ?.click();
  await wait(() => !details(), "close activity dialog");
};

const meterButton = () => document.querySelector<HTMLButtonElement>("[data-chat-context-trigger]");
const meterComposer = () => meterButton()?.closest<HTMLElement>("[data-chat-composer]");
const meterPanel = () => document.querySelector<HTMLElement>("[data-chat-context-details]");
const refreshMeter = (update: object) => {
  Object.assign(sessions[0], update);
  state.socket.emit({ type: "event", event: "sessions.changed", payload: { sessionKey: key } });
};
const meterTurnUpdate = (stateName: "delta" | "final", message: object) =>
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: { sessionKey: key, runId: liveMeterOperationId, state: stateName, message },
  });
const meterTurnOwner = {
  nativeUiVersion: 1,
  runId: nextMeterRun,
  displayId: "native-run:" + nextMeterRun,
};
const meterUsageValue = () => meterPanel()?.querySelector<HTMLElement>("header + div span")?.title;
const meterMessageValue = () =>
  meterPanel()?.querySelector<HTMLElement>('li[data-part="message"] [title]')?.title;
const meterCompactDisabled = () =>
  meterPanel()?.querySelector<HTMLButtonElement>("footer button")?.disabled;
const tokenLabel = (n: number) => n.toLocaleString(language);
const previousMeterUsage = tokenLabel(contextUsage.usedTokens) + " / " + tokenLabel(meterWindow);
const nextMeterUsed = 52_600;
const checkPreviousMeterDetails = () => {
  check(
    meterUsageValue() === previousMeterUsage &&
      meterMessageValue() === tokenLabel(640) &&
      !meterPanel()?.querySelector('[role="status"]'),
    "previous totals and categories must stay together",
  );
};
state.startMeterTurn = async () => {
  const input = {
    role: "user",
    id: "meter-next-user",
    content: "继续核对当前会话。",
    shoggoth: meterTurnOwner,
    timestamp: now + 1,
  };
  if (meterCase === "live") {
    const composer = meterComposer()!;
    const field = composer.querySelector("textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      input.content,
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    const send = () =>
      composer.querySelector<HTMLButtonElement>('[data-send-entry="composerButton"]:enabled');
    await wait(send, "ready to send from the composer");
    send()!.click();
    const sent = () =>
      state.requests.find(
        (r: any) => r.method === "chat.send" && r.params.message === input.content,
      );
    await wait(sent, "the composer dispatched the next turn");
    liveMeterOperationId = sent().params.idempotencyKey;
  }
  const sessionListReads = () =>
    state.requests.filter((r: any) => r.method === "sessions.list").length;
  const readsBeforeTurn = sessionListReads();
  history.push(input);
  meterTurnUpdate("delta", { role: "assistant", content: "正在核对…", shoggoth: meterTurnOwner });
  refreshMeter({
    hasActiveRun: true,
    contextUsage: { ...contextUsage, usedTokens: 52_100, observedAt: now + 1 },
  });
  state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
  await wait(
    () =>
      sessionListReads() > readsBeforeTurn &&
      document.body.textContent?.includes("正在核对…") &&
      !!meterComposer()?.querySelector(`button[title="${i18n.t("chat.stopGenerating")}"]`),
    "streaming turn updates history and session usage",
  );
};
state.checkLiveMeter = async () => {
  await wait(() => meterCompactDisabled(), "expanded meter while the reply streams");
  await wait(
    () => meterMessageValue() === tokenLabel(640),
    "previous categories survive streaming",
  );
  checkPreviousMeterDetails();
  check(snapshotReads === 1, "opening during a turn reads only the previous snapshot");
  const bounds = meterPanel()!.getBoundingClientRect();
  return {
    x: Math.floor(bounds.x - 12),
    y: Math.floor(bounds.y - 12),
    width: Math.ceil(bounds.width + 24),
    height: Math.ceil(bounds.height + 24),
  };
};
state.finishMeterTurn = async () => {
  const message = {
    role: "assistant",
    id: "meter-next-answer",
    content: "当前会话已核对。",
    shoggoth: meterTurnOwner,
    timestamp: now + 2,
    responseMetadata: {
      context: {
        usedTokens: nextMeterUsed,
        windowTokens: meterWindow,
        quality: contextUsage.quality,
      },
    },
  };
  history.push(message);
  if (liveMeterOperationId) meterOperation = { id: liveMeterOperationId, runId: nextMeterRun };
  // Session totals may still report the streaming measurement when the reply and snapshot arrive.
  refreshMeter({ hasActiveRun: false });
  meterTurnUpdate("final", message);
  await wait(
    () => releaseSnapshot && document.body.textContent?.includes(message.content),
    "finished turn requests its new snapshot",
  );
  checkPreviousMeterDetails();
  releaseSnapshot!();
  await wait(
    () => meterMessageValue() === tokenLabel(1280),
    "the open popup refreshes automatically",
  );
  check(
    meterUsageValue() === tokenLabel(nextMeterUsed) + " / " + tokenLabel(meterWindow) &&
      !meterPanel()?.querySelector('[role="status"]') &&
      snapshotReads === 2,
    "new totals and categories replace the previous pair",
  );
  refreshMeter({
    contextUsage: { ...contextUsage, usedTokens: nextMeterUsed, observedAt: now + 2 },
  });
  await wait(() => meterCompactDisabled() === false, "the finished turn releases compaction");
  return { snapshotReads, keptWhileStreaming: true, keptWhileLoading: true, refreshed: true };
};
state.prepareContextMeter = async () => {
  await wait(
    () =>
      document.body.textContent?.includes("这个示例") &&
      meterComposer()?.querySelector(".chat-pill--permission"),
    "session meter and permission control",
  );
  check(
    !snapshotReads && !document.querySelector("[data-chat-context-details]"),
    "closed meter makes no snapshot request",
  );
  const button = meterButton()!,
    rect = button.getBoundingClientRect();
  const icon = button.querySelector("svg")!.getBoundingClientRect();
  check(
    icon.width === 14 && icon.height === 14 && rect.width >= 28 && rect.height >= 32,
    "the compact context ring keeps its full pointer target",
  );
  const permission = button.previousElementSibling
    ?.querySelector(".chat-pill--permission")
    ?.getBoundingClientRect();
  check(
    permission && permission.right <= rect.left && Math.abs(rect.top - permission.top) < 2,
    "ring is immediately right of permissions on the same row",
  );
  check(
    document.querySelectorAll("[data-chat-context-trigger]").length === 1 &&
      !button.textContent &&
      !!button.closest('[data-testid="immersive-chat"]') === (options.get("immersive") === "1"),
    "one icon in the visible composer",
  );
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
};
state.inspectContextMeter = async (interaction: string) => {
  const panel = meterPanel;
  await wait(
    () =>
      panel()?.querySelector('[data-part="free"]') &&
      (backend !== "shoggoth" || meterCase === "missing"
        ? panel()?.querySelector('[role="status"]')?.textContent ===
          i18n.t("contextMeter." + (backend === "shoggoth" ? "unavailable" : "totalsOnly"))
        : panel()?.querySelector('li[data-part="other"]')),
    interaction + " reveals measured categories or available totals",
  );
  check(snapshotReads === Number(backend === "shoggoth"), "one native read and no gateway reads");
  if (backend === "shoggoth" && meterCase !== "missing") {
    check(
      !!panel()!.querySelector('li[data-part="catalog"]') === (runtime !== "pi"),
      "deferred tools shown separately",
    );
    check(
      !!panel()!.querySelector('li[data-part="tools"]') === (runtime === "pi"),
      "resident tools counted once",
    );
    const messages = panel()!.querySelector('li[data-part="other"]')!;
    check(
      messages.children[1].textContent === (zh ? "消息" : "Messages") &&
        getComputedStyle(messages.firstElementChild!).backgroundColor === "rgb(0, 0, 0)",
      "black messages category",
    );
  }
  await wait(() => panel()?.querySelector("footer button:enabled"), "session ready to compact");
  const compact = getComputedStyle(panel()!.querySelector("footer button")!);
  check(
    compact.borderTopWidth === "0px" &&
      parseFloat(compact.borderRadius) >= 100 &&
      getComputedStyle(panel()!).borderTopWidth === "0px",
    "borderless panel and pill-shaped action",
  );
  check(
    compact.backgroundColor !== getComputedStyle(panel()!).backgroundColor,
    "pill remains visible on the panel",
  );
  const totalBar = panel()!.querySelector('[data-part="used"]');
  if (totalBar)
    check(
      getComputedStyle(totalBar).backgroundColor ===
        getComputedStyle(meterButton()!.querySelector("circle:last-child")!).stroke,
      "total-only bars share the ring color",
    );
  check(
    !panel()!.innerText.includes("≈") &&
      [...panel()!.querySelectorAll("li > :first-child")].every(
        (dot) => getComputedStyle(dot).borderRadius === "50%",
      ),
    "round legend, estimates identified without approximation glyphs",
  );
  const b = panel()!.getBoundingClientRect(),
    r = meterButton()!.getBoundingClientRect(),
    c = meterComposer()!.getBoundingClientRect();
  check(
    b.x >= 0 && b.right <= innerWidth && b.y >= 0 && b.bottom <= r.top + 1,
    "popup fits above the meter",
  );
  check(
    panel()!.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)),
    "panel can receive pointer input above the active chat",
  );
  const x = Math.max(0, Math.floor(Math.min(b.x, c.x) - 10)),
    y = Math.max(0, Math.floor(Math.min(b.y, c.y) - 10));
  return {
    x,
    y,
    width: Math.min(innerWidth, Math.ceil(Math.max(b.right, c.right) + 10)) - x,
    height: Math.min(innerHeight, Math.ceil(Math.max(b.bottom, c.bottom) + 10)) - y,
  };
};
state.checkContextMeterClosed = async () => {
  await wait(() => !meterPanel(), "Escape closes the panel");
  check(
    !!meterButton()?.closest('[data-testid="immersive-chat"]') ===
      (options.get("immersive") === "1"),
    "Escape keeps the current composer",
  );
};
state.clickContextCompact = async () => {
  const compact = () =>
    document.querySelector<HTMLButtonElement>("[data-chat-context-details] footer button")!;
  if (meterCase === "full") {
    refreshMeter({ hasActiveRun: true });
    await wait(() => compact()?.disabled, "busy session blocks compaction");
    compact().click();
    check(
      !state.requests.some((r: any) => r.method === "chat.send"),
      "disabled button cannot start a turn",
    );
    refreshMeter({ hasActiveRun: false });
    await wait(() => compact() && !compact().disabled, "idle session can compact again");
  }
  const field = meterComposer()!.querySelector("textarea")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
    field,
    "My draft",
  );
  field.dispatchEvent(new Event("input", { bubbles: true }));
  const button = compact();
  button.click();
  button.click();
  const commands = () =>
    state.requests.filter((r: any) => ["sessions.compact", "chat.send"].includes(r.method));
  await wait(() => commands().length, "compact dispatch");
  const [cmd] = commands();
  check(
    commands().length === 1 && field.value === "My draft",
    "dispatch once and preserve the draft",
  );
  check(
    backend === "shoggoth"
      ? cmd.method === "chat.send" &&
          cmd.params.sessionKey === key &&
          cmd.params.message === "/compact"
      : cmd.method === "sessions.compact" && cmd.params.key === key,
    "use the session's existing command path",
  );
  if (backend === "shoggoth") {
    meterOperation = { id: cmd.params.idempotencyKey, runId: "meter-compaction" };
    state.socket.emit({
      type: "event",
      event: "chat",
      payload: {
        sessionKey: key,
        state: "final",
        runId: meterOperation.id,
        outputDisposition: "silent",
      },
    });
    await wait(
      () => meterCompactDisabled() === false,
      "compaction is settled before checking idle measurements",
    );
  }
  const dark = options.get("theme") === "dark";
  for (const [usedTokens, level, label, color] of [
    [
      (meterWindow * 7) / 10 - 1,
      "normal",
      "<70%",
      dark ? "rgb(166, 168, 175)" : "rgb(133, 135, 140)",
    ],
    [(meterWindow * 7) / 10, "warning", "70%", dark ? "rgb(240, 163, 75)" : "rgb(201, 119, 22)"],
    [(meterWindow * 8) / 10, "warning", "80%", dark ? "rgb(240, 163, 75)" : "rgb(201, 119, 22)"],
    [(meterWindow * 8) / 10 + 1, "high", ">80%", dark ? "rgb(255, 114, 118)" : "rgb(212, 50, 57)"],
  ] as const) {
    refreshMeter(
      backend === "shoggoth"
        ? { contextUsage: { ...contextUsage, usedTokens } }
        : { totalTokens: usedTokens },
    );
    await wait(
      () =>
        meterButton()?.getAttribute("aria-label") ===
        i18n.t("contextMeter.details") + " · " + label,
      "updated " + label,
    );
    const arc = meterButton()!.querySelector("circle:last-child")!;
    check(
      meterButton()!.dataset.level === level &&
        getComputedStyle(arc).stroke === color &&
        Math.abs(
          parseFloat(arc.getAttribute("stroke-dasharray")!) - (usedTokens / meterWindow) * 100,
        ) < 0.000001,
      "exact ring color and progress at " + label,
    );
  }
  refreshMeter(
    backend === "shoggoth"
      ? { contextUsage: { ...contextUsage, contextWindow: null } }
      : { contextTokens: undefined },
  );
  await wait(
    () => !meterButton() && !meterPanel(),
    "missing window removes the trigger and its open panel",
  );
  return { backend, runtime, snapshotReads, method: cmd.method };
};
state.switchMeterSession = async () => {
  await wait(() => releaseSnapshot, "first session's snapshot pending");
  const originalLabel = meterButton()!.getAttribute("aria-label");
  await i18n.changeLanguage("en");
  await wait(
    () => meterButton()?.getAttribute("aria-label") === i18n.t("contextMeter.details") + " · 85%",
    "the existing ring is translated",
  );
  check(meterButton()?.getAttribute("aria-label") !== originalLabel, "the language really changed");
  window.dispatchEvent(new CustomEvent("openclaw:open-chat-session", { detail: otherMeterKey }));
  await wait(
    () =>
      thread()?.innerText.includes("Second meter session") &&
      !document.querySelector("[data-chat-context-details]"),
    "session change closes panel",
  );
  check(
    meterButton()?.getAttribute("aria-label") === i18n.t("contextMeter.details") + " · 30%",
    "the second chat has its own meter",
  );
  const rect = meterButton()!.getBoundingClientRect();
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
};
state.checkLateMeterSnapshot = async () => {
  const status = () =>
    document.querySelector('[data-chat-context-details] [role="status"]')?.textContent;
  await wait(
    () => status() === i18n.t("contextMeter.unavailable"),
    "second session has no snapshot",
  );
  releaseSnapshot!();
  await pause();
  check(
    snapshotReads === 2 && status() === i18n.t("contextMeter.unavailable"),
    "late response cannot replace the selected session's snapshot",
  );
  document
    .querySelector<HTMLButtonElement>(`button.chat-agent[title="${unmeasuredAgent}"]`)!
    .click();
  await wait(
    () => thread()?.innerText.includes("Chat without context measurements") && !meterButton(),
    "the other Agent has no observable context",
  );
  document.querySelector<HTMLButtonElement>(`button.chat-agent[title="${agentId}"]`)!.click();
  await wait(() => meterButton(), "the original Agent's ring returns");
  window.dispatchEvent(new CustomEvent("openclaw:open-chat-session", { detail: key }));
  await wait(
    () =>
      thread()?.innerText.includes("这个示例") &&
      meterButton()?.getAttribute("aria-label") === i18n.t("contextMeter.details") + " · 85%",
    "returning to the first chat restores its ring",
  );
  return {
    backend,
    snapshotReads,
    sessionSwitch: true,
    agentSwitch: true,
    language: i18n.language,
  };
};

function failedTurnHistory(): any[] {
  const runId = "failed-cron-run";
  const shoggoth = { nativeUiVersion: 1, runId, displayId: `native-run:${runId}`, source: "cron" };
  const message = (id: string, role: string, content: any, offset: number) => ({
    id,
    role,
    content,
    shoggoth,
    timestamp: now + offset,
  });
  return [
    { id: "previous-report", role: "assistant", content: "Previous report", timestamp: now - 1000 },
    message("cron-input", "user", "Prepare the daily report", 0),
    ...[88, 2572].flatMap((durationMs, index) => [
      message(
        `failed-call-${index}`,
        "assistant",
        [
          {
            type: "toolCall",
            toolCallId: `failed-tool-${index}`,
            toolName: "command",
            arguments: { command: "date", activityTitle: `Failed run tool ${index + 1}` },
          },
        ],
        index * 3000 + 1,
      ),
      message(
        `failed-result-${index}`,
        "toolResult",
        [
          {
            type: "toolResult",
            toolCallId: `failed-tool-${index}`,
            name: "command",
            content: `Saved result ${index + 1}`,
            is_error: false,
            durationS: durationMs / 1000,
          },
        ],
        index * 3000 + 1 + durationMs,
      ),
    ]),
    message("failed-terminal", "system", "RUNTIME_RATE_LIMITED", 9000),
  ];
}

function recoveryHistory(): any[] {
  const runId = "recovery-turn",
    shoggoth = { nativeUiVersion: 1, runId, source: "chat", displayId: "native-run:" + runId };
  const attachment = {
    id: "588878f0-4bef-4397-a5c5-d836c30d2532",
    name: "meeting.pdf",
    size: 1000,
    mimeType: "application/pdf",
  };
  const code = options.get("code");
  if (code === "CODEX_RUNTIME_CLEANUP_INCOMPLETE") {
    const input = {
      id: "recovery-input",
      role: "user",
      content: "Read the March minutes.",
      shoggoth,
      timestamp: now,
    };
    const error = {
      id: "recovery-error",
      role: "system",
      content: code,
      errorCode: code,
      shoggoth,
      timestamp: now + 1,
    };
    return liveCleanup ? [intro, input] : [intro, input, error];
  }
  if (options.get("testCase") === "standalone")
    return [
      intro,
      {
        id: "summary-error",
        role: "system",
        content: code,
        errorCode: code,
        shoggoth: {
          ...shoggoth,
          source: "compaction",
          runId: "background-summary",
          displayId: "native-run:background-summary",
        },
        timestamp: now + 1,
      },
      {
        id: "old-summary-error",
        role: "system",
        content: code,
        errorCode: code,
        shoggoth: { nativeUiVersion: 1, runId: `compaction-${"3".repeat(64)}` },
        timestamp: now + 2,
      },
      {
        id: "summary-compacted",
        role: "assistant",
        notice: "contextCompacted",
        content: "Context compacted",
        timestamp: now + 3,
      },
      {
        id: "summary-renewed",
        role: "assistant",
        notice: "contextRenewed",
        content: "Context renewed",
        timestamp: now + 4,
      },
      {
        id: "summary-followup",
        role: "assistant",
        content: "The original request was answered.",
        timestamp: now + 5,
      },
    ];
  return [
    intro,
    {
      id: "recovery-input",
      role: "user",
      content: "Read the March minutes.",
      timestamp: now,
      shoggoth: { ...shoggoth, attachments: [attachment] },
    },
    ...(pagedRecovery
      ? Array.from({ length: 121 }, (_, i) => ({
          id: `other-${i}`,
          role: i % 2 ? "assistant" : "user",
          content: `Other conversation entry ${i}`,
          timestamp: now + (i + 1) / 1000,
        }))
      : []),
    {
      id: "recovery-call",
      role: "assistant",
      content: [
        {
          type: "toolCall",
          toolCallId: "read-minutes",
          toolName: "read_file",
          arguments: { path: "meeting.pdf" },
        },
      ],
      shoggoth,
      timestamp: now + 1,
    },
    {
      id: "recovery-error",
      role: "system",
      content: code,
      errorCode: code,
      shoggoth: {
        ...shoggoth,
        ...(code === "CONTEXT_INPUT_TOO_LARGE" ? { requiredInputTokens: 175_000 } : {}),
      },
      timestamp: now + 2,
    },
    {
      id: "next-unrelated",
      role: "user",
      content: "A different question.",
      timestamp: now + 3,
      shoggoth: { ...shoggoth, runId: "another-turn", displayId: "native-run:another-turn" },
    },
  ];
}

function recoveryPage(cursor?: string) {
  const end = Number(cursor ?? history.length),
    start = Math.max(0, end - 50);
  return {
    messages: history.slice(start, end),
    hasMore: start > 0,
    nextCursor: start > 0 ? String(start) : null,
    sourceId: `fixture:${key}`,
  };
}

state.runRecoveryFixture = async () => {
  const code = chatRecoveryCode(options.get("code") ?? "");
  if (!code) throw Error("invalid fixture error");
  const copy = chatRecoveryCopy(language);
  const root = () =>
    options.get("immersive") === "1"
      ? document.querySelector<HTMLElement>('[data-testid="immersive-chat"]')!
      : document.body;
  const card = () =>
    Array.from(root()?.querySelectorAll<HTMLElement>(`[data-recovery-code="${code}"]`) ?? []).find(
      (el) => el.getBoundingClientRect().width > 0,
    );
  const button = (label: string) =>
    Array.from(card()?.querySelectorAll("button") ?? []).find((el) => el.textContent === label);
  const composer = () =>
    root()?.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea") ?? null;
  if (options.get("testCase") === "standalone") {
    await wait(
      () => composer() && root().textContent?.includes("The original request was answered."),
      "saved reply and composer",
    );
    check(
      !card() && !root().querySelector(".is-error, [class*='errCard']"),
      "background summaries do not render error cards",
    );
    const text = root().textContent ?? "";
    check(
      !text.includes(i18n.t("chat.compactedCtx")) &&
        !text.includes("Context renewed") &&
        !text.includes("已换新线程继续") &&
        !text.includes("Continued in a new thread"),
      "maintenance receipts do not render divider text",
    );
    check(
      !state.requests.some((request: any) => request.method === "chat.send"),
      "no replay after standalone summary",
    );
    return { code, language, summaryOnly: true };
  }
  if (liveCleanup) {
    await wait(
      () => state.socket && root()?.innerText.includes("Read the March minutes."),
      "original input before runtime acquisition",
    );
    const source = history.at(-1);
    history.push({
      role: "system",
      content: code,
      errorCode: code,
      shoggoth: source.shoggoth,
      timestamp: now + 1,
    });
    state.socket.emit({
      type: "event",
      event: "chat",
      payload: {
        state: "error",
        sessionKey: key,
        runId: "fixture-request",
        nativeRunId: source.shoggoth.runId,
        errorMessage: copy.reason[code],
        errorCode: code,
      },
    });
  }
  await wait(() => card() && composer(), "visible recovery controls");
  check(
    [...card()!.querySelectorAll("button")].every(
      (button) =>
        parseFloat(getComputedStyle(button).borderTopLeftRadius) >= button.offsetHeight / 2,
    ),
    "recovery buttons are fully rounded",
  );
  if (code === "CODEX_RUNTIME_CLEANUP_INCOMPLETE") {
    if (options.get("testCase") === "cleanup-web") {
      check(
        card()!.textContent?.includes(copy.restartFromDesktop) && !card()!.querySelector("button"),
        "browser gives desktop restart directions",
      );
    } else {
      check(
        card()!.textContent?.includes(copy.reason[code]) &&
          card()!.querySelectorAll("button").length === 1,
        "one restart action",
      );
      const restart = button(i18n.t("settings.computerUse.reload"))!;
      restart.click();
      await wait(
        () => card()!.innerText.includes(i18n.t("settings.computerUse.reloadBusy")),
        "active work prevents restart",
      );
      restart.click();
      restart.click();
      await wait(() => restart.disabled && finishRestart, "restart pending");
      check(restartCalls === 2, "duplicate clicks request a single restart");
      finishRestart!();
      await wait(
        () => card()!.innerText.includes(i18n.t("common.agentServiceRestarted")),
        "restart confirmed",
      );
    }
    check(
      !composer().value && !state.requests.some((r: any) => r.method === "chat.send"),
      "restart never restores or sends a message",
    );
    return { code, language, restartCalls };
  }
  check(
    card()!.textContent?.includes(
      code === "CONTEXT_INPUT_TOO_LARGE" ? copy.modelSize : copy.reason[code],
    ),
    "localized reason",
  );
  if (code === "RUNTIME_OUTPUT_LIMIT_EXCEEDED") {
    check(
      card()!.querySelectorAll("button").length === 1 && button(copy.action.narrow),
      "the output-limit card only offers narrowing",
    );
  }
  if (code === "CONTEXT_INPUT_TRANSPORT_TOO_LARGE") {
    check(
      card()!.querySelectorAll("button").length === 1 && button(copy.action.edit),
      "transport limit only offers editing",
    );
  }
  const edit =
    code === "CONTEXT_BORROWED_MEMORY_REVOKED"
      ? "supply"
      : code === "RUNTIME_OUTPUT_LIMIT_EXCEEDED"
        ? "narrow"
        : "edit";
  button(copy.action[edit])!.click();
  await wait(
    () => composer().value === "Read the March minutes.",
    "the original input, not the later turn",
  );
  const remove = () => root()?.querySelector<HTMLButtonElement>(".chat-att-x");
  await wait(remove, "editable original attachment");
  if (pagedRecovery) {
    check(
      state.requests.filter(
        (request: any) => request.method === "chat.history" && request.params.cursor,
      ).length >= 2,
      "the exact original was recovered across multiple history pages",
    );
  }
  if (code === "PRODUCT_COMPACTION_TIMEOUT") {
    const el = composer();
    const edited = options.get("immersive") === "1" ? "" : "Read March 1 only.";
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, edited);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    remove()!.click();
    button(copy.action.model)!.click();
    await wait(() => document.querySelector('.model-menu[role="listbox"]'), "real model menu");
    check(
      composer().value === edited && !remove(),
      "model selection preserved edits and removed attachments",
    );
  }
  check(
    !state.requests.some((request: any) => request.method === "chat.send"),
    "recovery controls cannot resend a turn",
  );
  return { code, language, immersive: options.get("immersive") === "1" };
};

state.runFailedTurnFixture = async () => {
  const immersive = options.get("immersive") === "1";
  const surface = () =>
    document.querySelector<HTMLElement>('[data-testid="immersive-chat"]') ?? thread();
  const verify = async () => {
    await wait(
      () => surface()?.querySelector('.is-error, [class*="errCard"]'),
      "saved rate limit error",
    );
    check(
      !surface().querySelector("[data-chat-activity-preview], [data-live-activity-bubble]"),
      "a failed turn must not leave a standalone activity bubble",
    );
    check(
      activityEntries().length === (history.at(-1).id === "next-answer" ? 2 : 1),
      "each completed run keeps its own activity entry",
    );
    if (immersive)
      check(
        surface().querySelectorAll("[data-immersive-message]").length ===
          (history.at(-1).id === "next-answer" ? 3 : 2),
        "folded tool activity must not leave an empty message or timestamp",
      );
    check(
      !surface().innerText.includes("Failed run tool"),
      "tool steps belong in the activity dialog",
    );
    activityEntries()[0].click();
    await wait(() => details()?.querySelector("li"), "failed run activity rows");
    check(
      titles().filter((title) => title?.startsWith("Failed run tool")).length === 2,
      "the failed run keeps both tool steps",
    );
    check(
      !titles().includes("Next run tool"),
      "the error activity must not borrow another run's steps",
    );
    await closeDetails();
  };
  await wait(
    () => state.socket && surface()?.innerText.includes("Previous report"),
    "failed turn history",
  );
  check(
    Boolean(document.querySelector('[data-testid="immersive-chat"]')) === immersive,
    "wrong failed turn presentation",
  );
  await verify();
  const before = state.requests.filter((request: any) => request.method === "chat.history").length;
  history = [
    ...history,
    {
      id: "next-input",
      role: "user",
      content: "Next scheduled task",
      timestamp: now + 10000,
      shoggoth: {
        nativeUiVersion: 1,
        runId: "next-run",
        displayId: "native-run:next-run",
        source: "cron",
      },
    },
    {
      id: "next-tool-call",
      role: "assistant",
      timestamp: now + 10001,
      shoggoth: { nativeUiVersion: 1, runId: "next-run", displayId: "native-run:next-run" },
      content: [
        {
          type: "toolCall",
          toolCallId: "next-tool",
          toolName: "command",
          arguments: { command: "date", activityTitle: "Next run tool" },
        },
      ],
    },
    {
      id: "next-tool-result",
      role: "toolResult",
      timestamp: now + 10101,
      shoggoth: { nativeUiVersion: 1, runId: "next-run", displayId: "native-run:next-run" },
      content: [
        {
          type: "toolResult",
          toolCallId: "next-tool",
          name: "command",
          content: "next result",
          is_error: false,
          durationS: 0.1,
        },
      ],
    },
    {
      id: "next-answer",
      role: "assistant",
      content: "Next report",
      timestamp: now + 11000,
      shoggoth: { nativeUiVersion: 1, runId: "next-run", displayId: "native-run:next-run" },
    },
  ];
  state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
  await wait(
    () =>
      state.requests.filter((request: any) => request.method === "chat.history").length > before &&
      surface()?.innerText.includes("Next report"),
    "failed history refresh with the next run",
  );
  await verify();
  check(
    state.requests.every((request: any) => request.method !== "chat.send"),
    "viewing failed activity must never replay the task",
  );
  return {
    language,
    immersive,
    width: innerWidth,
    standaloneBubbles: 0,
    toolSteps: 2,
    refreshed: true,
    providerCalls: 0,
  };
};

state.proactiveRequests = [];
state.runProactiveActivityFixture = async () => {
  await wait(() => activityEntries().length === 2, "one activity button on each proactive notice");
  const immersive = options.get("immersive") === "1";
  check(
    Boolean(document.querySelector('[data-testid="immersive-chat"]')) === immersive,
    "wrong chat presentation",
  );
  check(
    state.proactiveRequests.length === 0,
    "background process was loaded before opening the notice",
  );
  const notesStep = i18n.t("turnLab.proactiveNotes.complete", { count: 31 });
  check(!document.body.innerText.includes(notesStep), "background steps leaked into normal chat");
  activityEntries()[0].click();
  await wait(() => details()?.innerText.includes(notesStep), "heartbeat read-only step");
  check(
    details()?.querySelector('[title="proactive_respond"], [title$="(proactive_respond)"]'),
    "the shared trajectory did not show the native response receipt",
  );
  check(
    state.proactiveRequests[0].params.id === heartbeatId &&
      state.proactiveRequests[0].params.sessionKey === sessionKey,
    "heartbeat requested the wrong notice or session",
  );
  await closeDetails();
  activityEntries()[1].click();
  await wait(
    () =>
      details()?.innerText.includes(
        i18n.t("turnLab.proactivePublished", { time: new Date(now).toLocaleTimeString() }),
      ),
    "daily review publication step",
  );
  check(
    !details()?.innerText.includes(notesStep),
    "daily review reused another run's heartbeat steps",
  );
  check(
    state.proactiveRequests[1].params.id === reviewId,
    "daily review requested the wrong notice",
  );
  return { language, immersive, activityRequests: state.proactiveRequests.length };
};
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <UiProvider>
      <ScrollbarProvider />
      <ChatPage />
    </UiProvider>
  </HashRouter>,
);

function nativeProgressHistory(): any[] {
  const zh = language === "zh-CN";
  const shoggoth = {
    nativeUiVersion: 1,
    runId: "activity-run",
    displayId: "native-run:activity-run",
  };
  const msg = (id: string, content: any, n: number) => ({
    id,
    role: "assistant",
    shoggoth,
    content,
    timestamp: now + n,
  });
  return [
    intro,
    msg(
      "progress-note",
      [
        {
          type: "text",
          activity: true,
          segmentId: "progress-note",
          text: zh ? "先核对官方资源限制。" : "First, check the official resource limits.",
        },
      ],
      1,
    ),
    msg(
      "progress-calls",
      [
        {
          type: "toolCall",
          toolCallId: "search",
          toolName: "shoggoth/web_search",
          arguments: {
            query: "Oracle free limits",
            activityTitle: zh ? "核对官方资源限制" : "Check official resource limits",
          },
        },
        {
          type: "toolCall",
          toolCallId: "fetch",
          toolName: "shoggoth/web_fetch",
          arguments: {
            url: "https://example.com/docs",
            activityTitle: zh ? "核对官方资源限制" : "Check official resource limits",
          },
        },
      ],
      2,
    ),
    {
      id: "progress-results",
      role: "toolResult",
      shoggoth,
      timestamp: now + 3,
      content: [
        {
          type: "toolResult",
          toolCallId: "fetch",
          name: "shoggoth/web_fetch",
          content: "fixture timeout",
          is_error: true,
        },
        {
          type: "toolResult",
          toolCallId: "search",
          name: "shoggoth/web_search",
          content: "quota document",
          is_error: false,
        },
      ],
    },
    msg(
      "progress-note-next",
      [
        {
          type: "text",
          activity: true,
          segmentId: "progress-note-next",
          text: zh
            ? "配额已查到，回收规则页面暂时未能读取。"
            : "The quotas are available; the reclamation page could not be read.",
        },
      ],
      4,
    ),
    msg("progress-answer", zh ? "这是最终核对结果。" : "Here are the final findings.", 5),
  ];
}

state.runNativeProgressFixture = async () => {
  const sample = nativeProgressHistory();
  const calls = sample[2].content;
  const expectedTitles = [
    `${calls[0].arguments.activityTitle} · Oracle free limits`,
    `${calls[1].arguments.activityTitle} · example.com/docs`,
  ];
  const notes = [sample[1].content[0], sample[4].content[0]];
  const verify = async () => {
    await expand();
    check(
      activityEntries().length === 1,
      `public progress must share one activity timeline, got ${activityEntries().length}`,
    );
    check(
      JSON.stringify(titles()) === JSON.stringify(expectedTitles),
      "equal model titles show each parallel call's own target",
    );
    for (const note of notes) {
      check(
        !details()!.textContent?.includes(note.text),
        "public progress stays in its message bubble",
      );
      check(
        Array.from(thread().querySelectorAll(".chat-bubble.chat-md")).filter(
          (p) => p.textContent?.trim() === note.text,
        ).length === 1,
        "each completed public progress message remains in its own bubble",
      );
    }
    check(
      outcome(expectedTitles[0]) === "ok" && outcome(expectedTitles[1]) === "error",
      "labels cannot change result statuses",
    );
  };
  const reload = async (messages: any[]) => {
    await closeDetails();
    const reads = state.requests.filter((r: any) => r.method === "chat.history").length;
    history = messages;
    state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
    await wait(
      () => state.requests.filter((r: any) => r.method === "chat.history").length > reads,
      "progress history reload",
    );
    await pause(150);
  };
  if (options.get("scenario") === "native-progress-cold") {
    await wait(
      () => state.socket && thread()?.textContent?.includes(sample.at(-1).content),
      "cold public progress history",
    );
    await verify();
    return { language, width: innerWidth, coldHistory: true, tools: 2, progressNotes: 2 };
  }
  await wait(
    () => state.socket && thread()?.textContent?.includes(intro.content),
    "fresh public progress session",
  );
  const progress = (part: any) =>
    state.socket.emit({
      type: "event",
      event: "chat",
      payload: {
        sessionKey: key,
        runId: "activity-run",
        state: "interim",
        message: { role: "assistant", content: [part], shoggoth: sample[1].shoggoth },
      },
    });
  progress(notes[0]);
  for (const call of calls) tool(call.toolCallId, call.toolName, "start", { args: call.arguments });
  await expand();
  check(
    titles().includes(expectedTitles[0]) && titles().includes(expectedTitles[1]),
    "parallel actions show their targets while running",
  );
  for (const result of sample[3].content)
    tool(result.toolCallId, result.name, "result", {
      result: result.content,
      isError: result.is_error,
    });
  const requestMessage = zh
    ? "确认 Oracle 实际操作范围与账号状态"
    : "Confirm the Oracle scope and account status";
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      runId: "activity-run",
      state: "prompt",
      prompt: {
        version: 1,
        requestId: "progress-confirmation",
        runId: "activity-run",
        kind: "user_input",
        title: zh ? "需要补充信息" : "More information needed",
        message: requestMessage,
        fields: [{ id: "scope", label: requestMessage, type: "text", required: true }],
        approvalChoices: [],
        expiresAt: null,
      },
    },
  });
  await expand();
  await wait(
    () =>
      Array.from(details()!.querySelectorAll("button")).some(
        (button) =>
          button.querySelector("[data-st]") && button.textContent?.includes(requestMessage),
      ),
    "approval activity uses the card's public message",
  );
  check(
    Array.from(thread().querySelectorAll(".chat-bubble.chat-md")).filter(
      (p) => p.textContent?.trim() === notes[0].text,
    ).length === 1,
    "the first public progress bubble survives the approval card",
  );
  if (options.get("scenario") === "native-progress-approval")
    return {
      backend,
      runtime,
      language,
      width: innerWidth,
      approvalTitle: requestMessage,
      progressBubblePreserved: true,
      providerCalls: 0,
    };
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      runId: "activity-run",
      state: "promptExpire",
      requestId: "progress-confirmation",
    },
  });
  progress(notes[1]);
  await pause(100);
  await verify();
  if (innerWidth >= 1000) {
    await closeDetails();
    const enter = Array.from(document.querySelectorAll<HTMLButtonElement>(".chat-headbtn")).find(
      (b) => b.title === i18n.t("chat.immersiveEnter"),
    )!;
    enter.click();
    await wait(
      () => document.querySelector('[data-testid="immersive-chat"]'),
      "progress immersive view",
    );
    const immersive = () => document.querySelector('[data-testid="immersive-chat"]')!;
    await wait(
      () => immersive().textContent?.includes(notes[1].text),
      "immersive activity keeps progress notes",
    );
    for (const note of notes)
      check(
        Array.from(immersive().querySelectorAll(".chat-md")).some(
          (p) => p.textContent?.trim() === note.text,
        ),
        "immersive progress bubbles remain alongside the activity preview",
      );
    await expand();
    for (const note of notes)
      check(
        !details()!.textContent?.includes(note.text),
        "immersive detail omits duplicate commentary",
      );
    check(titles().length === 2, "immersive activity keeps per-call titles");
    await closeDetails();
    document.querySelector<HTMLButtonElement>("[data-exit-immersive]")?.click();
    if (document.querySelector('[data-testid="immersive-chat"]'))
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(
      () => !document.querySelector('[data-testid="immersive-chat"]'),
      "return from progress immersive view",
    );
  }
  history = sample;
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: { sessionKey: key, runId: "activity-run", state: "final", message: sample.at(-1) },
  });
  await wait(
    () => thread()?.textContent?.includes(sample.at(-1).content),
    "public progress final answer",
  );
  await reload(sample);
  await verify();
  check(
    state.requests.every((r: any) => r.method !== "chat.send"),
    "progress fixture never dispatches work",
  );
  check(
    document.documentElement.scrollWidth <= innerWidth + 1,
    "progress has no horizontal overflow",
  );
  return {
    backend,
    runtime,
    language,
    width: innerWidth,
    tools: 2,
    progressNotes: 2,
    coldHistory: true,
    liveToHistory: true,
    providerCalls: 0,
  };
};

state.prepareActivityFixture = async () => {
  await wait(
    () => thread()?.textContent?.includes(intro.content) && state.socket,
    "ChatPage history",
  );
  tool("directory", "shoggoth/app_state_get", "start", { args: { section: "agents" } });
  tool("directory", "shoggoth/app_state_get", "result", { result: { agents: [] }, isError: false });
  tool("command", "Bash", "start", { args: {} });
  tool("command", "Bash", "update", {
    args: { command: "npm test", description: text.command },
    partialResult: "partial output",
  });
  await expand();
  await wait(() => titles().includes(text.command), "late command description");
  check(outcome(text.command) === "running", "partial output keeps the tool running");
  check(
    !details()!.textContent?.includes("npm test"),
    "raw command stays out of the collapsed headline",
  );
  if (innerWidth >= 1000) {
    await closeDetails();
    const enter = Array.from(document.querySelectorAll<HTMLButtonElement>(".chat-headbtn")).find(
      (button) => button.title === i18n.t("chat.immersiveEnter"),
    )!;
    check(enter, "immersive entry exists");
    enter.click();
    await wait(() => document.querySelector('[data-testid="immersive-chat"]'), "immersive view");
    await expand();
    await wait(() => outcome(text.command) === "running", "immersive keeps partial output running");
    tool("command", "Bash", "result", { args: { command: "npm test" }, isError: false });
    await wait(() => outcome(text.command) === "ok", "empty result completes immersive tool");
    await closeDetails();
    document.querySelector<HTMLButtonElement>("[data-exit-immersive]")?.click();
    if (document.querySelector('[data-testid="immersive-chat"]'))
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(() => thread(), "return from immersive");
  } else tool("command", "Bash", "result", { args: { command: "npm test" }, isError: false });
  tool("read", "read_file", "start", { args: {} });
  tool("read", "read_file", "result", {
    args: { path: "/tmp/report.md" },
    result: "report",
    isError: false,
  });
  tool("cron", "cronjob_manage", "start", { args: { action: "list" } });
  tool("cron", "cronjob_manage", "result", {
    result: { jobs: [{ status: "error" }] },
    isError: false,
  });
  tool("failed", "command", "start", { args: { command: "python3 report.py" } });
  tool("failed", "command", "result", { result: "fixture exit 1", isError: true });
  tool("empty", "skill_view", "start", { args: { name: "fixture" } });
  tool("empty", "skill_view", "result", { isError: false });
  for (const [id, args] of xCalls) {
    tool(id, "X search:", "start");
    tool(id, "X search:", "result", { args, isError: false });
  }
  await expand();
  await wait(() => titles().length === Object.keys(text).length, "paired tool rows");
  for (const title of Object.values(text))
    check(titles().includes(title), `readable action: ${title}`);
  check(
    outcome(text.command) === "ok" && outcome(text.empty) === "ok",
    "empty output still completes a tool",
  );
  check(
    outcome(text.cron) === "ok" && outcome(text.failed) === "error",
    "actual and nested errors stay distinct",
  );
  check(
    !details()!.textContent?.includes("federation_agent") && !titles().includes("Bash"),
    "technical identities stay in details",
  );
  const commandButton = Array.from(details()!.querySelectorAll<HTMLElement>('[data-action="1"]'))
    .find((element) => element.textContent === text.command)!
    .closest("button")!;
  commandButton.click();
  await wait(() => details()!.textContent?.includes("npm test"), "original command detail");
  commandButton.click();
  await pause();
  const threadButton = Array.from(details()!.querySelectorAll<HTMLElement>('[data-action="1"]'))
    .find((element) => element.textContent === text.xThread)!
    .closest("button")!;
  check(!threadButton.disabled, "X receipt input enables details even without output text");
  threadButton.click();
  await wait(() => details()!.textContent?.includes("post_id"), "X post details");
  threadButton.click();
  await pause();
  return {
    backend,
    runtime,
    language,
    titles: titles(),
    outcomes: Object.fromEntries(Object.values(text).map((title) => [title, outcome(title)])),
  };
};
state.runActivityFixture = async () => {
  const live = await state.prepareActivityFixture();
  await closeDetails();
  const definitions = [
    ["directory", "shoggoth/app_state_get", { section: "agents" }, { agents: [] }, false],
    ["command", "Bash", { command: "npm test", description: text.command }, "", false],
    ["read", "read_file", { path: "/tmp/report.md" }, "report", false],
    ["cron", "cronjob_manage", { action: "list" }, { jobs: [{ status: "error" }] }, false],
    ["failed", "command", { command: "python3 report.py" }, "fixture exit 1", true],
    ["empty", "skill_view", { name: "fixture" }, "", false],
    ...xCalls.map(([id, args]) => [id, "X search:", args, "", false]),
  ];
  history = [
    intro,
    ...definitions.flatMap(([id, name, args, result, isError]) => [
      {
        id: `call-${id}`,
        role: "assistant",
        content: [{ type: "toolCall", id, toolName: name, arguments: args }],
        timestamp: now + 1,
      },
      backend === "shoggoth"
        ? {
            id: `result-${id}`,
            role: "toolResult",
            content: [
              {
                type: "toolResult",
                toolCallId: id,
                name,
                arguments: args,
                content: typeof result === "string" ? result : JSON.stringify(result),
                is_error: isError,
              },
            ],
            timestamp: now + 2,
          }
        : {
            id: `result-${id}`,
            role: "toolResult",
            toolCallId: id,
            toolName: name,
            content: [
              { type: "text", text: typeof result === "string" ? result : JSON.stringify(result) },
            ],
            isError,
            timestamp: now + 2,
          },
    ]),
    {
      id: "activity-final",
      role: "assistant",
      content: zh ? "检查完成。" : "Checks complete.",
      timestamp: now + 3,
    },
  ];
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: { sessionKey: key, runId: "activity-run", state: "final", message: history.at(-1) },
  });
  await wait(() => thread()?.textContent?.includes(history.at(-1).content), "final response");
  await wait(
    () => state.requests.filter((request: any) => request.method === "chat.history").length > 1,
    "canonical history reload",
  );
  await pause(180);
  await expand();
  await wait(() => titles().length === Object.keys(text).length, "history activity rows");
  for (const title of Object.values(text))
    check(titles().includes(title), `history keeps ${title}`);
  check(
    outcome(text.cron) === "ok" && outcome(text.failed) === "error",
    "history keeps exact failures",
  );
  check(outcome(text.empty) === "ok", "empty history output stays complete");
  check(
    state.requests.every((request: any) => request.method !== "chat.send"),
    "the fixture never dispatches work",
  );
  check(document.documentElement.scrollWidth <= innerWidth + 1, "no horizontal viewport overflow");
  Array.from(details()!.querySelectorAll<HTMLElement>('[data-action="1"]'))
    .find((element) => element.textContent === text.xThread)
    ?.scrollIntoView({ block: "nearest" });
  await pause();
  return { ...live, historyTitles: titles(), providerCalls: 0 };
};

// Same shape as the reported OpenClaw turn, using synthetic identities/content.
// Two custom nested receipts sit between an outer tool call and its result.
function nestedToolHistory(): any[] {
  const call = (id: string, name: string, args: object, offset: number) => ({
    id: `call-${id}`,
    role: "assistant",
    timestamp: now + offset,
    content: [{ type: "toolCall", id, name, arguments: args }],
  });
  const result = (id: string, name: string, text: string, offset: number, isError = false) => ({
    id: `result-${id}`,
    role: "toolResult",
    toolCallId: id,
    toolName: name,
    timestamp: now + offset,
    content: [{ type: "text", text }],
    isError,
  });
  const nested = (id: string, offset: number, isError: boolean) => ({
    id: `nested-${id}`,
    role: "custom",
    customType: "openclaw.nested-tool.v1",
    display: true,
    excludeFromContext: true,
    content: "",
    timestamp: now + offset,
    details: {
      runId: "nested-run",
      scopeId: "nested-scope",
      parentToolCallId: id,
      toolCallId: `nested:${id}`,
      toolName: "automations",
      isError,
    },
  });
  return [
    { id: "nested-user", role: "user", content: "Check again tomorrow.", timestamp: now },
    call(
      "add-first",
      "tool_call",
      { id: "openclaw:core:automations", args: { action: "add", jobId: "old-job" } },
      1000,
    ),
    nested("add-first", 12000, true),
    result("add-first", "tool_call", '{"status":"error","error":"job required"}', 12100, true),
    call("describe", "tool_describe", { id: "openclaw:core:automations" }, 12200),
    result("describe", "tool_describe", "add requires job", 18100),
    call(
      "add-retry",
      "tool_call",
      { id: "openclaw:core:automations", args: { action: "add", job: { name: "tomorrow-check" } } },
      18200,
    ),
    nested("add-retry", 56000, false),
    result("add-retry", "tool_call", '{"id":"new-job","enabled":true}', 56200),
    call(
      "record",
      "exec",
      { command: "echo recorded", description: "Record the verification schedule" },
      56300,
    ),
    result("record", "exec", "recorded", 85900),
    {
      id: "nested-final",
      role: "assistant",
      content: "Tomorrow's verification is scheduled.",
      timestamp: now + 86000,
    },
  ];
}

state.runNestedToolHistoryFixture = async () => {
  const sample = nestedToolHistory();
  const reload = async (messages: any[]) => {
    await closeDetails();
    const reads = state.requests.filter((r: any) => r.method === "chat.history").length;
    history = messages;
    state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
    await wait(
      () => state.requests.filter((r: any) => r.method === "chat.history").length > reads,
      "history reload",
    );
    await pause(100);
  };
  const checkSingleTurn = async () => {
    check(
      activityEntries().length === 1,
      `nested metadata must keep one timeline; got ${activityEntries().length}`,
    );
    await expand();
    check(
      titles().length === 4,
      `four outer calls, without duplicate result steps; got ${titles().length}`,
    );
    const statuses = Array.from(details()!.querySelectorAll<HTMLElement>('[data-action="1"]')).map(
      (element) => element.closest("button")?.querySelector<HTMLElement>("[data-st]")?.dataset.st,
    );
    check(
      JSON.stringify(statuses) === JSON.stringify(["error", "ok", "ok", "ok"]),
      `preserve failure/retry outcomes: ${statuses}`,
    );
    check(
      thread().querySelectorAll(".chat-group.is-user").length === 1,
      "nested receipts are not user bubbles",
    );
  };
  await wait(
    () => state.socket && thread()?.textContent?.includes(sample.at(-1).content),
    "cold nested history",
  );
  await checkSingleTurn();
  await reload(sample);
  await checkSingleTurn();
  // The live process must stay singular when final reloads canonical history
  // containing the nested receipts, including its failed first attempt.
  await reload([sample[0]]);
  for (const message of sample) {
    if (message.role === "assistant" && Array.isArray(message.content)) {
      for (const part of message.content)
        if (part.type === "toolCall") {
          tool(part.id, part.name, "start", { args: part.arguments });
        }
    } else if (message.role === "toolResult") {
      tool(message.toolCallId, message.toolName, "result", {
        result: message.content,
        isError: message.isError === true,
      });
    }
  }
  await wait(() => activityEntries().length === 1, "single live process");
  history = sample;
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      runId: "activity-run",
      state: "final",
      message: sample.at(-1),
    },
  });
  await wait(
    () => thread()?.textContent?.includes(sample.at(-1).content),
    "settled nested history",
  );
  await reload(sample);
  await checkSingleTurn();
  const nextReply = "The next request is complete.";
  await reload([
    ...sample,
    {
      id: "custom-hidden",
      role: "custom",
      customType: "fixture.context",
      display: false,
      content: "fixture-hidden-context",
      timestamp: now + 86100,
    },
    {
      id: "custom-visible",
      role: "custom",
      customType: "fixture.note",
      display: true,
      content: "Verification note.",
      timestamp: now + 86200,
    },
    { id: "next-user", role: "user", content: "Now read the report.", timestamp: now + 87000 },
    {
      id: "next-call",
      role: "assistant",
      content: [
        { type: "toolCall", id: "next-read", name: "read", arguments: { path: "/tmp/report.md" } },
      ],
      timestamp: now + 87100,
    },
    {
      id: "next-result",
      role: "toolResult",
      toolCallId: "next-read",
      toolName: "read",
      content: "report",
      timestamp: now + 87200,
    },
    { id: "next-final", role: "assistant", content: nextReply, timestamp: now + 87300 },
  ]);
  await wait(() => thread()?.textContent?.includes(nextReply), "next user turn");
  check(activityEntries().length === 2, "a real user input must still separate the two timelines");
  check(
    thread().querySelectorAll(".chat-group.is-user").length === 2,
    "only real user inputs render as user bubbles",
  );
  check(
    !thread().textContent?.includes("fixture-hidden-context"),
    "custom display:false stays hidden",
  );
  check(thread().textContent?.includes("Verification note."), "visible custom text is preserved");
  await reload(sample);
  await checkSingleTurn();
  check(
    state.requests.every((r: any) => r.method !== "chat.send"),
    "history fixture never dispatches work",
  );
  thread().scrollTop = thread().scrollHeight;
  await pause();
  return {
    language,
    width: innerWidth,
    timelines: 1,
    outerCalls: 4,
    errors: 1,
    liveToHistory: true,
    nextUserTimelines: 2,
    providerCalls: 0,
  };
};

// Compaction follows the real ChatPage WS path, including status-only turns.
state.runCompactionFixture = async () => {
  await wait(
    () => thread()?.textContent?.includes(intro.content) && state.socket,
    "ChatPage history",
  );
  history = [
    intro,
    {
      id: "native-compact-receipt",
      role: "assistant",
      timestamp: now + 1,
      notice: "contextCompacted",
      content: [{ type: "text", text: "Context compacted", semanticType: "contextCompaction" }],
      shoggoth: { sourceEventId: "native-compact-receipt", contextExcluded: true },
    },
    {
      id: "native-renewed-receipt",
      role: "assistant",
      timestamp: now + 2,
      notice: "contextRenewed",
      content: "Context renewed",
    },
    {
      id: "after-native-compaction",
      role: "assistant",
      timestamp: now + 3,
      content: "Saved reply after compaction.",
    },
  ];
  state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
  await wait(
    () => thread().textContent?.includes("Saved reply after compaction."),
    "history after native compaction and renewal",
  );
  check(
    !thread().querySelector(".chat-reset-divider__label") &&
      !thread().textContent?.includes("Context compacted") &&
      !thread().textContent?.includes("Context renewed"),
    "saved maintenance receipts do not create dividers or assistant bubbles",
  );
  const status = (statusKind: string, message?: string, sessionKey = key) =>
    state.socket.emit({
      type: "event",
      event: "chat",
      payload: {
        sessionKey,
        backendId: backend,
        runId: "compaction-run",
        state: "status",
        statusKind,
        text: message,
      },
    });
  const rows = () =>
    Array.from(details()?.querySelectorAll<HTMLButtonElement>("button") ?? []).filter(
      (button) =>
        button.querySelector("[data-st]") &&
        button.textContent?.includes(i18n.t("turnLab.stepStatus")),
    );
  const chips = () =>
    rows().map((button) => button.querySelector<HTMLElement>("[data-st]")!.dataset.st);
  const noToast = () =>
    check(
      !document.querySelector(".chat-toast"),
      "automatic compaction must not create a floating toast",
    );
  status("compacting", "Background compaction", "agent:background-fixture:main");
  await pause();
  noToast();
  check(!entry(), "background compaction must not appear in the active conversation");

  const rawStart = "Compacting context — summarizing earlier conversation so I can continue...";
  status("compacting", rawStart);
  await expand();
  noToast();
  await wait(() => rows().length === 1 && chips()[0] === "running", "running compaction row");
  check(
    rows()[0].textContent?.includes(i18n.t("chat.compactingCtx")),
    "compaction progress uses the UI language",
  );
  check(!rows()[0].textContent?.includes(rawStart), "raw backend wording stays in details");
  rows()[0].click();
  await wait(() => details()?.textContent?.includes(rawStart), "raw progress detail");
  rows()[0].click();
  status("compacting", "Summarizing the remaining messages");
  await pause();
  check(
    rows().length === 1 && chips()[0] === "running",
    "repeated progress stays running in one row",
  );
  noToast();
  status("compacted", "Context compacted: 128k → 48k tokens");
  await wait(() => chips()[0] === "ok", "confirmed compaction completion");
  check(
    rows()[0].textContent?.includes(i18n.t("chat.compactedCtx")),
    "completion uses the UI language",
  );
  noToast();
  status("compacted");
  await pause();
  check(rows().length === 1 && chips()[0] === "ok", "duplicate completion keeps a single row");
  rows()[0].click();
  await wait(() => details()?.textContent?.includes("128k → 48k"), "completion receipt detail");
  rows()[0].click();

  status("compacting", "A new compaction cycle");
  await wait(() => rows().length === 2 && chips()[1] === "running", "new compaction cycle");
  status("compacting", "Still summarizing");
  await pause();
  check(chips().join() === "ok,running", "new cycle does not change the completed cycle");
  const terminal = options.get("terminal") || "error";
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      backendId: backend,
      runId: "compaction-run",
      state: terminal,
      errorMessage: terminal === "error" ? "Fixture compaction failed" : undefined,
    },
  });
  await wait(entry, "terminal compaction activity");
  await wait(
    () => chips()[1] === (terminal === "error" ? "error" : "aborted"),
    "terminal compaction state",
  );
  check(chips()[0] === "ok", "later failure must preserve confirmed completion");
  check(
    !rows()[1].textContent?.includes(i18n.t("chat.compactedCtx")),
    "interrupted compression cannot claim completion",
  );
  noToast();
  check(
    state.requests.every(
      (request: any) => request.method !== "chat.send" && request.method !== "sessions.compact",
    ),
    "automatic status display must not send or replay work",
  );
  const terminalOutcomes = chips();
  // The terminal snapshot survives history refresh and stays separate from the next turn.
  if (terminal === "aborted") {
    await wait(
      () => state.requests.filter((request: any) => request.method === "chat.history").length > 2,
      "terminal history refresh",
    );
    await pause(100);
    await closeDetails();
    await expand();
    await wait(() => chips()[1] === "aborted", "refreshed terminal receipt");
  }
  await closeDetails();
  noToast();

  const nextInput = language === "en" ? "Continue with the next task." : "继续下一个任务。";
  history = [
    intro,
    { id: "compaction-next-user", role: "user", content: nextInput, timestamp: now + 1000 },
  ];
  state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
  await wait(() => thread().textContent?.includes(nextInput), "next canonical user turn");
  status("compacting", "Next turn compaction");
  await expand();
  await wait(
    () => rows().length === 1 && chips()[0] === "running",
    "next turn owns one fresh compaction row",
  );
  noToast();
  thread().scrollTop = thread().scrollHeight;
  await pause(400);
  return {
    backend,
    runtime,
    language,
    width: innerWidth,
    terminal,
    cycles: terminalOutcomes.length,
    outcomes: terminalOutcomes,
    nextTurnSteps: rows().length,
    floatingToast: false,
    providerCalls: 0,
  };
};

// Recorded ACP shapes with synthetic content and timestamps: long execution,
// command-as-title, a bounded-title fallback, and genuine MCP calls.
function nativeLongToolHistory(runId = "activity-run", start = now): any[] {
  const meta = { nativeUiVersion: 1, runId, displayId: `native-run:${runId}` };
  const calls = [
    ["ls -la /tmp/report", { command: "ls -la /tmp/report", cwd: "/tmp/report" }, 125000],
    ["tool", { command: "python3 report.py", cwd: "/tmp/report" }, 194000],
    ["view_file", { path: "/tmp/report.md" }, 115000],
    [
      "mcp__shoggoth__app_state_get",
      { section: "agents", nativeActivityTitle: "shoggoth_app_state_get" },
      600000,
    ],
    ["mcp__other__execute", { command: "python3 other.py" }, 1000],
  ] as const;
  const messages: any[] = [
    { id: `${runId}-user`, role: "user", content: "Check the report.", timestamp: start },
  ];
  let timestamp = start + 1000;
  calls.forEach(([name, args, duration], index) => {
    const id = `${runId}-call-${index}`;
    messages.push({
      id: `${id}-start`,
      role: "assistant",
      timestamp,
      shoggoth: meta,
      content: [{ type: "toolCall", toolCallId: id, toolName: name, arguments: args }],
    });
    timestamp += duration;
    messages.push({
      id: `${id}-result`,
      role: "toolResult",
      timestamp,
      shoggoth: meta,
      content: [
        {
          type: "toolResult",
          toolCallId: id,
          name,
          arguments: args,
          content: index === 1 ? "Fixture command failed" : "done",
          is_error: index === 1,
          durationS: duration / 1000,
        },
      ],
    });
    timestamp += 1000;
  });
  messages.push({
    id: `${runId}-final`,
    role: "assistant",
    timestamp,
    shoggoth: meta,
    content: `Report checked: ${runId}.`,
  });
  return messages;
}

state.runNativeActivityRecoveryFixture = async () => {
  const immersive = options.get("immersive") === "1";
  const surface = () =>
    immersive ? document.querySelector('[data-testid="immersive-chat"]') : thread();
  await wait(
    () => state.socket && surface()?.textContent?.includes(intro.content),
    "initial recovery history",
  );
  const runId = "recovered-run";
  const sample = nativeLongToolHistory(runId, now - 300_000);
  history = sample.slice(0, 4);
  state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
  await wait(
    () => surface()?.textContent?.includes(sample[0].content),
    "saved tools for an active Run",
  );

  // A native watcher sends the WorkRun ID on status. Tool frames carry the
  // session and tool-call ID, including when the renderer joins mid-turn.
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      state: "status",
      statusKind: "running",
      nativeRunId: runId,
      steer: false,
    },
  });
  const call = sample[3].content[0];
  const emitTool = (data: object) =>
    state.socket.emit({
      type: "event",
      event: "session.tool",
      payload: {
        sessionKey: key,
        data: { toolCallId: call.toolCallId, name: call.toolName, args: call.arguments, ...data },
      },
    });
  emitTool({ phase: "update", partialResult: "Still running" });
  await wait(
    () => surface()?.querySelector('[data-live-activity-bubble="activity"]'),
    "live activity after recovery",
  );
  check(
    surface()?.querySelectorAll("[data-chat-activity-preview]").length === 1,
    "one active Run must not render both a history preview and a live preview",
  );
  await expand();
  const saved = i18n.t("turnLab.activity.listDirectory");
  const running = i18n.t("turnLab.activity.runScript", { language: "Python" });
  check(
    titles().filter((title) => title === saved).length === 1 && outcome(saved) === "ok",
    "preserve the history-only result",
  );
  check(
    titles().filter((title) => title === running).length === 1 && outcome(running) === "running",
    "merge the saved call into its live row",
  );

  emitTool({ phase: "result", result: "Fixture command failed", isError: true, durationS: 1 });
  await wait(() => outcome(running) === "error", "result updates the existing live row");
  await closeDetails();
  history = [...sample.slice(0, 5), sample.at(-1)];
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      state: "final",
      message: history.at(-1),
    },
  });
  await wait(
    () => surface()?.textContent?.includes(history.at(-1).content),
    "recovered Run finishes",
  );
  check(
    !surface()?.querySelector("[data-live-activity-bubble], [data-chat-activity-preview]") &&
      activityEntries().length === 1,
    "finished reply has one activity footer",
  );
  await expand();
  check(
    titles().filter((title) => title === saved).length === 1 && outcome(saved) === "ok",
    "saved result survives finalization",
  );
  check(
    titles().filter((title) => title === running).length === 1 && outcome(running) === "error",
    "live result survives finalization",
  );
  return { immersive, language, providerCalls: 0 };
};

// The Gateway's history owner belongs to __openclaw, not to native UI metadata.
// Include a custom tool receipt as well as ordinary assistant/toolResult rows.
function openClawLongToolHistory(runId = "activity-run", start = now): any[] {
  return nativeLongToolHistory(runId, start).map((message, index) => {
    const { shoggoth: _nativeMetadata, id, ...raw } = message;
    return {
      ...raw,
      role: index === 6 ? "custom" : raw.role,
      __openclaw: { id, ...(message.role !== "user" ? { runId } : {}) },
    };
  });
}

state.runOpenClawLongHistoryFixture = state.runNativeLongHistoryFixture = async () => {
  const external = options.get("scenario") === "openclaw-long";
  const makeHistory = external ? openClawLongToolHistory : nativeLongToolHistory;
  const sample = makeHistory();
  const reload = async (messages: any[]) => {
    await closeDetails();
    const reads = state.requests.filter((r: any) => r.method === "chat.history").length;
    history = messages;
    state.socket.emit({ type: "event", event: "session.message", payload: { sessionKey: key } });
    await wait(
      () => state.requests.filter((r: any) => r.method === "chat.history").length > reads,
      "long history reload",
    );
    await pause(100);
  };
  const expected = [
    i18n.t("turnLab.activity.listDirectory"),
    i18n.t("turnLab.activity.runScript", { language: "Python" }),
    `${i18n.t("turnLab.activity.readFile")} · report.md`,
    i18n.t("turnLab.appStateSections.agents"),
    i18n.t("turnLab.activity.externalTool"),
  ];
  const checkSingle = async () => {
    check(
      activityEntries().length === 1,
      `one canonical Run must keep one timeline; got ${activityEntries().length}`,
    );
    await expand();
    check(
      JSON.stringify(titles()) === JSON.stringify(expected),
      `native command and MCP titles: ${JSON.stringify(titles())}`,
    );
    const statuses = Array.from(details()!.querySelectorAll<HTMLElement>('[data-action="1"]')).map(
      (element) => element.closest("button")?.querySelector<HTMLElement>("[data-st]")?.dataset.st,
    );
    check(statuses.join() === "ok,error,ok,ok,ok", `exact completed outcomes: ${statuses}`);
    check(thread().querySelectorAll(".chat-group.is-user").length === 1, "one actual user message");
  };
  await wait(
    () => state.socket && thread()?.textContent?.includes(sample.at(-1).content),
    "cold long native history",
  );
  await checkSingle();
  await reload(sample);
  await checkSingle();
  await reload([sample[0]]);
  for (const message of sample)
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part.type === "toolCall")
        tool(part.toolCallId, part.toolName, "start", { args: part.arguments });
      if (part.type === "toolResult")
        tool(part.toolCallId, part.name, "result", {
          args: part.arguments,
          result: part.content,
          isError: part.is_error,
          durationS: part.durationS,
        });
    }
  await wait(() => activityEntries().length === 1, "one live native timeline");
  await expand();
  check(
    JSON.stringify(titles()) === JSON.stringify(expected),
    "live titles match completed history",
  );
  if (external && innerWidth >= 1000) {
    await closeDetails();
    const enter = Array.from(document.querySelectorAll<HTMLButtonElement>(".chat-headbtn")).find(
      (button) => button.title === i18n.t("chat.immersiveEnter"),
    )!;
    check(enter, "immersive entry exists");
    enter.click();
    await wait(
      () => document.querySelector('[data-testid="immersive-chat"]'),
      "long-turn immersive view",
    );
    await expand();
    await wait(() => titles().length === 5, "immersive retains five tools in the live activity");
    await closeDetails();
  }
  history = sample;
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: { sessionKey: key, runId: "activity-run", state: "final", message: sample.at(-1) },
  });
  if (external && innerWidth >= 1000) {
    await wait(
      () =>
        document
          .querySelector('[data-testid="immersive-chat"]')
          ?.textContent?.includes(sample.at(-1).content),
      "immersive final text",
    );
    document.querySelector<HTMLButtonElement>("[data-exit-immersive]")?.click();
    if (document.querySelector('[data-testid="immersive-chat"]'))
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(
      () => !document.querySelector('[data-testid="immersive-chat"]'),
      "return to ordinary long history",
    );
  }
  await wait(() => thread()?.textContent?.includes(sample.at(-1).content), "native final reply");
  await reload(sample);
  await checkSingle();
  const next = makeHistory("next-run", sample.at(-1).timestamp + 1000);
  await reload([...sample, ...next.slice(1)]);
  check(
    activityEntries().length === 2,
    "different native Runs remain separate even without an intervening user message",
  );
  await reload([...sample, ...next]);
  check(
    activityEntries().length === 2 && thread().querySelectorAll(".chat-group.is-user").length === 2,
    "next user retains its own activity",
  );
  await reload(sample);
  await checkSingle();
  const firstRow = details()!.querySelector<HTMLElement>('[data-action="1"]')!.closest("button")!;
  firstRow.click();
  await wait(
    () => details()!.textContent?.includes("ls -la /tmp/report"),
    "raw command remains available in details",
  );
  firstRow.click();
  check(
    state.requests.every((r: any) => r.method !== "chat.send"),
    "native history fixture never dispatches work",
  );
  thread().scrollTop = thread().scrollHeight;
  await pause();
  return {
    backend,
    runtime,
    language,
    width: innerWidth,
    timelines: 1,
    tools: 5,
    errors: 1,
    liveToHistory: true,
    differentRunTimelines: 2,
    nextUserTimelines: 2,
    providerCalls: 0,
  };
};
