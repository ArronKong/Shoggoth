"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHmac, randomBytes } = require("node:crypto");
const { FollowUpGmailSender } = require("../app/agent-service/follow-up-gmail-send");
const { createComposioSender, VERSION } = require("../app/agent-service/follow-up-composio");
const { FollowUpGmail } = require("../app/agent-service/follow-up-gmail");
const { GmailReader } = require("../app/agent-service/composio-gmail-watch");
const { digest } = require("../app/agent-service/condition-watch-protocol");
const { rewrite } = require("./fixtures/follow-up-send.cjs");

const email = "me@example.org",
  recipient = "vendor@example.org";
const reference = "<sent.123@example.org>",
  parent = "<first@example.org>";
const subject = "项目方案与明细 💬 / 项目进度核实 / 本周发货计划";
const body = "您好，请确认本周交付时间。\n\nTo: text-only@example.org\n<b>不是 HTML</b>\n谢谢！";
const scope = digest("project/account");
const binding = { accountId: "ca_test", userId: "me_test", scope, triggerId: "trigger_test" };
const actionId = "action-" + digest("approved");
const claimAction = async () => {};
const transportFailure = { code: "WATCH_SOURCE_UNAVAILABLE" };

function mime(raw) {
  return Buffer.from(raw, "base64url").toString("ascii");
}

async function fixture(options = {}) {
  const original = {
    id: "a1",
    threadId: "f1",
    labelIds: ["SENT"],
    internalDate: "1789000000123",
    payload: {
      headers: Object.entries({
        From: "Me <" + email + ">",
        To: "Vendor <" + recipient + ">",
        Subject: subject,
        "Message-ID": reference,
        References: parent,
        "In-Reply-To": parent,
        ...options.headers,
      }).map(([name, value]) => ({ name, value })),
    },
  };
  const profileId = "profile1",
    account = "work",
    proofKey = randomBytes(32);
  // Exercise the actual read-side envelope computation, never a hand-made digest.
  const reader = new GmailReader(async (slug) => {
    if (slug === "GMAIL_GET_PROFILE") return { emailAddress: email, historyId: "10" };
    if (slug === "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID") return original;
    if (slug === "GMAIL_FETCH_MESSAGE_BY_THREAD_ID") return { id: "f1", messages: [original] };
    assert.fail("Unexpected Gmail operation");
  });
  const source = new FollowUpGmail({
    composio: { preview: async () => binding, authorized: () => true, gmail: () => reader },
    now: () => Number(original.internalDate) + 1,
  });
  const { mail } = await source.bind({
    profileId,
    account,
    messageId: "a1",
    recipient,
    fromNow: true,
  });
  const input = { profileId, account, binding: { ...binding }, mail };
  const claim = {
    profileId,
    account,
    scope,
    accountId: binding.accountId,
    userId: binding.userId,
    email,
    version: "v1",
    grant: "grant-v1",
    readRaw: true,
    sendRaw: true,
    exactMessageId: true,
    noRetries: true,
  };
  const f = { claim, original, input, proofKey, attempts: [], queries: [], sent: [], reads: [] };
  const transport = {
    async authorize() {
      return { ...claim };
    },
    async get(request) {
      f.reads.push(request);
      if (request.format === "metadata") {
        f.onRead?.();
        return structuredClone(original);
      }
      assert.equal(request.format, "raw");
      return f.sent.find((row) => row.id === request.id);
    },
    async send(request) {
      f.attempts.push(request);
      if (f.before) throw Error("PRIVATE_TRANSPORT_DATA");
      const row = {
        id: "b" + f.attempts.length,
        threadId: request.threadId,
        raw: request.raw,
        labelIds: ["SENT"],
      };
      f.sent.push(row);
      if (f.after) throw Error("PRIVATE_TRANSPORT_DATA");
      return f.result ?? { id: row.id, threadId: row.threadId };
    },
    async findSent(request) {
      f.queries.push(request);
      const messages = f.sent
        .filter((row) => mime(row.raw).includes("\r\nMessage-ID: " + request.rfcMessageId + "\r\n"))
        .map(({ id, threadId }) => ({ id, threadId }));
      return f.page ?? { messages };
    },
  };
  f.sender = () => new FollowUpGmailSender({ transport, proofKey });
  f.adapter = f.sender();
  f.approve = async () => ({
    ...input,
    body,
    actionId,
    fingerprint: await f.adapter.capability(input),
  });
  f.verify = (proof, messageId = null, args = {}) =>
    f
      .sender()
      .verify({ ...input, actionId, proof, messageId, fingerprint: f.fingerprint, ...args });
  f.prepare = async () => {
    const approved = await f.approve();
    f.fingerprint = approved.fingerprint;
    return f.adapter.prepare(approved);
  };
  return f;
}

