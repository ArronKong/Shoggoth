"use strict";
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { CustomEndpointService } = require("../app/agent-service/custom-endpoint-service");
const { CodexRuntimeAdapter } = require("../app/agent-service/codex-runtime-adapter");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { SERVICE_PROTOCOL_VERSION } = require("../app/agent-service/service-protocol-version");

const CUSTOM_MODEL = "anthropic/fixture-custom-model";
const GPT_MODEL = "gpt-fixture";
// A GPT model chosen from the menu that later leaves Codex's own catalog. The
// adapter's local reasoning-effort lookup then fails before any turn/start,
// which proves the new native session is still empty.
const VANISHING_MODEL = "gpt-vanishing";
async function request(f, method, params) {
  return requestService(
    f.paths,
    { version: SERVICE_PROTOCOL_VERSION, token: readClientToken(f.paths), method, params },
    { timeoutMs: 20_000 },
  );
}
// A model choice names its source; endpoint models are offered with theirs.
async function select(f, sessionKey, model) {
  const session = f.service.chatSessionStore.getSession(sessionKey);
  return request(f, "chat.session.runtime.model.set", {
    profileId: f.profile.id,
    sessionKey,
    bindingId: f.binding("codex").id,
    revision: session.revision,
    model,
    acceptAdjustments: true,
    ...(model === CUSTOM_MODEL ? { modelProviderRef: "fixture-endpoint" } : {}),
  });
}
const catalog = (models) => async () => ({
  data: models.map((model, index) => ({
    model,
    displayName: model,
    description: "",
    isDefault: index === 0,
    hidden: false,
    defaultReasoningEffort: "medium",
  })),
  nextCursor: null,
});
async function addEndpoint(f) {
  f.service.providerService.protocolValidator = async () => ({ parsedBy: "fixture" });
  f.endpoints = new CustomEndpointService({
    productStore: f.service.productStore,
    secretStore: f.service.secretStore,
    providerService: f.service.providerService,
    profileServiceController: f.service.profileServiceController,
  });
  await f.endpoints.save(f.profile.id, {
    id: "fixture-endpoint",
    name: "fixture endpoint",
    baseUrl: "https://endpoint.example.invalid/v1",
    api: "openai-responses",
    models: [CUSTOM_MODEL],
    apiKey: "fixture-endpoint-secret",
  });
}
async function openFailedTurnFixture({ legacy = false, unreadable = false } = {}) {
  const f = await openHandoffFixture({
    catalogs: { codex: ["fixture-model", GPT_MODEL, VANISHING_MODEL] },
  });
  try {
    const session = f.createSession();
    await f.complete(
      await f.send(session.sessionKey, "original-history", "PRESERVE ORIGINAL HISTORY"),
    );
    const raw = f.transport.hosts.get("codex");
    raw.modelList = catalog(["fixture-model", GPT_MODEL, VANISHING_MODEL]);
    // Retire the native session so the failing turn starts a fresh one (a pick
    // on a conversation with a native session waits for the next send).
    await addEndpoint(f);
    const bound = f.service.chatSessionStore.getSession(session.sessionKey);
    f.service.chatSessionStore.switchRuntime(session.sessionKey, {
      bindingId: bound.runtimeBindingId,
      revision: bound.revision,
      clearModelOverride: false,
    });
    await select(f, session.sessionKey, VANISHING_MODEL);
    raw.modelList = catalog(["fixture-model", GPT_MODEL]);
    if (unreadable) raw.unreadableFreshThreadUntilTurnStart = true;
    const completeBinding = f.service.chatSessionStore.completeBinding;
    if (legacy) {
      // Persist the state written by older builds: session created, binding only
      // completed after turn/start. The local catalog error leaves it pending.
      f.service.chatSessionStore.completeBinding = () =>
        f.service.chatSessionStore.getSession(session.sessionKey);
    }
    let failed;
    try {
      failed = await f.send(session.sessionKey, "failed-vanished-model");
    } finally {
      f.service.chatSessionStore.completeBinding = completeBinding;
    }
    assert.equal(failed.status, "failed", failed.errorCode);
    assert.equal(failed.errorCode, "RUNTIME_MODEL_CATALOG_INVALID");
    assert.equal(
      raw.turnStartCalls,
      1,
      "the local catalog failure happened before any new native turn",
    );
    return { f, session, raw, failed };
  } catch (error) {
    await f.close();
    throw error;
  }
}

