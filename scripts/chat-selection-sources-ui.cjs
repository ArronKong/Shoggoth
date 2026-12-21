#!/usr/bin/env node
"use strict";

// node scripts/chat-selection-sources-ui.cjs [screenshots-directory]
// Real ChatPage, Service stores, REST and live history, with local fake model responses.
const assert = require("node:assert/strict");
const { randomUUID: id } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { _electron } = require("playwright");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { PROTOCOL_VERSION } = require("../app/agent-service/server");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { waitUntil } = require("./fixtures/runtime-bridge-harness.cjs");
const { startFixtureServer } = require("./shoggoth-background-task-preview.cjs");

async function complete(f, runId, text) {
  const read = () => f.service.workDispatcher.getRun(runId);
  await waitUntil(
    () => read()?.runtimeTurnRef || read()?.errorCode,
    "fixture turn " + runId,
    12000,
  );
  const run = read();
  assert.equal(run.status, "running", run.errorCode || runId);
  await f.complete(run, text);
}

async function seed(f) {
  const { service, profile, paths } = f;
  const ipc = (method, params) =>
    requestService(
      paths,
      { id: id(), token: readClientToken(paths), version: PROTOCOL_VERSION, method, params },
      { timeoutMs: 10000 },
    );
  const { job } = await ipc("cron.job.create", {
    operationId: id(),
    name: "今日热门产品榜单",
    enabled: false,
    profileId: profile.id,
    prompt: "每天晚上八点整理热门产品榜单，标注数据来源和更新时间。",
    workspace: null,
    schedule: { kind: "at", at: Date.now() + 60000 },
    misfirePolicy: "latest",
    maxCatchUp: 1,
    overlapPolicy: "skip",
    threadPolicy: "new",
    threadId: null,
    createdAt: Date.now(),
  });
  const { run } = await ipc("cron.run.trigger", {
    operationId: id(),
    jobId: job.id,
    createdAt: Date.now(),
  });
  await complete(
    f,
    run.id,
    "## 今日热门产品榜单\n\n截至北京时间 20:00，Product Hunt 榜单页面未显示排名和票数，无法核实实时名次。\n\n本期按产品发布时间排序，供浏览参考。",
  );
  const cron = service.chatSessionStore.getCronRunBinding(run.id).sessionKey;
  const { idea } = await ipc("inspiration.create", {
    operationId: id(),
    body: "做一个随手记录设计灵感的桌面便签，让助理帮我整理。",
  });
  const { latestExecution } = (
    await ipc("inspiration.start", {
      operationId: id(),
      id: idea.id,
      expectedRevision: idea.revision,
      backendId: profile.backendId,
      agentId: profile.agentId,
      instruction: "",
      workspace: null,
    })
  ).idea;
  await complete(
    f,
    latestExecution.runId,
    "## 灵感便签的第一版\n\n你只要写下一句话，助理就能在每周末自动整理同类灵感。\n\n所有便签都保留原文，你可以随时回看。",
  );
  const note = latestExecution.sessionKey;
  const rows = (
    await ipc("chat.session.list", {
      profileId: profile.id,
      includeArchived: false,
      cursor: null,
      limit: 100,
    })
  ).sessions;
  assert.equal(rows.find((row) => row.sessionKey === cron)?.cronJobId, job.id);
  assert.equal(rows.find((row) => row.sessionKey === note)?.inspirationId, idea.id);
  const names = ["阿岚", "小桐"];
  for (const name of names) {
    await ipc("agent.create", {
      operationId: id(),
      backendId: profile.backendId,
      name,
      defaultCwd: null,
      createdAt: Date.now(),
    });
  }
  const profiles = names.map((name) =>
    service.productStore.listAgentProfiles().find((p) => p.name === name),
  );
  const view = await ipc("group.create", {
    operationId: id(),
    name: "产品体验讨论",
    purpose: "",
    members: profiles.map(({ backendId, agentId }) => ({ backendId, agentId })),
  });
  const groupId = view.group.id;
  const initial = "@all 你们觉得桌面便签的第一版应该优先做什么？";
  await ipc("group.send", {
    groupId,
    clientMessageId: id(),
    body: initial,
    mentions: [],
    replyTo: null,
    attachments: [],
  });
  const history = () => service.groupChatStore.listMessages({ groupId, limit: 50 }).messages;
  for (const [i, answer] of [
    "为了避免打断思路，建议先做快捷键唤起便签，记录时不用切换窗口。",
    "浏览网页时，我会优先支持从选中文字创建便签，再让助理整理成待办。",
  ].entries()) {
    const active = () =>
      service.groupChatStore
        .runningOpportunities()
        .find(
          (item) =>
            item.groupId === groupId &&
            item.runId &&
            service.workDispatcher.getRun(item.runId)?.status === "running",
        );
    await waitUntil(active, "group member " + i, 12000);
    await complete(f, active().runId, answer);
    await waitUntil(
      () => history().some((item) => item.body === answer && !item.origin?.streaming),
      "group answer",
    );
  }
  const messages = history();
  assert.deepEqual(
    messages.map((m) => m.author.kind),
    ["user", "member", "member"],
  );
  const published = await ipc("group.get", { groupId });
  const senders = messages.slice(1).map((message) => {
    const member = published.members.find((item) => item.id === message.author.memberId);
    const binding = service.groupChatStore.getDiscussionBinding(groupId, member.id);
    assert.ok(member.backgroundChatKey && !member.backgroundChatKey.includes(binding.sessionKey));
    return {
      name: member.displayName,
      profileId: profiles.find((p) => p.agentId === member.agentId).id,
      messageId: message.id,
      backgroundChatKey: member.backgroundChatKey,
      sessionKey: binding.sessionKey,
    };
  });
  assert.notEqual(senders[0].profileId, senders[1].profileId);
  return { cron, note, view, history, senders };
}