for (const acknowledged of [false, true])
  test(
    acknowledged
      ? "C04 a spent pilot can verify the acknowledged Gmail rewrite after reopening, but cannot send again"
      : "C04 a pinned candidate permits one matching envelope, rechecks the live watch and consumes before POST",
    async (t) => {
      const fs = require("node:fs"),
        path = require("node:path");
      const {
        loadAcceptance,
        PERMIT_FILE,
        routeDigest,
        envelopeDigest,
        sha,
      } = require("../app/agent-service/follow-up-acceptance");
      const stateDir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "sg-c04-"));
      t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
      const f = await fixture();
      const { account, profileId, mail } = f.input;
      const watch = {
        id: "watch-1",
        state: "enabled",
        target: { profileId },
        mailSync: { email },
        binding,
        definition: {
          source: { kind: "composio_trigger", slug: "GMAIL_NEW_GMAIL_MESSAGE", account },
        },
      };
      const route = { profileId, account, ...binding };
      const submittedAt = mail.sentAt + 10_000;
      let clock = submittedAt;
      const now = () => clock,
        store = { eventWatches: () => [watch] };
      const file = path.join(stateDir, PERMIT_FILE);
      const bytes = JSON.stringify({
        purpose: "C04",
        start: submittedAt - 10,
        expires: submittedAt + 100,
        secret: randomBytes(32).toString("hex"),
        watch: digest(watch.id),
        route: routeDigest(route),
        envelope: envelopeDigest(mail),
        email,
        recipient,
        original: mail.messageId,
      });
      fs.writeFileSync(file, bytes, { mode: 0o600 });
      const pin = sha(bytes);
      for (const key of [null, digest("other")])
        assert.equal(loadAcceptance({ stateDir, pin: key, now }), null);
      const load = () => loadAcceptance({ stateDir, pin, now });
      fs.chmodSync(file, 0o644);
      assert.equal(load(), null);
      fs.chmodSync(file, 0o600);
      const pilot = load().bind(store);
      const rule = {
        account,
        messageId: mail.messageId,
        recipient,
        ifNoReply: "draft_for_approval",
        onReply: "silent",
      };
      assert.equal(pilot.acceptance.matchesRule(profileId, rule, binding), true);
      assert.equal(
        pilot.acceptance.existingSubscription(profileId, account, binding).triggerId,
        binding.triggerId,
      );
      assert.throws(() => pilot.acceptance.existingSubscription("other", account, binding));
      for (const patch of [
        { recipient: email },
        { messageId: "a2" },
        { source: "native_gmail" },
        { onReply: "analyze" },
      ])
        assert.equal(
          pilot.acceptance.matchesRule(profileId, { ...rule, ...patch }, binding),
          false,
        );
      let submitted = 0,
        raw,
        threads = 0;
      const providerId = "<server.42+tag=ok@mail.gmail.com>";
      const lookups = [];
      const sender = () =>
        createComposioSender({
          ...load().bind(store),
          now,
          resolve: () => binding,
          request: async ({ body: request }) => {
            const url = new URL(request.endpoint);
            if (request.method === "POST") {
              submitted++;
              assert.equal(sender().canApprove(f.input), false);
              assert.equal(request.body.threadId, mail.threadId);
              raw = request.body.raw;
              if (acknowledged)
                return {
                  status: 200,
                  data: { id: "b1", threadId: mail.threadId, labelIds: ["SENT"] },
                };
              throw Error("simulated lost response");
            }
            if (url.pathname.endsWith("/profile"))
              return { status: 200, data: { emailAddress: email } };
            if (url.pathname.endsWith("/threads/f1")) {
              assert.equal(url.search, "?format=metadata");
              threads++;
              return { status: 200, data: { id: "f1", messages: [f.original] } };
            }
            if (url.pathname.endsWith("/messages/a1")) return { status: 200, data: f.original };
            if (url.pathname.endsWith("/messages")) {
              assert.equal(request.method, "GET");
              assert.equal(url.searchParams.get("labelIds"), "SENT");
              assert.equal(url.searchParams.get("maxResults"), "2");
              const q = url.searchParams.get("q");
              lookups.push(q);
              if (acknowledged && q !== "rfc822msgid:" + providerId)
                return { status: 200, data: { resultSizeEstimate: 0 } };
              return { status: 200, data: { messages: [{ id: "b1", threadId: mail.threadId }] } };
            }
            assert.ok(url.pathname.endsWith("/messages/b1"));
            assert.equal(url.search, "?format=raw");
            return {
              status: 200,
              data: {
                id: "b1",
                threadId: mail.threadId,
                labelIds: ["SENT"],
                raw: acknowledged ? rewrite(raw, providerId) : raw,
                internalDate: String(Math.floor(submittedAt / 1000) * 1000),
              },
            };
          },
        });
      const client = sender();
      const standard = new GmailReader(async (slug) => {
        assert.equal(slug, "GMAIL_GET_PROFILE");
        return { emailAddress: email, historyId: "10" };
      });
      const evidence = new FollowUpGmail({
        now: () => Number(f.original.internalDate) + 1,
        evidenceReader: client.evidenceReader,
        composio: { preview: async () => binding, authorized: () => true, gmail: () => standard },
      });
      assert.equal(
        (await evidence.bind({ profileId, ...rule, fromNow: true })).mail.envelope,
        mail.envelope,
      );
      assert.equal(threads, 1);
      f.original.threadId = "f2";
      await assert.rejects(evidence.bind({ profileId, ...rule, fromNow: true }));
      f.original.threadId = "f1";
      watch.state = "paused";
      await assert.rejects(evidence.bind({ profileId, ...rule, fromNow: true }));
      watch.state = "enabled";
      assert.equal(threads, 1);
      assert.equal(submitted, 0);
      assert.equal(client.canApprove(f.input), true);
      assert.equal(client.canApprove({ ...f.input, profileId: "foreign" }), false);
      assert.equal(client.canApprove({ ...f.input, account: "other" }), false);
      for (const change of [
        { email: recipient },
        { recipient: email },
        { threadId: "f2" },
        { messageId: "a2" },
        { subject: "changed" },
        { reference: "<another@example.org>" },
      ])
        await assert.rejects(client.capability({ ...f.input, mail: { ...mail, ...change } }));
      const fingerprint = await client.capability(f.input);
      const args = { ...f.input, actionId, fingerprint, body };
      const revoked = await client.prepare(args);
      await assert.rejects(
        revoked.submit(undefined, async () => {
          watch.state = "paused";
        }),
      );
      assert.equal(submitted, 0);
      watch.state = "enabled";
      const live = sender();
      const { submit, proof } = await live.prepare(args);
      const receipt = { ...args, proof, messageId: null };
      if (acknowledged) {
        assert.equal(
          await submit(
            undefined,
            async () => submittedAt,
            (messageId, ack) => {
              Object.assign(receipt, { messageId, ack, submittedAt });
            },
          ),
          "b1",
        );
        assert.ok(receipt.ack);
      } else await assert.rejects(submit(undefined, claimAction));
      assert.equal(submitted, 1);
      const reopened = sender();
      assert.equal(reopened.canApprove(f.input), false);
      await assert.rejects(reopened.prepare({ ...args, actionId: "action-" + digest("another") }));
      assert.equal((await reopened.verify(receipt)).messageId, "b1");
      const clientId = mime(raw).match(/\r\nMessage-ID: ([^\r\n]+)/u)[1];
      assert.deepEqual(
        lookups,
        [clientId, ...(acknowledged ? [providerId] : [])].map((id) => "rfc822msgid:" + id),
      );
      assert.equal(submitted, 1);
      fs.writeFileSync(file, bytes + " ");
      assert.equal(load(), null);
      await assert.rejects(reopened.verify(receipt));
      fs.writeFileSync(file, bytes);
      clock = submittedAt + 100;
      assert.equal(load(), null);
    },
  );

