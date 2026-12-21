"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { FollowUpGmail } = require("../app/agent-service/follow-up-gmail");
const { audit } = require("./follow-up-mail-audit.cjs");
const { ComposioWatch } = require("../app/agent-service/composio-watch");

const sent = 1_790_000_000_000,
  deadlineAt = sent + 3 * 60_000;
const owner = "owner@example.org",
  recipient = "vendor@example.org";
const target = { profileId: "p", account: "mail" };
const ref = "<a@example.org>";
const threadSlug = "GMAIL_FETCH_MESSAGE_BY_THREAD_ID";
const singleSlug = "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID";
const historySlug = "GMAIL_LIST_HISTORY";

function message(id, time = deadlineAt, headers = {}, fields = {}) {
  const self = id === "a";
  const values = {
    From: self ? owner : recipient,
    To: self ? recipient : owner,
    Subject: "Quote",
    "Message-ID": "<" + id + "@example.org>",
    ...(!self && { "In-Reply-To": ref, References: ref }),
    ...headers,
  };
  return {
    id,
    threadId: "abc",
    labelIds: self ? ["SENT"] : [],
    internalDate: String(time),
    historyId: "10",
    payload: { headers: Object.entries(values).map(([name, value]) => ({ name, value })) },
    ...fields,
  };
}

test("checks the original test envelope in two metadata reads without exposing mail in the receipt", () => {
  const fixture = {
    sender: owner,
    recipient,
    subject: "Quote",
    receipt: { id: "a", threadId: "abc" },
    sent: message("a", sent),
    thread: { id: "abc", messages: [message("a", sent)] },
  };
  assert.deepEqual(audit(fixture), {
    sent: true,
    singleRecipient: true,
    sameThread: true,
    envelopeVerified: true,
  });
  for (const bad of [
    { recipient: owner },
    { subject: "unexpected" },
    { sender: "other@example.org" },
    { sent: message("a", sent, { Cc: recipient }) },
    { sent: message("a", sent, { To: recipient + ", another@example.org" }) },
    { sent: message("a", sent, { "In-Reply-To": "<other@example.org>" }) },
    { thread: { id: "b", messages: [message("a", sent)] } },
    { thread: { id: "abc", messages: [message("a", sent, { Bcc: "extra@example.org" })] } },
    { thread: { id: "abc", messages: [message("a", sent + 1)] } },
    { thread: { id: "abc", messages: [message("a", sent), message("a", sent)] } },
  ])
    assert.throws(() => audit({ ...fixture, ...bad }));
});

function change(id, messageId, threadId = "abc", type = "messagesAdded") {
  return { id, [type]: [{ message: { id: messageId, threadId } }] };
}