test("a turn that failed before dispatch retains its completed native session binding and permits another model", async () => {
  const { f, session, raw, failed } = await openFailedTurnFixture();
  try {
    assert.equal(f.service.chatSessionStore.getSession(session.sessionKey).status, "ready");
    assert.equal(f.service.chatSessionStore.getBinding(session.sessionKey).state, "bound");
    const starts = raw.threadStartCalls,
      turns = raw.turnStartCalls,
      resumes = raw.resumeCalls;
    const failedBinding = f.service.chatSessionStore.getSession(session.sessionKey);
    const selected = await select(f, session.sessionKey, GPT_MODEL);
    assert.equal(selected.model, GPT_MODEL);
    const queued = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(queued.status, "ready", "the pick waits for the next send");
    assert.equal(queued.runtimeSessionId, failedBinding.runtimeSessionId);
    assert.equal(queued.nextRuntimeSelection.model, GPT_MODEL);
    assert.equal(queued.id, session.id);
    assert.equal(raw.threadStartCalls, starts);
    assert.equal(raw.turnStartCalls, turns);
    assert.equal(
      raw.resumeCalls,
      resumes,
      "model selection must not resume or resend the failed request",
    );
    await f.send(session.sessionKey, "failed-vanished-model");
    assert.equal(raw.turnStartCalls, turns, "the failed operation stays idempotent");
    assert.equal(f.service.workRunCoordinator.getRun(failed.id).status, "failed");
    const next = await f.send(session.sessionKey, "explicit-gpt-send");
    assert.equal(next.status, "running", next.errorCode);
    const saved = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(
      saved.retiredRuntimeSessions.length,
      2,
      "the send retires the failed turn's native session",
    );
    assert.equal(
      saved.retiredRuntimeSessions.at(-1).runtimeSessionId,
      failedBinding.runtimeSessionId,
    );
    assert.equal(raw.lastTurnStartParams.model, GPT_MODEL);
    assert.equal(raw.lastTurnStartParams.effort, "medium");
    await f.complete(next, "GPT ANSWER");
    const events = f.service.transcriptStore.listEvents(session.profileId, session.id);
    assert.ok(events.some((event) => event.content?.text === "PRESERVE ORIGINAL HISTORY"));
    assert.ok(events.some((event) => event.content?.text === "GPT ANSWER"));
  } finally {
    await f.close();
  }
});

for (const unreadable of [false, true]) {
  test(
    "legacy pending binding of a failed turn is reconciled by observation without dispatch; unreadable=" +
      unreadable,
    async () => {
      const { f, session, raw } = await openFailedTurnFixture({ legacy: true, unreadable });
      try {
        assert.equal(f.service.chatSessionStore.getSession(session.sessionKey).status, "binding");
        const pending = f.service.chatSessionStore.getBinding(session.sessionKey);
        const native = raw.threads.find((thread) => thread.threadSource === pending.threadSource);
        assert.ok(native);
        const counts = [raw.threadStartCalls, raw.turnStartCalls, raw.resumeCalls];
        await select(f, session.sessionKey, GPT_MODEL);
        const saved = f.service.chatSessionStore.getSession(session.sessionKey);
        // Observation confirms the native session; the pick then waits for the next send.
        assert.equal(saved.status, "ready");
        assert.equal(saved.runtimeSessionId, native.id);
        assert.equal(saved.nextRuntimeSelection.model, GPT_MODEL);
        assert.notEqual(
          f.service.chatSessionStore.getBinding(session.sessionKey)?.state,
          "pending",
        );
        assert.deepEqual([raw.threadStartCalls, raw.turnStartCalls, raw.resumeCalls], counts);
        assert.ok(
          f.service.transcriptStore
            .listEvents(session.profileId, session.id)
            .some((event) => event.content?.text === "PRESERVE ORIGINAL HISTORY"),
        );
      } finally {
        await f.close();
      }
    },
  );
}

