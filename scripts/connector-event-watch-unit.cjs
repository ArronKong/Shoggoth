"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { once } = require("node:events");
const { WebSocketServer } = require("ws");
const { decodeWebhook } = require("../app/agent-service/connector-webhook");
const { webhookProviders } = require("../app/agent-service/connector-watch-providers");
const { openWatchSocket } = require("../app/agent-service/connector-watch-websocket");
const { NativeMcpClientManager } = require("../app/agent-service/native-mcp-client-manager");
const {
  ensureGitHubHook,
  registerGitHubWatch,
} = require("../app/agent-service/github-watch-registration");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");

const now = 1788800000000,
  secret = "fixture-signature-key",
  sec = String(now / 1000);
const payload = { name: "fixture", webhookTimestamp: now, meta: { klaviyo_webhook_id: "example" } };
const mac = (body, encoding = "hex", algo = "sha256", key = secret) =>
  crypto.createHmac(algo, key).update(body).digest(encoding);
const input = (body, headers = {}) => ({
  raw: Buffer.from(typeof body === "string" ? body : JSON.stringify(body)),
  headers,
  method: "POST",
  query: new URLSearchParams(),
});
const decode = (provider, request, extra = {}, opts = {}) =>
  decodeWebhook({ provider, secret, ...extra }, request, now, opts);
const covered = new Set();
function contract(provider, fn) {
  covered.add(provider);
  test(provider + " event contract", fn);
}

for (const provider of [
  "parallel",
  "granola",
  "black-forest-labs",
  "linear",
  "stripe",
  "calendly",
  "tailscale",
  "clickup",
  "todoist",
  "attio",
  "sentry",
  "vercel",
  "quickbooks",
  "intercom",
  "atlassian",
  "uber",
  "huggingface",
  "cloudflare",
  "supabase",
  "posthog",
  "amplitude",
  "n8n",
  "zapier",
  "box",
  "zoom",
  "webflow",
  "klaviyo",
  "pocket",
  "notion",
  "asana",
  "airtable",
  "healthex",
  "netlify",
]) {
  contract(provider, async () => {
    const { auth, header } = webhookProviders[provider],
      req = input(payload),
      h = req.headers,
      body = req.raw.toString();
    let key = secret;
    if (
      ["hex", "linear", "base64", "sha1", "sha1-prefixed", "sha256-prefixed", "jira"].includes(auth)
    ) {
      h[header] =
        (auth === "sha1-prefixed"
          ? "sha1="
          : ["jira", "sha256-prefixed"].includes(auth)
            ? "sha256="
            : "") +
        mac(
          body,
          auth === "base64" ? "base64" : "hex",
          auth.startsWith("sha1") ? "sha1" : "sha256",
        );
    } else if (auth === "timestamp") h[header] = "t=" + sec + ",v1=" + mac(sec + "." + body);
    else if (auth === "header") h[header] = key;
    else if (auth === "bearer") h.authorization = "Bearer " + key;
    else if (auth === "notion") h[header] = "sha256=" + mac(body);
    else if (auth === "asana") h["x-hook-signature"] = mac(body);
    else if (auth === "airtable") {
      key = Buffer.from(key).toString("base64");
      h["x-airtable-content-mac"] = "hmac-sha256=" + mac(body);
    } else if (auth === "box") {
      const t = new Date(now).toISOString();
      h["box-delivery-timestamp"] = t;
      h["box-signature-secondary"] = mac(body + t, "base64");
    } else if (auth === "zoom") {
      h["x-zm-request-timestamp"] = sec;
      h["x-zm-signature"] = "v0=" + mac("v0:" + sec + ":" + body);
    } else if (auth === "webflow") {
      h["x-webflow-timestamp"] = String(now);
      h["x-webflow-signature"] = mac(now + ":" + body);
    } else if (auth === "klaviyo") {
      h["klaviyo-timestamp"] = sec;
      h["klaviyo-signature"] = mac(body + sec);
      h["klaviyo-webhook-id"] = "example";
    } else if (auth === "pocket") {
      h["x-heypocket-timestamp"] = String(now);
      h["x-heypocket-signature"] = mac(now + "." + body);
    } else if (auth === "standard") {
      key = "whsec_" + Buffer.from(key).toString("base64");
      Object.assign(h, {
        "webhook-id": "evt_123",
        "webhook-timestamp": sec,
        "webhook-signature": "v1," + mac("evt_123." + sec + "." + body, "base64"),
      });
    } else if (auth === "netlify") {
      const part = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
      const signing =
        part({ alg: "HS256" }) +
        "." +
        part({ iss: "netlify", sha256: crypto.createHash("sha256").update(body).digest("hex") });
      h["x-webhook-signature"] = signing + "." + mac(signing, "base64url");
    } else assert.fail("missing wire fixture");
    const opts = { secret: key };
    if (provider === "asana") {
      const req = input({ events: [payload] });
      req.headers["x-hook-signature"] = mac(req.raw);
      assert.equal((await decode(provider, req)).events.length, 1);
    } else assert.equal((await decode(provider, req, opts)).events[0].data.name, payload.name);
    await assert.rejects(decode(provider, { ...req, headers: {} }, opts), { status: 401 });
  });
}