// Exercise ComposioWatch's account and version-bound API requests. Every I/O
// boundary (secrets, stream and HTTP) is replaced, including on failed reads.
async function fixture(t, stage) {
  const config = {
    mode: "connect",
    userApiKey: "uak_fixture_offline",
    orgId: "org",
    projectId: "project",
    userId: "owner",
    accounts: [
      {
        profileId: "p",
        alias: "mail",
        toolkit: "gmail",
        userId: "owner",
        connectedAccountId: "ca_mail",
      },
    ],
  };
  const state = {
    allowed: true,
    active: true,
    email: owner,
    now: sent + 1000,
    upper: "10",
    messages: [message("a", sent)],
    calls: [],
    history: [],
    writes: [],
    overrides: {},
  };
  const channel = new ComposioWatch({
    allowed: (id) => state.allowed && id === "p",
    secretStore: { get: () => JSON.stringify(config) },
    openStream: () => ({ online: true, close() {} }),
    fetchImpl: async (rawUrl, init) => {
      const url = new URL(rawUrl),
        path = url.pathname.slice("/api/v3.1/".length);
      assert.equal(url.origin, "https://backend.composio.dev");
      assert.equal(init.headers["x-user-api-key"], config.userApiKey);
      if (path === "connected_accounts")
        return Response.json({
          items: [
            {
              id: "ca_mail",
              user_id: "owner",
              toolkit: { slug: "gmail" },
              status: state.active ? "ACTIVE" : "EXPIRED",
            },
          ],
        });
      const slug = path.split("/").at(-1);
      if (path.startsWith("triggers_types/"))
        return Response.json({ slug, type: "webhook", toolkit: { slug: "gmail" } });
      if (path === "tools/" + slug) return Response.json({ slug, version: "fixture" });
      if (path === "tools/execute/proxy" && state.proxy) {
        const req = JSON.parse(init.body);
        assert.equal(init.redirect, "error");
        assert.deepEqual(req, {
          connected_account_id: "ca_mail",
          user_id: "owner",
          method: "GET",
          endpoint: req.endpoint,
        });
        return Response.json(state.proxy(req.endpoint));
      }
      if (
        path !== "tools/execute/" + slug ||
        !["GMAIL_GET_PROFILE", historySlug, singleSlug, threadSlug].includes(slug)
      ) {
        state.writes.push(path);
        assert.fail("Unexpected endpoint " + path);
      }
      const request = JSON.parse(init.body),
        args = request.arguments;
      assert.equal(request.connected_account_id, "ca_mail");
      assert.equal(request.user_id, "owner");
      assert.equal(request.version, "fixture");
      assert.equal(args.user_id, "me");
      state.calls.push({ slug, args });
      const data =
        state.overrides[slug]?.(args) ??
        (() => {
          if (slug === "GMAIL_GET_PROFILE")
            return { emailAddress: state.email, historyId: state.upper };
          if (slug === historySlug) return { historyId: state.upper, history: state.history };
          if (slug === threadSlug) return { id: "abc", messages: state.messages };
          const item = state.messages.find((row) => row.id === args.message_id);
          return item
            ? {
                ...item,
                ...(args.format === "full" && {
                  messageText: "Current <b>plain</b>\nOn Monday wrote:\nsecret quoted mail",
                }),
              }
            : { error: "notFound" };
        })();
      return Response.json({ successful: !data.error, data, error: data.error });
    },
  });
  await channel.open();
  t.after(async () => {
    await channel.close();
    assert.deepEqual(state.writes, []);
  });
  const createReader = () =>
    stage
      ? new (require("../app/agent-service/follow-up-service").FollowUpService)({
          host: { composio: channel, now: () => state.now, store: { followUps: {} } },
          stage,
        }).gmail
      : new FollowUpGmail({ composio: channel, now: () => state.now });
  const gmail = createReader();
  return Object.assign(state, {
    bind: (options, signal) =>
      gmail.bind({ ...target, messageId: "a", recipient, fromNow: true, ...options }, signal),
    check: (row, options) =>
      createReader().check({
        ...target,
        ...JSON.parse(JSON.stringify(row)),
        deadlineAt,
        ...options,
      }),
    read: (row, messageId) => gmail.readContent({ ...target, ...row, messageId }),
  });
}

test("bind resolves only a SENT message owned by the authenticated mailbox and one unambiguous address", async (t) => {
  const f = await fixture(t);
  f.messages[0] = message("a", sent, { To: '"Vendor, Inc" <Vendor@example.org>, two@example.org' });
  await assert.rejects(f.bind({ recipient: undefined }), { code: "WATCH_SOURCE_DENIED" });
  await assert.rejects(f.bind({ recipient: "other@example.org" }), { code: "WATCH_SOURCE_DENIED" });
  const row = await f.bind();
  assert.equal(row.mail.recipient, recipient);
  assert.equal(row.mail.reference, ref);
  assert.equal(row.mail.threadId, "abc");
  assert.ok(!JSON.stringify(row).includes("two@example.org"));
  f.messages[0].labelIds = ["INBOX"];
  await assert.rejects(f.bind(), { code: "WATCH_SOURCE_DENIED" });
  f.messages[0] = message("a", sent, { From: "other@example.org" });
  await assert.rejects(f.bind(), { code: "WATCH_SOURCE_DENIED" });
  f.messages[0] = message("a", sent, {}, { internalDate: undefined, messageTimestamp: sent });
  await assert.rejects(f.bind(), { code: "WATCH_MAIL_EVIDENCE" });
});