test("complete absence of a pending native session permits recovery without creating a session", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: [GPT_MODEL] } });
  try {
    const session = f.createSession();
    f.service.chatSessionStore.requestBinding(
      session.sessionKey,
      "fixture-missing-binding",
      Date.now(),
    );
    await select(f, session.sessionKey, GPT_MODEL);
    const saved = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(saved.status, "draft");
    assert.equal(saved.modelOverride, GPT_MODEL);
    const raw = f.transport.hosts.get("codex");
    assert.equal(raw.threadStartCalls, 0);
    assert.equal(raw.turnStartCalls, 0);
    assert.equal(raw.resumeCalls, 0);
  } finally {
    await f.close();
  }
});

for (const condition of [
  "list-failed",
  "partial-history",
  "active-native-turn",
  "acceptance-unknown",
]) {
  test(
    "unconfirmed pending binding remains intact with a specific public error: " + condition,
    async () => {
      const { f, session, raw, failed } = await openFailedTurnFixture({ legacy: true });
      try {
        const before = f.service.chatSessionStore.getSession(session.sessionKey);
        const binding = f.service.chatSessionStore.getBinding(session.sessionKey);
        const native = raw.threads.find((thread) => thread.threadSource === binding.threadSource);
        if (condition === "list-failed")
          raw.threadList = async () => {
            throw new Error("private upstream diagnostic");
          };
        if (condition === "partial-history")
          native.turns = [{ id: "partial", status: "completed", itemsView: "summary", items: [] }];
        if (condition === "active-native-turn")
          native.turns = [{ id: "active", status: "inProgress", items: [] }];
        if (condition === "acceptance-unknown")
          f.service.productStore.putWorkRun({
            ...failed,
            eventSeq: failed.eventSeq + 1,
            errorCode: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
          });
        await assert.rejects(
          select(f, session.sessionKey, GPT_MODEL),
          (error) =>
            error.code === "CHAT_RUNTIME_SWITCH_PENDING" &&
            !error.message.includes("private upstream diagnostic"),
        );
        assert.deepEqual(f.service.chatSessionStore.getSession(session.sessionKey), before);
        assert.deepEqual(f.service.chatSessionStore.getBinding(session.sessionKey), binding);
        assert.equal(raw.turnStartCalls, 1);
      } finally {
        await f.close();
      }
    },
  );
}

test("custom Responses inherits provider reasoning settings without looking up the custom model in the GPT catalog", async () => {
  const calls = [];
  const host = {
    modelProviderKind: "custom-responses",
    modelList: async () => {
      throw new Error("custom model is not in the GPT catalog");
    },
    turnStart: async (params) => {
      calls.push(params);
      return { turn: { id: "fixture-turn" } };
    },
  };
  const adapter = new CodexRuntimeAdapter({ runtimePool: { get: async () => host } });
  const handle = await adapter.acquire({
    runtime: "codex",
    runtimeProfileId: "fixture-profile",
    runtimeAccountId: "fixture-account",
  });
  for (const operationId of ["first", "second"])
    await handle.turnStart({
      sessionId: "fixture-session",
      model: CUSTOM_MODEL,
      prompt: "fixture",
      operationId,
      thinkingLevel: null,
      serviceTier: null,
    });
  assert.equal(calls.length, 2);
  assert.ok(calls.every((params) => !Object.hasOwn(params, "effort")));
  assert.ok(calls.every((params) => params.model === CUSTOM_MODEL));
});