test("C05 the read-only proxy recovers original and legacy receipts without a send grant or a second write", async () => {
  const f = await fixture();
  const grant = { ...f.claim, version: VERSION, approvalPolicy: "desktop-only", expiresAt: 200 };
  let current = grant,
    raw;
  const calls = [];
  const options = {
    proofKey: f.proofKey,
    now: () => 100,
    resolve: () => binding,
    verifiedGrant: () => current,
    request: async ({ body }) => {
      calls.push(body);
      const url = new URL(body.endpoint);
      if (body.method === "POST") {
        raw = body.body.raw;
        throw Error("response lost");
      }
      let data;
      if (url.pathname.endsWith("/profile")) data = { emailAddress: email };
      else if (url.pathname.endsWith("/messages/a1")) data = f.original;
      else if (url.pathname.endsWith("/messages"))
        data = { messages: [{ id: "b1", threadId: "f1" }] };
      else if (url.pathname.endsWith("/messages/b1"))
        data = { id: "b1", threadId: "f1", labelIds: ["SENT"], raw };
      else assert.fail("unexpected operation");
      return { status: 200, data };
    },
  };
  const sender = createComposioSender(options);
  const fingerprint = await sender.capability(f.input);
  const { proof, submit } = await sender.prepare({ ...f.input, actionId, fingerprint, body });
  await assert.rejects(submit(undefined, claimAction), transportFailure);
  const before = calls.length;
  const reader = createComposioSender({ ...options, readOnly: true });
  assert.deepEqual(Object.keys(reader).sort(), ["receiptBinding", "verify"]);
  const input = { ...f.input, binding: null, actionId, fingerprint, messageId: null, proof };
  const readGrant = { ...grant, sendRaw: false };
  for (const patch of [
    { readRaw: false },
    { expiresAt: 1 },
    { grant: "other" },
    { userId: "other" },
    { scope: digest("other") },
    { accountId: "other" },
    { email: "other@example.org" },
    { version: "other" },
  ]) {
    current = { ...readGrant, ...patch };
    await assert.rejects(reader.verify(input));
    assert.equal(calls.length, before);
  }
  current = readGrant;
  await assert.rejects(
    createComposioSender({ ...options, readOnly: true, proofKey: randomBytes(32) }).verify(input),
  );
  assert.equal(calls.length, before);
  assert.deepEqual(reader.receiptBinding(input), {
    scope,
    accountId: binding.accountId,
    userId: binding.userId,
  });
  const expected = { messageId: "b1", threadId: "f1" };
  assert.deepEqual(await reader.verify(input), expected);
  const tag = createHmac("sha256", f.proofKey)
    .update(JSON.stringify(["receipt", fingerprint, actionId, proof.nonce, proof.content]))
    .digest("hex");
  const legacy = { ...input, proof: { ...proof, tag } };
  assert.deepEqual(await reader.verify(legacy), expected);
  current = { ...readGrant, grant: "replaced" };
  const start = calls.length;
  await assert.rejects(reader.verify(legacy));
  assert.ok(!calls.slice(start).some((call) => call.endpoint.includes("messages?")));
  assert.ok(calls.slice(before).every((call) => call.method === "GET" && call.body === undefined));
  assert.equal(calls.filter((call) => call.method === "POST").length, 1);
});

