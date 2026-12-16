import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage from "../../app/manage-ui/src/pages/ChatPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import ScrollbarProvider from "../../app/manage-ui/src/components/ScrollbarProvider";
import { FALLBACK_BACKEND_DESCRIPTORS } from "../../app/manage-ui/src/lib/backends";
import i18n from "../../app/manage-ui/src/i18n";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

const state = window as any;
const layout = new URLSearchParams(location.search).get("layout") || "standard";
const immersive = layout === "immersive";
const coderId = "hermes-coder";
const writerId = "hermes-writer";
const keyOf = (id: string, session: string) => `agent:${id}:${session}`;
const coderPlaceholder = keyOf(coderId, "main");
const coderReal = keyOf(coderId, "real");
const writerKey = keyOf(writerId, "notes");
const now = Date.now();
const draft = "请保留这段草稿，重连后继续检查列表加载状态。";
const agents = [
  { id: writerId, name: "Writer · 文案助理", backendId: "hermes" },
  { id: coderId, name: "Coder", backendId: "hermes" },
  { id: "hermes-research", name: "Research · 资料助理", backendId: "hermes" },
  { id: "hermes-default", name: "Hermes", backendId: "hermes" },
];
const onlineIds = agents.filter(({ id }) => id !== coderId).map(({ id }) => id);
const alwaysOnline = [
  {
    key: writerKey,
    agentId: writerId,
    updatedAt: now - 3 * 60_000,
    lastMessagePreview: "新的产品介绍已整理完成。",
  },
  {
    key: keyOf("hermes-research", "brief"),
    agentId: "hermes-research",
    updatedAt: now - 17 * 60_000,
    lastMessagePreview: "找到 3 份参考资料。",
  },
  {
    key: keyOf("hermes-default", "brief"),
    agentId: "hermes-default",
    updatedAt: now - 40 * 60_000,
    lastMessagePreview: "今天的工作安排已更新。",
  },
].map((row) => ({ ...row, backendId: "hermes", model: "gpt-5.4", modelProvider: "openai" }));
let connected = false;
let offlineRows = false;
let staleReadyStatus = true;
let pending: ((response: Response) => void) | null = null;
let fixtureError: unknown;
const calls: string[] = [];
const historyReads: string[] = [];
const events: unknown[] = [];
let socket: FixtureSocket | undefined;
const rows = () => [
  ...alwaysOnline,
  {
    key: connected ? coderReal : coderPlaceholder,
    agentId: coderId,
    backendId: "hermes",
    model: "gpt-5.4",
    modelProvider: "openai",
    agentName: "Coder",
    ...(connected
      ? { updatedAt: now, lastMessagePreview: "定位结果已整理，可以继续排查。" }
      : { updatedAt: null, ...(offlineRows ? { agentOffline: true } : {}) }),
  },
];
const histories = {
  [writerKey]: [
    {
      id: "writer-1",
      role: "assistant",
      timestamp: now - 3 * 60_000,
      content: "新的产品介绍已整理完成。你可以继续调整面向新用户的第一段。",
    },
  ],
  [coderReal]: [
    {
      id: "coder-1",
      role: "user",
      timestamp: now - 2 * 60_000,
      content: "帮我看看为什么项目列表加载时会闪一下空状态。",
    },
    {
      id: "coder-2",
      role: "assistant",
      timestamp: now - 60_000,
      content:
        "定位结果已整理，可以继续排查。\n\n列表在请求完成前把「等待数据」当成了「没有项目」。我已找到负责渲染空状态的分支，下一步可以加一条回归测试，覆盖首次加载和重新刷新。",
    },
  ],
} as Record<string, object[]>;

localStorage.clear();
localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(rows()));
localStorage.setItem("shoggoth.chat.lastActive.v1", immersive ? coderPlaceholder : writerKey);
localStorage.setItem("shoggoth.chat.immersive.v1", immersive ? "1" : "0");
document.documentElement.setAttribute("data-theme", immersive ? "dark" : "light");
void i18n.changeLanguage("zh-CN");
window.addEventListener("error", (event) => {
  fixtureError = event.error?.stack || event.message;
});
window.addEventListener("unhandledrejection", (event) => {
  fixtureError = event.reason;
});