test("selecting a configured model only reads that source and rejects models from another source", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: [GPT_MODEL] } });
  const originalFetch = globalThis.fetch;
  try {
    const session = f.createSession();
    const binding = f.binding("codex");
    const handle = await f.service.runtimeManager.acquire({
      runtime: binding.runtime,
      runtimeProfileId: binding.runtimeProfileId,
      runtimeAccountId: binding.runtimeAccountId,
    });
    const chatGptReads = [];
    for (const method of ["accountRead", "modelList"])
      handle.host[method] = async () => {
        chatGptReads.push(method);
        throw new Error("ChatGPT is unavailable");
      };
    await addEndpoint(f);
    await f.endpoints.save(f.profile.id, {
      id: "other-endpoint",
      name: "Another endpoint",
      baseUrl: "https://other.example.invalid/v1",
      models: [GPT_MODEL],
    });
    const requests = [];
    globalThis.fetch = async (url) => {
      requests.push(String(url));
      return Response.json({ data: [{ id: CUSTOM_MODEL }] });
    };
    const selected = await select(f, session.sessionKey, CUSTOM_MODEL);
    assert.equal(selected.model, CUSTOM_MODEL);
    assert.equal(selected.modelProviderRef, "fixture-endpoint");
    const saved = f.service.chatSessionStore.getSession(session.sessionKey);
    await assert.rejects(
      request(f, "chat.session.runtime.model.set", {
        profileId: f.profile.id,
        sessionKey: session.sessionKey,
        bindingId: binding.id,
        model: GPT_MODEL,
        modelProviderRef: "fixture-endpoint",
        revision: saved.revision,
        acceptAdjustments: true,
      }),
      { code: "MODEL_ROUTE_UNSUPPORTED" },
    );
    assert.deepEqual(f.service.chatSessionStore.getSession(session.sessionKey), saved);
    assert.deepEqual(chatGptReads, []);
    assert.deepEqual(requests, ["https://endpoint.example.invalid/v1/models"]);
  } finally {
    globalThis.fetch = originalFetch;
    await f.close();
  }
});

test("same-named GPT and custom models validate and execute the selected source's own effort", async () => {
  const model = "DeepSeek-V4.1-Flash";
  const f = await openHandoffFixture({ catalogs: { codex: [model] } });
  try {
    const session = f.createSession();
    await request(f, "profile.binding.models.list", {
      profileId: f.profile.id,
      bindingId: f.binding("codex").id,
      cursor: null,
      limit: 100,
    });
    const raw = f.transport.hosts.get("codex");
    raw.modelList = async () => ({
      data: [
        {
          model,
          displayName: model,
          description: "",
          isDefault: true,
          hidden: false,
          supportedReasoningEfforts: [{ reasoningEffort: "ultra" }],
          defaultReasoningEffort: "ultra",
        },
      ],
      nextCursor: null,
    });
    f.service.providerService.protocolValidator = async () => ({ parsedBy: "fixture" });
    // A saved endpoint without credentials is valid; the mocked runtime
    // receives the turn. This test's Service uses a synthetic /models response.
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url) !== "https://developer.amd.com.cn/radeon/api/v1/models")
        throw new Error("Unexpected network request");
      assert.equal(init.method, "GET");
      return Response.json({
        data: [{ id: model, reasoning: { supported_efforts: ["low", "max"] } }],
      });
    };
    try {
      const endpoints = new CustomEndpointService({
        productStore: f.service.productStore,
        secretStore: f.service.secretStore,
        providerService: f.service.providerService,
        profileServiceController: f.service.profileServiceController,
      });
      await endpoints.save(f.profile.id, {
        id: "fixture-amd",
        name: "Fixture AMD",
        baseUrl: "https://developer.amd.com.cn/radeon/api/v1",
        models: [model],
      });
      const bindingId = f.binding("codex").id;
      const page = await request(f, "profile.binding.models.list", {
        profileId: f.profile.id,
        bindingId,
        cursor: null,
        limit: 100,
      });
      assert.deepEqual(
        page.models
          .filter((entry) => entry.id === model)
          .map((entry) => [entry.sourceProviderRef, entry.capabilities?.thinkingOptions]),
        [
          ["@chatgpt", ["ultra"]],
          ["fixture-amd", ["low", "max"]],
        ],
      );
      const set = (thinkingLevel) =>
        request(f, "chat.session.settings.set", {
          sessionKey: session.sessionKey,
          patch: { thinkingLevel },
        });
      const selectSource = (modelProviderRef) =>
        request(f, "chat.session.runtime.model.set", {
          profileId: f.profile.id,
          sessionKey: session.sessionKey,
          bindingId,
          model,
          modelProviderRef,
          revision: f.service.chatSessionStore.getSession(session.sessionKey).revision,
          acceptAdjustments: true,
        });
      await selectSource("@chatgpt");
      await set("ultra");
      await selectSource("fixture-amd");
      assert.equal(
        f.service.chatSessionStore.getSession(session.sessionKey).modelSettings.thinkingLevel,
        "max",
      );
      await assert.rejects(set("ultra"), { code: "CHAT_SESSION_MODEL_SETTINGS_INVALID" });
      await set("low");
      const run = await f.send(session.sessionKey, "verified-thinking");
      assert.equal(run.status, "running", run.errorCode);
      assert.equal(raw.lastTurnStartParams.model, model);
      assert.equal(raw.lastTurnStartParams.effort, "low");
      await f.complete(run);
    } finally {
      globalThis.fetch = originalFetch;
    }
  } finally {
    await f.close();
  }
});