test("a prior cursor proves coverage only when history contains the original addition", async (t) => {
  const f = await fixture(t);
  const gap = await f.bind({ fromNow: false });
  assert.equal(gap.reason, "history_gap");
  f.now = deadlineAt;
  assert.equal((await f.check(gap)).status, "unverified");
  f.messages.unshift(message("1", sent - 100, {}, { historyId: "5" }));
  const row = await f.bind({ fromNow: false });
  assert.equal(row.mail.historyId, "5");
  assert.equal((await f.check(row)).status, "unverified");
  f.history = [change("10", "a")];
  const checked = await f.check(row);
  assert.equal(checked.status, "unanswered");
  assert.equal(checked.mail.historyId, "10");
  f.messages.push(message("b", sent + 10));
  const replied = await f.bind({ fromNow: false });
  assert.equal(replied.reply.messageId, "b");
  assert.equal(replied.reason, null);
});

test("idle reads only the profile, deadline verifies SENT again and an archived reply wins even on recovery", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.calls.length = 0;
  assert.equal((await f.check(row)).status, "waiting");
  assert.deepEqual(
    f.calls.map((call) => call.slug),
    ["GMAIL_GET_PROFILE"],
  );
  f.now = deadlineAt;
  assert.equal((await f.check(row)).status, "unanswered");
  assert.equal(f.calls.at(-2).slug, threadSlug);
  f.now = deadlineAt + 30_000;
  f.upper = "900719925474099325";
  f.history = [change("11", "ff", "def"), change("900719925474099324", "b")];
  for (const [time, status] of [
    [sent, "replied"],
    [deadlineAt - 60_000, "replied"],
    [deadlineAt, "replied"],
    [deadlineAt + 1, "late"],
  ]) {
    f.messages[1] = message("b", time);
    const result = await f.check(row);
    assert.equal(result.status, status);
    assert.equal(result.reply.receivedAt, time);
    assert.equal(result.checkedAt, f.now);
    assert.equal(result.mail.replyId, "b");
    assert.equal(result.mail.historyId, "10");
  }
  assert.ok(
    f.calls.filter((call) => call.slug === historySlug).every((call) => !("label_id" in call.args)),
  );
  assert.ok(!f.calls.some((call) => call.args.message_id === "ff"));
});

test("other threads, self additions and drafts do not qualify. Ambiguities block a nudge", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.now = deadlineAt;
  f.upper = "20";
  f.history = [change("11", "ee", "def"), change("12", "b")];
  f.messages.push(
    message("b", sent + 10, { From: owner }, { labelIds: ["SENT"] }),
    message("c", sent + 100, {}, { labelIds: ["DRAFT"] }),
  );
  assert.equal((await f.check(row)).status, "unanswered");
  for (const [headers, reason] of [
    [{ "Auto-Submitted": "auto-replied" }, "automated"],
    [{ "Return-Path": "<>" }, "bounce"],
    [{ "In-Reply-To": "<elsewhere>" }, "branch"],
    [{ References: ref + " <other>" }, "branch"],
    [{ From: "" }, "sender_unknown"],
  ]) {
    f.messages[1] = message("b", deadlineAt, headers);
    const result = await f.check(row);
    assert.equal(result.status, "unverified");
    assert.equal(result.reason, reason);
    assert.equal(result.mail.historyId, "10");
  }
  f.messages[1] = message("b", deadlineAt, {}, { internalDate: null, messageTimestamp: sent + 10 });
  await assert.rejects(f.check(row), { code: "WATCH_MAIL_EVIDENCE" });
  f.messages[1] = message("b", deadlineAt, {}, { threadId: "def" });
  await assert.rejects(f.check(row), { code: "WATCH_SOURCE_DENIED" });
});

