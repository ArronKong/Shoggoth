"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ConnectorEventWatch } = require("../app/agent-service/connector-event-watch");
const { FollowUpNativeGmail } = require("../app/agent-service/follow-up-native-gmail");
const { NATIVE_SLUG } = require("../app/agent-service/follow-up-events");

const sent = Date.UTC(2026, 11, 12, 10);
const deadlineAt = sent + 60_000;
const email = "user@example.org",
  recipient = "vendor@example.org";
const selection = { profileId: "p", account: "native" };
const target = { profileId: "p" };
const definition = { source: { kind: "connector_event", slug: NATIVE_SLUG, account: "native" } };
const denied = { code: "WATCH_SOURCE_DENIED" };
function message(id, receivedAt) {
  const self = id === "a";
  const headers = {
    Subject: "Quote",
    From: self ? email : recipient,
    To: self ? recipient : email,
    "Message-ID": "<" + id + "@example.org>",
    ...(!self && { "In-Reply-To": "<a@example.org>" }),
  };
  return {
    id,
    threadId: "abc",
    internalDate: String(receivedAt),
    historyId: "11",
    labelIds: self ? ["SENT"] : ["IMPORTANT"],
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  };
}

// Real connector, grant checks, OAuth client, adapter and scanner. No HTTP
// listener or account is opened. Both remote hosts terminate in this fixture.
function fixture() {
  const grant = {
    profileId: "p",
    alias: "native",
    serverId: "google",
    provider: "google-workspace",
    authority: "fixture-provider",
    key: "a".repeat(64),
    principal: "push@fixture.gserviceaccount.com",
    audience: "https://example.invalid/listen",
    resource: "projects/example/subscriptions/inbox",
    cursor: "10",
    gmailExpiresAt: sent + 86_400_000,
    gmail: {
      email,
      topic: "projects/example/topics/inbox",
      clientId: "fixture-client",
      clientSecret: "offline-secret",
      refreshToken: "offline-refresh",
    },
  };
  const state = {
    now: sent + 1000,
    authority: grant.authority,
    calls: [],
    grant,
    historyId: "12",
    email,
    pages: {},
    messages: [message("a", sent)],
  };
  const now = () => state.now;
  const connector = new ConnectorEventWatch({
    now,
    authority: () => state.authority,
    fetchImpl: async (url, init) => {
      const { origin, pathname, searchParams: params } = new URL(url);
      assert.equal(init.redirect, "error");
      if (origin === "https://oauth2.googleapis.com") {
        assert.equal(pathname, "/token");
        assert.equal(init.method, "POST");
        assert.equal(init.body.get("refresh_token"), grant.gmail.refreshToken);
        state.calls.push("oauth");
        state.onAuth?.();
        return Response.json({ access_token: "offline-token" });
      }
      assert.equal(origin, "https://gmail.googleapis.com");
      assert.equal(init.method, "GET");
      assert.equal(init.body, undefined);
      assert.equal(init.headers.Authorization, "Bearer offline-token");
      assert.ok(pathname.startsWith("/gmail/v1/users/me/"));
      const path = pathname.split("/me/")[1];
      state.calls.push(path);
      state.onRead?.(path);
      if (path === "profile")
        return Response.json({ emailAddress: state.email, historyId: state.historyId });
      if (path === "history") {
        assert.deepEqual(params.getAll("historyTypes"), ["messageAdded", "messageDeleted"]);
        assert.equal(params.get("labelId"), null);
        assert.equal(params.get("maxResults"), "25");
        assert.ok(!params.get("fields").includes("payload"));
        const page = state.pages[params.get("pageToken") ?? "first"];
        if (typeof page === "number") return new Response(null, { status: page });
        return Response.json({ historyId: state.historyId, ...page });
      }
      assert.equal(params.get("format"), "metadata");
      assert.ok(!/snippet|body|parts|raw/u.test(params.get("fields")));
      if (path === "messages/a") return Response.json(state.messages[0]);
      assert.equal(path, "threads/abc");
      return Response.json({ id: "abc", messages: state.messages });
    },
  });
  connector.closed = false;
  connector.server = { listening: true };
  connector.config.routes = [grant];
  const gmail = new FollowUpNativeGmail({ connector, now });
  return Object.assign(state, {
    connector,
    gmail,
    bind: () => gmail.bind({ ...selection, recipient, messageId: "a", fromNow: true }),
    check: (bound) => gmail.check({ ...selection, ...bound, deadlineAt }),
  });
}

