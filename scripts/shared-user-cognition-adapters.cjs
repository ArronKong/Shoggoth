"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto"),
  path = require("node:path"),
  http = require("node:http");
const { spawn } = require("node:child_process");
const { fixture, A } = require("./fixtures/memory-repair-fixture.cjs");
const { TemporarySecretStore } = require("../app/agent-service/temporary-secret-store");
const { ModelSecretProjection } = require("../app/agent-service/model-secret-projection");
const { ModelSecretGateway } = require("../app/agent-service/model-secret-gateway");
const { ExternalModelProjection } = require("../app/agent-service/external-model-projection");
const credential = "synthetic-local-pairing";
const open = { backendId: "openclaw", agentId: "fixture-agent" };
const hermes = { backendId: "hermes", agentId: "hermes-default" };
const session = (actor) => "agent:" + actor.agentId + ":main";
const id = () => crypto.randomUUID();
const stage = (f, actor, content, sessionKey = session(actor), operationId = id()) =>
  f.ipc("harness.memory.cognition", {
    profileId: null,
    actor,
    action: "stage",
    sessionKey,
    operationId,
    content,
  });
const start = async (t) => {
  const f = await fixture(t, {
    sharedUserProfile: true,
    startMs: Date.parse("2026-12-12T11:00:00Z"),
  });
  const c = f.owner.cognition;
  const secrets = await new TemporarySecretStore({
    paths: { stateDir: path.join(f.root, "model"), trustedRoot: f.root },
    cryptoBroker: {
      encrypt: async (bytes) => Buffer.from(bytes).reverse(),
      decrypt: async (bytes) => Buffer.from(bytes).reverse(),
    },
  }).open();
  const projection = new ModelSecretProjection({ secrets });
  const gateway = new ModelSecretGateway({
    projection,
    request() {
      assert.fail("no forwarding");
    },
  });
  const service = new ExternalModelProjection({
    paths: {},
    gateway,
    authorize: (_, _backend, token) => token === credential,
    assertHostCurrent() {},
    getOwner: async (actor) => ({
      ...actor,
      sessionKey: session(actor),
      profileId: "synthetic-profile",
    }),
    projectUserContext: (value) => c.externalTurns.project(value),
  });
  const { createAdapter } = await import(
    "../resources/external-plugin-adapters/openclaw/index.mjs"
  );
  const adapter = createAdapter({
    requestService: (method, p) => service.handle(method, p),
    credential: () => credential,
    instanceId: "fixture-instance",
  });
  t.after(async () => {
    service.close();
    await gateway.close();
    await secrets.close();
  });
  const send = async (content, { history = [], runId = id(), block = false } = {}) => {
    const payload = {
      messages: [
        ...history,
        { role: "user", content: block ? [{ type: "text", text: content }] : content },
      ],
    };
    const before = JSON.stringify(payload);
    const body = await adapter.projectModelPayload(payload, {
      agentId: open.agentId,
      sessionId: "session-a",
      runId,
      requestId: id(),
    });
    assert.equal(JSON.stringify(payload), before);
    assert.equal(service.leases.size, 0);
    return JSON.stringify(body);
  };
  return { f, c, send, service };
};
test("external projection sends verified nature with original wording only to the relevant turn", async (t) => {
  const { f, send } = await start(t);
  const content = "我相信图书室周末开放。";
  await f.owner.propose({
    profileId: A,
    classification: "explicit",
    scope: "user",
    content,
    sourceQuote: content,
    sourceRefs: ["user-edit:" + id()],
    labels: [{ facet: "06", span: [0, content.length] }],
  });
  const query = "图书室周末开门吗？";
  await stage(f, open, query);
  const body = await send(query);
  assert.ok(body.includes(content));
  assert.match(body, /个人看法，未经核实/u);
  assert.match(body, /Attribute beliefs to the user/u);
  const unrelated = "帮我制定长期的运动计划";
  await stage(f, open, unrelated);
  assert.doesNotMatch(await send(unrelated), /图书室|个人看法|Attribute beliefs/u);
  assert.doesNotMatch(f.owner.cognition.text, /个人看法|Attribute beliefs/u);
});

