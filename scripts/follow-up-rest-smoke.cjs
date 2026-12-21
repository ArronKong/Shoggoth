"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const { probe } = require("../app/agent-service/condition-watch-probe");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const { turn } = require("./fixtures/follow-up-chat.cjs");
const { until } = require("./mcp-connector-agent-lanes-e2e.cjs");

// Exercise Chat → MCP → scheduler → native IPC → BackendRegistry → HTTP.
// The source is a fixed, read-only JSON-LD response. No real store, model
// or user configuration is accessed by this fixture.
async function startOfferFixture(options = {}) {
  const source = {
    kind: "product_offer",
    url: "https://merchant.example.org/product",
    sku: "BLUE-256",
    currency: "CNY",
    seller: "TestStore",
    condition: "NewCondition",
    compareHistory: true,
  };
  const definition = {
    name: "蓝色 256 GB",
    source,
    predicate: { op: "lte", value: 50_000, unit: "CNY" },
  };
  const reads = [];
  const fixture = await startInspirationFixture({
    tempDir: require("node:os").tmpdir(),
    ...options,
    isolatedHome: true,
    nativeOnly: true,
    groupControlledRuntime: true,
    serviceOptions: {
      followUpStage: "B",
      prewarmMcpAuth: false,
      autoSparkNotes: false,
      setCronTimer: () => 1,
      clearCronTimer() {},
      mcpRegistryClient: options.mcpRegistryClient,
      conditionWatchReadProbe: (rule, options) =>
        probe(rule, {
          ...options,
          request: async (url) => {
            assert.equal(url, source.url);
            reads.push(options.preview);
            const offer = {
              "@type": "Offer",
              price: options.preview ? "450" : "615",
              priceCurrency: source.currency,
              seller: source.seller,
              itemCondition: source.condition,
            };
            return {
              url,
              status: 200,
              headers: { date: new Date().toUTCString(), "content-type": "application/ld+json" },
              body: Buffer.from(
                JSON.stringify({ "@type": "Product", sku: source.sku, offers: offer }),
              ),
            };
          },
        }),
    },
  });
  const watches = fixture.service.conditionWatchService;
  watches.resolveReview = () => ({ fingerprint: "offline-only" });
  watches.generateReview = async () => {
    throw Error("Unexpected model invocation");
  };
  const sourceQuote =
    "帮我盯着 " +
    source.url +
    " 这款全新 BLUE-256，卖家 TestStore，普通售价不含运费不高于 500 元就比较实测历史价并提醒我。";
  return {
    fixture,
    reads,
    sourceQuote,
    definition,
    create: (call) => call("watch_create", { sourceQuote, definition }),
  };
}

function configureFollowUpModels(service) {
  const provider = service.productStore.putModelProvider({
    id: "fixture-follow-up",
    kind: "custom-responses",
    name: "本地测试",
    baseUrl: "http://127.0.0.1:1/v1",
    model: "gpt-4.1",
    models: ["gpt-4.1", "gpt-4.1-mini", "o4-mini"],
    credentialRef: null,
    headers: null,
    awsRegion: null,
    awsProfile: null,
    validationStatus: "protocol_valid",
  });
  const profile = service.productStore.putAgentProfile({
    ...service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID),
    providerRef: provider.id,
    defaultModel: provider.model,
  });
  return {
    profile,
    provider,
    modelSelection: {
      model: "gpt-4.1-mini",
      bindingId: profile.defaultBindingId,
      modelProviderRef: provider.id,
    },
  };
}