test("proxy requires explicit matching release evidence, fixed endpoints and a fresh grant at the write boundary", async () => {
  const f = await fixture();
  const grant = { ...f.claim, version: VERSION, approvalPolicy: "desktop-only", expiresAt: 200 };
  let current;
  const calls = [];
  const adapter = createComposioSender({
    proofKey: f.proofKey,
    now: () => 100,
    resolve: () => binding,
    verifiedGrant: () => current,
    request: async ({ body }) => {
      calls.push(body);
      if (body.method === "POST") throw Error("private transport failure");
      const url = new URL(body.endpoint);
      if (url.pathname.endsWith("/profile")) return { status: 200, data: { emailAddress: email } };
      if (url.pathname.endsWith("/messages/a1") && url.searchParams.get("format") === "metadata")
        return { status: 200, data: f.original };
      throw Error("unexpected path");
    },
  });
  for (const patch of [
    null,
    { expiresAt: 100 },
    { approvalPolicy: "additional-consent" },
    { scope: "other" },
    { version: "wrong" },
    { account: "other" },
    { profileId: "other" },
    { noRetries: false },
    { sendRaw: false },
  ]) {
    current = patch && { ...grant, ...patch };
    await assert.rejects(adapter.capability(f.input));
    assert.equal(calls.length, 0);
  }
  current = grant;
  const fingerprint = await adapter.capability(f.input);
  const prepare = () => adapter.prepare({ ...f.input, actionId, fingerprint, body });
  const ready = await prepare();
  await assert.rejects(
    ready.submit(undefined, async () => {
      current = null;
    }),
  );
  assert.equal(calls.filter((entry) => entry.method === "POST").length, 0);
  current = grant;
  const once = await adapter.prepare({
    ...f.input,
    actionId: "action-" + digest("other"),
    fingerprint,
    body,
  });
  await assert.rejects(once.submit(undefined, claimAction), transportFailure);
  await assert.rejects(once.submit(undefined, claimAction));
  assert.equal(calls.filter((entry) => entry.method === "POST").length, 1);
  assert.equal(
    calls.at(-1).endpoint,
    "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
  );
  assert.ok(
    calls.every(
      (request) =>
        request.connected_account_id === binding.accountId && request.user_id === binding.userId,
    ),
  );
});

test("raw reply fixes one verified To, exact Unicode subject, original parent and unchanged plain text", async () => {
  const f = await fixture();
  const { proof, submit } = await f.prepare();
  assert.equal(f.attempts.length, 0);
  assert.equal(f.fingerprint, await f.sender().capability(f.input));
  assert.deepEqual(Object.keys(proof).sort(), ["content", "nonce", "tag"]);
  assert.ok(Object.values(proof).every((value) => /^[a-f0-9]{64}$/u.test(value)));
  const id = await submit(undefined, claimAction);
  const [request] = f.attempts;
  assert.equal(id, "b1");
  assert.equal(request.version, f.claim.version);
  assert.equal(request.grant, f.claim.grant);
  assert.equal(request.profileId, f.claim.profileId);
  assert.equal(request.account, f.claim.account);
  assert.equal(request.binding.scope, scope);
  assert.equal(request.threadId, "f1");
  assert.equal(request.retries, 0);
  const raw = mime(request.raw);
  const [head, encoded] = raw.split("\r\n\r\n");
  assert.equal(Buffer.from(encoded, "base64").toString(), body);
  assert.ok(encoded.split("\r\n").every((line) => line.length <= 76));
  assert.equal(head.replaceAll("\r\n", "").includes("\n"), false);
  const headers = head.replaceAll("\r\n ", " ").split("\r\n");
  assert.deepEqual(
    headers.map((line) => line.split(":")[0]),
    [
      "Date",
      "From",
      "To",
      "Subject",
      "Message-ID",
      "In-Reply-To",
      "References",
      "MIME-Version",
      "Content-Type",
      "Content-Transfer-Encoding",
    ],
  );
  const get = (key) => headers.find((value) => value.startsWith(key + ": ")).slice(key.length + 2);
  assert.equal(get("From"), email);
  assert.equal(get("To"), recipient);
  assert.equal(get("In-Reply-To"), reference);
  assert.equal(get("References"), parent + " " + reference);
  assert.equal(get("Content-Type"), 'text/plain; charset="UTF-8"');
  assert.equal(get("Content-Transfer-Encoding"), "base64");
  const words = get("Subject").split(" ");
  assert.ok(words.length > 1);
  assert.equal(
    words
      .map((word) => {
        assert.ok(word.length <= 75);
        const match = word.match(/^=\?UTF-8\?B\?([a-zA-Z0-9+/=]+)\?=$/u);
        return Buffer.from(match[1], "base64").toString("utf8");
      })
      .join(""),
    subject,
  );
  const receipt = await f.verify(JSON.parse(JSON.stringify(proof)), id);
  assert.deepEqual(receipt, { messageId: id, threadId: "f1" });
  assert.equal(f.queries[0].rfcMessageId, get("Message-ID"));
  assert.equal(f.attempts.length, 1);
});

