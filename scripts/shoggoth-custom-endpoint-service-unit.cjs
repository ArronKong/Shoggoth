"use strict";

const {
  createCustomResponseReasoningReader,
  discoverCustomResponseModels,
} = require("../app/agent-service/custom-response-models");
const {
  knownEndpointReasoningOptions,
  responseReasoningOptions,
} = require("../app/agent-service/model-reasoning-catalog");
const { runtimeProviderBaseUrl } = require("../app/agent-service/codex-runtime-config");
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {
  JsonlProductStore,
  DEFAULT_AGENT_PROFILE_ID,
  STORE_SCHEMA_VERSION,
  snapshotChecksum,
} = require("../app/agent-service/product-store");
const { ProviderService } = require("../app/agent-service/codex-provider-service");
const { CustomEndpointService } = require("../app/agent-service/custom-endpoint-service");
const { validateCustomEndpointResult } = require("../app/agent-service/custom-endpoint-protocol");
const {
  createProfileServiceController,
} = require("../app/agent-service/profile-service-controller");
const { ProviderRuntimeBridge } = require("../app/agent-service/provider-runtime-bridge");
const { resolveServicePaths } = require("../app/agent-service/paths");

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-endpoint-service-"));
  const paths = resolveServicePaths({
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
  });
  const productStore = new JsonlProductStore({ paths });
  productStore.open();
  const secrets = new Map();
  const secretStore = {
    put: async (id, value, meta) => secrets.set(id, { value, ...meta }),
    get: async (id) => secrets.get(id)?.value,
    delete: async (id) => secrets.delete(id),
    listMetadata: () => [...secrets].map(([credentialRef, { kind }]) => ({ credentialRef, kind })),
    getCredentialRevision: (id) => (secrets.has(id) ? 1 : undefined),
  };
  const providerService = new ProviderService({
    productStore,
    secretStore,
    protocolValidator: async () => ({ parsedBy: "codex-0.177.4" }),
    runtimePool: { stop: async () => {} },
  });
  const profileServiceController = createProfileServiceController({
    productStore,
    providerBootstrap: providerService.profileBootstrapCapability,
    runtimeManager: {
      stop: async () => {},
      acquire: async () => {
        throw new Error("custom catalog must not start ChatGPT");
      },
    },
    accountAuthManager: { read: async () => ({ account: null }) },
  });
  const service = new CustomEndpointService({
    productStore,
    secretStore,
    providerService,
    profileServiceController,
  });
  return {
    root,
    paths,
    productStore,
    secrets,
    providerService,
    profileServiceController,
    service,
    async close() {
      await profileServiceController.close();
      await providerService.close();
      productStore.close();
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}
const input = {
  id: "custom-one",
  name: "custom one",
  baseUrl: "https://gateway.example/v1",
  api: "openai-responses",
  model: "model-a",
  models: ["model-a", "model-b"],
  apiKey: "fixture-only-endpoint-key",
};

// Single-model providers in the original schema 15 format stay readable.
const LEGACY_SCHEMA_VERSION = 15;

test("legacy single-model providers remain readable before upgrading to selected models", async () => {
  const f = fixture();
  try {
    await f.providerService.save({
      id: "legacy",
      kind: "custom-responses",
      name: "legacy",
      baseUrl: input.baseUrl,
      model: "legacy-model",
    });
    f.productStore.close();
    const snapshot = JSON.parse(fs.readFileSync(f.paths.stateSnapshotPath, "utf8"));
    snapshot.schemaVersion = LEGACY_SCHEMA_VERSION;
    snapshot.checksum = snapshotChecksum(snapshot);
    fs.writeFileSync(f.paths.stateSnapshotPath, JSON.stringify(snapshot));
    f.productStore.open();
    assert.deepEqual(f.service.list().endpoints[0].models, ["legacy-model"]);
    await f.profileServiceController.open();
    await f.service.save(null, { ...input, id: "legacy" });
    f.productStore.close();
    assert.equal(
      JSON.parse(fs.readFileSync(f.paths.stateSnapshotPath, "utf8")).schemaVersion,
      STORE_SCHEMA_VERSION,
    );
    f.productStore.open();
    assert.deepEqual(f.service.list().endpoints[0].models, input.models);
  } finally {
    await f.close();
  }
});

test("Responses capability reads stay bound to the configured endpoint and discard ambiguous metadata", async () => {
  let now = 0,
    calls = 0;
  const request = async (url, options) => {
    calls += 1;
    assert.equal(options.method, "GET");
    assert.equal(options.redirect, "manual");
    assert.equal(url, "https://endpoint.invalid/v1/models");
    assert.equal(
      options.headers.authorization,
      calls === 1 ? "Bearer fixture-key" : "Bearer next-key",
    );
    return Response.json({
      data: [
        { id: "actual", reasoning: { supported_efforts: ["low", "max", "none"], mandatory: true } },
        { id: "unknown", reasoning: true },
        { id: "fixed", supported_efforts: [] },
        { id: "duplicate", supported_efforts: ["low"] },
        { id: "duplicate", supported_efforts: ["max"] },
      ],
    });
  };
  const read = createCustomResponseReasoningReader({
    readCredential: async (ref) => ref,
    now: () => now,
    request,
  });
  const provider = {
    id: "fixture",
    kind: "custom-responses",
    baseUrl: "https://endpoint.invalid/v1",
    credentialRef: "fixture-key",
    models: ["actual", "unknown", "fixed", "duplicate"],
  };
  const [a, b] = await Promise.all([read(provider), read(provider)]);
  assert.deepEqual(
    a,
    new Map([
      ["actual", ["low", "max"]],
      ["unknown", null],
      ["fixed", []],
      ["duplicate", []],
    ]),
  );
  assert.strictEqual(a, b);
  assert.equal(calls, 1);
  await read({ ...provider, credentialRef: "next-key" });
  assert.equal(calls, 2);
  now += 5 * 60_000 + 1;
  await read({ ...provider, credentialRef: "next-key" });
  assert.equal(calls, 3);
  assert.deepEqual(
    knownEndpointReasoningOptions("https://token-plan-cn.xiaomimimo.com/v1", "mimo-v2.6-flash"),
    ["none", "high"],
  );
  assert.equal(
    knownEndpointReasoningOptions(
      "https://token-plan-cn.xiaomimimo.com/v1",
      "mimo-v2.6-flash",
      "chat-completions",
    ),
    null,
  );
  assert.deepEqual(
    knownEndpointReasoningOptions(
      "https://developer.amd.com.cn/radeon/api/v1",
      "GLM-5.3-Flash",
      "chat-completions",
    ),
    ["low", "medium", "high"],
  );
  assert.deepEqual(
    knownEndpointReasoningOptions(
      "https://developer.amd.com.cn/radeon/api/v1",
      "MiMo-V2.6-Flash",
      "chat-completions",
    ),
    [],
  );
  assert.equal(
    knownEndpointReasoningOptions("https://developer.amd.com.cn/radeon/api/v1", "GLM-5.3-Flash"),
    null,
  );
  assert.equal(
    knownEndpointReasoningOptions(
      "https://developer.amd.com.cn.other.invalid/radeon/api/v1",
      "DeepSeek-V4.1-Flash",
      "chat-completions",
    ),
    null,
  );
});

test("OpenAI Responses discovers reasoning models from an ID-only catalog without inheriting other transports", async () => {
  const levels = ["low", "medium", "high", "xhigh", "max"];
  const models = ["gpt-6.3-astra", "gpt-6.2-astra", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6-luna"];
  const url = "https://api.openai.com/v1";
  for (const id of models) {
    assert.deepEqual(
      responseReasoningOptions(url, id),
      models.indexOf(id) < 3 ? levels : ["none", ...levels],
    );
    assert.equal(knownEndpointReasoningOptions(url, id, "chat-completions"), null);
  }
  for (const root of [
    "https://api.openai.com.invalid/v1",
    "http://api.openai.com/v1",
    "https://api.openai.com:8443/v1",
    "https://api.openai.com/v2",
    "https://relay.invalid/v1",
  ]) {
    assert.equal(responseReasoningOptions(root, models[0]), null);
  }
  assert.equal(responseReasoningOptions(url, "gpt-6.3-astra-custom"), null);
  assert.equal(
    runtimeProviderBaseUrl({ kind: "custom-responses", baseUrl: "https://api.openai.com" }),
    url,
  );
  const ids = [...models, "text-embedding-3-large", "unknown"];
  const discovered = await discoverCustomResponseModels(
    { baseUrl: "https://api.openai.com/", apiKey: input.apiKey },
    async (target, init) => {
      assert.equal(target, url + "/models");
      assert.equal(init.method, "GET");
      assert.equal(init.headers.authorization, "Bearer " + input.apiKey);
      return Response.json({
        data: ids.map((id) => ({ id, object: "model", owned_by: "openai" })),
      });
    },
  );
  const result = validateCustomEndpointResult("provider.endpoints.discover", discovered);
  assert.deepEqual(result.models, ids);
  assert.deepEqual(result.suggestedModels, models);
  assert.throws(() =>
    validateCustomEndpointResult("provider.endpoints.discover", {
      ...discovered,
      suggestedModels: ["outside-catalog"],
    }),
  );
  assert.equal(JSON.stringify(result).includes(input.apiKey), false);
});

test("explicit effort lists and opt-outs win over official fallbacks and ambiguous rows", async () => {
  const data = [
    { id: "gpt-6.3-astra", capabilities: { reasoning: false } },
    { id: "gpt-6.2-astra", supported_efforts: [] },
    { id: "gpt-6.2-sol", supported_efforts: ["low"] },
    { id: "gpt-6.2-sol", supported_efforts: ["high"] },
    {
      id: "other-model",
      capabilities: {
        supported_reasoning_efforts: [{ effort: "low" }, { reasoning_effort: "high" }],
      },
    },
  ];
  const result = await discoverCustomResponseModels(
    { baseUrl: "https://api.openai.com/v1" },
    async () => Response.json({ data }),
  );
  assert.deepEqual(result.suggestedModels, ["other-model"]);
});

test("a slower remote-only catalog still supplies the declared effort levels after save", async () => {
  const read = createCustomResponseReasoningReader({
    request: async (_url, { signal }) => {
      await require("node:timers/promises").setTimeout(1050, undefined, { signal });
      return Response.json({ data: [{ id: "remote-only", supported_efforts: ["low", "high"] }] });
    },
  });
  const catalog = await read({
    id: "slow",
    kind: "custom-responses",
    baseUrl: input.baseUrl,
    models: ["remote-only"],
  });
  assert.deepEqual(catalog?.get("remote-only"), ["low", "high"]);
});

test("a new endpoint cannot borrow an existing key or overwrite a colliding provider", async () => {
  const f = fixture(),
    oldFetch = globalThis.fetch;
  try {
    await f.profileServiceController.open();
    const create = { ...input, baseUrl: "https://api.openai.com", creationId: "new-form" };
    await f.service.save(null, create);
    const saved = f.productStore.getModelProvider(create.id);
    assert.equal(saved.baseUrl, "https://api.openai.com/v1");
    globalThis.fetch = async (_url, init) => {
      assert.equal(init.headers.authorization, undefined);
      return Response.json({ data: ["gpt-6.3-astra"] });
    };
    const discovery = await f.service.discover(null, { ...create, apiKey: undefined });
    assert.deepEqual(discovery.suggestedModels, ["gpt-6.3-astra"]);
    await assert.rejects(f.service.save(null, { ...create, apiKey: "replacement" }), {
      code: "CUSTOM_ENDPOINT_REJECTED",
    });
    assert.deepEqual(f.productStore.getModelProvider(create.id), saved);
    assert.equal(f.secrets.size, 1);
  } finally {
    globalThis.fetch = oldFetch;
    await f.close();
  }
});

test("a failed create can only be retried by the original form while its revision is current", async () => {
  const f = fixture();
  try {
    await f.profileServiceController.open();
    const create = { ...input, creationId: "first-form" };
    const validate = f.providerService.protocolValidator;
    f.providerService.protocolValidator = async () => {
      throw new Error("validation failed");
    };
    await assert.rejects(f.service.save(null, create), /validation failed/);
    f.providerService.protocolValidator = validate;
    await assert.rejects(f.service.save(null, { ...create, creationId: "other-form" }), {
      code: "CUSTOM_ENDPOINT_REJECTED",
    });
    await f.service.save(null, create);
    assert.equal(f.productStore.getModelProvider(input.id).validationStatus, "protocol_valid");
  } finally {
    await f.close();
  }
});

// Anything older than Product 15 (e.g. the schema 9/10 era) is refused.
test("retired Product schemas are refused instead of being read", async () => {
  for (const retired of [9, 10, LEGACY_SCHEMA_VERSION - 1]) {
    const f = fixture();
    try {
      f.productStore.close();
      const snapshot = JSON.parse(fs.readFileSync(f.paths.stateSnapshotPath, "utf8"));
      snapshot.schemaVersion = retired;
      snapshot.checksum = snapshotChecksum(snapshot);
      fs.writeFileSync(f.paths.stateSnapshotPath, JSON.stringify(snapshot));
      assert.throws(() => f.productStore.open(), { code: "STORE_SCHEMA_UNSUPPORTED" });
    } finally {
      await f.close();
    }
  }
});

test("shared endpoint CRUD persists all selected models, keeps an omitted key and never replaces the default source", async () => {
  const f = fixture();
  const profileOf = (id) => f.productStore.getAgentProfile(id);
  try {
    await f.profileServiceController.open();
    const first = await f.service.save(null, input);
    assert.equal(first.endpoints.length, 1);
    assert.deepEqual(first.endpoints[0].models, input.models);
    assert.equal(first.endpoints[0].hasApiKey, true);
    assert.equal(first.endpoints[0].isCurrent, false);
    assert.deepEqual(first.endpoints[0].activeIn, []);
    assert.equal(first.form.firstModelIsDefault, false);
    assert.equal(JSON.stringify(first).includes(input.apiKey), false);
    assert.deepEqual(validateCustomEndpointResult("provider.endpoints.save", first), first);
    assert.equal(
      profileOf(DEFAULT_AGENT_PROFILE_ID).providerRef,
      null,
      "saving never replaces the default source",
    );
    const originalKey = f.productStore.getModelProvider(input.id).credentialRef;
    await f.service.save(null, {
      ...input,
      apiKey: undefined,
      models: ["model-b", "model-c"],
      model: "model-b",
    });
    assert.equal(f.productStore.getModelProvider(input.id).credentialRef, originalKey);
    assert.equal(profileOf(DEFAULT_AGENT_PROFILE_ID).providerRef, null);
    // Choosing an endpoint as default is explicit. A later save keeps that
    // default model while the endpoint still offers it, else its first model.
    await f.profileServiceController.handle("profile.bind", {
      operationId: "choose-endpoint-default",
      profileId: DEFAULT_AGENT_PROFILE_ID,
      providerRef: input.id,
      defaultModel: "model-c",
      createdAt: Date.now(),
    });
    await f.service.save(null, {
      ...input,
      apiKey: undefined,
      models: ["model-c", "model-d"],
      model: "model-c",
    });
    assert.equal(profileOf(DEFAULT_AGENT_PROFILE_ID).defaultModel, "model-c");
    await f.service.save(null, {
      ...input,
      apiKey: undefined,
      models: ["model-d"],
      model: "model-d",
    });
    assert.equal(profileOf(DEFAULT_AGENT_PROFILE_ID).providerRef, input.id);
    assert.equal(profileOf(DEFAULT_AGENT_PROFILE_ID).defaultModel, "model-d");
    const other = {
      ...profileOf(DEFAULT_AGENT_PROFILE_ID),
      id: "endpoint-profile-two",
      agentId: "endpoint-agent-two",
      name: "Second",
      runtimeProfileId: "endpoint-runtime-two",
      isDefault: false,
      providerRef: null,
      defaultModel: null,
    };
    f.productStore.putAgentProfile(other);
    await f.service.save(other.id, { ...input, id: "custom-two", name: "custom two" });
    assert.equal(profileOf(other.id).providerRef, null);
    assert.equal(f.service.list(other.id).endpoints.length, 2);
    await f.profileServiceController.handle("profile.bind", {
      operationId: "choose-second-model",
      profileId: other.id,
      providerRef: "custom-two",
      defaultModel: "model-b",
      createdAt: Date.now(),
    });
    // A signed-out ChatGPT catalog never hides endpoints; each row names its
    // source (absent = the Profile default source).
    const rows = [];
    let cursor = null;
    do {
      const page = await f.profileServiceController.handle("profile.models.list", {
        profileId: other.id,
        cursor,
        limit: 1,
      });
      rows.push(...page.models);
      cursor = page.nextCursor;
    } while (cursor);
    assert.deepEqual(
      rows.map((row) => [row.modelProviderRef ?? null, row.id, row.isDefault, row.sourceName]),
      [
        ["custom-one", "model-d", false, "custom one"],
        [null, "model-a", false, "custom two"],
        [null, "model-b", true, "custom two"],
      ],
    );
    // One Codex process declares ChatGPT (process default) and every endpoint.
    const bridge = new ProviderRuntimeBridge({
      productStore: f.productStore,
      secretStore: f.service.secretStore,
      configWriter: { overlay: () => ({ args: [] }) },
    });
    const runtime = await bridge.prepareRuntime({
      runtimeProfileId: other.runtimeProfileId,
      runtimeAccountId: other.runtimeAccountId,
    });
    assert.equal(runtime.runtimeConfig.provider, null);
    assert.deepEqual(
      runtime.runtimeConfig.extraProviders.map((entry) => [entry.id, entry.model]),
      [
        ["custom-one", "model-d"],
        ["custom-two", "model-a"],
      ],
    );
    assert.equal(Object.keys(runtime.spawnEnv).length, 2);
    assert.equal(runtime.registeredSecrets.length, 1, "both fixture endpoints share one key value");
    runtime.assertCurrent();
    await f.service.save(null, {
      ...input,
      apiKey: undefined,
      models: ["model-d", "model-e"],
      model: "model-d",
    });
    assert.throws(
      () => runtime.assertCurrent(),
      { code: "EXECUTION_CONTRACT_STALE" },
      "an endpoint change retires the host",
    );
    f.productStore.close();
    f.productStore.open();
    assert.deepEqual(
      f.service.list(other.id).endpoints.find((item) => item.id === input.id).models,
      ["model-d", "model-e"],
    );
    await f.service.remove(other.id, "custom-two");
    assert.equal(profileOf(other.id).providerRef, null);
    assert.equal(profileOf(DEFAULT_AGENT_PROFILE_ID).providerRef, input.id);
    assert.equal(f.secrets.size, 1);
  } finally {
    await f.close();
  }
});

test("invalid endpoint edits do not overwrite existing configuration", async () => {
  const f = fixture();
  try {
    await f.profileServiceController.open();
    await f.service.save(null, input);
    const baseline = f.productStore.getModelProvider(input.id);
    for (const patch of [
      { api: "openai-completions" },
      { models: [] },
      { id: "../bad" },
      { baseUrl: "https://other.example/v1/responses" },
      { models: ["model-a", "x".repeat(513)] },
    ]) {
      await assert.rejects(f.service.save(null, { ...input, ...patch }));
      assert.deepEqual(f.productStore.getModelProvider(input.id), baseline);
    }
  } finally {
    await f.close();
  }
});

test("adding /v1 to the official OpenAI root preserves the saved key and selected models", async () => {
  const f = fixture();
  try {
    await f.profileServiceController.open();
    const previous = { ...input, baseUrl: "https://api.openai.com" };
    await f.service.save(null, previous);
    const before = f.productStore.getModelProvider(input.id);
    const corrected = { ...previous, baseUrl: "https://api.openai.com/v1/", apiKey: undefined };
    const result = await f.service.save(null, corrected);
    assert.equal(result.endpoints[0].baseUrl, "https://api.openai.com/v1");
    assert.deepEqual(result.endpoints[0].models, input.models);
    assert.equal(result.endpoints[0].hasApiKey, true);
    assert.equal(JSON.stringify(result).includes(input.apiKey), false);

    f.productStore.close();
    f.productStore.open();
    const saved = f.productStore.getModelProvider(input.id);
    assert.equal(saved.baseUrl, "https://api.openai.com/v1");
    assert.equal(saved.credentialRef, before.credentialRef);
    assert.equal(saved.validationStatus, "protocol_valid");
    assert.equal(f.secrets.size, 1);
  } finally {
    await f.close();
  }
});

test("editing the path or host keeps the saved key unless a replacement is entered", async () => {
  const f = fixture();
  try {
    await f.profileServiceController.open();
    await f.service.save(null, input);
    const originalRef = f.productStore.getModelProvider(input.id).credentialRef;
    assert.ok(originalRef);
    for (const baseUrl of ["https://gateway.example/v2", "https://other.example/v1"]) {
      const updated = await f.service.save(null, { ...input, baseUrl, apiKey: undefined });
      assert.equal(updated.endpoints[0].baseUrl, baseUrl);
      assert.equal(updated.endpoints[0].hasApiKey, true);
      assert.deepEqual(updated.endpoints[0].models, input.models);
      assert.equal(f.productStore.getModelProvider(input.id).credentialRef, originalRef);
      assert.equal(f.secrets.size, 1);
    }

    f.productStore.close();
    f.productStore.open();
    assert.equal(f.productStore.getModelProvider(input.id).credentialRef, originalRef);
    assert.equal(f.productStore.getModelProvider(input.id).baseUrl, "https://other.example/v1");
    const updated = await f.service.save(null, {
      ...input,
      baseUrl: "https://another.example/v1",
      apiKey: "fixture-replacement-key",
    });
    assert.equal(updated.endpoints[0].baseUrl, "https://another.example/v1");
    assert.notEqual(f.productStore.getModelProvider(input.id).credentialRef, originalRef);
    assert.equal(f.secrets.size, 1);
  } finally {
    await f.close();
  }
});

test("catalog preview keeps the saved key bound to the saved endpoint until the edit is applied", async () => {
  const f = fixture();
  const oldFetch = globalThis.fetch;
  try {
    await f.profileServiceController.open();
    await f.service.save(null, { ...input, baseUrl: "https://api.openai.com" });
    const baseline = f.productStore.getModelProvider(input.id);
    const requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push({
        url,
        authorization: options.headers.authorization,
        redirect: options.redirect,
      });
      return options.headers.authorization
        ? Response.json({ data: [{ id: "model-a" }] })
        : new Response(null, { status: 401 });
    };
    const discover = (baseUrl) => f.service.discover(null, { id: input.id, baseUrl });
    assert.deepEqual((await discover("https://api.openai.com/v1")).models, ["model-a"]);
    assert.deepEqual(requests.shift(), {
      url: "https://api.openai.com/v1/models",
      authorization: `Bearer ${input.apiKey}`,
      redirect: "manual",
    });
    assert.deepEqual(f.productStore.getModelProvider(input.id), baseline);

    for (const baseUrl of [
      "https://other.example/v1",
      "https://api.openai.com/v2",
      "http://api.openai.com/v1",
      "https://api.openai.com:8443/v1",
    ]) {
      assert.equal((await discover(baseUrl)).code, "catalog_after_save");
      assert.equal(requests.shift().authorization, undefined);
      assert.deepEqual(f.productStore.getModelProvider(input.id), baseline);
    }
    await f.service.save(null, {
      ...input,
      baseUrl: "https://other.example/v1",
      apiKey: undefined,
    });
    assert.deepEqual((await discover("https://other.example/v1")).models, ["model-a"]);
    assert.equal(requests.shift().authorization, `Bearer ${input.apiKey}`);
  } finally {
    globalThis.fetch = oldFetch;
    await f.close();
  }
});

test("discovery keeps stored credentials in the Service and sends them only to an authorized URL", async () => {
  const f = fixture();
  const oldFetch = globalThis.fetch;
  try {
    await f.profileServiceController.open();
    await f.service.save(null, input);
    const requests = [];
    globalThis.fetch = async (url, options) => {
      requests.push({ url, authorization: options.headers.authorization });
      return new Response(JSON.stringify({ data: [{ id: "model-a" }] }));
    };
    await f.service.discover(null, { id: input.id, baseUrl: input.baseUrl });
    await f.service.discover(null, { id: input.id, baseUrl: "https://other.example/v1" });
    assert.equal(requests[0].authorization, `Bearer ${input.apiKey}`);
    assert.equal(requests[1].authorization, undefined);
  } finally {
    globalThis.fetch = oldFetch;
    await f.close();
  }
});
