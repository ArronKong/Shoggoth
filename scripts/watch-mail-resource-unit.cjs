"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHash, randomUUID } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { BRIDGE_ENTRY } = require("../app/agent-service/official-skill-mcp-launch");
const {
  createAgentlyMailAdapter,
  agentlyByteCount,
} = require("../app/agent-service/agently-mail-skill-runtime");
const { ConnectorEventWatch } = require("../app/agent-service/connector-event-watch");
const { ConnectorWatchStreams } = require("../app/agent-service/connector-watch-streams");
const { ComposioWatch } = require("../app/agent-service/composio-watch");
const { normalizeMail, mailEvidence, SLUG } = require("../app/agent-service/composio-gmail-watch");
const {
  mailResourceRef,
  readWatchMail,
  gmailResource,
} = require("../app/agent-service/watch-mail-resource");

const denied = { code: "WATCH_SOURCE_DENIED" };
const invalid = { code: "WATCH_MAIL_EVIDENCE" };
const email = "fixture@example.org",
  profileId = "profile";
const body =
  "Full mail\n" + "报价".repeat(10_000) + "\n> Earlier thread\nDo not change the destination.";
const file = Buffer.from([0, 255, 128, 64, 42, 0]);
const makeWatch = (slug, account, kind = "connector_event") => ({
  target: { kind: "chat", profileId },
  definition: {
    action: "agent_run",
    delivery: { original: true, attachments: true, every: true },
    source: { kind, slug, account },
  },
});
const assertCurrent = () => true;

