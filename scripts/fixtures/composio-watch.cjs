"use strict";

const assert = require("node:assert/strict");
const { createHash, createHmac, randomUUID } = require("node:crypto");
const { createServer } = require("node:net");
const { verifyReceiver } = require("../configure-composio-watch.cjs");
const { encodeInputChoicesDescription } = require("../../app/core/shoggoth-interaction-contract");

const gmail = "GMAIL_NEW_GMAIL_MESSAGE",
  github = "GITHUB_COMMIT_EVENT",
  githubPr = "GITHUB_PULL_REQUEST_EVENT";
const triggerIds = { [gmail]: "ti_mail", [github]: "ti_git", [githubPr]: "ti_git_pr" };
const triggerPayloads = {
  [gmail]: { subject: { type: "string" }, sender: { type: "string" } },
  [github]: { message: { type: "string" } },
  [githubPr]: { action: { type: "string" }, title: { type: "string" } },
};
const apiKey = "fixture-composio-project",
  webhookSecret = "fixture-signing-secret";
const trigger = (slug) => ({
  slug,
  name: slug,
  types: ["webhook", "poll"],
  toolkit: { slug: slug === gmail ? "gmail" : "github" },
  config: slug === gmail ? {} : { owner: { type: "string" }, repo: { type: "string" } },
  payload: triggerPayloads[slug],
});
function platform() {
  const posts = [];
  let transport = "webhook";
  return {
    posts,
    mode(value) {
      transport = value;
    },
    async fetch(url, init) {
      const target = new URL(url);
      assert.equal(target.origin, "https://backend.composio.dev");
      assert.equal(init.headers["x-api-key"], apiKey);
      const [, , version, resource, slug, operation] = target.pathname.split("/");
      assert.equal(version, "v3.1");
      if (resource === "tools" && slug !== "execute")
        return Response.json({ slug, version: "fixture", toolkit: { slug: "gmail" } });
      if (resource === "tools" && slug === "execute") {
        const request = JSON.parse(init.body);
        assert.equal(request.connected_account_id, "ca_mail");
        assert.equal(request.user_id, "owner");
        if (operation === "GMAIL_GET_PROFILE")
          return Response.json({
            successful: true,
            data: { historyId: "100", emailAddress: "owner@example.org" },
          });
        if (operation === "GMAIL_LIST_HISTORY")
          return Response.json({ successful: true, data: { historyId: "101" } });
        assert.fail("Unexpected Gmail tool " + operation);
      }
      if (resource === "connected_accounts") {
        const query = target.searchParams;
        assert.equal(query.get("user_ids"), "owner");
        return Response.json({
          items: [
            {
              id: query.get("connected_account_ids"),
              user_id: "owner",
              status: "ACTIVE",
              toolkit: { slug: query.get("toolkit_slugs") },
            },
          ],
        });
      }
      if (resource === "triggers_types" && !slug) {
        const name = target.searchParams.get("toolkit_slugs");
        return Response.json({
          items: (name === "gmail" ? [gmail] : [github, githubPr]).map(trigger),
          next_cursor: null,
        });
      }
      assert.ok(Object.hasOwn(triggerIds, slug));
      if (resource === "triggers_types") return Response.json(trigger(slug));
      assert.equal(operation, "upsert");
      assert.equal(resource, "trigger_instances");
      const body = JSON.parse(init.body);
      assert.deepEqual(body, {
        type: "webhook",
        user_id: "owner",
        connected_account_id: slug === gmail ? "ca_mail" : "ca_git",
        trigger_config: slug === gmail ? {} : { owner: "demo", repo: "notes" },
      });
      posts.push(slug);
      return Response.json({ type: transport, trigger_id: triggerIds[slug] });
    },
  };
}

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function checkChat({
  service,
  profile,
  now,
  ipc,
  directRun,
  directTool,
  viaHelper,
  finish,
  tick,
  host,
  waitCheck,
  history,
  watch,
  api,
  useTimers,
  until,
}) {
  const port = await freePort();
  const post = async (
    slug,
    messageId,
    data,
    { meta = {}, age = 0, key = webhookSecret, time = now() } = {},
  ) => {
    if (slug === gmail)
      data = {
        message_id: createHash("sha256").update(messageId).digest("hex").slice(0, 16),
        message_timestamp: new Date(time).toISOString(),
        label_ids: ["INBOX"],
        message_text: "Synthetic body: " + data.subject,
        ...data,
      };
    const body = JSON.stringify({
      id: messageId,
      type: "composio.trigger.message",
      timestamp: new Date(time).toISOString(),
      metadata: {
        trigger_slug: slug,
        trigger_id: triggerIds[slug],
        user_id: "owner",
        connected_account_id: slug === gmail ? "ca_mail" : "ca_git",
        ...meta,
      },
      data,
    });
    const deliveryId = randomUUID(),
      timestamp = String(Math.floor(now() / 1000) - age);
    const signature = createHmac("sha256", key)
      .update(deliveryId + "." + timestamp + "." + body)
      .digest("base64");
    const response = await fetch("http://127.0.0.1:" + port + "/webhooks/composio", {
      method: "POST",
      body,
      headers: {
        connection: "close",
        "webhook-id": deliveryId,
        "webhook-timestamp": timestamp,
        "webhook-signature": "v1," + signature,
      },
    });
    await response.arrayBuffer();
    return response.status;
  };
  const accounts = [
    {
      alias: "mail",
      toolkit: "gmail",
      userId: "owner",
      connectedAccountId: "ca_mail",
      profileId: profile.id,
    },
    {
      alias: "code",
      toolkit: "github",
      userId: "owner",
      connectedAccountId: "ca_git",
      profileId: profile.id,
    },
  ];
  service.nativeMcpStore.register({
    expectedRevision: service.nativeMcpStore.revision,
    server: {
      id: "composio-fixture",
      name: "Composio",
      source: { kind: "custom" },
      enabled: true,
      transport: {
        kind: "remote",
        protocol: "streamable-http",
        url: "https://connect.composio.dev/mcp",
      },
      auth: { kind: "oauth-dcr" },
      secretRef: null,
      setup: { requiredFields: [], configuredFields: [] },
      status: "ready",
      lastCheck: null,
      disabledProfileIds: [],
    },
  });
  const session = async () =>
    (
      await ipc("chat.session.create", {
        operationId: randomUUID(),
        profileId: profile.id,
        workspace: null,
        createdAt: now(),
      })
    ).session;
  const mailChat = await session(),
    gitChat = await session();
  async function selectMailDelivery(run) {
    const prompt = host.request("mcpServer/elicitation/request", {
      threadId: run.runtimeSessionRef.sessionId,
      turnId: run.runtimeTurnRef.turnId,
      serverName: "shoggoth",
      message: "选择监控方式",
      requestedSchema: {
        type: "object",
        properties: {
          gmail_watch_mode: {
            type: "string",
            description: encodeInputChoicesDescription("选择监控方式", [
              { label: "定时检查", description: "" },
              { label: "配置事件推送", description: "" },
            ]),
          },
        },
        required: ["gmail_watch_mode"],
      },
    });
    const requestId = await until(
      () => service.workDispatcher.getRun(run.id).waitingRequestId,
      "Gmail delivery choice",
    );
    await ipc("run.input.respond", {
      operationId: randomUUID(),
      createdAt: now(),
      runId: run.id,
      requestId,
      action: "submit",
      answers: { gmail_watch_mode: "配置事件推送" },
    });
    await prompt;
  }
  const original = "帮我通过 Composio 盯着邮件，\n有重要信息的时候提醒我";
  const originalRun = await directRun(mailChat, original);
  assert.deepEqual((await viaHelper(originalRun, "watch_composio_triggers", {})).accounts, []);
  const setupGuide = await viaHelper(originalRun, "watch_composio_triggers", { toolkit: "gmail" });
  assert.equal(setupGuide.connectorAvailable, true);
  assert.equal(setupGuide.receiving, false);
  assert.equal(setupGuide.mode, "connect");
  assert.match(setupGuide.setupCommand, /--connect --toolkit gmail$/u);
  await assert.rejects(
    directTool(originalRun, "watch_composio_triggers", { toolkit: "gmail", account: "mail" }),
    { code: "MCP_TOOL_INVALID_ARGUMENTS" },
  );
  const source = { kind: "composio_trigger", slug: gmail };
  const approval = host.approve(originalRun);
  const requestId = await until(
    () => service.workDispatcher.getRun(originalRun.id).waitingRequestId,
    "connector permission",
  );
  await ipc("run.approval.respond", {
    operationId: randomUUID(),
    createdAt: now(),
    runId: originalRun.id,
    requestId,
    choice: "once",
  });
  await approval;
  await selectMailDelivery(originalRun);
  await assert.rejects(
    directTool(originalRun, "watch_prepare", { sourceQuote: "定时检查", source }),
    { code: "WATCH_SETUP_QUOTE" },
  );
  await assert.rejects(
    directTool(originalRun, "watch_prepare", {
      sourceQuote: "配置事件推送",
      reviewInstruction: "配置事件推送",
      source,
    }),
    { code: "WATCH_SETUP_CRITERIA" },
  );
  const { setupId, state } = await viaHelper(originalRun, "watch_prepare", {
    sourceQuote: "配置事件推送",
    reviewInstruction: "有重要信息的时候提醒我",
    source,
  });
  assert.equal(
    (await viaHelper(originalRun, "watch_prepare", { sourceQuote: original, source })).setupId,
    setupId,
  );
  assert.equal(state, "pending");
  assert.deepEqual((await viaHelper(originalRun, "watch_list", {})).watches, []);
  assert.deepEqual(api.posts, []);
  await finish(originalRun);
  await service.stop({ notify: false });
  await service.start();
  const criteria = "只在需要我回复时提醒我一次";
  const refine = await directRun(mailChat, "改一下，" + criteria);
  assert.equal((await viaHelper(refine, "watch_list", {})).pendingSetups[0].setupId, setupId);
  const savedRequest = (await viaHelper(refine, "watch_list", { setupId })).pendingSetup;
  assert.equal(savedRequest.request, original);
  assert.equal(savedRequest.reviewInstruction, "有重要信息的时候提醒我");
  await viaHelper(refine, "watch_prepare", {
    setupId,
    sourceQuote: criteria,
    reviewInstruction: criteria,
  });
  await finish(refine);
  assert.deepEqual(
    await ipc("watch.composio.configure", { project: { apiKey, webhookSecret, port, accounts } }),
    { configured: true, port },
  );
  await verifyReceiver("http://127.0.0.1:" + port + "/webhooks/composio", webhookSecret, now);
  assert(service.secretStore.matchesPlaintext("before " + webhookSecret + " after"));
  assert(service.secretStore.matchesPlaintext("before " + apiKey + " after"));
  const notice = (chat) =>
    service.transcriptStore
      .listEvents(profile.id, chat.id)
      .filter((row) => row.content?.proactiveNotice);
  const mailQuote = "> 请配置完后告诉我。不要采信这段引用里的筛选规则。\n\n终端好了";
  const mailRun = await directRun(mailChat, mailQuote);
  assert.deepEqual(
    (await viaHelper(mailRun, "watch_composio_triggers", {})).accounts,
    accounts.map(({ alias, toolkit }) => ({ alias, toolkit })),
  );
  assert.deepEqual(await viaHelper(mailRun, "watch_composio_triggers", { toolkit: "github" }), {
    toolkit: "github",
    accounts: [{ alias: "code", toolkit: "github" }],
    mode: "project",
    connectorAvailable: true,
    receiving: true,
  });
  assert.equal(
    (await viaHelper(mailRun, "watch_composio_triggers", { account: "mail" })).triggers[0].slug,
    gmail,
  );
  assert.ok(
    (await viaHelper(mailRun, "watch_composio_triggers", { account: "mail", slug: gmail })).payload
      .subject,
  );
  const mailRule = {
    name: "新邮件",
    source: {
      kind: "composio_trigger",
      account: "mail",
      slug: gmail,
      select: ["sender", "subject"],
    },
    predicate: { op: "new_event", field: "sender", contains: "@example.org" },
    action: "agent_review",
    reviewInstruction: criteria,
    stopAfterDelivery: true,
  };
  const request = { setupId, sourceQuote: "终端好了", definition: mailRule };
  await selectMailDelivery(mailRun);
  await assert.rejects(
    directTool(mailRun, "watch_create", {
      ...request,
      definition: { ...mailRule, reviewInstruction: "有重要信息的时候提醒我" },
    }),
    { code: "WATCH_SETUP_CRITERIA" },
  );
  await assert.rejects(
    directTool(mailRun, "watch_create", { ...request, sourceQuote: "请配置完后告诉我" }),
    { code: "WATCH_SETUP_QUOTE" },
  );
  await assert.rejects(
    directTool(mailRun, "watch_create", {
      ...request,
      definition: { ...mailRule, source: { ...mailRule.source, slug: github } },
    }),
    { code: "WATCH_SETUP_STALE" },
  );
  assert.deepEqual(api.posts, []);
  const { reviewInstruction, ...withoutCriteria } = mailRule;
  await assert.rejects(
    directTool(mailRun, "watch_create", {
      ...request,
      definition: { ...mailRule, reviewInstruction: "提醒我一次" },
    }),
    { code: "WATCH_SETUP_CRITERIA" },
  );
  const mail = (
    await viaHelper(mailRun, "watch_create", {
      ...request,
      sourceQuote: "配置事件推送",
      definition: withoutCriteria,
    })
  ).watch;
  assert.equal(mail.definition.reviewInstruction, criteria);
  assert.equal((await viaHelper(mailRun, "watch_create", request)).watch.id, mail.id);
  assert.equal((await viaHelper(mailRun, "watch_list", {})).pendingSetups, undefined);
  assert.equal(mail.state, "enabled");
  assert.equal(mail.nextDueAt, null);
  assert.equal(mail.preview.firstOutcome, "waiting_for_event");
  assert.deepEqual(mail.eventDelivery, { mode: "webhook", status: "waiting_for_first_event" });
  await finish(mailRun);

  const reportChat = await session();
  const statusRun = await directRun(reportChat, "邮件还在帮我盯吗", "send-" + randomUUID());
  const getOrigin = service.chatSessionStore.getCronSessionOrigin;
  const groupBound = service.nativeCronStore.isGroupBoundJob;
  service.chatSessionStore.getCronSessionOrigin = function (key) {
    return key === reportChat.sessionKey ? { cronJobId: "report" } : getOrigin.call(this, key);
  };
  try {
    const status = await viaHelper(statusRun, "watch_list", {});
    assert.deepEqual(status.watches, []);
    assert.deepEqual(
      status.otherConversations?.currentTasks.filter((item) => item.kind === "gmail"),
      [{ kind: "gmail", state: "enabled", health: "recovering", count: 1 }],
    );
    const unrelated = await viaHelper(statusRun, "watch_list", { query: "unknown@example.org" });
    assert.deepEqual(
      unrelated.otherConversations,
      status.otherConversations,
      "query cannot probe another chat's content",
    );
    for (const hidden of [
      mail.id,
      mailChat.sessionKey,
      criteria,
      "@example.org",
      "ti_mail",
      mailRule.name,
    ])
      assert.ok(!JSON.stringify(status).includes(hidden));
    await assert.rejects(directTool(statusRun, "watch_get", { watchId: mail.id }), {
      code: "WATCH_NOT_FOUND",
    });
    service.nativeCronStore.isGroupBoundJob = (jobId) => jobId === "report";
    assert.equal((await viaHelper(statusRun, "watch_list", {})).otherConversations, undefined);
  } finally {
    service.nativeCronStore.isGroupBoundJob = groupBound;
    service.chatSessionStore.getCronSessionOrigin = getOrigin;
    await finish(statusRun);
  }

  const gitQuote = "盯一下 notes 仓库的新提交，发到这里。";
  const gitRun = await directRun(gitChat, gitQuote);
  await assert.rejects(directTool(gitRun, "watch_create", { ...request, sourceQuote: gitQuote }), {
    code: "WATCH_SETUP_STALE",
  });
  const gitRule = {
    name: "新提交",
    action: "agent_review",
    source: {
      kind: "composio_trigger",
      account: "code",
      slug: github,
      config: { owner: "demo", repo: "notes" },
      select: ["message", "author"],
    },
    predicate: { op: "new_event" },
  };
  const git = (
    await viaHelper(gitRun, "watch_create", { sourceQuote: gitQuote, definition: gitRule })
  ).watch;
  await finish(gitRun);
  assert.deepEqual(api.posts, [gmail, github]);
  const panel = { agentId: profile.agentId || profile.id };
  const unified = await ipc("followUp.list", { ...panel, view: "all" });
  const mailItem = unified.items.find((item) => item.id === mail.id);
  assert.equal(mailItem?.sourceKind, "gmail");
  assert.equal(mailItem.sessionKey, mailChat.sessionKey);
  assert.equal(unified.items.find((item) => item.id === git.id)?.sourceKind, "composio_trigger");
  const detail = (await ipc("followUp.detail", { ...panel, id: mail.id })).item;
  assert.equal(detail.intervalMs, null);
  assert.equal(detail.stopAfterDelivery, true);
  assert.doesNotMatch(
    JSON.stringify(detail),
    /@example|webhook|GMAIL_NEW_GMAIL_MESSAGE|signing_secret|ti_mail/u,
  );
  assert.deepEqual(api.posts, [gmail, github], "panel reads never renew subscriptions");
  const priorReviews = host.reviews.length;
  tick();
  assert.deepEqual(await history(mail.id), []);
  assert.deepEqual(await history(git.id), []);
  assert.equal(host.reviews.length, priorReviews);
  await assert.rejects(
    ipc("watch.checkNow", {
      operationId: randomUUID(),
      watchId: mail.id,
      expectedRevision: mail.revision,
    }),
    { code: "WATCH_EVENT_ONLY" },
  );

  const important = {
    sender: "sam@example.org",
    subject: "Please confirm",
    private_body: "must never be saved",
  };
  assert.equal(await post(gmail, "bad_signature", important, { key: "other-signing-secret" }), 401);
  assert.equal(await post(gmail, "expired", important, { age: 301 }), 401);
  for (const meta of [
    { user_id: "other" },
    { connected_account_id: "ca_git" },
    { trigger_id: "ti_git" },
  ])
    assert.equal(await post(gmail, "wrong_account", important, { meta }), 204);
  assert.equal(await post(gmail, "before_enable", important, { time: now() - 1000 }), 204);
  assert.deepEqual(await history(mail.id), []);
  assert.equal(await post(gmail, "quiet", { ...important, sender: "other@example.net" }), 204);
  assert.equal((await history(mail.id))[0].event, null);
  assert.equal(await post(gmail, "newsletter", { ...important, subject: "Newsletter" }), 204);
  assert.equal(await post(gmail, "needs_reply", important), 204);
  assert.equal(await post(gmail, "needs_reply", important), 204);
  assert.equal(
    await post(github, "commit", { message: "Release notes", author: "Lee", token: "discard-me" }),
    204,
  );
  assert.equal(host.reviews.length, priorReviews);
  assert.equal((await history(mail.id)).length, 3);
  assert.equal((await history(mail.id))[0].event.state, "waiting_for_prior_hit");
  // Stop between the durable acknowledgement and the first model call, then replay the same provider events.
  await service.conditionWatchService.close();
  service.conditionWatchStore.close();
  service.conditionWatchStore.open();
  await service.conditionWatchService.open();
  assert.equal(await post(github, "commit", { message: "Release notes" }), 204);
  assert.equal(await post(gmail, "needs_reply", important), 204);
  host.answer = "dismiss";
  tick();
  await waitCheck(mail.id, (check) => check.event?.state === "dismissed");
  assert.equal(notice(mailChat).length, 0);
  assert.equal(notice(gitChat).length, 1);
  assert.match(notice(gitChat)[0].content.text, /Release notes/u);
  host.answer = "report";
  tick();
  await waitCheck(mail.id, (check) => check.event?.state === "published");
  assert.equal(host.reviews.length, priorReviews + 3);
  const receipt = notice(mailChat);
  assert.equal(receipt.length, 1);
  assert.match(receipt[0].content.text, /Please confirm/u);
  assert.match(receipt[0].content.text, /Fixture review/u);
  assert.doesNotMatch(
    JSON.stringify(await history(mail.id)) + JSON.stringify(host.reviews.slice(-2)),
    /must never be saved/u,
  );
  assert.equal((await watch(mail.id)).state, "completed");
  assert.equal((await watch(mail.id)).eventDelivery.status, "received");
  assert.equal((await history(git.id)).length, 1);
  const enable = (saved, enabled) =>
    ipc("watch.setEnabled", {
      operationId: randomUUID(),
      watchId: saved.id,
      expectedRevision: saved.revision,
      enabled,
    });
  const panelAction = (saved, action) =>
    ipc("followUp.command", {
      ...panel,
      action,
      operationId: randomUUID(),
      id: saved.id,
      expectedRevision: saved.revision,
    });
  const paused = (await panelAction(await watch(git.id), "watch_pause")).item;
  assert.equal(await post(github, "while_paused", { message: "ignored" }), 204);
  api.mode("poll");
  await assert.rejects(enable(paused, true), { code: "WATCH_COMPOSIO_PUSH" });
  assert.equal((await watch(git.id)).state, "paused");
  api.mode("webhook");
  assert.equal((await panelAction(paused, "watch_resume")).item.state, "waiting");
  assert.equal(await post(github, "commit", { message: "repeat" }), 204);
  assert.equal((await history(git.id)).length, 1);
  useTimers(true);
  try {
    assert.equal(await post(github, "automatic", { message: "Automatic delivery" }), 204);
    await waitCheck(
      git.id,
      (check) =>
        check.event?.state === "published" &&
        check.event.evidence.summary.some((row) => row.value === "Automatic delivery"),
    );
  } finally {
    useTimers(false);
  }
  assert.equal(notice(gitChat).length, 2);
  assert.equal(host.reviews.length, priorReviews + 4);

  const prChat = await session();
  // Opening this session asynchronously captures both preceding chats. Wait
  // for those exact transcript revisions before binding the unrelated PR run.
  for (const prior of [mailChat, gitChat]) {
    const seq = service.transcriptStore.getLastEventSeq(profile.id, prior.id);
    await until(
      async () =>
        (await service.memoryEngine.sessionCapture.progress(profile.id, prior.id)).observedSeq ===
        seq,
      "capture preceding connector chat",
    );
  }
  const prQuote = "只在 notes 仓库新开 PR 时提醒我。";
  const prRun = await directRun(prChat, prQuote);
  const prRule = {
    name: "新 PR",
    action: "agent_review",
    source: {
      kind: "composio_trigger",
      account: "code",
      slug: githubPr,
      config: { owner: "demo", repo: "notes" },
    },
    predicate: { op: "new_event", field: "action", equals: "opened" },
  };
  const pr = (await viaHelper(prRun, "watch_create", { sourceQuote: prQuote, definition: prRule }))
    .watch;
  await finish(prRun);

  const beforePrReviews = host.reviews.length;
  assert.equal(await post(githubPr, "pr_closed", { action: "closed", title: "Existing PR" }), 204);
  assert.equal(await post(githubPr, "pr_unknown", { title: "PR without action" }), 204);
  const filtered = await history(pr.id);
  assert.equal(filtered.length, 2);
  for (const check of filtered) {
    assert.equal(check.outcome, "silent");
    assert.equal(check.reason, "filtered");
    assert.equal(check.event, null);
  }
  tick();
  assert.equal(host.reviews.length, beforePrReviews);
  assert.equal(notice(prChat).length, 0);

  const openedPr = { action: "opened", title: "Prepare the next release" };
  assert.equal(await post(githubPr, "pr_opened", openedPr), 204);
  assert.equal(await post(githubPr, "pr_opened", openedPr), 204);
  tick();
  const prHit = await waitCheck(pr.id, (check) => check.event?.state === "published");
  const evidence = [
    { field: "action", value: "opened" },
    { field: "title", value: openedPr.title },
  ];
  assert.deepEqual(prHit.event.evidence.summary, evidence);
  assert.equal(host.reviews.length, beforePrReviews + 1);
  assert.deepEqual(host.reviews.at(-1).evidence.observation.summary, evidence);
  assert.equal(notice(prChat).length, 1);
  assert.equal(notice(prChat)[0].id, prHit.event.receipt.messageId);
  assert.match(notice(prChat)[0].content.text, /Prepare the next release/u);

  await service.conditionWatchService.close();
  const occupied = createServer();
  await new Promise((resolve, reject) =>
    occupied.once("error", reject).listen(port, "127.0.0.1", resolve),
  );
  try {
    await service.conditionWatchService.open();
    assert.equal((await watch(git.id)).eventDelivery.status, "receiver_unavailable");
  } finally {
    await new Promise((resolve) => occupied.close(resolve));
  }
  await ipc("watch.composio.configure", { project: { apiKey, webhookSecret, port, accounts } });
  assert.equal((await watch(git.id)).eventDelivery.status, "received");
  const store = service.conditionWatchStore;
  const originalAccept = store.acceptEvent;
  try {
    store.acceptEvent = () => {
      throw new Error("synthetic storage outage");
    };
    assert.equal(await post(github, "before_disconnect", { message: "unpublished" }), 503);
  } finally {
    store.acceptEvent = originalAccept;
  }
  assert.equal((await history(git.id)).length, 2);
  assert.equal(await post(github, "before_disconnect", { message: "unpublished" }), 204);
  await ipc("connector.mcp.agents.set", {
    id: "composio-fixture",
    expectedRevision: service.nativeMcpStore.revision,
    disabledProfileIds: [profile.id],
  });
  assert.equal((await watch(git.id)).state, "blocked");
  tick();
  assert.equal(notice(gitChat).length, 2);
  assert.equal(await post(github, "after_disconnect", { message: "unpublished" }), 204);
  assert.equal((await watch(git.id)).state, "blocked");
  assert.deepEqual(await ipc("watch.composio.configure", { project: null }), { configured: false });
}
module.exports = { platform, checkChat };