test("one durable action and duplicate closures cannot submit twice, even concurrently", async () => {
  const f = await fixture();
  const first = await f.prepare(),
    second = await f.prepare();
  const attempts = await Promise.allSettled([
    first.submit(undefined, claimAction),
    first.submit(undefined, claimAction),
    second.submit(undefined, claimAction),
  ]);
  assert.equal(attempts.filter((result) => result.status === "fulfilled").length, 1);
  assert.equal(f.attempts.length, 1);
  const next = await f.adapter.prepare({
    ...(await f.approve()),
    actionId: "another-independent-action",
  });
  await next.submit(undefined, claimAction);
  const ids = f.sent.map((row) => mime(row.raw).match(/Message-ID: ([^\r\n]+)/u)[1]);
  assert.notEqual(ids[0], ids[1]);
  assert.deepEqual(await f.verify(first.proof), { messageId: "b1", threadId: "f1" });
});

test("client timeout after acceptance recovers from persisted proof only, with no replay or private error data", async () => {
  const f = await fixture(),
    { proof, submit } = await f.prepare();
  f.after = true;
  await assert.rejects(
    submit(undefined, claimAction),
    (error) => error.code === transportFailure.code && !error.message.includes("PRIVATE"),
  );
  await assert.rejects(submit(undefined, claimAction));
  assert.deepEqual(await f.verify(proof), { messageId: "b1", threadId: "f1" });
  assert.equal(f.attempts.length, 1);
  assert.equal(f.sent.length, 1);
  const other = await fixture(),
    unsent = await other.prepare();
  other.before = true;
  await assert.rejects(unsent.submit(undefined, claimAction), transportFailure);
  await assert.rejects(unsent.submit(undefined, claimAction));
  await assert.rejects(other.verify(unsent.proof));
  assert.equal(other.attempts.length, 1);
  assert.equal(other.sent.length, 0);
});

test("missing or duplicate search results, pagination, wrong account, wrong provider ID and similar subjects cannot establish delivery", async () => {
  const f = await fixture(),
    { proof, submit } = await f.prepare();
  const id = await submit(undefined, claimAction),
    sent = f.sent[0];
  const similar = {
    ...sent,
    id: "c1",
    raw: Buffer.from(
      mime(sent.raw).replace(/Message-ID: .*\r\n/u, "Message-ID: <another@example.org>\r\n"),
    ).toString("base64url"),
  };
  f.sent = [similar];
  await assert.rejects(f.verify(proof));
  f.sent = [sent, { ...sent, id: "c1" }];
  await assert.rejects(f.verify(proof, id));
  f.sent = [sent];
  f.page = { messages: [{ id, threadId: sent.threadId }], nextPageToken: "more" };
  await assert.rejects(f.verify(proof));
  delete f.page;
  await assert.rejects(f.verify(proof, "c1"));
  f.claim.email = "other@example.org";
  await assert.rejects(f.verify(proof, id));
  assert.equal(f.attempts.length, 1);
});

test("readback requires exact raw bytes, same thread and SENT label", async () => {
  const f = await fixture(),
    { proof, submit } = await f.prepare();
  await submit(undefined, claimAction);
  const original = f.sent[0];
  for (const patch of [
    { threadId: "dead" },
    { labelIds: [] },
    { labelIds: ["SENT", "DRAFT"] },
    ...[
      ["To: ", "Cc: surprise@example.org\r\nTo: "],
      ["text/plain", "text/html"],
      [reference, "<other@example.org>"],
      ["me@example.org", "other@example.org"],
      [recipient, "other@example.org"],
      ["Subject:", "Subject: Re:"],
      ["\r\n\r\n", "\r\n\r\nQmFk"],
    ].map(([from, to]) => ({
      raw: Buffer.from(mime(original.raw).replace(from, to)).toString("base64url"),
    })),
  ]) {
    f.sent[0] = { ...original, ...patch };
    await assert.rejects(f.verify(proof));
  }
  assert.equal(f.attempts.length, 1);
});

