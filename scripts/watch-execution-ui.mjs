#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import dto from "../app/core/connector-dto.js";

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const card = {
    setupId: "setup-" + "a".repeat(64),
    toolkit: "agently-mail",
    status: "chooseAccount",
    accounts: [{ id: "design", name: "design@example.test" }],
  };
  const validate = (value) =>
    dto.validateConnectorResult("connector.mcp.watch-connect.list", { items: [value] });
  assert.deepEqual(validate(card).items, [card]);
  validate({ ...card, status: "failed", errorCode: "MCP_REQUEST_ACCESS_DENIED" });
  assert.throws(() => validate({ ...card, authorizationUrl: "https://app.composio.dev/auth" }));
  assert.throws(() => validate({ ...card, accounts: [{ id: "bad/id", name: "demo" }] }));
  process.env.FOLLOW_UP_WATCH_PREVIEW = "1";
  process.argv.push("--follow-ups");
  await import("./chat-agent-capsule-ui.mjs");
}

// Only the local fixture responds. The thumbnail is an existing project asset.
export async function prepare(win) {
  const png = readFileSync(
    new URL("../app/manage-ui/src/assets/app-icons/shoggoth-ip.png", import.meta.url),
  ).toString("base64");
  const client = win.webContents.debugger;
  client.on("message", (_event, method, params) => {
    if (method !== "Fetch.requestPaused") return;
    const match = new URL(params.request.url).pathname.endsWith("/" + "a".repeat(64) + "/content");
    void client.sendCommand("Fetch.fulfillRequest", {
      requestId: params.requestId,
      responseCode: match ? 200 : 404,
      responseHeaders: [{ name: "Content-Type", value: "image/png" }],
      body: match ? png : "",
    });
  });
  await client.sendCommand("Fetch.enable", {
    patterns: [{ urlPattern: "*/managed-files/*/content*" }],
  });
}

