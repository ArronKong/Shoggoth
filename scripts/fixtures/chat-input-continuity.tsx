import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage from "../../app/manage-ui/src/pages/ChatPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import i18n from "../../app/manage-ui/src/i18n";
import immersiveStyles from "../../app/manage-ui/src/pages/immersive/ImmersiveChat.module.css";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

declare const __INPUT_FIXTURE__: { prompts: any[]; receipts: any[][] };
const { prompts, receipts } = __INPUT_FIXTURE__;
const state = window as any,
  now = Date.now(),
  runId = "input-run",
  key = "agent:shoggoth-default:input-fixture";
const immersive = new URLSearchParams(location.search).get("immersive") === "1";
const background = new URLSearchParams(location.search).has("background");
const sessions = [
  {
    key,
    agentId: "shoggoth-default",
    agentName: "Shoggoth",
    backendId: "shoggoth",
    updatedAt: now,
  },
];
const user = {
  id: "user-initial",
  role: "user",
  content: "帮我查询商品并确认订单。",
  timestamp: now,
};
const notes = [
  "先查询门店。",
  "已找到候选门店。",
  "请确认具体门店。",
  "已选门店，开始查询规格。",
  "已核对默认规格。",
  "请确认订单。",
  "按已确认规格创建订单。",
  "订单已生成，核对支付状态。",
];
const toolTitles = ["检查候选门店", "核对商品规格", "核对订单状态"];
const answer =
  "订单已创建，待付款。[微信支付二维码](https://qr.fixture/transfer/qrcode?token=fixture-only)";
const canonical: any[] = [user];
// Exercise public progress on either side of each input within the inline progress limit.
const interactionNotes = new Set([2, 3, 5, 6]);
const rawNote = (index: number) => ({
  id: `note-${index}`,
  role: "assistant",
  timestamp: now + index + 1,
  content: [
    {
      type: "text",
      text: notes[index],
      activity: interactionNotes.has(index),
      segmentId: `note-${index}`,
    },
  ],
  shoggoth: { nativeUiVersion: 1, runId, displayId: `native-run:${runId}` },
});
notes.forEach((_, index) => {
  canonical.push(rawNote(index));
  if (index === 2) canonical.push(...receipts[0]);
  if (index === 5) canonical.push(...receipts[1]);
});
const finalMessage = { id: "answer", role: "assistant", content: answer, timestamp: now + 100 };
canonical.push(finalMessage);
const start = new Date("2026-12-13T16:01:11+08:00").valueOf();
if (background) {
  const clock = Date.now;
  Date.now = () => start + (clock() - now);
}
const task = {
  taskId: "bgt-" + "a".repeat(48),
  sourceRunId: runId,
  title: "研究 Cursor 近期发展",
  status: "running",
  report: "none",
  generation: 1,
  createdAt: start + 61000,
  runtime: "codex",
};
const question = { ...receipts[2][0], timestamp: start + 256000 };
const supplement = { ...receipts[2][1], timestamp: start + 876000 };
const progress = {
  ...rawNote(0),
  timestamp: start + 24000,
  content: "我会先安排近期研究，再设置版本跟踪和月底报告。",
};
const follow = {
  ...rawNote(1),
  timestamp: start + 128000,
  content: "近期研究已在后台运行，月底报告也已排好。",
};
const report = {
  id: "report",
  role: "assistant",
  timestamp: start + 583000,
  content: "**Cursor 近期发展研究已完成。**\n\n已整理近 90 天的主要更新、产品变化和竞品对照。",
  shoggoth: { backgroundTaskReport: { taskId: task.taskId, status: "completed", generation: 1 } },
};
const confirmation = {
  ...rawNote(3),
  timestamp: start + 991000,
  content: "已设好**每 3 天检查一次**，发现新版本才发分析。近期研究报告已发在上方。",
};
const discovery = {
  ...user,
  timestamp: start,
  content: "帮我研究一下 Cursor 最近的发展，发布新版本时分析，每月底给我一份竞争分析报告。",
};
const backgroundHistory: any[] = [];
localStorage.clear();
localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(sessions));
localStorage.setItem("shoggoth.chat.lastActive.v1", key);
localStorage.setItem("shoggoth.chat.immersive.v1", immersive ? "1" : "0");
void i18n.changeLanguage("zh-CN");
window.addEventListener("error", (event) => {
  state.fixtureError = event.error?.stack || event.message;
});
window.addEventListener("unhandledrejection", (event) => {
  state.fixtureError = String(event.reason);
});
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const check = (value: unknown, label: string) => {
  if (!value) throw Error(label);
};
const wait = async (predicate: () => unknown, label: string) => {
  const deadline = Date.now() + 6000;
  while (!predicate()) {
    if (state.fixtureError) throw Error(state.fixtureError);
    if (Date.now() > deadline) throw Error(`Timeout: ${label}`);
    await pause(10);
  }
};
const bodies = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      immersive ? `.${immersiveStyles.md}` : ".chat-thread .chat-bubble",
    ),
  ]
    .flatMap((node) =>
      immersive && node.querySelector(".chat-md")
        ? [...node.querySelectorAll<HTMLElement>(".chat-md")]
        : [node],
    )
    .filter(
      (node) =>
        !node.closest(".chat-prompt") &&
        !node.querySelector("[data-chat-activity-preview]") &&
        node.textContent?.trim(),
    );