async function run() {
  const { fixture, reads, sourceQuote, definition, create } = await startOfferFixture();
  try {
    const { service, ipc } = fixture;
    const { profile, modelSelection } = configureFollowUpModels(service);
    const agentId = profile.agentId || profile.id;
    const { session } = await ipc("chat.session.create", {
      operationId: randomUUID(),
      profileId: profile.id,
      workspace: null,
      createdAt: Date.now(),
    });
    const result = await turn(fixture, profile, session, sourceQuote, create);
    const id = result.watch.id;
    const base = fixture.url + "/__api/follow-ups";
    const params = { backend: fixture.backend.id, agentId };
    const get = async (url) => {
      const response = await fetch(url);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      return response.json();
    };
    const detail = () => get(base + "/detail?" + new URLSearchParams({ ...params, id }));
    const { item } = await until(
      detail,
      (body) => body.item?.offer?.history?.count === 1,
      "one verified merchant observation",
    );
    assert.deepEqual(reads, [true, false]);
    assert.equal(item.sessionKey, "agent:" + agentId + ":" + session.sessionKey);
    assert.equal(item.offer.history.lastAmount, 61_500);
    assert.equal(item.offer.history.points, undefined);
    const card = await get(
      base + "/detail?" + new URLSearchParams({ ...params, id, sessionKey: item.sessionKey }),
    );
    assert.deepEqual(card.item.offer.history.points, [
      { observedAt: item.offer.history.lastAt, amount: 61_500 },
    ]);
    assert.equal(item.offer.shippingCountry, null);
    const list = await get(base + "?" + new URLSearchParams(params));
    assert.equal(list.supported, true);
    assert.deepEqual(
      list.items.map((entry) => [entry.kind, entry.id]),
      [["product_offer", id]],
    );
    assert.doesNotMatch(
      JSON.stringify(list),
      /TestStore|BLUE-256|priceHistory|merchant\.example|61500/,
    );
    const response = await fetch(base + "/command", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.url,
      },
      body: JSON.stringify({
        ...params,
        id,
        operationId: randomUUID(),
        expectedRevision: item.revision,
        action: "pause",
      }),
    });
    assert.equal(response.status, 400);
    assert.equal((await detail()).item.state, "waiting");
    const setModel = async (row, selection, status = 200) => {
      const res = await fetch(base + "/command", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: fixture.url,
        },
        body: JSON.stringify({
          ...params,
          id,
          action: "set_model",
          modelSelection: selection,
          expectedRevision: row.revision,
          operationId: randomUUID(),
        }),
      });
      assert.equal(res.status, status);
      return (await res.json()).item;
    };
    assert.equal(item.tracking.modelSelection, null);
    assert(item.tracking.modelBindingIds.includes(modelSelection.bindingId));
    await setModel(item, { ...modelSelection, extra: true }, 400);
    await setModel(item, { ...modelSelection, bindingId: randomUUID() }, 422);
    await setModel(item, { ...modelSelection, model: "missing-model" }, 422);
    const saved = await setModel(item, modelSelection);
    assert(!Object.hasOwn(saved.tracking, "modelSelection"));
    await setModel(item, null, 409);
    const pinned = (await detail()).item;
    assert.deepEqual(pinned.tracking.modelSelection, modelSelection);
    assert.deepEqual(pinned.offer.history, item.offer.history);
    assert.equal(pinned.nextCheckAt, item.nextCheckAt);
    assert.doesNotMatch(
      JSON.stringify(await get(base + "?" + new URLSearchParams(params))),
      /gpt-4\.1-mini|fixture-follow-up|modelBindingIds/,
    );
    await setModel(pinned, null);
    assert.equal((await detail()).item.tracking.modelSelection, null);
    console.log(
      "PASS follow-up model validation, scoped persistence, inheritance and price history",
    );
    const ordinaryQuote = sourceQuote.replace("比较实测历史价并", "");
    const { compareHistory, ...source } = definition.source;
    const created = await turn(fixture, profile, session, ordinaryQuote, (call) =>
      call("watch_create", {
        sourceQuote: ordinaryQuote,
        definition: { ...definition, name: "价格提醒", source },
      }),
    );
    const combined = () => get(base + "?" + new URLSearchParams({ ...params, view: "all" }));
    const visible = (await combined()).items;
    assert.equal(visible.length, 2);
    const scopedList = (sessionKey) =>
      get(base + "?" + new URLSearchParams({ ...params, view: "all", sessionKey }));
    const scoped = (await scopedList(item.sessionKey)).items;
    assert.deepEqual(
      scoped.map((row) => row.id),
      visible.map((row) => row.id),
    );
    assert.ok(visible.every((row) => !row.tracking.trigger));
    for (const row of scoped)
      assert.deepEqual(row.tracking.trigger, {
        op: "lte",
        intervalMs: 300000,
        confirmation: 1,
        target: 50000,
        currency: "CNY",
      });
    assert.deepEqual((await scopedList("agent:" + agentId + ":another-session")).items, []);
    assert.deepEqual((await get(base + "?" + new URLSearchParams(params))).items, visible);
    const ordinary = visible.find((row) => row.kind === "watch");
    assert.equal(ordinary.id, created.watch.id);
    assert.equal(ordinary.sessionKey, item.sessionKey);
    assert.doesNotMatch(
      JSON.stringify(ordinary),
      /TestStore|BLUE-256|priceHistory|merchant\.example|61500/,
    );
    for (const action of ["watch_pause", "watch_resume", "watch_edit", "watch_cancel"]) {
      const url = base + "/detail?" + new URLSearchParams({ ...params, id: ordinary.id });
      const { item: current } = await get(url);
      const command = await fetch(base + "/command", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: fixture.url,
        },
        body: JSON.stringify({
          ...params,
          id: ordinary.id,
          expectedRevision: current.revision,
          operationId: randomUUID(),
          action,
          ...(action === "watch_edit" && { name: "新品提醒", intervalMs: 900000 }),
        }),
      });
      assert.equal(command.status, 200, action);
      const { item: updated } = await command.json();
      assert.equal(updated.id, ordinary.id);
      assert.equal(updated.sessionKey, item.sessionKey);
      if (action === "watch_edit") assert.equal(updated.name, "新品提醒");
    }
    assert.deepEqual(
      (await combined()).items.map((row) => row.id),
      [id],
    );
    const history = await get(base + "?" + new URLSearchParams({ ...params, view: "history" }));
    assert.deepEqual(
      history.items.map((row) => row.id),
      [ordinary.id],
    );
    const past = await get(base + "/detail?" + new URLSearchParams({ ...params, id: ordinary.id }));
    assert.deepEqual(past.item.tracking.actions, []);
    assert.equal(past.item.tracking.group, "history");
    assert.ok(past.item.tracking.anchorRunId);
    assert.equal(past.item.tracking.timeline.filter((e) => e.kind === "updated").length, 1);
    console.log(
      "PASS ordinary watch and price history share a list, scoped management and soft cancellation",
    );
    console.log(
      "PASS isolated follow-ups: chat-created price watch, one live sample, scoped read-only REST detail",
    );
  } finally {
    await fixture.close();
  }
}

module.exports = { run, startOfferFixture, configureFollowUpModels };
