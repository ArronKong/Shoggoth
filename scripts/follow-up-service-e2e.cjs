"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { turn } = require("./fixtures/follow-up-chat.cjs");
const { randomBytes, randomUUID } = require("node:crypto");
const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const { until } = require("./mcp-connector-agent-lanes-e2e.cjs");
const { registerDesktopFollowUpIpc } = require("../app/desktop-follow-up-ipc");
const { fakeDelivery } = require("./fixtures/follow-up-send.cjs");

const owner = "owner@example.org",
  vendor = "vendor@example.org";
const slug = "GMAIL_NEW_GMAIL_MESSAGE",
  trigger = "ti_mail",
  accountId = "ca_mail",
  userId = "owner_fixture";
const userApiKey = "uak_isolated_follow_up_fixture";

function mailbox(now) {
  const sentAt = now() - 60_000;
  let receive;
  const changes = [],
    threads = new Map(),
    subscriptions = [],
    writes = [],
    reads = [];
  let cursor = 100;
  function message(id, threadId, at, original) {
    const headers = {
      From: original ? vendor : owner,
      To: original ? owner : vendor,
      Subject: "项目报价",
      "Message-ID": "<" + id + "@example.org>",
      ...(original && { "In-Reply-To": "<" + original + "@example.org>" }),
    };
    return {
      id,
      threadId,
      internalDate: String(at),
      labelIds: original ? [] : ["SENT"],
      payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
    };
  }
  for (const id of ["a1", "a2", "a3"]) threads.set("f" + id, [message(id, "f" + id, sentAt)]);
  const json = (data) => Response.json({ successful: true, data });
  return {
    subscriptions,
    writes,
    reads,
    original: (id) => threads.get("f" + id)[0],
    reply(id, at) {
      const threadId = "f" + id,
        reply = message("b" + id, threadId, at, id);
      threads.get(threadId).push(reply);
      changes.push({
        id: String(++cursor),
        messagesAdded: [{ message: { id: reply.id, threadId } }],
      });
      const envelope = {
        id: "delivery-" + reply.id,
        type: "composio.trigger.message",
        timestamp: new Date(now()).toISOString(),
        metadata: {
          trigger_slug: slug,
          trigger_id: trigger,
          connected_account_id: accountId,
          user_id: userId,
        },
        data: { ...reply, messageText: "PRIVATE_PUSH_TEXT" },
      };
      return () => receive(envelope);
    },
    openStream(options) {
      receive = options.receive;
      return { online: true, ready: Promise.resolve(), close: async () => {} };
    },
    async fetchImpl(rawUrl, init) {
      const url = new URL(rawUrl),
        route = url.pathname.slice("/api/v3.1/".length);
      assert.equal(url.origin, "https://backend.composio.dev");
      assert.equal(init.headers["x-user-api-key"], userApiKey);
      if (route === "connected_accounts")
        return Response.json({
          items: [{ id: accountId, user_id: userId, toolkit: { slug: "gmail" }, status: "ACTIVE" }],
        });
      if (route === "triggers_types/" + slug)
        return Response.json({ slug, type: "webhook", toolkit: { slug: "gmail" } });
      if (route.startsWith("tools/") && !route.startsWith("tools/execute/")) {
        return Response.json({ slug: route.split("/").at(-1), version: "fixture" });
      }
      const body = JSON.parse(init.body);
      assert.equal(body.connected_account_id, accountId);
      assert.equal(body.user_id, userId);
      if (route === "trigger_instances/" + slug + "/upsert") {
        subscriptions.push(body.trigger_config);
        return Response.json({ type: "webhook", trigger_id: trigger });
      }
      const args = body.arguments;
      reads.push(route);
      if (route === "tools/execute/GMAIL_GET_PROFILE")
        return json({ emailAddress: owner, historyId: String(cursor) });
      if (route === "tools/execute/GMAIL_LIST_HISTORY") {
        assert.equal(args.label_id, undefined);
        return json({
          historyId: String(cursor),
          history: changes.filter((row) => Number(row.id) > Number(args.start_history_id)),
        });
      }
      if (route === "tools/execute/GMAIL_FETCH_MESSAGE_BY_THREAD_ID")
        return json({ id: args.thread_id, messages: threads.get(args.thread_id) });
      if (route === "tools/execute/GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID") {
        if (args.format === "full" && args.message_id === "a1")
          return json({
            ...threads.get("fa1")[0],
            messageText: "请确认这次报价。仅作为原信资料。",
          });
        assert.equal(args.format, "metadata");
        return json([...threads.values()].flat().find((row) => row.id === args.message_id));
      }
      writes.push(route);
      assert.fail("Unexpected Composio call " + route);
    },
  };
}

