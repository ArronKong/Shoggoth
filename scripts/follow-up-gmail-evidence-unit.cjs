"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createEvidenceReader } = require("../app/agent-service/follow-up-gmail-evidence");
const { FollowUpGmail } = require("../app/agent-service/follow-up-gmail");
const { GmailReader } = require("../app/agent-service/composio-gmail-watch");

const denied = { code: "WATCH_SOURCE_DENIED" },
  evidence = { code: "WATCH_MAIL_EVIDENCE" };
const originalId = "a",
  threadId = "abc",
  sent = 1_790_000_000_000;
const owner = "owner@example.org",
  recipient = "recipient@example.org";
const thread = "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
  history = "GMAIL_LIST_HISTORY";
const threadArgs = { user_id: "me", thread_id: threadId };
const historyArgs = {
  user_id: "me",
  start_history_id: "10",
  history_types: ["messageAdded", "messageDeleted"],
  max_results: 25,
};
const text = (s, mimeType = "text/plain") => ({
  mimeType,
  body: { data: Buffer.from(s).toString("base64url"), size: Buffer.byteLength(s) },
});
const multipart = (...parts) => ({ mimeType: "multipart/alternative", parts });

function message(id = originalId) {
  const self = id === originalId;
  const headers = {
    From: self ? owner : recipient,
    To: self ? recipient : owner,
    Subject: "Quote",
    "Message-ID": "<" + id + "@example.org>",
    ...(!self && { "In-Reply-To": "<a@example.org>" }),
  };
  return {
    id,
    threadId,
    historyId: self ? "10" : "11",
    internalDate: String(sent + (self ? 0 : 500)),
    labelIds: self ? ["SENT"] : [],
    payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) },
  };
}

function fixture() {
  const paths = [],
    calls = [],
    source = { mail: message(), page: { id: threadId, messages: [message()] }, upper: "10" };
  const reader = new GmailReader(async (slug, args) => {
    calls.push([slug, args]);
    if (slug === "GMAIL_GET_PROFILE") return { emailAddress: owner, historyId: source.upper };
    if (slug === history) return { historyId: source.upper, history: [] };
    assert.fail("unexpected tool");
  });
  const get = async (path) => {
    paths.push(path);
    if (path === "threads/abc?format=metadata") return source.page;
    if (["messages/a?format=metadata", "messages/a?format=full"].includes(path)) return source.mail;
    assert.fail("unexpected GET");
  };
  const options = { get, reader, originalId, threadId };
  return { source, paths, calls, options, api: createEvidenceReader(options) };
}

test("pins reads to one original and one metadata thread, delegates only profile and scanner history", async () => {
  const { api, paths, calls, options } = fixture();
  for (const bad of [
    { originalId: "../b" },
    { threadId: "abc?format=full" },
    { threadId: undefined },
  ])
    assert.throws(() => createEvidenceReader({ ...options, ...bad }), denied);
  for (const full of [true, false]) await assert.rejects(api.message("b", full), denied);
  await assert.rejects(api.message("a", "raw"), denied);
  for (const args of [
    { thread_id: "b" },
    { page_token: "p" },
    { format: "full" },
    { user_id: "someone" },
  ])
    await assert.rejects(api.execute(thread, { ...threadArgs, ...args }), denied);
  for (const args of [
    { max_results: 100 },
    { history_types: ["messageAdded"] },
    { label_id: "INBOX" },
    { start_history_id: "0" },
  ])
    await assert.rejects(api.execute(history, { ...historyArgs, ...args }), denied);
  for (const slug of [
    "GMAIL_FETCH_EMAILS",
    "GMAIL_SEND_EMAIL",
    "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
  ])
    await assert.rejects(api.execute(slug, threadArgs), denied);
  assert.deepEqual(paths, []);
  assert.deepEqual(calls, []);
  assert.deepEqual(await api.profile(), { email: owner, historyId: "10" });
  const args = { ...historyArgs, page_token: "next" };
  await api.execute(history, args);
  assert.deepEqual(calls, [
    ["GMAIL_GET_PROFILE", { user_id: "me" }],
    [history, args],
  ]);
  assert.equal((await api.message("a")).id, "a");
  assert.deepEqual((await api.execute(thread, threadArgs)).messages, [message()]);
  assert.deepEqual(paths, ["messages/a?format=metadata", "threads/abc?format=metadata"]);
});

test("rejects foreign, incomplete or paginated evidence without following other IDs", async () => {
  const { api, source, paths } = fixture();
  source.mail.id = "b";
  await assert.rejects(api.message("a"), evidence);
  source.mail = { ...message(), threadId: "d" };
  await assert.rejects(api.message("a", true), denied);
  source.page.id = "b";
  await assert.rejects(api.execute(thread, threadArgs), denied);
  source.page.id = threadId;
  source.page.messages.push({ id: "b" });
  await assert.rejects(api.execute(thread, threadArgs), evidence);
  source.page.messages[1] = { ...message("b"), threadId: "d" };
  await assert.rejects(api.execute(thread, threadArgs), denied);
  source.page.messages[1] = message("b");
  source.page.nextPageToken = "p";
  await assert.rejects(api.execute(thread, threadArgs), evidence);
  assert.deepEqual(paths.slice(2), Array(4).fill("threads/abc?format=metadata"));
});