test("proof binds the secret key, action, immutable envelope and MIME without disclosing text", async () => {
  const f = await fixture(),
    { proof, submit } = await f.prepare();
  await submit(undefined, claimAction);
  for (const key of Object.keys(proof))
    await assert.rejects(f.verify({ ...proof, [key]: "0".repeat(64) }));
  await assert.rejects(f.verify({ ...proof, body }));
  await assert.rejects(f.verify(proof, null, { actionId: "other" }));
  await assert.rejects(f.verify(proof, null, { fingerprint: digest("other") }));
  assert.equal(f.queries.length, 0);
  f.proofKey.fill(0);
  await assert.rejects(f.verify(proof));
  assert.equal(f.attempts.length, 1);
});

test("rejects an ambiguous original, malformed reference, changed or truncated subject, and non-SENT mail", async () => {
  for (const headers of [
    { Cc: "other@example.org" },
    { Bcc: "hidden@example.org" },
    { To: recipient + ", other@example.org" },
    { "Reply-To": "different@example.org" },
    { "Message-ID": "<invalid>" },
    { References: "<unrelated@example.org>" },
    { Subject: "长".repeat(181) },
    { Subject: "报价  原文" },
    { "Resent-To": "hidden@example.org" },
  ]) {
    const f = await fixture({ headers });
    await assert.rejects(f.adapter.capability(f.input));
    assert.equal(f.attempts.length, 0);
  }
  const f = await fixture();
  const ready = await f.prepare();
  f.original.labelIds = ["INBOX"];
  await assert.rejects(ready.submit(undefined, claimAction));
  assert.equal(f.attempts.length, 0);
});

test("credentials, profile, connection, permissions, version and original are rechecked before dispatch", async () => {
  for (const patch of [
    { profileId: "other" },
    { account: "other" },
    { userId: "other" },
    { scope: digest("other") },
    { accountId: "other" },
    { email: "other@example.org" },
    { version: "v2" },
    { grant: "other" },
    { readRaw: false },
    { sendRaw: false },
    { noRetries: false },
    { exactMessageId: false },
  ]) {
    const f = await fixture(),
      ready = await f.prepare();
    Object.assign(f.claim, patch);
    await assert.rejects(ready.submit(undefined, claimAction));
    assert.equal(f.attempts.length, 0);
  }
  const f = await fixture(),
    ready = await f.prepare();
  f.original.payload.headers.find((row) => row.name === "To").value = "other@example.org";
  await assert.rejects(ready.submit(undefined, claimAction));
  assert.equal(f.attempts.length, 0);
  const race = await fixture();
  race.onRead = () => {
    race.claim.version = "revoked";
  };
  await assert.rejects(race.adapter.capability(race.input));
});

test("unverified evidence, changed references, aborted requests and invalid bodies never reach the write boundary", async () => {
  const f = await fixture(),
    approval = await f.approve();
  for (const patch of [
    { pending: ["bb"] },
    { replyId: "bb" },
    { gap: "expired" },
    { progress: {} },
    { needsAnchor: true },
  ]) {
    await assert.rejects(f.adapter.prepare({ ...approval, mail: { ...approval.mail, ...patch } }));
  }
  for (const text of ["", "\u0000", "a".repeat(12_001)])
    await assert.rejects(f.adapter.prepare({ ...approval, body: text }));
  const ready = await f.adapter.prepare(approval);
  await assert.rejects(ready.submit(AbortSignal.abort(), claimAction), { code: "WATCH_CANCELED" });
  await assert.rejects(ready.submit(undefined, claimAction));
  f.original.payload.headers.find((row) => row.name === "References").value =
    "<root@example.org> " + parent;
  await assert.rejects(f.adapter.prepare(approval));
  assert.equal(f.attempts.length, 0);
});

test("the final read and durable claim are required, and any failure at that boundary prevents dispatch", async () => {
  const f = await fixture();
  const missing = await f.prepare();
  await assert.rejects(missing.submit(), { code: "WATCH_SOURCE_DENIED" });
  const stale = await f.prepare();
  const reads = f.reads.length;
  let calls = 0;
  await assert.rejects(
    stale.submit(undefined, async () => {
      assert.equal(f.reads.length, reads + 1);
      calls++;
      throw Object.assign(Error("Reply before claim"), { code: "APPROVAL_STALE" });
    }),
    { code: "APPROVAL_STALE" },
  );
  await assert.rejects(stale.submit(undefined, claimAction));
  assert.equal(calls, 1);
  const vetoed = await f.prepare();
  await assert.rejects(vetoed.submit(undefined, () => false));
  assert.equal(f.attempts.length, 0);
  const ok = await f.prepare();
  let readsAtClaim;
  await ok.submit(undefined, async () => {
    readsAtClaim = f.reads.length;
    assert.equal(f.attempts.length, 0);
  });
  assert.equal(f.reads.length, readsAtClaim);
  assert.equal(f.attempts.length, 1);
});

test("an invalid provider acknowledgement is uncertain and only a matching receipt resolves it", async () => {
  const f = await fixture();
  f.result = { id: "b1", threadId: "other" };
  const { submit, proof } = await f.prepare();
  await assert.rejects(submit(undefined, claimAction), { code: "WATCH_MAIL_EVIDENCE" });
  await assert.rejects(submit(undefined, claimAction));
  assert.deepEqual(await f.verify(proof), { messageId: "b1", threadId: "f1" });
  assert.equal(f.attempts.length, 1);
});