test("each page resumes after process loss, a failed page never advances coverage or loses candidates", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.now = deadlineAt;
  f.upper = "30";
  let retry = false;
  f.overrides[historySlug] = (args) =>
    args.page_token === "next"
      ? retry
        ? { historyId: "30", history: [change("30", "ff", "def")] }
        : { error: "503" }
      : { historyId: "30", history: [change("20", "b")], nextPageToken: "next" };
  const p1 = await f.check(row);
  assert.equal(p1.status, "more");
  assert.equal(p1.mail.historyId, "10");
  assert.deepEqual(p1.mail.progress.ids, ["b"]);
  const resume = { binding: row.binding, mail: p1.mail };
  await assert.rejects(f.check(resume), { code: "WATCH_SOURCE_UNAVAILABLE" });
  assert.equal(resume.mail.progress.token, "next");
  retry = true;
  const missing = await f.check(resume);
  assert.equal(missing.reason, "message_missing");
  assert.equal(missing.status, "unverified");
  f.messages.push(message("b", deadlineAt - 1));
  f.overrides[threadSlug] = (args) =>
    args.page_token === "thread-next"
      ? { id: "abc", messages: [{ id: "b" }] }
      : { id: "abc", messages: [f.messages[0]], nextPageToken: "thread-next" };
  const p2 = await f.check(resume);
  assert.equal(p2.status, "more");
  assert.equal(p2.mail.historyId, "10");
  const p3 = await f.check({ binding: row.binding, mail: p2.mail });
  assert.equal(p3.status, "replied");
  assert.equal(p3.reply.messageId, "b");
  assert.equal(p3.mail.progress, undefined);
});

test("expired history keeps the gap even with a readable thread and later accepts a positive reply", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.now = deadlineAt + 1;
  f.upper = "11";
  f.overrides[historySlug] = () => ({ error: "404 history expired" });
  const partial = await f.check(row);
  assert.equal(partial.status, "more");
  assert.equal(partial.mail.historyId, "10");
  const gap = await f.check({ ...row, mail: partial.mail });
  assert.equal(gap.status, "unverified");
  assert.equal(gap.reason, "history_expired");
  f.messages.push(message("b", deadlineAt - 1));
  assert.equal((await f.check({ ...row, mail: gap.mail })).status, "replied");
});

test("content reads require the verified original or direct reply and fresh authorization", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.messages.push(message("b", sent + 1));
  await assert.rejects(f.read(row, "b"), { code: "WATCH_SOURCE_DENIED" });
  assert.equal(await f.read(row, "a"), "Current plain");
  const { mail } = await f.check(row, { force: true });
  assert.equal(await f.read({ ...row, mail }, "b"), "Current plain");
  assert.ok(!JSON.stringify(mail).includes("Current"));
  f.messages[1].threadId = "def";
  await assert.rejects(f.read({ ...row, mail }, "b"), { code: "WATCH_SOURCE_DENIED" });
  f.messages[0] = message("a", sent, { Subject: "Other" });
  await assert.rejects(f.read(row, "a"), { code: "WATCH_SOURCE_DENIED" });
  f.email = "other@example.org";
  await assert.rejects(f.check(row), { code: "WATCH_SOURCE_DENIED" });
  f.active = false;
  await assert.rejects(f.read(row, "a"), { code: "WATCH_COMPOSIO_SETUP" });
  f.allowed = false;
  await assert.rejects(f.check(row), { code: "WATCH_SOURCE_DENIED" });
});

test("permission loss during a remote read discards its result", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.overrides[threadSlug] = () => {
    f.allowed = false;
    return { id: "abc", messages: [...f.messages, message("b", sent + 1)] };
  };
  await assert.rejects(f.check(row, { force: true }), { code: "WATCH_SOURCE_DENIED" });
});