test("native connector maps the explicit profile, grant and authenticated mailbox without exposing credentials", async () => {
  const f = fixture();
  const bound = await f.bind();
  assert.equal(bound.mail.email, email);
  assert.equal(bound.mail.threadId, "abc");
  assert.equal(bound.binding.provider, "google-workspace");
  assert.equal(bound.binding.accountId, "google");
  const watch = { target, definition, binding: bound.binding, source: bound.mail };
  assert.ok(f.gmail.authorized(watch));
  assert.ok(f.gmail.authorized({ target, definition, binding: { scope: bound.binding.scope } }));
  assert.equal(
    f.gmail.authorized({ ...watch, source: { ...bound.mail, email: recipient } }),
    false,
  );
  const route = f.connector.nativeGmailRoute(watch);
  assert.ok(!JSON.stringify({ route, bound }).includes("offline-"));
  assert.ok(!JSON.stringify({ route, bound }).includes(f.grant.key));
  let checks = 0;
  const subscription = await f.gmail.subscribe(watch, undefined, () => {
    checks++;
  });
  assert.equal(checks, 2);
  assert.equal(subscription.mailbox.email, email);
  assert.equal(subscription.triggerId, bound.binding.triggerId);
  assert.deepEqual(f.calls, [
    "oauth",
    "profile",
    "messages/a",
    "threads/abc",
    "profile",
    "oauth",
    "profile",
  ]);
  await assert.rejects(f.gmail.readContent({ ...bound, messageId: "a" }), denied);
  const { reader } = await f.gmail.access({ ...selection, ...bound });
  const count = f.calls.length;
  await assert.rejects(reader.message("a", true), denied);
  await assert.rejects(reader.execute("GMAIL_SEND_EMAIL", { user_id: "me" }), denied);
  await assert.rejects(
    reader.execute("GMAIL_FETCH_MESSAGE_BY_THREAD_ID", { user_id: "me", thread_id: "../other" }),
    denied,
  );
  assert.equal(f.calls.length, count);
});

test("connector renewal preserves follow-up scope and the independent history cursor; non-INBOX replies count", async () => {
  const f = fixture();
  const bound = await f.bind();
  f.now = deadlineAt;
  f.connector.config.routes = [{ ...f.grant, cursor: "13", gmailExpiresAt: sent + 7 * 86_400_000 }];
  f.historyId = "14";
  f.pages.first = {
    nextPageToken: "next&labelId=INBOX",
    history: [{ id: "13", messagesAdded: [{ message: { id: "f", threadId: "fff" } }] }],
  };
  f.pages["next&labelId=INBOX"] = {
    history: [{ id: "14", messagesAdded: [{ message: { id: "b", threadId: "abc" } }] }],
  };
  f.messages.push(message("b", deadlineAt));
  const partial = await f.check(bound);
  assert.equal(partial.status, "more");
  assert.equal(partial.mail.historyId, "12");
  const result = await f.check({ binding: bound.binding, mail: partial.mail });
  assert.equal(result.status, "replied");
  assert.equal(result.reply.messageId, "b");
  assert.equal(result.reply.receivedAt, deadlineAt);
  assert.equal(f.calls.filter((p) => p === "history").length, 2);
  assert.ok(!f.calls.includes("messages/f"));
});

test("history expiration and deleted messages never become a no-reply decision", async () => {
  for (const page of [
    404,
    { history: [{ id: "13", messagesDeleted: [{ message: { id: "b", threadId: "abc" } }] }] },
  ]) {
    const f = fixture();
    const bound = await f.bind();
    f.historyId = "13";
    f.now = deadlineAt;
    f.pages.first = page;
    let result = await f.check(bound);
    if (result.status === "more")
      result = await f.check({ binding: bound.binding, mail: result.mail });
    assert.equal(result.status, "unverified");
    assert.equal(result.reason, page === 404 ? "history_expired" : "message_missing");
    assert.equal(result.checkedAt, null);
  }
  const f = fixture();
  const bound = await f.bind();
  f.now = deadlineAt;
  assert.equal((await f.check(bound)).status, "unanswered");
});

test("expired subscriptions, revoked connectors and cross-account bindings stop before any OAuth dispatch", async () => {
  for (const change of [
    (f) => {
      f.authority = "different";
    },
    (f) => {
      f.connector.server.listening = false;
    },
    (f) => {
      f.grant.historyExpired = true;
    },
    (f) => {
      f.grant.gmailExpiresAt = f.now;
    },
    (f) => {
      f.grant.provider = "github";
    },
    (f) => {
      f.grant.profileId = "other";
    },
    (f) => {
      f.grant.gmail.email = recipient;
    },
    (f) => {
      f.grant.gmail.refreshToken = "another-refresh";
    },
    (f) => {
      f.grant.gmail.topic = "projects/example/topics/different";
    },
    (f) => {
      f.grant.principal = "new";
    },
  ]) {
    const f = fixture();
    const bound = await f.bind();
    change(f);
    f.calls.length = 0;
    assert.equal(f.gmail.authorized({ target, definition, binding: bound.binding }), false);
    await assert.rejects(f.check(bound), (error) =>
      ["WATCH_SOURCE_DENIED", "WATCH_GMAIL_HISTORY_EXPIRED", "WATCH_CONNECTOR_SETUP"].includes(
        error.code,
      ),
    );
    assert.deepEqual(f.calls, []);
  }
});

test("the OAuth mailbox, history floor and authority must still agree after every remote read", async () => {
  for (const change of [
    (f) => {
      f.email = recipient;
    },
    (f) => {
      f.historyId = "9";
    },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.bind(), denied);
    assert.deepEqual(f.calls, ["oauth", "profile"]);
  }
  const f = fixture();
  f.onAuth = () => {
    f.authority = null;
  };
  await assert.rejects(f.bind(), { code: "WATCH_CONNECTOR_SETUP" });
  assert.deepEqual(f.calls, ["oauth"]);
  const other = fixture();
  other.onRead = (path) => {
    if (path === "messages/a") other.grant.historyExpired = true;
  };
  await assert.rejects(other.bind(), { code: "WATCH_GMAIL_HISTORY_EXPIRED" });
  assert.deepEqual(other.calls, ["oauth", "profile", "messages/a"]);
});