contract("github", async () => {
  const extra = { resource: "34", events: ["ISSUES"] };
  const req = input({ repository: { id: 34 }, action: "opened", issue: { title: "review" } });
  req.headers = {
    "x-github-delivery": "delivery",
    "x-github-event": "issues",
    "x-hub-signature-256": "sha256=" + mac(req.raw),
  };
  const event = (await decode("github", req, extra)).events[0];
  req.headers["x-github-delivery"] = "redelivery";
  assert.deepEqual((await decode("github", req, extra)).events[0], event);
  await assert.rejects(decode("github", req, { ...extra, resource: "35" }), { status: 401 });
});
for (const provider of ["outlook-mail", "outlook-calendar"])
  contract(provider, async () => {
    const row = { resource: "sub-1" };
    assert.equal(
      (
        await decode(
          provider,
          { ...input(""), query: new URLSearchParams({ validationToken: "test+literal" }) },
          row,
        )
      ).body,
      "test+literal",
    );
    const good = {
      subscriptionId: "sub-1",
      id: "mail-1",
      clientState: secret,
      changeType: "created",
    };
    const { events } = await decode(provider, input({ value: [good] }), row);
    assert.equal(events[0].data.clientState, undefined);
    await assert.rejects(
      decode(provider, input({ value: [good, { ...good, subscriptionId: "sub-2" }] }), row),
      { status: 401 },
    );
  });
contract("google-workspace", async () => {
  const h = {
    "x-goog-channel-id": "mine",
    "x-goog-channel-token": secret,
    "x-goog-resource-id": "resource",
    "x-goog-message-number": "10",
    "x-goog-resource-state": "sync",
  };
  assert.equal(
    (await decode("google-workspace", input("", h), { resource: "mine" })).events,
    undefined,
  );
  h["x-goog-resource-state"] = "update";
  assert.equal(
    (await decode("google-workspace", input("", h), { resource: "mine" })).events[0].id,
    "resource.10",
  );
  await assert.rejects(decode("google-workspace", input("", h), { resource: "other" }), {
    status: 401,
  });
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const principal = "pubsub@example.iam.gserviceaccount.com",
    audience = "https://example.org/push",
    resource = "projects/p/subscriptions/s";
  const claimed = {
    iss: "https://accounts.google.com",
    sub: "1",
    aud: audience,
    email: principal,
    email_verified: true,
    iat: now / 1000,
    exp: now / 1000 + 3600,
  };
  const p = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signed = p({ alg: "RS256", kid: "key" }) + "." + p(claimed);
  const req = input(
    {
      subscription: resource,
      message: {
        messageId: "22",
        data: Buffer.from(JSON.stringify({ historyId: "17" })).toString("base64"),
      },
    },
    {
      authorization:
        "Bearer " +
        signed +
        "." +
        crypto.sign("sha256", Buffer.from(signed), privateKey).toString("base64url"),
    },
  );
  const fetchImpl = async (url) => {
    assert.equal(url, "https://www.googleapis.com/oauth2/v3/certs");
    return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "key" }] });
  };
  assert.equal(
    (await decode("google-workspace", req, { principal, audience, resource }, { fetchImpl }))
      .events[0].data.historyId,
    "17",
  );
  await assert.rejects(
    decode("google-workspace", req, { principal, audience: "other", resource }, { fetchImpl }),
    { status: 401 },
  );
});
contract("figma", async () => {
  assert.deepEqual(
    (await decode("figma", input({ passcode: secret, event_type: "COMMENT" }))).events[0].data,
    { event_type: "COMMENT" },
  );
  await assert.rejects(decode("figma", input({ event_type: "PING" })), { status: 401 });
});
contract("readwise", async () => {
  assert.deepEqual(
    (await decode("readwise", input({ secret, text: "highlight" }))).events[0].data,
    { text: "highlight" },
  );
  await assert.rejects(decode("readwise", input({})), { status: 401 });
});
contract("dropbox", async () => {
  assert.equal(
    (
      await decode("dropbox", {
        ...input(""),
        method: "GET",
        query: new URLSearchParams({ challenge: "challenge_123" }),
      })
    ).body,
    "challenge_123",
  );
  const req = input({ list_folder: { accounts: ["other", "owner"] } });
  req.headers["x-dropbox-signature"] = mac(req.raw);
  assert.deepEqual(
    (await decode("dropbox", req, { matchField: "account", resource: "owner" })).events.map(
      (e) => e.data.account,
    ),
    ["owner"],
  );
});
contract("monday", async () => {
  assert.deepEqual(JSON.parse((await decode("monday", input({ challenge: "check" }))).body), {
    challenge: "check",
  });
  assert.equal(
    (
      await decode("monday", input({ event: { boardId: 11 } }), {
        resource: "12",
        matchField: "event.boardId",
      })
    ).events.length,
    0,
  );
});
for (const [provider, req, resource] of [
  ["flightaware", input({ alert_id: 17 }), "17"],
  ["strava", input({ owner_id: 17, aspect_type: "create", subscription_id: 12 }), "17"],
  ["withings", input("userid=17&appli=1"), "17"],
  [
    "evernote",
    {
      ...input(""),
      method: "GET",
      query: new URLSearchParams({ userId: "17", reason: "update", notebookGuid: "notebook1" }),
    },
    "17",
  ],
])
  contract(provider, async () => {
    assert.equal((await decode(provider, req, { resource })).events.length, 1);
    await assert.rejects(decode(provider, req, { resource: "18" }), { status: 401 });
  });