async function acknowledged() {
  const f = await fixture(),
    { proof, submit } = await f.prepare();
  const submittedAt = Number(f.original.internalDate) + 1_000;
  let ack;
  const id = await submit(
    undefined,
    () => submittedAt,
    (messageId, signed) => {
      assert.equal(messageId, "b1");
      ack = JSON.parse(JSON.stringify(signed));
    },
  );
  const sent = {
    ...f.sent[0],
    raw: rewrite(f.sent[0].raw),
    internalDate: String(submittedAt + 42),
  };
  f.sent = [sent];
  return {
    f,
    proof,
    ack,
    id,
    sent,
    submittedAt,
    check: (fields) => f.verify(proof, id, { ack, submittedAt, ...fields }),
  };
}

test("C04 a signed Gmail response survives a new reader and verifies a rewritten ID and refolded Unicode message", async () => {
  const { f, proof, ack, id, check } = await acknowledged();
  assert.deepEqual(Object.keys(ack).sort(), ["bodyMac", "tag"]);
  assert.ok(Object.values(ack).every((value) => /^[0-9a-f]{64}$/u.test(value)));
  await assert.rejects(f.verify(proof)); // response lost
  await assert.rejects(f.verify(proof, id)); // old unsigned ID
  assert.deepEqual(await check(), { messageId: id, threadId: "f1" });
  assert.equal(f.queries.at(-1).rfcMessageId, "<server.42+tag=ok@mail.gmail.com>");
  assert.equal(f.attempts.length, 1);
});

test("C04 a signed Gmail ID allows a whole-second send stamp only in the exact claim second", async () => {
  const { f, sent, submittedAt, check, id } = await acknowledged();
  const start = Math.floor(submittedAt / 1000) * 1000;
  assert.ok(start < submittedAt);
  f.sent = [{ ...sent, internalDate: String(start) }];
  assert.deepEqual(await check(), { messageId: id, threadId: "f1" });
  for (const stamp of [start - 1000, start - 1, start + 1, submittedAt - 1]) {
    f.sent = [{ ...sent, internalDate: String(stamp) }];
    await assert.rejects(check());
  }
  assert.equal(f.attempts.length, 1);
});

test("C04 altered signed response, claim time or action cannot select a raw message to read", async () => {
  const { f, ack, submittedAt, check } = await acknowledged();
  const other = await acknowledged();
  for (const patch of [
    { ack: { ...ack, bodyMac: digest(body) } },
    { ack: { ...ack, tag: digest("forgery") } },
    { ack: { ...ack, body } },
    { ack: other.ack },
    { actionId: "other" },
    { submittedAt: submittedAt - 1 },
    { messageId: "c1" },
    { messageId: null },
    { messageId: f.input.mail.messageId },
  ])
    await assert.rejects(check(patch));
  assert.equal(f.queries.length, 0);
  assert.equal(f.reads.filter((request) => request.format === "raw").length, 0);
  assert.equal(f.attempts.length, 1);
});

test("C04 even the acknowledged Gmail ID cannot validate changed content, ambiguous headers or missing evidence", async () => {
  const { f, sent, submittedAt, check } = await acknowledged();
  const raw = mime(sent.raw);
  const changes = [
    ["To: ", "Cc: guest@example.org\r\nTo: "],
    ["To: ", "Bcc: guest@example.org\r\nTo: "],
    ["To: ", "Resent-To: guest@example.org\r\nTo: "],
    ["To: ", "To: " + recipient + "\r\ntO: "],
    ["From: ", "Reply-To: other@example.org\r\nFrom: "],
    ["From: ", "Content-Disposition: attachment\r\nFrom: "],
    [email, "other@example.org"],
    [recipient, "other@example.org"],
    ["Subject:", "Subject: Re:"],
    [reference, "<other@example.org>"],
    [parent, "<other@example.org>"],
    ["text/plain", "text/html"],
    ["charset=utf-8", "charset=US-ASCII"],
    ["Encoding: base64", "Encoding: quoted-printable"],
    ["\r\nMessage-ID: ", "\r\nMessage-ID: <other@example.org>\r\nMessage-ID: "],
    ["<server.42+tag=ok@mail.gmail.com>", "<server:123@mail.gmail.com>"],
    ["X-Google-Original-Message-ID: ", "X-Google-Original-Message-ID: unrelated"],
    ["\r\n\r\n", "\r\n\r\n!"],
  ];
  for (const [from, to] of changes) {
    const changed = raw.replace(from, to);
    assert.ok(changed !== raw, "fixture must change the selected field");
    f.sent = [{ ...sent, raw: Buffer.from(changed).toString("base64url") }];
    await assert.rejects(check());
  }
  for (const changed of [body + "\n", body + " ", body.replaceAll("\n", "\r\n"), "unapproved"]) {
    f.sent = [
      {
        ...sent,
        raw: Buffer.from(
          raw.split("\r\n\r\n")[0] + "\r\n\r\n" + Buffer.from(changed).toString("base64"),
        ).toString("base64url"),
      },
    ];
    await assert.rejects(check());
  }
  for (const patch of [
    { threadId: "other" },
    { message_id: "c1" },
    { thread_id: "f2" },
    { internalDate: undefined },
    { internalDate: submittedAt - 1 },
    { labelIds: ["INBOX"] },
    { labelIds: ["SENT", "DRAFT"] },
    { labelIds: ["SENT", "TRASH"] },
    { labelIds: ["SENT", "SPAM"] },
    { raw: sent.raw + "!" },
  ]) {
    f.sent = [{ ...sent, ...patch }];
    await assert.rejects(check());
  }
  assert.equal(f.queries.length, 0);
  f.sent = [sent, { ...sent, id: "c1" }];
  await assert.rejects(check());
  f.sent = [sent, { ...sent, id: "c1", raw: f.attempts[0].raw }];
  await assert.rejects(check());
  f.sent = [sent];
  for (const page of [
    { messages: [] },
    { messages: [{ id: "c1", threadId: "f1" }] },
    { messages: [{ id: sent.id, threadId: "f1" }], nextPageToken: "more" },
  ]) {
    f.page = page;
    await assert.rejects(check());
  }
  assert.equal(f.attempts.length, 1);
});