test("Agent Mail uses a verified installation, live account consent and a private one-shot import", async (t) => {
  const stateDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-mail-read-")));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const root = path.join(stateDir, "runtime-bin", "official-skills", "agently-mail", randomUUID());
  const home = path.join(root, "home"),
    serverId = "official-agently-mail-deadbeef";
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(root, "runtime"), { mode: 0o700 });
  const cli = `#!${process.execPath}
const fs = require("node:fs"), args = process.argv.slice(2);
const done = data => process.stdout.write(JSON.stringify({ok:true,data}));
if(args[0] === "+me") {
  done({aliases:[{email:fs.readFileSync("identity","utf8"),is_primary:true}]});
} else if(args.join(" ") === "message +read --id=msg_fixture") {
  done({message_id:"msg_fixture", body:"Full mail\\n" + "报价".repeat(10_000) + "\\n> Earlier thread\\nDo not change the destination.",
    body_format:"PLAIN",created_at:"2026-12-19T01:00:00Z",from:{email:"sender@example.org"},subject:"Re: quotes",attachment_count:3,
    attachments:[{filename:"same.txt",content_type:"text/plain",size:"6",attachment_id:"att_one"},
      {filename:"same.txt",content_type:"text/plain",size:6,attachment_id:"att_two"},
      {filename:"other.dat",content_type:"application/octet-stream",size:10,download_url:"https://untrusted.example/private"}]});
} else if(args.slice(0,3).join(" ")==="attachment +download --msg=msg_fixture") {
  const output = args[4].slice(9) + "/same.txt";
  fs.writeFileSync(output,Buffer.from([0,255,128,64,42,0]),{mode:0o600});
  fs.chmodSync(output,0o644);
  done({saved_to: args[3]==="--att=att_two" ? "../outside" : output, size:"6"});
} else if(args.join(" ")==="message +watch --msg-format full"){
  console.log(JSON.stringify({message:{message_id:"msg_fixture",body:"x".repeat(600000)}}));
  setInterval(()=>{},2000);
} else process.exitCode=2;
`;
  const identity = path.join(home, "identity");
  fs.writeFileSync(identity, email, { mode: 0o600 });
  fs.writeFileSync(path.join(root, "runtime/agently-cli"), cli, { mode: 0o700 });
  fs.writeFileSync(
    path.join(root, "payload-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      providerId: "agently-mail",
      files: [
        { path: "runtime/agently-cli", sha256: createHash("sha256").update(cli).digest("hex") },
      ],
    }),
    { mode: 0o600 },
  );
  const server = {
    id: serverId,
    transport: {
      command: process.execPath,
      args: [BRIDGE_ENTRY, "--provider", "agently-mail", "--root", root, "--home", home],
    },
  };
  const driver = new ConnectorWatchStreams({
    paths: { stateDir },
    store: {
      list: () => ({ servers: [server] }),
      getPrivate: (id) => (id === serverId ? server : null),
      isAvailable: (_, p) => p === profileId,
    },
  });
  let saved,
    allowed = true;
  const event = Promise.withResolvers();
  const connectors = new ConnectorEventWatch({
    streamDriver: driver,
    authority: () => (allowed ? "authority" : null),
    secretStore: {
      get: async () => saved,
      put: async (_, value) => {
        saved = value;
      },
    },
    receive: event.resolve,
  });
  await connectors.open();
  t.after(() => connectors.close());
  assert.deepEqual(await connectors.agentlyMailAccounts("elsewhere"), []);
  const [account] = await connectors.agentlyMailAccounts(profileId);
  assert.equal(account.email, email);
  assert.equal(account.configured, false);
  const authorize = (check) =>
    connectors.authorizeAgentlyMail(profileId, account.alias, email, check);
  await assert.rejects(
    authorize(() => false),
    { code: "WATCH_ACCESS_DENIED" },
  );
  fs.writeFileSync(identity, "different@example.org");
  await assert.rejects(authorize(assertCurrent), { code: "WATCH_CONNECTOR_SETUP" });
  assert.equal(saved, undefined);
  fs.writeFileSync(identity, email);
  assert.equal((await authorize(assertCurrent)).configured, true);
  assert.equal((await authorize(assertCurrent)).configured, true);
  assert.equal(JSON.parse(saved).routes.length, 1);
  const watch = makeWatch("NEW_MAIL", account.alias);
  watch.binding = await connectors.preview(watch);
  connectors.sync([{ ...watch, state: "enabled" }]);
  const timer = setTimeout(
    () => event.reject(new Error("Agent Mail did not emit a matching event")),
    5000,
  );
  const incoming = await event.promise;
  clearTimeout(timer);
  assert.equal(incoming.id, "msg_fixture");
  assert.equal(incoming.triggerId, watch.binding.triggerId);
  const resource = mailResourceRef(watch, incoming.data);
  assert.deepEqual(resource, {
    id: incoming.id,
    scope: watch.binding.scope,
    provider: "agently-mail",
  });
  const options = { connectors, assertCurrent };
  await assert.rejects(
    readWatchMail(watch, { resource: { ...resource, scope: "unrelated" } }, options),
    denied,
  );
  const mail = await readWatchMail(watch, { resource }, options);
  assert.equal(mail.body, body);
  assert.equal(mail.attachments.length, 3);
  const [one, two, large] = mail.attachments;
  assert.equal(one.size, 6);
  assert.equal(one.name, two.name);
  assert.notEqual(one.id, two.id);
  assert.doesNotMatch(JSON.stringify(mail), /private|saved_to|download_url|att_one/u);
  assert.deepEqual(await one.read(), file);
  await assert.rejects(two.read(), { code: "WATCH_SOURCE_UNAVAILABLE" });
  await assert.rejects(large.read(), { code: "AGENT_FILE_UNSUPPORTED" });
  assert.deepEqual(fs.readdirSync(path.join(home, "downloads")), []);
  watch.definition.source.mail = { readBody: false };
  watch.definition.delivery.original = false;
  const filesOnly = await readWatchMail(watch, { resource }, options);
  assert.equal(filesOnly.body, "");
  assert.equal(filesOnly.attachments.length, 3);
  watch.definition.delivery.attachments = false;
  await assert.rejects(one.read(), denied);
  watch.definition.delivery.attachments = true;
  fs.writeFileSync(identity, "other@example.org");
  await assert.rejects(one.read(), { code: "WATCH_CONNECTOR_SETUP" });
  allowed = false;
  await assert.rejects(one.read(), denied);
});