test("existing OpenAI API endpoint exposes its own efforts and dispatches the chosen level to Codex", async () => {
  const model = "gpt-6.3-astra",
    provider = "fixture-openai";
  const f = await openHandoffFixture({ catalogs: { codex: [model] } });
  const originalFetch = globalThis.fetch;
  try {
    const session = f.createSession();
    const bindingId = f.binding("codex").id;
    const calls = [];
    globalThis.fetch = async (url, init) => {
      calls.push([String(url), init.method]);
      return Response.json({
        data: [
          { id: model },
          { id: "gpt-6.2-sol", reasoning: false },
          { id: "gpt-6.1-terra", supported_efforts: ["low", "high"] },
        ],
      });
    };
    f.service.providerService.protocolValidator = async () => ({ parsedBy: "fixture" });
    await request(f, "provider.endpoints.save", {
      profileId: f.profile.id,
      endpoint: {
        id: provider,
        name: "openai api",
        baseUrl: "https://api.openai.com/v1",
        models: [model, "gpt-6.2-sol", "gpt-6.1-terra"],
      },
    });
    const page = await request(f, "profile.binding.models.list", {
      profileId: f.profile.id,
      bindingId,
      cursor: null,
      limit: 100,
    });
    assert.deepEqual(
      page.models
        .filter((row) => row.sourceProviderRef === provider)
        .map((row) => row.capabilities?.thinkingOptions),
      [["low", "medium", "high", "xhigh", "max"], undefined, ["low", "high"]],
    );
    await request(f, "chat.session.runtime.model.set", {
      profileId: f.profile.id,
      sessionKey: session.sessionKey,
      bindingId,
      model,
      modelProviderRef: provider,
      revision: f.service.chatSessionStore.getSession(session.sessionKey).revision,
      acceptAdjustments: true,
    });
    const set = (thinkingLevel) =>
      request(f, "chat.session.settings.set", {
        sessionKey: session.sessionKey,
        patch: { thinkingLevel },
      });
    await assert.rejects(set("none"), { code: "CHAT_SESSION_MODEL_SETTINGS_INVALID" });
    await set("max");
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).modelSettings.thinkingLevel,
      "max",
    );
    const run = await f.send(session.sessionKey, "custom-openai-effort");
    assert.equal(run.status, "running", run.errorCode);
    const turn = f.transport.hosts.get("codex").lastTurnStartParams;
    assert.equal(turn.model, model);
    assert.equal(turn.effort, "max");
    assert.deepEqual(calls, [["https://api.openai.com/v1/models", "GET"]]);
    await f.complete(run);
  } finally {
    globalThis.fetch = originalFetch;
    await f.close();
  }
});

test("a model change during pending binding observation invalidates selection CAS", async () => {
  const { f, session, raw } = await openFailedTurnFixture({ legacy: true });
  try {
    const list = raw.threadList.bind(raw);
    let changed = false;
    raw.threadList = async (params) => {
      if (!changed) {
        changed = true;
        f.service.chatSessionStore.setModelOverride(session.sessionKey, "concurrent-model");
      }
      return list(params);
    };
    await assert.rejects(select(f, session.sessionKey, GPT_MODEL), {
      code: "CHAT_SESSION_REVISION_CONFLICT",
    });
    const current = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(current.status, "binding");
    assert.equal(current.modelOverride, "concurrent-model");
    assert.equal(f.service.chatSessionStore.getBinding(session.sessionKey).state, "pending");
    assert.equal(raw.turnStartCalls, 1);
  } finally {
    await f.close();
  }
});

