import { createChatReadStateFixture } from "./chat-read-state";
import { checkThreadEdges } from "./chat-thread-edges";
import React from "react";
import { createRoot } from "react-dom/client";
import { HashRouter } from "react-router-dom";
import ChatPage, {
  chatHistoryPageStart,
  chatHistoryWindow,
} from "../../app/manage-ui/src/pages/ChatPage";
import { UiProvider } from "../../app/manage-ui/src/components/ui";
import ScrollbarProvider from "../../app/manage-ui/src/components/ScrollbarProvider";
import { runPageRefresh } from "../../app/manage-ui/src/lib/page-refresh";
import i18n from "../../app/manage-ui/src/i18n";
import "../../app/manage-ui/src/styles.css";
import "../../app/manage-ui/src/manage-skin.css";

declare const __HISTORY_CASES__: Array<{
  id: string;
  key: string;
  agentId: string;
  backendId: string;
  name: string;
}>;
declare const __HISTORY_NAVIGATION_PREVIEW__: boolean;
const state = window as any,
  cases = __HISTORY_CASES__,
  now = 1800000000000;
const sessions = cases.map((row) => ({
  key: row.key,
  agentId: row.agentId,
  agentName: row.name,
  backendId: row.backendId,
  updatedAt: now,
}));
localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(sessions));
localStorage.setItem(
  "shoggoth.chat.lastActive.v1",
  cases[__HISTORY_NAVIGATION_PREVIEW__ ? 2 : 0].key,
);
localStorage.setItem("shoggoth.chat.immersive.v1", "0");
// These are already-read conversations: opening unread history intentionally
// pages to its first unread reply (covered by chat-cron-display-ui instead).
localStorage.setItem(
  "shoggoth.chat.sessionUnread.v2",
  JSON.stringify({
    since: now - 1000,
    read: Object.fromEntries(cases.map((row) => [row.key, now + 1_000_000])),
    replies: {},
  }),
);
const readStateFixture = createChatReadStateFixture(
  now - 1000,
  Object.fromEntries(cases.map((row) => [row.key, now + 1_000_000])),
);
const historyFetch = window.fetch.bind(window);
window.fetch = async (input, init) => readStateFixture(input, init) || historyFetch(input, init);
void i18n.changeLanguage("zh-CN");
window.addEventListener("error", (event) => {
  state.fixtureError = event.error?.stack || event.message;
});
window.addEventListener("unhandledrejection", (event) => {
  state.fixtureError = String(event.reason?.stack || event.reason);
});
const select = (key: string) =>
  window.dispatchEvent(new CustomEvent("openclaw:open-chat-session", { detail: key }));
const control = async (key: string, action: string) => {
  const response = await fetch(`/fixture/control?${new URLSearchParams({ key, action })}`, {
    method: "POST",
  });
  if (!response.ok) throw Error("fixture control failed");
};
createRoot(document.getElementById("root")!).render(
  <HashRouter>
    <UiProvider>
      <ScrollbarProvider />
      {__HISTORY_NAVIGATION_PREVIEW__ ? (
        <div className="content">
          <ChatPage />
        </div>
      ) : (
        <>
          <div className="history-fixture-toolbar">
            <strong>隔离历史分页验收</strong>
            {cases.map((row) => (
              <button key={row.key} type="button" onClick={() => select(row.key)}>
                {row.name}
              </button>
            ))}
            <button type="button" onClick={() => void runPageRefresh("/chat")}>
              刷新
            </button>
            <span>181 条正文 · 工具、思考、心跳及隐藏输入</span>
          </div>
          <ChatPage />
        </>
      )}
    </UiProvider>
  </HashRouter>,
);

const pause = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));
const frame = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );
const check = (condition: unknown, label: string) => {
  if (!condition) throw Error(label);
};
const thread = () => document.querySelector<HTMLElement>(".chat-thread")!;
const count = (id: string, element: Element = thread()) =>
  new Set(element?.textContent?.match(new RegExp(`HIST_${id}_\\d{3}`, "g")) ?? []).size;
const wait = async (predicate: () => unknown, label: string) => {
  const deadline = Date.now() + 15000;
  while (!predicate()) {
    if (state.fixtureError) throw Error(state.fixtureError);
    if (Date.now() > deadline)
      throw Error(`Timed out ${label}; current text: ${thread()?.textContent?.slice(0, 450)}`);
    await pause(15);
  }
  await frame();
};
const pageRetry = () =>
  thread().querySelector<HTMLButtonElement>('[data-testid="chat-history-earlier-retry"]');