contract("highlevel", async () => {
  await assert.rejects(
    decode(
      "highlevel",
      input({ locationId: "loc" }, { "x-ghl-signature": Buffer.alloc(64).toString("base64") }),
      { resource: "loc" },
    ),
    { status: 401 },
  );
});
contract("fal-ai", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519");
  const req = input({ request_id: "job", status: "OK" });
  const msg = ["job", "user", sec, crypto.createHash("sha256").update(req.raw).digest("hex")].join(
    "\n",
  );
  req.headers = {
    "x-fal-webhook-request-id": "job",
    "x-fal-webhook-user-id": "user",
    "x-fal-webhook-timestamp": sec,
    "x-fal-webhook-signature": crypto.sign(null, Buffer.from(msg), privateKey).toString("hex"),
  };
  const fetchImpl = async () => Response.json({ keys: [publicKey.export({ format: "jwk" })] });
  assert.equal((await decode("fal-ai", req, { resource: "user" }, { fetchImpl })).events.length, 1);
  await assert.rejects(decode("fal-ai", req, { resource: "other" }, { fetchImpl }), {
    status: 401,
  });
});
contract("plaid", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const req = input({ item_id: "i1", webhook_type: "TRANSACTIONS" }),
    part = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
  const msg =
    part({ alg: "ES256", kid: "k2" }) +
    "." +
    part({
      iat: now / 1000,
      request_body_sha256: crypto.createHash("sha256").update(req.raw).digest("hex"),
    });
  req.headers["plaid-verification"] =
    msg +
    "." +
    crypto
      .sign("sha256", Buffer.from(msg), { key: privateKey, dsaEncoding: "ieee-p1363" })
      .toString("base64url");
  const opts = {
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://production.plaid.com/webhook_verification_key/get");
      assert.equal(JSON.parse(init.body).key_id, "k2");
      return Response.json({
        key: { ...publicKey.export({ format: "jwk" }), kid: "k2", expired_at: null },
      });
    },
  };
  assert.equal(
    (await decode("plaid", req, { resource: "i1", principal: "client" }, opts)).events.length,
    1,
  );
  await assert.rejects(decode("plaid", req, { resource: "i2" }, opts), { status: 401 });
});