test("pending binding observation reserves the conversation against a concurrent send", async () => {
  const { f, session, raw } = await openFailedTurnFixture({ legacy: true });
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let observed;
  const started = new Promise((resolve) => {
    observed = resolve;
  });
  try {
    const list = raw.threadList.bind(raw);
    raw.threadList = async (params) => {
      observed();
      await gate;
      return list(params);
    };
    const selecting = select(f, session.sessionKey, GPT_MODEL);
    selecting.catch(() => {});
    await started;
    await assert.rejects(
      f.service.workRunCoordinator.send({
        operationId: "concurrent-send",
        sessionKey: session.sessionKey,
        prompt: "must not be sent",
      }),
      { code: "SESSION_BUSY" },
    );
    assert.equal(f.service.pendingCommandInbox.get("concurrent-send"), null);
    release();
    await selecting;
    assert.equal(raw.turnStartCalls, 1);
    assert.equal(f.service.workRunCoordinator.isSessionBusy(session.sessionKey), false);
  } finally {
    release();
    await f.close();
  }
});

test("source account generation changes during recovery preserve the pending binding", async () => {
  const { f, session, raw } = await openFailedTurnFixture({ legacy: true });
  try {
    const before = f.service.chatSessionStore.getSession(session.sessionKey);
    const admission = f.service.runtimeAccountAdmission;
    const read = admission.read.bind(admission);
    let changed = false;
    admission.read = (id) => {
      const state = read(id);
      return changed ? { ...state, generation: state.generation + 1 } : state;
    };
    const list = raw.threadList.bind(raw);
    raw.threadList = async (params) => {
      const response = await list(params);
      changed = true;
      return response;
    };
    await assert.rejects(select(f, session.sessionKey, GPT_MODEL), {
      code: "ACCOUNT_AUTH_UNKNOWN",
    });
    assert.deepEqual(f.service.chatSessionStore.getSession(session.sessionKey), before);
    assert.equal(raw.turnStartCalls, 1);
  } finally {
    await f.close();
  }
});

function capture(raw) {
  const calls = { starts: [], resumes: [], injected: [] };
  const start = raw.threadStart,
    resume = raw.threadResume.bind(raw),
    inject = raw.threadInjectItems.bind(raw);
  raw.threadStart = async (input) => {
    calls.starts.push(structuredClone(input));
    return start(input);
  };
  raw.threadResume = async (input) => {
    calls.resumes.push(structuredClone(input));
    return resume(input);
  };
  raw.threadInjectItems = async (input) => {
    calls.injected.push(structuredClone(input));
    return inject(input);
  };
  return calls;
}
function moveDefaultToEndpoint(f) {
  f.service.productStore.putAgentProfile({
    ...f.service.productStore.getAgentProfile(f.profile.id),
    providerRef: "fixture-endpoint",
    defaultModel: CUSTOM_MODEL,
  });
}

test("a conversation following the default continues in a fresh native session when the default source changes", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: ["fixture-model", GPT_MODEL] } });
  try {
    await addEndpoint(f);
    const session = f.createSession();
    await f.complete(
      await f.send(session.sessionKey, "first", "PRESERVE ORIGINAL HISTORY"),
      "FIRST ANSWER",
    );
    const bound = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.deepEqual(bound.runtimeModelSource, {
      runtimeSessionId: bound.runtimeSessionId,
      source: "@chatgpt",
    });
    const calls = capture(f.transport.hosts.get("codex"));
    moveDefaultToEndpoint(f);
    const second = await f.send(session.sessionKey, "second", "after the default moved");
    assert.equal(second.status, "running", second.errorCode);
    const renewed = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(renewed.retiredRuntimeSessions.at(-1).runtimeSessionId, bound.runtimeSessionId);
    assert.notEqual(renewed.runtimeSessionId, bound.runtimeSessionId);
    assert.equal(
      calls.resumes.some((input) => input.threadId === bound.runtimeSessionId),
      false,
      "the ChatGPT thread is never resumed on the endpoint",
    );
    assert.equal(calls.starts.length, 1);
    assert.match(calls.starts[0].config.model_provider, /^shoggoth_[0-9a-f]{16}$/u);
    assert.ok(
      JSON.stringify(calls.injected).includes("PRESERVE ORIGINAL HISTORY"),
      "the transcript seeds the new native session",
    );
    await f.complete(second);
    assert.deepEqual(f.service.chatSessionStore.getSession(session.sessionKey).runtimeModelSource, {
      runtimeSessionId: renewed.runtimeSessionId,
      source: "fixture-endpoint",
    });
  } finally {
    await f.close();
  }
});