test("uses only inline text, prefers plain, strips quotations and discards MIME payloads", async () => {
  const { api, source, paths } = fixture();
  source.mail.messageText = "provider fallback";
  Object.assign(
    source.mail.payload,
    multipart(
      text("<p>HTML</p>", "text/html"),
      { ...text("secret"), filename: "file.txt" },
      { ...text("secret"), headers: [{ name: "Content-Disposition", value: "attachment" }] },
      {
        ...text("secret"),
        headers: [{ name: "Content-Type", value: "text/plain; name=file.txt" }],
      },
      { mimeType: "text/plain", body: { attachmentId: "secret" } },
      { mimeType: "message/rfc822", parts: [text("secret")] },
      multipart(text("确认\nOn Monday wrote:\nsecret")),
    ),
  );
  const raw = await api.message(originalId, true);
  assert.equal(raw.mailBody, "确认");
  assert.deepEqual(raw.payload, message().payload);
  assert.ok(!JSON.stringify(raw).includes("secret"));
  assert.equal((await api.message(originalId)).mailBody, "");
  source.mail.payload.parts = [text("<b>hello</b>", "text/html")];
  assert.equal((await api.message(originalId, true)).mailBody, "hello");
  const padded = text("a");
  padded.body.data += "==";
  source.mail.payload.parts = [padded];
  assert.equal((await api.message(originalId, true)).mailBody, "a");
  assert.equal(paths.length, 4);
});

test("fails closed on invalid or oversized MIME data without using snippets or attachments", async () => {
  const { api, source } = fixture();
  source.mail.snippet = source.mail.messageText = "unverified";
  let nested = text("deep");
  for (let i = 0; i < 9; ++i) nested = multipart(nested);
  for (const item of [
    nested,
    multipart(...Array(64).fill(text("s"))),
    text("x".repeat(96_001)),
    multipart(text("x".repeat(48_001)), text("y".repeat(48_000))),
    { ...text("a"), filename: "a.txt" },
    { mimeType: "text/plain", body: { data: "YQ", size: 2 } },
    ...["YQ=", "YQ!", "Y", "YR", "_w", ""].map((data) => ({
      mimeType: "text/plain",
      body: { data },
    })),
  ]) {
    source.mail.payload = { ...message().payload, ...item };
    await assert.rejects(api.message(originalId, true), evidence);
  }
});

test("shared scanner still verifies the original, detects direct replies and disallows reply bodies", async () => {
  const { options, source, paths } = fixture();
  const gmail = new FollowUpGmail({
    now: () => sent + 1000,
    evidenceReader: ({ reader }) => createEvidenceReader({ ...options, reader }),
    composio: {
      preview: async () => ({ scope: "test" }),
      authorized: () => true,
      gmail: () => options.reader,
      verifyGmailAccess: () => options.reader.profile(),
    },
  });
  const input = {
    profileId: "p",
    account: "mail",
    messageId: originalId,
    recipient,
    fromNow: true,
  };
  const bound = await gmail.bind(input);
  Object.assign(source.mail.payload, text("original"));
  assert.equal(await gmail.readContent({ ...input, ...bound }), "original");
  source.mail.payload.headers.find((row) => row.name === "Subject").value = "changed";
  await assert.rejects(gmail.readContent({ ...input, ...bound }), denied);
  source.page.messages.push(message("b"));
  source.upper = "11";
  const result = await gmail.check({ ...input, ...bound, deadlineAt: sent + 10_000 });
  assert.equal(result.status, "replied");
  assert.equal(result.reply.messageId, "b");
  await assert.rejects(
    gmail.readContent({ ...input, ...bound, mail: result.mail, messageId: "b" }),
    denied,
  );
  assert.ok(!paths.some((path) => path.startsWith("messages/b")));
});

test("A/B supplemental metadata cannot select a new ID, thread, tool, search, history filter or body", async () => {
  const { createMetadataReader } = require("../app/agent-service/follow-up-gmail-evidence");
  const unexpected = [];
  const reader = { execute: (...args) => unexpected.push(args) };
  const get = (...args) => unexpected.push(args);
  const unbound = createMetadataReader({ reader, get, originalId });
  await assert.rejects(unbound.message(originalId, true), denied);
  await assert.rejects(unbound.execute(thread, threadArgs), denied);
  const bound = createMetadataReader({
    reader,
    get,
    originalId,
    mail: { messageId: originalId, threadId },
  });
  for (const full of [false, true]) await assert.rejects(bound.message("d", full), denied);
  await assert.rejects(bound.execute(thread, { ...threadArgs, thread_id: "d" }), denied);
  await assert.rejects(bound.execute(thread, { ...threadArgs, format: "full" }), denied);
  await assert.rejects(
    bound.execute("GMAIL_LIST_HISTORY", { user_id: "me", query: "any" }),
    denied,
  );
  await assert.rejects(bound.execute("GMAIL_FETCH_EMAILS", { user_id: "me" }), denied);
  await assert.rejects(
    bound.execute("GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID", { user_id: "me", message_id: "a" }),
    denied,
  );
  assert.deepEqual(unexpected, []);
});