test("owner registration reuses only matching GitHub hooks; connector OAuth only goes to api.github.com", async () => {
  const url = "https://events.example.org/webhooks/connector/" + "a".repeat(64),
    calls = [];
  const hook = { id: 7, active: true, events: ["push"], config: { url, content_type: "json" } };
  const api = async (path, body) => {
    calls.push([path, body]);
    return body ? hook : [];
  };
  assert.deepEqual(await ensureGitHubHook(api, "owner/repo", url, ["push"], secret), {
    id: 7,
    created: true,
  });
  assert.equal(calls[1][1].config.secret, secret);
  assert.deepEqual(
    await ensureGitHubHook(async () => [hook], "owner/repo", url, ["push"], secret),
    { id: 7, created: false },
  );
  await assert.rejects(ensureGitHubHook(async () => [hook], "owner/repo", url, ["issues"], secret));
  const store = {
    get: () => ({ transport: { kind: "remote", url: "https://api.githubcopilot.com/mcp/" } }),
    isAvailable: () => true,
  };
  const row = {
    profileId: "p",
    serverId: "s",
    provider: "github",
    alias: "repo",
    resource: "123",
    authority: "auth",
    events: ["PUSH"],
    key: "a".repeat(64),
    secret,
  };
  const opts = {
    store,
    oauth: { authorization: async () => ({ Authorization: "Bearer test" }) },
    receiver: { config: { routes: [row] }, authority: () => "auth" },
    fetchImpl: async (target, init) => {
      if (target === url) {
        assert.equal(init.headers.Authorization, undefined);
        return new Response(null, {
          status: 204,
          headers: {
            "x-shoggoth-watch-proof": mac(
              init.headers["x-shoggoth-probe"],
              "hex",
              "sha256",
              row.key,
            ),
          },
        });
      }
      assert.equal(new URL(target).origin, "https://api.github.com");
      assert.equal(init.headers.Authorization, "Bearer test");
      return Response.json(
        target.includes("/hooks") ? [hook] : { id: 123, full_name: "owner/repo" },
      );
    },
  };
  assert.deepEqual(
    await registerGitHubWatch(
      {
        profileId: "p",
        serverId: "s",
        repo: "owner/repo",
        alias: "repo",
        origin: "https://events.example.org",
      },
      opts,
    ),
    { id: 7, created: false },
  );
  const registeredFetch = opts.fetchImpl;
  opts.fetchImpl = async (target, init) => {
    if (target.includes("/hooks?")) {
      opts.receiver.config.routes = [];
      return Response.json([]);
    }
    if (target !== url)
      assert.notEqual(init.method, "POST", "a revoked route cannot create a repository hook");
    return registeredFetch(target, init);
  };
  await assert.rejects(
    registerGitHubWatch(
      {
        profileId: "p",
        serverId: "s",
        repo: "owner/repo",
        alias: "repo",
        origin: "https://events.example.org",
      },
      opts,
    ),
    { code: "WATCH_CONNECTOR_SETUP" },
  );
});
test("Home Assistant opens one state subscription and ignores other entities", async (t) => {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await once(wss, "listening");
  t.after(() => wss.close());
  const ac = new AbortController(),
    data = [];
  wss.on("connection", (client) => {
    client.send(JSON.stringify({ type: "auth_required" }));
    client.on("message", (raw) => {
      const req = JSON.parse(raw);
      if (req.type === "auth") {
        assert.equal(req.access_token, secret);
        client.send('{"type":"auth_ok"}');
        return;
      }
      assert.deepEqual(req, { id: 1, type: "subscribe_events", event_type: "state_changed" });
      client.send('{"id":1,"type":"result","success":true}');
      for (const entity_id of ["light.other", "light.mine"])
        client.send(
          JSON.stringify({
            id: 1,
            type: "event",
            event: {
              event_type: "state_changed",
              context: { id: "ctx" },
              time_fired: "now",
              data: { entity_id },
            },
          }),
        );
    });
  });
  await openWatchSocket(
    { provider: "home-assistant", secret, resource: "light.mine" },
    { transport: { url: "http://127.0.0.1:" + wss.address().port + "/api/mcp" } },
    {
      signal: ac.signal,
      deliver: (e) => {
        data.push(e.data);
        ac.abort();
      },
    },
  );
  assert.deepEqual(data, [{ entity_id: "light.mine" }]);
});
test("a real stdio MCP client checks advertised capability and reads exactly the subscribed URI on notification", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "watch-mcp-resource-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const program = path.join(dir, "source.cjs"),
    logfile = path.join(dir, "calls");
  fs.writeFileSync(
    program,
    `const fs=require('node:fs'),log=process.argv[2],capable=process.argv[3]==='yes';
const send=x=>console.log(JSON.stringify({jsonrpc:'2.0',...x}));
require('node:readline').createInterface({input:process.stdin}).on('line',s=>{const {id,method,params}=JSON.parse(s);
if(id===undefined)return;fs.appendFileSync(log,method+'\\n');if(method==='initialize')send({id,result:{protocolVersion:'2024-11-05',capabilities:{resources:{subscribe:capable}},serverInfo:{name:'watch',version:'1'}}});
else if(method==='resources/list')send({id,result:{resources:[{name:'sample',uri:'fixture://example'}]}});
else if(method==='resources/subscribe'){send({id,result:{}});for(const uri of ['fixture://other','fixture://example'])send({method:'notifications/resources/updated',params:{uri}});}
else if(method==='resources/read'){if(params.uri!=='fixture://example')process.exit(3);send({id,result:{contents:[{uri:params.uri,text:'{"title":"fixture change"}'}]}});}
});`,
  );
  const get = (id) => ({
    id,
    enabled: true,
    transport: {
      kind: "stdio-command",
      command: process.execPath,
      args: [program, logfile, id],
      cwd: dir,
    },
    auth: { kind: "none" },
  });
  const manager = new NativeMcpClientManager({ store: { get, getPrivate: get } });
  t.after(() => manager.close());
  await assert.rejects(manager.resourceChannel("no", null, {}), { code: "WATCH_CONNECTOR_EVENT" });
  assert.deepEqual(await manager.resourceChannel("yes", null, {}), ["fixture://example"]);
  const ac = new AbortController(),
    timer = setTimeout(() => ac.abort(), 5000);
  t.after(() => clearTimeout(timer));
  const delivered = [];
  await manager.resourceChannel("yes", "fixture://example", {
    signal: ac.signal,
    onUpdate: (data) => {
      delivered.push(data);
      ac.abort();
    },
  });
  assert.deepEqual(delivered, [{ title: "fixture change" }]);
  assert.equal(fs.readFileSync(logfile, "utf8").split("resources/read").length, 2);
  // Page bindings also support read-only servers that do not implement subscriptions.
  const provider = require("../app/agent-service/page-source-reader").createPageSourceProvider({
    connectors: {
      list: () => ({ servers: [{ id: "no" }, { id: "private" }] }),
      isAvailable: (id, owner) => id === "no" && owner === "owner",
    },
    manager,
    getProfile: () => ({ enabled: true }),
  });
  const binding = { kind: "mcp-resource", serverId: "no", uri: "fixture://example" };
  assert.deepEqual(await provider.discover("owner"), { connectors: ["no"] });
  assert.deepEqual(await provider.discover("owner", "no"), {
    serverId: "no",
    resources: [binding.uri],
  });
  assert.deepEqual(await provider.read(binding, "owner"), { title: "fixture change" });
  const { PageController } = require("../app/agent-service/page-controller");
  const { validatePageMcpArguments } = require("../app/agent-service/page-mcp-tools");
  const preview = { topic: "data", serverId: "no", uri: binding.uri };
  assert.equal(validatePageMcpArguments("page_sdk_reference", preview), true);
  assert.equal(
    validatePageMcpArguments("page_sdk_reference", { ...preview, serverId: undefined }),
    false,
  );
  const pages = new PageController({ sourceProvider: provider });
  try {
    const result = await pages.sdkReference(preview, { profileId: "owner" });
    assert.deepEqual(JSON.parse(result.available.sampleJson), { title: "fixture change" });
  } finally {
    await pages.close();
  }
  const before = fs.readFileSync(logfile, "utf8");
  await assert.rejects(provider.read(binding, "other"), { code: "PAGE_SOURCE_ACCESS_DENIED" });
  assert.equal(fs.readFileSync(logfile, "utf8"), before);
  await assert.rejects(provider.read({ ...binding, uri: "fixture://unlisted" }, "owner"), {
    code: "PAGE_SOURCE_ACCESS_DENIED",
  });
  assert.equal(
    fs.readFileSync(logfile, "utf8").slice(before.length),
    "initialize\nresources/list\n",
  );
});
contract("fantastical", async () => {
  const r = await decode("fantastical", input({ event: "rsvp", id: "1" }));
  assert.equal(r.events[0].data.event, "rsvp");
});
contract("canva", async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519"),
    part = (x) => Buffer.from(JSON.stringify(x)).toString("base64url");
  const notification = {
    id: "n1",
    created_at: now / 1000,
    content: { type: "share_design", design_id: "d1" },
  };
  const msg = part({ alg: "EdDSA", kid: "c" }) + "." + part(notification),
    compact = msg + "." + crypto.sign(null, Buffer.from(msg), privateKey).toString("base64url");
  const opts = {
    fetchImpl: async (url) => {
      assert.equal(url, "https://api.canva.com/rest/v1/connect/keys");
      return Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "c" }] });
    },
  };
  const scope = { resource: "d1", matchField: "content.design_id" };
  assert.equal((await decode("canva", input(compact), scope, opts)).events[0].id, "n1");
  assert.equal(
    (await decode("canva", input(compact), { ...scope, resource: "d2" }, opts)).events.length,
    0,
  );
  await assert.rejects(decode("canva", input(notification), scope, opts), { status: 401 });
});
contract("higgsfield", async () => {
  const resource = "edba9436-676f-4ad1-b889-02bf777626ee";
  const req = input({ request_id: resource, status: "failed", sensitive: "untrusted" });
  const opts = {
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.higgsfield.ai/requests/" + resource + "/status");
      assert.equal(init.headers.authorization, "Key " + secret);
      return Response.json({ request_id: resource, status: "completed" });
    },
  };
  const { events } = await decode("higgsfield", req, { resource }, opts);
  assert.deepEqual(events[0].data, { request_id: resource, status: "completed" });
  await assert.rejects(decode("higgsfield", input({ request_id: "other" }), { resource }, opts), {
    status: 401,
  });
});
test("Gmail only reads message metadata on a newer authenticated mailbox history notification, and keeps its cursor through renewal", async () => {
  const { GmailWatchHistory } = require("../app/agent-service/gmail-watch-history");
  const calls = [],
    row = {
      gmail: {
        email: "test@example.org",
        topic: "projects/test/topics/test",
        clientId: "id",
        clientSecret: secret,
        refreshToken: "refresh",
      },
    };
  const history = new GmailWatchHistory({
    now: () => now,
    fetchImpl: async (url, init) => {
      calls.push(url);
      if (url.startsWith("https://oauth2.googleapis.com/"))
        return Response.json({ access_token: "fixture" });
      assert.equal(init.headers.Authorization, "Bearer fixture");
      const endpoint = new URL(url).pathname.split("/me/")[1];
      if (endpoint === "profile") return Response.json({ emailAddress: row.gmail.email });
      if (endpoint === "watch") {
        assert.deepEqual(JSON.parse(init.body).labelIds, ["INBOX"]);
        return Response.json({ historyId: "101", expiration: String(now + 7 * 86400000) });
      }
      if (endpoint === "history") {
        const u = new URL(url);
        assert.equal(u.searchParams.get("startHistoryId"), "101");
        return Response.json(
          u.searchParams.has("pageToken")
            ? { historyId: "105", history: [{ messagesAdded: [{ message: { id: "b" } }] }] }
            : {
                historyId: "105",
                history: [{ messagesAdded: [{ message: { id: "a" } }, { message: { id: "a" } }] }],
                nextPageToken: "more",
              },
        );
      }
      if (endpoint === "messages/b") return new Response(null, { status: 404 });
      assert.equal(endpoint, "messages/a");
      return Response.json({
        id: "a",
        threadId: "t",
        internalDate: String(now),
        snippet: "preview",
        payload: {
          headers: [
            { name: "From", value: "sender" },
            { name: "Subject", value: "letter" },
          ],
        },
      });
    },
  });
  assert.equal((await history.renew({ ...row, cursor: "99" })).cursor, "99");
  Object.assign(row, await history.renew(row));
  const n = calls.length;
  const events = [];
  const deliver = (e) => events.push(e);
  assert.equal(
    await history.receive(row, { emailAddress: row.gmail.email, historyId: "101" }, deliver),
    "101",
  );
  assert.equal(calls.length, n);
  await assert.rejects(
    history.receive(row, { emailAddress: "other@example.org", historyId: "105" }, deliver),
    { code: "WATCH_SOURCE_DENIED" },
  );
  assert.equal(
    await history.receive(row, { emailAddress: row.gmail.email, historyId: "105" }, deliver),
    "105",
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].data.subject, "letter");
  assert.equal(events[0].slug, "GMAIL_NEW_MESSAGE");
});
test("every webhook adapter has an explicit wire contract", () => {
  assert.deepEqual(
    Object.keys(webhookProviders).filter(
      (k) => !["tessie", "mijia", "home-assistant"].includes(k) && !covered.has(k),
    ),
    [],
  );
});