test("a scan crossing the deadline, or a new cursor during the final check, requires another scan", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  f.overrides[threadSlug] = () => {
    f.now = deadlineAt;
    return { id: "abc", messages: f.messages };
  };
  const crossed = await f.check(row, { force: true });
  assert.equal(crossed.status, "more");
  f.overrides[threadSlug] = () => {
    f.upper = "11";
    return { id: "abc", messages: f.messages };
  };
  const changed = await f.check({ ...row, mail: crossed.mail });
  assert.equal(changed.status, "more");
  assert.equal(changed.mail.historyId, "10");
  f.history.push(change("11", "b"));
  f.messages.push(message("b"));
  assert.equal((await f.check({ ...row, mail: changed.mail })).status, "replied");
});

test("an expired initial thread token must restart the baseline proof, not authorize absence", async (t) => {
  const f = await fixture(t);
  f.overrides[threadSlug] = (args) =>
    args.page_token
      ? { error: "invalid page token" }
      : { id: "abc", messages: f.messages, nextPageToken: "expired" };
  const row = await f.bind({ fromNow: false });
  assert.equal(row.mail.progress.phase, "thread");
  f.now = deadlineAt;
  const reset = await f.check(row);
  assert.equal(reset.status, "more");
  assert.equal(reset.mail.progress.initial, true);
  delete f.overrides[threadSlug];
  const gap = await f.check({ ...row, mail: reset.mail });
  assert.equal(gap.status, "unverified");
  assert.equal(gap.reason, "history_gap");
});

test("a different account on the same alias and a profile swap mid-fetch are both rejected", async (t) => {
  const f = await fixture(t),
    row = await f.bind();
  await assert.rejects(f.check({ ...row, binding: { ...row.binding, accountId: "ca_other" } }), {
    code: "WATCH_SOURCE_DENIED",
  });
  f.overrides[threadSlug] = () => {
    f.email = "other@example.org";
    return { id: "abc", messages: f.messages };
  };
  await assert.rejects(f.check(row, { force: true }), { code: "WATCH_SOURCE_DENIED" });
});

test("unresolved branches cannot become unanswered after deletion and duplicate parent references are ambiguous", async (t) => {
  const f = await fixture(t);
  f.messages.push(message("b", sent + 1, { "In-Reply-To": "<other@example.org>" }));
  const row = await f.bind();
  assert.equal(row.reason, "branch");
  f.now = deadlineAt;
  f.messages.pop();
  const gone = await f.check(row);
  assert.equal(gone.status, "unverified");
  assert.equal(gone.reason, "message_missing");
  f.messages.push(message("b"), message("c", sent + 1, { "Message-ID": ref }));
  const duplicate = await f.check(row);
  assert.equal(duplicate.status, "unverified");
  assert.equal(duplicate.reason, "duplicate_reference");
});

const me = "https://gmail.googleapis.com/gmail/v1/users/me/";
const fields = "id,threadId,labelIds,historyId,internalDate,payload(headers)";
const messageUrl = (id) => me + "messages/" + id + "?format=metadata&fields=" + fields;
const threadUrl = me + "threads/abc?format=metadata&fields=id,messages(" + fields + ")";

// The projected tool response carries a display timestamp but no internalDate.
// Only the fixed GET endpoint supplies Gmail's actual server timestamp.
async function projected(t, stage) {
  const f = await fixture(t, stage);
  const tools = (row) => ({
    ...row,
    messageId: row.id,
    id: undefined,
    internalDate: undefined,
    messageTimestamp: new Date(sent - 60000).toISOString(),
  });
  f.overrides[singleSlug] = (args) => ({
    ...tools(f.messages.find((row) => row.id === args.message_id)),
    ...(args.format === "full" && { messageText: "Authorized text" }),
  });
  f.overrides[threadSlug] = () => ({ threadId: "abc", messages: f.messages.map(tools) });
  f.gets = [];
  f.proxy = (endpoint) => {
    f.gets.push(endpoint);
    const data =
      endpoint === threadUrl
        ? { id: "abc", messages: f.messages }
        : f.messages.find((row) => endpoint === messageUrl(row.id));
    assert(data);
    return {
      status: 200,
      data: { ...data, snippet: "Untrusted preview", messageText: "Unexpected body" },
    };
  };
  return f;
}

