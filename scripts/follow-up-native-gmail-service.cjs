"use strict";
const { noticeModel, isNotice } = require("./fixtures/watch-notification.cjs");

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { EventEmitter } = require("node:events");
const { Readable } = require("node:stream");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const { ConditionWatchService } = require("../app/agent-service/condition-watch-service");
const { ConnectorEventWatch } = require("../app/agent-service/connector-event-watch");
const { validateResult } = require("../app/agent-service/follow-up-protocol");
const { isPublishedNoticeEvent } = require("../app/agent-service/notice-delivery-controller");

const profileId = "profile-fixture",
  agentId = "agent-fixture";
const request = "请从现在起用原生 Gmail 的 mail 账号跟进原信 aa，收到回复或到期没有回复就提醒我";
const email = "user@example.org",
  recipient = "vendor@example.org";
const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const encode = (data) => Buffer.from(JSON.stringify(data)).toString("base64url");

function message(id, at) {
  const sent = id === "aa";
  const headers = {
    Subject: "询价",
    From: sent ? email : recipient,
    To: sent ? recipient : email,
    "Message-ID": "<" + id + "@example.org>",
    ...(!sent && { "In-Reply-To": "<aa@example.org>" }),
  };
  return {
    id,
    internalDate: String(at),
    threadId: "ff",
    historyId: sent ? "10" : "11",
    labelIds: sent ? ["SENT"] : [],
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  };
}