test("the installed setup command opens both guides from an asar using the bundled Electron", async (t) => {
  const { createPackage } = await import("@electron/asar");
  const { execFileSync } = require("node:child_process");
  const root = path.resolve(__dirname, "..");
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "watch setup's "));
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
  const contents = path.join(temporary, "Shoggoth.app", "Contents");
  const resources = path.join(contents, "Resources");
  const source = path.join(temporary, "source");
  const archive = path.join(resources, "app.asar");
  fs.mkdirSync(resources, { recursive: true });
  fs.mkdirSync(path.join(contents, "MacOS"));
  fs.symlinkSync(require("electron"), path.join(contents, "MacOS", "Shoggoth"));
  const runner = path.join(resources, "configure-connector-watch.command");
  fs.copyFileSync(path.join(root, "resources", path.basename(runner)), runner);
  const entry = "scripts/configure-connector-watch.cjs";
  const composio = "scripts/configure-composio-watch.cjs";
  const manifest = fs.readFileSync(path.join(root, "electron-builder.yml"), "utf8");
  for (const item of [entry, composio, "resources/" + path.basename(runner)])
    assert.ok(manifest.includes(item));
  require(path.join(root, entry));
  require(path.join(root, composio));
  const copied = new Set();
  function copyModule(mod) {
    if (copied.has(mod.filename)) return;
    copied.add(mod.filename);
    const destination = path.join(source, path.relative(root, mod.filename));
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(mod.filename, destination);
    for (const child of mod.children) copyModule(child);
  }
  for (const file of [entry, composio])
    copyModule(require.cache[require.resolve(path.join(root, file))]);
  const xml = "node_modules/@xmldom/xmldom/package.json";
  fs.copyFileSync(path.join(root, xml), path.join(source, xml));
  await createPackage(source, archive);
  assert.match(execFileSync(runner, ["--list"], { encoding: "utf8" }), /github https:/u);
  assert.match(execFileSync(runner, ["--composio", "--help"], { encoding: "utf8" }), /--replace/u);
  const { watchSetupCommand } = require("../app/agent-service/condition-watch-protocol");
  assert.equal(watchSetupCommand(), "node " + entry);
  const probe = "process.stdout.write(require(process.argv[1]).watchSetupCommand())";
  const installedCommand = execFileSync(
    require("electron"),
    ["-e", probe, path.join(archive, "app/agent-service/condition-watch-protocol.js")],
    { env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, encoding: "utf8" },
  );
  assert.match(
    execFileSync("/bin/sh", ["-c", installedCommand + " --help"], { encoding: "utf8" }),
    /--audit/u,
  );
});

