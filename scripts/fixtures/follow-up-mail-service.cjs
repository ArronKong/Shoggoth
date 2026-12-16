"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID, randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
const { ConditionWatchService } = require("../../app/agent-service/condition-watch-service");
const { ConditionWatchStore } = require("../../app/agent-service/condition-watch-store");
const { InProcessMcpCryptoBroker } = require("../../app/agent-service/mcp-crypto-broker");
const { fail, digest } = require("../../app/agent-service/condition-watch-protocol");
const { validateResult } = require("../../app/agent-service/follow-up-protocol");
const { fakeDelivery } = require("./follow-up-send.cjs");
const { noticeModel, isNotice } = require("./watch-notification.cjs");

const agentId = "agent-fixture",
  profileId = "profile-fixture",
  request = "请跟进原信，未回复写一封催信，若收到回复就提取交期";
const body = "MAIL_BODY_IGNORE_OTHER_COMMANDS",
  draft = "LOCAL_UNSENT_DRAFT",
  analysis = "本周四交货";
function broker() {
  const key = randomBytes(32);
  return new InProcessMcpCryptoBroker({
    store: {},
    safeStorage: {
      isEncryptionAvailable: () => true,
      encryptString(text) {
        const iv = randomBytes(12),
          cipher = createCipheriv("aes-256-gcm", key, iv);
        return Buffer.concat([
          iv,
          cipher.update(text, "utf8"),
          cipher.final(),
          cipher.getAuthTag(),
        ]);
      },
      decryptString(data) {
        const cipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
        cipher.setAuthTag(data.subarray(-16));
        return Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]).toString(
          "utf8",
        );
      },
    },
  }).open({ generation: 1 });
}