test("a model picked from the menu keeps its source when the default moves", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: ["fixture-model", GPT_MODEL] } });
  try {
    await addEndpoint(f);
    const session = f.createSession();
    await f.complete(await f.send(session.sessionKey, "first", "hello"));
    const raw = f.transport.hosts.get("codex");
    raw.modelList = catalog(["fixture-model", GPT_MODEL]);
    const picked = await select(f, session.sessionKey, GPT_MODEL);
    assert.equal(
      Object.hasOwn(picked, "modelProviderRef"),
      false,
      "the default source is shown without a token",
    );
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).modelProviderRef,
      "@chatgpt",
      "the choice is stored with its source",
    );
    await f.complete(await f.send(session.sessionKey, "on-gpt"));
    const bound = f.service.chatSessionStore.getSession(session.sessionKey);
    const calls = capture(raw);
    moveDefaultToEndpoint(f);
    const next = await f.send(session.sessionKey, "after-default-change");
    assert.equal(next.status, "running", next.errorCode);
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).runtimeSessionId,
      bound.runtimeSessionId,
    );
    assert.equal(calls.starts.length, 0);
    assert.equal(calls.resumes.at(-1).config.model_provider, "openai");
    assert.equal(raw.lastTurnStartParams.model, GPT_MODEL);
    const state = await request(f, "chat.session.runtime.state", {
      profileId: f.profile.id,
      sessionKey: session.sessionKey,
    });
    assert.equal(
      state.modelProviderRef,
      "@chatgpt",
      "now that ChatGPT is not the default it is named",
    );
    await f.complete(next);
  } finally {
    await f.close();
  }
});

test("a model change within ChatGPT keeps the native session; another source starts a fresh one", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: ["fixture-model", GPT_MODEL] } });
  try {
    await addEndpoint(f);
    const session = f.createSession();
    await f.complete(await f.send(session.sessionKey, "first", "KEEP THIS THREAD"));
    const raw = f.transport.hosts.get("codex");
    raw.modelList = catalog(["fixture-model", GPT_MODEL]);
    const bound = f.service.chatSessionStore.getSession(session.sessionKey);
    const calls = capture(raw);
    await select(f, session.sessionKey, GPT_MODEL);
    const kept = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(kept.status, "ready");
    assert.equal(kept.runtimeSessionId, bound.runtimeSessionId);
    assert.equal(kept.retiredRuntimeSessions.length, bound.retiredRuntimeSessions.length);
    assert.equal(kept.modelOverride, GPT_MODEL);
    const next = await f.send(session.sessionKey, "on-gpt");
    assert.equal(next.status, "running", next.errorCode);
    assert.equal(calls.starts.length, 0, "no fresh native session for a ChatGPT model change");
    assert.equal(calls.resumes.at(-1).threadId, bound.runtimeSessionId);
    assert.equal(calls.resumes.at(-1).config.model_provider, "openai");
    assert.equal(raw.lastTurnStartParams.model, GPT_MODEL);
    await f.complete(next);
    await select(f, session.sessionKey, CUSTOM_MODEL);
    const queued = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(
      queued.runtimeSessionId,
      bound.runtimeSessionId,
      "the source change waits for the next send",
    );
    assert.equal(queued.nextRuntimeSelection.model, CUSTOM_MODEL);
    const onEndpoint = await f.send(session.sessionKey, "on-endpoint");
    assert.equal(onEndpoint.status, "running", onEndpoint.errorCode);
    const moved = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.notEqual(
      moved.runtimeSessionId,
      bound.runtimeSessionId,
      "an endpoint model is another source",
    );
    assert.equal(moved.retiredRuntimeSessions.at(-1).runtimeSessionId, bound.runtimeSessionId);
    await f.complete(onEndpoint);
  } finally {
    await f.close();
  }
});