test("filesystem and Obsidian restrict change notifications to the approved directory identity", async (t) => {
  const {
    authorizedDirectory,
    watchDirectory,
  } = require("../app/agent-service/connector-watch-directory");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-approved-directory-")));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "notes");
  fs.mkdirSync(root);
  const paths = { homeDir: path.join(dir, "home"), stateDir: path.join(dir, "state") };
  const manager = {
    callTool: async (_, name) =>
      name === "list_allowed_directories"
        ? { content: [{ type: "text", text: "Allowed directories:\n" + root }] }
        : {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  untrusted: true,
                  data: { output: "name\tNotes\npath\t" + root },
                }),
              },
            ],
          },
  };
  const row = { provider: "obsidian", serverId: "fixture", resource: root, vault: "Notes" };
  row.dirIdentity = await authorizedDirectory(row, manager, paths);
  assert.equal(
    row.dirIdentity,
    await authorizedDirectory({ ...row, provider: "filesystem" }, manager, paths),
  );
  await assert.rejects(authorizedDirectory({ ...row, resource: dir }, manager, paths), {
    code: "WATCH_SOURCE_DENIED",
  });
  const ac = new AbortController(),
    events = [],
    timeout = setTimeout(() => ac.abort(), 4000);
  t.after(() => clearTimeout(timeout));
  const watching = watchDirectory(
    row,
    ac.signal,
    () => {
      fs.writeFileSync(path.join(root, "quiet.txt"), "");
      fs.writeFileSync(path.join(root, "wanted.md"), "private contents");
    },
    (event) => {
      events.push(event.data);
      ac.abort();
    },
  );
  await watching;
  assert.ok(events.some((e) => e.name === "wanted.md"));
  assert.ok(events.every((e) => e.name === "wanted.md" && !Object.hasOwn(e, "text")));
});