test("C04 conflicting POST identifiers or labels never mint a signed response", async () => {
  for (const patch of [
    { id: "a1" },
    { id: "A1" },
    { id: "not-an-id" },
    { threadId: "f2" },
    { messageId: "c1" },
    { thread_id: "f2" },
    { labelIds: ["DRAFT"] },
    { labelIds: ["TRASH", "SENT"] },
  ]) {
    const f = await fixture(),
      { submit } = await f.prepare();
    f.result = { id: "b1", threadId: "f1", ...patch };
    await assert.rejects(
      submit(
        undefined,
        () => Date.now(),
        () => assert.fail("invalid POST was accepted"),
      ),
      { code: "WATCH_MAIL_EVIDENCE" },
    );
    assert.equal(f.attempts.length, 1);
  }
});

test("C04 read-only Composio recovery searches exact client and server IDs after reading only the signed Gmail ID", async () => {
  const f = await fixture();
  const grant = { ...f.claim, version: VERSION, approvalPolicy: "desktop-only", expiresAt: 200 };
  const submittedAt = Number(f.original.internalDate) + 1_000;
  const serverId = "<server+42=a@mail.gmail.com>";
  const calls = [];
  let raw, ack;
  const options = {
    proofKey: f.proofKey,
    now: () => 100,
    resolve: () => binding,
    verifiedGrant: () => grant,
    request: async ({ body: request }) => {
      calls.push(request);
      const url = new URL(request.endpoint);
      let data;
      if (request.method === "POST") {
        raw = rewrite(request.body.raw, serverId);
        data = { id: "b1", threadId: "f1", labelIds: ["SENT"] };
      } else if (url.pathname.endsWith("/profile")) data = { emailAddress: email };
      else if (url.pathname.endsWith("/messages/a1")) data = f.original;
      else if (url.pathname.endsWith("/messages/b1")) {
        assert.equal(url.search, "?format=raw");
        data = {
          id: "b1",
          threadId: "f1",
          labelIds: ["SENT"],
          raw,
          internalDate: String(submittedAt + 100),
        };
      } else if (url.pathname.endsWith("/messages")) {
        assert.equal(url.searchParams.get("labelIds"), "SENT");
        assert.equal(url.searchParams.get("maxResults"), "2");
        const query = url.searchParams.get("q");
        if (query === "rfc822msgid:" + serverId)
          data = { messages: [{ id: "b1", threadId: "f1" }], resultSizeEstimate: 1 };
        else {
          assert.match(query, /^rfc822msgid:<follow\.[0-9a-f]{48}@example\.org>$/u);
          data = { resultSizeEstimate: 0 };
        }
      } else assert.fail("unexpected path");
      return { status: 200, data };
    },
  };
  const client = createComposioSender(options);
  const fingerprint = await client.capability(f.input);
  const { proof, submit } = await client.prepare({ ...f.input, fingerprint, actionId, body });
  const messageId = await submit(
    undefined,
    () => submittedAt,
    (_id, signed) => {
      ack = signed;
    },
  );
  const reader = createComposioSender({ ...options, readOnly: true });
  grant.sendRaw = false;
  const before = calls.length;
  const input = {
    ...f.input,
    binding: null,
    proof,
    ack,
    actionId,
    fingerprint,
    messageId,
    submittedAt,
  };
  await assert.rejects(reader.verify({ ...input, messageId: "c1" }));
  assert.equal(calls.length, before);
  assert.deepEqual(await reader.verify(input), { messageId: "b1", threadId: "f1" });
  assert.equal(calls.filter((row) => row.method === "POST").length, 1);
  assert.ok(calls.slice(before).every((row) => row.method === "GET" && row.body === undefined));
  assert.equal(calls.slice(before).filter((row) => row.endpoint.includes("/messages?")).length, 2);
});