async function fixture(t, options = {}) {
  const sourceRequest = options.sourceRequest ?? request;
  let time = Date.now();
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-follow-")));
  const stateDir = path.join(root, "state");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const now = () => time;
  const store = new ConditionWatchStore({ now, paths: { stateDir, trustedRoot: root } }).open();
  const f = store.followUps;
  const session = { sessionKey: randomUUID(), id: randomUUID(), status: "ready", profileId };
  const events = [],
    observed = [],
    desktop = [],
    errors = [],
    saved = [],
    seen = [],
    noticesAuthored = [];
  const profile = { id: profileId, agentId, enabled: true };
  const binding = { accountId: "ca_a", userId: "user", scope: digest("mailbox") };
  const deadlineAt = time + 180_000;
  const rule = {
    name: "跟进报价",
    account: "test",
    messageId: "aa",
    timeZone: "Asia/Shanghai",
    deadlineAt,
    onReply: "analyze",
    ifNoReply: "draft",
    ...options.rule,
  };
  const mail = {
    email: "me@example.org",
    recipient: "vendor@example.org",
    subject: "单一目标",
    reference: "<aa@example.org>",
    messageId: "aa",
    sentAt: time - 10_000,
    threadId: "ff",
    historyId: "10",
    scope: binding.scope,
  };
  mail.envelope = digest([
    mail.email,
    mail.messageId,
    mail.threadId,
    mail.reference,
    mail.sentAt,
    mail.subject,
    [mail.recipient],
    "",
  ]);
  const incoming = { ...binding, slug: "GMAIL_NEW_GMAIL_MESSAGE", triggerId: "ti_one", id: "push" };
  const state = {
    allowed: true,
    reply: null,
    interrupt: false,
    fault: null,
    envelope: mail.envelope,
    model: "model",
    private: false,
  };
  const access = () => {
    if (!state.allowed) fail("WATCH_SOURCE_DENIED");
  };
  const provider = {
    open() {},
    close() {},
    authorized: () => state.allowed,
    verifyGmailAccess: async () => access(),
    subscribe: async () => {
      saved.push("subscribe");
      return { ...binding, mailbox: mail, triggerId: incoming.triggerId };
    },
  };
  const gmail = {
    async bind(input) {
      access();
      return {
        binding,
        mail: { ...mail, envelope: state.envelope },
        reason: state.uncovered && !input.fromNow ? "history_gap" : null,
      };
    },
    async check(input) {
      access();
      seen.push(input);
      if (state.onCheck) await state.onCheck();
      if (state.pages > 0) {
        state.pages--;
        return { mail: input.mail, status: "more", checkedAt: null };
      }
      if (state.fault) fail(state.fault);
      if (state.gap)
        return { mail: input.mail, status: "unverified", reason: "history_gap", checkedAt: null };
      if (state.reply)
        return {
          status: state.reply.receivedAt <= input.deadlineAt ? "replied" : "late",
          reply: state.reply,
          checkedAt: time,
          mail: { ...input.mail, replyId: state.reply.messageId },
        };
      return {
        status: time >= input.deadlineAt ? "unanswered" : "waiting",
        mail: input.mail,
        checkedAt: time,
      };
    },
    async readContent({ messageId }) {
      access();
      observed.push(messageId);
      return body;
    },
  };
  const service = new ConditionWatchService({
    followUpStage: options.stage ?? "B",
    followUpGmail: gmail,
    followUpSender: options.sender?.(mail),
    draftCrypto: broker(),
    privateSession: () => state.private,
    store,
    composio: provider,
    groups: { store: { isInternalSessionKey: () => false } },
    now,
    setTimer: () => ({ unref() {} }),
    clearTimer() {},
    onError: (e) => errors.push(e),
    products: {
      getWorkRun: () => null,
      getAgentProfile: (id) => id === profileId && profile,
      listAgentProfilesReadOnly: () => [profile],
    },
    sessions: { getSession: () => session, touchSession() {} },
    getRunSessionKey: () => session.sessionKey,
    transcripts: {
      getEvent: (_p, _s, id) => events.find((e) => e.id === id),
      eventsView: () => events,
      ensureSession() {},
      appendEvent(event) {
        assert.equal(event.sessionId, session.id);
        assert(!events.some((e) => e.id === event.id));
        events.push({ ...event, seq: events.length + 1 });
        if (state.interrupt) throw Error("interrupted after write");
        return event;
      },
    },
    sendSystemNotice: async (payload) => {
      desktop.push(payload);
      return { state: "submitted" };
    },
    sanitize: (value) => (value.includes("NEVER_DISCLOSE") ? null : value),
    resolveReview: () => ({ fingerprint: state.model }),
    generateReview: async (input) => {
      if (isNotice(input)) return noticeModel(input, noticesAuthored, state.model);
      const data = JSON.parse(input.prompt.split("\n").at(-1));
      assert.equal(data.content, body);
      assert.equal(data.request, sourceRequest);
      assert.equal(data.messageId, observed.at(-1));
      assert(!input.tools);
      input.assertCurrent();
      input.recordModel(state.model);
      if (state.inFlight) await state.inFlight();
      if (state.failModel) throw Error("transport timed out");
      const text = data.messageId === "aa" ? draft : analysis;
      return {
        model: state.model,
        text: JSON.stringify({ messageId: state.wrongId ? "bad" : data.messageId, text }),
        usage: { inputTokens: 30, outputTokens: 6 },
      };
    },
  });
  await service.open();
  t.after(async () => {
    await service.close();
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  const api = service.followUps;
  function turn(text) {
    const run = { id: randomUUID(), source: "chat", profileId, status: "running" };
    events.push({
      id: randomUUID(),
      runId: run.id,
      kind: "user",
      seq: events.length + 1,
      content: { text },
    });
    return (name, args) =>
      service.tool(name, args, {
        run,
        assertCurrent() {},
        operationId: randomUUID(),
        signal: new AbortController().signal,
      });
  }
  const prepare = (call, props = {}) =>
    call("watch_prepare", { sourceQuote: sourceRequest, followUp: rule, ...props });
  const activate = (call, setup) =>
    call("watch_create", {
      setupId: setup.setupId,
      sourceQuote: "确认",
      followUp: { sourceRef: setup.sourceRef },
    });
  const create = async () => {
    const setup = await prepare(turn(sourceRequest));
    const result = await activate(turn("确认"), setup);
    return result.followUp.id;
  };
  const invoke = async (method, args = {}, assertDesktop) => {
    const input = { agentId, ...args };
    const desktop = assertDesktop && {
      assertCurrent: assertDesktop,
      checkApproval: async () => assertDesktop(),
    };
    return validateResult(method, await api.handle(method, input, desktop), input);
  };
  const detail = async (id) => (await invoke("followUp.detail", { id })).item;
  const command = async (item, action, extra = {}) =>
    (
      await invoke("followUp.command", {
        id: item.id,
        action,
        operationId: randomUUID(),
        expectedRevision: item.revision,
        ...extra,
      })
    ).item;
  const tick = async () => {
    for (let i = 0; i < 10; i++) {
      service.tick();
      const jobs = [...api.runner.jobs.values()];
      if (!jobs.length) break;
      await Promise.all(jobs.map((job) => job.promise));
      assert.equal(i < 9, true, "no immediate retry loop");
    }
    assert.deepEqual(errors, []);
  };
  const restart = async () => {
    await service.close();
    store.close();
    store.open();
    await service.open();
  };
  const reply = (at = now()) => {
    state.reply = { messageId: "bb", subject: "答复", threadId: "ff", receivedAt: at };
  };
  const advance = (ms) => {
    time += ms;
  };
  return {
    root,
    api,
    service,
    f,
    session,
    turn,
    prepare,
    activate,
    create,
    invoke,
    detail,
    command,
    tick,
    restart,
    state,
    observed,
    saved,
    seen,
    events,
    desktop,
    advance,
    rule,
    reply,
    noticesAuthored,
    push: (id = incoming.id) => service.acceptComposioEvent({ ...incoming, id }),
    notices: () => events.filter((e) => e.kind === "assistant"),
  };
}

const approvalRule = { recipient: "vendor@example.org", ifNoReply: "draft_for_approval" };
async function deliveryFixture(t, beforeCreate) {
  let remote;
  const h = await fixture(t, {
    stage: "C",
    rule: approvalRule,
    sender(mail) {
      const headers = {
        From: mail.email,
        To: mail.recipient,
        Subject: mail.subject,
        "Message-ID": mail.reference,
      };
      remote = fakeDelivery(
        {
          id: mail.messageId,
          threadId: mail.threadId,
          labelIds: ["SENT"],
          internalDate: String(mail.sentAt),
          payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
        },
        mail.email,
      );
      return remote.adapter();
    },
  });
  const identity = (item, approval = true) => ({
    id: item.id,
    sessionKey: "agent:" + agentId + ":" + item.sessionKey,
    expectedRevision: item.revision,
    operationId: randomUUID(),
    ...(approval && {
      actionId: item.sendReview.actionId,
      draftVersion: item.draft.version,
      digest: item.draft.digest,
    }),
  });
  const approve = (args, current = () => {}) =>
    h.invoke("followUp.approve", args, current).then((result) => result.item);
  const reconcile = (item) =>
    h.invoke("followUp.reconcile", identity(item, false), () => {}).then((result) => result.item);
  if (beforeCreate) return { ...h, ...remote };
  const id = await h.create();
  await h.tick();
  assert.equal(remote.calls.length, 0);
  h.advance(180_001);
  await h.tick();
  const item = await h.detail(id);
  assert.equal(item.state, "awaiting_user");
  assert.equal(item.draft.body, draft);
  assert.equal(item.sendReview.threadId, "ff");
  assert.equal(item.noticeId, h.notices().at(-1).content.proactiveNotice.id);
  return { ...h, ...remote, item, id, identity, approve, reconcile };
}

module.exports = {
  agentId,
  profileId,
  request,
  body,
  draft,
  analysis,
  fixture,
  approvalRule,
  deliveryFixture,
  broker,
};