// Simulate delayed or missing FSEvents deterministically. Leave the real
// watcher test above intact, including its write inside ready().
function directoryStream(t) {
  const { EventEmitter } = require("node:events");
  const { watchDirectory } = require("../app/agent-service/connector-watch-directory");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-startup-")));
  const root = path.join(dir, "notes");
  fs.mkdirSync(root);
  const st = fs.lstatSync(root, { bigint: true });
  const row = { provider: "obsidian", resource: root, dirIdentity: st.dev + ":" + st.ino };
  const signal = new AbortController(),
    native = new EventEmitter(),
    events = [];
  const ready = Promise.withResolvers();
  native.close = () => native.emit("close");
  t.mock.method(fs, "watch", (target, options) => {
    assert.equal(target, root);
    options.signal.addEventListener("abort", native.close, { once: true });
    return native;
  });
  t.after(() => {
    signal.abort();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const start = () =>
    watchDirectory(row, signal.signal, ready.resolve, (event) => events.push(event.data));
  const put = (name, text = "private text") => fs.writeFileSync(path.join(root, name), text);
  return { root, dir, row, signal, native, ready: ready.promise, events, start, put };
}

test("startup reconciles lost file events without duplicate alerts, hidden files, links or contents", {
  skip: process.platform !== "darwin",
  timeout: 5000,
}, async (t) => {
  const h = directoryStream(t);
  for (const name of ["existing.md", "removed.md", "stable.md"]) h.put(name);
  const watching = h.start();
  await h.ready;
  h.put("existing.md", "new private text");
  h.put("native.md");
  h.native.emit("change", "rename", "native.md");
  h.put("lost.md");
  h.put("quiet.txt");
  h.put(".hidden.md");
  fs.unlinkSync(path.join(h.root, "removed.md"));
  fs.symlinkSync(path.join(h.root, "stable.md"), path.join(h.root, "link.md"));
  await new Promise((resolve) => setTimeout(resolve, 420));
  h.native.emit("change", "rename", "lost.md");
  assert.deepEqual(
    h.events.toSorted((a, b) => a.name.localeCompare(b.name)),
    [
      { name: "existing.md", change: "change" },
      { name: "lost.md", change: "rename" },
      { name: "native.md", change: "rename" },
      { name: "removed.md", change: "rename" },
    ],
  );
  h.put("lost.md", "genuinely newer content");
  h.native.emit("change", "change", "lost.md");
  assert.equal(h.events.length, 5);
  h.signal.abort();
  await watching;
  h.native.emit("change", "change", "late.md");
  assert.equal(h.events.length, 5);
});

test("live directory events during startup remain distinct from a missing file", {
  skip: process.platform !== "darwin",
  timeout: 5000,
}, async (t) => {
  const h = directoryStream(t);
  h.row.provider = "filesystem";
  h.put("item");
  const watching = h.start();
  await h.ready;
  fs.unlinkSync(path.join(h.root, "item"));
  h.native.emit("change", "rename", "item");
  fs.mkdirSync(path.join(h.root, "item"));
  h.native.emit("change", "rename", "item");
  h.native.emit("change", "change", "item");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(h.events, [
    { name: "item", change: "rename" },
    { name: "item", change: "rename" },
    { name: "item", change: "change" },
  ]);
  h.signal.abort();
  await watching;
});

test("startup drops a replaced directory and cannot notify after cancellation", {
  skip: process.platform !== "darwin",
  timeout: 5000,
}, async (t) => {
  const h = directoryStream(t);
  const watching = h.start();
  await h.ready;
  fs.renameSync(h.root, path.join(h.dir, "previous"));
  fs.mkdirSync(h.root);
  h.put("foreign.md");
  await assert.rejects(watching, { code: "WATCH_SOURCE_DENIED" });
  assert.deepEqual(h.events, []);
});

test("a partial startup listing never invents changes and live filesystem events still flow", {
  skip: process.platform !== "darwin",
  timeout: 5000,
}, async (t) => {
  const h = directoryStream(t);
  h.row.provider = "filesystem";
  for (let i = 0; i < 513; i++) h.put("existing-" + i);
  const watching = h.start();
  await h.ready;
  h.put("real.txt");
  h.native.emit("change", "rename", "real.txt");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(h.events, [{ name: "real.txt", change: "rename" }]);
  h.signal.abort();
  await watching;
});

test("real NDJSON stream only forwards complete records and releases the producer on cancellation", async (t) => {
  const { streamLines } = require("../app/agent-service/connector-watch-streams");
  const controller = new AbortController(),
    events = [];
  const timer = setTimeout(() => controller.abort(), 4000);
  t.after(() => clearTimeout(timer));
  await streamLines(
    { provider: "agently-mail", bin: process.execPath, cwd: process.cwd(), env: process.env },
    [
      "-e",
      'process.stdout.write(\'{"message":{"subject":\');setTimeout(()=>process.stdout.write(\'"hello"}}\\n\'),10);setInterval(()=>{},100);',
    ],
    controller.signal,
    (event) => {
      events.push(event);
      controller.abort();
    },
    () => {},
  );
  assert.deepEqual(events, [{ message: { subject: "hello" } }]);
});

test("reconfiguring an active account replaces its stream, and pausing the last watch closes it", async (t) => {
  const { ConnectorWatchStreams } = require("../app/agent-service/connector-watch-streams");
  const sessions = [];
  const manager = {
    resourceChannel: async (_server, _uri, { signal, ready }) => {
      sessions.push(signal);
      ready();
      await once(signal, "abort");
    },
  };
  const driver = new ConnectorWatchStreams({ manager });
  t.after(() => driver.close());
  const row = { provider: "mcp-resource", serverId: "source", resource: "sample://item" };
  const targets = (account) =>
    new Map([["watch", { row: account, slug: "RESOURCE_UPDATED", deliver() {} }]]);
  driver.sync(targets(row));
  driver.sync(targets(row));
  assert.equal(sessions.length, 1);
  driver.sync(targets({ ...row }));
  assert.equal(sessions.length, 2);
  assert.equal(sessions[0].aborted, true);
  assert.equal(driver.receiving("watch"), true);
  driver.sync(new Map());
  assert.equal(sessions[1].aborted, true);
  assert.equal(driver.receiving("watch"), false);
});

test("remote MCP sends its first resources/read only after an update on the negotiated SSE stream", async (t) => {
  const http = require("node:http"),
    ac = new AbortController(),
    calls = [],
    received = [];
  let upstream;
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET") {
      upstream = res;
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
      res.write(": connected\n\n");
      return;
    }
    if (req.method !== "POST") {
      res.writeHead(200).end();
      return;
    }
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const msg = JSON.parse(Buffer.concat(chunks));
    if (msg.id === undefined) {
      res.writeHead(202).end();
      return;
    }
    calls.push(msg.method);
    let result;
    if (msg.method === "initialize")
      result = {
        protocolVersion: msg.params.protocolVersion,
        capabilities: { resources: { subscribe: true } },
        serverInfo: { name: "fixture", version: "1" },
      };
    else if (msg.method === "resources/list")
      result = { resources: [{ name: "fixture", uri: "fixture://resource" }] };
    else if (msg.method === "resources/subscribe") {
      result = {};
      setTimeout(
        () =>
          upstream?.write(
            "event: message\ndata: " +
              JSON.stringify({
                jsonrpc: "2.0",
                method: "notifications/resources/updated",
                params: { uri: "fixture://resource" },
              }) +
              "\n\n",
          ),
        50,
      );
    } else if (msg.method === "resources/read")
      result = { contents: [{ uri: msg.params.uri, text: '{"title":"remote change"}' }] };
    else if (msg.method === "resources/unsubscribe") {
      assert.equal(msg.params.uri, "fixture://resource");
      result = {};
    }
    res
      .writeHead(200, { "content-type": "application/json", "mcp-session-id": "fixture" })
      .end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    upstream?.end();
    server.closeAllConnections();
    server.close();
  });
  const get = () => ({
    id: "remote",
    enabled: true,
    transport: {
      kind: "remote",
      url: "http://127.0.0.1:" + server.address().port + "/mcp",
      protocol: "streamable-http",
    },
    auth: { kind: "none" },
  });
  const manager = new NativeMcpClientManager({ store: { get, getPrivate: get }, fetch });
  t.after(() => manager.close());
  const timeout = setTimeout(() => ac.abort(), 4000);
  t.after(() => clearTimeout(timeout));
  await manager.resourceChannel("remote", "fixture://resource", {
    signal: ac.signal,
    onUpdate: (v) => {
      received.push(v);
      ac.abort();
    },
  });
  assert.deepEqual(received, [{ title: "remote change" }]);
  assert.deepEqual(calls, [
    "initialize",
    "resources/list",
    "resources/subscribe",
    "resources/read",
    "resources/unsubscribe",
  ]);
});