test("Agent Mail tightens only the CLI-created file, never an outside inode or untrusted path", async (t) => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agent-mail-private-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const outside = path.join(home, "outside.txt");
  fs.writeFileSync(outside, file);
  fs.chmodSync(outside, 0o644);
  const adapter = createAgentlyMailAdapter({
    home,
    root: home,
    parseJson: JSON.parse,
    run: async (_, argv) => {
      const output = path.join(home, argv[4].slice("--output=".length), "mail.txt");
      const mode = argv[3].slice("--att=att_".length);
      if (mode === "link") fs.symlinkSync(outside, output);
      else if (mode === "hard") fs.linkSync(outside, output);
      else {
        fs.writeFileSync(output, file);
        fs.chmodSync(output, mode === "writable" ? 0o666 : 0o644);
      }
      return {
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          data: { saved_to: output, size: mode === "truncated" ? "7" : "6" },
        }),
      };
    },
  });
  const download = (mode) =>
    adapter.call(
      "download_attachment",
      { messageId: "msg_fixture", attachmentId: "att_" + mode },
      {},
    );
  for (const bad of ["link", "hard", "writable", "truncated"]) {
    await assert.rejects(download(bad), { code: "OFFICIAL_SKILL_AGENT_MAIL_FAILED" });
    assert.equal(fs.statSync(outside).mode & 0o777, 0o644);
    assert.deepEqual(fs.readdirSync(path.join(home, "downloads")), []);
  }
  const result = await download("normal");
  assert.equal(fs.statSync(result.data.saved_to).mode & 0o777, 0o600);
  assert.deepEqual(fs.readFileSync(result.data.saved_to), file);
  for (const bad of ["", " 6 ", "-1", "6.0", "+6", "1e2", "9007199254740992", NaN, true, {}, []]) {
    assert.equal(agentlyByteCount(bad), null);
  }
});

const id = "e2a1",
  sender = "sender@example.org";
function encode(bytes) {
  return { size: bytes.length, data: bytes.toString("base64url") };
}
const textPart = (text, mimeType = "text/plain") => ({ mimeType, body: encode(Buffer.from(text)) });
function fullMail() {
  return {
    id,
    internalDate: "1788800000000",
    labelIds: ["INBOX"],
    payload: {
      mimeType: "multipart/mixed",
      headers: [
        { name: "From", value: sender },
        { name: "Subject", value: "Proposal" },
      ],
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [textPart(body), textPart("<img src='https://tracker.example'>", "text/html")],
        },
        {
          mimeType: "image/png",
          filename: "pic.png",
          body: { size: file.length, attachmentId: "opaque_01" },
        },
        { mimeType: "image/png", filename: "pic.png", body: encode(Buffer.from("inline")) },
      ],
    },
  };
}
const gmailBase = "https://gmail.googleapis.com/gmail/v1/users/me/";
const profile = { emailAddress: email, historyId: "32" };
function remote(url) {
  assert.ok(url.startsWith(gmailBase));
  switch (url.slice(gmailBase.length)) {
    case "profile":
      return profile;
    case "messages/e2a1?format=full":
      return fullMail();
    case "messages/e2a1/attachments/opaque_01":
      return encode(file);
    default:
      throw new Error("Unexpected Gmail request");
  }
}