const boundaryNote = (element: Element = thread()) =>
  element.querySelector<HTMLElement>('[data-testid="chat-history-complete"]');
const wheel = (element: HTMLElement, deltaY: number) =>
  element.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
const scrollToTop = async (element: HTMLElement = thread()) => {
  element.scrollTo({ top: 0, behavior: "instant" });
  await frame();
};
const checkQuiet = (label: string, element: Element = thread()) => {
  check(
    !element.querySelector(".chat-archive-bar"),
    `${label}: unexpected history control before user input`,
  );
};
async function checkHistoryBoundary(label: string, element: HTMLElement = thread()) {
  check(!boundaryNote(element), `${label}: boundary hidden before user overscroll`);
  if (element.scrollHeight > element.clientHeight + 50) {
    element.scrollTop = 40;
    element.dispatchEvent(new Event("scroll"));
    await frame();
    wheel(element, -10);
    await frame();
    check(!boundaryNote(element), `${label}: near the top is not the boundary`);
    if (element.matches(".chat-thread")) {
      element.scrollTop = 16;
      await frame();
      checkThreadEdges(
        element,
        matchMedia("(prefers-reduced-motion: reduce)").matches ? 1 : 0.5,
        1,
      );
    }
  }
  element.scrollTop = 0;
  element.dispatchEvent(new Event("scroll"));
  await frame();
  check(!boundaryNote(element), `${label}: programmatic scroll must not reveal the boundary`);
  wheel(element, 20);
  await frame();
  check(!boundaryNote(element), `${label}: downward input must not reveal the boundary`);
  wheel(element, -20);
  await wait(() => !!boundaryNote(element), `${label}: upward overscroll reveals the boundary`);
  check(
    element.querySelectorAll(".chat-archive-bar.is-note").length === 1,
    `${label}: one combined boundary note`,
  );
  check(
    boundaryNote(element)?.textContent === "没有更早的消息",
    `${label}: combined boundary wording`,
  );
  await pause(100);
  await frame();
  check(
    !!boundaryNote(element) && element.scrollTop <= 1,
    `${label}: boundary remains visible at the top`,
  );
  if (element.matches(".chat-thread"))
    checkThreadEdges(element, 0, element.scrollHeight > element.clientHeight ? 1 : 0);
  wheel(element, 20);
  await frame();
  check(!boundaryNote(element), `${label}: downward input hides the boundary`);
  wheel(element, -20);
  await wait(() => !!boundaryNote(element), `${label}: repeated overscroll works`);
  if (element.scrollHeight > element.clientHeight + 50) {
    element.scrollTop = 40;
    element.dispatchEvent(new Event("scroll"));
    await frame();
    check(!boundaryNote(element), `${label}: leaving the top hides the boundary`);
  } else {
    wheel(element, 20);
    await frame();
  }
}
const stats = async () => (await fetch("/fixture/stats")).json();
state.runSearchJumpFixture = async () => {
  const row = cases[2],
    initial = cases[3];
  select(initial.key);
  await wait(
    () => count(initial.id) === 50 && thread().dataset.historyLoaded === "true",
    "search starts in a different session",
  );
  const marker = (number: string) => `HIST_${row.id}_${number}`;
  const bubble = (number: string) =>
    Array.from(thread().querySelectorAll<HTMLElement>(".chat-bubble")).find((node) =>
      node.textContent?.startsWith(marker(number)),
    );
  const search = async (number: string) => {
    document.querySelector<HTMLButtonElement>(".chat-aside__search")!.click();
    await wait(
      () => !!document.querySelector(".chat-global-search input"),
      "global chat search opened",
    );
    const input = document.querySelector<HTMLInputElement>(".chat-global-search input")!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      marker(number),
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(() => !!document.querySelector(".chat-global-search__item"), `search hit ${number}`);
    document.querySelector<HTMLButtonElement>(".chat-global-search__item")!.click();
    await wait(
      () => !!bubble(number) && !document.querySelector(".chat-global-search input"),
      `message ${number} is loaded`,
    );
    await pause(650);
    await frame();
    const target = bubble(number)!.getBoundingClientRect();
    const top = document.querySelector(".chat-topdock")!.getBoundingClientRect().bottom;
    const bottom = document.querySelector(".chat-botdock")!.getBoundingClientRect().top;
    check(
      target.top >= top - 2 && target.top < bottom,
      `search ${number}: message top ${Math.round(target.top)} outside visible chat ${Math.round(top)}–${Math.round(bottom)}`,
    );
    check(
      bubble(number)!.parentElement?.hasAttribute("data-chat-message-located"),
      `search ${number}: highlights the hit`,
    );
  };
  await search("175"); // Open the native session from another agent.
  const reads = async () =>
    (await stats()).requests.filter((request: any) => request.key === row.key).length;
  const before = await reads();
  await search("166"); // An already loaded user message in the same session.
  check((await reads()) === before, "same-session search reuses visible history");
  check(!bubble("073"), "older search target starts outside the loaded window");
  await search("073"); // An older assistant reply with a large Markdown layout.
  await search("166"); // Both hits are now loaded in the same history window.
  document.querySelector<HTMLButtonElement>(".chat-jump")!.click();
  await wait(
    () => count(row.id) === 50 && thread().dataset.historyLoaded === "true",
    "return from the search window to recent history",
  );
  return { crossSession: true, sameSession: true, olderReply: true };
};
state.runColdHistoryFixture = async () => {
  const row = cases[0];
  let unavailableReads = 0;
  for (let attempt = 0; attempt < 150 && !unavailableReads; attempt++) {
    unavailableReads = (await stats()).unavailableHistoryReads;
    if (!unavailableReads) await pause();
  }
  check(unavailableReads > 0, "first history read encountered an unavailable Service");
  await wait(
    () => !!thread()?.querySelector('[data-testid="chat-history-loading"]'),
    "cold start history loader",
  );
  checkThreadEdges(thread(), 0, 0);
  check(
    !thread().querySelector('[data-testid="chat-history-retry"]'),
    "cold start does not show a history error",
  );
  await control(row.key, "service-ready");
  await wait(
    () => count(row.id) === 50 && thread().dataset.historyLoaded === "true",
    "automatic history recovery",
  );
  check(
    !thread().querySelector(
      '[data-testid="chat-history-loading"], [data-testid="chat-history-retry"]',
    ),
    "loaded history clears startup UI",
  );
  return { unavailableReads, loaded: 50 };
};
const visibleAnchor = (element: HTMLElement, selector: string) => {
  const bounds = element.getBoundingClientRect();
  const node = Array.from(element.querySelectorAll<HTMLElement>(selector)).find((node) => {
    const rect = node.getBoundingClientRect();
    return (
      /HIST_/.test(node.textContent || "") && rect.bottom > bounds.top && rect.top < bounds.bottom
    );
  });
  return node
    ? {
        marker: node.textContent!.match(/HIST_\w+_\d{3}/)![0],
        top: node.getBoundingClientRect().top,
      }
    : null;
};
async function earlier(
  id: string,
  expected: number,
  element: HTMLElement = thread(),
  immersive = false,
  keyboard = false,
) {
  await pause(160);
  await scrollToTop(element);
  check(
    element.scrollTop < 60,
    `${id}: scrolled to the history boundary (scrollTop=${element.scrollTop})`,
  );
  const selector = immersive ? "[data-immersive-message]" : ".chat-bubble";
  const anchor = visibleAnchor(element, selector);
  if (keyboard) {
    element.focus({ preventScroll: true });
    check(document.activeElement === element, `${id}: keyboard can focus the message list`);
    element.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp", bubbles: true }));
  } else if (pageRetry() && !immersive) pageRetry()!.click();
  else wheel(element, -20);
  await wait(() => count(id, element) === expected, `${id}: ${expected} visible messages`);
  await pause(120);
  await frame();
  if (anchor) {
    const node = Array.from(element.querySelectorAll<HTMLElement>(selector)).find((node) =>
      node.textContent?.includes(anchor.marker),
    );
    check(
      node && Math.abs(node.getBoundingClientRect().top - anchor.top) < 8,
      `${id}: prepend moved visible anchor by ${node ? node.getBoundingClientRect().top - anchor.top : "missing"}px`,
    );
  }
  return !!anchor;
}
state.runNewSessionHistoryFixture = async () => {
  const results = [];
  for (const row of cases.slice(0, 3)) {
    select(row.key);
    await wait(
      () => count(row.id) === 50 && thread().dataset.historyLoaded === "true",
      `${row.id}: parent history`,
    );
    const input = document.querySelector<HTMLTextAreaElement>(".chat-composer textarea")!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
      input,
      "/new",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await wait(
      () =>
        !document.querySelector<HTMLButtonElement>('[data-send-entry="composerButton"]')?.disabled,
      `${row.id}: composer ready for /new`,
    );
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await frame();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true }),
    );
    let created: any;
    for (let attempt = 0; attempt < 150; attempt++) {
      created = (await stats()).created.find((item: any) => item.agentId === row.agentId);
      if (created && localStorage.getItem("shoggoth.chat.lastActive.v1") === created.key) break;
      await pause();
    }
    check(
      created && localStorage.getItem("shoggoth.chat.lastActive.v1") === created.key,
      `${row.id}: /new opens canonical session; created=${JSON.stringify(created)}; ${document.querySelector(".chat-shell")?.textContent?.slice(-800)}`,
    );
    await pause(400);
    await frame();
    const checkEmpty = (element: Element = thread()) => {
      check(
        !element.querySelector(".chat-archive-bar"),
        `${row.id}: new session contains a history status: ${element.textContent}`,
      );
      check(
        !element.querySelector(".chat-bubble, [data-immersive-message]"),
        `${row.id}: new session inherited old messages`,
      );
    };
    checkEmpty();
    document.querySelector<HTMLButtonElement>('[data-testid="chat-immersive-enter"]')!.click();
    await wait(
      () => !!document.querySelector("[data-glass-clip]"),
      `${row.id}: empty immersive view`,
    );
    checkEmpty(document.querySelector("[data-glass-clip]")!);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await wait(() => !document.querySelector("[data-glass-clip]"), `${row.id}: exit immersive`);
    select(row.key);
    await wait(() => count(row.id) === 50, `${row.id}: old history preserved`);
    select(created.key);
    await wait(() => count(row.id) === 0, `${row.id}: reopen empty session`);
    await pause(400);
    checkEmpty();
    if (row.id === "hermes")
      check(
        !(await stats()).requests.some((request: any) => request.key === created.key),
        "fresh Hermes history must not query its unpersisted transcript",
      );
    await control(created.key, "append");
    await wait(
      () => count(row.id) === 1 && thread().dataset.historyLoaded === "true",
      `${row.id}: first persisted message loads normally`,
    );
    checkQuiet(`${row.id}: short session`);
    await checkHistoryBoundary(`${row.id}: short session`);
    if (row.id === "openclaw") {
      await control(created.key, "short-archive");
      const before = (await stats()).archiveRequests;
      select(row.key);
      await wait(() => count(row.id) === 50, "open a long thread before reopening the short one");
      select(created.key);
      await wait(
        () => count(row.id) === 1 && thread().dataset.historyLoaded === "true",
        "reopen a short reset thread",
      );
      await pause(400);
      checkQuiet("short reset thread");
      check(
        count("archive") === 0 && (await stats()).archiveRequests === before,
        "opening a short reset thread must not probe its archive",
      );
      wheel(thread(), 20);
      await frame();
      checkQuiet("downward input on short reset thread");
      check(
        (await stats()).archiveRequests === before,
        "downward input must not probe the archive",
      );
      wheel(thread(), -20);
      wheel(thread(), -20);
      await wait(
        () => count("archive") === 50,
        "upward input loads archive from non-overflowing reset thread",
      );
      check(
        (await stats()).archiveRequests === before + 1 && !boundaryNote(),
        "an upward burst loads one archive page",
      );
    }
    results.push({
      backend: row.backendId,
      newSession: true,
      empty: true,
      immersive: true,
      reopened: true,
      firstMessage: true,
    });
  }
  return results;
};
state.runHistoryFixture = async () => {
  // Exercise the production counter against body-less process and attachment rows.
  const boundary = Array.from({ length: 55 }, (_, index) => ({
    id: `body-${index}`,
    role: "assistant",
    content: `body ${index}`,
  }));
  boundary.splice(5, 0, {
    id: "process",
    role: "assistant",
    content: [{ type: "thinking", thinking: "process" }],
  } as any);
  const window = chatHistoryWindow(boundary, 50, cases[0].key);
  check(
    window.count === 55 && window.start === 5,
    "counting retains process before the first selected answer",
  );
  const renameRun = { nativeUiVersion: 1, runId: "rename-history" };
  const rename = [
    { id: "rename-user", role: "user", content: "改名", shoggoth: renameRun },
    ...Array.from({ length: 53 }, (_, i) => ({
      id: `rename-note-${i}`,
      role: "assistant",
      shoggoth: renameRun,
      content: [{ type: "text", text: `进度 ${i}`, activity: true, segmentId: `note-${i}` }],
    })),
    {
      id: "rename-confirm",
      role: "user",
      content: "确认",
      shoggoth: { ...renameRun, promptResponse: true },
    },
    { id: "rename-final", role: "assistant", content: "已改名", shoggoth: renameRun },
  ];
  const completeRun = chatHistoryWindow(rename, 1, cases[0].key);
  check(
    completeRun.count === 3 && completeRun.start === 0 && !completeRun.needsEarlier,
    "a long run keeps the opening and activity with the final reply without counting its progress as messages",
  );
  const partialRun = chatHistoryWindow(rename.slice(1), 2, cases[0].key);
  check(
    partialRun.count === 2 && partialRun.start === 0 && partialRun.needsEarlier,
    "an in-run confirmation at the page edge still loads the preceding part of its run",
  );
  const archive = [
    { __archiveDivider: { sealedAt: 1, fromReset: true } },
    ...boundary,
    ...rename,
    ...boundary,
    ...boundary,
  ];
  const archiveKey = "archive-boundary-fixture";
  for (const hidden of [[], ["rename-final", "prior-9"]]) {
    localStorage.setItem("shoggoth.chat.hidden." + archiveKey, JSON.stringify(hidden));
    for (const end of [1, 40, 100, 145, archive.length]) {
      const prefix = archive.slice(0, end);
      const { start } = chatHistoryWindow(prefix, 50, archiveKey);
      check(
        chatHistoryPageStart(archive, end, archiveKey) === start,
        "cached window matches full projection",
      );
      const first = chatHistoryWindow(prefix.slice(0, start), 1, archiveKey).count ? start : 0;
      check(
        chatHistoryPageStart(archive, end, archiveKey, true) === first,
        "archive retains dividers and complete turns",
      );
    }
  }
  localStorage.removeItem("shoggoth.chat.hidden." + archiveKey);
  const results = [];
  for (const row of cases) {
    select(row.key);
    await wait(
      () => count(row.id) === 50 && thread().dataset.historyLoaded === "true",
      `${row.id}: initial 50`,
    );
    await pause(150);
    await scrollToTop();
    checkQuiet(`${row.id}: programmatic scroll to top`);
    check(count(row.id) === 50, `${row.id}: programmatic scroll did not page`);
    const initialWatches = (await stats()).watches.filter((key: string) => key === row.key).length;
    const anchored = await earlier(row.id, 100);
    check(
      (await stats()).watches.filter((key: string) => key === row.key).length === initialWatches,
      `${row.id}: older page restarted a live watcher`,
    );
    await control(row.key, "fail");
    await scrollToTop();
    wheel(thread(), -20);
    await wait(() => pageRetry()?.textContent?.includes("重试"), `${row.id}: retry state`);
    checkThreadEdges(thread(), 0, 1);
    check(count(row.id) === 100, `${row.id}: failed page erased existing messages`);
    await control(row.key, "retry");
    await earlier(row.id, 150);
    const oldest = thread().textContent!.match(new RegExp(`HIST_${row.id}_\\d{3}`))![0];
    await control(row.key, "append");
    await wait(
      () => count(row.id) === 151 && thread().textContent?.includes(`HIST_${row.id}_999`),
      `${row.id}: new arrival preserves expansion`,
    );
    check(thread().textContent?.includes(oldest), `${row.id}: refresh lost expanded prefix`);
    await earlier(row.id, 182);
    checkQuiet(`${row.id}: exhausted current history`);
    if (row.backendId !== "openclaw") await checkHistoryBoundary(row.id);
    else check(count("archive") === 0, "current history paging must not load the reset archive");
    const other = cases.find((item) => item.key !== row.key)!;
    select(other.key);
    await wait(() => count(other.id) === 50, "switch away");
    const observed: number[] = [];
    const observer = new MutationObserver(() => {
      if (thread()) observed.push(count(row.id));
    });
    observer.observe(document.getElementById("root")!, {
      subtree: true,
      childList: true,
      characterData: true,
    });
    if (row.id === "native") {
      await control(row.key, "hold-native-history");
      try {
        // The Agent may currently point to its newly created sibling session.
        select(row.key);
        await wait(
          () => count(row.id) === 50 && thread().dataset.historyLoaded === "false",
          "native snapshot before Service returns",
        );
        checkQuiet("native snapshot during background refresh");
        check(
          !!visibleAnchor(thread(), ".chat-bubble"),
          "native snapshot paints in the viewport while the Service waits",
        );
      } finally {
        await control(row.key, "release-native-history");
      }
    } else select(row.key);
    await wait(
      () => count(row.id) === 50 && thread().dataset.historyLoaded === "true",
      `${row.id}: reopen 50`,
    );
    checkQuiet(`${row.id}: reopening`);
    await pause(400);
    observer.disconnect();
    check(
      observed.every((value) => value === 0 || value <= 50),
      `${row.id}: cached reopen flashed expanded history`,
    );
    results.push({
      reader: row.name,
      initial: 50,
      pages: [100, 150],
      afterArrival: 151,
      all: 182,
      reopen: 50,
      anchored,
    });
  }
  const openclaw = cases[0];
  await control(openclaw.key, "fail");
  select(openclaw.key);
  await wait(
    () =>
      count(openclaw.id) === 50 && !!thread().querySelector('[data-testid="chat-history-retry"]'),
    "cached history survives a failed first canonical page with a retry entry",
  );
  const retry = thread().querySelector<HTMLButtonElement>(
    'button[data-testid="chat-history-retry"]',
  )!;
  check(retry?.textContent?.startsWith("历史加载失败："), "history error text is the retry button");
  check(
    thread().querySelectorAll(".chat-archive-bar").length === 1,
    "history failure shows one control",
  );
  check(getComputedStyle(retry).fontWeight === "400", "history retry text uses regular weight");
  check(
    !thread().querySelector('[data-testid="chat-history-complete"]'),
    "cached tail must not claim all history loaded",
  );
  await control(openclaw.key, "retry");
  retry.focus({ preventScroll: true });
  retry.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  check(document.activeElement === retry, "Space keeps focus on the retry text");
  retry.click();
  const archiveButton = () =>
    thread().querySelector<HTMLButtonElement>('[data-testid="chat-history-archive"]');
  const archiveLoading = () =>
    thread().querySelector('[data-testid="chat-history-archive-loading"] [role="status"]');
  await wait(
    () => count(openclaw.id) === 50 && thread().dataset.historyLoaded === "true",
    "archive session",
  );
  checkQuiet("archive session first paint");
  const beforeArchive = (await stats()).archiveRequests;
  for (const expected of [100, 150, 182]) await earlier(openclaw.id, expected);
  check(
    (await stats()).archiveRequests === beforeArchive,
    "archive read waits for another upward gesture after current history",
  );
  await control(openclaw.key, "fail-archive-once");
  await scrollToTop();
  wheel(thread(), -20);
  await wait(
    () => archiveButton()?.textContent?.includes("上滑重试"),
    "archive first attempt fails",
  );
  check(!boundaryNote(), "failed archive read must not claim the history is exhausted");
  await scrollToTop();
  wheel(thread(), -20);
  await wait(() => !!archiveLoading(), "upward scroll shows archive retry loading");
  checkThreadEdges(thread(), 0, 1);
  check(
    archiveLoading()?.textContent === "载入封存历史…",
    "archive retry exposes its loading status",
  );
  const balls = archiveLoading()?.querySelector("svg");
  check(
    balls?.querySelectorAll("circle").length === 2 && balls.getBoundingClientRect().width === 36,
    "archive retry shows the small two-ball loader",
  );
  check(
    !archiveButton() && count(openclaw.id) === 182,
    "archive retry keeps current messages visible",
  );
  wheel(thread(), -20);
  wheel(thread(), -20);
  await wait(
    () => count("archive") === 50 && !archiveLoading(),
    "archive retry restores the first page",
  );
  check(
    (await stats()).archiveRequests === beforeArchive + 2,
    "a wheel burst does not duplicate the archive retry",
  );
  for (const expected of [100, 123]) {
    await earlier("archive", expected);
    check(count(openclaw.id) === 182, "archive paging changed current transcript size");
    checkQuiet(`archive ${expected} after prepend`);
  }
  check(
    (await stats()).archiveRequests === beforeArchive + 2,
    "the remaining archive pages use the cached segments",
  );
  await checkHistoryBoundary("OpenClaw current history and archive exhausted");
  const native = cases[2];
  select(native.key);
  await wait(
    () => count(native.id) === 50 && thread().dataset.historyLoaded === "true",
    "immersive source",
  );
  document.querySelector<HTMLButtonElement>('[data-testid="chat-immersive-enter"]')!.click();
  await wait(() => !!document.querySelector("[data-glass-clip]"), "immersive thread");
  const immersiveThread = document.querySelector<HTMLElement>("[data-glass-clip]")!;
  check(count(native.id, immersiveThread) === 50, "immersive first page");
  checkQuiet("immersive initial history", immersiveThread);
  await earlier(native.id, 100, immersiveThread, true, true);
  await earlier(native.id, 150, immersiveThread, true);
  await earlier(native.id, 182, immersiveThread, true);
  await checkHistoryBoundary("immersive", immersiveThread);
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await wait(() => !document.querySelector("[data-glass-clip]"), "exit immersive");
  // A deliberately slow page completes after a session switch; it must not leak.
  select(native.key);
  await wait(
    () => count(native.id) === 50 && thread().dataset.historyLoaded === "true",
    "race source reopened",
  );
  await control(native.key, "slow");
  await scrollToTop();
  wheel(thread(), -20);
  select(cases[1].key);
  await wait(() => count("hermes") === 50, "switch during older read");
  await pause(1800);
  check(
    count(native.id) === 0 && count("hermes") === 50,
    "late older page overwrote another session",
  );
  await control(native.key, "fast");
  select(native.key);
  await wait(() => count(native.id) === 50, "final initial window");
  return {
    passed: true,
    results,
    archive: [50, 100, 123],
    immersive: [50, 100, 150, 182],
    historyBoundary: true,
    lateSwitch: true,
  };
};
state.runMessageNavigationFixture = async () => {
  const [shortSession, readySession, longSession] = cases;
  const navigator = () => document.querySelector("[data-chat-message-navigator]");
  await control(shortSession.key, "navigation-threshold");
  select(shortSession.key);
  await wait(
    () => count("navshort") === 12 && thread().dataset.historyLoaded === "true",
    "six user messages and six replies",
  );
  check(!navigator(), "six user messages must hide message navigation");

  select(readySession.key);
  await wait(
    () => count("navready") === 14 && thread().dataset.historyLoaded === "true",
    "seven user messages and seven replies",
  );
  check(
    navigator()?.querySelectorAll("[data-chat-nav-mark]").length === 7,
    "seven user messages must show seven marks",
  );

  select(longSession.key);
  await wait(
    () => count(longSession.id) === 50 && thread().dataset.historyLoaded === "true",
    "long navigation history",
  );
  navigator()!.querySelector<HTMLButtonElement>("button")!.click();
  const popup = () => document.querySelector<HTMLElement>("[data-chat-nav-list]");
  await wait(() => {
    const panel = popup();
    return panel && panel.clientHeight > 0 && panel.scrollHeight > panel.clientHeight;
  }, "long navigation list scrolls");

  const panel = popup()!;
  const composer = document.querySelector<HTMLElement>(".chat-composer")!;
  const input = composer.querySelector("textarea")!;
  const initialTop = composer.getBoundingClientRect().top;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(
    input,
    "多行草稿\n".repeat(12),
  );
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(
    () => composer.getBoundingClientRect().top < initialTop - 40,
    "composer grows while navigation is open",
  );

  panel.scrollTop = panel.scrollHeight;
  await frame();
  const lastRow = Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-chat-nav-row]")).at(
    -1,
  )!;
  const rowBounds = lastRow.getBoundingClientRect();
  const composerBounds = composer.getBoundingClientRect();
  const x = rowBounds.left + rowBounds.width / 2;
  const y = rowBounds.top + rowBounds.height / 2;
  check(
    x > composerBounds.left &&
      x < composerBounds.right &&
      y > composerBounds.top &&
      y < composerBounds.bottom,
    "the last navigation row overlaps the expanded composer",
  );
  check(
    lastRow.contains(document.elementFromPoint(x, y)),
    "the last navigation row is clickable above the composer",
  );

  const latestUserMessage = `HIST_${longSession.id}_180`;
  lastRow.click();
  await wait(
    () =>
      !popup() &&
      thread()
        .querySelector("[data-chat-message-located]")
        ?.textContent?.includes(latestUserMessage),
    "selecting the last anchor closes the list and locates the message",
  );
  return { hiddenAt: 6, visibleAt: 7, clickableAboveComposer: true };
};
