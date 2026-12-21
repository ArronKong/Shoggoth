"use strict";

// No CLI, credentials, model, or external data. Use the real coordinators and
// runtime adapters, replacing the final native transports with local fixtures.
const assert = require("node:assert/strict"),
  test = require("node:test");
const fs = require("node:fs"),
  os = require("node:os"),
  path = require("node:path");
const crypto = require("node:crypto");
const { A, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const { runtimeHandleV1 } = require("../app/agent-service/runtime-handle-v1");
const { CodexRuntimeAdapter } = require("../app/agent-service/codex-runtime-adapter");
const { codexReviewWindow } = require("../app/agent-service/codex-review-window");
const { generateOpenCodeModelOnly } = require("../app/agent-service/opencode-model-only");
const { facetsFor } = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs");
const { plan } = require("../app/agent-service/shoggoth-memory/profile-classification.cjs");
const { estimateContextTokens } = require("../app/agent-service/conversation-context-budget");
const policy = { approvalPolicy: "never", sandbox: "read-only" };
const marker = /After the normal result optionally add facets/u;
const model = "fixture-native";
const never = new Promise(() => {});
const catalog = (home, overrides = {}) =>
  fs.writeFileSync(
    path.join(home, "models_cache.json"),
    JSON.stringify({
      client_version: "0.170.0",
      fetched_at: new Date().toISOString(),
      models: [
        {
          slug: model,
          context_window: 48_000,
          max_context_window: 200_000,
          effective_context_window_percent: 90,
        },
      ],
      ...overrides,
    }),
    { mode: 0o644 },
  );
const hostFor = (home, runtimeAccountId) => ({
  runtimeVersion: "0.170.0",
  runtimeAccountId,
  modelProviderKind: "native",
  runtimeEnvironment: { runtime: "codex", runtimeAccountId, home, spawnEnv: { CODEX_HOME: home } },
});
test("Codex uses the execution Home, exact model, operational context and effective percentage", (t) => {
  const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "memory-window-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const host = hostFor(home, "one"),
    started = { model, modelProvider: "openai" };
  const read = (config = {}, response = {}, extra = {}) =>
    codexReviewWindow({ ...host, ...extra }, { ...started, ...response }, config);
  assert.equal(read(), null);
  catalog(home);
  assert.equal(read(), 43200);
  const route = { model_provider: "shoggoth_local_projection" },
    thread = { modelProvider: route.model_provider };
  const bundled = {
    modelProviderKind: "chatgpt",
    options: { modelSecretProviderKind: "chatgpt" },
    runtimeEnvironment: { ...host.runtimeEnvironment, installationKind: "bundled" },
  };
  assert.equal(read(route, thread), null);
  assert.equal(read(route, thread, bundled), 43200);
  assert.equal(read(route, thread, { ...bundled, options: {} }), null);
  assert.equal(read(route, thread, { ...bundled, modelProviderKind: "openai-api-key" }), null);
  assert.equal(read({ model_context_window: 10_000 }), 9000);
  assert.equal(read({ model_context_window: 200_000 }), 43200);
  assert.equal(read({ model_context_window: "60000" }), null);
  assert.equal(read({}, { model: model + "-other" }), null);
  assert.equal(read({}, { modelProvider: "other" }), null);
  assert.equal(read({}, {}, { runtimeAccountId: "two" }), null);
  assert.equal(read({ model_provider: "other" }), null);
  assert.equal(read({ model_catalog_json: "other.json" }), null);
  assert.equal(read({}, {}, { modelProviderKind: "custom-responses" }), null);
  for (const overrides of [
    { client_version: "0.149.0" },
    { fetched_at: new Date(0).toISOString() },
    { models: [{ slug: model, max_context_window: 500_000 }] },
    {
      models: Array(2).fill({
        slug: model,
        context_window: 64000,
        effective_context_window_percent: 95,
      }),
    },
    { models: [{ slug: model, context_window: 64000, effective_context_window_percent: 101 }] },
  ]) {
    catalog(home, overrides);
    assert.equal(read(), null);
  }
  catalog(home);
  const target = path.join(home, "models_cache.json");
  fs.renameSync(target, target + ".other");
  fs.symlinkSync(target + ".other", target);
  assert.equal(read(), null);
});

function coldMemory() {
  const stats = {};
  return {
    stats,
    memoryOptions: () => ({}),
    reviewBudget: () => null,
    cognition: {
      enabled: () => true,
      count: (key, n = 1) => {
        stats[key] = (stats[key] ?? 0) + n;
      },
    },
  };
}
test("cold budget leaves the primary unchanged when unknown or too small, including the output and reserve", () => {
  for (const quick of [false, true]) {
    const memory = coldMemory(),
      primary = "用户原话。";
    const build = () => plan(memory, A, primary, { quick });
    const unbounded = build().prepareReview(64_000);
    assert.match(unbounded, marker);
    const needed = estimateContextTokens(unbounded) + 8192 + 1024;
    assert.equal(build().prepareReview(needed), unbounded);
    assert.equal(build().prepareReview(needed - 1), primary);
    assert.equal(build().prepareReview(null), primary);
    assert.equal(memory.stats.windowUnknown, 1);
    assert.equal(memory.stats.noRoom, 1);
    memory.memoryOptions = () => ({ textModel: { source: "local" } });
    assert.deepEqual(build(), { prompt: primary });
  }
});

test("OpenCode V1 uses the checked isolated worker model inside the original generation", async (t) => {
  const binding = {
    runtime: "opencode",
    runtimeProfileId: "memory-test",
    runtimeAccountId: "account",
  };
  const memory = coldMemory(),
    primary = "offline quick",
    extra = plan(memory, A, primary, { quick: true });
  const sent = [],
    reads = [];
  let permission, answer, later;
  const worker = {
    async initialize() {},
    async stop() {},
    async assertModelAvailable(id) {
      reads.push(id);
      return { limit: { context: 50_000, input: 28_000 } };
    },
    client: {
      async request(method, route, body) {
        if (route === "/session") {
          permission = body.permission;
          return { data: { id: "ses_offline" } };
        }
        if (route === "/session/ses_offline") return { data: { id: "ses_offline", permission } };
        assert.equal(route, "/session/ses_offline/message");
        if (method === "GET") return { data: [answer] };
        sent.push(body);
        answer = {
          info: {
            id: "answer",
            role: "assistant",
            time: { completed: 1 },
            sessionID: "ses_offline",
            parentID: body.messageID,
            ...body.model,
          },
          parts: [{ type: "text", text: '{"selected":[]}' }],
        };
        return { data: answer };
      },
    },
  };
  t.mock.method(
    require("../app/agent-service/opencode-runtime-host"),
    "OpenCodeRuntimeHost",
    function (options) {
      assert.deepEqual(options.permissionPolicy, policy);
      assert.equal(options.modelOnlyInstance, true);
      return worker;
    },
  );
  const host = {
    state: "ready",
    binding,
    modelWorkers: new Set(),
    client: { request: async () => ({ data: true }) },
  };
  const raw = {
    ...binding,
    host,
    subscribe: () => () => {},
    terminated: never,
    capabilities: { "model.generate.toolFree": true },
    generateModelOnly(request) {
      later = request.prepareReview;
      return generateOpenCodeModelOnly(host, request);
    },
  };
  const facade = runtimeHandleV1(raw, binding);
  const result = await facade.generateModelOnly({
    model: "source/vendor/model",
    prompt: primary,
    operationId: "memory-review-test",
    assertCurrent: () => {},
    prepareReview(size) {
      assert.equal(size, 28_000);
      return extra.prepareReview(size);
    },
  });
  assert.equal(result.text, '{"selected":[]}');
  assert.deepEqual(reads, ["source/vendor/model"]);
  assert.equal(sent.length, 1);
  assert.match(sent[0].parts[0].text, marker);
  assert.deepEqual(sent[0].tools, { "*": false });
  assert.equal(Object.hasOwn(sent[0], "prepareReview"), false);
  assert.throws(() => later(64_000), { code: "MODEL_ONLY_CANCELED" });
});

test("one real review pipeline call labels new and previously saved compound facts without touching their provenance", async (t) => {
  const f = await fixture(t, {
    sharedUserProfile: true,
    memorySearch: { rememberAcrossConversations: true },
  });
  const { service, owner } = f,
    coordinator = service.workRunCoordinator,
    oldA = "我是建筑师。",
    oldB = "我负责项目验收。";
  const old = await f.saveUser(oldA + oldB);
  const stamp = owner.cognition.byId.get(old.id).lastConfirmedAt;
  const session = f.session(),
    id = crypto.randomUUID();
  service.chatSessionStore.requestBinding(session.sessionKey, id, f.now());
  service.chatSessionStore.completeBinding(session.sessionKey, id, crypto.randomUUID());
  const quote = "我会制作建筑模型。",
    source = f.turn(quote, session);
  await f.finish(source);
  assert.equal(coordinator.memoryReviewBudget(A), null);
  const sent = [];
  let acquired = 0,
    starts = 0,
    listener;
  catalog(f.root);
  coordinator.runtimeManager.acquire = async (binding, options) => {
    acquired++;
    assert.match(binding.runtimeProfileId, /^memory-/u);
    assert.deepEqual(options.permissionPolicy, policy);
    const host = {
      ...hostFor(f.root, binding.runtimeAccountId),
      terminated: never,
      subscribe(fn) {
        listener = fn;
        return () => {};
      },
      async accountRead() {
        return { account: {}, requiresOpenaiAuth: true };
      },
      async experimentalFeatureList() {
        return { data: [{ name: "shell_tool", enabled: false }] };
      },
      async configRead() {
        return { config: {} };
      },
      async mcpServerStatusList() {
        return { data: [] };
      },
      async threadUnsubscribe() {
        return { status: "unsubscribed" };
      },
      async threadStart(params) {
        starts++;
        assert.equal(params.ephemeral, true);
        return {
          thread: { id: "thread" },
          model,
          modelProvider: "openai",
          approvalPolicy: "never",
          sandbox: { type: "readOnly", networkAccess: false },
        };
      },
      async turnStart(params) {
        sent.push(params.input[0].text);
        const answer = {
          operations: [
            {
              action: "add",
              store: "user",
              sourceQuote: quote,
              content: quote,
              sourceEventId: source.event.id,
            },
          ],
          facets: [{ op: 0, facet: "03", span: "all" }],
          historyFacets: [
            {
              ref: "h1",
              facets: [
                { facet: "01", span: oldA },
                { facet: "02", span: oldB },
              ],
            },
          ],
        };
        const common = { threadId: "thread", turnId: "turn", known: true };
        listener({ ...common, type: "text", itemId: "item", text: JSON.stringify(answer) });
        listener({ ...common, type: "complete", status: "completed" });
        return { turn: { id: "turn" } };
      },
    };
    const handle = await new CodexRuntimeAdapter({
      runtimePool: { get: async () => host },
    }).acquire(binding);
    return runtimeHandleV1(handle, binding);
  };
  const review = owner.insights.review;
  assert.deepEqual(await review.reviewProfile(A), { chunks: 1, applied: 1, reason: "saved" });
  assert.equal((await review.reviewProfile(A)).chunks, 0);
  assert.deepEqual([acquired, starts, sent.length, f.modelCalls()], [1, 1, 1, 0]);
  assert.match(sent[0], marker);
  assert.deepEqual(JSON.parse(sent[0].split("\n").at(-1)).historyCandidates, [
    { ref: "h1", text: oldA + oldB },
  ]);
  const original = owner.cognition.byId.get(old.id);
  assert.equal(original.lastConfirmedAt, stamp);
  assert.deepEqual(
    original.labels.map((l) => [l.facet, original.content.slice(...l.span)]),
    [
      ["01", oldA],
      ["02", oldB],
    ],
  );
  assert.equal(owner.cognition.records.find((r) => r.content === quote).labels[0].facet, "03");
  assert.equal(owner.cognition.summary().pending, 0);
});

test("verbatim sentence labels reject repeated, invented, incomplete and disallowed evidence", () => {
  const statement = "我喜欢雨天。";
  const check = (span, text = statement + "我会绘画。") => facetsFor([{ facet: "04", span }], text);
  assert.deepEqual(check(statement), [{ facet: "04", span: [0, statement.length] }]);
  for (const span of ["我喜欢", "喜欢雨天。", "我喜欢晴天。", "all"])
    assert.deepEqual(check(span), []);
  assert.deepEqual(check(statement, statement + statement), []);
  assert.deepEqual(check(statement, "假如" + statement), []);
  assert.deepEqual(check(statement, statement + "不要记住。"), []);
});
