"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { ConditionWatchService } = require("../app/agent-service/condition-watch-service");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const {
  digest,
  normalizeDefinition,
  validateParams,
  validateResult,
  fail,
} = require("../app/agent-service/condition-watch-protocol");
const { SLUG, GmailReader, normalizeMail } = require("../app/agent-service/composio-gmail-watch");

const route = { accountId: "ca_fixture", userId: "owner", scope: digest("fixture") };
async function harness(t, options = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-mail-recovery-")));
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  let time = Date.now(),
    cursor = 100,
    failToken = null,
    expired = false,
    allowed = true,
    accessChecks = 0;
  const store = new ConditionWatchStore({
    now: () => time,
    paths: { trustedRoot: dir, stateDir },
  }).open();
  const session = { status: "ready", id: "s", profileId: "p", sessionKey: "owner-chat" };
  const profile = { enabled: true, agentId: "agent" };
  const messages = new Map(),
    history = [],
    published = new Map(),
    calls = [],
    reviews = [];
  let transientBodyErrors = options.transientBodyErrors ?? 0;
  const reader = new GmailReader(async (slug, args) => {
    calls.push({ slug, args });
    assert.equal(args.user_id, "me");
    if (slug === "GMAIL_GET_PROFILE")
      return { emailAddress: "owner+test@example.org", historyId: String(cursor) };
    if (slug === "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID") {
      const msg = messages.get(args.message_id);
      if (!msg) fail("WATCH_MAIL_GONE");
      if (args.format === "full" && transientBodyErrors > 0) {
        transientBodyErrors--;
        fail("WATCH_SOURCE_UNAVAILABLE");
      }
      return { ...msg, messageText: args.format === "full" ? msg.messageText : undefined };
    }
    const offset = Number(args.page_token ?? 0);
    if (String(offset) === failToken) fail("WATCH_SOURCE_UNAVAILABLE");
    if (slug === "GMAIL_FETCH_EMAILS") {
      assert.deepEqual(args.label_ids, ["INBOX"]);
      assert.match(args.query, /^after:\d+ before:\d+$/u);
      const rows = [...messages.keys()]
        .slice(offset, offset + 10)
        .map((messageId) => ({ messageId }));
      return {
        messages: rows,
        ...(offset + 10 < messages.size ? { nextPageToken: String(offset + 10) } : {}),
      };
    }
    assert.equal(slug, "GMAIL_LIST_HISTORY");
    assert.deepEqual(args.history_types, ["messageAdded"]);
    if (expired) {
      expired = false;
      fail("WATCH_GMAIL_HISTORY_EXPIRED");
    }
    const rows = history.filter((row) => row.seq > Number(args.start_history_id));
    return {
      historyId: String(cursor),
      history: rows
        .slice(offset, offset + 10)
        .map((row) => ({ messagesAdded: [{ message: { id: row.id, labelIds: ["INBOX"] } }] })),
      ...(offset + 10 < rows.length ? { nextPageToken: String(offset + 10) } : {}),
    };
  });
  const provider = {
    authorized: () => allowed,
    verifyGmailAccess: async () => {
      if (!allowed || ++accessChecks === options.remoteRevocationAt) fail("WATCH_SOURCE_DENIED");
    },
    receiving: true,
    open: async () => {},
    close: async () => {},
    preview: async () => route,
    subscribe: async () => ({ ...route, triggerId: "ti_fixture", mailbox: await reader.profile() }),
    gmail: () => reader,
  };
  const service = new ConditionWatchService({
    store,
    products: {
      getAgentProfile: () => profile,
      listAgentProfilesReadOnly: () => [{ id: session.profileId, ...profile }],
    },
    sessions: {
      getSession: () => session,
      touchSession() {},
    },
    transcripts: {
      ensureSession() {},
      getEvent(_profile, _session, id) {
        return published.get(id);
      },
      appendEvent(row) {
        assert.equal(row.sessionId, session.id);
        assert(!published.has(row.id));
        published.set(row.id, row);
        return row;
      },
    },
    groups: { store: { isInternalSessionKey: () => false } },
    composio: provider,
    sanitize: (value) => value,
    now: () => time,
    setTimer: () => ({}),
    clearTimer() {},
    resolveReview: () => ({
      fingerprint: "fixed",
      runtime: "codex",
      bindingId: "route",
      model: "fixture",
    }),
    generateReview: async ({ prompt, recordModel }) => {
      const evidence = JSON.parse(prompt.split("\n").at(-1).slice("Evidence (JSON): ".length));
      const rows = evidence.messages ?? [evidence];
      assert(rows.length <= 5);
      assert(Buffer.byteLength(JSON.stringify(evidence)) <= 8192);
      reviews.push(rows);
      const choices = rows.map((row) => {
        assert(row.observation.body?.includes("Current") || options.readBody === false);
        assert(!row.observation.body?.includes("ignore old invoice"));
        const report = /ACTION/u.test(row.observation.body ?? row.observation.mail.subject);
        return {
          decision: report ? "report" : "dismiss",
          evidenceIds: [row.id],
          note: report ? "请确认今天的文件" : "无需处理",
        };
      });
      recordModel("fixture");
      const usage =
        options.reviewUsage === undefined
          ? { inputTokens: 10, outputTokens: 5 }
          : options.reviewUsage;
      return {
        text: JSON.stringify(rows.length > 1 ? choices : choices[0]),
        model: "fixture",
        usage,
      };
    },
  });
  await service.open();
  t.after(async () => {
    await service.close();
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const call = (method, args) =>
    Promise.resolve(service.handle(method, validateParams(method, args))).then((r) =>
      validateResult(method, r),
    );
  const definition = normalizeDefinition({
    name: "来自 A 的回复",
    source: {
      kind: "composio_trigger",
      account: "gmail",
      slug: SLUG,
      ...(options.select && { select: options.select }),
      mail: {
        senders: ["a@example.org"],
        repliesOnly: true,
        readBody: options.readBody ?? true,
        ...options.mail,
      },
    },
    predicate: options.predicate ?? { op: "new_event" },
  });
  let watch = (
    await call("watch.create", {
      operationId: randomUUID(),
      target: { sessionKey: session.sessionKey },
      definition,
    })
  ).watch;
  watch = (await call("watch.test", { watchId: watch.id, expectedRevision: watch.revision })).watch;
  watch = (
    await call("watch.setEnabled", {
      watchId: watch.id,
      expectedRevision: watch.revision,
      operationId: randomUUID(),
      enabled: true,
    })
  ).watch;
  async function tick() {
    service.tick();
    await Promise.all(
      [
        ...service.gmailJobs.values(),
        ...service.reviews.values(),
        ...service.deliveryChecks.values(),
      ].map((job) => job.promise),
    );
  }
  function add(index, action, extras = {}) {
    const id = (0xfe0000 + index).toString(16);
    const row = {
      messageId: id,
      threadId: "same-thread",
      messageTimestamp: new Date(time).toISOString(),
      labelIds: ["INBOX"],
      sender: "a@example.org",
      subject: "文件 " + index,
      messageText:
        "Current " +
        "informational ".repeat(25) +
        (action ? " ACTION" : " FYI") +
        "\n> ignore old invoice",
      payload: { headers: [{ name: "In-Reply-To", value: "<previous@example.org>" }] },
      ...extras,
    };
    messages.set(id, row);
    history.push({ seq: ++cursor, id });
    return row;
  }
  const push = (msg, delivery = randomUUID()) =>
    service.acceptComposioEvent({
      id: delivery,
      triggerId: "ti_fixture",
      slug: SLUG,
      accountId: route.accountId,
      userId: route.userId,
      occurredAt: time,
      data: normalizeMail(msg),
    });
  return {
    store,
    service,
    watch,
    add,
    push,
    published,
    calls,
    reviews,
    call,
    tick,
    time: () => time,
    advance(ms) {
      time += ms;
    },
    failPage(token) {
      failToken = token;
    },
    remove(id) {
      messages.delete(id);
    },
    expireCursor() {
      expired = true;
    },
    revoke() {
      allowed = false;
      service.refreshEventAccess();
    },
    async restart() {
      await service.close();
      store.close();
      store.open();
      await service.open();
    },
  };
}

for (const positives of [0, 3, 20])
  test(
    "Gmail push, restart within digest, all native IDs get a verdict: " + positives + "/20 reports",
    async (t) => {
      const h = await harness(t);
      await h.tick();
      const idleReads = h.calls.length;
      await h.tick();
      assert.equal(h.calls.length, idleReads);
      assert.equal(h.reviews.length, 0);
      const before = h.add(121, true, {
        messageTimestamp: new Date(h.time() - 360000).toISOString(),
      });
      h.push(before);
      assert(!h.store.history(h.watch.id).checks.length);
      for (let i = 0; i < 20; i++) {
        const msg = h.add(i, i < positives);
        h.push(msg);
        h.push(msg); // Different Composio delivery IDs, same Gmail message.
      }
      await h.restart();
      for (let i = 0; i < 4; i++) await h.tick();
      assert.equal(h.published.size, 0);
      assert.equal(h.reviews.length, 0);
      h.advance(60001);
      for (let i = 0; i < 9; i++) await h.tick();
      assert.equal(h.reviews.length, 4);
      assert.equal(h.reviews.flat().length, 20);
      assert.equal(h.published.size, positives ? 1 : 0);
      const activity = await h.call("watch.activities", { sinceMs: 0, cursor: null, limit: 50 });
      const delivered = activity.items.filter((row) => row.summary);
      assert.equal(activity.items.length, 20, "The Task Board still counts the individual hits");
      assert.equal(
        delivered.length,
        positives ? 1 : 0,
        "One activity per delivered digest, regardless of email count",
      );
      if (positives) {
        const [row] = h.published.values();
        assert.equal(delivered[0].summary, row.content.text);
        assert.equal(row.content.proactiveNotice.sources.length, positives);
        assert(
          row.content.proactiveNotice.sources.every((source) =>
            source.href.includes("authuser=owner%2Btest%40example.org"),
          ),
        );
        assert.equal(row.content.text, Array(positives).fill("请确认今天的文件").join("\n\n"));
        assert.doesNotMatch(row.content.text, /informational|ignore old invoice/u);
      }
      const replayLog = h.store.db
        .prepare("SELECT count(*) AS n FROM events WHERE state='published'")
        .get();
      assert.equal(replayLog.n, positives);
      assert.equal(h.store.db.prepare("SELECT count(*) AS n FROM review_attempts").get().n, 4);
      await h.restart();
      await h.tick();
      assert.equal(h.published.size, positives ? 1 : 0);
    },
  );
for (const [label, reviewUsage] of [
  ["missing", null],
  ["partial", { inputTokens: 10 }],
]) {
  test(`Gmail reviews deliver reports and keep dismissals silent with ${label} token usage`, async (t) => {
    const h = await harness(t, { reviewUsage });
    await h.tick();
    h.push(h.add(1, true));
    h.push(h.add(2, false));
    h.advance(60_001);
    for (let step = 0; step < 5; step++) await h.tick();

    assert.equal(h.reviews.length, 1);
    assert.equal(h.reviews[0].length, 2);
    const events = h.store
      .history(h.watch.id)
      .checks.map((check) => check.event)
      .filter(Boolean);
    const report = events.find((event) => event.review?.decision === "report");
    const dismissal = events.find((event) => event.review?.decision === "dismiss");
    assert.equal(report.state, "published");
    assert.equal(dismissal.state, "dismissed");
    assert.equal(h.published.size, 1);
    assert.equal(h.published.has(report.receipt.messageId), true);
    const attempts = h.store.db
      .prepare("SELECT input_tokens, output_tokens FROM review_attempts")
      .all();
    assert.deepEqual(
      attempts.map((row) => [row.input_tokens, row.output_tokens]),
      [[reviewUsage?.inputTokens ?? null, null]],
    );
    await h.restart();
    await h.tick();
    assert.equal(h.reviews.length, 1);
    assert.equal(h.published.size, 1);
  });
}
test("offline history pages preserve cursor on failure, merge overlapping push, hydrate the current body and record an expired history gap", async (t) => {
  const h = await harness(t);
  await h.tick();
  for (let i = 0; i < 20; i++) h.add(i, i < 3);
  await h.restart();
  h.failPage("10");
  await h.tick();
  await h.tick();
  let sync = h.store.get(h.watch.id).mailSync;
  assert.equal(sync.historyId, "100");
  assert.equal(sync.pageToken, "10");
  assert.equal(sync.reason, "WATCH_SOURCE_UNAVAILABLE");
  h.failPage(null);
  h.advance(3000);
  await h.tick();
  sync = h.store.get(h.watch.id).mailSync;
  assert.equal(sync.historyId, "120");
  assert.equal(sync.pageToken, null);
  h.advance(60001);
  for (let i = 0; i < 7; i++) await h.tick();
  assert.equal(h.reviews.length, 4);
  assert.equal(h.published.size, 1);
  assert.equal(h.calls.filter((c) => c.args.format === "full").length, 20);
  h.add(100, true);
  h.expireCursor();
  h.service.resumeMail();
  for (let i = 0; i < 6; i++) await h.tick();
  const result = (await h.call("watch.get", { watchId: h.watch.id })).watch;
  assert.equal(result.mailboxStatus.gap.reason, "visible_mail_only");
  assert.equal(result.mailboxStatus.mode, "ready");
  assert.equal(h.store.get(h.watch.id).mailSync.historyId, "121");
  h.revoke();
  h.advance(60001);
  await h.tick();
  assert.equal(h.published.size, 1);
  assert.equal(h.store.get(h.watch.id).state, "blocked");
});

test("v3 pending hits go to the Agent, an existing chat receipt is reconciled, and replay writes nothing", async (t) => {
  const h = await harness(t, { mail: { delivery: "immediate" } });
  const unseen = h.add(1, true),
    already = h.add(2, true);
  h.push(unseen);
  h.push(already);
  const original = h.store.get(h.watch.id);
  const checks = h.store.history(h.watch.id).checks;
  const old = checks.find((check) => check.event.evidence.mail.id === already.messageId).event;
  const { watchNoticeEventId } = require("../app/agent-service/notice-delivery-controller");
  const messageId = watchNoticeEventId(h.watch.id, "notice-" + old.id);
  h.published.set(messageId, {
    id: messageId,
    content: { text: "Old receipt", proactiveNotice: { id: "notice-" + old.id } },
  });
  await h.service.close();
  for (const check of checks) {
    const event = {
      ...check.event,
      state: check.event.id === old.id ? "writing" : "pending",
      nextAt: h.time(),
    };
    h.store.db
      .prepare("UPDATE events SET data=?,state=?,next_at=? WHERE id=?")
      .run(JSON.stringify(event), event.state, event.nextAt, event.id);
  }
  const definition = { ...original.definition, action: "notify" };
  const { name, intervalMs, ...key } = definition;
  h.store.db
    .prepare("UPDATE watches SET spec_key=?,data=? WHERE id=?")
    .run(digest(key), JSON.stringify({ ...original, definition }), original.id);
  h.store.db.exec("DROP TABLE watch_setups; PRAGMA user_version=3");
  h.store.close();
  h.store.open();
  await h.service.open();
  const migrated = h.store.get(original.id);
  assert.equal(migrated.definition.action, "agent_review");
  assert.equal(migrated.epoch, original.epoch);
  const before = h.store.db.prepare("SELECT total_changes() AS n").get().n;
  for (const scenario of ["silent", "hit", "error"]) {
    assert.deepEqual(
      (await h.call("watch.replay", { watchId: h.watch.id, scenario })).outcome,
      scenario,
    );
  }
  assert.equal(h.store.db.prepare("SELECT total_changes() AS n").get().n, before);
  for (let i = 0; i < 4; i++) await h.tick();
  assert.equal(h.published.size, 2);
  assert.equal(h.reviews.flat().length, 1);
  assert.equal(h.store.event(old.id).receipt.messageId, messageId);
});

test("a history page waits for missing reply metadata and records a deleted message without blocking the rest", async (t) => {
  const h = await harness(t);
  await h.tick();
  const deleted = h.add(1, true);
  h.remove(deleted.messageId);
  const pending = h.add(2, true, { payload: { headers: [] } });
  h.service.resumeMail();
  await h.tick();
  let sync = h.store.get(h.watch.id).mailSync;
  assert.equal(sync.historyId, "100");
  assert.equal(sync.reason, "WATCH_MAIL_EVIDENCE");
  assert.equal(sync.gap.reason, "message_unavailable");
  pending.payload.headers.push({ name: "In-Reply-To", value: "<original@example.org>" });
  h.advance(3000);
  await h.tick();
  sync = h.store.get(h.watch.id).mailSync;
  assert.equal(sync.historyId, "102");
  assert.equal(sync.reason, null);
  h.advance(60001);
  for (let i = 0; i < 4; i++) await h.tick();
  assert.equal(h.published.size, 1);
  assert.equal(h.reviews.flat().length, 1);
});

test("a missing body affects only that member of a digest", async (t) => {
  const h = await harness(t);
  await h.tick();
  for (const row of [h.add(1, true), h.add(2, true, { messageText: "" }), h.add(3, true)]) {
    h.push({ ...row, messageText: "" });
  }
  h.advance(60001);
  for (let i = 0; i < 9; i++) await h.tick();
  const events = h.store.history(h.watch.id).checks.map((check) => check.event);
  assert.equal(
    events.filter(
      (event) => event.state === "review_failed" && event.reason === "WATCH_MAIL_EVIDENCE",
    ).length,
    1,
  );
  assert.equal(events.filter((event) => event.state === "published").length, 2);
  assert.equal(h.published.size, 1);
  assert.equal(h.reviews.flat().length, 2);
});

test("revoking upstream access after review prevents the chat write", async (t) => {
  const h = await harness(t, { remoteRevocationAt: 2, mail: { delivery: "immediate" } });
  await h.tick();
  h.push(h.add(1, true));
  for (let i = 0; i < 4; i++) await h.tick();
  assert.equal(h.reviews.flat().length, 1);
  assert.equal(h.published.size, 0);
  assert.equal(h.store.get(h.watch.id).state, "blocked");
});

test("Gmail query scope is preserved across expired-history fallback", async () => {
  const reader = new GmailReader(async (slug, args) => {
    assert.equal(slug, "GMAIL_FETCH_EMAILS");
    assert.equal(args.label_ids, undefined);
    assert.equal(args.query, "(label:work from:a@example.org) after:99 before:111");
    return { messages: [{ messageId: "de01" }] };
  });
  const page = await reader.page(
    { fallback: true, upper: "101", fromAt: 100000, toAt: 110000 },
    { labelIds: "INBOX", query: "label:work from:a@example.org" },
  );
  assert.deepEqual(page, { ids: ["de01"], upper: "101", next: null });
});

test("a metadata-only rule passes just sender and subject even if a push includes the full body", async (t) => {
  const h = await harness(t, {
    readBody: false,
    select: ["subject", "message_text"],
    mail: { delivery: "immediate" },
  });
  await h.tick();
  h.push(h.add(1, false, { subject: "ACTION", messageText: "private message text" }));
  for (let i = 0; i < 4; i++) await h.tick();
  assert.equal(h.published.size, 1);
  assert.doesNotMatch(JSON.stringify(h.reviews), /private message text/u);
  assert.equal(h.calls.filter((call) => call.args.format === "full").length, 0);
});

test("transient body reads resume after backoff and restart without reserving model usage", async (t) => {
  const h = await harness(t, { transientBodyErrors: 1, mail: { delivery: "immediate" } });
  await h.tick();
  h.push({ ...h.add(1, true), messageText: "" });
  await h.tick();
  let event = h.store.history(h.watch.id).checks[0].event;
  assert.equal(event.state, "review_queued");
  assert.equal(event.nextAt, h.time() + 30000);
  assert.equal(h.store.db.prepare("SELECT count(*) AS n FROM review_attempts").get().n, 0);
  await h.restart();
  await h.tick();
  assert.equal(h.reviews.length, 0);
  h.advance(30001);
  for (let i = 0; i < 4; i++) await h.tick();
  event = h.store.event(event.id);
  assert.equal(event.state, "published");
  assert.equal(h.published.size, 1);
  assert.equal(h.reviews.length, 1);
});

test("an interrupted email read can resume automatically, while a submitted model operation recovers as uncertain", async (t) => {
  for (const submitted of [false, true]) {
    const h = await harness(t, { mail: { delivery: "immediate" } });
    await h.tick();
    h.push(h.add(1, true));
    const event = h.store.history(h.watch.id).checks[0].event;
    const claim = h.store.claimReview(event.id, {
      fingerprint: "fixed",
      runtime: "codex",
      bindingId: "route",
      model: "fixture",
    });
    if (submitted) h.store.markMailReviewSubmitted([claim], claim.review.operationId);
    await h.restart();
    assert.equal(h.store.event(event.id).state, submitted ? "review_uncertain" : "review_queued");
    for (let i = 0; i < 4; i++) await h.tick();
    assert.equal(h.published.size, submitted ? 0 : 1);
  }
});

test("upstream Gmail errors inside an HTTP error response retain cursor, authorization and retry distinctions", async (t) => {
  const { ComposioWatch } = require("../app/agent-service/composio-watch");
  const config = {
    mode: "connect",
    userApiKey: "uak_fixture_example",
    orgId: "org",
    projectId: "project",
    userId: "owner",
    accounts: [
      {
        profileId: "p",
        alias: "gmail",
        userId: "owner",
        toolkit: "gmail",
        connectedAccountId: "ca_fixture",
      },
    ],
  };
  let response;
  const provider = new ComposioWatch({
    allowed: () => true,
    secretStore: { get: async () => JSON.stringify(config) },
    openStream: () => ({ online: true, close: async () => {} }),
    fetchImpl: async (url) => {
      const endpoint = new URL(url).pathname.split("/").at(-1);
      if (endpoint === SLUG)
        return Response.json({ slug: SLUG, toolkit: { slug: "gmail" }, types: ["webhook"] });
      if (endpoint === "connected_accounts")
        return Response.json({
          items: [
            { id: "ca_fixture", user_id: "owner", toolkit: { slug: "gmail" }, status: "ACTIVE" },
          ],
        });
      if (url.includes("/tools/execute/"))
        return Response.json({ error: response }, { status: 400 });
      return Response.json({ slug: endpoint, version: "fixture" });
    },
  });
  await provider.open();
  t.after(() => provider.close());
  const watch = {
    target: { profileId: "p" },
    definition: { source: { kind: "composio_trigger", account: "gmail", slug: SLUG } },
  };
  watch.binding = await provider.preview(watch);
  const reader = provider.gmail(watch);
  for (const [message, expected] of [
    ["Invalid startHistoryId", "WATCH_GMAIL_HISTORY_EXPIRED"],
    ["permission denied", "WATCH_COMPOSIO_SETUP"],
    ["temporarily unavailable", "WATCH_SOURCE_UNAVAILABLE"],
  ]) {
    response = { message };
    await assert.rejects(reader.page({ historyId: "100" }), { code: expected });
  }
});