test("paired desktop + OpenClaw adapter: direct proof, corrections, partial and full withdrawal, stale and replayed requests", async (t) => {
  const { f, c, send } = await start(t);
  const first = "我喜欢浅底产品插图。标题用大号。",
    add = "记住，" + first,
    key = id();
  const chat = async (query, options) => {
    assert.equal((await stage(f, open, query)).staged, true);
    return send(query, options);
  };
  assert.doesNotMatch(await send(add), /committed/);
  assert.equal(c.summary().active, 0);
  assert.equal((await stage(f, open, add, session(open), key)).staged, true);
  assert.match(await send(add), /committed/);
  assert.equal(c.summary().active, 1);
  assert.equal(c.records[0].origins[0].manual, false);
  const originalRevision = c.revision;
  await stage(f, open, add, session(open), key);
  assert.match(await send(add), /was committed/);
  assert.equal(c.revision, originalRevision);
  assert.equal(c.externalTurns.connected(open), true);
  assert.equal(c.externalTurns.connected(hermes), false);
  const entry = c.records[0].entryId;
  const ask = "怎么做产品插图？",
    runId = id();
  assert.doesNotMatch(
    await send(ask, { history: [{ role: "user", content: "不同话题" }] }),
    /浅底/,
  );
  assert.match(await chat(ask, { block: true, runId }), /浅底/);
  assert.doesNotMatch(await send(ask), /浅底/);
  assert.doesNotMatch(await chat("把90分钟换算成小时"), /浅底/);
  assert.match(await chat("从「" + first + "」中删掉「标题用大号。」"), /committed/);
  assert.equal(c.records.at(-1).entryId, entry);
  assert.doesNotMatch(await chat(ask), /大号/);
  const corrected = "我喜欢深底产品插图。";
  assert.match(await chat("把「我喜欢浅底产品插图。」改为「" + corrected + "」"), /committed/);
  assert.equal(c.records.at(-1).entryId, entry);
  const projected = await chat(ask, {
    history: [
      { role: "system", content: "Preserve host policy" },
      { role: "user", content: add },
      { role: "assistant", content: "用浅底。" },
    ],
  });
  assert.match(projected, /Preserve host policy/);
  assert.match(projected, /深底/);
  assert.doesNotMatch(projected, /浅底/);
  assert.match(await chat("忘记「" + corrected + "」"), /committed/);
  assert.equal(c.summary().active, 0);
  assert.doesNotMatch(await chat(ask), /深底|浅底/);
  await stage(f, open, add, session(open), key);
  assert.doesNotMatch(await send(add), /was committed/);
  assert.equal(c.summary().active, 0);
  for (const tail of [
    "group:a",
    "dashboard:inspiration-a",
    "dream",
    "telegram",
    "cron:once",
    "subagent:a",
    "discord",
  ]) {
    assert.equal((await stage(f, open, ask, "agent:" + open.agentId + ":" + tail)).staged, false);
  }
  await stage(f, open, add);
  f.advance(120_001);
  assert.doesNotMatch(await send(add), /committed/);
  await stage(f, open, add);
  await f.saveUser("我喜欢绿色海报。");
  assert.doesNotMatch(await send(add), /was committed/);
  assert.equal(c.summary().active, 1);
  assert.equal(f.modelCalls(), 0);
});
test("real Hermes llm_execution middleware gets latest native fact only at physical projection", async (t) => {
  const { f, service } = await start(t);
  const query = "我的产品插图怎么处理？";
  await f.saveUser("做产品插图时，我喜欢浅色配图。");
  await f.saveForeign("不应展示给另一个助理的私人工作笔记。");
  assert.equal((await stage(f, hermes, query)).staged, true);
  const bodies = [];
  const server = http.createServer(async (req, res) => {
    try {
      let data = "";
      for await (const bytes of req) data += bytes;
      const body = JSON.parse(data);
      if (req.url === "/model") {
        bodies.push(body);
        res.end('{"ok":true}');
        return;
      }
      if (req.url === "/revoke") {
        service.close();
        res.end("{}");
        return;
      }
      res.end(JSON.stringify(await service.handle(body.method, body.params)));
    } catch {
      res.writeHead(503);
      res.end("{}");
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const child = spawn(
    process.env.SHOGGOTH_HERMES_TEST_PYTHON || "python3",
    [
      path.join(__dirname, "fixtures/chat-secret-hermes-middleware.py"),
      "http://127.0.0.1:" + server.address().port,
      query,
    ],
    { env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  child.stderr.on("data", (bytes) => {
    output += bytes;
  });
  assert.equal(
    await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    }),
    0,
    output,
  );
  assert.equal(bodies.length, 1);
  assert.match(JSON.stringify(bodies), /浅色配图/);
  assert.doesNotMatch(JSON.stringify(bodies), /私人工作笔记/);
});

test("registry stages only authenticated ordinary desktop sends and never forwards a secret, employee note or group turn", async (t) => {
  const { f, c, send } = await start(t);
  const { BackendRegistry } = require("../app/core/backend-registry");
  const { ShoggothBackend } = require("../app/core/shoggoth-backend");
  const registry = new BackendRegistry(),
    owner = new ShoggothBackend({ paths: f.owner.paths });
  owner._state = "started";
  registry.register(owner);
  registry.register({
    id: open.backendId,
    ownsAgentId: (agent) => agent === open.agentId,
    getBackendDescriptor: () => ({ surfaces: { userCognitionProjection: true } }),
  });
  t.after(() => owner.stop());
  await f.saveUser("做产品插图时，我喜欢云雾背景。");
  const message = "如何画产品插图？",
    params = { sessionKey: session(open), message, idempotencyKey: id() };
  for (const addition of [
    { systemInputProvenance: { kind: "system" } },
    { deliver: true },
    { attachments: [{}] },
    { queueMode: "steer" },
    { idempotencyKey: "group-turn-1" },
    { message: "password: 123456" },
  ]) {
    await registry.stageUserCognitionTurn({ ...params, ...addition });
    assert.equal(c.externalTurns.pending.size, 0);
  }
  await registry.stageUserCognitionTurn(params);
  assert.equal(c.externalTurns.pending.size, 1);
  assert.match(await send(message), /云雾背景/);
  assert.equal(params.message, message);
  f.advance(121000);
  assert.equal(c.externalTurns.connected(open), false);
  assert.doesNotMatch(await send(message), /云雾背景/);
});
