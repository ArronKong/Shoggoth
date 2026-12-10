import i18n from "../../src/i18n";
import type { Scene } from "./catalog";
import { background, groupName, picture } from "./sampleData";

const immersive = '[data-testid="immersive-chat"]';
const dialog = '[role="dialog"], [role="alertdialog"]';
const selected = (selector: string) =>
  Array.from(document.querySelectorAll<HTMLElement>(selector)).find(
    (element) => element.getClientRects().length > 0 && !element.matches(":disabled"),
  );

async function waitFor<T>(find: () => T | undefined, description: string): Promise<T> {
  const deadline = performance.now() + 7_000;
  do {
    const found = find();
    if (found) return found;
    await new Promise((resolve) => window.setTimeout(resolve, 35));
  } while (performance.now() < deadline);
  throw new Error(`找不到 ${description}`);
}

const target = (selector: string) => waitFor(() => selected(selector), selector);
const byTitle = (key: string, scope = "") =>
  `${scope} button[title=${JSON.stringify(i18n.t(key))}]`;
const byLabel = (key: string, scope = "") =>
  `${scope} button[aria-label=${JSON.stringify(i18n.t(key))}]`;

async function click(selector: string) {
  (await target(selector)).click();
}

async function clickText(text: string, scope = "") {
  const button = await waitFor(
    () =>
      Array.from(
        document.querySelectorAll<HTMLButtonElement>(`${scope} button:not(:disabled)`),
      ).find((button) => button.textContent?.trim() === text && button.getClientRects().length),
    `按钮「${text}」`,
  );
  button.click();
}

async function rightClick(selector: string) {
  const element = await target(selector);
  element.scrollIntoView({ block: "nearest", inline: "nearest" });
  const bounds = element.getBoundingClientRect();
  element.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: Math.round(bounds.left + Math.min(bounds.width / 2, 110)),
      clientY: Math.round(Math.max(16, bounds.top + Math.min(bounds.height / 2, 28))),
    }),
  );
}