test("event evidence keeps the event's web page so the notice source links to it", () => {
  const { eventEvidence } = require("../app/agent-service/condition-watch-event-evidence");
  const pr = { kind: "composio_trigger", slug: "GITHUB_PULL_REQUEST_EVENT" };
  const commit = { kind: "composio_trigger", slug: "GITHUB_COMMIT_EVENT" };
  assert.deepEqual(
    eventEvidence(
      { source: pr, predicate: {} },
      {
        action: "opened",
        title: "T",
        url: "https://api.github.com/repos/a/b/pulls/9",
        html_url: "https://github.com/a/b/pull/9",
      },
    ).summary,
    [
      { field: "action", value: "opened" },
      { field: "title", value: "T" },
      { field: "html_url", value: "https://github.com/a/b/pull/9" },
    ],
  );
  assert.deepEqual(
    eventEvidence(
      { source: commit, predicate: {} },
      { message: "m", author: "c", url: "https://github.com/a/b/commit/faf866c5" },
    ).summary.at(-1),
    { field: "url", value: "https://github.com/a/b/commit/faf866c5" },
  );
  assert.equal(
    eventEvidence({ source: pr, predicate: {} }, { title: "T", url: "https://api.github.com/x" })
      .summary.length,
    1,
  );
  assert.equal(
    eventEvidence(
      { source: { ...commit, select: ["id", "url"] }, predicate: {} },
      { id: "1", url: "https://github.com/a/b/commit/1", html_url: "https://github.com/x" },
    ).summary.length,
    2,
  );
});