export async function* exercise(immersive) {
  const { alpha, sessions, wait, settle, check, i18n } = window.followUpFixture;
  const sessionKey = sessions[0].key;
  const owner = { backendId: alpha.backendId, agentId: alpha.id, sessionKey };
  const prefix = "/__api/agents/" + alpha.id + "/managed-files/";
  const file = (letter, name, mimeType) => {
    const id = letter.repeat(64);
    return { id, name, mimeType, size: 25225, url: prefix + id + "/content?backend=shoggoth" };
  };
  const files = [
    file("a", "吉祥物定稿.png", "image/png"),
    file("b", "印刷要求.pdf", "application/pdf"),
  ];
  const bad = file("c", "其他私聊.pdf", "application/pdf");
  bad.url = bad.url.replace(alpha.id, "other");
  const now = Date.now();
  const provider = immersive ? "Gmail" : "Agent Mail";
  const assignment = {
    text: provider + " 一有新邮件，就把正文和附件都发到这里。",
    messageId: "original-request",
  };
  const setupId = "setup-" + "b".repeat(64);
  let setup = {
    setupId,
    toolkit: "agently-mail",
    status: "chooseAccount",
    accounts: [{ id: "design", name: "design@example.test" }],
  };
  const run = {
    state: "partial",
    model: "GPT-4.1",
    triggeredAt: now - 10_000,
    usage: { inputTokens: 1426, outputTokens: 185 },
    delivered: ["原文", ...files.map((f) => f.name)],
    pending: ["刀版图.zip · 暂时无法获取"],
  };
  const watch = {
    kind: "watch",
    id: "watch-" + "e".repeat(64),
    name: provider + " 新邮件",
    agentId: alpha.id,
    sessionKey,
    revision: 3,
    sourceKind: immersive ? "gmail" : "connector_event",
    state: "waiting",
    lastVerifiedAt: now - 1400,
    updatedAt: now,
    deadlineAt: null,
    nextCheckAt: null,
    intervalMs: null,
    reason: null,
    createdAt: now - 70_000,
    canResume: false,
    stopAfterDelivery: false,
    tracking: {
      action: "agent_run",
      anchorRunId: "watch-activation",
      updated: false,
      assignment,
      group: "active",
      access: "bound",
      actions: ["watch_pause", "watch_cancel", "watch_edit"],
      usage: { checks: 1, modelCalls: 0, tokens: null },
      timeline: [{ kind: "created", at: now - 70_000 }],
    },
  };
  const summary = () => {
    const { canResume, stopAfterDelivery, intervalMs, tracking, ...base } = watch;
    const { action, anchorRunId, updated, group, actions } = tracking;
    const trigger = {
      op: "new_event",
      confirmation: 1,
      intervalMs: null,
      ...(!immersive && { provider: "agently-mail" }),
    };
    return { ...base, tracking: { action, anchorRunId, updated, group, actions, trigger } };
  };
  const commands = [],
    authorizations = [],
    opened = [];
  const result = (body) =>
    new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
  window.followUpFetch = async (url, init) => {
    const input = init?.body ? JSON.parse(init.body) : Object.fromEntries(url.searchParams);
    if (url.pathname === "/__api/follow-ups")
      return result({
        supported: true,
        items: input.sessionKey && input.sessionKey !== sessionKey ? [] : [summary()],
      });
    check(input.id === watch.id && input.agentId === alpha.id, "watch owner");
    if (url.pathname === "/__api/follow-ups/detail") return result({ item: watch });
    if (input.action === "watch_pause" || input.action === "watch_resume") {
      check(
        input.expectedRevision === watch.revision &&
          input.operationId &&
          watch.tracking.actions.includes(input.action),
        "Menu command bound to current revision and allowed actions",
      );
      const pause = input.action === "watch_pause";
      watch.revision++;
      watch.state = pause ? "paused" : "waiting";
      watch.tracking.group = pause ? "paused" : "active";
      watch.tracking.actions[0] = pause ? "watch_resume" : "watch_pause";
    }
    commands.push(input);
    return result({ item: summary() });
  };
  const initialFetch = window.fetch;
  window.fetch = async (input, init) => {
    const url = new URL(String(input), location.origin);
    const data = init?.body ? JSON.parse(init.body) : Object.fromEntries(url.searchParams);
    if (url.pathname === "/__api/connectors/mcp/watch-connect") {
      return result({
        items: !immersive && setup && data.sessionKey === sessionKey ? [setup] : [],
      });
    }
    if (url.pathname === "/__api/connectors/mcp/watch-connect-start") {
      authorizations.push(data);
      setup = null;
      return result({ setupId, toolkit: "agently-mail", status: "continued" });
    }
    if (url.pathname.startsWith(prefix)) {
      const ref = files.find((entry) => url.pathname === prefix + entry.id);
      check(ref, "Only current agent files may be fetched");
      return result({
        file: { ...ref, fileId: ref.id, status: "available" },
        path: "/fixture/" + ref.name,
      });
    }
    if (url.pathname === "/__api/host/open-path") {
      opened.push(data.path);
      return result({ ok: true });
    }
    return initialFetch(input, init);
  };
  const refreshChat = () =>
    window.chatSocket.receive("session.message", { sessionKey, backendId: alpha.backendId });
  const text = () => document.body.innerText;
  const thread = () =>
    immersive ? document.querySelector('[data-testid="immersive-chat"]') : document;
  await wait(() => !!window.chatSocket && !!window.followUpFixture.header(), "Original chat");
  await settle();
  const history = [
    { id: assignment.messageId, role: "user", content: assignment.text, timestamp: now + 100 },
  ];
  window.trackingMessages = { [sessionKey]: history };
  refreshChat();
  await wait(() => text().includes(assignment.text), "Initial request");
  if (!immersive) {
    const request = () => document.querySelector("[data-composio-watch-requests]");
    document.dispatchEvent(new Event("visibilitychange"));
    await wait(() => request()?.textContent.includes("design@example.test"), "Verified identity");
    check(!request().querySelector("select") && !authorizations.length, "No implicit consent");
    yield "watch-authorization";
    setup.accounts.push({ id: "secondary", name: "art@example.test" });
    document.dispatchEvent(new Event("visibilitychange"));
    await wait(() => request()?.querySelector("select"), "Multiple mailboxes");
    const select = request().querySelector("select");
    check(!select.value && request().querySelector("button").disabled, "No guessed account");
    select.value = "design";
    select.dispatchEvent(new Event("change", { bubbles: true }));
    request().querySelector("button").click();
    await wait(() => authorizations.length === 1 && !request(), "Confirmed once");
    check(
      Object.entries({ ...owner, setupId, accountId: "design" }).every(
        ([k, v]) => authorizations[0][k] === v,
      ),
      "Resumes original request",
    );
  }
  history.push({
    id: "activated",
    role: "assistant",
    content: "好，我会留意这个邮箱。",
    timestamp: now + 300,
    shoggoth: { nativeUiVersion: 1, runId: watch.tracking.anchorRunId },
  });
  refreshChat();
  const task = () => thread()?.querySelector("[data-tracking-card]");
  await wait(task, "Task anchored to original turn");
  const chip = () => task().querySelector('[data-tracking-action="detail"]');
  check(
    chip().title.includes(i18n.t("chat.followUp.execution.target")),
    "Action and destination in tooltip",
  );
  check(
    task().closest("[data-watch-bubble]")?.textContent.includes("好，我会留意这个邮箱。") &&
      chip().textContent.includes(watch.name) &&
      chip().textContent.includes(i18n.t("chat.followUp.watch.active")) &&
      !task().querySelector("footer,header") &&
      !task().querySelector("[data-tracking-trigger]"),
    "Single message contains the reply and the active mailbox chip without a second task panel",
  );
  await wait(() => chip().querySelector("img")?.naturalWidth, "Bound mailbox icon");
  await settle();
  task().scrollIntoView({ block: "center", behavior: "instant" });
  await settle();
  check(task().getBoundingClientRect().bottom < innerHeight - 140, "Visible task controls");
  check(
    task().getBoundingClientRect().height <= 48 &&
      chip().getBoundingClientRect().height <= 34 &&
      getComputedStyle(chip()).borderRadius === "9999px",
    "Task matches the compact source chip",
  );
  yield "watch-waiting";
  const menu = () => document.querySelector('[data-tracking-menu="' + watch.id + '"]');
  const more = () => task().querySelector('[data-tracking-action="more"]');
  more().click();
  await wait(
    () =>
      menu()?.querySelector('[data-tracking-action="watch_pause"]') &&
      menu().querySelector('[data-tracking-action="watch_cancel"]'),
    "Original task actions in the overflow menu",
  );
  yield "watch-menu";
  menu()
    .querySelector('[role="menuitem"]')
    .dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  await wait(() => !menu() && !commands.length, "Dismiss without changing the task");
  const selectAction = async (action) => {
    more().click();
    const item = () => menu()?.querySelector('[data-tracking-action="' + action + '"]');
    await wait(item, "Menu action " + action);
    item().click();
    await wait(() => !menu(), "Closed the menu");
  };
  await selectAction("watch_pause");
  await wait(
    () => chip().textContent.includes(i18n.t("chat.followUp.state.paused")) && !more().disabled,
    "Paused inline",
  );
  yield "watch-paused";
  await selectAction("watch_resume");
  await wait(
    () => chip().textContent.includes(i18n.t("chat.followUp.watch.active")) && !more().disabled,
    "Resumed inline",
  );
  await selectAction("watch_cancel");
  const confirmEnd = () => document.querySelector('[role="alertdialog"]');
  await wait(
    () => confirmEnd()?.textContent.includes(i18n.t("chat.followUp.watch.confirm")),
    "Ending still requires confirmation",
  );
  [...confirmEnd().querySelectorAll("button")]
    .find((el) => el.textContent === i18n.t("common.cancel"))
    .click();
  await wait(() => !confirmEnd() && !more().disabled, "Canceled without ending the watch");
  check(
    commands.map((command) => command.action).join() === "watch_pause,watch_resume",
    "No implicit end or duplicate commands",
  );
  const detail = () => document.querySelector("[data-watch-execution]");
  const dialog = () => detail().closest('[role="dialog"]');
  watch.tracking.lastRun = { state: "running", triggeredAt: run.triggeredAt };
  task().querySelector('[data-tracking-action="detail"]').click();
  await wait(() => detail()?.dataset.watchExecution === "running", "Live execution");
  yield "watch-running";
  if (!immersive) {
    watch.tracking.lastRun.state = "waiting_input";
    await wait(
      () => detail()?.dataset.watchExecution === "waiting_input",
      "Refresh active run even without a task revision",
    );
    yield "watch-interactive";
  }
  dialog().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await wait(() => !detail(), "Return to chat");
  Object.assign(watch, {
    state: "needs_attention",
    reason: "WATCH_MAIL_EVIDENCE",
    retryEventId: "4".repeat(64),
  });
  Object.assign(watch.tracking, {
    group: "attention",
    lastRun: run,
    usage: { checks: 1, modelCalls: 1, tokens: 1611 },
  });
  watch.tracking.timeline.unshift({
    kind: "updated",
    at: now - 40_000,
    summary: "delivery,reviewFirst",
  });
  watch.tracking.actions.push("watch_retry");
  const notice = {
    action: "agent_run",
    kind: "condition_watch",
    watchId: watch.id,
    id: "notice-" + "1".repeat(64),
    cardKind: immersive ? "gmail" : "connector",
    original: true,
    title: "Internal watch title",
    sources: [{ label: provider, detail: "苏然 · 包装打样" }],
  };
  history.push({
    id: "delivery",
    role: "assistant",
    timestamp: now + 900,
    content:
      "苏然把吉祥物定稿发来了。**周三中午前**得确认尺寸，才能赶上周五打样。\n\n图和印刷要求都在下面。刀版图下载超时了，还差这个压缩包。\n\n```text\n定稿见附件。麻烦周三中午前确认一下印刷尺寸，我们周五安排打样。\n```",
    shoggoth: { proactiveNotice: notice, watchFiles: [...files, files[0], bad] },
  });
  refreshChat();
  const row = () => thread()?.querySelector("[data-watch-files]");
  await wait(row, "Structured file delivery");
  await wait(
    () => task().querySelector('[data-tracking-action="watch_retry"]'),
    "Task follows incoming delivery",
  );
  check(
    chip().textContent.includes(i18n.t("chat.followUp.state.needs_attention")) &&
      task().textContent.includes(i18n.t("chat.followUp.execution.reason.WATCH_MAIL_EVIDENCE")),
    "Incomplete delivery stays actionable",
  );
  row().scrollIntoView({ block: "end" });
  const preview = () => thread()?.querySelector("[data-chat-published-image]:not([hidden]) button");
  await wait(preview, "Image preview");
  await settle();
  const viewport = row().closest("[data-chat-media-viewport]");
  if (viewport) viewport.scrollTop = viewport.scrollHeight;
  else row().scrollIntoView({ block: "center", behavior: "instant" });
  await settle();
  check(row().getBoundingClientRect().bottom < innerHeight - 70, "Visible delivery");
  check(
    !text().includes(notice.title) &&
      !text().includes("agent_run") &&
      !text().includes(bad.name) &&
      thread()
        .querySelector("[data-watch-original]")
        ?.closest("[data-watch-bubble]")
        ?.querySelector("[data-watch-card]")?.dataset.watchCard === notice.cardKind &&
      thread().querySelector("[data-watch-original]")?.textContent.includes("印刷尺寸") &&
      text().includes(notice.sources[0].detail) &&
      row().querySelectorAll("button").length === 2,
    "Natural message, attributed source and only verified files",
  );
  yield "watch-delivery";
  preview().click();
  await wait(
    () => document.querySelector(".chat-lightbox__img")?.naturalWidth,
    "Thumbnail opens full image",
  );
  document.querySelector(".chat-lightbox__close").click();
  row().querySelectorAll("button")[1].click();
  await wait(() => opened[0] === "/fixture/印刷要求.pdf", "Open managed file");
  task().querySelector('[data-tracking-action="detail"]').click();
  await wait(detail, "Run details");
  const checkNoTokenUsage = () =>
    check(
      !dialog().querySelector("[data-run-token-usage]") &&
        !/tokens?|缓存命中|缓存读取|未缓存|用量明细|1,?611|1,?426|25,?540|21,?440|4,?100|25,?884|27,?495|83.9%/iu.test(
          dialog().textContent,
        ),
      "Follow-up details omit per-run, cached, and cumulative token usage",
    );
  check(
    [assignment.text, run.model, run.pending[0], ...run.delivered].every((value) =>
      dialog().textContent.includes(value),
    ),
    "Assignment, model and per-file state",
  );
  checkNoTokenUsage();
  yield "watch-detail";
  const fields = ["delivery", "reviewFirst"].map((key) =>
    i18n.t("chat.followUp.tracking.field." + key),
  );
  const revision = [...dialog().querySelectorAll("details li")].find((el) =>
    fields.every((field) => el.textContent.includes(field)),
  );
  check(
    revision && fields.every((field) => !field.startsWith("chat.")),
    "Confirmed edit appears on the task timeline",
  );
  revision.closest("details").open = true;
  revision.scrollIntoView({ block: "center", behavior: "instant" });
  await settle();
  yield "watch-revision";
  const press = (key) =>
    [...dialog().querySelectorAll("button")]
      .find((el) => el.textContent.trim() === i18n.t("chat.followUp.execution." + key))
      .click();
  if (!immersive) {
    press("original");
    await wait(
      () =>
        document
          .querySelector("[data-chat-message-located]")
          ?.textContent.includes(assignment.text),
      "Jump to the actual user message",
    );
    task().querySelector('[data-tracking-action="detail"]').click();
    await wait(detail, "Reopen task");
  }
  press("retry");
  await wait(() => commands.length === 3, "Targeted retry");
  const retry = commands[2];
  check(
    retry.action === "watch_retry" &&
      retry.eventId === watch.retryEventId &&
      retry.expectedRevision === watch.revision &&
      retry.operationId,
    "Retry bound to event and revision",
  );
  await settle();
  if (detail())
    dialog().dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
  await wait(() => !detail(), "Dismiss detail");
  const socket = window.chatSocket,
    responses = [],
    send = socket.send.bind(socket);
  const runId = "watch-background",
    requestId = "watch-request";
  socket.send = (raw) => {
    const request = JSON.parse(raw);
    if (request.method !== "chat.respond") return send(raw);
    responses.push(request.params);
    queueMicrotask(() =>
      socket.onmessage({
        data: JSON.stringify({
          type: "res",
          id: request.id,
          ok: true,
          payload: { run: { id: runId }, requestId, state: "responded" },
        }),
      }),
    );
  };
  const prompt = {
    version: 1,
    kind: "runtime_approval",
    runId,
    requestId,
    title: "确认访问",
    message: "要把印刷要求另存到工作区的「打样」文件夹吗？",
    fields: [],
    approvalChoices: ["once", "deny", "cancel"],
    expiresAt: null,
  };
  const interaction = () => document.querySelector("[data-watch-interaction] .chat-prompt");
  socket.receive("watch.interaction", { sessionKey, runId, state: "prompt", prompt });
  await wait(interaction, "Independent approval");
  yield "watch-approval";
  interaction().querySelector(".chat-prompt__btn:not(.is-primary)").click();
  await wait(() => responses.length === 1 && !interaction(), "Approval dismissed on confirmation");
  check(
    responses[0].requestId === requestId &&
      responses[0].sessionKey === sessionKey &&
      responses[0].choice === "deny",
    "Only answer background approval in the original chat",
  );
  const input = {
    ...prompt,
    requestId: "ask",
    kind: "user_input",
    message: "这次打样用多大尺寸？",
    approvalChoices: [],
    fields: [
      {
        id: "answer",
        type: "text",
        label: "确认尺寸",
        description: "",
        required: true,
        secret: false,
        options: [],
      },
    ],
  };
  socket.receive("watch.interaction", { sessionKey, runId, state: "prompt", prompt: input });
  await wait(() => interaction()?.querySelector(".chat-prompt__input"), "Waiting for input");
  yield "watch-input";
  socket.receive("watch.interaction", {
    sessionKey,
    runId,
    state: "promptExpire",
    requestId: input.requestId,
  });
  await wait(() => !interaction(), "Dismiss resolved interaction");
  const archive = file("d", "刀版图.zip", "application/zip");
  history.push({
    id: "supplement",
    role: "assistant",
    timestamp: now + 1100,
    content: "刀版图也下载好了，补在这里。",
    shoggoth: {
      proactiveNotice: {
        ...notice,
        original: undefined,
        id: "notice-" + "2".repeat(64),
        supplementOf: notice.id,
      },
      watchFiles: [archive],
    },
  });
  watch.tracking.actions.pop();
  Object.assign(watch, { state: "waiting", reason: null, retryEventId: undefined });
  Object.assign(watch.tracking, {
    group: "active",
    lastRun: { ...run, state: "delivered", delivered: [archive.name], pending: [] },
  });
  refreshChat();
  await wait(
    () => text().includes(i18n.t("chat.followUp.execution.supplement")),
    "Supplemental delivery",
  );
  await wait(
    () => !task().querySelector('[data-tracking-action="watch_retry"]'),
    "Task no longer needs a retry",
  );
  const rows = [...thread().querySelectorAll("[data-watch-files]")];
  check(
    rows.length === 2 &&
      rows[1].querySelectorAll("button").length === 1 &&
      rows[1].textContent === archive.name,
    "History shows only the missing attachment on the supplement",
  );
  rows[1].scrollIntoView({ block: "center", behavior: "instant" });
  await settle();
  yield "watch-supplement";
  const rounds = [
    [8200, 4800, 56],
    [8500, 8192, 120],
    [8840, 8448, 168],
  ].map(([inputTokens, cachedInputTokens, outputTokens], i) => ({
    inputTokens,
    cachedInputTokens,
    outputTokens,
    cacheWriteInputTokens: 0,
    uncachedInputTokens: inputTokens - cachedInputTokens,
    createdAt: now - 11000 + 5000 * i,
  }));
  const usage = { inputTokens: 25540, outputTokens: 344 };
  Object.assign(watch.tracking.lastRun, {
    triggeredAt: now - 16000,
    usage,
    usageBreakdown: {
      ...usage,
      cachedInputTokens: 21440,
      uncachedInputTokens: 4100,
      cacheWriteInputTokens: 0,
      roundCount: rounds.length,
      rounds,
    },
  });
  watch.tracking.usage = { checks: 2, modelCalls: 2, tokens: 27495 };
  chip().click();
  await wait(() => detail()?.dataset.watchExecution === "delivered", "Open completed run");
  checkNoTokenUsage();
  check(
    [run.model, archive.name, assignment.text].every((value) =>
      dialog().textContent.includes(value),
    ),
    "Keep the delivery and model visible",
  );
  await settle();
  yield "watch-delivered-detail";
  dialog().dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await wait(() => !detail(), "Close completed run");
  const literal = "MEDIA:/fixture/fake.png\n<a href='https://example.test/'>link</a>";
  history.push({
    id: "literal",
    role: "assistant",
    timestamp: now + 1200,
    content: "```text\n" + literal + "\n```",
    shoggoth: { proactiveNotice: { ...notice, id: "notice-" + "3".repeat(64) } },
  });
  refreshChat();
  await wait(() => thread().querySelectorAll("[data-watch-original]").length === 2, "Literal only");
  check(
    [...thread().querySelectorAll("[data-watch-original]")].some(
      (el) => el.textContent === literal && !el.children.length,
    ),
    "Originals must stay inert even with media instructions and HTML",
  );
  return {
    passed: true,
    immersive,
    provider,
    files: files.length,
    authorizations: authorizations.length,
  };
}