async function type(selector: string, value: string) {
  const input = await target(selector);
  const prototype =
    input instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  input.focus({ preventScroll: true });
  Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const header = ".chat-header";
const groupTimeline = "[data-group-timeline]";
const privateThread = ".chat-thread";
const searchInput = ".chat-global-search input";
const headerPanel = '#chat-agent-panel[data-open="true"]';
const groupDetails = "[data-group-details]";
const groupDetailAction = (name: string) => `[data-group-details-action="${name}"]`;
export const waitForChat = () => target('.chat-thread[data-history-loaded="true"]');
export async function openGroup() {
  await waitForChat();
  await click(`.chat-agent[title=${JSON.stringify(groupName)}]`);
  await target(groupTimeline);
}
const openAgentMenu = () => rightClick(".chat-agent.is-active");
const openMessageMenu = (scope: string) => rightClick(`${scope} .chat-bubble`);

async function readEarlier(selector: string, outcome: string) {
  const thread = await waitFor(() => {
    const element = selected(selector);
    if (
      element &&
      element.scrollHeight > element.clientHeight + 120 &&
      element.scrollHeight - element.clientHeight - element.scrollTop < 4
    )
      return element;
  }, "可滚动的聊天记录");
  thread.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  thread.scrollTop = 0;
  return target(outcome);
}

const simple = {
  model: [".chat-pill--model", ".model-menu--catalog .model-menu__item"],
  permission: [".chat-pill--permission", ".permission-menu__item"],
  effort: [".chat-pill--think-fast", ".think-fast-menu"],
  context: ["[data-chat-context-trigger]", "[data-chat-context-details]"],
  sessions: [".chat-session-select", ".session-menu"],
  navigator: ["[data-chat-message-navigator] button", "[data-chat-nav-list]"],
  profile: [".chat-header__avatar-trigger", headerPanel],
  artifacts: [".chat-artifacts-trigger", headerPanel],
  lightbox: [`${privateThread} img.chat-att-thumb`, ".chat-lightbox"],
  "video-lightbox": [`${privateThread} .chat-att-videowrap`, ".chat-lightbox__video"],
  "group-details": ["[data-group-details-trigger]", groupDetails],
  "group-files": ["[data-group-files-trigger]", "[data-group-files]"],
  "group-activity": [
    `${groupTimeline} [data-group-message-footer] button[aria-haspopup="dialog"]`,
    dialog,
  ],
  "group-lightbox": [`${groupTimeline} img[alt=${JSON.stringify(picture.name)}]`, ".chat-lightbox"],
} as const;

export async function openScene(scene: Scene) {
  const [section, id] = scene;
  if (section === "group" && !["group-create", "group-search", "group-journal"].includes(id))
    await openGroup();
  if (Object.hasOwn(simple, id)) {
    const [trigger, outcome] = simple[id as keyof typeof simple];
    await click(trigger);
    return target(outcome);
  }
  const details = async (action?: string) => {
    await click("[data-group-details-trigger]");
    if (action) await click(groupDetailAction(action));
  };
  switch (id) {
    case "global-search":
      await click(".chat-aside__search");
      await type(searchInput, "浮层");
      return target(".chat-global-search__item");
    case "slash":
    case "slash-args":
    case "immersive-slash":
    case "immersive-slash-args": {
      const scope = section === "immersive" ? immersive : ".chat-conv";
      await type(`${scope} [data-chat-composer] textarea`, id.endsWith("-args") ? "/think" : "/");
      const option = `${scope} .slash-menu [role="option"]`;
      if (id.endsWith("-args")) {
        const command = await waitFor(
          () =>
            Array.from(document.querySelectorAll<HTMLElement>(option)).find(
              (item) => item.querySelector(".slash-menu__name")?.textContent === "/think",
            ),
          "斜杠命令 /think",
        );
        command.click();
        return target(
          `${scope} .slash-menu[aria-label=${JSON.stringify(i18n.t("chat.argOptions"))}] [role="option"]`,
        );
      }
      return target(option);
    }
    case "message-menu":
    case "message-quote":
      await openMessageMenu(privateThread);
      if (id === "message-quote") {
        await clickText(i18n.t("chat.quote"), ".chat-ctxmenu");
        return target(".chat-quote-bar");
      }
      return target(".chat-ctxmenu");
    case "agent-menu":
      await openAgentMenu();
      return target(".chat-ctxmenu");
    case "jump-latest":
      return readEarlier(privateThread, ".chat-conv .chat-jump");
    case "copy-toast":
      return target(".chat-toast--success");
    case "connection-notice":
      return target('[data-testid="chat-connection-notice"]');
    case "activity":
      await click(byLabel("turnLab.processOpen", privateThread));
      return target(dialog);
    case "avatar":
      await click(".chat-header__avatar-trigger");
      await click(byTitle("chat.changeAvatar", headerPanel));
      return target(`${headerPanel} [role="radiogroup"]`);
    case "cron":
    case "cron-detail":
      await click(byLabel("chat.agentPanelCron", header));
      await target("[data-cron-id]");
      if (id === "cron") return target(headerPanel);
      await click("[data-cron-id]");
      return target(dialog);
    case "notes":
    case "note-detail":
    case "note-agent":
    case "note-model":
      await click(byLabel("agents.tabInspiration", header));
      await target("[data-inspiration-id]");
      if (id === "notes") return target(headerPanel);
      await click("[data-inspiration-id]");
      if (id === "note-agent") {
        await click('[role="dialog"] footer button[aria-haspopup="dialog"]');
        return target('[aria-labelledby="inspiration-thread-picker"] [role="radio"]');
      }
      if (id === "note-model") {
        await click('[role="dialog"] footer .chat-pill--model');
        return target('[role="dialog"] .model-menu--catalog .model-menu__item');
      }
      return target(dialog);
    case "background-task":
      await click(`button[aria-label*=${JSON.stringify(background.task.title)}]`);
      return target(dialog);
    case "page-reader":
      await click("[data-page-artifact] button[aria-haspopup='dialog']");
      return target('[role="dialog"] iframe');
    case "connector-secret":
      await click("[data-mcp-connection-requests] button");
      return target(`[role="dialog"] input[type="password"]`);
    case "connector-approval":
      await click("[data-preview-approval] > button");
      return target('[role="dialog"] [data-mcp-approval]');
    case "session-advanced":
    case "session-rename":
      return target(dialog);
    case "group-create":
      await openAgentMenu();
      await click(".chat-ctxmenu__item");
      return target(dialog);
    case "group-add":
      await details("add");
      return target(dialog);
    case "group-member-menu":
    case "group-remove":
      await details();
      await rightClick("[data-group-details-member]");
      if (id === "group-member-menu") return target(".chat-ctxmenu");
      await click("[data-group-member-remove]");
      return target(dialog);
    case "group-rename":
    case "group-settings":
    case "group-delete":
      await details(id.slice("group-".length));
      return target(dialog);
    case "group-mention":
      await click("[data-group-draft-prefill] button");
      return target(".chat-mention-menu");
    case "group-reference": {
      const label = i18n.t("groupChat.reference.open");
      const trigger = await waitFor(
        () =>
          Array.from(
            document.querySelectorAll<HTMLButtonElement>(
              ".chat-conv [data-chat-composer] button:not(:disabled)",
            ),
          ).find((button) => button.textContent?.trim() === label),
        `保留入口「${label}」`,
      );
      trigger.click();
      await type('[role="dialog"] input', "浮层");
      await click('[role="dialog"] button[type="submit"]');
      await clickText(i18n.t("groupChat.reference.choose"), '[role="dialog"]');
      return target('[role="dialog"] textarea');
    }
    case "group-message-menu":
      await openMessageMenu(groupTimeline);
      return target(".chat-ctxmenu");
    case "group-jump-latest":
      return readEarlier(groupTimeline, "[data-group-jump-latest]");
    case "group-full-message":
      await target(`${groupTimeline} [data-seq="2"]`);
      await clickText(i18n.t("groupChat.fullResult.open"), groupTimeline);
      return target('[role="dialog"] .chat-md');
    case "group-search":
      await type("[data-group-search] input", "浮层");
      await click('[data-group-search] button[type="submit"]');
      return target("[data-group-search] article");
    case "group-journal":
      return target("[data-group-journal-recovery] textarea");
    case "immersive-sessions":
      await click(`${immersive} button[class*="_identity"]`);
      return target(
        `${immersive} input[placeholder=${JSON.stringify(i18n.t("chat.sessionSearchPlaceholder"))}]`,
      );
    case "immersive-model":
      await click(`${immersive} .chat-pill--model`);
      return target(`${immersive} .model-menu__item`);
    case "immersive-permission":
      await click(`${immersive} .chat-pill--permission`);
      return target(".permission-menu__item");
    case "immersive-effort":
      await click(`${immersive} .chat-pill--think-fast`);
      return target(".think-fast-menu");
    case "immersive-message-menu":
      await rightClick(`${immersive} [data-immersive-message][data-user-row]`);
      return target(".chat-ctxmenu");
    case "immersive-lightbox":
      await click(`${immersive} img[class*="_attThumb"]`);
      return target(".chat-lightbox");
    case "immersive-activity":
      await click(byTitle("chat.activityToggle", immersive));
      return target(`${immersive} [class*="_hourGroup"]`);
    case "immersive-cron":
    case "immersive-board":
    case "immersive-profile": {
      const key = {
        "immersive-cron": "chat.panelCron",
        "immersive-board": "chat.panelKanban",
        "immersive-profile": "chat.panelProfile",
      }[id];
      await click(byTitle(key, immersive));
      return target(`${immersive} [role="dialog"]`);
    }
  }
}