const sequence = () =>
  bodies().map((node) => node.textContent!.replace(/●/g, "").replace(/\s+/g, " ").trim());
const thread = () =>
  document.querySelector<HTMLElement>(immersive ? `.${immersiveStyles.thread}` : ".chat-thread")!;
const previews = () => [
  ...thread().querySelectorAll<HTMLElement>('[data-chat-activity-preview][data-status="running"]'),
];
const precedes = (first: HTMLElement, second: HTMLElement) =>
  first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING;
const chat = (status: string, extra: any = {}) =>
  state.socket.emit({
    type: "event",
    event: "chat",
    payload: {
      sessionKey: key,
      runId: state.operationId ?? runId,
      state: status,
      ...extra,
    },
  });
const tool = (index: number, phase: "start" | "result") =>
  state.socket.emit({
    type: "event",
    event: "session.tool",
    payload: {
      sessionKey: key,
      runId,
      data: {
        phase,
        toolCallId: `tool-${index}`,
        name: "shoggoth/memory_search",
        args: { activityTitle: toolTitles[index], query: "fixture" },
        ...(phase === "result" ? { result: "完成" } : {}),
      },
    },
  });
const emitNote = (index: number) => {
  chat("delta", { message: rawNote(index) });
  chat("interim", { message: rawNote(index) });
};
class Socket {
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  constructor() {
    state.socket = this;
    setTimeout(() => this.onopen?.(), 0);
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) });
  }
  send(raw: string) {
    const req = JSON.parse(raw);
    if (req.method === "chat.send") {
      state.sent = req.params.message;
      state.operationId = req.params.idempotencyKey;
      Object.assign(discovery, { idempotencyKey: state.operationId + ":user" });
      setTimeout(() => {
        this.emit({
          type: "res",
          id: req.id,
          ok: true,
          payload: { status: "started", runId: state.operationId },
        });
        chat("accepted");
      }, 0);
      return;
    }
    if (req.method === "chat.respond") {
      const index = prompts.findIndex((prompt) => prompt.requestId === req.params.requestId);
      check(
        req.params.answers.answer === receipts[index][1].content[0].text,
        "the original field answer is submitted once",
      );
      state.replies = (state.replies || 0) + 1;
      // The Runtime can resume before the acknowledgement reaches the renderer.
      chat("promptExpire", { requestId: req.params.requestId });
      if (index === 1) {
        emitNote(6);
        state.earlyNote = true;
      }
      setTimeout(
        () =>
          this.emit({
            type: "res",
            id: req.id,
            ok: true,
            payload: {
              state: "responded",
              run: { id: runId, status: "running" },
              requestId: req.params.requestId,
              messages: background ? [question, supplement] : receipts[index],
            },
          }),
        50,
      );
      return;
    }
    const payload =
      req.method === "chat.operation.get" && req.params.idempotencyKey === state.operationId
        ? {
            status: "found",
            stateAuthority: "native-service",
            admissionAccepted: true,
            run: { id: runId, status: state.completed ? "completed" : "running" },
          }
        : req.method === "sessions.list"
          ? { sessions, hasMore: false }
          : req.method === "agents.list"
            ? { agents: [{ id: "shoggoth-default", name: "Shoggoth", backendId: "shoggoth" }] }
            : req.method === "chat.history"
              ? {
                  messages: background
                    ? [...backgroundHistory]
                    : state.completed
                      ? canonical
                      : [user],
                  hasMore: false,
                  nextCursor: null,
                  sourceId: key,
                }
              : {};
    if (req.method === "chat.history" && state.completed) state.historyReloaded = true;
    setTimeout(() => this.emit({ type: "res", id: req.id, ok: true, payload }), 0);
  }
  close() {
    this.readyState = 3;
  }
}
state.WebSocket = Socket;
state.fetch = async (url: unknown, init?: RequestInit) => {
  const name = String(url);
  if (name.includes("/__api/chat/secrets/prepare"))
    return Response.json({ text: JSON.parse(String(init?.body)).text, references: [], version: 1 });
  const payload =
    background && name.includes("/__api/chat/capabilities")
      ? { attachments: {}, backgroundTasks: true }
      : background && name.includes("/__api/background-tasks?")
        ? { supported: true, tasks: state.dispatched ? [task] : [] }
        : name.includes("/__api/status")
          ? {
              backends: [
                { id: "shoggoth", connected: true, info: { readyAgentIds: ["shoggoth-default"] } },
              ],
            }
          : name.includes("/__api/backends")
            ? { backends: [{ id: "shoggoth", surfaces: { agentHarness: true, chat: true } }] }
            : name.includes("runtime-models")
              ? {
                  selection: {
                    bindingId: "fixture",
                    runtime: "codex",
                    canSwitch: false,
                    candidates: [],
                  },
                  capabilities: { attachments: {}, slash: false, steer: false },
                  models: [],
                  runtimes: [],
                }
              : name.includes("/archive")
                ? { archive: { supported: true, segments: [] } }
                : { items: [], servers: [] };
  return new Response(JSON.stringify(payload), { headers: { "Content-Type": "application/json" } });
};
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <UiProvider>
      <ChatPage />
    </UiProvider>
  </HashRouter>,
);