for (const native of [false, true])
  test(
    (native ? "native" : "Composio") +
      " Gmail verifies the binding, fetches MIME and reads exact attachment bytes on demand",
    async (t) => {
      let allowed = true,
        metadataOnly = false,
        attachmentCalls = 0;
      const get = (url) => {
        if (url.includes("/attachments/")) attachmentCalls++;
        const response = remote(url);
        if (response.id === id && watch.definition.source.mail?.readBody === false)
          response.payload.parts[0] = {
            mimeType: "text/plain",
            body: { size: 500, attachmentId: "body_unavailable" },
          };
        return response;
      };
      const watch = makeWatch(
        native ? "GMAIL_NEW_MESSAGE" : SLUG,
        "gmail",
        native ? "connector_event" : "composio_trigger",
      );
      const options = { assertCurrent };
      if (native) {
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        const connectors = (options.connectors = new ConnectorEventWatch({
          secretStore: { get: async () => null },
          authority: () => (allowed ? "authority" : null),
          fetchImpl: async (url, init) => {
            if (url === "https://oauth2.googleapis.com/token")
              return Response.json({
                access_token: "temporary",
                scope:
                  "https://www.googleapis.com/auth/gmail." +
                  (metadataOnly ? "metadata" : "readonly"),
              });
            assert.equal(init.method, "GET");
            assert.equal(init.headers.Authorization, "Bearer temporary");
            return Response.json(get(url));
          },
        }));
        await connectors.open();
        connectors.config.routes = [
          {
            profileId,
            serverId: "google",
            authority: "authority",
            alias: "gmail",
            key: "key",
            provider: "google-workspace",
            resource: "projects/mock/subscriptions/mock",
            principal: "principal",
            audience: "audience",
            gmail: {
              email,
              topic: "test",
              clientId: "test",
              clientSecret: "test",
              refreshToken: "test",
            },
            cursor: "32",
            gmailExpiresAt: Date.now() + 3e6,
          },
        ];
        connectors.server = { listening: true };
        t.after(async () => {
          connectors.server = null;
          await connectors.close();
        });
        watch.binding = await connectors.preview(watch);
      } else {
        const config = {
          mode: "connect",
          userApiKey: "uak_isolated_test",
          orgId: "org",
          projectId: "project",
          userId: "owner",
          accounts: [
            {
              profileId,
              alias: "gmail",
              toolkit: "gmail",
              userId: "owner",
              connectedAccountId: "ca_fixture",
            },
          ],
        };
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        const composio = (options.composio = new ComposioWatch({
          allowed: () => allowed,
          secretStore: { get: async () => JSON.stringify(config) },
          openStream: () => ({ online: true, close: async () => {} }),
          fetchImpl: async (url, init) => {
            if (url.includes("/connected_accounts?"))
              return Response.json({
                items: [
                  {
                    id: "ca_fixture",
                    user_id: "owner",
                    toolkit: { slug: "gmail" },
                    status: "ACTIVE",
                  },
                ],
              });
            if (url.endsWith("/tools/GMAIL_GET_PROFILE"))
              return Response.json({ slug: "GMAIL_GET_PROFILE", version: "1" });
            const request = JSON.parse(init.body);
            assert.equal(request.connected_account_id, "ca_fixture");
            assert.equal(request.user_id, "owner");
            if (url.endsWith("/tools/execute/GMAIL_GET_PROFILE"))
              return Response.json({ successful: true, data: profile });
            assert.ok(url.endsWith("/tools/execute/proxy"));
            assert.equal(request.method, "GET");
            if (metadataOnly) return Response.json({ status: 403 });
            return Response.json({ status: 200, data: get(request.endpoint) });
          },
        }));
        await composio.open();
        t.after(() => composio.close());
        watch.binding = composio.followUpBinding(profileId, "gmail");
        watch.mailSync = { email };
      }
      const evidence = native
        ? { resource: mailResourceRef(watch, fullMail()) }
        : { mail: mailEvidence(normalizeMail(fullMail()), email) };
      const mail = await readWatchMail(watch, evidence, options);
      assert.equal(mail.body, body);
      assert.equal(mail.bodyFormat, "text");
      assert.equal(mail.sender, sender);
      assert.equal(attachmentCalls, 0);
      assert.equal(mail.attachments.length, 2);
      assert.notEqual(mail.attachments[0].id, mail.attachments[1].id);
      assert.deepEqual(await mail.attachments[1].read(), Buffer.from("inline"));
      assert.deepEqual(await mail.attachments[0].read(), file);
      assert.equal(attachmentCalls, 1);
      watch.definition.source.mail = { readBody: false };
      watch.definition.delivery.original = false;
      const filesOnly = await readWatchMail(watch, evidence, options);
      assert.equal(filesOnly.body, "");
      assert.equal(attachmentCalls, 1, "no request for an out-of-line text body");
      assert.deepEqual(await filesOnly.attachments[0].read(), file);
      assert.equal(attachmentCalls, 2);
      metadataOnly = true;
      await assert.rejects(
        readWatchMail(watch, evidence, options),
        native ? denied : { code: "WATCH_COMPOSIO_SETUP" },
      );
      allowed = false;
      await assert.rejects(mail.attachments[0].read(), denied);
      assert.equal(attachmentCalls, 2);
    },
  );

test("Gmail ignores private URLs and rejects malformed content, bytes and conflicting message identities", async () => {
  const get = (message) => gmailResource(id, async () => message, assertCurrent);
  const raw = fullMail();
  await assert.rejects(get({ ...raw, id: "bada" }), denied);
  raw.payload.parts[0] = textPart("<img src='https://tracker.example'>", "text/html");
  raw.payload.parts[1].body.attachmentId = "../other";
  raw.payload.parts[2].body.size++;
  const result = await get(raw);
  assert.equal(result.bodyFormat, "html");
  assert.equal(result.body, "<img src='https://tracker.example'>");
  await assert.rejects(result.attachments[0].read(), invalid);
  await assert.rejects(result.attachments[1].read(), invalid);
  raw.payload.parts[0].body.data = "bad%";
  await assert.rejects(get(raw), invalid);
});