test("private chat → confirmed Gmail follow-up → direct reply, deadline and offline recovery", async (t) => {
  let offset = 0;
  const now = () => Date.now() + offset,
    remote = mailbox(now),
    notifications = [];
  const fixture = await startInspirationFixture({
    tempDir: "/private/tmp",
    isolatedHome: true,
    nativeOnly: true,
    groupControlledRuntime: true,
    serviceOptions: {
      now,
      followUpStage: "B",
      prewarmMcpAuth: false,
      autoSparkNotes: false,
      setCronTimer: () => 1,
      clearCronTimer() {},
      composioWatchConnectFetch: remote.fetchImpl,
      composioWatchFetch: remote.fetchImpl,
      composioWatchOpenStream: remote.openStream,
      notificationSender: async (value) => {
        notifications.push(value);
        return { state: "submitted" };
      },
    },
  });
  t.after(async () => {
    await fixture.close();
    assert.deepEqual(remote.writes, []);
  });
  const { ipc, service } = fixture;
  const watches = service.conditionWatchService,
    store = service.conditionWatchStore.followUps;
  const created = await ipc("agent.create", {
    operationId: randomUUID(),
    backendId: "shoggoth",
    name: "邮件跟进测试",
    defaultCwd: null,
    createdAt: now(),
  });
  const profile = service.productStore.getAgentProfile(created.profile.id);
  const agentId = profile.agentId || profile.id;
  // A previously connected, profile-scoped fixture account. No OAuth, credentials
  // or provider subscriptions leave the current process.
  const account = await watches.composio.authorizePersonal(
    { mode: "connect", userApiKey, userId, orgId: "org_fixture", projectId: "project_fixture" },
    profile.id,
    "gmail",
    accountId,
    () => {},
  );
  const list = () => ipc("followUp.list", { agentId });
  const detail = async (id) => (await ipc("followUp.detail", { agentId, id })).item;
  const command = async (row, action, extra = {}) =>
    (
      await ipc("followUp.command", {
        operationId: randomUUID(),
        agentId,
        id: row.id,
        expectedRevision: row.revision,
        action,
        ...extra,
      })
    ).item;
  const events = (session) => service.transcriptStore.eventsView(profile.id, session.id);
  const deadlineAt = now() + 180_000;
  const create = async (messageId, onReply) => {
    const session = (
      await ipc("chat.session.create", {
        operationId: randomUUID(),
        profileId: profile.id,
        workspace: null,
        createdAt: now(),
      })
    ).session;
    const sourceQuote =
      "从现在开始帮我盯着这封已发的报价邮件，三分钟内" +
      (onReply === "notify" ? "有回复就告诉我" : "有回复就静默结束") +
      "，没有回复提醒我一次。";
    const count = remote.subscriptions.length;
    const prepared = await turn(fixture, profile, session, sourceQuote, (call) =>
      call("watch_prepare", {
        sourceQuote,
        followUp: {
          name: "项目报价 " + messageId,
          account,
          messageId,
          recipient: vendor,
          deadlineAt,
          timeZone: "Asia/Shanghai",
          onReply,
          ifNoReply: "remind",
          fromNow: true,
        },
      }),
    );
    assert.equal(prepared.needsConfirmation, true);
    assert.ok(
      prepared.setupId && prepared.sourceRef && prepared.confirmationQuestionId && prepared.preview,
    );
    assert.equal(remote.subscriptions.length, count);
    const interrupt = messageId === "a1";
    const search = (call) =>
      call("memory_search", {
        query: "刚才确认的邮件跟进",
        source: "chat",
        sourceId: session.sessionKey,
      });
    const result = await turn(
      fixture,
      profile,
      session,
      "确认",
      async (call) => {
        const receipt = await call("watch_create", {
          sourceQuote: "确认",
          setupId: prepared.setupId,
          followUp: { sourceRef: prepared.sourceRef },
        });
        assert.match(receipt.next, /without searching memory/u);
        if (interrupt) {
          const skipped = await search(call);
          assert.equal(skipped.status, "skipped");
          assert.equal(skipped.reason, "follow_up_created");
          assert.equal(skipped.items, undefined);
        }
        return receipt;
      },
      interrupt ? "interrupt" : "complete",
    );
    if (interrupt) {
      const history = async () =>
        (
          await ipc("chat.history", { sessionKey: session.sessionKey, cursor: null, limit: 32 })
        ).messages.filter((item) => item.type === "error");
      const [terminal] = await history();
      const run = service.workDispatcher.getRun(terminal.runId);
      assert.equal(run.status, "interrupted");
      assert.equal(run.errorCode, "RUNTIME_TURN_INTERRUPTED");
      assert.equal(
        events(session).find((e) => e.runId === run.id && e.kind === "error").content.errorCode,
        run.errorCode,
      );
      assert.equal(terminal.payload.message.notice, "followUpCreated");
      assert.equal(terminal.payload.message.errorCode, "FOLLOW_UP_CREATED_REPLY_INTERRUPTED");
      assert.equal(watches.followUps.confirmedActivation({ ...run, id: randomUUID() }), false);
      assert.equal(
        watches.followUps.confirmedActivation({ ...run, profileId: DEFAULT_AGENT_PROFILE_ID }),
        false,
      );
      // An identical confirmation in the same session has no creation receipt.
      const otherRead = await turn(fixture, profile, session, "确认", search, "interrupt");
      assert.ok(Array.isArray(otherRead.items));
      const again = await history();
      assert.equal(again.length, 2);
      assert.equal(
        again.find((item) => item.runId === run.id).payload.message.notice,
        "followUpCreated",
      );
      const unrelated = again.find((item) => item.runId !== run.id).payload.message;
      assert.equal(unrelated.notice, undefined);
      assert.equal(unrelated.errorCode, "RUNTIME_TURN_INTERRUPTED");
    }
    const { id } = result.followUp;
    const row = await until(
      () => detail(id),
      (item) => item.state === "waiting" && item.lastVerifiedAt,
      "initial coverage",
    );
    assert.equal(row.sessionKey, session.sessionKey);
    const baseline = new Set(events(session).map((event) => event.id));
    return {
      ...row,
      session,
      notices: () =>
        events(session).filter((event) => !baseline.has(event.id) && event.kind === "assistant"),
    };
  };

  assert.deepEqual(await list(), { supported: true, items: [] });
  const first = await create("a1", "notify");
  const second = await create("a2", "notify");
  const third = await create("a3", "close_quietly");
  assert.ok(remote.subscriptions.length > 0);
  const active = await list();
  assert.deepEqual(
    new Set(active.items.map((item) => item.id)),
    new Set([first.id, second.id, third.id]),
  );
  assert.doesNotMatch(
    JSON.stringify(active),
    /owner@example|vendor@example|uak_|ca_mail|historyId|threadId/u,
  );
  const other = service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID);
  const otherAgentId = other.agentId || other.id;
  assert.deepEqual((await ipc("followUp.list", { agentId: otherAgentId })).items, []);
  await assert.rejects(ipc("followUp.detail", { agentId: otherAgentId, id: first.id }), (error) =>
    ["WATCH_NOT_FOUND", "WATCH_ACCESS_DENIED", "WATCH_TARGET_INVALID"].includes(error.code),
  );
  const current = await detail(second.id);
  const paused = await command(current, "pause");
  assert.equal(paused.state, "paused");
  await assert.rejects(command(current, "cancel"), { code: "REVISION_CONFLICT" });
  await command(paused, "resume");
  await until(
    () => detail(second.id),
    (row) => row.state === "waiting" && row.lastVerifiedAt,
    "resume",
  );
  const workCount = service.productStore.listWorkRuns().length;
  const checkAt = now() + 60_000;
  const deferred = await command(await detail(first.id), "defer", {
    checkAt,
    timeZone: "Asia/Shanghai",
  });
  assert.equal(deferred.nextCheckAt, checkAt);
  assert.equal(deferred.deadlineAt, deadlineAt);
  const push = remote.reply("a1", now());
  push();
  push();
  watches.tick();
  const waiting = await detail(first.id);
  assert.equal(waiting.reason, "deferred");
  assert.equal(waiting.progress.notices, 0);
  assert.equal(first.notices().length, 0);
  offset += 60_000;
  watches.tick();
  await until(first.notices, (rows) => rows.length > 0, "reply in the original transcript");
  await until(
    () => detail(first.id),
    (row) => row.progress.notices === 1,
    "one recorded notification",
  );
  assert.equal(store.get(first.id).state, "completed");
  assert.equal(first.notices().length, 1);
  assert.equal(second.notices().length, 0);
  assert.equal(third.notices().length, 0);

  // Shut down only the watch subsystem, then miss a push and cross the deadline.
  await watches.close();
  service.conditionWatchStore.close();
  remote.reply("a3", deadlineAt - 60_000);
  offset += 150_000;
  service.conditionWatchStore.open();
  await watches.open();
  await until(
    second.notices,
    (rows) => rows.length > 0,
    "deadline reminder in the second transcript",
  );
  await until(
    () => store.get(third.id),
    (row) => row.state === "completed",
    "silent recovered reply",
  );
  push();
  watches.tick();
  assert.equal(first.notices().length, 1);
  assert.equal(second.notices().length, 1);
  assert.equal(third.notices().length, 0);
  assert.deepEqual((await list()).items, []);
  assert.equal(service.productStore.listWorkRuns().length, workCount);
  assert.ok(remote.reads.includes("tools/execute/GMAIL_LIST_HISTORY"));
  for (const row of [first, second]) {
    const [notice] = row.notices();
    assert.ok(notice.content.text);
    const visible = await ipc("chat.history", {
      sessionKey: row.sessionKey,
      cursor: null,
      limit: 50,
    });
    const card = visible.messages.find((item) => item.id === notice.id).payload.message.shoggoth
      .proactiveNotice;
    assert.deepEqual(card, notice.content.proactiveNotice);
    assert.equal(card.cardKind, row === first ? "mail_reply" : "mail_reminder");
    assert.ok(JSON.stringify(visible).includes(notice.content.text.slice(0, 12)));
    assert.doesNotMatch(JSON.stringify(visible), /PRIVATE_PUSH_TEXT|uak_isolated|ca_mail/u);
  }
  assert.doesNotMatch(
    JSON.stringify(notifications),
    /PRIVATE_PUSH_TEXT|vendor@example|owner@example|uak_isolated/u,
  );
});