async function textBounds(root, text) {
  return root.evaluate(async (el, text) => {
    await document.fonts.ready;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const index = node.data.indexOf(text);
      if (index < 0) continue;
      const range = document.createRange();
      range.setStart(node, index);
      range.setEnd(node, index + text.length);
      const bounds = Array.from(range.getClientRects()).at(-1);
      return {
        left: bounds.left,
        right: bounds.right,
        bottom: bounds.bottom,
        y: bounds.top + bounds.height / 2,
      };
    }
    throw Error("Missing selection " + text);
  }, text);
}

// Measure a real text range and drag across it. This also exercises the floating
// toolbar's viewport, pointer handling and access to the source event.
async function choose(page, text) {
  const root = page.locator("[data-excerpt-event]:visible").filter({ hasText: text }).first();
  await root.waitFor();
  await root.evaluate((el) => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const rect = await textBounds(root, text);
  await page.mouse.move(rect.left + 1, rect.y);
  await page.mouse.down();
  await page.mouse.move(rect.right - 1, rect.y, { steps: 10 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection().toString()), text);
  await page.getByRole("button", { name: "添加到对话", exact: true }).waitFor();
  return root.getAttribute("data-excerpt-event");
}

async function exercise(f, server, page, sources) {
  const output = process.argv[2];
  const capture = async (name) => {
    if (!output) return;
    fs.mkdirSync(output, { recursive: true });
    const pathName = path.join(output, name + ".png");
    if (await dialog.isVisible()) {
      await dialog.screenshot({ path: pathName, animations: "disabled" });
      return;
    }
    const header = await page.locator(".chat-header:visible").first().boundingBox();
    const last = await page.locator(".chat-group.is-assistant:visible").last().boundingBox();
    await page.screenshot({
      path: pathName,
      animations: "disabled",
      clip: { x: header.x - 30, y: 0, width: header.width + 60, height: last.y + last.height + 32 },
    });
  };
  const { service } = f;
  const store = service.backgroundTaskStore;
  const dialog = page.getByRole("dialog", { name: /后台聊天/u });
  const checkGroupTitle = async (member) => {
    const header = dialog.locator("header");
    await header.getByRole("heading", { name: member.name + " 后台聊天", exact: true }).waitFor();
    assert.equal(await header.locator("[data-chat-agent-title]").count(), 1);
    assert.equal(await header.locator("[data-avatar-state]").count(), 0);
  };
  const ask = page.getByRole("button", { name: "在后台聊天中提问", exact: true });
  const input = dialog.getByPlaceholder("输入你的问题…");
  const close = async () => {
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
  };
  const sessionUrl = (key) =>
    server.url + "?" + new URLSearchParams({ session: "agent:" + f.profile.agentId + ":" + key });
  const send = async (question, action) => {
    await input.fill(question);
    const response = page.waitForResponse(
      (r) =>
        r.url().endsWith("/__api/background-tasks/" + action) && r.request().method() === "POST",
    );
    await input.press("Enter");
    const result = await response;
    const data = await result.json();
    assert.equal(result.status(), 200, JSON.stringify(data));
    return { body: result.request().postDataJSON(), task: data.task };
  };
  const reply = async (task, text) => {
    const generation = () => store.get(task.taskId).generations[task.generation - 1];
    await waitUntil(() => generation()?.runId, "child admission", 12000);
    await complete(f, generation().runId, text);
    await dialog.getByText(text, { exact: true }).first().waitFor();
    await dialog.getByText(/^已完成 ·/u).waitFor();
    assert.equal(await dialog.getByRole("alert").count(), 0);
    assert.equal(generation().report.state, "withheld");
  };
  const open = async (name, phrase, question, answer, source) => {
    const before = store.count();
    const parent = service.chatSessionStore.getSession(source.sessionKey);
    const eventId = await choose(page, phrase);
    await ask.waitFor();
    await capture(name + "-selection");
    await ask.click();
    await input.waitFor();
    if (source.messageId) await checkGroupTitle(source);
    assert.equal(
      await dialog.locator("[data-chat-composer] > .chat-quote-bar").innerText(),
      phrase,
    );
    assert.equal(store.count(), before, "selection alone never creates a chat");
    const { body, task } = await send(question, "chat");
    const record = store.get(task.taskId);
    assert.equal(store.count(), before + 1);
    assert.equal(record.profileId, source.profileId);
    if (source.messageId) assert.equal(eventId, source.messageId);
    if (source.backgroundChatKey) assert.equal(body.sessionKey, source.backgroundChatKey);
    assert.equal(record.sourceSessionKey, source.sessionKey);
    assert.equal(record.selection.eventId, eventId);
    assert.equal(body.selectedText, phrase);
    assert.deepEqual(body.selection, record.selection);
    await reply(task, answer);
    if (source.messageId) await checkGroupTitle(source);
    const childKey = store.get(task.taskId).childSessionKey;
    assert.ok(store.isSideChatSession(childKey));
    const child = service.chatSessionStore.getSession(childKey);
    assert.equal(child.profileId, source.profileId);
    assert.equal(child.permissionMode, "request-approval");
    assert.equal(
      service.chatSessionStore.getSession(source.sessionKey).permissionMode,
      parent.permissionMode,
    );
    if (source.messageId) {
      const prompt = store.readPrompt(task.taskId, 1);
      const published = sources.history().find((item) => item.id === source.messageId);
      assert.ok(prompt.includes(published.body));
      assert.doesNotMatch(prompt, /Current speaking queue:|\[Group "/u);
    }
    await dialog.locator(".chat-quote-ref").filter({ hasText: phrase }).waitFor();
    await capture(name + "-answer");
    await close();
    const card = page.locator("[data-side-chat]:visible").filter({ hasText: question });
    await card.scrollIntoViewIfNeeded();
    await card.getByText(phrase, { exact: true }).waitFor();
    const badge = page.getByRole("button", { name: "后台聊天 · " + question, exact: true });
    await badge.waitFor();
    const marker = await badge.boundingBox();
    const text = await textBounds(
      page.locator(`[data-excerpt-event="${eventId}"]:visible`).filter({ hasText: phrase }).first(),
      phrase,
    );
    assert.equal(
      await badge.evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(0, 0, 0)",
    );
    assert.ok(
      Math.abs(marker.x + 8 - text.right) < 2 && Math.abs(marker.y - text.bottom) < 2,
      name + " badge at the lower right of the selection",
    );
    await capture(name + "-badge");
    await badge.click();
    await dialog.getByText(answer, { exact: true }).waitFor();
    if (source.messageId) await checkGroupTitle(source);
    await close();
    console.log("PASS", name, "source, selected quote, private child, badge and card");
    return { body, task, card, childKey, answer };
  };
  await page.goto(sessionUrl(sources.cron));
  await open(
    "cron",
    "未显示排名和票数",
    "这份榜单还能用来比较热度吗？",
    "只能用来发现新品。缺少票数和排名时，发布时间无法说明产品的受欢迎程度。",
    { profileId: f.profile.id, sessionKey: sources.cron },
  );
  await choose(page, "未显示排名和票数");
  await page.getByRole("button", { name: "添加到对话", exact: true }).click();
  await page.getByPlaceholder("添加可选评论…").press("Enter");
  const reference = page.getByRole("button", { name: "引用 1", exact: true });
  await reference.waitFor();
  const top = await reference.boundingBox();
  const bottom = await page.locator(".chat-excerpt-mark.is-chat:visible").boundingBox();
  assert.ok(
    Math.abs(top.x - bottom.x) < 1 && top.y + top.height < bottom.y,
    "the markers share the selection end",
  );
  await capture("cron-both");
  await page.goto(sessionUrl(sources.note));
  await open(
    "note",
    "自动整理同类灵感",
    "怎么保留每条灵感的原文？",
    "每周生成一份独立的整理清单，每一项都附上原便签的链接。",
    { profileId: f.profile.id, sessionKey: sources.note },
  );
  const group = page.getByTitle(sources.view.group.name, { exact: true });
  await group.click();
  const original = sources.history();
  await choose(page, "第一版应该优先做什么");
  assert.equal(await ask.count(), 0, "a user's own group message has no Agent sender");
  await page.keyboard.press("Escape");
  const draft = page.locator("[data-group-composer-input]");
  await draft.click();
  await page.keyboard.insertText("我们再讨论下周的安排。");
  const savedDraft = await draft.innerText();
  assert.match(savedDraft, /我们再讨论下周的安排/u);
  const first = await open(
    "group-first",
    "快捷键唤起便签",
    "怎么避免快捷键冲突？",
    "首次设置时检查组合键是否已被占用，并提供自定义入口。",
    sources.senders[0],
  );
  const second = await open(
    "group-second",
    "从选中文字创建便签",
    "怎样保留选中文字的来源？",
    "可以把网页标题和链接一起存到便签里，点击链接就能回到原文。",
    sources.senders[1],
  );
  assert.notEqual(first.body.sessionKey, second.body.sessionKey);
  assert.equal(await draft.innerText(), savedDraft);
  assert.deepEqual(sources.history(), original, "the source group never receives a private answer");
  await capture("group-cards");
  // Replacing the anchor with a different author's event must fail even if
  // both members are eligible and have active sessions in this same group.
  const forged = await page.request.post(server.base + "/__api/background-tasks/chat", {
    data: { ...second.body, sessionKey: first.body.sessionKey, operationId: id() },
  });
  assert.equal((await forged.json()).code, "BACKGROUND_TASK_SOURCE_REQUIRED");
  const wrongAuthor = await page.request.get(server.base + "/__api/background-tasks/detail", {
    params: { sessionKey: first.body.sessionKey, taskId: second.task.taskId },
  });
  assert.equal((await wrongAuthor.json()).code, "BACKGROUND_TASK_NOT_FOUND");
  assert.equal(store.count(), 4);
  await page.reload();
  await group.click();
  await first.card.waitFor();
  await second.card.click();
  await dialog.getByText(second.answer, { exact: true }).waitFor();
  await checkGroupTitle(sources.senders[1]);
  assert.equal(await dialog.getByText(first.answer, { exact: true }).count(), 0);
  const followup = await send("如果没有网址呢？", "control");
  assert.equal(followup.task.taskId, second.task.taskId);
  assert.equal(followup.task.generation, 2);
  await reply(followup.task, "可以只保存应用名称和摘录时间。");
  assert.equal(store.get(followup.task.taskId).childSessionKey, second.childKey);
  assert.deepEqual(sources.history(), original);
  await capture("group-reopened");
  console.log(
    "PASS two group authors, preserved draft, wrong-author rejection and private follow-up after reload",
  );

  // No child observer is open when this approval arrives. The sidebar should
  // lead the user back to this member's chat, not a public group prompt.
  const approval = await send("请帮我确认当前应用名称。", "control");
  assert.equal(approval.task.taskId, second.task.taskId);
  assert.equal(approval.task.generation, 3);
  await close();
  await page.locator(".chat-agent").filter({ hasText: f.profile.name }).first().click();
  await draft.waitFor({ state: "hidden" });
  const record = () => store.get(second.task.taskId);
  const currentRun = () => {
    const runId = record().generations[2].runId;
    return runId && service.workRunCoordinator.getRun(runId);
  };
  await waitUntil(
    () => currentRun()?.runtimeTurnRef && currentRun().status === "running",
    "approval turn",
    12000,
  );
  const run = currentRun(),
    ref = run.runtimeSessionRef;
  const host = [...f.transport.handles.values()].find(
    (handle) =>
      handle.runtime === ref.runtime &&
      handle.runtimeProfileId === ref.runtimeProfileId &&
      handle.runtimeAccountId === ref.runtimeAccountId,
  ).host;
  const response = host.request(
    "item/commandExecution/requestApproval",
    {
      threadId: ref.sessionId,
      turnId: run.runtimeTurnRef.turnId,
      itemId: "side-chat-approval",
      command: "printf 'Shoggoth'",
      cwd: record().childWorkspace,
      reason: "确认应用名称",
    },
    503,
  );
  response.catch(() => {});
  const pending = group.getByText("后台任务待审批", { exact: true });
  await pending.waitFor();
  assert.equal(await page.getByText("后台任务待审批", { exact: true }).count(), 1);
  await group.click();
  await checkGroupTitle(sources.senders[1]);
  await dialog.getByText(second.answer, { exact: true }).waitFor();
  const deny = dialog.getByRole("button", { name: "拒绝", exact: true });
  await deny.waitFor();
  await capture("group-approval");
  await deny.click();
  await pending.waitFor({ state: "hidden" });
  assert.equal((await response).decision, "decline");
  await reply(approval.task, "已取消检查，没有执行命令。");
  await close();
  assert.deepEqual(sources.history(), original);
  console.log(
    "PASS approval in closed group side chat routes back to the author and clears on denial",
  );
}

async function run() {
  const f = await openHandoffFixture({ serviceOptions: { memoryCore: false } });
  let server, desktop, page;
  try {
    const sources = await seed(f);
    console.log("PASS real Cron, inspiration and group fixtures");
    server = await startFixtureServer(0, f);
    const host = path.join(f.root, "selection-host.cjs");
    fs.writeFileSync(
      host,
      `const { app, BrowserWindow } = require("electron");
      app.setPath("userData", ${JSON.stringify(path.join(f.root, "desktop-profile"))});
      let main;
      app.whenReady().then(() => {
        main = new BrowserWindow({ width:1250, height:880, show:false, webPreferences:{ backgroundThrottling:false } });
        main.loadURL("about:blank");
      });`,
    );
    desktop = await _electron.launch({ executablePath: require("electron"), args: [host] });
    page = await desktop.firstWindow();
    await page.setViewportSize({ width: 1250, height: 1090 });
    page.setDefaultTimeout(12000);
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.addInitScript(() => {
      localStorage.setItem("openclaw.i18n.locale", "zh-CN");
      localStorage.setItem("openclaw.theme", "light");
    });
    await exercise(f, server, page, sources);
    assert.deepEqual(pageErrors, []);
  } catch (error) {
    if (page)
      console.error(
        await page
          .locator("body")
          .innerText({ timeout: 2000 })
          .catch(() => ""),
      );
    throw error;
  } finally {
    try {
      await desktop?.close();
    } finally {
      await (server ?? f).close();
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