async function fixture(t, stage = "A") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "follow-native-service-")));
  const stateDir = path.join(root, "state");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const state = {
    time: Date.now(),
    history: "10",
    ordinary: false,
    errors: [],
    calls: [],
    hints: [],
    notices: [],
    events: [],
    model: [],
    full: [],
    scope: "https://www.googleapis.com/auth/gmail.readonly",
  };
  const now = () => state.time;
  const messages = [message("aa", now() - 1000)];
  const store = new ConditionWatchStore({ now, paths: { stateDir, trustedRoot: root } }).open();
  const profile = { id: profileId, agentId, enabled: true };
  const session = {
    sessionKey: crypto.randomUUID(),
    id: crypto.randomUUID(),
    profileId,
    status: "ready",
  };
  const grant = {
    profileId,
    alias: "mail",
    provider: "google-workspace",
    serverId: "google",
    authority: "approved",
    key: "a".repeat(64),
    principal: "push@example.iam.gserviceaccount.com",
    audience: "https://example.invalid/sub",
    resource: "projects/example/subscriptions/inbox",
    cursor: "10",
    gmailExpiresAt: now() + 6 * 86_400_000,
    gmail: {
      email,
      topic: "projects/example/topics/inbox",
      clientId: "offline-id",
      clientSecret: "offline-secret",
      refreshToken: "offline-refresh",
    },
  };
  let config = JSON.stringify({ port: 18819, routes: [grant] });
  let handleHttp;
  // Capture the actual connector HTTP handler without binding a socket.
  t.mock.method(http, "createServer", (_options, handler) => {
    handleHttp = handler;
    return Object.assign(new EventEmitter(), {
      setTimeout() {},
      listen(_port, _host, cb) {
        this.listening = true;
        cb();
      },
      close(cb) {
        this.listening = false;
        cb();
      },
      closeAllConnections() {},
    });
  });
  const push = (historyId, emailAddress = email) =>
    new Promise((resolve) => {
      const time = Math.floor(now() / 1000);
      const signed =
        encode({ alg: "RS256", kid: "fixture" }) +
        "." +
        encode({
          iss: "https://accounts.google.com",
          sub: "1",
          aud: grant.audience,
          email: grant.principal,
          email_verified: true,
          iat: time,
          exp: time + 3600,
        });
      const authorization =
        "Bearer " +
        signed +
        "." +
        crypto.sign("sha256", Buffer.from(signed), privateKey).toString("base64url");
      const body = {
        subscription: grant.resource,
        message: {
          messageId: "delivery-" + historyId,
          data: Buffer.from(JSON.stringify({ emailAddress, historyId })).toString("base64"),
        },
      };
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
        method: "POST",
        url: "/webhooks/connector/" + grant.key,
        headers: { authorization, "content-type": "application/json" },
      });
      handleHttp(req, {
        writeHead(status) {
          this.status = status;
          return this;
        },
        end() {
          resolve(this.status);
        },
      });
    });
  const connectors = new ConnectorEventWatch({
    now,
    authority: () => "approved",
    secretStore: {
      get: () => config,
      put: (_key, data) => {
        if (state.failCursor) throw Error("offline failure before cursor persistence");
        config = data;
      },
    },
    hasWatch: () => state.ordinary,
    receiveNativeGmailHint: (hint) => {
      state.hints.push(hint);
      service.followUps.accept(hint, "connector_event");
    },
    receive: (event) => service.acceptConnectorEvent("connector_event", event),
    fetchImpl: async (raw, init) => {
      if (raw === "https://www.googleapis.com/oauth2/v3/certs")
        return Response.json({
          keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture" }],
        });
      if (raw === "https://oauth2.googleapis.com/token") {
        assert.equal(init.body.get("refresh_token"), "offline-refresh");
        return Response.json({ access_token: "offline-token", scope: state.scope });
      }
      const url = new URL(raw),
        resource = url.pathname.split("/me/")[1];
      state.calls.push(resource);
      assert.equal(url.origin, "https://gmail.googleapis.com");
      assert.equal(init.method, "GET");
      assert.equal(init.headers.Authorization, "Bearer offline-token");
      assert.equal(init.redirect, "error");
      if (resource === "profile")
        return Response.json({ emailAddress: email, historyId: state.history });
      if (resource === "history") {
        const label = url.searchParams.get("labelId");
        assert.ok(label === null || (state.ordinary && label === "INBOX"));
        return Response.json({
          historyId: state.history,
          history: [{ id: "11", messagesAdded: [{ message: { id: "bb", threadId: "ff" } }] }],
        });
      }
      if (url.searchParams.get("format") === "full") {
        state.full.push(resource);
        const raw = messages.find((m) => "messages/" + m.id === resource);
        assert.ok(raw);
        const part = (text) => ({
          mimeType: "text/plain",
          headers: [],
          body: {
            data: Buffer.from(text).toString("base64url"),
            size: Buffer.byteLength(text),
          },
        });
        return Response.json({
          ...raw,
          payload: {
            ...raw.payload,
            mimeType: "multipart/mixed",
            parts: [
              { ...part("NEVER_INCLUDE_ATTACHMENT"), filename: "secret.txt" },
              { mimeType: "message/rfc822", headers: [], parts: [part("NEVER_INCLUDE_FORWARD")] },
              part("BODY_" + raw.id + "\n> NEVER_INCLUDE_QUOTE"),
              ...(state.ambiguous ? [part("more")] : []),
            ],
          },
        });
      }
      assert.equal(url.searchParams.get("format"), "metadata");
      if (resource === "messages/aa") return Response.json(messages[0]);
      if (state.ordinary && resource === "messages/bb") return Response.json(messages[1]);
      assert.equal(resource, "threads/ff");
      return Response.json({ id: "ff", messages });
    },
  });
  const group = {
    id: "group-message",
    seq: 1,
    author: { kind: "user" },
    groupId: "group",
    originKey: "user:1",
    body: request,
  };
  const { events, errors, notices } = state;
  const service = new ConditionWatchService({
    store,
    now,
    connectors,
    followUpStage: stage,
    draftCrypto: require("./fixtures/follow-up-mail-service.cjs").broker(),
    resolveReview: () => ({ fingerprint: "route" }),
    generateReview: async (input) => {
      // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
      if (isNotice(input)) return noticeModel(input, (state.authored ??= []));
      input.assertCurrent();
      input.recordModel("fixture");
      state.model.push(input.prompt);
      assert.ok(!input.tools);
      const messageId = input.prompt.includes("BODY_bb") ? "bb" : "aa";
      return {
        model: "fixture",
        text: JSON.stringify({
          messageId,
          text: messageId === "bb" ? "周五交付" : "请确认最新报价。",
        }),
      };
    },
    products: {
      getWorkRun: () => null,
      getAgentProfile: (id) => id === profileId && profile,
      listAgentProfilesReadOnly: () => [profile],
    },
    sessions: { getSession: () => session, touchSession() {} },
    getRunSessionKey: () => session.sessionKey,
    groups: {
      store: {
        isInternalSessionKey: () => false,
        cronDeliveryGroup: () => ({ id: group.groupId, name: "group" }),
        getMessage: () => group,
        latestUserMessage: () => group,
      },
      bindWatchDelivery: () => ({
        groupId: group.groupId,
        memberId: "member",
        ownerScope: "owner",
        messageId: group.id,
      }),
    },
    transcripts: {
      getEvent: (_p, _s, id) => events.find((e) => e.id === id),
      eventsView: () => events,
      ensureSession() {},
      appendEvent(event) {
        assert.equal(event.sessionId, session.id);
        assert.ok(!events.some((e) => e.id === event.id));
        events.push({ ...event, seq: events.length + 1 });
        return event;
      },
    },
    setTimer: () => ({ unref() {} }),
    clearTimer() {},
    sanitize: (value) => value,
    onError: (e) => errors.push(e),
    sendSystemNotice: async (notice) => {
      notices.push(notice);
      return { state: "submitted" };
    },
  });
  t.after(async () => {
    await service.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await service.open();
  const rule = {
    name: "跟进询价",
    source: "native_gmail",
    account: "mail",
    messageId: "aa",
    recipient,
    timeZone: "Asia/Shanghai",
    deadlineAt: now() + 180_000,
    fromNow: true,
    onReply: "notify",
    ifNoReply: "remind",
  };
  function invoke(name, text, args, grouped = false) {
    const run = {
      id: crypto.randomUUID(),
      source: "chat",
      profileId,
      status: "running",
      ...(grouped && { idempotencyKey: "shoggoth:chat-send:group-turn-fixture" }),
    };
    if (!grouped)
      events.push({
        id: crypto.randomUUID(),
        runId: run.id,
        seq: events.length + 1,
        kind: "user",
        content: { text },
      });
    return service.tool(
      name,
      { sourceQuote: text, ...args },
      {
        run,
        signal: new AbortController().signal,
        assertCurrent() {},
        operationId: crypto.randomUUID(),
      },
    );
  }
  const tick = async () => {
    for (let n = 0; n < 8; n++) {
      service.tick();
      const jobs = [...service.followUps.runner.jobs.values()];
      if (!jobs.length) return;
      await Promise.all(jobs.map((job) => job.promise));
    }
    assert.fail("unexpected retry loop");
  };
  const create = async (text = request) => {
    const setup = await invoke("watch_prepare", text, { followUp: rule });
    assert.equal(setup.needsConfirmation, true);
    assert.equal(setup.preview.source, "native_gmail");
    const result = await invoke("watch_create", "确认", {
      setupId: setup.setupId,
      followUp: { sourceRef: setup.sourceRef },
    });
    const id = result.followUp.id;
    assert.ok(service.followUps.authorized(store.followUps.get(id)));
    await tick();
    assert.equal(store.followUps.get(id).state, "waiting");
    return id;
  };
  const reply = () => {
    state.history = "11";
    state.time += 1000;
    messages.push(message("bb", now()));
  };
  const check = async (id) => {
    await tick();
    const row = store.followUps.get(id);
    assert.equal(row.state, "completed");
    assert.equal(row.reason, "replied");
    assert.equal(row.outbox.state, "published");
    const published = events.filter(isPublishedNoticeEvent);
    assert.equal(published.length, 1);
    assert.equal(published[0].id, row.outbox.eventId);
    assert.equal(notices.length, 1);
    const params = { id, agentId };
    const detail = validateResult(
      "followUp.detail",
      await service.followUps.handle("followUp.detail", params),
      params,
    );
    assert.equal(detail.item.progress.notices, 1);
    assert.equal(detail.item.progress.modelCallsToday, 1);
    assert.equal(state.authored.length, 1);
    assert.doesNotMatch(state.authored[0].prompt, /BODY_|NEVER_INCLUDE|offline-/u);
    assert.ok(!JSON.stringify([row, detail, published, notices]).includes("offline-"));
  };
  return Object.assign(state, { invoke, create, rule, store, reply, tick, check, push, service });
}

const instruction =
  "从现在起用原生 Gmail 的 mail 账号跟进原信 aa，收到回复就分析内容，没回就写本地草稿";
for (const received of [true, false])
  test(
    "Native Gmail reads just the authorized " +
      (received ? "reply" : "sent message") +
      " via its own OAuth",
    async (t) => {
      const h = await fixture(t, "B");
      Object.assign(h.rule, { onReply: "analyze", ifNoReply: "draft" });
      await assert.rejects(h.invoke("watch_prepare", request, { followUp: h.rule }), {
        code: "WATCH_ACCESS_DENIED",
      });
      const id = await h.create(instruction);
      assert.deepEqual(h.full, []);
      if (received) {
        h.reply();
        await h.push("11");
      } else h.time = h.rule.deadlineAt + 1000;
      await h.tick();
      const row = h.store.followUps.get(id);
      assert.deepEqual(h.full, [received ? "messages/bb" : "messages/aa"]);
      assert.equal(h.model.length, 1);
      assert.match(h.model[0], received ? /BODY_bb/ : /BODY_aa/);
      assert.doesNotMatch(h.model[0], /NEVER_INCLUDE|offline-/u);
      assert.equal(row.state, received ? "completed" : "awaiting_user");
      assert.doesNotMatch(
        JSON.stringify([row, h.events, h.notices]),
        /BODY_|NEVER_INCLUDE|请确认最新报价/u,
      );
      if (!received) {
        const { item } = await h.service.followUps.handle("followUp.detail", { id, agentId });
        assert.equal(item.draft.body, "请确认最新报价。");
        assert.ok(!item.sendReview);
        h.reply();
        await assert.rejects(h.service.followUps.handle("followUp.detail", { id, agentId }), {
          code: "REVISION_CONFLICT",
        });
      }
    },
  );

test("Native Gmail refuses metadata-only and revoked body authority, ambiguity and out-of-thread reads", async (t) => {
  const h = await fixture(t, "B");
  Object.assign(h.rule, { onReply: "analyze", ifNoReply: "draft" });
  h.scope = "https://www.googleapis.com/auth/gmail.metadata";
  await assert.rejects(h.create(instruction), { code: "WATCH_SOURCE_DENIED" });
  h.scope = "https://www.googleapis.com/auth/gmail.readonly";
  const id = await h.create(instruction);
  const follow = h.service.followUps;
  const row = h.store.followUps.get(id);
  const read = (messageId) =>
    follow.reader(row).readContent({ ...follow.runner.input(row, true), messageId });
  await assert.rejects(read("ff"), { code: "WATCH_SOURCE_DENIED" });
  delete h.scope;
  await assert.rejects(read("aa"), { code: "WATCH_SOURCE_DENIED" });
  assert.deepEqual(h.full, []);
  h.scope = "https://www.googleapis.com/auth/gmail.readonly";
  h.ambiguous = true;
  await assert.rejects(read("aa"), { code: "WATCH_MAIL_EVIDENCE" });
  assert.deepEqual(h.model, []);
});

test("explicit native Gmail chat → signed push → metadata check → exactly one original transcript receipt", async (t) => {
  const h = await fixture(t);
  await assert.rejects(h.invoke("watch_prepare", request, { followUp: h.rule }, true), {
    code: "WATCH_ACCESS_DENIED",
  });
  await assert.rejects(h.invoke("watch_prepare", "请跟进询价", { followUp: h.rule }), {
    code: "WATCH_ACCESS_DENIED",
  });
  assert.deepEqual(h.calls, []);
  const id = await h.create();
  h.reply();
  h.calls.length = 0;
  assert.equal(await h.push("11", "another@example.org"), 401);
  assert.equal(h.hints.length, 0);
  h.failCursor = true;
  assert.equal(await h.push(11), 503);
  assert.ok(h.store.followUps.hasPending(h.store.followUps.get(id)));
  h.failCursor = false;
  assert.equal(await h.push("11"), 200);
  assert.equal(await h.push("10"), 200);
  assert.equal(h.hints.length, 2);
  assert.deepEqual(h.calls, []);
  assert.equal(
    h.store.db.prepare("SELECT count(*) n FROM follow_up_events WHERE follow_id=?").get(id).n,
    1,
  );
  await h.check(id);
  assert.ok(!h.calls.includes("messages/bb"));
  assert.equal(await h.push("11"), 200);
  await h.tick();
  assert.equal(h.notices.length, 1);
});

test("existing inbox consumer and native follow-up share authenticated routing without a second hint or receipt", async (t) => {
  const h = await fixture(t);
  const id = await h.create();
  h.reply();
  h.ordinary = true;
  assert.equal(await h.push("11"), 200);
  assert.equal(h.hints.length, 0);
  assert.equal(h.calls.filter((path) => path === "messages/bb").length, 1);
  assert.ok(h.store.followUps.hasPending(h.store.followUps.get(id)));
  await h.check(id);
});