class FixtureSocket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    socket = this;
    setTimeout(() => this.onopen?.(), 0);
  }
  emit(frame: object) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  send(raw: string) {
    const query = JSON.parse(raw);
    let payload: unknown = {};
    switch (query.method) {
      case "agents.list":
        payload = { agents };
        break;
      case "sessions.list":
        payload = { sessions: rows(), hasMore: false };
        break;
      case "chat.history": {
        const key = query.params.sessionKey;
        historyReads.push(key);
        payload = {
          messages: histories[key] || [],
          hasMore: false,
          nextCursor: null,
          sourceId: key,
        };
        break;
      }
      case "chat.send":
      case "sessions.patch":
      case "sessions.delete":
      case "sessions.reset":
      case "sessions.create":
        events.push(query);
        throw Error("Unrequested fixture mutation");
    }
    setTimeout(() => this.emit({ type: "res", id: query.id, ok: true, payload }), 0);
  }
  close() {
    this.readyState = 3;
  }
}
state.WebSocket = FixtureSocket;
const json = (payload: unknown, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
window.fetch = async (input, init) => {
  const url = new URL(String(input), location.origin);
  if (init?.method === "POST" && url.pathname.endsWith("/reconnect")) {
    calls.push(url.pathname + url.search);
    return new Promise<Response>((resolve) => {
      pending = resolve;
    });
  }
  if (url.pathname === "/__api/status")
    return json({
      backends: [
        {
          id: "hermes",
          name: "Hermes",
          connected: true,
          info: {
            readyAgentIds: connected || staleReadyStatus ? [...onlineIds, coderId] : onlineIds,
            reconnectableAgentIds: connected || staleReadyStatus || pending ? [] : [coderId],
            connectingAgentIds: pending ? [coderId] : [],
          },
        },
      ],
    });
  if (url.pathname === "/__api/backends")
    return json({
      backends: FALLBACK_BACKEND_DESCRIPTORS.filter((row) => row.id === "hermes").map((row) => ({
        ...row,
        surfaces: { ...row.surfaces, agentReconnect: true },
      })),
    });
  if (url.pathname === "/__api/chat/cache-scope")
    return json({ backendId: "hermes", cacheScope: "isolated-reconnect" });
  if (url.pathname === "/__api/agents") return json({ agents });
  if (url.pathname.includes("/group-chats")) return json({ groups: [], enabled: false });
  if (url.pathname.startsWith("/__api/connectors/mcp/")) return json({ items: [] });
  if (url.pathname.endsWith("/archive"))
    return json({ archive: { supported: false, segments: [] } });
  return json({});
};

const noticeSelector = `[data-testid="chat-agent-reconnect-notice"]`;
const scope = () =>
  immersive
    ? document.querySelector('[data-testid="immersive-chat"]')
    : document.querySelector(".chat-shell");
const notice = () =>
  Array.from(scope()?.querySelectorAll(noticeSelector) || []).find(
    (node) => node.getClientRects().length,
  );
const retryButton = () => notice()?.querySelector("button");
const composer = () =>
  Array.from(scope()?.querySelectorAll("textarea") || []).find(
    (node) => node.getClientRects().length,
  );
const sendButton = () =>
  scope()?.querySelector<HTMLButtonElement>(
    `[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]`,
  );
const sidebar = (id: string) =>
  document.querySelector<HTMLButtonElement>(`.chat-agent[title="${id}"]`);
const check = (ok: unknown, detail: string) => {
  if (!ok) throw Error(detail);
};
const wait = async (predicate: () => unknown, label: string) => {
  const deadline = performance.now() + 5500;
  while (!predicate()) {
    if (fixtureError) throw Error(String(fixtureError));
    if (performance.now() > deadline) throw Error(label);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};

createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <UiProvider>
      <ScrollbarProvider />
      <ChatPage />
    </UiProvider>
  </HashRouter>,
);
state.fixtureStep = async (key: string) => {
  if (key === "offline") {
    await wait(() => sidebar(coderId) && sidebar(writerId), "Agent roster missing");
    if (!immersive) {
      sidebar(writerId)!.click();
      await wait(
        () =>
          sidebar(writerId)?.classList.contains("is-active") &&
          scope()?.textContent?.includes("你可以继续调整面向新用户的第一段"),
        "The healthy sibling Agent must remain usable",
      );
    }
    if (!sidebar(coderId)?.classList.contains("is-active")) sidebar(coderId)!.click();
    await wait(
      () => sidebar(coderId)?.classList.contains("is-active") && composer(),
      "Coder composer missing",
    );
    const input = composer()!;
    const setNativeValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!
      .set!;
    setNativeValue.call(input, draft);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(
      () => sendButton()?.disabled === false,
      "Ready Coder should allow sending in the control case",
    );
    offlineRows = true;
    socket!.emit({ type: "event", event: "agents.changed", payload: {} });
    await wait(
      () =>
        sendButton()?.disabled === true &&
        sidebar(coderId)?.dataset.agentState === "connecting" &&
        retryButton()?.disabled === true,
      "An offline session row must close the send gate while awaiting current status",
    );
    composer()!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
    sendButton()!.click();
    check(composer()?.value === draft, "A blocked send must preserve the draft");
    check(events.length === 0, "An offline row must prevent both keyboard and button sends");
    staleReadyStatus = false;
    window.dispatchEvent(new Event("focus"));
    await wait(() => notice()?.textContent?.includes("Coder 已离线"), "Offline warning missing");
    check(!retryButton()?.disabled, "Offline Agent should offer reconnect");
  } else if (key === "connecting") {
    retryButton()!.click();
    await wait(
      () =>
        pending && retryButton()?.disabled && sidebar(coderId)?.dataset.agentState === "connecting",
      "Reconnect request did not show the connecting state",
    );
    check(calls.length === 1, "First click should post once");
  } else if (key === "failed") {
    const reject = pending!;
    pending = null;
    reject(json({ code: "AGENT_RECONNECT_FAILED", error: "Agent reconnect failed" }, 503));
    await wait(
      () =>
        notice()?.textContent?.includes("无法重新连接 Coder") &&
        !retryButton()?.disabled &&
        sidebar(coderId)?.dataset.agentState === "offline",
      "Failed reconnect should remain retryable",
    );
  } else if (key === "recovered") {
    retryButton()!.click();
    await wait(() => pending && retryButton()?.disabled, "Second click did not retry");
    const resolve = pending!;
    pending = null;
    connected = true;
    resolve(json({ connected: true }));
    await wait(
      () => !notice() && sidebar(coderId) && !sidebar(coderId)!.hasAttribute("data-agent-state"),
      "Coder did not return to ready",
    );
    await wait(
      () =>
        scope()?.textContent?.includes("定位结果已整理，可以继续排查。") &&
        historyReads.includes(coderReal),
      "The recovered Agent did not open the canonical transcript",
    );
    check(
      composer()?.value === draft,
      "Composer draft must follow the temporary main row into the canonical session",
    );
    await wait(
      () => sendButton()?.disabled === false,
      "Recovered Agent should allow sending the retained draft",
    );
    check(calls.length === 2, "Exactly two reconnect attempts expected");
  } else throw Error(`Unknown fixture state ${key}`);

  for (const id of onlineIds) {
    check(
      sidebar(id) && !sidebar(id)!.hasAttribute("data-agent-state"),
      `Sibling Agent ${id} stopped being ready`,
    );
  }
  check(
    calls.every((call) => call === "/__api/agents/hermes-coder/reconnect?backend=hermes"),
    "Only the scoped Coder endpoint may receive a write",
  );
  check(events.length === 0, "Reconnect attempted a chat or session mutation");
  return {
    layout,
    state: key,
    onlineAgents: onlineIds,
    reconnectRequests: [...calls],
    ...(key === "offline" ? { staleStatusSendBlocked: true } : {}),
    ...(key === "recovered" ? { recoveredSession: coderReal, draftPreserved: true } : {}),
  };
};