for (const regular of [false, "grant", "revoke"])
  test(
    regular === "revoke"
      ? "Regular desktop permission → revoke before sending → old drafts stay local even after re-enrolment"
      : (regular ? "Regular desktop permission" : "C desktop") +
          " → real registry, Service socket and host approval → exactly one simulated reply in the source chat",
    async (t) => {
      let offset = 0,
        bridge,
        response = 0;
      const now = () => Date.now() + offset;
      const remote = mailbox(now),
        delivery = fakeDelivery(remote.original("a1"), owner);
      let grant = null;
      const fetchImpl = async (url, init) => {
        if (regular && new URL(url).pathname === "/api/v3.1/connected_accounts")
          return Response.json({
            items: [
              {
                id: accountId,
                user_id: userId,
                toolkit: { slug: "gmail" },
                status: "ACTIVE",
                state: {
                  val: {
                    scope:
                      "https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send",
                  },
                },
              },
            ],
          });
        if (url !== "https://backend.composio.dev/api/v3.1/tools/execute/proxy")
          return remote.fetchImpl(url, init);
        const request = JSON.parse(init.body),
          endpoint = new URL(request.endpoint);
        assert.equal(init.method, "POST");
        assert.equal(init.redirect, "error");
        assert.equal(init.headers["x-user-api-key"], userApiKey);
        assert.equal(request.connected_account_id, accountId);
        assert.equal(request.user_id, userId);
        assert.equal(endpoint.origin, "https://gmail.googleapis.com");
        assert.ok(endpoint.pathname.startsWith("/gmail/v1/users/me/"));
        const path = endpoint.pathname.slice("/gmail/v1/users/me/".length);
        if (request.method === "POST") {
          assert.equal(path, "messages/send");
          assert.deepEqual(Object.keys(request.body).sort(), ["raw", "threadId"]);
          const data = await delivery.transport.send({ ...request.body, retries: 0 });
          return Response.json({ status: 200, data });
        }
        assert.equal(request.method, "GET");
        assert.equal(request.body, undefined);
        if (path === "profile")
          return Response.json({ status: 200, data: { emailAddress: owner } });
        if (path === "messages") {
          assert.equal(endpoint.searchParams.get("labelIds"), "SENT");
          assert.equal(endpoint.searchParams.get("maxResults"), "2");
          const q = endpoint.searchParams.get("q");
          assert.ok(q.startsWith("rfc822msgid:"));
          return Response.json({
            status: 200,
            data: await delivery.transport.findSent({
              rfcMessageId: q.slice("rfc822msgid:".length),
            }),
          });
        }
        assert.ok(path === "messages/a1" || path === "messages/ff99");
        return Response.json({
          status: 200,
          data: await delivery.transport.get({
            id: path.split("/")[1],
            format: endpoint.searchParams.get("format"),
          }),
        });
      };
      const approvals = [],
        dialogs = [],
        notices = [],
        handlers = new Map();
      const fixture = await startInspirationFixture({
        tempDir: "/private/tmp",
        isolatedHome: true,
        nativeOnly: true,
        groupControlledRuntime: true,
        checkFollowUpApproval(params) {
          const approved = bridge.checkApproval(params);
          approvals.push({ consume: params.consume, approved });
          return approved;
        },
        serviceOptions: {
          now,
          ...(regular
            ? { followUpStage: "B" }
            : {
                followUpStage: "C",
                followUpDelivery: {
                  proofKey: randomBytes(32),
                  verifiedGrant: (route) => grant && { ...route, ...grant },
                },
              }),
          prewarmMcpAuth: false,
          autoSparkNotes: false,
          setCronTimer: () => 1,
          clearCronTimer() {},
          composioWatchConnectFetch: fetchImpl,
          composioWatchFetch: fetchImpl,
          composioWatchOpenStream: remote.openStream,
          notificationSender: async (value) => {
            notices.push(value);
            return { state: "submitted" };
          },
        },
      });
      t.after(async () => {
        bridge?.dispose();
        await fixture.close();
        assert.deepEqual(remote.writes, []);
      });
      const { ipc, service, registry } = fixture,
        watches = service.conditionWatchService;
      const frame = { url: new URL("/#/chat", fixture.url).href };
      let permissionScope;
      const win = {
        webContents: {
          mainFrame: frame,
          executeJavaScriptInIsolatedWorld: async () =>
            permissionScope ??
            JSON.stringify([
              fixture.backend.id,
              args.sessionKey,
              args.id,
              args.expectedRevision,
              "confirm",
            ]),
        },
      };
      bridge = registerDesktopFollowUpIpc({
        ipcMain: {
          handle(channel, handler) {
            handlers.set(channel, handler);
          },
          removeHandler(name) {
            handlers.delete(name);
          },
        },
        getMainWindow: () => win,
        getUiOrigin: () => new URL(fixture.url).origin,
        getRegistry: () => registry,
        getLocale: () => "zh-CN",
        dialog: {
          async showMessageBox(_win, options) {
            dialogs.push(options);
            return { response };
          },
        },
      });
      const profile = service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID),
        agentId = profile.agentId || profile.id;
      const session = (
        await ipc("chat.session.create", {
          operationId: randomUUID(),
          profileId: profile.id,
          workspace: null,
          createdAt: now(),
        })
      ).session;
      const account = await watches.composio.authorizePersonal(
        { mode: "connect", userApiKey, userId, orgId: "org_fixture", projectId: "project_fixture" },
        profile.id,
        "gmail",
        accountId,
        () => {},
      );
      const body = "您好，想跟进一下报价，方便时请回复。";
      grant = {
        profileId: profile.id,
        account,
        accountId,
        userId,
        email: owner,
        version: "composio-v3.1/gmail-v1",
        grant: "isolated-1",
        expiresAt: now() + 3_600_000,
        readRaw: true,
        sendRaw: true,
        exactMessageId: true,
        noRetries: true,
        approvalPolicy: "desktop-only",
      };
      watches.resolveReview = () => ({ fingerprint: "isolated-review" });
      const permission = async (row) => {
        const input = {
          backend: fixture.backend.id,
          agentId,
          ...(row && { account, enable: !row.email, revision: row.revision }),
        };
        permissionScope = JSON.stringify([
          fixture.backend.id,
          agentId,
          "gmail",
          input.account,
          input.enable,
          input.revision,
        ]);
        try {
          return await handlers.get("shoggoth:follow-up:" + (row ? "permission" : "send-accounts"))(
            { sender: win.webContents, senderFrame: frame },
            input,
          );
        } finally {
          permissionScope = undefined;
        }
      };
      const canApprove = async () =>
        (await ipc("followUp.capabilities", { agentId, account })).approve;
      let granted;
      if (regular) {
        assert.equal(await canApprove(), false);
        const list = await permission();
        assert.equal(list.ok, true, JSON.stringify(list));
        assert.equal(list.canGrant, true);
        const row = list.accounts[0];
        assert.equal(row.email, null);
        await assert.rejects(
          ipc("followUp.setGrant", {
            agentId,
            account,
            enable: true,
            revision: row.revision,
            operationId: randomUUID(),
          }),
          { code: "WATCH_ACCESS_DENIED" },
        );
        assert.deepEqual(await permission(row), { ok: false, code: "USER_CANCELED" });
        assert.equal(await canApprove(), false);
        response = 1;
        const enabled = await permission(row);
        assert.equal(enabled.ok, true, JSON.stringify(enabled));
        granted = enabled.accounts[0];
        assert.equal(granted.email, owner);
        assert.ok(
          [owner, account, agentId].every((value) => dialogs.at(-1).detail.includes(value)),
        );
        assert.equal(await canApprove(), true);
        const catalog = await turn(
          fixture,
          profile,
          session,
          "检查当前 Gmail 连接的跟进能力。",
          (call) => call("watch_composio_triggers", { toolkit: "gmail" }),
        );
        assert.deepEqual(catalog.accounts[0].followUp, {
          deadline: true,
          analyze: true,
          draft: true,
          approve: true,
        });
        assert.doesNotMatch(
          JSON.stringify(catalog),
          /owner@example|owner_fixture|ca_mail|uak_isolated/u,
        );
        assert.equal(delivery.calls.length, 0);
        assert.equal((await permission(row)).ok, false);
        dialogs.length = approvals.length = response = 0;
      }
      watches.generateReview = async (request) => {
        if (request.operationId.startsWith("watch-notice-"))
          return require("./fixtures/watch-notification.cjs").noticeModel(request);
        request.assertCurrent();
        request.recordModel("fixture");
        return { model: "fixture", text: JSON.stringify({ messageId: "a1", text: body }) };
      };
      const sourceQuote =
        "从现在开始跟进这封报价。三分钟后没回复就拟好催信，收件人是 vendor@example.org，等我逐字确认后再发。";
      const prepared = await turn(fixture, profile, session, sourceQuote, (call) =>
        call("watch_prepare", {
          sourceQuote,
          followUp: {
            name: "确认后回复报价",
            account,
            messageId: "a1",
            recipient: vendor,
            deadlineAt: now() + 180_000,
            timeZone: "Asia/Shanghai",
            onReply: "notify",
            ifNoReply: "draft_for_approval",
            fromNow: true,
          },
        }),
      );
      assert.equal(prepared.preview.ifNoReply, "draft_for_approval");
      const {
        followUp: { id },
      } = await turn(fixture, profile, session, "确认", (call) =>
        call("watch_create", {
          sourceQuote: "确认",
          setupId: prepared.setupId,
          followUp: { sourceRef: prepared.sourceRef },
        }),
      );
      const row = () => service.conditionWatchStore.followUps.get(id);
      await until(
        row,
        (record) => record.state === "waiting" && record.lastVerifiedAt,
        "verified original",
      );
      offset += 185_000;
      watches.tick();
      await until(
        row,
        (record) => record.state === "awaiting_user" && record.outbox?.state === "published",
        "published draft",
      );
      const target = { id, agentId };
      const { item } = await registry.followUp(fixture.backend.id, "followUp.detail", target);
      assert.equal(item.draft.body, body);
      assert.equal(item.sessionKey, "agent:" + agentId + ":" + session.sessionKey);
      // A native notification can only re-open the original chat. It cannot
      // carry a message body, a recipient or an approval key into navigation.
      const notice = notices.find(
        (value) => value.noticeId === "condition-watch-" + item.noticeId.slice(7),
      );
      assert.ok(notice);
      assert.deepEqual(
        await registry.watchNoticeTarget(notice.noticeId.slice("condition-watch-".length)),
        { kind: "chat", backendId: fixture.backend.id, agentId, sessionKey: item.sessionKey },
      );
      const { EventEmitter } = require("node:events");
      const {
        createNativeNotificationSender,
      } = require("../app/agent-service/native-notification-sender");
      const shown = [],
        opened = [];
      const config = { notifications: { proactive: true } };
      let focused = true;
      const deliver = createNativeNotificationSender({
        Notification: class extends EventEmitter {
          static isSupported() {
            return true;
          }
          constructor(view) {
            super();
            this.view = view;
          }
          show() {
            shown.push(this);
          }
        },
        isFocused: async () => focused,
        readConfig: () => config,
        now: () => Date.UTC(2026, 11, 12, 12),
        openTarget(input) {
          opened.push(input);
        },
      });
      assert.equal((await deliver(notice)).reason, "foreground");
      focused = false;
      config.notificationPolicy = { quietHours: { start: "11:00", end: "13:00", timezone: "UTC" } };
      assert.equal((await deliver(notice)).reason, "quiet_hours");
      assert.equal(shown.length, 0);
      delete config.notificationPolicy;
      assert.equal((await deliver(notice)).state, "submitted");
      assert.equal(shown.length, 1);
      shown[0].emit("click");
      shown[0].emit("click");
      assert.deepEqual(opened, [
        { ...shown[0].view, noticeId: notice.noticeId, category: "proactive" },
      ]);
      for (const value of [body, vendor, owner, item.draft.digest, item.sendReview.actionId])
        assert.ok(!JSON.stringify(opened).includes(value));
      assert.equal(
        service.transcriptStore
          .eventsView(profile.id, session.id)
          .filter((e) => e.content?.proactiveNotice).length,
        1,
      );
      assert.equal(dialogs.length + approvals.length + delivery.calls.length, 0);
      const args = {
        ...target,
        sessionKey: item.sessionKey,
        expectedRevision: item.revision,
        digest: item.draft.digest,
        actionId: item.sendReview.actionId,
        draftVersion: item.draft.version,
        operationId: randomUUID(),
      };
      // A valid local socket token and every identifier from the REST preview
      // still cannot mint an approval in the desktop process.
      await assert.rejects(ipc("followUp.approve", args), { code: "WATCH_ACCESS_DENIED" });
      assert.deepEqual(approvals, [{ consume: false, approved: false }]);
      const event = { sender: win.webContents, senderFrame: frame };
      const confirm = () =>
        handlers.get("shoggoth:follow-up:confirm")(event, { backend: fixture.backend.id, ...args });
      assert.deepEqual(await confirm(), { ok: false, code: "USER_CANCELED" });
      assert.equal(delivery.calls.length, 0);
      assert.equal(dialogs.length, 1);
      for (const expected of [owner, vendor, "fa1", "a1", "项目报价", body])
        assert.ok(dialogs[0].detail.includes(expected));
      response = 1;
      if (regular === "revoke") {
        const localDraft = async () => {
          const { item: local } = await registry.followUp(
            fixture.backend.id,
            "followUp.detail",
            target,
          );
          assert.equal(local.draft.body, body);
          assert.equal(local.sendReview, undefined);
          assert.equal((await confirm()).ok, false);
          assert.equal(delivery.calls.length, 0);
        };
        const revoked = await permission(granted);
        assert.equal(await canApprove(), false);
        await localDraft();
        assert.equal((await permission(revoked.accounts[0])).ok, true);
        assert.equal(await canApprove(), true);
        await localDraft();
        return;
      }
      const result = await confirm();
      assert.equal(result.ok, true, JSON.stringify(result));
      assert.equal(result.item.reason, "sent");
      assert.deepEqual(approvals.slice(-2), [
        { consume: false, approved: true },
        { consume: true, approved: true },
      ]);
      assert.equal(delivery.calls.length, 1);
      assert.equal(delivery.calls[0].threadId, "fa1");
      assert.equal((await confirm()).ok, false);
      await assert.rejects(ipc("followUp.approve", args), { code: "WATCH_ACCESS_DENIED" });
      await until(row, (record) => record.outbox?.state === "published", "published send result");
      const events = service.transcriptStore
        .eventsView(profile.id, session.id)
        .filter((e) => e.content?.proactiveNotice);
      assert.deepEqual(
        events.map((e) => e.content.proactiveNotice.id),
        [item.noticeId, result.item.noticeId],
      );
      assert.deepEqual(
        events.map((e) => e.content.proactiveNotice.cardKind),
        ["mail_draft", "mail_sent"],
      );
      if (regular) {
        const revoked = await permission(granted);
        assert.equal(revoked.ok, true, JSON.stringify(revoked));
        assert.equal(revoked.accounts[0].email, null);
        assert.equal(await canApprove(), false);
        const { action, binding, source, sendFingerprint, sendGrant } = row();
        const proofInput = {
          profileId: profile.id,
          account,
          binding,
          mail: source,
          actionId: action.id,
          fingerprint: sendFingerprint,
          receiptGrant: sendGrant,
          proof: action.proof,
          messageId: action.messageId,
          ack: action.ack,
          submittedAt: action.submittedAt,
        };
        const reader = watches.followUps.delivery.sender;
        assert.deepEqual(await reader.verify(proofInput), {
          messageId: action.messageId,
          threadId: source.threadId,
        });
        await assert.rejects(reader.verify({ ...proofInput, receiptGrant: "0".repeat(64) }));
      }
      assert.equal(JSON.stringify([notices, events, row().action]).includes(body), false);
      assert.equal(delivery.calls.length, 1);
    },
  );