const bubble = (text: string) => bodies().find((el) => el.textContent?.includes(text));
const card = () => thread().querySelector<HTMLElement>("[data-chat-background-cards] button");
const quote = () => thread().querySelector<HTMLButtonElement>(".chat-quote-ref");
const live = () => thread().querySelector<HTMLTextAreaElement>(".chat-prompt__input");
const order = (...nodes: (HTMLElement | undefined | null)[]) =>
  nodes.every((node, i) => node && (!i || precedes(nodes[i - 1]!, node)));
state.runWaitingFixture = async () => {
  const type = (input: HTMLTextAreaElement, text: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const field = () =>
    document.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea:enabled");
  await wait(
    () => field() && !document.querySelector('[data-testid="chat-history-loading"]'),
    "composer and history ready",
  );
  type(field()!, discovery.content);
  const sendButton = () =>
    document.querySelector<HTMLButtonElement>(
      `[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]:enabled`,
    );
  await wait(sendButton, "send control ready");
  sendButton()!.click();
  await wait(() => state.sent === discovery.content, "the composer starts a live turn");
  const changed = () =>
    state.socket.emit({
      type: "event",
      event: "background.tasks.changed",
      payload: { sessionKey: key },
    });
  chat("interim", { message: progress });
  backgroundHistory.push(discovery, progress);
  state.dispatched = true;
  changed();
  await wait(card, "the card appears under the dispatch");
  chat("interim", { message: follow });
  chat("prompt", { prompt: prompts[2] });
  await wait(live, "the question appears");
  type(live()!, "每3天检查一次");
  backgroundHistory.push(follow, question, report);
  task.report = "delivered";
  task.status = "completed";
  changed();
  await wait(
    () => card()?.dataset.tone === "done" && bubble("近 90 天"),
    "a report can arrive during a live form",
  );
  check(
    order(bubble(progress.content), card(), bubble(follow.content), live(), bubble("近 90 天")),
    "report follows the original prompt",
  );
  check(live()?.value === "每3天检查一次", "report refresh preserves the typed answer");
  thread().scrollTop = thread().scrollHeight;
  await pause(300);
};
state.resumeInput = async () => {
  let reportLost = false;
  const observer = new MutationObserver(() => {
    if (!bubble("近 90 天")) reportLost = true;
  });
  observer.observe(thread(), { childList: true, subtree: true });
  thread().querySelector<HTMLButtonElement>(".chat-prompt__actions .is-primary")!.click();
  await wait(() => quote() && bubble("每3天检查一次"), "accepted input references its question");
  observer.disconnect();
  check(!reportLost, "the report remains visible between prompt expiry and receipt");
  const verify = () => {
    check(
      order(
        bubble(progress.content),
        card(),
        bubble(follow.content),
        bubble(prompts[2].message),
        bubble("近 90 天"),
        quote(),
        bubble("每3天检查一次"),
      ),
      "stable order before and after history handover",
    );
    check(
      quote()?.textContent?.trim() === prompts[2].message,
      "preview contains only the original question",
    );
    check(
      thread().querySelectorAll("[data-chat-background-cards] button").length === 1 &&
        sequence().filter((s) => s.includes("近 90 天")).length === 1,
      "one card and one report",
    );
  };
  verify();
  backgroundHistory.push(supplement, confirmation);
  state.completed = true;
  chat("final", { message: confirmation });
  await wait(
    () =>
      state.historyReloaded &&
      thread().querySelector('[data-excerpt-event="note-3"]') &&
      bubble("发现新版本"),
    "canonical history refresh",
  );
  await pause(200);
  check(!document.querySelector(".chat-verification-banner"), "the native send is acknowledged");
  verify();
  check(
    precedes(bubble("每3天检查一次")!, bubble("发现新版本")!),
    "confirmation follows the user answer",
  );
  const target = thread().querySelector<HTMLElement>(`[data-excerpt-event="${question.id}"]`)!;
  check(target, "the question has a stable event target");
  let jumped = false;
  const scroll = target.scrollIntoView.bind(target);
  target.scrollIntoView = (options) => {
    jumped = true;
    scroll(options);
  };
  quote()!.click();
  check(
    jumped && state.replies === 1,
    "the quote navigates to this event without submitting again",
  );
  await pause(450);
  for (const el of [quote(), bubble("每3天检查一次")]) {
    const rect = el!.getBoundingClientRect(),
      bounds = thread().getBoundingClientRect();
    check(
      rect.left >= Math.max(0, bounds.left) - 1 &&
        rect.right <= Math.min(innerWidth, bounds.right) + 1,
      "the full width of the quote and the answer fits in the thread",
    );
  }
  check(document.documentElement.scrollWidth <= innerWidth, "no page overflow");
  return {
    scenario: "interleaved-report",
    immersive,
    width: innerWidth,
    jumped,
    replies: state.replies,
  };
};

state.runFixture = async () => {
  await wait(() => sequence().includes(user.content), "initial conversation");
  for (let index = 0; index < notes.length; index++) {
    if (!(index === 6 && state.earlyNote)) emitNote(index);
    await wait(() => sequence().includes(notes[index]), `progress ${index}`);
    if ([0, 3, 6].includes(index)) {
      const toolIndex = index / 3;
      tool(toolIndex, "start");
      await wait(
        () => previews()[0]?.textContent?.includes(toolTitles[toolIndex]),
        `live tool ${toolIndex}`,
      );
      tool(toolIndex, "result");
    }
    if (index !== 2 && index !== 5) continue;
    const promptIndex = index === 2 ? 0 : 1;
    chat("prompt", { prompt: prompts[promptIndex] });
    await wait(() => document.querySelector(".chat-prompt__input"), "input card");
    const input = document.querySelector<HTMLTextAreaElement>(".chat-prompt__input")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      promptIndex === 0 ? "门店 A" : "确认下单",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await pause(20);
    const submit = document.querySelector<HTMLButtonElement>(".chat-prompt__actions .is-primary")!;
    check(!submit.disabled, "the input can be submitted");
    submit.click();
    const expectedAnswer = receipts[promptIndex][1].content[0].text;
    await wait(
      () => sequence().includes(expectedAnswer),
      "accepted answer is visible before the turn ends",
    );
    const rows = sequence();
    check(
      rows.indexOf(notes[index]) < rows.indexOf(expectedAnswer),
      "pre-input progress stays before its answer",
    );
    if (promptIndex === 1)
      check(
        rows.indexOf(expectedAnswer) < rows.indexOf(notes[6]),
        "early resumed output stays after its answer",
      );
    const answerBubble = bodies()[rows.indexOf(expectedAnswer)];
    const [preview] = previews();
    check(
      previews().length === 1 && precedes(answerBubble, preview),
      `one live activity bubble follows accepted input ${promptIndex + 1}`,
    );
    if (promptIndex === 1)
      check(
        precedes(bodies()[rows.indexOf(notes[6])], preview),
        "the early resumed progress bubble appears above the live activity",
      );
  }
  const scroller = thread();
  scroller.scrollTop = scroller.scrollHeight;
  const composer = document.querySelector("[data-chat-composer]")!;
  await wait(() => {
    const bubble = previews()[0]?.getBoundingClientRect();
    return (
      bubble &&
      bubble.height > 0 &&
      bubble.top >= scroller.getBoundingClientRect().top &&
      bubble.bottom <= composer.getBoundingClientRect().top
    );
  }, "the live activity is visible at the latest reply");
  previews()[0].click();
  const dialog = () => document.querySelector('[role="dialog"]');
  await wait(
    () => toolTitles.every((title) => dialog()?.textContent?.includes(title)),
    "relocated activity opens the full turn timeline",
  );
  dialog()
    ?.querySelector<HTMLButtonElement>(`button[aria-label="${i18n.t("common.close")}"]`)
    ?.click();
  await wait(() => !dialog(), "activity details close");
  chat("delta", { replyPhase: "final_answer", message: finalMessage });
  await wait(
    () => sequence().some((text) => text.includes("订单已创建，待付款")),
    "streamed answer",
  );
  check(previews().length === 0, "the final answer takes over from live activity");
  await pause(100);
  const before = sequence();
  check(
    notes.every((note) => before.filter((text) => text === note).length === 1),
    "all eight public progress bubbles remain exactly once",
  );
  state.completed = true;
  chat("final", { message: finalMessage });
  await wait(() => state.historyReloaded, "canonical history refresh");
  await pause(150);
  const after = sequence();
  check(
    !thread().querySelector(".chat-quote-ref"),
    "adjacent form answers do not repeat the question",
  );
  check(
    JSON.stringify(before) === JSON.stringify(after),
    `completion preserves every body and its order: ${JSON.stringify({ before, after })}`,
  );
  check(state.replies === 2, "each response is sent once");
  const image = document.querySelector<HTMLImageElement>(".markdown-qr-preview")!;
  check(image, "the final payment link has an inline image");
  image.scrollIntoView({ block: "center" });
  await wait(() => image.complete && image.naturalWidth > 0, "QR preview loaded");
  image.click();
  await wait(() => document.querySelector(".chat-lightbox"), "the actual chat lightbox opens");
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(() => !document.querySelector(".chat-lightbox"), "lightbox closes");
  check(document.documentElement.scrollWidth <= innerWidth, "no page overflow");
  return {
    passed: true,
    immersive,
    width: innerWidth,
    progressBubbles: 8,
    inputBoundaries: 2,
    relocatedActivity: true,
    unchangedOrder: true,
    earlyResume: true,
    qrLightbox: true,
  };
};

// Runtimes without a commentary phase keep the text before a request in the
// live bubble. The card, its answer and the resumed reply follow that text, and
// a long reply opens at its first item.
state.runUnphasedFixture = async () => {
  await wait(() => sequence().includes(user.content), "initial conversation");
  const ask = "帮我规划一个15天新疆旅游行程";
  const field = () => document.querySelector<HTMLTextAreaElement>("[data-chat-composer] textarea");
  await wait(() => field() && !field()!.disabled, "composer ready");
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field()!, ask);
  field()!.dispatchEvent(new Event("input", { bubbles: true }));
  const sendButton = () =>
    document.querySelector<HTMLButtonElement>(
      `[data-send-entry="${immersive ? "immersiveButton" : "composerButton"}"]:enabled`,
    );
  await wait(sendButton, "send control ready");
  sendButton()!.click();
  await wait(() => state.sent === ask, "the composer sent the request");
  const first = "我先确认一下有没有合适的行程规划流程。";
  const second = Array.from(
    { length: 14 },
    (_, index) =>
      `第 ${index + 1} 段：新疆 15 天最关键的是季节和进出城市，不同答案会完全改变路线。`,
  ).join("\n\n");
  const reply = (text: string) =>
    chat("delta", { message: { role: "assistant", content: [{ type: "text", text }] } });
  reply(first);
  await wait(() => sequence().some((text) => text.startsWith(first)), "first unphased text");
  tool(0, "start");
  tool(0, "result");
  reply(`${first}${second}`);
  chat("prompt", { prompt: prompts[0] });
  await wait(() => document.querySelector(".chat-prompt__input"), "input card");
  await pause(200);
  const card = thread().querySelector<HTMLElement>(".chat-prompt")!;
  const textBubble = bodies().find((node) => node.textContent?.includes("第 14 段"))!;
  check(textBubble && precedes(textBubble, card), "the card follows the text written before it");
  const scroller = thread();
  const firstReply = bodies().find((node) => node.textContent?.includes(first))!;
  const contentTop =
    scroller.getBoundingClientRect().top +
    (parseFloat(getComputedStyle(scroller).getPropertyValue("--chat-fade-top")) || 0);
  const offset = firstReply.getBoundingClientRect().top - contentTop;
  const below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
  check(
    below > 80 && Math.abs(offset - 24) <= 30,
    `a long reply opens at its first item: ${JSON.stringify({ offset, below })}`,
  );
  const input = document.querySelector<HTMLTextAreaElement>(".chat-prompt__input")!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
    input,
    "门店 A",
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await pause(20);
  document.querySelector<HTMLButtonElement>(".chat-prompt__actions .is-primary")!.click();
  const expectedAnswer = receipts[0][1].content[0].text;
  await wait(() => sequence().includes(expectedAnswer), "accepted answer");
  const resumed = "好的，下面是按北疆环线整理的逐日行程。";
  reply(`${first}${second}${resumed}`);
  await wait(() => sequence().includes(resumed), "resumed reply");
  const rows = sequence();
  const textRow = rows.findIndex((text) => text.includes("第 14 段"));
  check(
    textRow >= 0 && textRow < rows.indexOf(expectedAnswer),
    `text before the request stays above the answer: ${JSON.stringify(rows)}`,
  );
  check(
    rows.indexOf(expectedAnswer) < rows.indexOf(resumed),
    "the resumed reply follows the answer",
  );
  check(
    rows.filter((text) => text.includes(first)).length === 1,
    "the resumed bubble does not repeat earlier text",
  );
  check(state.replies === 1, "the response is sent once");
  return {
    passed: true,
    scenario: "unphased",
    immersive,
    width: innerWidth,
    offset: Math.round(offset),
  };
};