test("A/B missing internalDate supplements only exact metadata, including deadline and direct reply classification", async (t) => {
  for (const stage of ["A", "B"]) {
    const f = await projected(t, stage);
    const row = await f.bind();
    assert.equal(row.mail.sentAt, sent);
    assert.deepEqual(f.gets, [messageUrl("a"), threadUrl]);
    assert.doesNotMatch(JSON.stringify(row), /Unexpected body|Untrusted preview|Authorized text/);
    f.now = deadlineAt;
    assert.equal((await f.check(row)).status, "unanswered");
    f.now++;
    f.messages.push(message("b", deadlineAt + 1));
    const reply = await f.check(row);
    assert.equal(reply.status, "late");
    assert.equal(reply.reply.receivedAt, deadlineAt + 1);
    assert.deepEqual(f.gets.slice(2), [threadUrl, threadUrl]);
    if (stage === "B") {
      assert.equal(await f.read(row, "a"), "Authorized text");
      await assert.rejects(f.read(row, "b"), { code: "WATCH_SOURCE_DENIED" });
      assert.equal(await f.read({ ...row, mail: reply.mail }, "b"), "Authorized text");
      assert.deepEqual(f.gets.slice(4), [messageUrl("a"), messageUrl("b")]);
    }
  }
});

test("A/B metadata never supplements valid evidence, tool errors, malformed dates, conflicting identifiers or C", async (t) => {
  const f = await fixture(t, "B");
  await f.bind();
  f.overrides[singleSlug] = () => ({ error: "invalid_grant" });
  await assert.rejects(f.bind(), { code: "WATCH_COMPOSIO_SETUP" });
  for (const invalid of [
    { internalDate: "broken" },
    { internalDate: null, messageId: "b" },
    { internalDate: null, id: "b" },
  ]) {
    f.overrides[singleSlug] = () => ({ ...message("a", sent), ...invalid });
    await assert.rejects(f.bind(), { code: "WATCH_MAIL_EVIDENCE" });
  }
  const c = await projected(t, "C");
  await assert.rejects(c.bind(), { code: "WATCH_MAIL_EVIDENCE" });
  assert.deepEqual(c.gets, []);
});

test("A/B reject misbound, incomplete or contradictory proxy evidence and revoked access during a GET", async (t) => {
  const f = await projected(t, "B");
  const read = f.proxy;
  for (const [value, code] of [
    [{ status: 403 }, "WATCH_COMPOSIO_SETUP"],
    [{ status: 404 }, "WATCH_MAIL_GONE"],
    [{ status: 200, data: message("b") }, "WATCH_MAIL_EVIDENCE"],
    [{ status: 200, data: { ...message("a", sent), threadId: "f" } }, "WATCH_SOURCE_DENIED"],
    [
      { status: 200, data: message("a", sent, { From: "other@example.org" }) },
      "WATCH_SOURCE_DENIED",
    ],
    [{ status: 200, data: { ...message("a", sent), internalDate: null } }, "WATCH_MAIL_EVIDENCE"],
  ]) {
    f.proxy = () => value;
    await assert.rejects(f.bind(), { code });
  }
  for (const page of [
    { id: "abc", messages: [] },
    { id: "abc", messages: [message("b")] },
    { id: "abc", messages: f.messages, nextPageToken: "later" },
  ]) {
    f.proxy = (key) => (key === threadUrl ? { status: 200, data: page } : read(key));
    await assert.rejects(f.bind(), { code: "WATCH_MAIL_EVIDENCE" });
  }
  f.proxy = (key) => {
    f.allowed = false;
    return read(key);
  };
  await assert.rejects(f.bind(), { code: "WATCH_COMPOSIO_SETUP" });
  f.allowed = true;
  const aborted = new AbortController();
  f.proxy = (key) => {
    aborted.abort();
    return read(key);
  };
  await assert.rejects(f.bind({}, aborted.signal), { code: "WATCH_CANCELED" });
});
