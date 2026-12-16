"use strict";

// Full ChatPage, Service, registry, REST and chat WebSocket. Only the runtime is a fixture.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { chromium } = require("playwright");
const { spawn } = require("node:child_process");
const { once } = require("node:events");
const { startPreview } = require("./shoggoth-background-task-preview.cjs");
const { waitUntil } = require("./fixtures/runtime-bridge-harness.cjs");
const { visibleBackgroundInstruction } = require("../app/agent-service/background-task-protocol");
const {
  formatChatAnnotations,
  parseChatAnnotations,
  readableAnnotationReply,
} = require("../app/manage-ui/src/lib/chatAnnotations.ts");

async function run() {
  const multiline = [
    {
      number: 4,
      text: '第一段\n\n[chat-annotations/v1]\n["引用"]',
      comment: "一个问题\n另一个问题",
    },
  ];
  const wholeQuote = "> 之前引用的整条消息\n\n自己的正文";
  assert.deepEqual(parseChatAnnotations(formatChatAnnotations(wholeQuote, multiline, "1 条注释")), {
    body: wholeQuote,
    notes: multiline,
  });
  assert.equal(parseChatAnnotations("> 普通引用\n\n正文"), null);
  assert.equal(
    readableAnnotationReply("### 注释 4\n\n正文\n\n~~~text\n注释 4\n~~~", multiline),
    "正文\n\n~~~text\n注释 4\n~~~",
  );
  assert.equal(readableAnnotationReply("**注释 4：**保留 `code`", multiline), "保留 `code`");
  const legacyNotes = [{ number: 2, text: "旧选段", comment: "旧评论" }];
  assert.deepEqual(parseChatAnnotations("> [2]\n> 旧选段\n\n旧评论\n\n正文", legacyNotes), {
    body: "正文",
    notes: legacyNotes,
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sg-excerpt-ui-"));
  const screenshots = process.argv[2];
  const preview = await startPreview(0);
  let browser, desktop, page;
  try {
    const f = preview.fixture;
    const emitReplyText = (runId, itemId, text, phase, streaming = false) => {
      const run = f.service.workRunCoordinator.getRun(runId);
      const host = f.transport.hosts.get("codex");
      const threadId = run.runtimeSessionRef.sessionId,
        turnId = run.runtimeTurnRef.turnId;
      if (streaming) {
        host.emit({
          known: true,
          type: "text_delta",
          threadId,
          turnId,
          itemId,
          delta: text,
          phase,
        });
      } else {
        const turn = host.threads
          .find((thread) => thread.id === threadId)
          .turns.find((item) => item.id === turnId);
        turn.items.push({ type: "agentMessage", id: itemId, text, phase });
        host.emit({ known: true, type: "text", threadId, turnId, itemId, text, phase });
      }
    };
    const verifyPlainProgress = async (surface, text) => {
      const body = surface.locator("[data-selectable-text] p").filter({ hasText: text });
      await body.waitFor();
      assert.ok(
        await body.evaluate((node) => {
          const bubble = node.closest("[data-selectable-text]");
          return bubble && !bubble.querySelector("[data-chat-reply-comment]");
        }),
        "progress keeps its text without an annotation preview",
      );
    };
    const verifyTruncatedComment = async (answer, text) => {
      const label = answer.locator("[data-chat-reply-comment] span");
      assert.equal(await label.textContent(), text);
      assert.ok(
        await label.evaluate((node) => {
          const { whiteSpace, textOverflow } = getComputedStyle(node);
          return (
            whiteSpace === "nowrap" &&
            textOverflow === "ellipsis" &&
            node.scrollWidth > node.clientWidth
          );
        }),
        "the long comment fits on one line with an ellipsis",
      );
    };
    const sessionKey = preview.sessionKey.split(":").at(-1);
    const source = f.service.chatSessionStore.getSession(sessionKey);
    const seed = await f.send(
      sessionKey,
      "excerpt-ui-source",
      "重开 App 时，怎么让聊天先显示出来？",
    );
    const phrase = "会话列表本来就有本地缓存";
    await f.complete(
      seed,
      `先恢复之前的聊天。笔记里写着「${phrase}」。\n\n再看打开应用的流程。**${phrase}**，可以先显示，等后台健康检查完成再更新。`,
    );
    const main = path.join(dir, "main.cjs");
    fs.writeFileSync(
      main,
      `const {app,BrowserWindow} = require('electron');
app.setPath('userData', ${JSON.stringify(path.join(dir, "profile"))});
app.commandLine.appendSwitch('remote-debugging-port', '0');
let window; app.whenReady().then(() => { window = new BrowserWindow({width:1160,height:800,show:false,webPreferences:{backgroundThrottling:false}}); window.loadURL('about:blank'); });
app.on('window-all-closed', () => app.quit());`,
    );
    desktop = spawn(require("electron"), [main], { stdio: ["ignore", "ignore", "pipe"] });
    const endpoint = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Electron test window did not open")),
        20000,
      );
      desktop.on("error", reject);
      desktop.stderr.on("data", (chunk) => {
        const url = /DevTools listening on (ws:\/\/[^\s]+)/u.exec(String(chunk))?.[1];
        if (url) {
          clearTimeout(timeout);
          resolve(url);
        }
      });
    });
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    page = context.pages()[0] || (await context.waitForEvent("page"));
    const observedRuns = new Set(),
      observedFailures = new Set();
    page.on("websocket", (socket) =>
      socket.on("framereceived", ({ payload }) => {
        const frame = JSON.parse(payload);
        if (frame.event !== "chat" || !frame.payload?.sessionKey?.startsWith("background-task:"))
          return;
        if (frame.payload.state === "status" && frame.payload.statusKind === "running")
          observedRuns.add(frame.payload.nativeRunId);
        if (frame.payload.state === "error") observedFailures.add(frame.payload.nativeRunId);
      }),
    );
    page.setDefaultTimeout(12_000);
    page.on("pageerror", (error) => console.error("renderer", error.message));
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().startsWith("Failed to load resource"))
        console.error("console", msg.text());
    });
    await page.goto(preview.base);
    await page.evaluate((key) => {
      localStorage.setItem("shoggoth.chat.lastActive.v1", key);
      localStorage.setItem("openclaw.i18n.locale", "zh-CN");
      localStorage.setItem("openclaw.theme", "light");
    }, preview.sessionKey);
    await page.goto(preview.url);
    await page.reload();
    const screenshot = async (name, target = page) => {
      if (!screenshots) return;
      fs.mkdirSync(screenshots, { recursive: true });
      await target.screenshot({ path: path.join(screenshots, name + ".png") });
    };
    const choose = async (text, occurrence = 0, surface = page) => {
      const root = surface.locator("[data-excerpt-event]:visible").filter({ hasText: text }).last();
      await page.mouse.move(3, 2);
      await root.waitFor();
      await root.evaluate((element) =>
        element.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      await root.evaluate(
        (element, { text, occurrence }) => {
          const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
          let found = 0;
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            let from = 0;
            while (from <= node.length) {
              const start = node.textContent.indexOf(text, from);
              if (start < 0) break;
              if (found++ === occurrence) {
                element.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
                const range = document.createRange();
                range.setStart(node, start);
                range.setEnd(node, start + text.length);
                const selection = window.getSelection();
                selection.removeAllRanges();
                selection.addRange(range);
                element.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
                return;
              }
              from = start + text.length;
            }
          }
          throw Error("Missing selection occurrence");
        },
        { text, occurrence },
      );
    };
    const add = page.getByRole("button", { name: "添加到对话", exact: true });
    const ask = page.getByRole("button", { name: "在后台聊天中提问" });
    const verifySelectionCopy = async (expected, capture, wholeMessage) => {
      const point = await page.evaluate((text) => {
        const selection = window.getSelection();
        if (selection.toString() !== text) throw Error("Unexpected selected text");
        const rect = selection.getRangeAt(0).getClientRects()[0];
        // Capture the writer's payload without replacing the system clipboard.
        window.lastSelectionCopy = null;
        Object.defineProperty(navigator.clipboard, "writeText", {
          configurable: true,
          value: async (value) => {
            window.lastSelectionCopy = value;
          },
        });
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      }, expected);
      const menu = page.getByRole("menu");
      await page.mouse.click(point.x, point.y, { button: "right" });
      await menu.waitFor();
      assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["复制"]);
      if (capture) await screenshot(capture);
      await menu.getByRole("menuitem", { name: "复制", exact: true }).click();
      await page.waitForFunction((text) => window.lastSelectionCopy === text, expected);
      await page.evaluate(() => window.getSelection().removeAllRanges());
      await page.mouse.click(point.x, point.y, { button: "right" });
      await menu.getByRole("menuitem", { name: "引用", exact: true }).waitFor();
      if (wholeMessage) {
        assert.deepEqual(await menu.getByRole("menuitem").allInnerTexts(), ["复制", "引用"]);
        await menu.getByRole("menuitem", { name: "复制", exact: true }).click();
        await page.waitForFunction((text) => window.lastSelectionCopy === text, wholeMessage);
      } else await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden" });
    };
    const boldText = page
      .locator("[data-excerpt-event]:visible strong")
      .filter({ hasText: phrase })
      .last();
    await boldText.evaluate((element) =>
      element.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    const box = await boldText.boundingBox();
    assert.ok(box);
    const mid = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, mid);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, mid, { steps: 16 });
    await page.mouse.up();
    assert.equal(
      await page.evaluate(() => getSelection()?.toString()),
      phrase,
      "drag selects the second occurrence",
    );
    await ask.waitFor();
    assert.ok(
      await page.locator(".chat-excerpt-popup.is-actions").evaluate((toolbar) => {
        const [add, ask] = toolbar.querySelectorAll("button");
        const first = getComputedStyle(add),
          second = getComputedStyle(ask);
        const divider = getComputedStyle(ask, "::before");
        return (
          parseFloat(getComputedStyle(toolbar).borderTopLeftRadius) >= toolbar.offsetHeight / 2 &&
          first.borderRadius === "0px" &&
          second.borderRadius === "0px" &&
          first.borderInlineStartWidth === "0px" &&
          second.borderInlineStartWidth === "1px" &&
          first.padding === "9px 14px" &&
          second.padding === first.padding &&
          divider.insetBlockStart === "8px" &&
          divider.insetBlockEnd === "8px" &&
          divider.width === "1px" &&
          add.offsetHeight === ask.offsetHeight
        );
      }),
      "selection actions share one pill with a straight divider",
    );
    await screenshot("01-selection");
    await verifySelectionCopy(phrase, "16-selection-copy");
    await choose(phrase, 1);
    await add.click();
    const comment = page.getByPlaceholder("添加可选评论…");
    const confirmComment = page.locator(".chat-excerpt-editor button");
    assert.equal(await confirmComment.count(), 1, "the text editor has only its confirm button");
    assert.equal(
      await confirmComment.locator("svg path").getAttribute("d"),
      "M12 6v12M6 12h12",
      "the confirm button shows a bare plus",
    );
    await comment.fill("重开 App 时也会先显示吗？");
    await screenshot("02-comment");
    await confirmComment.click();
    const chip = page.locator(".chat-excerpt-open:visible").first();
    await chip.waitFor();
    assert.equal(
      await chip.innerText(),
      "1 · " + phrase,
      "the composer shows the selected text without added quotation marks",
    );
    const chipIcon = await chip.locator("svg").boundingBox();
    assert.deepEqual([chipIcon.width, chipIcon.height], [14, 13]);
    const badge = await page.locator(".chat-excerpt-mark:visible").first().boundingBox();
    const bold = await page
      .locator("[data-excerpt-event]:visible strong")
      .filter({ hasText: phrase })
      .last()
      .boundingBox();
    assert.ok(
      badge && bold && Math.abs(badge.x + 8 - bold.x - bold.width) < 3,
      "the badge belongs to the second occurrence",
    );
    await chip.focus();
    const excerptDetail = page.locator(".chat-excerpt-popup.is-detail");
    await excerptDetail
      .locator(".chat-excerpt-fields p")
      .filter({ hasText: "重开 App 时也会先显示吗？" })
      .waitFor();
    assert.deepEqual(
      await excerptDetail
        .getByRole("button")
        .evaluateAll((buttons) => buttons.map((button) => button.getAttribute("aria-label"))),
      ["编辑评论"],
      "the focused excerpt detail offers only comment editing",
    );
    assert.ok(
      await excerptDetail.evaluate((el) => {
        const number = el.querySelector(".chat-excerpt-number"),
          label = el.querySelector(".chat-excerpt-fields small");
        const numberStyle = getComputedStyle(number),
          labelStyle = getComputedStyle(label);
        return (
          numberStyle.fontSize === labelStyle.fontSize &&
          numberStyle.color === labelStyle.color &&
          number.getBoundingClientRect().top === label.getBoundingClientRect().top
        );
      }),
      "the detail number matches the selected-text label and shares its line",
    );
    await screenshot("03-detail");
    const longComment =
      "请先显示缓存。重新打开应用后，先恢复上一次打开的会话和最近读过的消息，再确认后台检查完成后会刷新哪些内容。请分别解释列表、消息历史和滚动位置是怎样保存的，后台拿到新数据后会不会把当前正在阅读的位置移走，以及没有网络连接时会出现什么。";
    await excerptDetail.getByRole("button", { name: "编辑评论" }).click();
    assert.equal(await comment.inputValue(), "重开 App 时也会先显示吗？");
    await screenshot("03-edit-comment");
    await comment.fill(longComment);
    await comment.press("Enter");
    await choose("后台健康检查");
    await add.click();
    await comment.press("Enter");
    await choose("再看打开应用的流程");
    await add.click();
    await comment.press("Enter");
    const draftChips = page.locator(".chat-excerpt-open:visible");
    assert.deepEqual(await draftChips.allInnerTexts(), [
      "1 · " + phrase,
      "2 · 后台健康检查",
      "3 · 再看打开应用的流程",
    ]);
    const mainComposer = page.locator("[data-chat-composer]").first();
    const mainDraft = page.locator("[data-chat-composer] textarea:visible").first();
    await mainDraft.fill("主聊天里正在写的内容");
    assert.ok(
      await mainComposer
        .locator(".chat-excerpt-chip")
        .first()
        .evaluate((wrapper) => {
          const style = getComputedStyle(wrapper);
          const [preview, remove] = wrapper.children;
          return (
            style.borderTopStyle === "solid" &&
            style.borderTopWidth === "1px" &&
            style.borderTopColor === "rgba(0, 0, 0, 0.1)" &&
            parseFloat(style.borderTopLeftRadius) >= wrapper.offsetHeight / 2 &&
            preview.getBoundingClientRect().right <= remove.getBoundingClientRect().left
          );
        }),
      "the preview and trailing remove button are inside one outlined pill",
    );
    await page.mouse.move(3, 2);
    await screenshot("inline-remove", mainComposer);
    const inlineRemovals = mainComposer.getByRole("button", { name: "删除引用", exact: true });
    await inlineRemovals.nth(1).click();
    assert.equal(
      await page.locator(".chat-excerpt-popup.is-detail").count(),
      0,
      "the inline button does not open the excerpt detail",
    );
    assert.deepEqual(await draftChips.allInnerTexts(), ["1 · " + phrase, "2 · 再看打开应用的流程"]);
    assert.equal(await mainDraft.inputValue(), "主聊天里正在写的内容");
    await page.getByRole("button", { name: "引用 2", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "引用 3", exact: true }).count(), 0);
    await page.mouse.move(3, 2);
    await screenshot("inline-removed", mainComposer);
    await screenshot("07-multiple");
    await draftChips.last().click();
    await excerptDetail.waitFor();
    await inlineRemovals.last().click();
    await excerptDetail.waitFor({ state: "hidden" });
    await page.evaluate((scope) => {
      const key = "shoggoth.chat.excerpts.v1:" + scope;
      const oldDraft = JSON.parse(localStorage.getItem(key));
      oldDraft[0].number = 7;
      localStorage.setItem(key, JSON.stringify(oldDraft));
    }, preview.sessionKey);
    await page.reload();
    await chip.waitFor();
    assert.equal(
      await chip.innerText(),
      "1 · " + phrase,
      "older drafts with missing numbers are compacted on load",
    );
    await mainDraft.fill("主聊天里正在写的内容");
    const mainQuote = mainComposer.locator(".chat-quote-bar");
    const quoteStyle = (el) => {
      const style = getComputedStyle(el);
      return [
        style.backgroundColor,
        style.borderRadius,
        style.padding,
        style.fontSize,
        style.color,
      ];
    };
    await page
      .locator(".chat-thread .chat-group.is-assistant")
      .filter({ hasText: phrase })
      .last()
      .getByRole("button", { name: "引用", exact: true })
      .click();
    assert.match(await mainQuote.innerText(), /会话列表本来就有本地缓存/u);
    const standardQuoteStyle = await mainQuote.evaluate(quoteStyle);
    await mainComposer.getByRole("button", { name: "移除引用" }).click();
    assert.equal(await mainDraft.inputValue(), "主聊天里正在写的内容");
    const desktopViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
    const largeViewport = { width: desktopViewport.width, height: 960 };
    await page.setViewportSize(largeViewport);
    await choose(phrase, 1);
    await ask.click();
    const dialog = page.getByRole("dialog", { name: "后台聊天" });
    await dialog.waitFor();
    const dialogGeometry = (modal) => {
      const rect = modal.getBoundingClientRect(),
        style = getComputedStyle(modal);
      const footer = modal.querySelector(":scope > footer")?.getBoundingClientRect();
      const body = modal.querySelector(":scope > header + div");
      return {
        height: rect.height,
        maxHeight: parseFloat(style.maxHeight),
        footerAtBottom:
          !!footer && Math.abs(rect.bottom - footer.bottom - parseFloat(style.paddingBottom)) < 0.5,
        canScroll: body.scrollHeight > body.clientHeight + 1,
      };
    };
    const initialGeometry = await dialog.evaluate(dialogGeometry);
    assert.equal(
      initialGeometry.height,
      800,
      "a new side chat opens at 800px when the viewport has room",
    );
    assert.ok(
      initialGeometry.footerAtBottom,
      "the composer stays at the bottom of the empty dialog",
    );
    const composerQuote = dialog.locator("[data-chat-composer] > .chat-quote-bar");
    const firstQuestion = "这个缓存能解释一下吗？";
    const sideBadge = page.getByRole("button", {
      name: `后台聊天 · ${firstQuestion}`,
      exact: true,
    });
    const verifySideBadgeColors = async () => {
      const { badge, navigation } = await sideBadge.evaluate((el) => {
        const style = getComputedStyle(el);
        const fill = getComputedStyle(document.querySelector(".nav-blob-fill"));
        const active = getComputedStyle(document.querySelector(".nav-link.active"));
        return {
          badge: [style.backgroundColor, style.color],
          navigation: [fill.backgroundColor, active.color],
        };
      });
      assert.deepEqual(
        badge,
        navigation,
        "the badge matches the active navigation item's background and icon colors",
      );
    };
    const questionInput = dialog.getByPlaceholder("输入你的问题…");
    assert.equal(await composerQuote.innerText(), phrase);
    assert.deepEqual(await composerQuote.evaluate(quoteStyle), standardQuoteStyle);
    assert.equal(await questionInput.inputValue(), "");
    assert.equal(await dialog.getByText("所选文本", { exact: true }).count(), 0);
    assert.equal(
      f.service.backgroundTaskStore
        .list({ sourceSessionKey: sessionKey })
        .filter((task) => task.selection).length,
      0,
    );
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(
      await page.locator(".chat-excerpt-mark.is-chat").count(),
      0,
      "closing an unsent question leaves no badge",
    );
    await choose(phrase, 1);
    await ask.click();
    await questionInput.fill(firstQuestion);
    await screenshot("04-question", dialog);
    const compiler = f.service.contextCompiler;
    const prepareRelated = compiler.prepareRelated;
    const recall = Promise.withResolvers();
    const backgroundTasks = f.service.backgroundTaskService;
    const getChat = backgroundTasks.getChat;
    const allowFirstSend = Promise.withResolvers();
    backgroundTasks.getChat = () => ({
      async handle(method, params) {
        if (method === "chat.send") await allowFirstSend.promise;
        return getChat().handle(method, params);
      },
    });
    compiler.prepareRelated = async function (input) {
      if (f.service.backgroundTaskStore.findByChildSession(input.run.sourceId)?.selection)
        await recall.promise;
      return prepareRelated.call(this, input);
    };
    try {
      // The first history page can arrive before the child writes the opening question.
      const emptyHistory = page.waitForEvent("websocket").then((socket) =>
        socket.waitForEvent("framereceived", (frame) => {
          const { payload } = JSON.parse(frame.payload);
          return payload?.messages?.length === 0;
        }),
      );
      await Promise.all([emptyHistory, questionInput.press("Enter")]);
      allowFirstSend.resolve();
      await dialog.getByText(/^准备中 ·/u).waitFor();
      await dialog.locator(".is-user .chat-bubble").filter({ hasText: firstQuestion }).waitFor();
      await dialog.locator(".chat-quote-ref").filter({ hasText: phrase }).waitFor();
      assert.equal(await dialog.getByRole("alert").count(), 0);
      await screenshot("04-preparing", dialog);
    } finally {
      backgroundTasks.getChat = getChat;
      allowFirstSend.resolve();
      compiler.prepareRelated = prepareRelated;
      recall.resolve();
    }
    const records = () =>
      f.service.backgroundTaskStore
        .list({ sourceSessionKey: sessionKey })
        .filter((task) => task.selection);
    await waitUntil(() => records()[0]?.generations[0].runId, "private chat created", 12_000);
    const record = records()[0];
    const runId = record.generations[0].runId;
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(runId)?.status === "running",
      "private chat running",
      12_000,
    );
    const firstAnswer = "缓存保存最近读过的会话列表，重开应用时可以先用它显示上一次的内容。";
    await f.complete(f.service.workRunCoordinator.getRun(runId), firstAnswer);
    await dialog.getByText("缓存保存最近读过的会话列表", { exact: false }).first().waitFor();
    await dialog.getByText(/^已完成 ·/u).waitFor();
    const firstBubble = dialog.locator(".is-user .chat-bubble").filter({ hasText: firstQuestion });
    const firstQuote = dialog.locator(".chat-quote-ref").filter({ hasText: phrase });
    const verifyFirstMessage = async () => {
      await firstQuote.waitFor();
      const layout = await dialog.evaluate(dialogGeometry);
      assert.ok(
        layout.height >= 800 && layout.footerAtBottom,
        "an existing side chat keeps the same minimum height and bottom composer",
      );
      assert.equal(
        await firstBubble.count(),
        1,
        "the side chat uses one ordinary yellow bubble for the first question",
      );
      assert.equal(await firstBubble.innerText(), firstQuestion);
      assert.equal(
        await firstBubble.evaluate((el) => getComputedStyle(el).backgroundColor),
        "rgb(250, 229, 85)",
      );
      assert.equal(
        await firstQuote.evaluate((el) => el.nextElementSibling?.classList.contains("chat-bubble")),
        true,
      );
      assert.equal(
        await composerQuote.count(),
        0,
        "the submitted selection follows the first question",
      );
      assert.equal(
        await dialog.locator("article[data-role='user']").count(),
        0,
        "side chat does not use the task brief card",
      );
    };
    await verifyFirstMessage();
    await screenshot("05-answer", dialog);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const sideCard = page.getByRole("button", {
      name: /^后台聊天 · 这个缓存能解释一下吗？ · 已完成$/u,
    });
    await sideCard.waitFor();
    await sideCard.scrollIntoViewIfNeeded();
    await sideCard.getByText(phrase, { exact: true }).waitFor();
    assert.equal(await sideCard.count(), 1, "there is one card for this selection");
    assert.equal(await sideCard.getAttribute("data-tone"), "idle");
    assert.match(
      await sideCard.evaluate((el) => getComputedStyle(el).backgroundImage),
      /rgb\(255, 255, 255\)/u,
    );
    assert.equal(await sideCard.locator(".chat-quote-icon").count(), 1);
    assert.equal(await sideCard.getByText("已完成", { exact: true }).count(), 0);
    assert.equal(await sideCard.getByText("未发送报告", { exact: true }).count(), 0);
    assert.ok(
      await sideCard.evaluate((card, text) => {
        const group = card.closest(".chat-group");
        const sourcePart = Array.from(group.querySelectorAll("[data-excerpt-event]")).find((part) =>
          part.textContent.includes(text),
        );
        const footer = group.querySelector(":scope > .chat-group__footer");
        return (
          sourcePart?.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top &&
          footer.getBoundingClientRect().bottom <= card.getBoundingClientRect().top
        );
      }, phrase),
      "the source bubble and its footer both precede the side-chat card",
    );
    const sourceGroup = page.locator(".chat-group").filter({ has: sideCard });
    await sourceGroup.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await sideBadge.waitFor();
    await verifySideBadgeColors();
    assert.equal(
      await page.locator(".chat-excerpt-mark.is-chat").count(),
      1,
      "only the selected background chat gets a badge",
    );
    const referenceMark = await page
      .locator(".chat-excerpt-mark:not(.is-chat):visible")
      .first()
      .boundingBox();
    const chatMark = await sideBadge.boundingBox();
    assert.ok(
      referenceMark &&
        chatMark &&
        Math.abs(chatMark.y - referenceMark.y) < 1 &&
        Math.abs(chatMark.x - referenceMark.x) >= referenceMark.width &&
        Math.abs(chatMark.x - referenceMark.x) <= referenceMark.width + 2,
      "badges for the same text sit side by side above the selection",
    );
    await screenshot("36-background-chat-badge", sourceGroup);
    await screenshot("14-side-chat-card", sideCard);
    await sideBadge.click();
    await dialog.getByText("缓存保存最近读过的会话列表", { exact: false }).first().waitFor();
    await verifyFirstMessage();
    const replyCopy = dialog
      .locator(".chat-group.is-assistant")
      .getByRole("button", { name: "复制为 Markdown", exact: true })
      .last();
    await page.evaluate(() => {
      window.rejectTestCopy = false;
      Object.defineProperty(navigator.clipboard, "writeText", {
        configurable: true,
        value: async (value) => {
          if (window.rejectTestCopy)
            throw new DOMException("Clipboard rejected the test write", "NotAllowedError");
          window.lastSelectionCopy = value;
        },
      });
    });
    await replyCopy.click();
    await dialog.getByRole("status").filter({ hasText: "已复制" }).waitFor();
    assert.equal(await page.evaluate(() => window.lastSelectionCopy), firstAnswer);
    await screenshot("24-background-copy-success", dialog);
    await page.evaluate(() => {
      window.rejectTestCopy = true;
    });
    await replyCopy.click();
    const copyError = dialog.getByRole("alert").filter({ hasText: "复制失败" });
    await copyError.waitFor();
    assert.equal(
      await page.evaluate(() => window.lastSelectionCopy),
      firstAnswer,
      "a failed copy preserves the previous clipboard contents",
    );
    await copyError.getByRole("button", { name: "关闭", exact: true }).click();
    await page.evaluate(() => {
      window.rejectTestCopy = false;
    });
    const sideSource = "最近读过的会话列表";
    const optionalSource = "上一次的内容";
    const sideComment =
      "这里的列表具体存在哪里？请说明重开应用后，后台检查会从哪里拿到新的会话记录，以及断网重开应用时还能读到哪些缓存里的历史消息、未发送的草稿和上一次浏览时停留的位置。";
    const sideToolbar = dialog.locator(".chat-excerpt-popup.is-actions");
    const sideStrip = dialog.locator(".chat-excerpt-strip");
    const sidePreviews = sideStrip.locator(".chat-excerpt-open");
    const addModalNote = async (modal, text, note = "") => {
      await choose(text, 0, modal);
      await modal.getByRole("button", { name: "添加到对话", exact: true }).click();
      const input = modal.getByPlaceholder("添加可选评论…");
      if (note) await input.fill(note);
      await input.press("Enter");
    };
    await choose(sideSource, 0, dialog);
    await sideToolbar.waitFor();
    assert.deepEqual(await sideToolbar.getByRole("button").allInnerTexts(), ["添加到对话"]);
    await screenshot("19-side-selection", dialog);
    await verifySelectionCopy(sideSource, "20-side-selection-copy", firstAnswer);
    await addModalNote(dialog, optionalSource);
    await addModalNote(dialog, sideSource, "先写一条评论");
    await sidePreviews.nth(1).click();
    await dialog.getByRole("button", { name: "编辑评论" }).click();
    await dialog.getByPlaceholder("添加可选评论…").fill(sideComment);
    await dialog.getByPlaceholder("添加可选评论…").press("Enter");
    const sideRemove = sideStrip.getByRole("button", { name: "删除引用", exact: true }).first();
    await sideRemove.press("Enter");
    assert.deepEqual(await sidePreviews.allInnerTexts(), ["1 · " + sideSource]);
    await addModalNote(dialog, optionalSource);
    const sideChips = ["1 · " + sideSource, "2 · " + optionalSource];
    assert.deepEqual(await sidePreviews.allInnerTexts(), sideChips);
    await dialog.getByRole("button", { name: "引用 2", exact: true }).waitFor();
    await screenshot("21-side-draft", dialog);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await mainComposer.locator(".chat-excerpt-open").allInnerTexts(), [
      "1 · " + phrase,
    ]);
    await sideCard.click();
    await sideStrip.waitFor();
    assert.deepEqual(
      await sidePreviews.allInnerTexts(),
      sideChips,
      "reopening restores only this side chat's draft selections",
    );
    const followUp = dialog.getByPlaceholder("输入你的问题…");
    await followUp.fill("后台检查完成后怎么更新？");
    const quoteReply = dialog
      .locator(".chat-group.is-assistant")
      .filter({ hasText: "缓存保存最近读过的会话列表" })
      .getByRole("button", { name: "引用", exact: true });
    await quoteReply.click();
    assert.match(await composerQuote.innerText(), /缓存保存最近读过的会话列表/u);
    assert.equal(await followUp.inputValue(), "后台检查完成后怎么更新？");
    await dialog.getByRole("button", { name: "移除引用" }).click();
    await composerQuote.waitFor({ state: "hidden" });
    await quoteReply.click();
    const sendAttempts = [];
    const controlPath = "**/__api/background-tasks/control";
    await page.route(controlPath, async (route) => {
      const request = route.request().postDataJSON();
      sendAttempts.push(request);
      if (sendAttempts.length === 1) {
        await route.fulfill({ status: 503, json: { error: "Test send failure" } });
      } else await route.continue();
    });
    await followUp.press("Enter");
    await dialog.getByRole("alert").waitFor();
    assert.deepEqual(
      await sidePreviews.allInnerTexts(),
      sideChips,
      "a failed send keeps both draft selections",
    );
    await followUp.press("Enter");
    await waitUntil(
      () => records()[0]?.generations[1]?.runId,
      "follow-up dispatched to the same conversation",
      12_000,
    );
    await page.unroute(controlPath);
    assert.equal(sendAttempts.length, 2);
    assert.equal(
      sendAttempts[0].operationId,
      sendAttempts[1].operationId,
      "the same outgoing message retries with the same operation ID",
    );
    const followRunId = records()[0].generations[1].runId;
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(followRunId)?.status === "running",
      "follow-up running",
      12_000,
    );
    const followPrompt = parseChatAnnotations(
      f.service.backgroundTaskStore.readPrompt(record.id, 2),
    );
    assert.match(
      followPrompt.body,
      /> 缓存保存最近读过的会话列表[^\n]+\n\n后台检查完成后怎么更新？/u,
    );
    assert.deepEqual(
      followPrompt.notes.map(({ number, text, comment }) => ({ number, text, comment })),
      [
        { number: 1, text: sideSource, comment: sideComment },
        { number: 2, text: optionalSource, comment: "" },
      ],
    );
    await sideStrip.waitFor({ state: "hidden" });
    assert.equal(await dialog.locator(".chat-excerpt-mark").count(), 0);
    const sideProgress = "我先核对后台检查什么时候更新列表。";
    emitReplyText(followRunId, `progress-${followRunId}`, sideProgress, "commentary");
    await verifyPlainProgress(dialog, sideProgress);
    await f.complete(
      f.service.workRunCoordinator.getRun(followRunId),
      "### 注释 1\n\n收到新列表后替换旧列表，保留当前阅读位置。\n\n### 注释 2\n\n然后按原来的位置继续阅读。",
    );
    await dialog.getByText("收到新列表后替换旧列表", { exact: false }).first().waitFor();
    const sideAnswers = dialog.locator("[data-chat-annotation-reply]");
    await sideAnswers.nth(1).waitFor();
    await verifyPlainProgress(dialog, sideProgress);
    await verifyTruncatedComment(sideAnswers.first(), sideComment);
    assert.deepEqual(await sideAnswers.locator("[data-chat-reply-comment]").allInnerTexts(), [
      sideComment,
      optionalSource,
    ]);
    assert.deepEqual(await dialog.locator("[data-chat-sent-annotations] dd").allInnerTexts(), [
      sideSource,
      sideComment,
      optionalSource,
    ]);
    await screenshot("31-background-chat-final", dialog);
    await sideAnswers.first().hover();
    const sideHint = dialog.locator("[data-chat-annotation-hint]");
    await sideHint.waitFor();
    assert.deepEqual(await sideHint.locator("dd").allInnerTexts(), [sideSource, sideComment]);
    await screenshot("22-side-annotation-reply", dialog);
    await addModalNote(dialog, "替换旧列表");
    assert.equal(await sideStrip.innerText(), "1 · 替换旧列表");
    assert.equal(await followUp.inputValue(), "");
    await dialog.getByRole("button", { name: "发送", exact: true }).click();
    await waitUntil(
      () => records()[0]?.generations[2]?.runId,
      "selection-only side-chat message is sent",
      12_000,
    );
    const selectedOnly = parseChatAnnotations(
      f.service.backgroundTaskStore.readPrompt(record.id, 3),
    );
    assert.equal(selectedOnly.body, "");
    assert.equal(selectedOnly.notes[0].text, "替换旧列表");
    assert.equal(records().length, 1, "selections and follow-ups stay in this background chat");
    const noteRunId = records()[0].generations[2].runId;
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(noteRunId)?.status === "running",
      "selection-only reply running",
      12_000,
    );
    await dialog.getByText(/^进行中 · .*第 3 次执行/u).waitFor();
    await waitUntil(() => observedRuns.has(noteRunId), "dialog observing the running turn", 12_000);
    const failedRun = f.service.workRunCoordinator.getRun(noteRunId);
    const failedHost = f.transport.hosts.get("codex");
    const failedThread = failedHost.threads.find(
      (thread) => thread.id === failedRun.runtimeSessionRef.sessionId,
    );
    const failedTurn = failedThread.turns.find(
      (turn) => turn.id === failedRun.runtimeTurnRef.turnId,
    );
    emitReplyText(noteRunId, "checking-position", "我先核对这段会话的阅读位置。", "commentary");
    await verifyPlainProgress(dialog, "我先核对这段会话的阅读位置。");
    failedTurn.status = "failed";
    failedTurn.error = { message: "No space left on device" };
    failedHost.emit({
      known: true,
      type: "complete",
      method: "turn/completed",
      threadId: failedThread.id,
      turnId: failedTurn.id,
      status: "failed",
    });
    await waitUntil(() => observedFailures.has(noteRunId), "live terminal error", 12_000);
    const diskErrors = dialog
      .locator(".chat-bubble.is-error")
      .filter({ hasText: "No space left on device" });
    await diskErrors.filter({ hasText: /^错误：/u }).waitFor();
    await dialog.getByText(/^失败 ·/u).waitFor();
    assert.equal(
      await diskErrors.count(),
      1,
      "history and the live notification share one terminal error",
    );
    await screenshot("33-one-background-error", dialog);

    const retryText = "继续核对，阅读位置会保留吗？";
    await followUp.fill(retryText);
    backgroundTasks.getChat = () => ({
      handle(method, params) {
        if (method === "chat.send" && params.prompt === retryText) {
          throw Object.assign(new Error("Fixture admission rejection"), {
            admissionAccepted: false,
          });
        }
        return getChat().handle(method, params);
      },
    });
    try {
      await dialog.getByRole("button", { name: "发送", exact: true }).click();
      await dialog.getByRole("alert").filter({ hasText: "输入内容已保留" }).waitFor();
      await dialog.getByText(/^失败 · .*第 4 次执行/u).waitFor();
      assert.equal(await followUp.inputValue(), retryText);
      assert.equal(records()[0].generations[3].runId, null);
      await screenshot("34-rejected-draft", dialog);
    } finally {
      backgroundTasks.getChat = getChat;
    }
    await dialog.getByRole("button", { name: "发送", exact: true }).click();
    await waitUntil(
      () =>
        f.service.workRunCoordinator.getRun(records()[0].generations[4]?.runId)?.status ===
        "running",
      "manual retry starts exactly one follow-up",
      12_000,
    );
    const retried = f.service.workRunCoordinator.getRun(records()[0].generations[4].runId);
    assert.equal(retried.sourceId, failedRun.sourceId);
    await f.complete(retried, "继续核对保留原有阅读位置。");
    await dialog.getByText("继续核对保留原有阅读位置。", { exact: true }).waitFor();
    await dialog.getByText(/^已完成 ·/u).waitFor();
    assert.equal(
      await dialog.locator(".is-user .chat-bubble").filter({ hasText: retryText }).count(),
      1,
    );
    assert.equal(await diskErrors.count(), 1);
    assert.equal(await followUp.inputValue(), "");
    await screenshot("35-background-follow-up", dialog);
    await page.keyboard.press("Escape");
    assert.equal(await mainDraft.inputValue(), "主聊天里正在写的内容");
    await mainDraft.fill("");
    const taskCard = page.getByRole("button", { name: /^后台任务 · 比较产品 A、B、C 的定价/u });
    await taskCard.click();
    const taskDialog = page.getByRole("dialog", { name: /^比较产品 A、B、C 的定价/u });
    await taskDialog.getByText("任务说明", { exact: true }).waitFor();
    const taskDraft = taskDialog.getByPlaceholder("给这个任务补充或纠正要求…");
    await taskDraft.fill("报价含税吗？");
    await taskDialog
      .locator(".chat-group.is-assistant")
      .filter({ hasText: "B 最便宜" })
      .getByRole("button", { name: "引用", exact: true })
      .last()
      .click();
    const taskQuote = taskDialog.locator("[data-chat-composer] > .chat-quote-bar");
    assert.match(await taskQuote.innerText(), /B 最便宜/u);
    assert.deepEqual(await taskQuote.evaluate(quoteStyle), standardQuoteStyle);
    assert.equal(await taskDraft.inputValue(), "报价含税吗？");
    await screenshot("15-task-quote", taskDialog.locator("[data-chat-composer]"));
    await taskDialog.getByRole("button", { name: "移除引用" }).click();
    await taskQuote.waitFor({ state: "hidden" });
    assert.equal(await taskDraft.inputValue(), "报价含税吗？");
    const taskSource = "基础版每月 8 元";
    const taskComment =
      "请说明这个基础版价格是否含税、是否适用新用户优惠、到期后按什么价格续费。另外请用账单上的月费和年费分别举例，列出有没有额外的手续费，以及在购买前可以在哪个页面核对实际扣款金额。";
    await choose(taskSource, 0, taskDialog);
    const taskToolbar = taskDialog.locator(".chat-excerpt-popup.is-actions");
    await taskToolbar.waitFor();
    assert.deepEqual(await taskToolbar.getByRole("button").allInnerTexts(), ["添加到对话"]);
    await verifySelectionCopy(taskSource);
    await addModalNote(taskDialog, taskSource, taskComment);
    const taskStrip = taskDialog.locator(".chat-excerpt-strip");
    await taskStrip.waitFor();
    assert.deepEqual(await taskStrip.locator(".chat-excerpt-open").allInnerTexts(), [
      "1 · " + taskSource,
    ]);
    await taskDialog.getByRole("button", { name: "引用 1", exact: true }).waitFor();
    await screenshot("30-background-task-selection", taskDialog);
    await page.keyboard.press("Escape");
    await taskDialog.waitFor({ state: "hidden" });
    assert.equal(
      await mainComposer.locator(".chat-excerpt-open").count(),
      1,
      "task notes stay in that task",
    );
    await taskCard.click();
    await taskStrip.waitFor();
    assert.deepEqual(
      await taskStrip.locator(".chat-excerpt-open").allInnerTexts(),
      ["1 · " + taskSource],
      "reopening the task restores its note",
    );
    await taskDraft.fill("报价含税吗？");
    await taskDialog.getByRole("button", { name: "发送", exact: true }).click();
    const taskRecord = () => f.service.backgroundTaskStore.get(preview.tasks.pricing);
    await waitUntil(
      () => taskRecord().generations[1]?.runId,
      "annotated supplement dispatched to the background task",
      12_000,
    );
    const taskRunId = taskRecord().generations[1].runId;
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(taskRunId)?.status === "running",
      "background task supplement running",
      12_000,
    );
    const taskPrompt = parseChatAnnotations(
      visibleBackgroundInstruction(
        f.service.backgroundTaskStore.readPrompt(preview.tasks.pricing, 2),
      ),
    );
    assert.equal(taskPrompt.body, "报价含税吗？");
    assert.deepEqual(
      taskPrompt.notes.map(({ number, text, comment }) => ({ number, text, comment })),
      [{ number: 1, text: taskSource, comment: taskComment }],
    );
    assert.equal(records().length, 1, "adding a task annotation does not create a background chat");
    await taskStrip.waitFor({ state: "hidden" });
    await taskDialog
      .getByRole("button", { name: "引用 1", exact: true })
      .waitFor({ state: "hidden" });
    const taskProgress = "我先核对基础版的价格和税费说明。";
    emitReplyText(taskRunId, `progress-${taskRunId}`, taskProgress, "commentary");
    await verifyPlainProgress(taskDialog, taskProgress);
    const taskReply =
      "报价为每月 8 元，税费以结算页为准。续费前可在套餐页面核对下一期的实际扣款金额。";
    await f.complete(f.service.workRunCoordinator.getRun(taskRunId), "### 注释 1\n\n" + taskReply);
    await taskDialog.getByText(/^已完成 ·.*第 2 次执行/u).waitFor();
    const taskAnswer = taskDialog.locator("[data-chat-annotation-reply]");
    await taskAnswer.waitFor();
    await verifyPlainProgress(taskDialog, taskProgress);
    await verifyTruncatedComment(taskAnswer, taskComment);
    assert.equal(await taskAnswer.locator("[data-chat-annotation-answer]").innerText(), taskReply);
    await screenshot("32-background-task-final", taskDialog);
    await page.mouse.move(3, 2);
    await taskAnswer.hover();
    const taskHint = taskDialog.locator("[data-chat-annotation-hint]");
    await taskHint.waitFor();
    assert.deepEqual(await taskHint.locator("dd").allInnerTexts(), [taskSource, taskComment]);
    await screenshot("33-background-task-detail", taskDialog);
    await page.mouse.move(3, 2);
    await taskHint.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await taskDialog.waitFor({ state: "hidden" });
    await taskCard.click();
    await taskAnswer.waitFor();
    await verifyPlainProgress(taskDialog, taskProgress);
    await verifyTruncatedComment(taskAnswer, taskComment);
    await page.keyboard.press("Escape");
    await taskDialog.waitFor({ state: "hidden" });
    const secondSelection = "等后台健康检查完成再更新";
    const secondQuestion = "后台会核对哪些变化？";
    await choose(secondSelection);
    await ask.click();
    await questionInput.fill(secondQuestion);
    await questionInput.press("Enter");
    await waitUntil(
      () => records().find((task) => task.id !== record.id)?.generations[0]?.runId,
      "second private chat created",
      12_000,
    );
    const secondRunId = records().find((task) => task.id !== record.id).generations[0].runId;
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(secondRunId)?.status === "running",
      "second private chat running",
      12_000,
    );
    const longReply = [
      "核对会话状态和最近的消息。",
      ...Array.from(
        { length: 34 },
        (_, i) => `第 ${i + 1} 步。核对本地缓存和远端会话状态，有更新时刷新对应记录。`,
      ),
    ].join("\n\n");
    await f.complete(f.service.workRunCoordinator.getRun(secondRunId), longReply);
    await dialog.getByText("核对会话状态和最近的消息。", { exact: true }).waitFor();
    const expanded = await dialog.evaluate(dialogGeometry);
    assert.ok(
      expanded.height > 800 && expanded.height <= expanded.maxHeight && expanded.footerAtBottom,
      "long replies expand the dialog up to the viewport limit",
    );
    await page.setViewportSize({ width: desktopViewport.width, height: 440 });
    const compact = await dialog.evaluate(dialogGeometry);
    assert.equal(compact.height, 360, "the dialog leaves 40px above and below in a short viewport");
    assert.ok(
      compact.canScroll && compact.footerAtBottom,
      "the long reply scrolls above the visible composer",
    );
    await screenshot("18-side-chat-scroll", dialog);
    await page.setViewportSize(desktopViewport);
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    const checkCardOrder = async (stack) => {
      const { gaps, footerAbove, copyAbove, labels } = await stack.evaluate((list) => {
        const row = list.parentElement;
        const footer = row.querySelector(".chat-group__footer, [data-immersive-message-footer]");
        const copy = row.querySelector("button[title='复制为 Markdown'], button[title='复制']");
        const precedes = (el) =>
          !!el && (el.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
        const cards = Array.from(list.querySelectorAll(":scope > button"));
        return {
          gaps: cards.map(
            (card, index) =>
              card.getBoundingClientRect().top -
              (index ? cards[index - 1] : list.previousElementSibling).getBoundingClientRect()
                .bottom,
          ),
          footerAbove: precedes(footer),
          copyAbove: precedes(copy),
          labels: cards.map((card) => card.getAttribute("aria-label")),
        };
      });
      assert.ok(footerAbove && copyAbove, "background cards follow the time and copy action");
      assert.ok(
        gaps.every((gap) => Math.abs(gap - 8) < 0.5),
        `footer to first card and one card to the next must each be 8px: ${gaps}`,
      );
      return labels;
    };
    const verifyCardStack = async (root, white) => {
      const secondName = { name: /^后台聊天 · 后台会核对哪些变化？ · 已完成$/u };
      const second = root.getByRole("button", secondName);
      await second.scrollIntoViewIfNeeded();
      await second.getByText(secondSelection, { exact: true }).waitFor();
      const cards = root.locator("[data-side-chat]");
      assert.equal(await cards.count(), 2);
      const labels = await checkCardOrder(
        root
          .locator("[data-chat-background-cards]")
          .filter({ has: page.getByRole("button", secondName) }),
      );
      assert.match(labels[0], /这个缓存能解释一下吗？/u);
      assert.match(labels[1], /后台会核对哪些变化？/u);
      if (white)
        assert.ok(
          await cards.evaluateAll((elements) =>
            elements.every((card) =>
              getComputedStyle(card).backgroundImage.includes("rgb(255, 255, 255)"),
            ),
          ),
        );
    };
    const verifyTaskCards = async (root, row, footer, capture) => {
      const pricing = page.getByRole("button", { name: /^后台任务 · 比较产品 A、B、C 的定价/u });
      const labels = await checkCardOrder(
        root.locator("[data-chat-background-cards]").filter({ has: pricing }),
      );
      assert.equal(labels.length, 2);
      assert.match(labels[0], /^后台任务 · 比较产品/u);
      assert.match(labels[1], /^后台任务 · 调研三家竞品/u);
      const taskRow = root.locator(row).filter({ has: pricing });
      await taskRow.evaluate((item) =>
        item.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      await taskRow.locator(footer).hover();
      await screenshot(capture, taskRow);
    };
    await verifyTaskCards(page, ".chat-group", ".chat-group__footer", "25-background-task-order");
    await verifyCardStack(page, true);
    const sideGroup = page.locator(".chat-group").filter({ has: sideCard });
    await sideGroup.evaluate(async (group) => {
      const thread = group.closest("[data-chat-media-viewport]");
      thread.scrollTop = thread.scrollHeight;
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    await sideGroup.locator(".chat-group__footer").hover();
    await screenshot("17-side-chat-stack", sideGroup);
    await page.evaluate(() => localStorage.setItem("shoggoth.chat.immersive.v1", "1"));
    await page.reload();
    await chip.waitFor();
    const immersiveRoot = page.getByTestId("immersive-chat");
    await verifyTaskCards(
      immersiveRoot,
      "[data-immersive-message]",
      "[data-immersive-message-footer]",
      "26-immersive-background-task-order",
    );
    await verifyCardStack(immersiveRoot, false);
    const immersiveSideRow = immersiveRoot
      .locator("[data-immersive-message]")
      .filter({ has: sideCard });
    await immersiveSideRow.locator("[data-immersive-message-footer]").hover();
    await screenshot("23-immersive-side-chat-stack", immersiveSideRow);
    await immersiveSideRow.evaluate((el) =>
      el.scrollIntoView({ block: "center", behavior: "instant" }),
    );
    await sideBadge.waitFor();
    await verifySideBadgeColors();
    await screenshot("37-immersive-background-chat-badge", immersiveSideRow);
    await sideBadge.press("Space");
    await dialog.getByText("缓存保存最近读过的会话列表", { exact: false }).first().waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await choose("后台健康检查");
    await add.click();
    await comment.press("Enter");
    const immersiveComposer = immersiveRoot.locator("[data-chat-composer]");
    const immersiveChip = immersiveComposer.locator(".chat-excerpt-chip").first();
    assert.equal(
      await immersiveChip.evaluate((el) => getComputedStyle(el).borderTopColor),
      "rgba(255, 255, 255, 0.28)",
    );
    await screenshot("inline-remove-immersive", immersiveComposer);
    await immersiveComposer
      .getByRole("button", { name: "删除引用", exact: true })
      .last()
      .press("Space");
    assert.deepEqual(await immersiveComposer.locator(".chat-excerpt-open").allInnerTexts(), [
      "1 · " + phrase,
    ]);
    await choose(phrase, 1);
    await ask.waitFor();
    await screenshot("06-immersive");
    await verifySelectionCopy(phrase, false);
    await page.keyboard.press("Escape");
    const later = await f.send(sessionKey, "excerpt-ui-later", "展开说说更新过程。");
    await f.complete(
      later,
      "### 注释 1\n\n" +
        Array.from({ length: 10 }, (_, i) => `第 ${i + 1} 步，核对远端变化并记录本次更新。`).join(
          "\n\n",
        ),
    );
    await page.evaluate(() => localStorage.setItem("shoggoth.chat.immersive.v1", "0"));
    await page.reload();
    await chip.waitFor();
    await page
      .locator(".chat-thread:visible")
      .getByText("第 10 步", { exact: false })
      .last()
      .waitFor();
    const thread = page.locator(".chat-thread:visible");
    await thread.hover();
    const previousScroll = await thread.evaluate((el) => el.scrollTop);
    await page.mouse.wheel(0, -550);
    await page.waitForFunction(
      (top) => document.querySelector(".chat-thread")?.scrollTop < top,
      previousScroll,
    );
    const saveNote = async (text, note = "") => {
      await choose(text);
      await add.click();
      if (note) await comment.fill(note);
      await comment.press("Enter");
    };
    await saveNote("后台健康检查");
    await saveNote("恢复之前的聊天", "恢复后会保留阅读位置吗？");
    for (const text of [
      "先恢复之前的聊天",
      "笔记里写着",
      "再看打开应用的流程",
      "打开应用的流程",
      "可以先显示",
      "等后台健康检查完成再更新",
      "健康检查完成",
      "完成再更新",
    ])
      await saveNote(text, text === "笔记里写着" ? "22" : "");
    const strip = page.locator(".chat-excerpt-strip:visible");
    const metrics = await strip.evaluate((el) => {
      el.scrollLeft = 0;
      return {
        overflow: el.scrollWidth - el.clientWidth,
        bar: el.offsetHeight - el.clientHeight,
        style: getComputedStyle(el).scrollbarWidth,
      };
    });
    assert.ok(
      metrics.overflow > 80 && metrics.bar === 0 && metrics.style === "none",
      "many chips overflow without a scrollbar gutter",
    );
    await strip.hover();
    await page.mouse.wheel(0, 88);
    await page.waitForFunction(() => document.querySelector(".chat-excerpt-strip")?.scrollLeft > 0);
    const scrolledLeft = await strip.evaluate((el) => el.scrollLeft);
    await page.mouse.wheel(60, 0);
    await page.waitForFunction(
      (left) => document.querySelector(".chat-excerpt-strip")?.scrollLeft > left,
      scrolledLeft,
    );
    assert.ok(
      await strip.evaluate((el) => {
        el.scrollLeft = el.scrollWidth;
        return el.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }),
        );
      }),
      "wheel at the far end is released to its parent",
    );
    await page.mouse.move(80, 70);
    await page.keyboard.press("Escape");
    await screenshot("08-scroll-strip");
    const mark = page.locator(".chat-excerpt-mark").filter({ hasText: /^1$/u }).first();
    const bar = await mark.evaluate((button) => {
      const viewport = button.closest("[data-chat-media-viewport]");
      const toolbar = viewport.parentElement.querySelector(".chat-header").getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      const before = viewport.scrollTop;
      const style = getComputedStyle(button);
      viewport.scrollTop += rect.top - toolbar.bottom + 5;
      return {
        x: rect.x + 7,
        y: toolbar.bottom - 3,
        before,
        scrolled: viewport.scrollTop - before,
        bg: style.backgroundColor,
        fg: style.color,
      };
    });
    assert.equal(bar.bg, "rgb(0, 0, 0)");
    assert.equal(bar.fg, "rgb(255, 255, 255)");
    assert.ok(Math.abs(bar.scrolled) > 5, "source scrolled into the header");
    await mark.waitFor({ state: "hidden" });
    assert.ok(
      await page.evaluate(
        ({ x, y }) => !document.elementFromPoint(x, y)?.closest(".chat-excerpt-mark"),
        bar,
      ),
    );
    await screenshot("09-header-scroll");
    await page.locator(".chat-thread:visible").evaluate((el, before) => {
      el.scrollTop = before;
    }, bar.before);
    await mark.waitFor();
    const scrollStripRemovals = strip.getByRole("button", { name: "删除引用", exact: true });
    while ((await scrollStripRemovals.count()) > 5) {
      await scrollStripRemovals.last().click();
    }
    const send = page.locator('[data-send-entry="composerButton"]:visible');
    await send.click();
    await waitUntil(
      () =>
        f.service.transcriptStore
          .listEvents(source.profileId, source.id)
          .some((event) => event.kind === "user" && event.content.text?.includes("请先显示缓存。")),
      "excerpt-only main send",
      12_000,
    );
    await chip.waitFor({ state: "hidden" });
    await page.locator(".chat-excerpt-mark:not(.is-chat)").first().waitFor({ state: "detached" });
    assert.equal(
      await page.locator(".chat-excerpt-mark.is-chat").count(),
      2,
      "background chat badges outlive composer excerpts",
    );
    assert.equal(
      await page.evaluate(() => CSS.highlights?.get("chat-excerpts")?.size ?? 0),
      0,
      "submitting removes the source highlights",
    );
    const parent = f.service.transcriptStore.listEvents(source.profileId, source.id);
    assert.ok(!JSON.stringify(parent).includes("缓存保存最近读过的会话列表"));
    assert.ok(!JSON.stringify(parent).includes("收到新列表后替换旧列表"));
    const submitted = parent.findLast(
      (event) => event.kind === "user" && event.content.text?.includes("请先显示缓存。"),
    );
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(submitted.runId)?.status === "running",
      "main runtime accepting annotations",
      12000,
    );
    const actualInput = JSON.stringify(f.transport.hosts.get("codex").lastTurnStartParams.input);
    assert.match(actualInput, /Answer every annotation in order/u);
    assert.match(actualInput, /恢复后会保留阅读位置吗/u);
    const sections = [
      "启动时先显示**本地缓存**里的会话列表，上次读过的消息可以立即打开。",
      "后台健康检查会核对远端的消息和会话状态，完成后只更新有变化的内容。",
      "恢复时记录上次阅读的消息位置，打开会话后定位到那条消息。",
      "之前加载过的聊天可以直接从本地打开。",
      "笔记保留了上一次记录的内容。",
    ];
    const mainProgress = "我先核对启动时的会话恢复顺序。";
    const progressItemId = `progress-${submitted.runId}`;
    emitReplyText(submitted.runId, progressItemId, mainProgress, undefined, true);
    await verifyPlainProgress(page, mainProgress);
    emitReplyText(submitted.runId, progressItemId, mainProgress, "commentary");
    await page
      .locator(".chat-bubble:not(.is-streaming)")
      .filter({ hasText: mainProgress })
      .waitFor();
    await verifyPlainProgress(page, mainProgress);
    const reply = sections.map((s, i) =>
      i === 1 ? "**注释 2：**" + s : "### 注释 " + (i + 1) + "\n\n" + s,
    );
    const answers = page.locator("[data-chat-annotation-reply]:visible");
    emitReplyText(submitted.runId, `answer-${submitted.runId}`, reply[0], "final_answer", true);
    await answers.first().waitFor();
    assert.equal(await answers.count(), 1, "a confirmed final answer can stream its annotation");
    await f.complete(f.service.workRunCoordinator.getRun(submitted.runId), reply.join("\n\n"));
    const list = page.locator("[data-chat-sent-annotations]:visible");
    const hint = page.locator("[data-chat-annotation-hint]:visible");
    const fields = [
      phrase,
      longComment,
      "后台健康检查",
      "恢复之前的聊天",
      "恢复后会保留阅读位置吗？",
      "先恢复之前的聊天",
      "笔记里写着",
      "22",
    ];
    const verifyPairs = async (blocks) => {
      await blocks.first().evaluate(async (block) => {
        block.scrollIntoView({ block: "center", behavior: "instant" });
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      assert.deepEqual(
        await blocks.locator("[data-chat-annotation-answer]").allInnerTexts(),
        sections.map((text) => text.replaceAll("**", "")),
      );
      const rows = await blocks.evaluateAll((nodes) =>
        nodes.map((node, i) => {
          const line = node.querySelector("[data-chat-reply-comment]"),
            answer = node.querySelector("[data-chat-annotation-answer]");
          const icon = line.querySelector("svg"),
            label = line.querySelector("span");
          const iconBox = icon.getBoundingClientRect();
          return {
            comment: line?.textContent || "",
            gap: i
              ? node.getBoundingClientRect().top - nodes[i - 1].getBoundingClientRect().bottom
              : null,
            size: line && getComputedStyle(line).fontSize,
            weight: line && getComputedStyle(line).fontWeight,
            singleLine:
              label.getBoundingClientRect().height === 16 &&
              getComputedStyle(label).whiteSpace === "nowrap",
            ellipsized:
              label.scrollWidth > label.clientWidth &&
              getComputedStyle(label).textOverflow === "ellipsis",
            above: line.getBoundingClientRect().bottom <= answer.getBoundingClientRect().top,
            dots: icon.querySelectorAll("circle").length,
            leadingIcon:
              iconBox.width === 14 &&
              iconBox.height === (icon.querySelector("circle") ? 13 : 14) &&
              iconBox.right < label.getBoundingClientRect().left &&
              icon.getAttribute("aria-hidden") === "true" &&
              getComputedStyle(icon).color === getComputedStyle(line).color,
          };
        }),
      );
      assert.deepEqual(
        rows.map((row) => row.comment),
        [longComment, "后台健康检查", "恢复后会保留阅读位置吗？", "先恢复之前的聊天", "22"],
      );
      assert.deepEqual(
        rows.map((row) => row.dots),
        [3, 0, 3, 0, 3],
        "only user comments use the three-dot icon",
      );
      assert.ok(
        rows.every(
          (row) =>
            row.above &&
            row.leadingIcon &&
            (row.gap === null || row.gap >= 23) &&
            row.singleLine &&
            row.size === "12px" &&
            row.weight === "400",
        ),
      );
      assert.ok(rows[0].ellipsized, "the long comment is truncated with an ellipsis");
    };
    const verifyLabels = async (list) =>
      assert.ok(
        await list.evaluate((el) =>
          [...el.querySelectorAll("li")].every((item) => {
            const marker = getComputedStyle(item, "::marker"),
              label = getComputedStyle(item.querySelector("dt")),
              value = getComputedStyle(item.querySelector("dd"));
            return (
              marker.fontSize === "12px" &&
              label.fontSize === marker.fontSize &&
              label.color === marker.color &&
              label.fontWeight === "400" &&
              marker.fontWeight === "400" &&
              parseFloat(value.fontSize) > 12
            );
          }),
        ),
        "sent numbers and labels share the same small regular grey type",
      );
    await answers.nth(4).waitFor();
    await list.waitFor();
    await verifyPairs(answers);
    await verifyLabels(list);
    await verifyPlainProgress(page, mainProgress);
    await screenshot("29-final-annotations");
    assert.equal(
      await answers.first().locator("strong").innerText(),
      "本地缓存",
      "reply keeps Markdown formatting",
    );
    const earlierAnswer = page
      .locator(".chat-bubble")
      .filter({ hasText: "第 1 步，核对远端变化并记录本次更新。" });
    assert.equal(
      await earlierAnswer.getByRole("heading", { name: "注释 1", exact: true }).count(),
      1,
      "ordinary earlier message keeps its own heading",
    );
    assert.equal(
      await answers.getByRole("heading", { name: /^注释 \d/u }).count(),
      0,
      "annotated replies hide the model's section numbers",
    );
    assert.equal(await page.getByRole("button", { name: /条注释/u }).count(), 0);
    assert.deepEqual(await list.locator("dd").allTextContents(), fields);
    assert.deepEqual(
      await list.locator("li").evaluateAll((rows) => rows.map((row) => row.value)),
      [1, 2, 3, 4, 5],
    );
    assert.equal(await list.evaluate((el) => Boolean(el.closest(".is-user .chat-bubble"))), true);
    assert.equal(
      await page
        .locator(".chat-thread .is-user:visible")
        .filter({ hasText: "[chat-annotations/v1]" })
        .count(),
      0,
    );
    await list.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await screenshot("10-sent-notes");
    await answers
      .first()
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await answers.first().hover();
    await hint.waitFor();
    assert.deepEqual(await hint.locator("dd").allTextContents(), fields.slice(0, 2));
    const smallType = (el) => [getComputedStyle(el).fontSize, getComputedStyle(el).color];
    assert.deepEqual(
      await answers.first().locator("[data-chat-reply-comment]").evaluate(smallType),
      await hint.locator("dt").first().evaluate(smallType),
    );
    await screenshot("11-reply-hover");
    await answers.nth(1).hover();
    await hint.filter({ hasText: "后台健康检查" }).waitFor();
    assert.deepEqual(await hint.locator("dd").allTextContents(), ["后台健康检查"]);
    await page.mouse.move(3, 2);
    await hint.waitFor({ state: "hidden" });
    await answers
      .last()
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await answers.nth(3).focus();
    await page.keyboard.press("Tab");
    await hint.waitFor();
    assert.deepEqual(await hint.locator("dd").allTextContents(), ["笔记里写着", "22"]);
    await page.keyboard.press("Escape");
    await hint.waitFor({ state: "hidden" });
    const lastAnswer = await answers.last().boundingBox();
    const dock = await page.locator(".chat-botdock:visible").boundingBox();
    assert.ok(lastAnswer.y + lastAnswer.height < dock.y, "last answer clears the composer");
    await screenshot("12-plain-replies");
    const quotedAnswer = "笔记保留了上一次记录的内容";
    const expectedOffset = await answers.last().evaluate((block, text) => {
      const clone = block.closest("[data-excerpt-event]").cloneNode(true);
      clone.querySelectorAll("[data-chat-reply-comment]").forEach((label) => {
        label.remove();
      });
      return clone.textContent.indexOf(text);
    }, quotedAnswer);
    await saveNote(quotedAnswer);
    await chip.waitFor();
    const newNote = await page.evaluate(
      (key) =>
        JSON.parse(localStorage.getItem("shoggoth.chat.excerpts.v1:" + key)).find(
          (note) => !note.sent,
        ),
      preview.sessionKey,
    );
    assert.equal(newNote.number, 1, "a new draft starts at 1 after submitting a batch");
    assert.ok(
      expectedOffset >= 0 &&
        newNote.start === expectedOffset &&
        newNote.end === expectedOffset + quotedAnswer.length,
      "displaying user comments preserves saved answer offsets",
    );
    await page
      .locator(".chat-excerpt-mark:visible")
      .filter({ hasText: new RegExp("^" + newNote.number + "$") })
      .waitFor();
    await page.evaluate((key) => {
      localStorage.setItem("shoggoth.chat.immersive.v1", "1");
      localStorage.removeItem("shoggoth.chat.excerpts.v1:" + key);
    }, preview.sessionKey);
    await page.reload();
    const immersive = page.getByTestId("immersive-chat");
    const immersiveAnswers = immersive.locator("[data-chat-annotation-reply]");
    const immersiveList = immersive.locator(
      "[data-user-row] [data-glass-panel] [data-chat-sent-annotations]",
    );
    await immersiveAnswers.nth(4).waitFor();
    await immersiveList.waitFor();
    assert.deepEqual(
      await immersiveList.locator("dd").allTextContents(),
      fields,
      "history restores inline notes without local anchor data",
    );
    await verifyPairs(immersiveAnswers);
    await verifyLabels(immersiveList);
    await verifyPlainProgress(immersive, mainProgress);
    await immersiveAnswers
      .last()
      .evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
    await immersiveAnswers.last().hover();
    await hint.waitFor();
    assert.deepEqual(await hint.locator("dd").allTextContents(), ["笔记里写着", "22"]);
    await screenshot("13-immersive-reply");
    console.log(
      "PASS 800px adaptive side-chat dialog, in-dialog selection and comments, exact selection and whole-message copy, successful and failed side-chat sends, child-only replies",
    );
    console.log(
      "PASS background task and background chat dialogs share selection and copy, separately scoped drafts, progress without annotations, single-line final reply previews and full hover details",
    );
    console.log(
      "PASS normal and immersive note typography, matching numbers, user comment then Markdown answer with 24px group spacing, selection offsets, hover/focus/Escape and history, chip wheel and badge stacking, isolated child chat and draft recovery",
    );
  } catch (error) {
    console.error(error);
    if (page) {
      console.error((await page.locator("body").innerText()).slice(-2700));
      if (screenshots)
        await page.screenshot({ path: path.join(screenshots, "failure.png") }).catch(() => {});
    }
    throw error;
  } finally {
    if (browser) await browser.close();
    if (desktop && desktop.exitCode === null && desktop.signalCode === null) {
      const stopped = once(desktop, "exit");
      desktop.kill();
      await stopped;
    }
    await preview.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
