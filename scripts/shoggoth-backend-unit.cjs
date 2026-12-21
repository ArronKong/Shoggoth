"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const { AgentBackend } = require("../app/core/agent-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { normalizeInteractiveRequestV1 } = require("../app/core/shoggoth-interaction-contract");
const { createAgentService } = require("../app/agent-service/server");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { SERVICE_PROTOCOL_VERSION } = require("../app/agent-service/service-protocol-version");
const { normalizeCodexEvent } = require("../app/agent-service/codex-event-normalizer");
const { bindingId } = require("../app/agent-service/agent-runtime-binding");
const { createRuntimeCliAuth } = require("../app/runtime-cli-auth");
const {
  SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
} = require("../app/agent-service/runtime-account");

const SESSION_A = "11111111-1111-4111-8111-111111111111";
const SESSION_B = "22222222-2222-4222-8222-222222222222";
const STREAM_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STREAM_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function profile(patch = {}) {
  return {
    id: "profile-default",
    backendId: "shoggoth",
    agentId: "shoggoth-default",
    name: "Shoggoth",
    runtime: "codex",
    runtimeProfileId: "runtime-default",
    runtimeAccountId: "fixture-runtime-account",
    providerRef: "openrouter",
    defaultModel: "openai/gpt-5",
    defaultCwd: null,
    permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    concurrency: { maxActive: 1, maxWorkspaceWrites: 1 },
    isDefault: true,
    enabled: true,
    createdAt: 100,
    updatedAt: 100,
    ...patch,
  };
}

function session(id = SESSION_A, patch = {}) {
  return {
    id,
    sessionKey: id,
    profileId: "profile-default",
    runtimeSessionId: null,
    workspace: "/tmp/shoggoth-managed",
    title: "A real chat",
    modelOverride: null,
    permissionMode: null,
    status: "draft",
    createdAt: 100,
    updatedAt: 100,
    ...patch,
  };
}

// Work runs point at the runtime session/turn that carried them.
const RUNTIME_BINDING = {
  runtime: "codex",
  runtimeProfileId: "runtime-default",
  runtimeAccountId: "fixture-runtime-account",
};

function run(status = "running", patch = {}) {
  const terminal = ["completed", "failed", "canceled", "interrupted", "skipped"].includes(status);
  const queued = status === "queued";
  return {
    id: "run-1",
    source: "chat",
    sourceId: SESSION_A,
    idempotencyKey: "idem-1",
    profileId: "profile-default",
    workspace: "/tmp/shoggoth-managed",
    status,
    contextSnapshotId: null,
    runtimeSessionRef: queued ? null : { ...RUNTIME_BINDING, sessionId: "thread-1" },
    runtimeTurnRef: queued ? null : { ...RUNTIME_BINDING, sessionId: "thread-1", turnId: "turn-1" },
    eventSeq: 1,
    waitingRequestId:
      status === "waiting_approval" || status === "waiting_input" ? "request-1" : null,
    startedAt: queued ? null : 100,
    finishedAt: terminal ? 200 : null,
    resultSummary: status === "completed" ? "done" : null,
    errorCode: status === "failed" || status === "interrupted" ? "MODEL_FAILED" : null,
    retryOf: null,
    ...patch,
  };
}

function page(field, values, nextCursor = null) {
  return { [field]: values, nextCursor, hasMore: nextCursor !== null };
}

function serviceEventPage(events, options = {}) {
  const afterSeq = options.afterSeq ?? 0;
  const cursor = options.cursor ?? events.at(-1)?.seq ?? afterSeq;
  return {
    streamId: options.streamId ?? STREAM_A,
    events,
    cursor,
    nextCursor: cursor,
    hasMore: options.hasMore ?? false,
    oldestSeq: events[0]?.seq ?? cursor + 1,
    baseSeq: options.baseSeq ?? 0,
    latestSeq: options.latestSeq ?? cursor,
    gap: options.gap ?? null,
    snapshot: options.snapshot ?? null,
  };
}

function readyStatus(ready = true, instanceNonce = undefined) {
  return {
    healthy: true,
    pendingCommandsLocked: !ready,
    mcpCredentialsLocked: !ready,
    ...(instanceNonce === undefined ? {} : { instanceNonce }),
  };
}

// A restarted Service reports a new instance nonce. That, not a locked status,
// is what makes a started backend drop its snapshot and recover.
const INSTANCE_A = "a".repeat(48);
const INSTANCE_B = "b".repeat(48);
function restartedStatus(call, restartCall = 2) {
  return readyStatus(true, call < restartCall ? INSTANCE_A : INSTANCE_B);
}

async function waitForCondition(check, timeoutMs = 500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error("condition timeout");
}

function historyItem(message, patch = {}) {
  return {
    id: "history-1",
    runId: "run-1",
    role: message.role || "assistant",
    type: "text",
    payload: { message },
    createdAt: 100,
    fragment: null,
    ...patch,
  };
}

function event(seq, type, payload) {
  return { runId: "run-1", streamId: STREAM_A, seq, type, payload };
}

function subscription(events, options = {}) {
  const cursor = options.cursor ?? 0;
  const latest = options.latestSeq ?? (events.at(-1)?.seq || cursor);
  return {
    runId: "run-1",
    streamId: STREAM_A,
    events,
    cursor,
    nextCursor: options.nextCursor ?? (events.at(-1)?.seq || cursor),
    hasMore: options.hasMore ?? false,
    baseSeq: options.baseSeq ?? (latest > 0 ? 1 : 0),
    latestSeq: latest,
    gap: options.gap ?? null,
    snapshot: options.snapshot ?? null,
  };
}

function cursorGapSnapshot(snapshotRun) {
  const snapshot = { run: snapshotRun };
  if (snapshotRun.waitingRequestId) {
    const approval = snapshotRun.status === "waiting_approval";
    snapshot.interaction = {
      type: approval ? "approval" : "prompt",
      payload: approval
        ? {
            requestId: snapshotRun.waitingRequestId,
            kind: "command",
            command: "pwd",
            reason: "Need permission",
          }
        : {
            requestId: snapshotRun.waitingRequestId,
            method: "mcpServer/elicitation/request",
            kind: "mcp_elicitation",
            serverName: "fixture",
            mode: "form",
            message: "Need input",
            requestedSchema: {
              type: "object",
              properties: { answer: { type: "string", title: "Answer" } },
              required: ["answer"],
            },
          },
    };
  }
  return {
    runId: "run-1",
    streamId: STREAM_A,
    events: [],
    cursor: 3,
    nextCursor: 3,
    hasMore: false,
    baseSeq: 3,
    latestSeq: 3,
    gap: { code: "CURSOR_GAP", requestedAfterSeq: 0, baseSeq: 3 },
    snapshot,
  };
}

function nonterminalStreamReset(snapshotRun) {
  const authoritative = cursorGapSnapshot(snapshotRun).snapshot;
  return {
    runId: "run-1",
    streamId: STREAM_B,
    events: [],
    cursor: 2,
    nextCursor: 2,
    hasMore: false,
    baseSeq: 1,
    latestSeq: 2,
    gap: {
      code: "STREAM_RESET",
      requestedStreamId: STREAM_A,
      currentStreamId: STREAM_B,
      requestedAfterSeq: 0,
      baseSeq: 1,
      latestSeq: 2,
    },
    snapshot: authoritative,
  };
}

function federationInteractionReset(request, snapshotRun, interactionPayload, streamId = STREAM_B) {
  return {
    runId: snapshotRun.id,
    streamId,
    events: [],
    cursor: snapshotRun.eventSeq,
    nextCursor: snapshotRun.eventSeq,
    hasMore: false,
    baseSeq: snapshotRun.eventSeq > 0 ? 1 : 0,
    latestSeq: snapshotRun.eventSeq,
    gap: {
      code: "STREAM_RESET",
      requestedStreamId: request.params.streamId,
      currentStreamId: streamId,
      requestedAfterSeq: 0,
      baseSeq: snapshotRun.eventSeq > 0 ? 1 : 0,
      latestSeq: snapshotRun.eventSeq,
    },
    snapshot: {
      run: snapshotRun,
      interaction: {
        type: snapshotRun.status === "waiting_approval" ? "approval" : "prompt",
        payload: interactionPayload,
      },
    },
  };
}

// Sending first checks that the session's runtime binding is enabled; every
// fixture profile runs on its Codex runtime.
function runtimeGate(request) {
  const id = bindingId(request.params.profileId, "runtime-default");
  if (!["chat.session.runtime.get", "chat.session.runtime.state"].includes(request.method)) {
    return {
      bindings: [
        {
          id,
          profileId: request.params.profileId,
          runtime: "codex",
          runtimeProfileId: "runtime-default",
          runtimeAccountId: "fixture-runtime-account",
          label: null,
          enabled: true,
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      defaultBindingId: id,
      revision: 1,
      canAdd: false,
    };
  }
  return {
    sessionKey: request.params.sessionKey,
    revision: 1,
    bindingId: id,
    runtime: "codex",
    model: null,
    contextUsage: null,
    canSwitch: false,
    candidates: [
      {
        bindingId: id,
        support: { supported: true },
        adjustments: { clearModelOverride: false, permissionMode: null },
      },
    ],
  };
}

function fakeBackend(handler, options = {}) {
  const calls = [];
  let tokenReads = 0;
  let uuidCounter = 0;
  let serviceStatusCalls = 0;
  const backend = new ShoggothBackend({
    ...(options.id === undefined ? {} : { id: options.id }),
    ...(options.name === undefined ? {} : { name: options.name }),
    ...(options.connectionMode === undefined ? {} : { connectionMode: options.connectionMode }),
    ...(options.claimsAgentId === undefined ? {} : { claimsAgentId: options.claimsAgentId }),
    paths: options.paths || { tokenPath: "/private/client.token" },
    readToken(paths) {
      assert.equal(paths.tokenPath, "/private/client.token");
      tokenReads += 1;
      return `fresh-token-${tokenReads}`;
    },
    requestService: async (paths, request, requestOptions) => {
      if (
        [
          "chat.session.runtime.get",
          "chat.session.runtime.state",
          "agent.binding.list",
          "agent.binding.sync",
        ].includes(request.method)
      ) {
        return runtimeGate(request);
      }
      calls.push(structuredClone({ paths, request, requestOptions }));
      if (request.method === "service.status") {
        const callNumber = serviceStatusCalls;
        serviceStatusCalls += 1;
        return options.serviceStatus
          ? options.serviceStatus(callNumber, requestOptions)
          : readyStatus(true);
      }
      return handler(request, calls.length);
    },
    randomUUID: () => `00000000-0000-4000-8000-${String(++uuidCounter).padStart(12, "0")}`,
    now: () => 1234,
    version: options.version,
    delay: options.delay || (() => Promise.resolve()),
    pollIntervalMs: 1,
    maxPollErrors: options.maxPollErrors || 3,
    maxPages: options.maxPages || 8,
    readinessNow: options.readinessNow,
    readinessTimeoutMs: options.readinessTimeoutMs,
    readinessIntervalMs: options.readinessIntervalMs,
    serviceStatusTimeoutMs: options.serviceStatusTimeoutMs,
    readinessMaxAttempts: options.readinessMaxAttempts,
    serviceEventPollMs: options.serviceEventPollMs,
    runtimeCliAuth: options.runtimeCliAuth,
    getNativeMemoryConfig: options.getNativeMemoryConfig,
    updateNativeMemoryConfig: options.updateNativeMemoryConfig,
    sendLatencyDiagnostics: options.sendLatencyDiagnostics,
  });
  backend._serviceEventStreamId = Object.prototype.hasOwnProperty.call(
    options,
    "initialServiceEventStreamId",
  )
    ? options.initialServiceEventStreamId
    : STREAM_A;
  return { backend, calls, tokenReads: () => tokenReads };
}

async function readyBackend(handler, options = {}) {
  const value = fakeBackend((request, callNumber) => {
    if (request.method === "profile.list") {
      return page("profiles", options.profiles || [profile()]);
    }
    if (request.method === "chat.session.list") {
      return page("sessions", options.sessions || [session()]);
    }
    return handler(request, callNumber);
  }, options);
  assert.equal(await value.backend.start(), true);
  value.calls.length = 0;
  return value;
}

test("identity, namespace and capability contract", () => {
  const { backend } = fakeBackend(() => {
    throw new Error("unused");
  });
  assert.equal(backend instanceof AgentBackend, true);
  assert.equal(backend.id, "shoggoth");
  assert.equal(backend.name, "Shoggoth");
  assert.equal(backend.claimsAgentId("shoggoth-anything"), true);
  assert.equal(backend.claimsAgentId("hermes-default"), false);
  assert.deepEqual(backend.getChatCapabilities("shoggoth-default"), {
    attachments: {},
    slash: false,
    notReady: true,
  });
});

test("the Shoggoth facade refuses a profile partition that belongs to another backend", async () => {
  const foreign = fakeBackend((request) => {
    if (request.method === "profile.list") {
      assert.equal(request.params.backendId, "shoggoth");
      return page("profiles", [profile({ backendId: "grok-build" })]);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await foreign.backend.start(), false);
  assert.deepEqual(foreign.backend.getAgents(), []);
});

test("status and read-only model catalog reflect the loaded lifecycle", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const { backend } = fakeBackend(async (request) => {
    if (request.method === "profile.list") {
      await gate;
      return page("profiles", [
        profile(),
        profile({ id: "profile-2", agentId: "shoggoth-two", name: "Two" }),
        profile({ id: "profile-3", agentId: "shoggoth-three", name: "Three", defaultModel: null }),
      ]);
    }
    if (request.method === "profile.models.list") {
      return request.params.cursor === null
        ? page(
            "models",
            [
              {
                id: "gpt-5.6-sol",
                displayName: "GPT-5.6 Sol",
                description: "",
                isDefault: true,
              },
            ],
            "models-next",
          )
        : page("models", [
            {
              id: "gpt-5.6-terra",
              displayName: "GPT-5.6 Terra",
              description: "",
              isDefault: false,
            },
          ]);
    }
    return page("sessions", request.params.profileId === "profile-default" ? [session()] : []);
  });
  assert.deepEqual(await backend.getStatus(), {
    id: "shoggoth",
    name: "Shoggoth",
    connected: false,
    info: { connectionMode: "builtin-service", state: "stopped", readyAgentIds: [] },
  });
  const starting = backend.start();
  assert.deepEqual(await backend.getStatus(), {
    id: "shoggoth",
    name: "Shoggoth",
    connected: false,
    info: {
      connectionMode: "builtin-service",
      state: "starting",
      starting: true,
      readyAgentIds: [],
    },
  });
  release();
  assert.equal(await starting, true);
  assert.deepEqual(await backend.getStatus(), {
    id: "shoggoth",
    name: "Shoggoth",
    connected: true,
    info: {
      connectionMode: "builtin-service",
      state: "started",
      agents: 3,
      sessions: 1,
      readyAgentIds: ["shoggoth-default", "shoggoth-two", "shoggoth-three"],
    },
  });
  const expected = [
    {
      id: "gpt-5.6-sol",
      name: "GPT-5.6 Sol",
      provider: "openrouter",
      backendId: "shoggoth",
      modelScopes: ["profile-2", "profile-3", "profile-default"],
      defaultModelScopes: ["profile-2", "profile-3", "profile-default"],
    },
    {
      id: "gpt-5.6-terra",
      name: "GPT-5.6 Terra",
      provider: "openrouter",
      backendId: "shoggoth",
      modelScopes: ["profile-2", "profile-3", "profile-default"],
    },
  ];
  assert.deepEqual(await backend.getModels(), expected);
  assert.deepEqual(await backend.getModelCatalogSources(), {
    models: expected,
    config: [],
    runtime: expected,
  });
});

test("native model catalog cold reads have a runtime budget and retain inherited defaults", async () => {
  for (const runtime of [
    "codex",
    "grok-build",
    "antigravity",
    "pi",
    "claude-code",
    "deepseek-harness",
  ]) {
    const bound = profile({ runtime, providerRef: null, defaultModel: null });
    const { backend, calls } = fakeBackend((request) => {
      if (request.method === "profile.list") return page("profiles", [bound]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.models.list") {
        // Real Codex discovery took 27.7 seconds while ordinary Service reads took milliseconds.
        if (calls.at(-1).requestOptions.timeoutMs < 30_000) {
          throw Object.assign(new Error("cold discovery timeout"), { code: "REQUEST_TIMEOUT" });
        }
        return page("models", [
          { id: "native-default", displayName: "Native default", description: "", isDefault: true },
        ]);
      }
    });
    assert.equal(await backend.start(), true);
    const catalog = await backend.getModelCatalogSources();
    assert.equal(catalog.models[0]?.id, "native-default", runtime);
    assert.deepEqual(catalog.models[0].defaultModelScopes, [bound.id]);
    assert.ok(
      calls
        .filter(({ request }) => request.method === "profile.models.list")
        .every(({ requestOptions }) => requestOptions.timeoutMs <= 60_000),
    );
    assert.equal(
      calls.find(({ request }) => request.method === "profile.list").requestOptions.timeoutMs,
      5_000,
    );
    await backend.stop();
  }
});

test("fresh model catalog waits for discovery instead of certifying a stale cache", async () => {
  let modelId = "before";
  const { backend } = await readyBackend((request) => {
    if (request.method === "profile.models.list")
      return page("models", [
        { id: modelId, displayName: modelId, description: "", isDefault: true },
      ]);
  });
  assert.equal((await backend.getModelCatalogSources()).models[0].id, "before");
  modelId = "after";
  assert.equal((await backend.getModelCatalogSources({ fresh: true })).models[0].id, "after");
  await backend.stop();
});

test("a backend with no visible profiles has a valid empty model catalog", async () => {
  const { backend, calls } = await readyBackend(() => undefined, { profiles: [], sessions: [] });
  assert.deepEqual((await backend.getModelCatalogSources()).models, []);
  assert.equal(
    calls.some(({ request }) => request.method === "profile.models.list"),
    false,
  );
  await backend.stop();
});

test("model catalog discovery bounds cold Runtime probes and still covers every visible Agent", async () => {
  let active = 0,
    peak = 0;
  const profiles = Array.from({ length: 11 }, (_, index) =>
    profile({
      id: `profile-${index}`,
      agentId: `shoggoth-${index}`,
      runtimeProfileId: `runtime-${index}`,
      isDefault: index === 0,
    }),
  );
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method !== "profile.models.list") return;
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return page("models", [
          { id: request.params.profileId, displayName: "Model", description: "", isDefault: true },
        ]);
      } finally {
        active -= 1;
      }
    },
    { profiles, sessions: [] },
  );
  try {
    const [first, shared] = await Promise.all([
      backend.getModelCatalogSources(),
      backend.getModelCatalogSources(),
    ]);
    assert.ok(peak <= 3, `metadata reads started ${peak} Runtime probes together`);
    assert.equal(first.models.length, 11);
    assert.deepEqual(shared.models, first.models);
    assert.equal(new Set(first.models.flatMap((model) => model.modelScopes)).size, 11);
  } finally {
    await backend.stop();
  }
});

test("a pending keychain command does not block production Service health, group history or model reads", async () => {
  const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
  const {
    prepareAntigravityKeychainContextAsync,
  } = require("../app/agent-service/antigravity-runtime-paths");
  const f = await startInspirationFixture({
    agentCount: 2,
    codexFakeEnv: { CODEX_FAKE_MODEL_CATALOG: "1" },
  });
  let release, preparation;
  try {
    const group = await f.backend.createGroupChat({
      operationId: "metadata-read-responsiveness",
      name: "Metadata reads",
      purpose: "isolated regression",
      members: f.backend.getAgents().map((agent) => ({ backendId: "shoggoth", agentId: agent.id })),
    });
    const home = path.join(f.root, "keychain-home"),
      userHome = path.join(f.root, "keychain-user");
    const keychain = path.join(userHome, "login.keychain-db");
    fs.mkdirSync(userHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(keychain, "fixture", { mode: 0o600 });
    const preferences = path.join(home, "Library", "Preferences");
    fs.mkdirSync(preferences, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(preferences, "com.apple.security.plist"), "fixture", {
      mode: 0o600,
    });
    let began;
    const pending = new Promise((resolve) => {
      began = resolve;
    });
    let commands = 0,
      finished = false;
    preparation = prepareAntigravityKeychainContextAsync({
      platform: "darwin",
      home,
      userHome,
      trustedRoot: f.root,
      execFile(_command, _args, _options, callback) {
        const complete = () => callback(null, `    "${keychain}"\n`, "");
        if (++commands === 1) {
          release = complete;
          began();
        } else setImmediate(complete);
      },
    }).then(() => {
      finished = true;
    });
    await pending;
    const { requestService, readClientToken } = require("../app/agent-service/client");
    const health = await requestService(
      f.paths,
      {
        version: SERVICE_PROTOCOL_VERSION,
        token: readClientToken(f.paths),
        method: "service.status",
        params: {},
      },
      { timeoutMs: 1000 },
    );
    assert.equal(health.healthy, true);
    for (const route of [
      `/__api/group-chats/detail?id=${group.group.id}`,
      `/__api/group-chats/messages?id=${group.group.id}&limit=50`,
      "/__api/models?backend=shoggoth",
    ]) {
      let response;
      try {
        response = await fetch(`${f.url}${route}`, { signal: AbortSignal.timeout(2000) });
      } catch (error) {
        throw new Error(`metadata read failed: ${route}`, { cause: error });
      }
      assert.equal(response.status, 200, route);
      const result = await response.json();
      if (route.includes("/messages")) assert.ok(Array.isArray(result.messages));
      else if (route.includes("/detail")) assert.equal(result.group.id, group.group.id);
      else assert.ok(result.models.length > 0);
    }
    assert.equal(finished, false, "all reads complete while macOS is still pending");
  } finally {
    release?.();
    await preparation;
    await f.close();
  }
});

test("failed or partial model discovery never publishes an empty or incomplete verified catalog", async () => {
  for (const failedProfiles of [
    ["profile-default"],
    ["profile-other"],
    ["profile-default", "profile-other"],
  ]) {
    let fail = true;
    const { backend } = await readyBackend(
      (request) => {
        if (request.method !== "profile.models.list") return;
        if (fail && failedProfiles.includes(request.params.profileId)) {
          throw Object.assign(new Error("runtime unavailable"), {
            code: "PROFILE_MODEL_CATALOG_UNAVAILABLE",
          });
        }
        return page("models", [
          { id: request.params.profileId, displayName: "Model", description: "", isDefault: true },
        ]);
      },
      { profiles: [profile(), profile({ id: "profile-other", agentId: "shoggoth-other" })] },
    );
    await assert.rejects(backend.getModelCatalogSources(), {
      code: "PROFILE_MODEL_CATALOG_UNAVAILABLE",
    });
    fail = false;
    const verified = await backend.getModelCatalogSources();
    assert.equal(verified.models.length, 2);
    fail = true;
    await assert.rejects(backend.getModelCatalogSources(), {
      code: "PROFILE_MODEL_CATALOG_UNAVAILABLE",
    });
    assert.deepEqual(
      await backend.getModels(),
      verified.models,
      "failed refresh must preserve the last known catalog",
    );
    await backend.stop();
  }
});

test("model discovery from an earlier backend generation cannot win after reconnect", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let old = true;
  const { backend } = await readyBackend(async (request) => {
    if (request.method !== "profile.models.list") return;
    const id = old ? "old" : "new";
    if (old) await gate;
    return page("models", [{ id, displayName: id, description: "", isDefault: true }]);
  });
  const stale = backend.getModelCatalogSources();
  const rejected = assert.rejects(stale, { code: "SERVICE_UNAVAILABLE" });
  await backend.stop();
  old = false;
  assert.equal(await backend.start(), true);
  const fresh = backend.getModelCatalogSources();
  release();
  await rejected;
  assert.equal((await fresh).models[0].id, "new");
  await backend.stop();
});

test("runtime catalog/provider stays bound to each visible Agent", async () => {
  const codex = profile({ providerRef: null, defaultModel: null });
  const codexOther = profile({
    id: "profile-codex-other",
    agentId: "shoggoth-codex-other",
    name: "Codex Other",
    runtimeProfileId: "runtime-codex-other",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const { backend, calls } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [codex, codexOther, grok]);
    if (request.method === "chat.session.list") return page("sessions", []);
    if (request.method === "profile.models.list") {
      return page(
        "models",
        request.params.profileId === grok.id
          ? [
              { id: "grok-4.6", displayName: "Grok 4.6", description: "", isDefault: true },
              { id: "shared", displayName: "Shared via Grok", description: "", isDefault: false },
            ]
          : request.params.profileId === codexOther.id
            ? [
                { id: "codex-other", displayName: "Codex Other", description: "", isDefault: true },
                {
                  id: "shared",
                  displayName: "Shared via Other",
                  description: "",
                  isDefault: false,
                },
              ]
            : [
                { id: "gpt-5.6", displayName: "GPT-5.6", description: "", isDefault: true },
                {
                  id: "shared",
                  displayName: "Shared via Codex",
                  description: "",
                  isDefault: false,
                },
              ],
      );
    }
    if (request.method === "chat.session.create") {
      return { session: session(SESSION_A, { profileId: grok.id }) };
    }
    if (request.method === "chat.session.model.set") {
      return {
        session: session(SESSION_A, {
          profileId: grok.id,
          modelOverride: request.params.model,
          updatedAt: 1234,
        }),
      };
    }
    if (request.method === "chat.command.list") {
      assert.deepEqual(request.params, { sessionKey: SESSION_A });
      return {
        supported: true,
        reason: null,
        commands: [
          {
            name: "memory",
            description: "Manage memory",
            args: "[action]",
            category: "tools",
            aliases: [],
          },
        ],
      };
    }
    if (request.method === "chat.command.exec") {
      assert.deepEqual(request.params, { sessionKey: SESSION_A, text: "/memory list" });
      return { kind: "send", text: "/memory list", warning: null };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await backend.start(), true);
  const catalog = await backend.getModels();
  assert.deepEqual(catalog, [
    {
      id: "codex-other",
      name: "Codex Other",
      provider: "codex",
      backendId: "shoggoth",
      modelScopes: [codexOther.id],
      defaultModelScopes: [codexOther.id],
    },
    {
      id: "gpt-5.6",
      name: "GPT-5.6",
      provider: "codex",
      backendId: "shoggoth",
      modelScopes: [codex.id],
      defaultModelScopes: [codex.id],
    },
    {
      id: "grok-4.6",
      name: "Grok 4.6",
      provider: "grok-build",
      backendId: "shoggoth",
      modelScopes: [grok.id],
      defaultModelScopes: [grok.id],
    },
    {
      id: "shared",
      name: "Shared via Codex",
      provider: "codex",
      backendId: "shoggoth",
      modelScopes: [codexOther.id, codex.id],
    },
    {
      id: "shared",
      name: "Shared via Grok",
      provider: "grok-build",
      backendId: "shoggoth",
      modelScopes: [grok.id],
    },
  ]);
  assert.deepEqual(
    (await backend.listAgents()).map(({ id, provider }) => ({ id, provider })),
    [
      { id: "shoggoth-default", provider: "codex" },
      { id: "shoggoth-codex-other", provider: "codex" },
      { id: "shoggoth-grok", provider: "grok-build" },
    ],
  );
  const attachments = {
    image: { maxBytes: 26214400 },
    pdf: { maxBytes: 52428800 },
    file: { maxBytes: 52428800, maxAudioBytes: 26214400 },
  };
  const codexCaps = backend.getChatCapabilities(codex.agentId);
  assert.deepEqual(
    { ...codexCaps, permissions: undefined },
    {
      attachments,
      backgroundTasks: true,
      backgroundChat: true,
      prewarm: true,
      maxPromptBytes: 61440,
      maxAttachmentBytes: 52428800,
      maxAttachments: 8,
      slash: true,
      steer: true,
      modelProvider: "codex",
      modelScope: codex.id,
      permissions: undefined,
    },
  );
  const codexOtherCaps = backend.getChatCapabilities(codexOther.agentId);
  assert.deepEqual(
    { ...codexOtherCaps, permissions: undefined },
    {
      attachments,
      backgroundTasks: true,
      backgroundChat: true,
      prewarm: true,
      maxPromptBytes: 61440,
      maxAttachmentBytes: 52428800,
      maxAttachments: 8,
      slash: true,
      steer: true,
      modelProvider: "codex",
      modelScope: codexOther.id,
      permissions: undefined,
    },
  );
  const grokCaps = backend.getChatCapabilities(grok.agentId);
  assert.deepEqual(
    { ...grokCaps, permissions: undefined },
    {
      attachments,
      backgroundTasks: true,
      backgroundChat: true,
      prewarm: true,
      maxPromptBytes: 61440,
      maxAttachmentBytes: 52428800,
      maxAttachments: 8,
      slash: true,
      steer: false,
      modelProvider: "grok-build",
      modelScope: grok.id,
      permissions: undefined,
    },
  );
  assert.deepEqual(
    codexCaps.permissions.options.map((option) => option.id),
    ["request-approval", "auto-review", "full-access"],
  );
  assert.deepEqual(
    grokCaps.permissions.options.map((option) => option.id),
    ["request-approval", "auto-review", "full-access"],
  );
  const visibleModels = (agentId) => {
    const scope = backend.getChatCapabilities(agentId).modelScope;
    return catalog.filter((model) => model.modelScopes.includes(scope)).map((model) => model.id);
  };
  assert.deepEqual(visibleModels(codex.agentId), ["gpt-5.6", "shared"]);
  assert.deepEqual(visibleModels(codexOther.agentId), ["codex-other", "shared"]);
  assert.deepEqual(visibleModels(grok.agentId), ["grok-4.6", "shared"]);
  const key = await backend.createSession(grok.agentId);
  assert.deepEqual(
    (await backend.listSlashCommands(grok.agentId, key)).commands.map((command) => command.name),
    ["memory"],
  );
  assert.deepEqual(await backend.execSlash(grok.agentId, key, "/memory list"), {
    kind: "send",
    text: "/memory list",
    warning: null,
  });
  assert.deepEqual(
    await backend.setSessionModel(key, {
      model: "grok-4.6",
      provider: "grok-build",
    }),
    { model: "grok-4.6", scope: "session" },
  );
  await assert.rejects(
    backend.setSessionModel(key, { model: "grok-4.6", provider: "codex" }),
    (error) => error?.code === "INVALID_PARAMS",
  );
  assert.equal(
    calls.filter(({ request }) => request.method === "chat.session.model.set").length,
    1,
  );
  assert.deepEqual(
    calls
      .filter(({ request }) => request.method.startsWith("chat.command."))
      .map(({ requestOptions }) => requestOptions.timeoutMs),
    [45_000, 45_000],
  );
  assert.equal(backend.getSessionRows()[0].provider, "grok-build");
});

test("every bound runtime routes its scoped command catalog", async () => {
  const steerable = new Set(["codex", "claude-code", "pi", "deepseek-harness"]);
  for (const runtime of [
    "codex",
    "claude-code",
    "grok-build",
    "pi",
    "antigravity",
    "deepseek-harness",
    "opencode",
  ]) {
    const bound = profile({ runtime, providerRef: null });
    const { backend, calls } = fakeBackend((request) => {
      if (request.method === "profile.list") return page("profiles", [bound]);
      if (request.method === "chat.session.list") return page("sessions", [session()]);
      if (request.method === "chat.command.list")
        return {
          supported: true,
          reason: null,
          commands: [
            {
              name: "native-check",
              description: runtime,
              args: null,
              category: "tools",
              aliases: [],
              source: runtime,
              execution: "runtime",
            },
          ],
        };
      throw new Error(`unexpected ${request.method}`);
    });
    assert.equal(await backend.start(), true);
    assert.equal(backend.getChatCapabilities(bound.agentId).slash, true, runtime);
    assert.equal(backend.getChatCapabilities(bound.agentId).steer, steerable.has(runtime), runtime);
    const key = backend.getSessionRows()[0].key;
    const catalog = await backend.listSlashCommands(bound.agentId, key);
    assert.equal(catalog.commands[0].source, runtime);
    assert.deepEqual(
      calls.find(({ request }) => request.method === "chat.command.list").request.params,
      { sessionKey: SESSION_A },
    );
  }
});

test("Product memory command does not depend on a Runtime command capability and waits for Core's acknowledgement", async (t) => {
  const current = { revision: 0, config: {} },
    updated = {
      plugins: { entries: { "active-memory": { enabled: true, config: { enabled: true } } } },
    };
  let release, entered;
  const arrived = new Promise((resolve) => {
    entered = resolve;
  });
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  const { backend, calls } = await readyBackend(
    (request) => {
      if (request.method === "memory.config.apply") return request.params;
      if (request.method === "chat.command.list")
        return {
          supported: true,
          reason: null,
          commands: [
            {
              name: "active-memory",
              description: "Memory",
              args: null,
              category: "session",
              aliases: [],
            },
          ],
        };
      if (request.method === "memory.active.command")
        return {
          text: "Active Memory: on globally.",
          configUpdate: { expectedRevision: 0, config: updated },
        };
      if (request.method === "chat.command.exec")
        return { kind: "send", text: request.params.text, warning: null };
      throw new Error(`unexpected ${request.method}`);
    },
    {
      profiles: [profile({ runtime: "opencode" })],
      serviceStatus: () => ({ ...readyStatus(true), activeMemoryCommands: true }),
      getNativeMemoryConfig: () => current,
      updateNativeMemoryConfig: async (input) => {
        assert.deepEqual(input, { expectedRevision: 0, config: updated });
        entered();
        await waiting;
        return { revision: 1, config: updated };
      },
    },
  );
  t.after(() => backend.stop());
  const key = `agent:shoggoth-default:${SESSION_A}`;
  assert.equal(backend.getChatCapabilities("shoggoth-default").slash, true);
  assert.equal(
    (await backend.listSlashCommands("shoggoth-default", key)).commands[0].name,
    "active-memory",
  );
  let completed = false;
  const pending = backend
    .execSlash("shoggoth-default", key, "/active-memory on --global")
    .then((result) => {
      completed = true;
      return result;
    });
  await arrived;
  assert.equal(completed, false);
  release();
  assert.deepEqual(await pending, {
    kind: "output",
    text: "Active Memory: on globally.",
    warning: null,
  });
  assert.equal(
    calls.some(({ request }) => request.method === "chat.command.exec"),
    false,
  );
  // OpenCode's own /compact is a runtime command: the Service turns it into the
  // chat send that compacts the thread.
  assert.deepEqual(await backend.execSlash("shoggoth-default", key, "/compact"), {
    kind: "send",
    text: "/compact",
    warning: null,
  });
  assert.deepEqual(
    calls
      .filter(({ request }) => request.method === "chat.command.exec")
      .map(({ request }) => request.params),
    [{ sessionKey: SESSION_A, text: "/compact" }],
  );
});

test("memory command cannot turn a Service proposal into unrelated Core edits or report an unverified apply", async (t) => {
  let writes = 0,
    behavior = "unrelated";
  const updated = {
    plugins: { entries: { "active-memory": { enabled: true, config: { enabled: true } } } },
  };
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "memory.config.apply") return request.params;
      if (request.method === "memory.active.command")
        return {
          text: "Active Memory: on globally.",
          configUpdate: {
            expectedRevision: 0,
            config:
              behavior === "unrelated"
                ? { ...updated, memory: { search: { enabled: false } } }
                : updated,
          },
        };
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => ({ ...readyStatus(true), activeMemoryCommands: true }),
      getNativeMemoryConfig: () => ({ revision: 0, config: {} }),
      updateNativeMemoryConfig: async () => {
        writes++;
        return { revision: 99, config: updated };
      },
    },
  );
  t.after(() => backend.stop());
  const key = `agent:shoggoth-default:${SESSION_A}`;
  await assert.rejects(backend.execSlash("shoggoth-default", key, "/active-memory on --global"), {
    code: "MEMORY_COMMAND_INVALID",
  });
  assert.equal(writes, 0);
  behavior = "mismatched-apply";
  await assert.rejects(backend.execSlash("shoggoth-default", key, "/active-memory on --global"), {
    code: "NATIVE_MEMORY_CONFIG_CONFLICT",
  });
  assert.equal(writes, 1);
  backend.updateNativeMemoryConfig = null;
  await assert.rejects(backend.execSlash("shoggoth-default", key, "/active-memory on --global"), {
    code: "MEMORY_COMMAND_CONFIG_REQUIRED",
  });
  assert.equal(writes, 1);
});

test("a legacy memory owner leaves an identically named Runtime command with that Runtime", async (t) => {
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "chat.command.exec")
      return { kind: "output", text: "Runtime-owned command", warning: null };
    throw new Error(`unexpected ${request.method}`);
  });
  t.after(() => backend.stop());
  const result = await backend.execSlash(
    "shoggoth-default",
    `agent:shoggoth-default:${SESSION_A}`,
    "/active-memory off",
  );
  assert.equal(result.text, "Runtime-owned command");
  assert.equal(
    calls.some(({ request }) => request.method === "memory.active.command"),
    false,
  );
});

test("managed CLI auth catalog binds fixed commands and credential state to each Agent profile", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-"));
  const codexRoot = path.join(root, "codex");
  const grokRoot = path.join(root, "grok-build");
  fs.mkdirSync(path.join(codexRoot, "runtime-codex"), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(grokRoot, "runtime-grok"), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(codexRoot, "runtime-codex", "auth.json"), '{"token":"test-only"}\n', {
    mode: 0o600,
  });
  const codex = profile({
    id: "profile-codex",
    agentId: "shoggoth-codex",
    name: "Codex",
    runtimeProfileId: "runtime-codex",
    runtimeAccountId: "account-codex",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    runtimeAccountId: "account-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [codex, grok]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") {
        assert.equal(request.params.profileId, codex.id);
        return { status: "authenticated" };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      paths: { tokenPath: "/private/client.token" },
      runtimeCliAuth: [
        {
          runtime: "codex",
          name: "Codex",
          binaryPath: "/opt/shoggoth/codex",
          runtimeAccountId: "account-codex",
          accountHome: path.join(codexRoot, "runtime-codex"),
          processHome: root,
          homeEnv: "CODEX_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/codex",
        },
        {
          runtime: "grok-build",
          name: "Grok",
          binaryPath: "/opt/shoggoth/grok",
          runtimeAccountId: "account-grok",
          accountHome: path.join(grokRoot, "runtime-grok"),
          processHome: root,
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const snapshot = await value.backend.listOAuthProviders();
    assert.deepEqual(
      snapshot.providers.map((provider) => ({
        id: provider.id,
        loggedIn: provider.status.loggedIn,
        flow: provider.flow,
        disconnectable: provider.disconnectable,
      })),
      [
        { id: "account-codex", loggedIn: true, flow: "external", disconnectable: false },
        { id: "account-grok", loggedIn: false, flow: "external", disconnectable: false },
      ],
    );
    assert.equal(
      snapshot.providers[0].cliCommand,
      `/usr/bin/env HOME='${root}' CODEX_HOME='${path.join(codexRoot, "runtime-codex")}' '/opt/shoggoth/codex' 'login' '--device-auth'`,
    );
    assert.equal(
      snapshot.providers[1].disconnectCommand,
      `/usr/bin/env HOME='${root}' GROK_HOME='${path.join(grokRoot, "runtime-grok")}' '/opt/shoggoth/grok' 'logout'`,
    );
    assert.equal(
      value.calls.filter(({ request }) => request.method === "profile.auth.read").length,
      1,
    );
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("quota startup inventory only reads auth for quota-capable runtimes", async () => {
  const account = profile({
    id: "quota-codex-profile",
    agentId: "quota-codex",
    runtimeProfileId: "quota-codex",
    runtimeAccountId: "native-codex-default-v1",
    providerRef: null,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [account]);
      if (request.method === "chat.session.list") return page("sessions", []);
      assert.equal(request.method, "profile.auth.read");
      assert.equal(request.params.profileId, account.id);
      return { status: "authenticated" };
    },
    {
      runtimeCliAuth: ["codex", "pi"].map((runtime) => ({
        runtime,
        runtimeAccountId: `native-${runtime}-default-v1`,
        name: runtime,
        binaryPath: process.execPath,
        accountHome: os.tmpdir(),
        processHome: os.tmpdir(),
        homeEnv: null,
        accountKind: "native-user",
        credentialProbe: "runtime",
        credentialFile: null,
        loginArgs: [],
        logoutArgs: [],
        docsUrl: "https://example.test/",
      })),
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const snapshot = await value.backend.listOAuthProviders({ quotaOnly: true });
    assert.equal(snapshot.providers.length, 1);
    assert.equal(snapshot.providers[0].id, account.runtimeAccountId);
    assert.equal(snapshot.providers[0].status.loggedIn, true);
    assert.equal(snapshot.providers[0].canReadQuota, true);
    assert.deepEqual(
      value.calls
        .filter(({ request }) => /^profile\..*(auth|models|capabilities)/u.test(request.method))
        .map(({ request }) => request.method),
      ["profile.auth.read"],
    );
  } finally {
    await value.backend.stop();
  }
});

test("one RuntimeAccount produces one auth entry for every Agent that shares it", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-account-auth-catalog-"));
  const accountHome = path.join(root, "native-grok");
  fs.mkdirSync(accountHome, { mode: 0o755 });
  fs.writeFileSync(path.join(accountHome, "auth.json"), '{"token":"test-only"}\n', { mode: 0o600 });
  const profiles = [
    profile({
      id: "profile-grok-a",
      agentId: "grok-a",
      name: "Grok A",
      runtime: "grok-build",
      runtimeProfileId: "runtime-grok-a",
      runtimeAccountId: "shared-grok-account",
      providerRef: null,
      defaultModel: null,
      isDefault: false,
    }),
    profile({
      id: "profile-grok-b",
      agentId: "grok-b",
      name: "Grok B",
      runtime: "grok-build",
      runtimeProfileId: "runtime-grok-b",
      runtimeAccountId: "shared-grok-account",
      providerRef: null,
      defaultModel: null,
      isDefault: false,
    }),
  ];
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", profiles);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") {
        assert.equal(request.params.profileId, "profile-grok-a");
        return { status: "authenticated" };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      runtimeCliAuth: [
        {
          runtime: "grok-build",
          runtimeAccountId: "shared-grok-account",
          name: "Grok",
          binaryPath: "/opt/shoggoth/grok",
          accountHome,
          processHome: root,
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const snapshot = await value.backend.listOAuthProviders();
    assert.equal(snapshot.providers.length, 1);
    assert.deepEqual(snapshot.providers[0].connectedProfiles, ["Grok A", "Grok B"]);
    assert.equal(snapshot.providers[0].id, "shared-grok-account");
    assert.equal(
      value.calls.filter(({ request }) => request.method === "profile.auth.read").length,
      1,
    );
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("runtime-probed CLI auth supports isolated HOME without a guessed credential file", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-probe-"));
  const accountHome = path.join(root, "antigravity", "account-home");
  const antigravity = profile({
    id: "profile-antigravity",
    agentId: "shoggoth-antigravity",
    name: "Antigravity",
    runtime: "antigravity",
    runtimeProfileId: "runtime-antigravity",
    runtimeAccountId: "account-antigravity",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [antigravity]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") {
        assert.equal(request.params.profileId, antigravity.id);
        return { status: "authenticated" };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      paths: { tokenPath: "/private/client.token" },
      runtimeCliAuth: [
        {
          runtime: "antigravity",
          runtimeAccountId: "account-antigravity",
          name: "Antigravity",
          binaryPath: "/opt/shoggoth/agy",
          accountHome,
          processHome: accountHome,
          homeEnv: null,
          accountKind: "native-user",
          credentialFile: null,
          credentialProbe: "runtime",
          loginArgs: [],
          logoutArgs: [],
          docsUrl: "https://example.test/antigravity",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const snapshot = await value.backend.listOAuthProviders();
    assert.equal(snapshot.providers[0].status.loggedIn, true);
    assert.equal(
      snapshot.providers[0].cliCommand,
      `/usr/bin/env HOME='${accountHome}' '/opt/shoggoth/agy'`,
    );
    assert.equal(snapshot.providers[0].disconnectCommand, null);
    assert.equal(
      value.calls.filter(({ request }) => request.method === "profile.auth.read").length,
      1,
    );
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a Shoggoth-owned sign-in command is runnable before the runtime is installed and re-resolved afterwards", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-login-command-"));
  const accountHome = path.join(root, "antigravity", "account-home");
  const antigravity = profile({
    id: "profile-antigravity",
    agentId: "shoggoth-antigravity",
    name: "Antigravity",
    runtime: "antigravity",
    runtimeProfileId: "runtime-antigravity",
    runtimeAccountId: "account-antigravity",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const entry = {
    runtime: "antigravity",
    runtimeAccountId: "account-antigravity",
    name: "Antigravity",
    binaryPath: null,
    unavailableReason: "Antigravity ACP server is not installed; Sign in installs it",
    accountHome,
    processHome: accountHome,
    homeEnv: null,
    accountKind: "native-user",
    credentialFile: null,
    credentialProbe: "runtime",
    loginArgs: [],
    logoutArgs: [],
    loginCommand: {
      executable: "/Applications/Shoggoth.app/Contents/MacOS/Shoggoth",
      args: [
        "/app.asar/app/agent-service/antigravity-acp-login.js",
        "--account",
        "account-antigravity",
      ],
      env: { ELECTRON_RUN_AS_NODE: "1" },
    },
    docsUrl: "https://example.test/antigravity",
  };
  let current = entry;
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [antigravity]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") return { status: "authenticated" };
      throw new Error(`unexpected ${request.method}`);
    },
    { paths: { tokenPath: "/private/client.token" }, runtimeCliAuth: [entry] },
  );
  value.backend.getRuntimeCliAuth = () => [current];
  try {
    assert.equal(await value.backend.start(), true);
    const [before] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(
      before.cliCommand,
      "/usr/bin/env ELECTRON_RUN_AS_NODE='1' " +
        "'/Applications/Shoggoth.app/Contents/MacOS/Shoggoth' " +
        "'/app.asar/app/agent-service/antigravity-acp-login.js' '--account' 'account-antigravity'",
    );
    assert.equal(before.cliRunnable, true);
    assert.deepEqual(
      [before.status.loggedIn, before.status.error],
      [false, "Antigravity ACP server is not installed; Sign in installs it"],
    );
    assert.equal(
      value.calls.some(({ request }) => request.method === "profile.auth.read"),
      false,
      "a runtime that is not installed is never probed",
    );
    current = { ...entry, binaryPath: "/state/runtime-bin/agy_acp_server.par" };
    delete current.unavailableReason;
    const [after] = (await value.backend.listOAuthProviders()).providers;
    assert.deepEqual([after.status.loggedIn, after.status.error], [true, null]);
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
  assert.throws(
    () =>
      fakeBackend(() => {}, {
        runtimeCliAuth: [
          { ...entry, loginCommand: { ...entry.loginCommand, executable: "Shoggoth" } },
        ],
      }),
    TypeError,
  );
});

test("Harness auth reads the runtime without a local credential and avoids custom endpoint Profiles", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-harness-auth-status-"));
  const paths = resolveServicePaths({ homeDir: root, userDataRoot: path.join(root, "data") });
  const descriptor = createRuntimeCliAuth({
    paths,
    homedir: root,
    parentEnv: {},
    resolveBundledCodexLayout: () => ({ runtimePath: path.join(root, "codex") }),
  }).find((entry) => entry.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID);
  const codex = profile({
    id: "profile-harness-auth",
    agentId: "harness-auth",
    providerRef: null,
    runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
    isDefault: false,
  });
  const endpoint = profile({ runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID });
  let authStatus = "authenticated";
  let authError = null;
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [endpoint, codex]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") {
        assert.equal(
          request.params.profileId,
          codex.id,
          "an endpoint cannot prove the account's OAuth login",
        );
        if (authError)
          throw Object.assign(new Error("temporary auth status failure"), { code: authError });
        return { status: authStatus };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { runtimeCliAuth: [descriptor] },
  );
  t.after(async () => {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(fs.existsSync(path.join(descriptor.accountHome, "auth.json")), false);
  assert.equal(await value.backend.start(), true);
  for (const status of ["authenticated", "unauthenticated", "unverified"]) {
    authStatus = status;
    const [provider] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(provider.status.loggedIn, status === "authenticated", status);
    assert.equal(
      provider.status.verification,
      status === "unverified" ? "unverified" : undefined,
      status,
    );
    assert.equal(provider.status.error, null);
  }
  authError = "CODEX_NATIVE_AUTH_READ_FAILED";
  const [unavailable] = (await value.backend.listOAuthProviders()).providers;
  assert.equal(unavailable.status.loggedIn, false);
  assert.equal(unavailable.status.verification, "unverified");
  assert.equal(unavailable.status.error, null);
  assert.equal(
    value.calls.filter(({ request }) => request.method === "profile.auth.read").length,
    4,
  );
  assert.equal(fs.existsSync(path.join(descriptor.accountHome, "auth.json")), false);
});

test("a custom endpoint alone cannot turn the Harness OAuth account green", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-harness-endpoint-auth-"));
  const paths = resolveServicePaths({ homeDir: root, userDataRoot: path.join(root, "data") });
  const descriptor = createRuntimeCliAuth({
    paths,
    homedir: root,
    parentEnv: {},
    resolveBundledCodexLayout: () => ({ runtimePath: path.join(root, "codex") }),
  }).find((entry) => entry.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID);
  fs.mkdirSync(descriptor.accountHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(descriptor.accountHome, "auth.json"), '{"fixture":true}\n', {
    mode: 0o600,
  });
  const endpoint = profile({ runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [endpoint]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") return { status: "authenticated" };
      throw new Error(`unexpected ${request.method}`);
    },
    { runtimeCliAuth: [descriptor] },
  );
  t.after(async () => {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(await value.backend.start(), true);
  const [provider] = (await value.backend.listOAuthProviders()).providers;
  assert.equal(provider.status.loggedIn, false);
  assert.equal(provider.status.verification, "unverified");
  assert.equal(
    value.calls.some(({ request }) => request.method === "profile.auth.read"),
    false,
  );
});

test("Harness status keeps unsafe local credentials blocked before a Runtime read", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-harness-auth-safety-"));
  const paths = resolveServicePaths({ homeDir: root, userDataRoot: path.join(root, "data") });
  const descriptor = createRuntimeCliAuth({
    paths,
    homedir: root,
    parentEnv: {},
    resolveBundledCodexLayout: () => ({ runtimePath: path.join(root, "codex") }),
  }).find((entry) => entry.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID);
  fs.mkdirSync(descriptor.accountHome, { recursive: true, mode: 0o700 });
  const credentialPath = path.join(descriptor.accountHome, "auth.json");
  fs.writeFileSync(credentialPath, '{"fixture":true}\n', { mode: 0o644 });
  const codex = profile({
    providerRef: null,
    runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [codex]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") return { status: "authenticated" };
      throw new Error(`unexpected ${request.method}`);
    },
    { runtimeCliAuth: [descriptor] },
  );
  t.after(async () => {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  assert.equal(await value.backend.start(), true);
  const [provider] = (await value.backend.listOAuthProviders()).providers;
  assert.equal(provider.status.loggedIn, false);
  assert.equal(provider.status.error, "Managed CLI credential permissions are unsafe");
  assert.equal(
    value.calls.some(({ request }) => request.method === "profile.auth.read"),
    false,
  );
  assert.equal(
    fs.statSync(credentialPath).mode & 0o777,
    0o644,
    "status checks never repair credentials implicitly",
  );
});

test("account status checks allow cold Runtime initialization through Profiles and Bindings", async () => {
  const requests = [];
  const backend = new ShoggothBackend({
    readToken: () => "fixture-token",
    requestService: async (_paths, request, options) => {
      requests.push({ request, options });
      // A cold native host may need more than the ordinary five-second control deadline.
      if (options.timeoutMs < 30_000)
        throw Object.assign(new Error("cold Runtime timed out"), { code: "REQUEST_TIMEOUT" });
      return { status: "authenticated" };
    },
  });
  for (const [method, params] of [
    ["profile.auth.read", { profileId: "profile-grok" }],
    ["profile.binding.auth.read", { profileId: "profile-grok", bindingId: "binding-grok" }],
  ])
    assert.deepEqual(await backend._call(method, params), { status: "authenticated" });
  assert.equal(requests.length, 2);
  assert.ok(
    requests.every(
      ({ options }) => Number.isSafeInteger(options.timeoutMs) && options.timeoutMs <= 45_000,
    ),
  );
});

test("empty managed credential storage remains logged out without a Runtime auth probe", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-proof-"));
  const homeRoot = path.join(root, "codex");
  const runtimeHome = path.join(homeRoot, "runtime-codex");
  fs.mkdirSync(runtimeHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(runtimeHome, "auth.json"), "{}\n", { mode: 0o600 });
  const codex = profile({
    id: "profile-codex",
    agentId: "shoggoth-codex",
    name: "Codex",
    runtimeProfileId: "runtime-codex",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [codex]);
      if (request.method === "chat.session.list") return page("sessions", []);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      paths: { tokenPath: "/private/client.token" },
      runtimeCliAuth: [
        {
          runtime: "codex",
          name: "Codex",
          binaryPath: "/opt/shoggoth/codex",
          runtimeAccountId: "fixture-runtime-account",
          accountHome: runtimeHome,
          processHome: root,
          homeEnv: "CODEX_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/codex",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const [provider] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(provider.status.loggedIn, false);
    assert.equal(provider.status.error, null);
    assert.equal(Object.hasOwn(provider.status, "verification"), false);
    assert.equal(
      value.calls.filter(({ request }) => request.method === "profile.auth.read").length,
      0,
    );
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("managed credential file alone never claims a successful Runtime login", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-proof-"));
  const homeRoot = path.join(root, "codex");
  const runtimeHome = path.join(homeRoot, "runtime-codex");
  fs.mkdirSync(runtimeHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(runtimeHome, "auth.json"), '{"token":"test-only"}\n', { mode: 0o600 });
  const codex = profile({
    id: "profile-codex",
    agentId: "shoggoth-codex",
    name: "Codex",
    runtimeProfileId: "runtime-codex",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [codex]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") return { status: "unverified" };
      throw new Error(`unexpected ${request.method}`);
    },
    {
      paths: { tokenPath: "/private/client.token" },
      runtimeCliAuth: [
        {
          runtime: "codex",
          name: "Codex",
          binaryPath: "/opt/shoggoth/codex",
          runtimeAccountId: "fixture-runtime-account",
          accountHome: runtimeHome,
          processHome: root,
          homeEnv: "CODEX_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/codex",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const [provider] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(provider.status.loggedIn, false);
    assert.equal(provider.status.error, null);
    assert.equal(provider.status.verification, "unverified");
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("managed credential stays unverified when Runtime auth proof is temporarily unavailable", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-unavailable-"));
  const homeRoot = path.join(root, "grok-build");
  const runtimeHome = path.join(homeRoot, "runtime-grok");
  fs.mkdirSync(runtimeHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(runtimeHome, "auth.json"), '{"token":"test-only"}\n', { mode: 0o600 });
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const transientCodes = [
    "SERVICE_UNAVAILABLE",
    "REQUEST_TIMEOUT",
    "SERVICE_DISCONNECTED",
    "PROFILE_AUTH_STATUS_UNAVAILABLE",
    "PROFILE_SERVICE_CLOSED",
  ];
  let authErrorCode = transientCodes[0];
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [grok]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") {
        const error = new Error("temporary Service timeout");
        error.code = authErrorCode;
        throw error;
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      paths: { tokenPath: "/private/client.token" },
      runtimeCliAuth: [
        {
          runtime: "grok-build",
          name: "Grok",
          binaryPath: "/opt/shoggoth/grok",
          runtimeAccountId: "fixture-runtime-account",
          accountHome: runtimeHome,
          processHome: root,
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    for (const code of transientCodes) {
      authErrorCode = code;
      const [provider] = (await value.backend.listOAuthProviders()).providers;
      assert.deepEqual(provider.status, {
        loggedIn: false,
        source: null,
        sourceLabel: null,
        tokenPreview: null,
        expiresAt: null,
        hasRefreshToken: false,
        error: null,
        verification: "unverified",
      });
    }
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("managed auth integrity failures remain a fixed visible error", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-integrity-"));
  const homeRoot = path.join(root, "grok-build");
  const runtimeHome = path.join(homeRoot, "runtime-grok");
  fs.mkdirSync(runtimeHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(runtimeHome, "auth.json"), '{"token":"test-only"}\n', { mode: 0o600 });
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [grok]);
      if (request.method === "chat.session.list") return page("sessions", []);
      if (request.method === "profile.auth.read") {
        const error = new Error("sensitive symlink path");
        error.code = "UNSAFE_SYMLINK";
        throw error;
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      runtimeCliAuth: [
        {
          runtime: "grok-build",
          name: "Grok",
          binaryPath: "/opt/shoggoth/grok",
          runtimeAccountId: "fixture-runtime-account",
          accountHome: runtimeHome,
          processHome: root,
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const [provider] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(provider.status.loggedIn, false);
    assert.equal(provider.status.error, "Unable to verify managed CLI authentication");
    assert.equal(Object.hasOwn(provider.status, "verification"), false);
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("unsafe managed credential permissions remain a visible local error", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-unsafe-"));
  const homeRoot = path.join(root, "grok-build");
  const runtimeHome = path.join(homeRoot, "runtime-grok");
  fs.mkdirSync(runtimeHome, { recursive: true, mode: 0o700 });
  const credentialPath = path.join(runtimeHome, "auth.json");
  fs.writeFileSync(credentialPath, "{}\n", { mode: 0o600 });
  fs.chmodSync(credentialPath, 0o644);
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [grok]);
      if (request.method === "chat.session.list") return page("sessions", []);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      runtimeCliAuth: [
        {
          runtime: "grok-build",
          name: "Grok",
          binaryPath: "/opt/shoggoth/grok",
          runtimeAccountId: "fixture-runtime-account",
          accountHome: runtimeHome,
          processHome: root,
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const [provider] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(provider.status.loggedIn, false);
    assert.equal(provider.status.error, "Managed CLI credential permissions are unsafe");
    assert.equal(Object.hasOwn(provider.status, "verification"), false);
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("invalid managed credential path remains a visible local error", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-runtime-auth-path-"));
  const homeRoot = path.join(root, "grok-build");
  fs.mkdirSync(homeRoot, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(homeRoot, "runtime-grok"), "not a directory\n", { mode: 0o600 });
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [grok]);
      if (request.method === "chat.session.list") return page("sessions", []);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      runtimeCliAuth: [
        {
          runtime: "grok-build",
          name: "Grok",
          binaryPath: "/opt/shoggoth/grok",
          runtimeAccountId: "fixture-runtime-account",
          accountHome: path.join(homeRoot, "runtime-grok"),
          processHome: root,
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok",
        },
      ],
    },
  );
  try {
    assert.equal(await value.backend.start(), true);
    const [provider] = (await value.backend.listOAuthProviders()).providers;
    assert.equal(provider.status.loggedIn, false);
    assert.equal(provider.status.error, "Managed CLI credential path cannot be inspected");
    assert.equal(Object.hasOwn(provider.status, "verification"), false);
  } finally {
    await value.backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("missing managed CLI remains discoverable with docs and no runnable command", async () => {
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    runtimeProfileId: "runtime-grok",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const value = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [grok]);
      if (request.method === "chat.session.list") return page("sessions", []);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      runtimeCliAuth: [
        {
          runtime: "grok-build",
          runtimeAccountId: "fixture-runtime-account",
          name: "Grok",
          binaryPath: null,
          unavailableReason: "Grok CLI is not installed",
          accountHome: "/private/shoggoth/grok-build",
          processHome: "/private/shoggoth",
          homeEnv: "GROK_HOME",
          accountKind: "native-user",
          credentialFile: "auth.json",
          loginArgs: ["login", "--device-auth"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.test/grok-install",
        },
      ],
    },
  );
  assert.equal(await value.backend.start(), true);
  const [provider] = (await value.backend.listOAuthProviders()).providers;
  assert.deepEqual(
    {
      id: provider.id,
      cliCommand: provider.cliCommand,
      cliRunnable: provider.cliRunnable,
      disconnectCommand: provider.disconnectCommand,
      error: provider.status.error,
      docsUrl: provider.docsUrl,
    },
    {
      id: "fixture-runtime-account",
      cliCommand: "",
      cliRunnable: false,
      disconnectCommand: null,
      error: "Grok CLI is not installed",
      docsUrl: "https://example.test/grok-install",
    },
  );
  await value.backend.stop();
});

test("management agent list and detail expose enabled Shoggoth profiles", async (t) => {
  const userDataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-agent-workspace-detail-"));
  t.after(() => fs.rmSync(userDataRoot, { recursive: true, force: true }));
  const defaultWorkspaceDir = path.join(userDataRoot, "shoggoth-core", "workspaces");
  const agentDir = path.join(defaultWorkspaceDir, "profile-default");
  const nameLinks = path.join(userDataRoot, "agents-by-name");
  const { backend } = await readyBackend(
    (request) => {
      assert.equal(request.method, "harness.definition.meta");
      return {
        current: {
          revision: 3,
          actor: "user",
          reason: "unit",
          updatedAt: 100,
          documents: {
            IDENTITY: {
              kind: "IDENTITY",
              contentHash: "a".repeat(64),
              byteLength: 10,
              revision: 3,
            },
            SOUL: { kind: "SOUL", contentHash: "b".repeat(64), byteLength: 20, revision: 3 },
            USER: { kind: "USER", contentHash: "c".repeat(64), byteLength: 30, revision: 3 },
            AGENTS: { kind: "AGENTS", contentHash: "d".repeat(64), byteLength: 40, revision: 3 },
          },
        },
        history: [],
        historyHasMore: false,
        files: [
          { kind: "IDENTITY", name: "IDENTITY.md", readOnly: false },
          { kind: "USER", name: "USER.md", readOnly: true },
        ],
      };
    },
    { paths: { tokenPath: "/private/client.token", userDataRoot, defaultWorkspaceDir } },
  );
  assert.deepEqual(await backend.listAgents(), [
    {
      id: "shoggoth-default",
      name: "Shoggoth",
      codexAutomationOwner: false,
      model: "openai/gpt-5",
      provider: "openrouter",
      runtime: "codex",
      runtimeAccountId: "fixture-runtime-account",
      environmentKind: undefined,
      sharedAgentCount: 1,
      isDefault: true,
      backendId: "shoggoth",
    },
  ]);
  assert.deepEqual(await backend.getAgent("shoggoth-default"), {
    id: "shoggoth-default",
    name: "Shoggoth",
    codexAutomationOwner: false,
    model: "openai/gpt-5",
    provider: "openrouter",
    runtime: "codex",
    runtimeAccountId: "fixture-runtime-account",
    environmentKind: undefined,
    sharedAgentCount: 1,
    profile: "profile-default",
    managedWorkspace: { path: agentDir, exists: false },
    isDefault: true,
    protected: true,
    archived: false,
    lifecycleState: "active",
    updatedAt: 100,
    files: [
      { name: "IDENTITY.md", size: 10, readOnly: false },
      { name: "USER.md", size: 30, readOnly: true },
      { name: "HEARTBEAT.md", readOnly: false },
    ],
    definitionRevision: 3,
    backendId: "shoggoth",
  });
  assert.equal(fs.existsSync(agentDir), false, "reading the detail does not create the directory");
  fs.mkdirSync(agentDir, { recursive: true });
  assert.deepEqual((await backend.getAgent("shoggoth-default")).managedWorkspace, {
    path: agentDir,
    exists: true,
  });
  fs.mkdirSync(nameLinks);
  const link = path.join(nameLinks, "Shoggoth");
  fs.symlinkSync(path.relative(nameLinks, agentDir), link, "dir");
  assert.deepEqual((await backend.getAgent("shoggoth-default")).managedWorkspace, {
    path: agentDir,
    exists: true,
  });
  await assert.rejects(
    () => backend.getAgent("shoggoth-missing"),
    (error) => error.code === "AGENT_NOT_FOUND",
  );
});

test("native agent cards pin Shoggoth first, then keep first connection order", async () => {
  const grok = profile({
    id: "profile-grok",
    agentId: "shoggoth-grok",
    name: "Grok",
    runtime: "grok-build",
    isDefault: false,
    createdAt: 200,
    updatedAt: 250,
  });
  const codex = profile({
    id: "profile-codex",
    agentId: "shoggoth-codex",
    name: "Codex",
    isDefault: false,
    createdAt: 150,
    updatedAt: 500,
  });
  const pi = profile({
    id: "profile-pi",
    agentId: "shoggoth-pi",
    name: "Pi",
    runtime: "pi",
    isDefault: false,
    createdAt: 150,
    updatedAt: 150,
  });
  const shoggoth = profile({ createdAt: 300, updatedAt: 300 });
  // Equal timestamps retain the service's persisted insertion order (Pi before Codex).
  // updatedAt changes on reconnect but must not change card numbers.
  const profiles = [grok, pi, shoggoth, codex];
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "agent.lifecycle.list")
        return {
          agents: profiles.map((item) => ({
            profile: item,
            state: "active",
            pendingOperationId: null,
          })),
        };
      throw new Error(`unexpected ${request.method}`);
    },
    { profiles, sessions: [] },
  );
  const expected = ["shoggoth-default", "shoggoth-pi", "shoggoth-codex", "shoggoth-grok"];
  assert.deepEqual(
    (await backend.listAgents()).map((agent) => agent.id),
    expected,
  );
  assert.deepEqual(
    (await backend.listAgents({ lifecycle: "all" })).map((agent) => agent.id),
    expected,
  );
});

test("the facade creates, updates, archives and restores a long-lived Agent", async () => {
  const profiles = [
    profile({
      id: "profile-codex",
      agentId: "shoggoth-codex",
      name: "Codex",
      runtimeProfileId: "shoggoth-codex-cli-v1",
      providerRef: null,
      defaultModel: null,
      isDefault: false,
    }),
  ];
  const created = profile({
    id: "33333333-3333-8333-8333-333333333333",
    agentId: "shoggoth-agent-33333333-3333-8333-8333-333333333333",
    name: "Reviewer",
    runtimeProfileId: "shoggoth-agent-33333333-3333-8333-8333-333333333333-runtime-v1",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
    createdAt: 1234,
    updatedAt: 1234,
  });
  let pendingRestoreOperationId = null;
  let restoreAttempts = 0;
  const value = fakeBackend((request) => {
    if (request.method === "profile.list") {
      return page(
        "profiles",
        profiles.filter((item) => item.enabled),
      );
    }
    if (request.method === "chat.session.list") return page("sessions", []);
    if (request.method === "agent.lifecycle.list") {
      return {
        agents: profiles.map((item) => ({
          profile: item,
          state:
            item.id === created.id && pendingRestoreOperationId
              ? "restoring"
              : item.enabled
                ? "active"
                : "archived",
          pendingOperationId: item.id === created.id ? pendingRestoreOperationId : null,
        })),
      };
    }
    if (request.method === "agent.create") {
      profiles.push(created);
      return { profile: created };
    }
    const index = profiles.findIndex((item) => item.id === request.params.profileId);
    assert.notEqual(index, -1);
    if (request.method === "agent.update") {
      profiles[index] = {
        ...profiles[index],
        name: request.params.name,
        defaultCwd: request.params.defaultCwd,
        updatedAt: profiles[index].updatedAt + 1,
      };
    } else if (request.method === "agent.archive") {
      profiles[index] = {
        ...profiles[index],
        enabled: false,
        updatedAt: profiles[index].updatedAt + 1,
      };
    } else if (request.method === "agent.restore") {
      restoreAttempts += 1;
      if (restoreAttempts === 1) {
        profiles[index] = {
          ...profiles[index],
          enabled: true,
          updatedAt: profiles[index].updatedAt + 1,
        };
        pendingRestoreOperationId = request.params.operationId;
        const error = new Error("injected post-publish interruption");
        error.code = "AGENT_INITIALIZATION_FAILED";
        throw error;
      }
      assert.equal(request.params.operationId, pendingRestoreOperationId);
      pendingRestoreOperationId = null;
    } else {
      throw new Error(`unexpected ${request.method}`);
    }
    return { profile: profiles[index] };
  });
  assert.equal(await value.backend.start(), true);
  assert.equal(value.backend.getBackendDescriptor().agentLifecycle.restore, true);
  const added = await value.backend.createAgent({ name: "Reviewer" });
  assert.equal(added.id, created.agentId);
  assert.equal(value.backend.ownsAgentId(created.agentId), true);
  await value.backend.updateAgent(created.agentId, { name: "Reviewer 2" });
  assert.equal(
    (await value.backend.listAgents()).find((item) => item.id === created.agentId).name,
    "Reviewer 2",
  );
  await value.backend.deleteAgent(created.agentId);
  assert.equal(value.backend.ownsAgentId(created.agentId), false);
  const archived = (await value.backend.listAgents({ lifecycle: "archived" }))[0];
  assert.equal(archived.archived, true);
  const restoreOptions = {
    operationId: "restore-retry-fixed",
    expectedUpdatedAt: archived.updatedAt,
    createdAt: 1234,
  };
  await assert.rejects(
    () => value.backend.restoreAgent(created.agentId, restoreOptions),
    (error) => error.code === "AGENT_INITIALIZATION_FAILED",
  );
  await value.backend.restoreAgent(created.agentId, restoreOptions);
  assert.equal(value.backend.ownsAgentId(created.agentId), true);
});

test("archive retry after a roster refresh requires the original pending operation", async () => {
  const target = profile({
    id: "profile-codex",
    agentId: "shoggoth-codex",
    name: "Codex",
    runtimeProfileId: "shoggoth-codex-cli-v1",
    isDefault: false,
  });
  const retry = {
    operationId: "archive-retry",
    expectedUpdatedAt: target.updatedAt,
    createdAt: 1234,
  };
  let pending = null;
  const attempts = [];
  const { backend } = fakeBackend((request) => {
    if (request.method === "profile.list")
      return page(
        "profiles",
        [profile(), target].filter((p) => p.enabled),
      );
    if (request.method === "chat.session.list") return page("sessions", []);
    if (request.method === "agent.lifecycle.list")
      return {
        agents: [
          { profile: profile(), state: "active", pendingOperationId: null },
          {
            profile: target,
            state: target.enabled ? "active" : pending ? "archive-repair" : "archived",
            pendingOperationId: pending,
          },
        ],
      };
    assert.equal(request.method, "agent.archive");
    attempts.push(request.params);
    if (attempts.length === 1) {
      target.enabled = false;
      target.updatedAt++;
      pending = request.params.operationId;
      throw Object.assign(new Error("failed to stop"), { code: "AGENT_RUNTIME_CLEANUP_FAILED" });
    }
    pending = null;
    return { profile: target };
  });
  try {
    assert.equal(await backend.start(), true);
    await assert.rejects(backend.deleteAgent(target.agentId, retry), {
      code: "AGENT_RUNTIME_CLEANUP_FAILED",
    });
    await backend._refreshManagedProfiles();
    assert.equal(backend.ownsAgentId(target.agentId), false);
    await assert.rejects(backend.deleteAgent(target.agentId, { ...retry, operationId: "other" }), {
      code: "AGENT_NOT_FOUND",
    });
    await assert.rejects(backend.deleteAgent("missing", retry), { code: "AGENT_NOT_FOUND" });
    await backend.deleteAgent(target.agentId, retry);
    await assert.rejects(backend.deleteAgent(target.agentId), { code: "AGENT_NOT_FOUND" });
    assert.deepEqual(
      attempts,
      [1, 2].map(() => ({ profileId: target.id, ...retry })),
    );
  } finally {
    await backend.stop();
  }
});

test("a new Agent shows in Chat with its greeting, on the runtime chosen when creating it", async () => {
  const created = profile({
    id: "44444444-4444-8444-8444-444444444444",
    agentId: "shoggoth-agent-44444444-4444-8444-8444-444444444444",
    name: "CodeX",
    isDefault: false,
    createdAt: 1234,
    updatedAt: 1234,
  });
  const profiles = [profile()];
  const sessions = [session()];
  const order = [];
  const value = fakeBackend((request) => {
    order.push(request.method);
    if (request.method === "profile.list")
      return page(
        "profiles",
        profiles.filter((item) => item.enabled),
      );
    if (request.method === "chat.session.list") {
      return page(
        "sessions",
        sessions.filter((item) => item.profileId === request.params.profileId),
      );
    }
    if (request.method === "agent.lifecycle.list") {
      return {
        agents: profiles.map((item) => ({
          profile: item,
          state: "active",
          pendingOperationId: null,
        })),
      };
    }
    if (request.method === "agent.create") {
      profiles.push(created);
      return { profile: created };
    }
    // The Service gives every Agent without a conversation its default one and greets it.
    if (request.method === "agent.builtin.ensure") {
      const greeted =
        !profiles.includes(created) || sessions.some((item) => item.profileId === created.id)
          ? []
          : [created.id];
      if (greeted.length) sessions.push(session(SESSION_B, { profileId: created.id, title: null }));
      return { createdProfileIds: [], greetedProfileIds: greeted };
    }
    if (request.method === "codex.automation.owner")
      return { ownerProfileId: null, ownerAgentId: null };
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await value.backend.start(), true);
  // Stand-ins for Agents -> Runtime: the chosen CLI becomes the default Binding.
  value.backend.getAgentRuntimeBindings = async () => ({
    revision: 1,
    bindings: [
      { id: "binding-codex-cli", enabled: true, runtimeAccountId: "native-codex-default-v1" },
    ],
    availability: [{ bindingId: "binding-codex-cli", available: true }],
  });
  value.backend.setAgentDefaultBinding = async () => {
    order.push("set default runtime");
  };
  order.length = 0;
  const added = await value.backend.createAgent({
    name: "CodeX",
    runtimeAccountId: "native-codex-default-v1",
  });
  assert.equal(added.id, created.agentId);
  assert.equal(added.runtimeSwitchFailed, undefined);
  const greetedAt = order.lastIndexOf("agent.builtin.ensure");
  assert.ok(
    order.indexOf("set default runtime") >= 0 && order.indexOf("set default runtime") < greetedAt,
    `the default conversation follows the chosen runtime: ${order.join(", ")}`,
  );
  assert.ok(
    order.lastIndexOf("chat.session.list") > greetedAt,
    "Chat reloads after the Service added the conversation",
  );
  assert.deepEqual(
    value.backend
      .getSessionRows()
      .filter((row) => row.agentId === created.agentId)
      .map((row) => row.sessionId),
    [SESSION_B],
    "the new Agent is in the Chat list",
  );
});

test("a finished sign-in creates the built-in Agent of a CLI it just installed", async () => {
  let ensures = 0;
  const { backend } = await readyBackend((request) => {
    if (request.method === "agent.builtin.ensure") {
      ensures += 1;
      return { createdProfileIds: [], greetedProfileIds: [] };
    }
    if (request.method === "codex.automation.owner")
      return { ownerProfileId: null, ownerAgentId: null };
    if (request.method === "runtime.account.login.read") {
      return {
        login: {
          requestId: "login-1",
          mode: "browser",
          status: "succeeded",
          updatedAt: 1,
          errorCode: null,
          authUrl: null,
          stage: null,
          browserOpened: true,
          instructions: null,
          codeRequired: false,
        },
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const before = ensures;
  backend._loginSessions = new Map([["login-1", "native-antigravity-default-v1"]]);
  assert.equal(
    (await backend.pollOAuthSession("native-antigravity-default-v1", "login-1")).status,
    "approved",
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    ensures,
    before + 1,
    "Antigravity's sign-in installs its server, so its Agent may now be created",
  );
});

test("user-installed native Skills use a global registry revision through the backend", async () => {
  let profileRevision = 4;
  let registryVersion = 7;
  const skill = (patch = {}) => ({
    id: "careful-review",
    name: "careful-review",
    version: "1.0.0",
    description: "Review a change carefully",
    source: "user",
    globalEnabled: true,
    contentHash: "a".repeat(64),
    requiredTools: [],
    requiredRuntimeCapabilities: ["filesystem"],
    sourceCompatibility: ["shoggoth", "codex"],
    enabled: true,
    eligible: true,
    ineligibleReason: null,
    ...patch,
  });
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "harness.skills.list") {
      return {
        registryRevision: "b".repeat(64),
        registryVersion,
        profileRevision,
        items: [skill()],
        nextCursor: 1,
        hasMore: false,
      };
    }
    if (request.method === "harness.skills.global.set") {
      registryVersion += 1;
      return {
        registryRevision: registryVersion,
        skill: skill({ enabled: request.params.enabled, globalEnabled: request.params.enabled }),
      };
    }
    if (request.method === "harness.skills.install") {
      registryVersion += 1;
      return { registryRevision: registryVersion, skill: skill() };
    }
    if (request.method === "harness.skills.preview") {
      return { skill: skill(), content: "# Careful review\n", nextCursor: 17, hasMore: false };
    }
    if (request.method === "harness.skills.uninstall") {
      registryVersion += 1;
      return { registryRevision: registryVersion, skill: skill() };
    }
    if (request.method === "harness.skills.usage") {
      return { supported: true, skills: { "careful-review": { "profile-default": 3 } } };
    }
    throw new Error(`unexpected ${request.method}`);
  });

  assert.deepEqual(await backend.getSkills({ agentId: "shoggoth-default" }), [
    {
      name: "careful-review",
      description: "Review a change carefully",
      enabled: true,
      backendId: "shoggoth",
      category: "Shoggoth native",
      emoji: "🧩",
      id: "careful-review",
      version: "1.0.0",
      source: "user",
      globalEnabled: true,
      globalSettingRevision: undefined,
      contentHash: "a".repeat(64),
      requiredTools: [],
      requiredRuntimeCapabilities: ["filesystem"],
      sourceCompatibility: ["shoggoth", "codex"],
      eligible: true,
      ineligibleReason: null,
      profileId: "profile-default",
      agentId: "shoggoth-default",
      registryRevision: "b".repeat(64),
      registryVersion: 7,
      profileRevision: 4,
    },
  ]);
  const disabled = await backend.updateSkill(
    "careful-review",
    { enabled: false },
    {
      agentId: "shoggoth-default",
    },
  );
  assert.equal(disabled.enabled, false);
  assert.equal(disabled.profileRevision, 4);
  assert.equal(disabled.registryVersion, 8);
  await backend.installSkill("/trusted/package", { agentId: "shoggoth-default" });
  assert.match(
    (
      await backend.previewSkill("careful-review", {
        agentId: "shoggoth-default",
      })
    ).content,
    /Careful review/u,
  );
  await backend.uninstallSkill("careful-review", { agentId: "shoggoth-default" });
  assert.deepEqual(await backend.getSkillUsage(), {
    supported: true,
    skills: { "careful-review": { "shoggoth-default": 3 } },
  });

  const enableCall = calls.find(
    ({ request }) => request.method === "harness.skills.global.set",
  ).request;
  assert.deepEqual(enableCall.params, {
    profileId: "profile-default",
    skillId: "careful-review",
    source: "user",
    version: "1.0.0",
    enabled: false,
    expectedRevision: 7,
  });
  const installCall = calls.find(
    ({ request }) => request.method === "harness.skills.install",
  ).request;
  assert.equal(installCall.params.sourcePath, "/trusted/package");
  assert.equal(installCall.params.expectedRevision, 8, "install reads the version the toggle left");
});

test("native Skill operations resolve exact package identity and reject ambiguous names", async () => {
  const packages = [
    { id: "review", version: "1.0.0" },
    { id: "review", version: "1.0.1" },
    { id: "other-review", version: "1.0.1" },
  ].map((identity) => ({
    ...identity,
    name: "review",
    description: "Review",
    source: "user",
    contentHash: "a".repeat(64),
    requiredTools: [],
    requiredRuntimeCapabilities: [],
    sourceCompatibility: ["shoggoth"],
    enabled: false,
    eligible: true,
    ineligibleReason: null,
  }));
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "harness.skills.list")
      return {
        registryRevision: "b".repeat(64),
        registryVersion: 3,
        profileRevision: 4,
        items: packages,
        nextCursor: 3,
        hasMore: false,
      };
    const selected = packages.find(
      (item) => item.id === request.params.skillId && item.version === request.params.version,
    );
    assert.ok(selected, "IPC must carry an exact package identity");
    if (request.method === "harness.skills.global.set")
      return {
        registryRevision: 4,
        skill: {
          ...selected,
          enabled: request.params.enabled,
          globalEnabled: request.params.enabled,
        },
      };
    if (request.method === "harness.skills.preview")
      return {
        skill: selected,
        content: selected.version,
        nextCursor: 5,
        hasMore: false,
      };
    if (request.method === "harness.skills.uninstall")
      return { registryRevision: 4, skill: selected };
    throw new Error(`unexpected ${request.method}`);
  });
  const options = { agentId: "shoggoth-default", id: "review", source: "user", version: "1.0.1" };
  assert.equal((await backend.previewSkill("review", options)).content, "1.0.1");
  await backend.updateSkill("review", { ...options, enabled: true }, options);
  await backend.uninstallSkill("review", options);
  const targeted = calls.filter(({ request }) =>
    /^harness.skills.(global.set|preview|uninstall)$/u.test(request.method),
  );
  assert.equal(targeted.length, 3);
  for (const { request } of targeted) {
    assert.equal(request.params.skillId, "review");
    assert.equal(request.params.version, "1.0.1");
  }
  for (const invoke of [
    () => backend.previewSkill("review", { agentId: options.agentId }),
    () => backend.uninstallSkill("review", { agentId: options.agentId, version: "1.0.1" }),
    () => backend.updateSkill("review", { enabled: true }, { agentId: options.agentId }),
  ])
    await assert.rejects(invoke, { code: "SKILL_IDENTITY_AMBIGUOUS" });
  assert.equal(
    calls.filter(({ request }) =>
      /^harness.skills.(global.set|preview|uninstall)$/u.test(request.method),
    ).length,
    3,
  );
});

test("native Skills reject profile-less access and never fall back across shared agents", async () => {
  const secondary = profile({
    id: "profile-reviewer",
    agentId: "shoggoth-reviewer",
    name: "Reviewer",
    runtimeProfileId: "runtime-reviewer",
    isDefault: false,
  });
  const skill = {
    id: "careful-review",
    name: "careful-review",
    version: "1.0.0",
    description: "Review carefully",
    source: "user",
    contentHash: "a".repeat(64),
    requiredTools: [],
    requiredRuntimeCapabilities: [],
    sourceCompatibility: ["shoggoth", "codex"],
    enabled: true,
    eligible: true,
    ineligibleReason: null,
  };
  const { backend, calls } = await readyBackend(
    (request) => {
      if (request.method === "harness.skills.list") {
        return {
          registryRevision: "b".repeat(64),
          registryVersion: 7,
          profileRevision: 4,
          items: [skill],
          nextCursor: 1,
          hasMore: false,
        };
      }
      if (request.method === "harness.skills.global.set") {
        return {
          registryRevision: 8,
          skill: {
            ...skill,
            enabled: request.params.enabled,
            globalEnabled: request.params.enabled,
          },
        };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { profiles: [profile(), secondary] },
  );

  const profileLessOperations = [
    () => backend.getSkills(),
    () => backend.updateSkill("careful-review", { enabled: false }),
    () => backend.installSkill("/trusted/package"),
    () => backend.uninstallSkill("careful-review"),
    () => backend.previewSkill("careful-review"),
  ];
  for (const operation of profileLessOperations) {
    await assert.rejects(operation, (error) => error.code === "INVALID_PARAMS");
  }
  assert.equal(calls.length, 0);

  await backend.updateSkill(
    "careful-review",
    { enabled: false },
    {
      agentId: secondary.agentId,
    },
  );
  assert.deepEqual(
    calls.map(({ request }) => [request.method, request.params.profileId]),
    [
      ["harness.skills.list", secondary.id],
      ["harness.skills.global.set", secondary.id],
    ],
  );
});

test("Computer Use status remains profile-scoped through backend contract", async () => {
  const state = {
    available: true,
    driverVersion: "0.22.0",
    contractVersion: "0.7.0",
    permissions: { accessibility: true, screenRecording: false },
    sessions: [
      {
        id: "computer-session-1",
        profileId: "profile-default",
        workRunId: "run-1",
        allowedApplications: ["com.apple.TextEdit"],
        status: "paused",
        createdAt: 100,
        updatedAt: 101,
        expiresAt: 700,
        pauseReason: "user_takeover",
      },
    ],
  };
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "harness.computer.status") return state;
    throw new Error(`unexpected ${request.method}`);
  });
  assert.deepEqual(await backend.getAgentComputerState("shoggoth-default"), {
    supported: true,
    ...state,
  });
  assert.deepEqual(
    calls.find(({ request }) => request.method === "harness.computer.status").request.params,
    { profileId: "profile-default" },
  );
});

test("management usage exposes Shoggoth Agent/model/date/session aggregates", async () => {
  const parts = {
    totalTokens: 90,
    totalCost: 0,
    inputTokens: 40,
    outputTokens: 20,
    cacheReadTokens: 20,
    cacheWriteTokens: 0,
    reasoningTokens: 10,
  };
  const series = {
    daily: [{ date: "2026-08-25", ...parts }],
    totals: { ...parts, missingCostEntries: 1 },
  };
  const breakdown = {
    byModel: [{ model: "openai/gpt-5", provider: "openrouter", count: 1, ...parts }],
    byAgent: [{ agentId: "shoggoth-default", ...parts }],
    bySource: [
      {
        id: "shoggoth-default",
        label: "Shoggoth",
        kind: "agent",
        backendId: "shoggoth",
        profile: "profile-default",
        model: "openai/gpt-5",
        provider: "openrouter",
        ...parts,
      },
    ],
    totals: { ...parts, missingCostEntries: 1 },
    modelDaily: [
      {
        date: "2026-08-25",
        model: "openai/gpt-5",
        provider: "openrouter",
        tokens: 90,
        cost: 0,
      },
    ],
    topSessions: [
      {
        key: `shoggoth:chat:${SESSION_A}`,
        label: "Shoggoth · Chat",
        sessionId: SESSION_A,
        agentId: "shoggoth-default",
        model: "openai/gpt-5",
        models: [{ model: "openai/gpt-5", tokens: 90 }],
        totalTokens: 90,
        totalCost: 0,
        updatedAt: 1234,
      },
    ],
    sourceKind: "agent",
  };
  const value = await readyBackend((request) => {
    if (request.method === "usage.series") return series;
    if (request.method === "usage.breakdown") return breakdown;
    throw new Error(`unexpected ${request.method}`);
  });
  assert.deepEqual(await value.backend.getUsageSeries("30d"), series);
  assert.deepEqual(await value.backend.getUsageBreakdown("30d"), breakdown);
  assert.deepEqual(
    value.calls.map(({ request }) => [request.method, request.params]),
    [
      ["usage.series", { range: "30d", backendId: "shoggoth" }],
      ["usage.breakdown", { range: "30d", backendId: "shoggoth" }],
    ],
  );

  const invalid = await readyBackend((request) => {
    if (request.method === "usage.series") return { daily: [], totals: { totalTokens: -1 } };
    throw new Error(`unexpected ${request.method}`);
  });
  await assert.rejects(
    () => invalid.backend.getUsageSeries("today"),
    (error) => error.code === "USAGE_RESPONSE_INVALID",
  );
});

test("status retries a failed startup after the background Service becomes available", async () => {
  let available = false;
  const { backend, calls } = fakeBackend((request) => {
    if (!available) throw new Error("service unavailable");
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") return page("sessions", [session()]);
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await backend.start(), false);
  available = true;
  assert.deepEqual(await backend.getStatus(), {
    id: "shoggoth",
    name: "Shoggoth",
    connected: false,
    info: {
      connectionMode: "builtin-service",
      state: "starting",
      starting: true,
      readyAgentIds: [],
    },
  });
  await waitForCondition(() => backend.getAgents().length === 1);
  assert.deepEqual(await backend.getStatus(), {
    id: "shoggoth",
    name: "Shoggoth",
    connected: true,
    info: {
      connectionMode: "builtin-service",
      state: "started",
      agents: 1,
      sessions: 1,
      readyAgentIds: ["shoggoth-default"],
    },
  });
  assert.equal(calls.filter(({ request }) => request.method === "profile.list").length, 2);
});

test("待执行命令锁定阻止 profiles、connected 与 readyAgentIds", async () => {
  const { backend, calls } = fakeBackend(
    () => {
      throw new Error("unexpected profile read");
    },
    {
      readinessTimeoutMs: 20,
      serviceStatusTimeoutMs: 5,
      readinessIntervalMs: 1,
      serviceStatus: () => ({
        healthy: true,
        pendingCommandsLocked: true,
        mcpCredentialsLocked: false,
      }),
    },
  );
  assert.equal(await backend.start(), false);
  assert.equal(
    calls.some(({ request }) => request.method === "profile.list"),
    false,
  );
  assert.deepEqual(backend.getAgents(), []);
  const recovering = await backend.getStatus();
  assert.equal(recovering.connected, false);
  assert.deepEqual(recovering.info.readyAgentIds, []);
  await backend.stop();
});

test("MCP 凭据按需初始化时仍显示 OpenCode 并保持 Service 连接", async () => {
  const openCode = profile({
    id: "e7f48b2a-9c51-4d36-8f0e-2b8a71d5c603",
    agentId: "shoggoth-opencode",
    name: "OpenCode",
    runtime: "opencode",
    runtimeProfileId: "shoggoth-opencode-cli-v1",
    runtimeAccountId: "native-opencode-default-v1",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  const { backend, calls } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile(), openCode]);
      if (request.method === "chat.session.list") return page("sessions", []);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => ({
        healthy: true,
        pendingCommandsLocked: false,
        mcpCredentialsLocked: true,
      }),
      runtimeCliAuth: [
        {
          runtime: "opencode",
          name: "OpenCode",
          runtimeAccountId: "native-opencode-default-v1",
          binaryPath: "/opt/shoggoth/opencode",
          accountHome: "/private/opencode",
          processHome: "/private",
          homeEnv: null,
          accountKind: "native-user",
          credentialFile: null,
          credentialProbe: "runtime",
          loginArgs: ["auth", "login"],
          logoutArgs: ["auth", "logout"],
          docsUrl: "https://example.test/opencode",
        },
      ],
    },
  );
  assert.equal(
    await backend.start(),
    true,
    JSON.stringify(calls.map(({ request }) => request.method)),
  );
  assert.deepEqual(
    backend.getAgents().map((agent) => agent.id),
    ["shoggoth-default", "shoggoth-opencode"],
  );
  assert.equal(backend.getAgents()[1].name, "OpenCode");
  const status = await backend.getStatus();
  assert.equal(status.connected, true);
  assert.deepEqual(status.info.readyAgentIds, ["shoggoth-default", "shoggoth-opencode"]);
  await backend.stop();
});

test("同一 single-flight 在解锁后发布快照并通知 registry 一次", async () => {
  let statusCalls = 0;
  const readyEvents = [];
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") return page("sessions", [session()]);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      readinessIntervalMs: 1,
      serviceStatus: () => readyStatus(++statusCalls >= 3),
    },
  );
  const notify = (event) => {
    readyEvents.push(event);
    throw new Error("registry listener failure must be isolated");
  };
  const first = backend.start({ onPartialReady: notify });
  const second = backend.start({ onPartialReady: notify });
  assert.equal(first, second);
  assert.equal(await first, true);
  assert.equal(statusCalls, 3);
  assert.equal(readyEvents.length, 1);
  const status = await backend.getStatus();
  assert.equal(status.connected, true);
  assert.deepEqual(status.info.readyAgentIds, ["shoggoth-default"]);
});

test("ready notifier 重入 start 仍返回同一个 single-flight Promise", async () => {
  let statusCalls = 0;
  let profileCalls = 0;
  let sessionCalls = 0;
  let notifierCalls = 0;
  let reentrantStart = null;
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") {
        profileCalls += 1;
        return page("profiles", [profile()]);
      }
      if (request.method === "chat.session.list") {
        sessionCalls += 1;
        return page("sessions", [session()]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return readyStatus(true);
      },
    },
  );
  const first = backend.start({
    onPartialReady: () => {
      notifierCalls += 1;
      reentrantStart = backend.start();
    },
  });
  assert.equal(await first, true);
  assert.equal(reentrantStart, first);
  assert.equal(statusCalls, 1);
  assert.equal(profileCalls, 1);
  assert.equal(sessionCalls, 1);
  assert.equal(notifierCalls, 1);
});

test("达到预算后下一次权威状态采样可以恢复且不叠加轮询", async () => {
  let ready = false;
  let activeStatusCalls = 0;
  let maxActiveStatusCalls = 0;
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") return page("sessions", [session()]);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      readinessTimeoutMs: 20,
      readinessIntervalMs: 1,
      serviceStatus: async () => {
        activeStatusCalls += 1;
        maxActiveStatusCalls = Math.max(maxActiveStatusCalls, activeStatusCalls);
        await new Promise((resolve) => setTimeout(resolve, 1));
        activeStatusCalls -= 1;
        return readyStatus(ready);
      },
    },
  );
  assert.equal(await backend.start(), false);
  ready = true;
  const statuses = await Promise.all([
    backend.getStatus(),
    backend.getStatus(),
    backend.getStatus(),
  ]);
  assert.ok(statuses.every((value) => value.connected === false));
  await waitForCondition(() => backend.getAgents().length === 1);
  assert.equal(maxActiveStatusCalls, 1);
});

test("started backend 发现 Service 重启上锁后立即撤销 ready 并自动恢复", async () => {
  const statuses = [
    readyStatus(true, INSTANCE_A),
    readyStatus(false, INSTANCE_B),
    readyStatus(false, INSTANCE_B),
    readyStatus(true, INSTANCE_B),
  ];
  const readyEvents = [];
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") return page("sessions", [session()]);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      readinessIntervalMs: 1,
      serviceStatus: () => statuses.shift() || readyStatus(true),
    },
  );
  assert.equal(await backend.start({ onPartialReady: (event) => readyEvents.push(event) }), true);
  const recovering = await backend.getStatus();
  assert.equal(recovering.connected, false);
  assert.deepEqual(recovering.info.readyAgentIds, []);
  assert.deepEqual(backend.getAgents(), []);
  await waitForCondition(async () => (await backend.getStatus()).connected === true);
  assert.equal(readyEvents.length, 2, "initial ready + recovered ready exactly once each");
});

test("挂起的 service.status 也受 wall-clock 总预算约束", async () => {
  const seenTimeouts = [];
  const { backend } = fakeBackend(
    () => {
      throw new Error("profile read forbidden");
    },
    {
      readinessTimeoutMs: 40,
      serviceStatusTimeoutMs: 10,
      readinessIntervalMs: 1,
      serviceStatus: (_callNumber, requestOptions) => {
        seenTimeouts.push(requestOptions.timeoutMs);
        return new Promise((_, reject) => {
          setTimeout(() => reject(new Error("timeout")), requestOptions.timeoutMs);
        });
      },
    },
  );
  const startedAt = Date.now();
  assert.equal(await backend.start(), false);
  assert.ok(Date.now() - startedAt < 200);
  assert.ok(seenTimeouts.length > 0 && seenTimeouts.every((value) => value <= 10));
});

test("readiness 采样次数独立受 max-attempts 硬上限约束", async () => {
  let statusCalls = 0;
  const { backend } = fakeBackend(
    () => {
      throw new Error("profile read forbidden");
    },
    {
      readinessTimeoutMs: 1_000,
      readinessMaxAttempts: 3,
      readinessIntervalMs: 0,
      serviceStatus: () => {
        statusCalls += 1;
        return readyStatus(false);
      },
    },
  );
  assert.equal(await backend.start(), false);
  assert.equal(statusCalls, 3);
});

test("stopped retryOnStatus 的 getStatus 只触发恢复且不等待完整 readiness 周期", async () => {
  let statusCalls = 0;
  let releaseRecovery;
  let recoveryEntered;
  const entered = new Promise((resolve) => {
    recoveryEntered = resolve;
  });
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") return page("sessions", [session()]);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      readinessMaxAttempts: 1,
      readinessTimeoutMs: 100,
      serviceStatusTimeoutMs: 50,
      readinessIntervalMs: 0,
      serviceStatus: () => {
        statusCalls += 1;
        if (statusCalls === 1) return readyStatus(false);
        recoveryEntered();
        return new Promise((resolve) => {
          releaseRecovery = resolve;
        });
      },
    },
  );
  assert.equal(await backend.start(), false);
  const startedAt = Date.now();
  const status = await backend.getStatus();
  assert.ok(Date.now() - startedAt < 30, "status refresh must not inherit the recovery budget");
  assert.equal(status.connected, false);
  assert.deepEqual(status.info.readyAgentIds, []);
  await entered;
  releaseRecovery(readyStatus(true));
  await waitForCondition(() => backend.getAgents().length === 1);
});

test("stop fences a late authoritative status sample and never revives recovery", async () => {
  let statusCalls = 0;
  let profileCalls = 0;
  let releaseStatus;
  let statusEntered;
  const entered = new Promise((resolve) => {
    statusEntered = resolve;
  });
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") {
        profileCalls += 1;
        return page("profiles", [profile()]);
      }
      if (request.method === "chat.session.list") return page("sessions", [session()]);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      readinessIntervalMs: 0,
      serviceStatus: () => {
        statusCalls += 1;
        if (statusCalls === 1) return readyStatus(true);
        statusEntered();
        return new Promise((resolve) => {
          releaseStatus = resolve;
        });
      },
    },
  );
  assert.equal(await backend.start(), true);
  const pendingStatus = backend.getStatus();
  const didEnter = await Promise.race([
    entered.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 30)),
  ]);
  assert.equal(didEnter, true, "started status must sample service.status authoritatively");
  const stopping = backend.stop();
  releaseStatus(readyStatus(false));
  await stopping;
  const lateStatus = await pendingStatus;
  assert.equal(lateStatus.connected, false);
  assert.deepEqual(lateStatus.info.readyAgentIds, []);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(backend._state, "stopped");
  assert.equal(backend._retryOnStatus, false);
  assert.equal(statusCalls, 2);
  assert.equal(profileCalls, 1);
});

test("service.status schema and readiness constructor injections fail closed", async () => {
  const inherited = Object.assign(Object.create({}), readyStatus(true));
  const getterStatus = { ...readyStatus(true) };
  Object.defineProperty(getterStatus, "healthy", { enumerable: true, get: () => true });
  const invalidStatuses = [
    inherited,
    getterStatus,
    { ...readyStatus(true), healthy: false },
    { ...readyStatus(true), healthy: 1 },
    { ...readyStatus(true), pendingCommandsLocked: 0 },
    { ...readyStatus(true), mcpCredentialsLocked: null },
  ];
  for (const value of invalidStatuses) {
    const { backend, calls } = fakeBackend(
      () => {
        throw new Error("profile read forbidden");
      },
      {
        readinessMaxAttempts: 1,
        readinessIntervalMs: 0,
        serviceStatus: () => value,
      },
    );
    assert.equal(await backend.start(), false);
    assert.equal(
      calls.some(({ request }) => request.method === "profile.list"),
      false,
    );
  }

  const invalidOptions = [
    { readinessNow: 1 },
    { readinessTimeoutMs: 70_001 },
    { readinessTimeoutMs: 0 },
    { readinessIntervalMs: 501 },
    { readinessIntervalMs: -1 },
    { serviceStatusTimeoutMs: 1_001 },
    { serviceStatusTimeoutMs: 0 },
    { readinessMaxAttempts: 141 },
    { readinessMaxAttempts: 0 },
  ];
  for (const options of invalidOptions) {
    assert.throws(() => fakeBackend(() => {}, options), /readiness|serviceStatus/u);
  }
  assert.doesNotThrow(() => fakeBackend(() => {}, { readinessIntervalMs: 0 }));
});

test("version info reports the packaged desktop version without claiming an official comparison", async () => {
  const { backend } = fakeBackend(
    () => {
      throw new Error("unused");
    },
    { version: "0.8.41" },
  );
  assert.deepEqual(await backend.getVersionInfo(), {
    id: "shoggoth",
    name: "Shoggoth",
    current: "0.8.41",
    currentSource: "desktop",
    comparisonSupported: false,
  });
});

test("start paginates profiles and sessions, uses a fresh token per request, then atomically publishes", async () => {
  const p1 = profile();
  const p2 = profile({
    id: "profile-disabled",
    agentId: "shoggoth-disabled",
    name: "Disabled",
    enabled: false,
  });
  const { backend, calls, tokenReads } = fakeBackend((request) => {
    assert.equal(request.version, SERVICE_PROTOCOL_VERSION);
    if (request.method === "profile.list" && request.params.cursor === null) {
      return page("profiles", [p1], "profiles-next");
    }
    if (request.method === "profile.list") return page("profiles", [p2]);
    if (request.method === "chat.session.list") return page("sessions", [session()]);
    if (request.method === "agent.builtin.ensure")
      return { createdProfileIds: [], greetedProfileIds: [] };
    if (request.method === "codex.automation.owner")
      return { ownerProfileId: null, ownerAgentId: null };
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await backend.start(), true);
  assert.equal(
    tokenReads(),
    7,
    "startup authenticates built-in Agent creation, Harness binding sync and the automation owner lookup",
  );
  assert.deepEqual(
    calls.map((entry) => entry.request.method),
    [
      "service.status",
      "agent.builtin.ensure",
      "profile.list",
      "profile.list",
      "chat.session.list",
      "codex.automation.owner",
    ],
  );
  assert.deepEqual(
    calls.map((entry) => entry.request.token),
    [
      "fresh-token-1",
      "fresh-token-2",
      "fresh-token-3",
      "fresh-token-4",
      "fresh-token-6",
      "fresh-token-7",
    ],
  );
  const ensure = calls[1].request.params;
  assert.ok(["zh-CN", "en"].includes(ensure.locale));
  assert.ok(
    ensure.runtimeAccountIds.length > 0,
    "every release-enabled CLI is connected by default",
  );
  assert.equal(calls[0].requestOptions.timeoutMs, 1_000);
  assert.equal(
    calls[1].requestOptions.timeoutMs,
    60_000,
    "creating built-in Agents initializes each one",
  );
  assert.ok(calls.slice(2).every((entry) => entry.requestOptions.timeoutMs === 5_000));
  assert.deepEqual(backend.getAgents(), [
    {
      id: "shoggoth-default",
      name: "Shoggoth",
      model: "openai/gpt-5",
      provider: "openrouter",
      codexAutomationOwner: false,
      runtime: "codex",
      runtimeAccountId: "fixture-runtime-account",
      environmentKind: undefined,
      sharedAgentCount: 1,
      backendId: "shoggoth",
    },
  ]);
  assert.equal(backend.ownsAgentId("shoggoth-default"), true);
  assert.equal(backend.ownsAgentId("shoggoth-disabled"), false);
  assert.deepEqual(backend.getSessionRowsSnapshot(), {
    complete: true,
    rows: [
      {
        key: `agent:shoggoth-default:${SESSION_A}`,
        kind: "direct",
        label: "A real chat",
        displayName: "A real chat",
        subject: undefined,
        updatedAt: 100,
        sessionId: SESSION_A,
        agentId: "shoggoth-default",
        agentName: "Shoggoth",
        runtime: "codex",
        model: "openai/gpt-5",
        permissionMode: "ask",
        provider: "openrouter",
        backendId: "shoggoth",
      },
    ],
  });
});

test("conversation rename events refresh Agent and row names without resetting chat state", async () => {
  let currentProfile = profile();
  let events = [];
  const otherProfile = profile({
    id: "profile-other",
    agentId: "shoggoth-other",
    name: "Other",
    runtimeProfileId: "runtime-other",
    isDefault: false,
  });
  const { backend, calls } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [currentProfile, otherProfile]);
    if (request.method === "chat.session.list")
      return page("sessions", [session(), session(SESSION_B, { profileId: otherProfile.id })]);
    if (request.method === "events.subscribe")
      return serviceEventPage(events, { afterSeq: request.params.afterSeq });
    throw new Error(`unexpected ${request.method}`);
  });
  try {
    assert.equal(await backend.start(), true);
    const otherAgent = backend._agents.find((agent) => agent.id === otherProfile.agentId);
    const otherRow = backend._rows.find((row) => row.agentId === otherProfile.agentId);
    const sessions = backend._sessionsByKey;
    const active = { runId: "run-active", requestId: "request-active" };
    const prompt = { text: "pending user input" };
    backend._activeBySession.set(SESSION_A, active);
    backend._promptByRequest.set("request-active", prompt);
    let readyNotices = 0;
    backend._readyNotifier = () => {
      readyNotices += 1;
    };
    backend._serviceEventPollGeneration = backend._generation;
    calls.length = 0;
    currentProfile = profile({ name: "小墨", updatedAt: 101 });
    events = [
      {
        seq: 1,
        type: "agent.profile.renamed",
        payload: { profileId: currentProfile.id, backendId: "shoggoth" },
      },
    ];
    await backend._pollServiceEvents(backend._generation);
    assert.equal(
      backend.getAgents().find((agent) => agent.id === currentProfile.agentId).name,
      "小墨",
    );
    assert.equal(
      backend.getSessionRows().find((row) => row.agentId === currentProfile.agentId).agentName,
      "小墨",
    );
    assert.equal(backend._profilesById.get(currentProfile.id).name, "小墨");
    assert.equal(backend._sessionsByKey, sessions);
    assert.equal(backend._activeBySession.get(SESSION_A), active);
    assert.equal(backend._promptByRequest.get("request-active"), prompt);
    assert.equal(
      backend._agents.find((agent) => agent.id === otherProfile.agentId),
      otherAgent,
    );
    assert.equal(
      backend._rows.find((row) => row.agentId === otherProfile.agentId),
      otherRow,
    );
    assert.equal(readyNotices, 1);
    assert.deepEqual(
      calls.map(({ request }) => request.method),
      ["events.subscribe", "profile.list"],
    );
    calls.length = 0;
    events = [
      {
        seq: 2,
        type: "agent.profile.renamed",
        payload: { profileId: "peer", backendId: "hermes" },
      },
    ];
    await backend._pollServiceEvents(backend._generation);
    assert.equal(backend._serviceEventCursor, 2);
    assert.deepEqual(
      calls.map(({ request }) => request.method),
      ["events.subscribe"],
    );
    events = [
      {
        seq: 3,
        type: "agent.profile.renamed",
        payload: { profileId: "peer", backendId: "shoggoth", name: "untrusted" },
      },
    ];
    await backend._pollServiceEvents(backend._generation);
    assert.equal(
      backend._serviceEventCursor,
      2,
      "malformed rename data cannot advance the cursor or supply a name",
    );
    currentProfile = profile({ name: "Old cached result", updatedAt: 100 });
    events = [
      {
        seq: 3,
        type: "agent.profile.renamed",
        payload: { profileId: currentProfile.id, backendId: "shoggoth" },
      },
    ];
    await backend._pollServiceEvents(backend._generation);
    assert.equal(
      backend.getAgents().find((agent) => agent.id === currentProfile.agentId).name,
      "小墨",
      "a delayed old profile response cannot undo a newer displayed name",
    );
    assert.equal(backend._serviceEventCursor, 3);
  } finally {
    await backend.stop();
  }
});

test("context updates refresh only the owning profile and publish a content-free session invalidation", async () => {
  const { runtimeContextCapabilities } = require("../app/agent-service/runtime-context-usage");
  let current = session(SESSION_A, { runtimeSessionId: "thread-1", status: "ready" });
  let events = [];
  const { backend, calls } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") return page("sessions", [current]);
    if (request.method === "events.subscribe")
      return serviceEventPage(events, { afterSeq: request.params.afterSeq });
    throw new Error(`unexpected ${request.method}`);
  });
  try {
    assert.equal(await backend.start(), true);
    const notices = [];
    backend._sessionActivityNotifier = (notice) => notices.push(notice);
    backend._serviceEventPollGeneration = backend._generation;
    current = {
      ...current,
      contextCapabilities: runtimeContextCapabilities("codex"),
      contextUsage: {
        runtimeSessionId: current.runtimeSessionId,
        usedTokens: 60000,
        contextWindow: 200000,
        quality: "exact",
        source: "runtime_event",
        observedAt: 200,
      },
    };
    events = [
      {
        seq: 1,
        type: "runtime.context.updated",
        payload: { profileId: current.profileId, sessionKey: current.sessionKey },
      },
    ];
    calls.length = 0;
    await backend._pollServiceEvents(backend._generation);
    assert.equal(backend.getSessionRows()[0].contextUsage.usedTokens, 60000);
    assert.deepEqual(
      calls.map(({ request }) => request.method),
      ["events.subscribe", "chat.session.list"],
    );
    assert.deepEqual(notices, [
      { kind: "sessions.changed", sessionKey: `agent:shoggoth-default:${SESSION_A}` },
    ]);
    calls.length = 0;
    events = [
      {
        seq: 2,
        type: "runtime.context.updated",
        payload: { profileId: "other-facade", sessionKey: SESSION_B },
      },
    ];
    await backend._pollServiceEvents(backend._generation);
    assert.deepEqual(
      calls.map(({ request }) => request.method),
      ["events.subscribe"],
    );
  } finally {
    await backend.stop();
  }
});

test("chat session edits preserve the context reading for the same runtime configuration", async (t) => {
  const { runtimeContextCapabilities } = require("../app/agent-service/runtime-context-usage");
  const contextUsage = {
    runtimeSessionId: "thread-1",
    usedTokens: 283970,
    contextWindow: 475000,
    quality: "exact",
    source: "runtime_event",
    observedAt: 200,
  };
  let current = session(SESSION_A, {
    status: "ready",
    runtimeSessionId: "thread-1",
    modelOverride: "gpt-6.2-sol",
    modelSettings: { thinkingLevel: "xhigh", serviceTier: null },
  });
  const context = { contextUsage, contextCapabilities: runtimeContextCapabilities("codex") };
  const { backend } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list")
      return page("sessions", [{ ...current, ...context }, session(SESSION_B)]);
    if (request.method === "chat.session.settings.set") {
      current = {
        ...current,
        updatedAt: current.updatedAt + 1,
        modelSettings: { ...current.modelSettings, ...request.params.patch },
      };
      return { session: current };
    }
    if (request.method === "chat.session.permission.set") {
      current = {
        ...current,
        permissionMode: request.params.mode,
        updatedAt: current.updatedAt + 1,
      };
      return { session: current };
    }
    if (request.method === "chat.session.model.set") {
      current = {
        ...current,
        modelOverride: request.params.model,
        updatedAt: current.updatedAt + 1,
      };
      return { session: current };
    }
    if (request.method === "chat.session.rename") {
      current = { ...current, title: request.params.title, updatedAt: current.updatedAt + 1 };
      return {
        session: current,
        operation: {
          operationId: request.params.operationId,
          sessionKey: SESSION_A,
          kind: "rename",
          title: current.title,
          state: "completed",
          createdAt: 1234,
          updatedAt: 1234,
          finishedAt: 1234,
        },
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  t.after(() => backend.stop());
  assert.equal(await backend.start(), true);
  const key = `agent:shoggoth-default:${SESSION_A}`;
  const row = () => backend.getSessionRowsSnapshot().rows.find((entry) => entry.key === key);
  assert.deepEqual(row().contextUsage, contextUsage);
  await backend.setSessionThinking(key, { level: "xhigh" });
  assert.deepEqual(
    row().contextUsage,
    contextUsage,
    "saving the same effort keeps the authoritative reading",
  );
  await backend.setSessionPermission(key, { mode: "full-access" });
  assert.deepEqual(
    row().contextUsage,
    contextUsage,
    "changing approval mode keeps the same runtime context",
  );
  assert.equal(row().permissionMode, "full-access");
  await backend.renameSession(key, "Renamed chat");
  assert.deepEqual(row().contextUsage, contextUsage);
  assert.equal(row().label, "Renamed chat");
  assert.equal(
    backend.getSessionRows().find((entry) => entry.sessionId === SESSION_B).contextUsage,
    undefined,
  );
  await backend.setSessionModel(key, { model: "gpt-6.1-terra" });
  assert.equal(row().contextUsage, undefined, "a new model may use a different window");
});

test("opening a chat re-reads a known context measurement missing from the gateway row", async (t) => {
  const {
    runtimeContextCapabilities,
    unknownRuntimeContextUsage,
  } = require("../app/agent-service/runtime-context-usage");
  let current = session(SESSION_A, { status: "ready", runtimeSessionId: "thread-1" });
  const contextUsage = {
    runtimeSessionId: "thread-1",
    usedTokens: 283970,
    contextWindow: 475000,
    quality: "exact",
    source: "runtime_event",
    observedAt: 200,
  };
  const notices = [];
  let blockList;
  const { backend, calls } = fakeBackend(async (request) => {
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") {
      const response = page("sessions", [current, session(SESSION_B)]);
      if (blockList) await blockList;
      return response;
    }
    throw new Error(`unexpected ${request.method}`);
  });
  t.after(() => backend.stop());
  const requestService = backend.requestService;
  backend.requestService = (paths, request, options) =>
    request.method === "chat.session.runtime.state"
      ? Promise.resolve({ ...runtimeGate(request), contextUsage })
      : requestService(paths, request, options);
  backend._agentRuntimeModelGroups = async () => [];
  assert.equal(await backend.start({ onSessionActivity: (notice) => notices.push(notice) }), true);
  const key = `agent:shoggoth-default:${SESSION_A}`;
  const row = () => backend.getSessionRows().find((entry) => entry.key === key);
  assert.equal(row().contextUsage, undefined);
  const measured = {
    ...current,
    contextCapabilities: runtimeContextCapabilities("codex"),
    contextUsage,
  };
  current = measured;
  calls.length = 0;
  await backend.getSessionRuntimeModels("shoggoth-default", key);
  await new Promise(setImmediate);
  assert.deepEqual(row().contextUsage, contextUsage);
  assert.deepEqual(notices, [{ kind: "sessions.changed", sessionKey: key }]);
  assert.deepEqual(
    calls
      .filter(({ request }) => request.method !== "events.subscribe")
      .map(({ request }) => request.method),
    ["chat.session.list"],
  );

  // A delayed repair may have captured the old measurement just before an
  // authoritative invalidation. It must never restore the older reading.
  const owner = backend._profilesById.get(current.profileId);
  const { contextUsage: _usage, contextCapabilities: _capabilities, ...metadata } = measured;
  backend._upsertSession(owner, metadata);
  let releaseList;
  blockList = new Promise((resolve) => {
    releaseList = resolve;
  });
  await backend.getSessionRuntimeModels("shoggoth-default", key);
  const unknown = unknownRuntimeContextUsage("thread-1", { observedAt: 300 });
  backend._upsertSession(owner, { ...measured, contextUsage: unknown });
  releaseList();
  await new Promise(setImmediate);
  assert.deepEqual(row().contextUsage, unknown);
  assert.equal(notices.length, 1);
});

test("native profile changes refresh name, workspace and archived roster while retaining current chat", async () => {
  const owner = profile();
  let target = profile({
    id: "profile-other",
    agentId: "shoggoth-other",
    name: "Other",
    runtimeProfileId: "runtime-other",
    isDefault: false,
  });
  let events = [];
  const { backend, calls } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [owner, target]);
    if (request.method === "agent.lifecycle.list")
      return {
        agents: [owner, target].map((profile) => ({
          profile,
          state: profile.enabled ? "active" : "archived",
          pendingOperationId: null,
        })),
      };
    if (request.method === "chat.session.list")
      return page(
        "sessions",
        [session(), session(SESSION_B, { profileId: target.id })].filter(
          (row) => !request.params.profileId || row.profileId === request.params.profileId,
        ),
      );
    if (request.method === "events.subscribe")
      return serviceEventPage(events, { afterSeq: request.params.afterSeq });
    throw new Error(`unexpected ${request.method}`);
  });
  try {
    assert.equal(await backend.start(), true);
    backend._serviceEventPollGeneration = backend._generation;
    const active = { runId: "run-active", requestId: "request-active" };
    const prompt = { text: "pending input" };
    backend._activeBySession.set(SESSION_A, active);
    backend._promptByRequest.set("request-active", prompt);
    let notices = 0;
    backend._readyNotifier = () => {
      notices += 1;
    };
    for (const [index, patch] of [
      { name: "星帆", defaultCwd: "/tmp/new-workspace" },
      { enabled: false },
      { enabled: true },
    ].entries()) {
      target = { ...target, ...patch, updatedAt: 101 + index };
      events = [
        {
          seq: index + 1,
          type: "agent.profile.changed",
          payload: { profileId: target.id, backendId: "shoggoth" },
        },
      ];
      await backend._pollServiceEvents(backend._generation);
      const agent = backend.getAgents().find((agent) => agent.id === target.agentId);
      assert.equal(!!agent, target.enabled);
      assert.equal(
        backend.getSessionRows().some((row) => row.agentId === target.agentId),
        target.enabled,
      );
      if (target.enabled) {
        assert.equal(agent.name, "星帆");
        assert.equal(backend._profilesById.get(target.id).defaultCwd, "/tmp/new-workspace");
      }
      assert.equal(backend._activeBySession.get(SESSION_A), active);
      assert.equal(backend._promptByRequest.get("request-active"), prompt);
    }
    assert.equal(notices, 3);
    calls.length = 0;
    events = [
      {
        seq: 4,
        type: "agent.profile.changed",
        payload: { profileId: target.id, backendId: "hermes" },
      },
    ];
    await backend._pollServiceEvents(backend._generation);
    assert.deepEqual(
      calls.map(({ request }) => request.method),
      ["events.subscribe"],
    );
    assert.equal(backend._serviceEventCursor, 4);
    target = { ...target, enabled: false, updatedAt: 104 };
    await backend._refreshProfileNames(backend._generation);
    assert.equal(
      backend.ownsAgentId(target.agentId),
      false,
      "stream-gap reconciliation must also repair a missed archive",
    );
  } finally {
    await backend.stop();
  }
});

test("native federation terminal becomes a target-session activity in the live registry snapshot", async () => {
  let sessionsVisible = false;
  let eventPages = 0;
  const completedAt = Date.now();
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") {
        return page(
          "sessions",
          sessionsVisible
            ? [
                session(SESSION_B, {
                  title: null,
                  derivedTitle: "来自 Maya 的联邦消息",
                  updatedAt: completedAt,
                }),
              ]
            : [],
        );
      }
      if (request.method === "events.subscribe") {
        eventPages += 1;
        if (eventPages === 1) {
          sessionsVisible = true;
          return serviceEventPage([
            {
              seq: 1,
              type: "federation.chat.terminal",
              payload: {
                runId: "run-federation-1",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                status: "completed",
                result: "你 111好啊 你再干嘛",
                errorCode: null,
                finishedAt: completedAt,
              },
            },
          ]);
        }
        return serviceEventPage([], { afterSeq: request.params.afterSeq, latestSeq: 1 });
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { serviceEventPollMs: 1 },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(() => activityEvents.length > 0, 1_000);
    const activity = activityEvents[0].activity;
    assert.deepEqual(activity, {
      kind: "federation.chat.terminal",
      runId: "run-federation-1",
      sessionKey: `agent:shoggoth-default:${SESSION_B}`,
      status: "completed",
      result: "你 111好啊 你再干嘛",
      errorCode: null,
      finishedAt: completedAt,
    });
    assert.deepEqual(
      backend.getSessionRows().map((row) => row.key),
      [`agent:shoggoth-default:${SESSION_B}`],
    );
  } finally {
    await registry.stop();
  }
});

test("detached watch approvals survive a cursor gap without replacing the foreground chat", async () => {
  const watchId = "watch-" + "c".repeat(64);
  const watch = run("waiting_approval", {
    id: "watch-run-" + "d".repeat(64),
    source: "watch",
    sourceId: watchId,
  });
  const requestId = watch.waitingRequestId;
  const approval = {
    requestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "pwd",
    reason: "确认访问",
    sessionApprovalAvailable: false,
    expiresAt: null,
  };
  const event = {
    runId: watch.id,
    profileId: watch.profileId,
    sessionKey: SESSION_B,
    watchId,
    interaction: { phase: "requested", eventType: "approval", requestId, payload: approval },
  };
  const activities = [];
  let access = "bound";
  const { backend, calls } = await readyBackend(
    (request) => {
      if (request.method === "events.subscribe")
        return serviceEventPage([{ seq: 1, type: "federation.chat.interaction", payload: event }]);
      if (request.method === "run.get") return { run: watch };
      if (request.method === "run.list")
        return page("runs", request.params.status === watch.status ? [watch] : []);
      if (request.method === "run.subscribe")
        return federationInteractionReset(request, watch, approval);
      if (request.method === "followUp.detail")
        return {
          item: {
            kind: "watch",
            sourceKind: "connector_event",
            id: watchId,
            name: "New mail",
            agentId: profile().agentId,
            sessionKey: SESSION_B,
            revision: 1,
            createdAt: 1,
            updatedAt: 2,
            state: "processing",
            reason: null,
            lastVerifiedAt: null,
            deadlineAt: null,
            nextCheckAt: null,
            intervalMs: null,
            stopAfterDelivery: false,
            canResume: false,
            tracking: {
              group: "active",
              action: "agent_run",
              access,
              actions: [],
              timeline: [],
              usage: { checks: 1, modelCalls: 1, tokens: null },
            },
          },
        };
      if (request.method === "run.approval.respond")
        return {
          requestId,
          state: "responded",
          run: { ...watch, status: "running", waitingRequestId: null },
        };
      throw new Error("unexpected " + request.method);
    },
    { sessions: [session(), session(SESSION_B)] },
  );
  try {
    const foreground = { runId: "chat-active", status: "running" };
    backend._activeBySession.set(SESSION_B, foreground);
    backend._sessionActivityNotifier = (activity) => activities.push(activity);
    const key = "agent:shoggoth-default:" + SESSION_B;
    const { events } = await backend._call("events.subscribe", { streamId: STREAM_A, afterSeq: 0 });
    await backend._applyFederationInteractionActivity(
      { ...event, watchId: "watch-" + "e".repeat(64) },
      backend._generation,
    );
    assert.equal(activities.length, 0);
    await backend._applyFederationInteractionActivity(events[0].payload, backend._generation);
    assert.equal(activities.at(-1).watchId, watchId);
    assert.equal(activities.at(-1).sessionKey, key);
    assert.equal(backend._activeBySession.get(SESSION_B), foreground);
    await backend._reconcileFederationInteractions(backend._generation);
    assert.equal(activities.at(-2).kind, "federation.chat.interaction.reset");
    assert.equal(activities.at(-1).watchId, watchId);
    assert.equal(activities.at(-1).sessionKey, key);
    await assert.rejects(
      backend.respondChatPrompt("agent:shoggoth-default:" + SESSION_A, {
        requestId,
        choice: "deny",
      }),
      { code: "RUN_REQUEST_NOT_FOUND" },
    );
    assert.equal(
      (await backend.respondChatPrompt(key, { requestId, choice: "deny" })).state,
      "responded",
    );
    assert.equal(backend._activeBySession.get(SESSION_B), foreground);
    assert.equal(
      calls.filter((entry) => entry.request.method === "run.approval.respond").length,
      1,
    );
    access = "required";
    await backend._reconcileFederationInteractions(backend._generation);
    assert.equal(activities.at(-1).kind, "federation.chat.interaction.reset");
    assert.equal(backend._promptByRequest.has(requestId), false);
  } finally {
    await backend.stop();
  }
});

test("native federation interaction becomes an actionable prompt on the target session", async () => {
  let sessionsVisible = false;
  let requestedPublished = false;
  let releaseResolved = false;
  const requestId = "request-federation-approval";
  const requestPayload = {
    requestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "shoggoth__notification_send",
    reason: "发送测试通知",
    sessionApprovalAvailable: true,
    expiresAt: null,
  };
  const { backend, calls } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") {
        return page(
          "sessions",
          sessionsVisible
            ? [
                session(SESSION_B, {
                  title: null,
                  derivedTitle: "来自 Antigravity 的联邦任务",
                  updatedAt: 2345,
                }),
              ]
            : [],
        );
      }
      if (request.method === "events.subscribe") {
        if (!requestedPublished) {
          requestedPublished = true;
          sessionsVisible = true;
          return serviceEventPage([
            {
              seq: 1,
              type: "federation.chat.interaction",
              payload: {
                runId: "run-federation-approval",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                interaction: {
                  phase: "requested",
                  eventType: "approval",
                  requestId,
                  payload: requestPayload,
                },
              },
            },
          ]);
        }
        if (releaseResolved && request.params.afterSeq === 1) {
          return serviceEventPage(
            [
              {
                seq: 2,
                type: "federation.chat.interaction",
                payload: {
                  runId: "run-federation-approval",
                  profileId: "profile-default",
                  sessionKey: SESSION_B,
                  interaction: {
                    phase: "resolved",
                    eventType: "approval",
                    requestId,
                    payload: null,
                  },
                },
              },
            ],
            { afterSeq: 1 },
          );
        }
        return serviceEventPage([], {
          afterSeq: request.params.afterSeq,
          latestSeq: releaseResolved ? 2 : 1,
        });
      }
      if (request.method === "run.approval.respond") {
        const { operationId, ...params } = request.params;
        assert.match(operationId, /^approval-00000000-0000-4000-8000-\d{12}$/u);
        assert.deepEqual(params, {
          createdAt: 1234,
          runId: "run-federation-approval",
          requestId,
          choice: "once",
        });
        return {
          requestId,
          state: "responded",
          run: run("running", {
            id: "run-federation-approval",
            sourceId: SESSION_B,
            waitingRequestId: null,
          }),
        };
      }
      if (request.method === "run.get") {
        return {
          run: run("waiting_approval", {
            id: "run-federation-approval",
            sourceId: SESSION_B,
            waitingRequestId: requestId,
          }),
        };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { serviceEventPollMs: 1 },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(() => activityEvents.length === 1, 1_000);
    assert.deepEqual(activityEvents[0].activity, {
      kind: "federation.chat.interaction",
      runId: "run-federation-approval",
      sessionKey: `agent:shoggoth-default:${SESSION_B}`,
      interaction: {
        phase: "requested",
        eventType: "approval",
        requestId,
        payload: requestPayload,
      },
    });
    assert.deepEqual(
      backend.getSessionRows().map((row) => row.key),
      [`agent:shoggoth-default:${SESSION_B}`],
    );

    const response = await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_B}`, {
      requestId,
      choice: "once",
    });
    assert.equal(response.state, "responded");
    releaseResolved = true;
    await waitForCondition(() => activityEvents.length === 2, 1_000);
    assert.deepEqual(activityEvents[1].activity, {
      kind: "federation.chat.interaction",
      runId: "run-federation-approval",
      sessionKey: `agent:shoggoth-default:${SESSION_B}`,
      interaction: {
        phase: "resolved",
        eventType: "approval",
        requestId,
        payload: null,
      },
    });
    await waitForCondition(
      () =>
        calls.some(
          ({ request }) => request.method === "events.subscribe" && request.params.afterSeq === 2,
        ),
      1_000,
    );
  } finally {
    await registry.stop();
  }
});

test("orphan, redacted and stale federation events do not block or revive later activity", async () => {
  let sessionsVisible = false;
  let eventPages = 0;
  const completedAt = Date.now();
  const { backend, calls } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") {
        return page(
          "sessions",
          sessionsVisible
            ? [
                session(SESSION_B, {
                  title: null,
                  derivedTitle: "来自 Antigravity 的联邦任务",
                  updatedAt: completedAt,
                }),
              ]
            : [],
        );
      }
      if (request.method === "events.subscribe") {
        eventPages += 1;
        if (eventPages === 1) {
          sessionsVisible = true;
          return serviceEventPage([
            {
              seq: 1,
              type: "federation.chat.terminal",
              payload: {
                runId: "run-federation-orphan",
                profileId: "profile-default",
                sessionKey: SESSION_A,
                status: "completed",
                result: "已删除会话的历史终态",
                errorCode: null,
                finishedAt: completedAt - 1,
              },
            },
            {
              seq: 2,
              type: "federation.chat.interaction",
              payload: {
                runId: "run-federation-redacted",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                interaction: {
                  phase: "requested",
                  eventType: "prompt",
                  requestId: "request-federation-redacted",
                  payload: {
                    requestId: "request-federation-redacted",
                    method: "mcpServer/elicitation/request",
                    kind: "mcp_elicitation",
                    redacted: true,
                  },
                },
              },
            },
            {
              seq: 3,
              type: "federation.chat.interaction",
              payload: {
                runId: "run-federation-stale",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                interaction: {
                  phase: "requested",
                  eventType: "approval",
                  requestId: "request-federation-stale",
                  payload: {
                    requestId: "request-federation-stale",
                    method: "item/commandExecution/requestApproval",
                    kind: "command",
                    command: "shoggoth__notification_send",
                    reason: "已经处理过的历史审批",
                    sessionApprovalAvailable: true,
                    expiresAt: null,
                  },
                },
              },
            },
            {
              seq: 4,
              type: "federation.chat.interaction",
              payload: {
                runId: "run-federation-stale",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                interaction: {
                  phase: "resolved",
                  eventType: "approval",
                  requestId: "request-federation-stale",
                  payload: null,
                },
              },
            },
            {
              seq: 5,
              type: "federation.chat.terminal",
              payload: {
                runId: "run-federation-stale",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                status: "completed",
                result: "后续终态仍可见",
                errorCode: null,
                finishedAt: completedAt,
              },
            },
          ]);
        }
        return serviceEventPage([], { afterSeq: request.params.afterSeq, latestSeq: 5 });
      }
      if (request.method === "run.get") {
        return {
          run: run("completed", {
            id: "run-federation-stale",
            sourceId: SESSION_B,
          }),
        };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { serviceEventPollMs: 1 },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(
      () => activityEvents.some((event) => event.activity.kind === "federation.chat.terminal"),
      1_000,
    );
    assert.deepEqual(activityEvents[0].activity, {
      kind: "federation.chat.interaction.clear",
      runId: "run-federation-orphan",
      sessionKey: `agent:shoggoth-default:${SESSION_A}`,
    });
    assert.deepEqual(activityEvents[1].activity, {
      kind: "federation.chat.interaction",
      runId: "run-federation-stale",
      sessionKey: `agent:shoggoth-default:${SESSION_B}`,
      interaction: {
        phase: "resolved",
        eventType: "approval",
        requestId: "request-federation-stale",
        payload: null,
      },
    });
    assert.deepEqual(activityEvents[2].activity, {
      kind: "federation.chat.terminal",
      runId: "run-federation-stale",
      sessionKey: `agent:shoggoth-default:${SESSION_B}`,
      status: "completed",
      result: "后续终态仍可见",
      errorCode: null,
      finishedAt: completedAt,
    });
    assert.equal(
      activityEvents.some((event) => event.activity.interaction?.phase === "requested"),
      false,
    );
    await waitForCondition(
      () =>
        calls.some(
          ({ request }) => request.method === "events.subscribe" && request.params.afterSeq === 5,
        ),
      1_000,
    );
  } finally {
    await registry.stop();
  }
});

test("Service event epoch change reconciles stale approvals before replaying equal-seq terminals", async () => {
  const requestId = "request-before-service-restart";
  const requestPayload = {
    requestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "shoggoth__notification_send",
    reason: "重启前等待审批",
    sessionApprovalAvailable: true,
    expiresAt: null,
  };
  let switched = false;
  let observedOldRequest = false;
  let restartProbeSeen = false;
  const { backend, calls } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") {
        return page("sessions", [session(SESSION_B)]);
      }
      if (request.method === "events.subscribe") {
        if (!switched) {
          return serviceEventPage(
            [
              {
                seq: 1,
                type: "federation.chat.interaction",
                payload: {
                  runId: "run-before-service-restart",
                  profileId: "profile-default",
                  sessionKey: SESSION_B,
                  interaction: {
                    phase: "requested",
                    eventType: "approval",
                    requestId,
                    payload: requestPayload,
                  },
                },
              },
            ],
            { streamId: STREAM_A },
          );
        }
        if (request.params.afterSeq === 1 && !restartProbeSeen) {
          restartProbeSeen = true;
          return serviceEventPage([], {
            afterSeq: 1,
            latestSeq: 1,
            streamId: STREAM_B,
          });
        }
        if (request.params.afterSeq === 0) {
          return serviceEventPage(
            [
              {
                seq: 1,
                type: "federation.chat.terminal",
                payload: {
                  runId: "run-before-service-restart",
                  profileId: "profile-default",
                  sessionKey: SESSION_B,
                  status: "interrupted",
                  result: null,
                  errorCode: "SERVICE_RESTARTED",
                  finishedAt: 3456,
                },
              },
            ],
            { streamId: STREAM_B },
          );
        }
        return serviceEventPage([], {
          afterSeq: request.params.afterSeq,
          latestSeq: 1,
          streamId: STREAM_B,
        });
      }
      if (request.method === "run.get") {
        observedOldRequest = true;
        switched = true;
        return {
          run: run("waiting_approval", {
            id: "run-before-service-restart",
            sourceId: SESSION_B,
            idempotencyKey: "shoggoth:chat-send:federation-send-restart",
            waitingRequestId: requestId,
          }),
        };
      }
      if (request.method === "run.list") return page("runs", []);
      throw new Error(`unexpected ${request.method}`);
    },
    { serviceEventPollMs: 1 },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(
      () => activityEvents.some((event) => event.activity.kind === "federation.chat.terminal"),
      1_000,
    );
    assert.equal(observedOldRequest, true);
    assert.deepEqual(
      activityEvents.map((event) => event.activity.kind),
      [
        "federation.chat.interaction",
        "federation.chat.interaction.reset",
        "background.tasks.approvals.changed",
        "federation.chat.terminal",
      ],
    );
    assert.equal(activityEvents[3].activity.errorCode, "SERVICE_RESTARTED");
    assert.deepEqual(
      calls
        .filter(({ request }) => request.method === "events.subscribe")
        .slice(0, 3)
        .map(({ request }) => request.params.afterSeq),
      [0, 1, 0],
      "新 epoch 即使 latestSeq 等于旧 cursor，也必须从 0 重读终态",
    );
    await assert.rejects(
      backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_B}`, {
        requestId,
        choice: "once",
      }),
      (error) => error.code === "RUN_REQUEST_NOT_FOUND",
    );
  } finally {
    await registry.stop();
  }
});

test("Service cursor gap atomically replaces lost resolutions with authoritative pending prompts", async () => {
  const staleRequestId = "request-lost-resolution";
  const currentRequestId = "request-current-after-gap";
  const stalePayload = {
    requestId: staleRequestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "stale",
    reason: "已经处理",
    sessionApprovalAvailable: false,
    expiresAt: null,
  };
  const currentPayload = {
    requestId: currentRequestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "current",
    reason: "仍在等待",
    sessionApprovalAvailable: true,
    expiresAt: null,
  };
  const currentRun = run("waiting_approval", {
    id: "run-current-after-gap",
    sourceId: SESSION_B,
    idempotencyKey: "shoggoth:chat-send:federation-message-current",
    waitingRequestId: currentRequestId,
    eventSeq: 3,
  });
  let gapMode = false;
  let failReconciliationOnce = true;
  const { backend, calls } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "chat.session.list") {
        return page("sessions", [session(SESSION_A), session(SESSION_B)]);
      }
      if (request.method === "events.subscribe") {
        if (!gapMode) {
          return serviceEventPage([
            {
              seq: 1,
              type: "federation.chat.interaction",
              payload: {
                runId: "run-lost-resolution",
                profileId: "profile-default",
                sessionKey: SESSION_A,
                interaction: {
                  phase: "requested",
                  eventType: "approval",
                  requestId: staleRequestId,
                  payload: stalePayload,
                },
              },
            },
          ]);
        }
        if (request.params.afterSeq === 1) {
          return serviceEventPage([], {
            afterSeq: 1,
            cursor: 5,
            baseSeq: 5,
            latestSeq: 6,
            gap: {
              code: "CURSOR_GAP",
              requestedAfterSeq: 1,
              baseSeq: 5,
              oldestSeq: 6,
            },
            snapshot: { kind: "cursor-reset", baseSeq: 5, latestSeq: 6 },
          });
        }
        if (request.params.afterSeq === 5) {
          return serviceEventPage(
            [
              {
                seq: 6,
                type: "fixture.noop",
                payload: {},
              },
            ],
            { afterSeq: 5, baseSeq: 5, latestSeq: 6 },
          );
        }
        return serviceEventPage([], {
          afterSeq: request.params.afterSeq,
          baseSeq: 5,
          latestSeq: 6,
        });
      }
      if (request.method === "run.get") {
        gapMode = true;
        return {
          run: run("waiting_approval", {
            id: "run-lost-resolution",
            sourceId: SESSION_A,
            idempotencyKey: "shoggoth:chat-send:federation-send-stale",
            waitingRequestId: staleRequestId,
          }),
        };
      }
      if (request.method === "run.list") {
        if (request.params.status === "waiting_approval" && failReconciliationOnce) {
          failReconciliationOnce = false;
          throw Object.assign(new Error("temporary list failure"), {
            code: "SERVICE_DISCONNECTED",
          });
        }
        return page("runs", request.params.status === "waiting_approval" ? [currentRun] : []);
      }
      if (request.method === "run.subscribe") {
        return federationInteractionReset(request, currentRun, currentPayload);
      }
      if (request.method === "run.approval.respond") {
        assert.equal(request.params.runId, currentRun.id);
        assert.equal(request.params.requestId, currentRequestId);
        return {
          requestId: currentRequestId,
          state: "responded",
          run: { ...currentRun, status: "running", waitingRequestId: null },
        };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { serviceEventPollMs: 1 },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(
      () =>
        activityEvents.some(
          (event) =>
            event.activity.kind === "federation.chat.interaction" &&
            event.activity.interaction?.requestId === currentRequestId,
        ),
      1_000,
    );
    assert.deepEqual(
      activityEvents.map((event) =>
        event.activity.kind === "federation.chat.interaction"
          ? `${event.activity.kind}:${event.activity.interaction.requestId}`
          : event.activity.kind,
      ),
      [
        `federation.chat.interaction:${staleRequestId}`,
        "federation.chat.interaction.reset",
        `federation.chat.interaction:${currentRequestId}`,
        "background.tasks.approvals.changed",
      ],
    );
    assert.equal(
      calls.filter(
        ({ request }) => request.method === "events.subscribe" && request.params.afterSeq === 1,
      ).length >= 2,
      true,
      "对账失败时不得推进 gap cursor，下一轮必须重试同一页",
    );
    await assert.rejects(
      backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_A}`, {
        requestId: staleRequestId,
        choice: "once",
      }),
      (error) => error.code === "RUN_REQUEST_NOT_FOUND",
    );
    const response = await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_B}`, {
      requestId: currentRequestId,
      choice: "once",
    });
    assert.equal(response.state, "responded");
  } finally {
    await registry.stop();
  }
});

test("oversized authoritative approval reconciliation remains deny-only", async () => {
  const requestId = "request-oversized-reconciled";
  const unprojectableRequestId = "request-wire-oversized-reconciled";
  const unprojectableRun = run("waiting_approval", {
    id: "run-wire-oversized-reconciled",
    sourceId: SESSION_A,
    idempotencyKey: "shoggoth:chat-send:federation-send-wire-oversized",
    waitingRequestId: unprojectableRequestId,
    eventSeq: 2,
  });
  const pendingRun = run("waiting_approval", {
    id: "run-oversized-reconciled",
    sourceId: SESSION_B,
    idempotencyKey: "shoggoth:chat-send:federation-send-oversized-reconciled",
    waitingRequestId: requestId,
    eventSeq: 3,
  });
  const payload = {
    requestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "fixture",
    reason: "x".repeat(40 * 1024),
    sessionApprovalAvailable: true,
    expiresAt: null,
  };
  const decisions = [];
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "run.list") {
        return page(
          "runs",
          request.params.status === "waiting_approval" ? [unprojectableRun, pendingRun] : [],
        );
      }
      if (request.method === "run.subscribe") {
        if (request.params.runId === unprojectableRun.id) {
          throw Object.assign(new Error("wire snapshot overflow"), {
            code: "RUN_EVENT_SNAPSHOT_TOO_LARGE",
          });
        }
        return federationInteractionReset(request, pendingRun, payload);
      }
      if (request.method === "run.approval.respond") {
        decisions.push(request.params.choice);
        const selectedRun =
          request.params.runId === unprojectableRun.id ? unprojectableRun : pendingRun;
        return {
          requestId: request.params.requestId,
          state: "responded",
          run: { ...selectedRun, status: "running", waitingRequestId: null },
        };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { sessions: [session(SESSION_A), session(SESSION_B)] },
  );

  assert.equal(await backend._reconcileFederationInteractions(backend._generation), true);
  assert.deepEqual(backend._promptByRequest.get(unprojectableRequestId)?.request?.approvalChoices, [
    "deny",
    "cancel",
  ]);
  assert.deepEqual(backend._promptByRequest.get(requestId)?.request?.approvalChoices, [
    "deny",
    "cancel",
  ]);
  await assert.rejects(
    backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_B}`, {
      requestId,
      choice: "once",
    }),
    (error) => error.code === "RUN_APPROVAL_DECISION_INVALID",
  );
  const unprojectableResponse = await backend.respondChatPrompt(
    `agent:shoggoth-default:${SESSION_A}`,
    { requestId: unprojectableRequestId, choice: "deny" },
  );
  assert.equal(unprojectableResponse.state, "responded");
  const response = await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_B}`, {
    requestId,
    choice: "deny",
  });
  assert.equal(response.state, "responded");
  assert.deepEqual(decisions, ["deny", "deny"]);
});

test("archived sessions and disabled profiles expire their exact bridged approvals", async () => {
  const firstRequestId = "request-archived-target";
  const secondRequestId = "request-disabled-profile";
  let sessionVisible = true;
  let profileEnabled = true;
  let releaseResolved = false;
  let releaseSecond = false;
  const approvalPayload = (requestId, reason) => ({
    requestId,
    method: "item/commandExecution/requestApproval",
    kind: "command",
    command: "fixture",
    reason,
    sessionApprovalAvailable: false,
    expiresAt: null,
  });
  const { backend } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [profile()]);
      if (request.method === "agent.lifecycle.list") {
        return {
          agents: [
            {
              profile: profile({ enabled: profileEnabled }),
              state: profileEnabled ? "active" : "archived",
              pendingOperationId: null,
            },
          ],
        };
      }
      if (request.method === "chat.session.list") {
        return page("sessions", sessionVisible ? [session(SESSION_B)] : []);
      }
      if (request.method === "events.subscribe") {
        if (request.params.afterSeq === 0) {
          return serviceEventPage([
            {
              seq: 1,
              type: "federation.chat.interaction",
              payload: {
                runId: "run-archived-target",
                profileId: "profile-default",
                sessionKey: SESSION_B,
                interaction: {
                  phase: "requested",
                  eventType: "approval",
                  requestId: firstRequestId,
                  payload: approvalPayload(firstRequestId, "会话归档前"),
                },
              },
            },
          ]);
        }
        if (request.params.afterSeq === 1 && releaseResolved) {
          return serviceEventPage(
            [
              {
                seq: 2,
                type: "federation.chat.interaction",
                payload: {
                  runId: "run-archived-target",
                  profileId: "profile-default",
                  sessionKey: SESSION_B,
                  interaction: {
                    phase: "resolved",
                    eventType: "approval",
                    requestId: firstRequestId,
                    payload: null,
                  },
                },
              },
            ],
            { afterSeq: 1 },
          );
        }
        if (request.params.afterSeq === 2 && releaseSecond) {
          return serviceEventPage(
            [
              {
                seq: 3,
                type: "federation.chat.interaction",
                payload: {
                  runId: "run-disabled-profile",
                  profileId: "profile-default",
                  sessionKey: SESSION_B,
                  interaction: {
                    phase: "requested",
                    eventType: "approval",
                    requestId: secondRequestId,
                    payload: approvalPayload(secondRequestId, "Agent 停用前"),
                  },
                },
              },
            ],
            { afterSeq: 2 },
          );
        }
        return serviceEventPage([], {
          afterSeq: request.params.afterSeq,
          latestSeq: releaseSecond ? 3 : releaseResolved ? 2 : 1,
        });
      }
      if (request.method === "run.get") {
        const second = request.params.runId === "run-disabled-profile";
        return {
          run: run("waiting_approval", {
            id: request.params.runId,
            sourceId: SESSION_B,
            idempotencyKey: `shoggoth:chat-send:federation-send-${second ? "disabled" : "archived"}`,
            waitingRequestId: second ? secondRequestId : firstRequestId,
          }),
        };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { serviceEventPollMs: 1 },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(
      () =>
        activityEvents.some(
          (event) =>
            event.activity.interaction?.requestId === firstRequestId &&
            event.activity.interaction.phase === "requested",
        ),
      1_000,
    );
    sessionVisible = false;
    releaseResolved = true;
    await waitForCondition(
      () =>
        activityEvents.some(
          (event) =>
            event.activity.interaction?.requestId === firstRequestId &&
            event.activity.interaction.phase === "resolved",
        ),
      1_000,
    );
    assert.equal(
      activityEvents.find(
        (event) =>
          event.activity.interaction?.requestId === firstRequestId &&
          event.activity.interaction.phase === "resolved",
      ).activity.sessionKey,
      `agent:shoggoth-default:${SESSION_B}`,
      "归档会话仍须使用不可变目标身份清理卡片",
    );

    sessionVisible = true;
    releaseSecond = true;
    await waitForCondition(
      () =>
        activityEvents.some(
          (event) =>
            event.activity.interaction?.requestId === secondRequestId &&
            event.activity.interaction.phase === "requested",
        ),
      1_000,
    );
    const bridgedRecord = backend._promptByRequest.get(secondRequestId);
    backend._rememberPrompt(
      SESSION_B,
      "run-disabled-profile",
      approvalPayload(secondRequestId, "Agent 停用前"),
      "approval",
      bridgedRecord.request,
    );
    assert.equal(
      backend._promptByRequest.get(secondRequestId).federation,
      true,
      "同一交互被直接 watcher 重放时必须保留 bridge ownership",
    );
    profileEnabled = false;
    assert.equal(await backend._refreshManagedProfiles(), true);
    const disabledCleanup = activityEvents.find(
      (event) =>
        event.activity.interaction?.requestId === secondRequestId &&
        event.activity.interaction.phase === "resolved",
    );
    assert.equal(disabledCleanup.activity.sessionKey, `agent:shoggoth-default:${SESSION_B}`);
    assert.deepEqual(backend.getAgents(), []);
  } finally {
    await registry.stop();
  }
});

test("activity for a profile the facade does not list is skipped while the cursor advances to its own", async () => {
  const codexProfile = profile({
    id: "profile-codex",
    agentId: "shoggoth-codex",
    name: "Codex",
    runtimeProfileId: "runtime-codex",
    providerRef: null,
    defaultModel: null,
    isDefault: false,
  });
  let sessionsVisible = false;
  let eventPages = 0;
  const completedAt = Date.now();
  const { backend, calls } = fakeBackend(
    (request) => {
      if (request.method === "profile.list") return page("profiles", [codexProfile]);
      if (request.method === "agent.lifecycle.list") {
        return {
          agents: [{ profile: codexProfile, state: "active", pendingOperationId: null }],
        };
      }
      if (request.method === "chat.session.list") {
        return page(
          "sessions",
          sessionsVisible
            ? [
                session(SESSION_B, {
                  profileId: codexProfile.id,
                  title: null,
                  derivedTitle: "来自 Shoggoth 的联邦消息",
                  updatedAt: completedAt,
                }),
              ]
            : [],
        );
      }
      if (request.method === "events.subscribe") {
        eventPages += 1;
        if (eventPages === 1) {
          sessionsVisible = true;
          return serviceEventPage([
            {
              seq: 1,
              type: "federation.chat.terminal",
              payload: {
                runId: "run-for-another-facade",
                profileId: "profile-default",
                sessionKey: SESSION_A,
                status: "completed",
                result: "belongs elsewhere",
                errorCode: null,
                finishedAt: completedAt - 1,
              },
            },
            {
              seq: 2,
              type: "federation.chat.terminal",
              payload: {
                runId: "run-for-codex-facade",
                profileId: codexProfile.id,
                sessionKey: SESSION_B,
                status: "completed",
                result: "NATIVE-FED-569021",
                errorCode: null,
                finishedAt: completedAt,
              },
            },
          ]);
        }
        return serviceEventPage([], { afterSeq: request.params.afterSeq, latestSeq: 2 });
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceEventPollMs: 1,
    },
  );
  const registry = new BackendRegistry();
  const activityEvents = [];
  registry.register(backend);
  registry.on("backend.sessionActivity", (event) => activityEvents.push(structuredClone(event)));
  try {
    const started = await registry.start();
    assert.equal(started.get("shoggoth"), true);
    await waitForCondition(() => activityEvents.length > 0, 1_000);
    assert.equal(activityEvents.length, 1);
    assert.deepEqual(activityEvents[0].activity, {
      kind: "federation.chat.terminal",
      runId: "run-for-codex-facade",
      sessionKey: `agent:shoggoth-codex:${SESSION_B}`,
      status: "completed",
      result: "NATIVE-FED-569021",
      errorCode: null,
      finishedAt: completedAt,
    });
    await waitForCondition(
      () =>
        calls.some(
          ({ request }) => request.method === "events.subscribe" && request.params.afterSeq === 2,
        ),
      1_000,
    );
  } finally {
    await registry.stop();
  }
});

test("Agent Service publishes only native federation chat lifecycle events to the App event bridge", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-federation-terminal-"));
  const appended = [];
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
  });
  const service = createAgentService({
    paths,
    eventBuffer: {
      append(type, payload) {
        appended.push({ type, payload: structuredClone(payload) });
        return { seq: appended.length, type, payload };
      },
      page() {
        return serviceEventPage([]);
      },
    },
  });
  try {
    const requestId = "request-federation-1";
    const requested = {
      phase: "requested",
      eventType: "approval",
      requestId,
      payload: {
        requestId,
        method: "item/commandExecution/requestApproval",
        kind: "command",
        command: "shoggoth__notification_send",
        reason: "发送测试通知",
        sessionApprovalAvailable: true,
        expiresAt: null,
      },
    };
    const federationRun = run("waiting_approval", {
      id: "run-federation-1",
      sourceId: SESSION_B,
      idempotencyKey: "shoggoth:chat-send:federation-send-mcp-v1-fixture",
      waitingRequestId: requestId,
    });
    const directRun = run("waiting_approval", {
      id: "run-direct-1",
      idempotencyKey: "shoggoth:chat-send:direct-ui-send",
      waitingRequestId: requestId,
    });
    service.workRunCoordinator.onRunInteraction(federationRun, requested);
    service.workRunCoordinator.onRunInteraction(directRun, requested);
    service.workRunCoordinator.onRunInteraction(
      {
        ...federationRun,
        status: "running",
        waitingRequestId: null,
      },
      {
        phase: "resolved",
        eventType: "approval",
        requestId,
        payload: null,
      },
    );
    service.workRunCoordinator.onRunInteraction(
      {
        ...directRun,
        status: "running",
        waitingRequestId: null,
      },
      {
        phase: "resolved",
        eventType: "approval",
        requestId,
        payload: null,
      },
    );
    const terminal = {
      status: "completed",
      resultSummary: "来自 Shoggoth 的目标会话回复",
      errorCode: null,
    };
    service.workRunCoordinator.onRunTerminal(
      run("completed", {
        id: "run-federation-1",
        sourceId: SESSION_B,
        idempotencyKey: "shoggoth:chat-send:federation-send-mcp-v1-fixture",
        finishedAt: 4321,
      }),
      terminal,
    );
    service.workRunCoordinator.onRunTerminal(
      run("completed", {
        id: "run-direct-1",
        idempotencyKey: "shoggoth:chat-send:direct-ui-send",
        finishedAt: 4322,
      }),
      terminal,
    );
    assert.deepEqual(appended, [
      {
        type: "federation.chat.interaction",
        payload: {
          runId: "run-federation-1",
          profileId: "profile-default",
          sessionKey: SESSION_B,
          interaction: requested,
        },
      },
      {
        type: "federation.chat.interaction",
        payload: {
          runId: "run-federation-1",
          profileId: "profile-default",
          sessionKey: SESSION_B,
          interaction: {
            phase: "resolved",
            eventType: "approval",
            requestId,
            payload: null,
          },
        },
      },
      {
        type: "federation.chat.terminal",
        payload: {
          runId: "run-federation-1",
          profileId: "profile-default",
          sessionKey: SESSION_B,
          status: "completed",
          result: "来自 Shoggoth 的目标会话回复",
          errorCode: null,
          finishedAt: 4321,
        },
      },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("oversized federation approval bridge falls back to a bounded deny-only card", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-federation-approval-fallback-"));
  const appended = [];
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
  });
  const service = createAgentService({
    paths,
    eventBuffer: {
      append(type, payload) {
        if (payload.interaction?.payload?.reason?.length > 1_000) {
          throw Object.assign(new Error("fixture event envelope overflow"), {
            code: "EVENT_TOO_LARGE",
          });
        }
        appended.push({ type, payload: structuredClone(payload) });
        return { seq: appended.length, type, payload };
      },
      page() {
        return serviceEventPage([]);
      },
    },
  });
  try {
    const requestId = "request-oversized-federation-approval";
    service.workRunCoordinator.onRunInteraction(
      run("waiting_approval", {
        id: "run-oversized-federation-approval",
        sourceId: SESSION_B,
        idempotencyKey: "shoggoth:chat-send:federation-send-oversized",
        waitingRequestId: requestId,
      }),
      {
        phase: "requested",
        eventType: "approval",
        requestId,
        payload: {
          requestId,
          method: "item/commandExecution/requestApproval",
          kind: "command",
          command: "fixture",
          reason: "x".repeat(49 * 1024),
          sessionApprovalAvailable: true,
          expiresAt: null,
        },
      },
    );
    assert.equal(appended.length, 1);
    assert.equal(appended[0].type, "federation.chat.interaction");
    assert.deepEqual(appended[0].payload.interaction.payload, {
      requestId,
      method: "redacted",
      kind: "permissions",
      reason: "审批详情无法安全完整显示，只能拒绝或取消",
      sessionApprovalAvailable: false,
      expiresAt: null,
      redacted: true,
    });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("a partial refresh never replaces an authoritative cache", async () => {
  let fail = false;
  const { backend } = fakeBackend((request) => {
    if (fail && request.method === "chat.session.list")
      throw Object.assign(new Error("token=secret"), { code: "SERVICE_DISCONNECTED" });
    if (request.method === "profile.list") return page("profiles", [profile()]);
    return page("sessions", [session()]);
  });
  assert.equal(await backend.start(), true);
  const stable = backend.getSessionRowsSnapshot().rows;
  await backend.stop();
  fail = true;
  assert.equal(await backend.start(), false);
  assert.deepEqual(backend.getSessionRowsSnapshot(), { rows: stable, complete: false });
});

test("start is single-flight and a start racing stop waits for the stopped generation", async () => {
  let profileCalls = 0;
  const { backend } = fakeBackend((request) => {
    if (request.method === "profile.list") {
      profileCalls += 1;
      return page("profiles", [profile()]);
    }
    return page("sessions", [session()]);
  });
  const first = backend.start();
  assert.equal(first, backend.start());
  assert.equal(await first, true);
  assert.equal(profileCalls, 1);
  const stopping = backend.stop();
  const restarting = backend.start();
  await stopping;
  assert.equal(await restarting, true);
  assert.equal(profileCalls, 2);
});

test("pending start must fully quiesce before stop permits a fresh generation", async () => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let profileCalls = 0;
  const { backend } = fakeBackend(async (request) => {
    if (request.method === "profile.list") {
      profileCalls += 1;
      if (profileCalls === 1) await gate;
      return page("profiles", [profile()]);
    }
    return page("sessions", [session()]);
  });
  const staleStart = backend.start();
  await waitForCondition(() => profileCalls === 1);
  const stopping = backend.stop();
  const freshStart = backend.start();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(profileCalls, 1, "fresh generation must not overlap stale start I/O");
  release();
  assert.equal(await staleStart, false);
  await stopping;
  assert.equal(await freshStart, true);
  assert.equal(profileCalls, 2);
  await backend.stop();
});

test("automatic startup reuses the same Service when its health check beats the first readiness sample", async () => {
  const firstSample = Promise.withResolvers();
  const { backend, calls } = fakeBackend(
    (request) =>
      request.method === "profile.list"
        ? page("profiles", [profile()])
        : page("sessions", [session()]),
    {
      serviceStatus: (call) => (call === 0 ? firstSample.promise : readyStatus(true, INSTANCE_A)),
    },
  );
  const starting = backend.start();
  try {
    const reusing = backend.reuseStartupSnapshot();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls.filter(({ request }) => request.method === "service.status").length, 2);
    assert.deepEqual(backend.getAgents(), []);
    firstSample.resolve(readyStatus(true, INSTANCE_A));
    assert.equal(await starting, true);
    assert.equal(await reusing, true);
    assert.equal(calls.filter(({ request }) => request.method === "profile.list").length, 1);
  } finally {
    firstSample.resolve(readyStatus(false));
    await backend.stop();
  }
});

test("automatic startup still rejects mismatched, locked, failed or stopped early probes", async () => {
  const ready = readyStatus(true, INSTANCE_A);
  const locked = readyStatus(false, INSTANCE_A);
  for (const [scenario, sample, check, shouldStart] of [
    ["different instance", readyStatus(true, INSTANCE_B), ready, true],
    ["locked check", ready, locked, true],
    ["failed readiness", locked, ready, false],
    ["stopped", ready, ready, false],
  ]) {
    const firstSample = Promise.withResolvers();
    const { backend } = fakeBackend(
      (request) =>
        request.method === "profile.list"
          ? page("profiles", [profile()])
          : page("sessions", [session()]),
      {
        readinessMaxAttempts: 1,
        serviceStatus: (call) => (call === 0 ? firstSample.promise : check),
      },
    );
    const starting = backend.start();
    const reusing = backend.reuseStartupSnapshot();
    await new Promise((resolve) => setImmediate(resolve));
    const stopping = scenario === "stopped" ? backend.stop() : null;
    firstSample.resolve(sample);
    try {
      assert.equal(await starting, shouldStart, scenario);
      assert.equal(await reusing, false, scenario);
    } finally {
      await (stopping ?? backend.stop());
    }
  }
});

test("automatic startup reuses the in-flight roster of the same Service instance", async () => {
  const rosterEntered = Promise.withResolvers();
  const releaseRoster = Promise.withResolvers();
  const { backend, calls } = fakeBackend(
    async (request) => {
      if (request.method === "profile.list") {
        rosterEntered.resolve();
        await releaseRoster.promise;
        return page("profiles", [profile()]);
      }
      return page("sessions", [session()]);
    },
    { serviceStatus: () => readyStatus(true, INSTANCE_A) },
  );
  const starting = backend.start();
  await rosterEntered.promise;
  const reusing = backend.reuseStartupSnapshot();
  releaseRoster.resolve();
  assert.equal(await starting, true);
  assert.equal(await reusing, true);
  assert.equal(
    await backend.reuseStartupSnapshot(),
    true,
    "an already published roster is reusable too",
  );
  assert.equal(calls.filter(({ request }) => request.method === "profile.list").length, 1);
  await backend.stop();
});

test("a reopened chat reads its own stored history before the roster can send or observe", async () => {
  const entered = Promise.withResolvers(),
    release = Promise.withResolvers();
  const key = `agent:shoggoth-default:${SESSION_A}`;
  const target = { profileId: profile().id, runtimeBindingId: null };
  const startup = { agentId: profile().agentId, backendId: "shoggoth", instanceNonce: INSTANCE_A };
  const { backend } = fakeBackend(
    async ({ method, params }) => {
      if (method === "profile.list") {
        entered.resolve();
        await release.promise;
        return page("profiles", [profile()]);
      }
      if (method === "chat.history.target") {
        assert.deepEqual(params, { sessionKey: SESSION_A, startup });
        return target;
      }
      if (method === "chat.history") {
        if (params.startup) assert.deepEqual(params.startup, { ...startup, ...target });
        return page("messages", [
          historyItem({
            id: "saved",
            role: "assistant",
            content: [{ type: "text", text: "saved reply" }],
          }),
        ]);
      }
      return page("sessions", [session()]);
    },
    { serviceStatus: () => readyStatus(true, INSTANCE_A) },
  );
  const registry = new BackendRegistry();
  registry.register(backend);
  const starting = backend.start();
  try {
    await entered.promise;
    const first = await registry.getChatHistoryPage(key);
    assert.equal(first.payload.messages[0].content[0].text, "saved reply");
    assert.equal(first.observer, backend);
    assert.equal(registry.route(startup.agentId), null);
    assert.deepEqual((await backend.getStatus()).info.readyAgentIds, []);
    const attached = [];
    backend._watchSessionTarget = async (_key, target) => {
      attached.push(target.sessionKey);
    };
    const aborted = new AbortController();
    const firstWatch = first.observer.watchSession(key, {}, { signal: aborted.signal });
    aborted.abort();
    await firstWatch;
    const secondWatch = first.observer.watchSession(key);
    assert.deepEqual(attached, []);
    release.resolve();
    assert.equal(await starting, true);
    await secondWatch;
    assert.deepEqual(attached, [SESSION_A]);
    assert.deepEqual((await registry.getChatHistoryPage(key)).payload, first.payload);
  } finally {
    release.resolve();
    await backend.stop();
  }
});

test("automatic startup cannot reuse a roster after LaunchAgent replaces the Service", async () => {
  const rosterEntered = Promise.withResolvers();
  const releaseRoster = Promise.withResolvers();
  let currentInstance = INSTANCE_A;
  const { backend } = fakeBackend(
    async (request) => {
      if (request.method === "profile.list") {
        const name = currentInstance === INSTANCE_A ? "Old roster" : "Current roster";
        rosterEntered.resolve();
        await releaseRoster.promise;
        return page("profiles", [profile({ name })]);
      }
      return page("sessions", [session()]);
    },
    { serviceStatus: () => readyStatus(true, currentInstance) },
  );
  const starting = backend.start();
  await rosterEntered.promise;
  currentInstance = INSTANCE_B;
  assert.equal(await backend.reuseStartupSnapshot(), false);
  const stopping = backend.stop();
  releaseRoster.resolve();
  assert.equal(await starting, false);
  await stopping;
  assert.equal(await backend.start(), true);
  assert.equal(backend.getAgents()[0].name, "Current roster");
  await backend.stop();
});

test("malformed Service DTO is rejected instead of trusted", async () => {
  const { backend } = fakeBackend((request) =>
    request.method === "profile.list"
      ? { profiles: [{ id: "forged" }], nextCursor: null, hasMore: false }
      : page("sessions", []),
  );
  assert.equal(await backend.start(), false);
  assert.deepEqual(backend.getAgents(), []);
});

test("dashboard cannot bypass deny-only approval choices", async () => {
  const requestId = "request-dashboard-redacted";
  const pendingRun = run("waiting_approval", { waitingRequestId: requestId });
  const approvalEvent = event(1, "approval", {
    requestId,
    method: "redacted",
    kind: "permissions",
    reason: "审批详情无法安全完整显示，只能拒绝或取消",
    sessionApprovalAvailable: true,
    expiresAt: null,
    redacted: true,
  });

  const attempt = async (choice) => {
    const forwarded = [];
    const { backend } = await readyBackend((request) => {
      if (request.method === "run.get") return { run: pendingRun };
      if (request.method === "run.subscribe") {
        return subscription([approvalEvent], { latestSeq: 1 });
      }
      if (request.method === "run.approval.respond") {
        forwarded.push(request.params.choice);
        return {
          requestId,
          state: "responded",
          run: { ...pendingRun, status: "running", waitingRequestId: null },
        };
      }
      throw new Error(`unexpected ${request.method}`);
    });
    const response = backend.respondDashboardPrompt({
      runId: pendingRun.id,
      requestId,
      kind: "approval",
      choice,
    });
    if (["once", "session"].includes(choice)) {
      await assert.rejects(response, (error) => error.code === "RUN_APPROVAL_DECISION_INVALID");
      assert.deepEqual(forwarded, []);
    } else {
      assert.equal((await response).state, "responded");
      assert.deepEqual(forwarded, [choice]);
    }
  };

  for (const choice of ["once", "session", "deny", "cancel"]) {
    await attempt(choice);
  }
});

test("dashboard preserves native approval scopes and only forwards offered choices", async () => {
  const requestId = "request-dashboard-native";
  const pendingRun = run("waiting_approval", { waitingRequestId: requestId });
  const approvalOptions = [
    { choice: "once", label: "Allow once", kind: "allow_once" },
    { choice: "runtime:1", label: "Always allow this tool", kind: "allow_always", scope: "tool" },
    {
      choice: "runtime:2",
      label: "Always allow this server",
      kind: "allow_always",
      scope: "server",
    },
    { choice: "deny", label: "Reject", kind: "reject_once" },
  ];
  const approvalEvent = event(1, "approval", {
    requestId,
    kind: "command",
    command: "shoggoth__kanban_card_create",
    sessionApprovalAvailable: false,
    approvalOptions,
  });
  const forwarded = [];
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.get") return { run: pendingRun };
    if (request.method === "run.subscribe") return subscription([approvalEvent], { latestSeq: 1 });
    if (request.method === "run.approval.respond") {
      forwarded.push(request.params.choice);
      return {
        requestId,
        state: "responded",
        run: { ...pendingRun, status: "running", waitingRequestId: null },
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const details = backend._dashboardPromptDetails(pendingRun, [approvalEvent]);
  assert.deepEqual(details.interactiveRequest.approvalOptions, approvalOptions);
  for (const choice of ["session", "runtime:31"]) {
    await assert.rejects(
      backend.respondDashboardPrompt({ runId: pendingRun.id, requestId, kind: "approval", choice }),
      { code: "RUN_APPROVAL_DECISION_INVALID" },
    );
  }
  assert.deepEqual(forwarded, []);
  await backend.respondDashboardPrompt({
    runId: pendingRun.id,
    requestId,
    kind: "approval",
    choice: "runtime:2",
  });
  assert.deepEqual(forwarded, ["runtime:2"]);
});

test("pending Runtime preferences project the next model and settings without inheriting the active permission override", async () => {
  const pending = session(SESSION_A, {
    permissionMode: "full",
    modelOverride: "old-model",
    modelSettings: { thinkingLevel: "low", serviceTier: null },
    nextRuntimeSelection: {
      bindingId: STREAM_B,
      model: "next-model",
      permissionMode: null,
      modelSettings: { thinkingLevel: "high", serviceTier: "priority" },
    },
  });
  const { backend } = await readyBackend(
    () => {
      throw new Error("unused");
    },
    { sessions: [pending] },
  );
  const row = backend.getSessionRows()[0];
  assert.equal(row.model, "next-model");
  assert.equal(row.thinkingLevel, "high");
  assert.equal(row.fastMode, true);
  assert.equal(row.permissionMode, undefined, "inherit uses the next Runtime capability default");
  assert.equal(
    backend._sessionTarget(row.key).session.permissionMode,
    "full",
    "the current override remains frozen",
  );
});

test("session create/rename/delete translate gateway keys and maintain snapshot", async () => {
  const calls = [];
  const activityEvents = [];
  const { backend } = fakeBackend((request) => {
    calls.push(request);
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") return page("sessions", []);
    if (request.method === "chat.session.create") return { session: session() };
    if (request.method === "chat.session.model.set")
      return {
        session: session(SESSION_A, { modelOverride: request.params.model, updatedAt: 1234 }),
      };
    if (request.method === "chat.session.permission.set")
      return {
        session: session(SESSION_A, { permissionMode: request.params.mode, updatedAt: 1235 }),
      };
    if (request.method === "chat.session.rename")
      return {
        session: session(SESSION_A, {
          title: request.params.title,
          status: "ready",
          runtimeSessionId: "thread-1",
        }),
        operation: {
          operationId: request.params.operationId,
          sessionKey: SESSION_A,
          kind: "rename",
          title: request.params.title,
          state: "completed",
          createdAt: 1234,
          updatedAt: 1234,
          finishedAt: 1234,
        },
      };
    if (request.method === "chat.session.delete")
      return {
        session: session(SESSION_A, { status: "delete_pending", runtimeSessionId: "thread-1" }),
        operation: {
          operationId: request.params.operationId,
          sessionKey: SESSION_A,
          kind: "delete",
          title: null,
          state: "completed",
          createdAt: 1234,
          updatedAt: 1234,
          finishedAt: 1234,
        },
      };
    throw new Error(`unexpected ${request.method}`);
  });
  await backend.start({
    onSessionActivity: (activity) => activityEvents.push(structuredClone(activity)),
  });
  const key = await backend.createSession("shoggoth-default", {
    workspace: "/tmp/shoggoth-project",
  });
  assert.equal(key, `agent:shoggoth-default:${SESSION_A}`);
  assert.equal(
    calls.find((call) => call.method === "chat.session.create").params.workspace,
    "/tmp/shoggoth-project",
  );
  assert.deepEqual(await backend.setSessionModel(key, { model: "gpt-5.6-terra" }), {
    model: "gpt-5.6-terra",
    scope: "session",
  });
  assert.deepEqual(calls.find((call) => call.method === "chat.session.model.set").params, {
    sessionKey: SESSION_A,
    model: "gpt-5.6-terra",
  });
  assert.equal(backend.getSessionRows()[0].model, "gpt-5.6-terra");
  assert.deepEqual(await backend.setSessionPermission(key, { mode: "workspace-auto" }), {
    mode: "workspace-auto",
    scope: "session",
  });
  assert.deepEqual(calls.find((call) => call.method === "chat.session.permission.set").params, {
    sessionKey: SESSION_A,
    mode: "workspace-auto",
  });
  assert.equal(backend.getSessionRows()[0].permissionMode, "workspace-auto");
  await backend.renameSession(key, "Renamed");
  assert.equal(backend.getSessionRows()[0].label, "Renamed");
  backend._activeBySession.set(SESSION_A, {
    runId: "run-delete-approval",
    requestId: "request-delete-approval",
    status: "waiting_approval",
  });
  backend._promptByRequest.set("request-delete-approval", {
    sessionKey: SESSION_A,
    runId: "run-delete-approval",
    kind: "approval",
    federation: true,
    federationProfileId: "profile-default",
  });
  await backend.deleteSession(key);
  assert.deepEqual(backend.getSessionRows(), []);
  assert.deepEqual(activityEvents, [
    {
      kind: "federation.chat.interaction.clear",
      runId: "run-delete-approval",
      sessionKey: key,
    },
  ]);
  assert.equal(backend._activeBySession.size, 0);
  assert.equal(backend._promptByRequest.size, 0);
});

test("session create inherits the selection and uses the Agent home unless a project is specified", async () => {
  const calls = [];
  const parent = session(SESSION_A, { workspace: "/tmp/current-project" });
  const { backend } = fakeBackend((request) => {
    calls.push(request);
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") return page("sessions", [parent]);
    if (request.method === "chat.session.create") {
      return {
        session: session(SESSION_B, {
          workspace: request.params.workspace,
          createdAt: 1234,
          updatedAt: 1234,
        }),
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  await backend.start();

  const inheritedKey = await backend.createSession("shoggoth-default", {
    parentSessionKey: `agent:shoggoth-default:${SESSION_A}`,
  });
  assert.equal(inheritedKey, `agent:shoggoth-default:${SESSION_B}`);
  assert.equal(calls.find((call) => call.method === "chat.session.create").params.workspace, null);

  await backend.createSession("shoggoth-default", {
    parentSessionKey: `agent:shoggoth-default:${SESSION_A}`,
    workspace: null,
  });
  const defaultRequest = calls.filter((call) => call.method === "chat.session.create").at(-1);
  assert.equal(
    defaultRequest.params.workspace,
    null,
    "explicit null must reach the Service's Agent-default resolver",
  );
  assert.equal(
    defaultRequest.params.parentSessionKey,
    SESSION_A,
    "keep the parent selection without inheriting its workspace",
  );
  assert.equal(
    backend._sessionTarget(`agent:shoggoth-default:${SESSION_A}`).session.workspace,
    "/tmp/current-project",
  );

  await backend.createSession("shoggoth-default", {
    parentSessionKey: `agent:shoggoth-default:${SESSION_A}`,
    workspace: "/tmp/explicit-project",
  });
  assert.equal(
    calls.filter((call) => call.method === "chat.session.create").at(-1).params.workspace,
    "/tmp/explicit-project",
  );
});

test("new sessions default to the Agent home for legacy and current parents and preserve explicit overrides", async () => {
  const root = "/private/generated-workspaces";
  for (const workspace of [
    root + "/profile-default/sessions/" + "a".repeat(64),
    root + "/profile-default",
  ]) {
    const requests = [];
    const { backend } = fakeBackend(
      (request) => {
        requests.push(request);
        if (request.method === "profile.list") return page("profiles", [profile()]);
        if (request.method === "chat.session.list")
          return page("sessions", [session(SESSION_A, { workspace })]);
        if (request.method === "chat.session.create")
          return { session: session(SESSION_B, { workspace: request.params.workspace }) };
        throw new Error(`unexpected ${request.method}`);
      },
      { paths: { tokenPath: "/private/client.token", defaultWorkspaceDir: root } },
    );
    await backend.start();
    await backend.createSession("shoggoth-default", {
      parentSessionKey: `agent:shoggoth-default:${SESSION_A}`,
    });
    assert.equal(
      requests.filter((r) => r.method === "chat.session.create").at(-1).params.workspace,
      null,
    );
    await backend.createSession("shoggoth-default", {
      parentSessionKey: `agent:shoggoth-default:${SESSION_A}`,
      workspace,
    });
    assert.equal(
      requests.filter((r) => r.method === "chat.session.create").at(-1).params.workspace,
      workspace,
    );
    await backend.stop();
  }
});

test("failed session deletion preserves a pending federation approval", async () => {
  const requestId = "request-delete-busy";
  const runId = "run-delete-busy";
  const decisions = [];
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.session.delete") {
      throw Object.assign(new Error("session is busy"), { code: "RUNTIME_SESSION_BUSY" });
    }
    if (request.method === "run.approval.respond") {
      decisions.push(request.params.choice);
      return {
        requestId,
        state: "responded",
        run: run("running", { id: runId, waitingRequestId: null }),
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const payload = {
    requestId,
    reason: "删除失败后仍需响应",
    sessionApprovalAvailable: false,
  };
  const record = backend._rememberPrompt(
    SESSION_A,
    runId,
    payload,
    "approval",
    normalizeInteractiveRequestV1({
      runId,
      eventType: "approval",
      payload,
    }),
  );
  record.federation = true;
  record.federationProfileId = "profile-default";

  const key = `agent:shoggoth-default:${SESSION_A}`;
  await assert.rejects(backend.deleteSession(key));
  assert.equal(backend._promptByRequest.has(requestId), true);
  assert.equal(backend._activeBySession.get(SESSION_A)?.requestId, requestId);
  const response = await backend.respondChatPrompt(key, { requestId, choice: "deny" });
  assert.equal(response.state, "responded");
  assert.deepEqual(decisions, ["deny"]);
});

test("session mutations preserve the listed derived title beneath manual rename", async () => {
  const derivedTitle = "第一条原生消息";
  const { backend } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") {
      return page("sessions", [session(SESSION_A, { title: null, derivedTitle })]);
    }
    if (request.method === "chat.session.model.set")
      return {
        session: session(SESSION_A, { title: null, modelOverride: request.params.model }),
      };
    if (request.method === "chat.session.permission.set")
      return {
        session: session(SESSION_A, { title: null, permissionMode: request.params.mode }),
      };
    if (request.method === "chat.session.rename")
      return {
        session: session(SESSION_A, {
          title: request.params.title,
          status: "ready",
          runtimeSessionId: "thread-1",
        }),
        operation: {
          operationId: request.params.operationId,
          sessionKey: SESSION_A,
          kind: "rename",
          title: request.params.title,
          state: "completed",
          createdAt: 1234,
          updatedAt: 1234,
          finishedAt: 1234,
        },
      };
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await backend.start(), true);
  const key = `agent:shoggoth-default:${SESSION_A}`;
  assert.equal(backend.getSessionRows()[0].derivedTitle, derivedTitle);
  await backend.setSessionModel(key, { model: "gpt-5.6-terra" });
  await backend.setSessionPermission(key, { mode: "workspace-auto" });
  await backend.renameSession(key, "手动名称");
  assert.equal(backend.getSessionRows()[0].label, "手动名称");
  assert.equal(backend.getSessionRows()[0].derivedTitle, derivedTitle);
  await backend.renameSession(key, null);
  assert.equal(backend.getSessionRows()[0].label, undefined);
  assert.equal(backend.getSessionRows()[0].derivedTitle, derivedTitle);
});

test("inspiration sessions are titled by the note alone, without a category prefix", async () => {
  const { backend } = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") {
      return page("sessions", [
        session(SESSION_A, {
          title: null,
          inspirationId: "11111111-2222-4333-8444-555555555555",
          inspirationTitle: "阳台小花园",
        }),
      ]);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await backend.start(), true);
  const [row] = backend.getSessionRows();
  assert.equal(row.derivedTitle, "阳台小花园");
  assert.equal(row.inspirationId, "11111111-2222-4333-8444-555555555555");
});

test("history paginates and unwraps only canonical message payloads", async () => {
  const first = { id: "msg-1", role: "user", content: [{ type: "text", text: "hello" }] };
  const second = { id: "msg-2", role: "assistant", content: [{ type: "text", text: "world" }] };
  const { backend } = await readyBackend((request) => {
    // Codex history cursor starts at the latest page and walks backwards.
    if (request.params.cursor === null)
      return page("messages", [historyItem(second, { id: "h-2", createdAt: 200 })], "next");
    return page("messages", [historyItem(first, { id: "h-1", role: "user" })]);
  });
  assert.deepEqual(await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`), {
    messages: [first, second],
  });
});

test("durable runtime errors remain readable after history reload without rewriting quoted codes", async () => {
  const code = "RUNTIME_AUTH_REQUIRED";
  const messages = [
    { id: "error", role: "system", content: [{ type: "text", text: code }], timestamp: 100 },
    { id: "user-quote", role: "user", content: [{ type: "text", text: code }] },
    { id: "assistant-quote", role: "assistant", content: [{ type: "text", text: code }] },
    { id: "system-note", role: "system", content: [{ type: "text", text: code }] },
    {
      id: "provider-detail",
      role: "system",
      content: [{ type: "text", text: "OAuth refresh failed: User account is blocked" }],
    },
    {
      id: "unknown-error",
      role: "system",
      content: [{ type: "text", text: "NEW_PROVIDER_ERROR" }],
    },
  ];
  const items = messages.map((message, index) =>
    historyItem(message, {
      id: `h-${index}`,
      type: [0, 4, 5].includes(index) ? "error" : "text",
    }),
  );
  const original = structuredClone(items);
  const { backend } = await readyBackend(() => page("messages", items));
  const read = await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`);
  assert.equal(
    read.messages[0].content[0].text,
    "错误：当前 Agent 登录验证失败，请前往「模型」检查账号状态或重新登录后重试",
  );
  assert.equal(read.messages[0].id, "error");
  assert.equal(read.messages[0].timestamp, 100);
  assert.deepEqual(read.messages.slice(1), messages.slice(1));
  assert.deepEqual(items, original, "display conversion must not mutate durable transcript data");
});

test("fragmented runtime errors use the same history display after integrity validation", async () => {
  const message = {
    id: "error-fragment",
    role: "system",
    content: [{ type: "text", text: "RUNTIME_AUTH_REQUIRED" }],
  };
  const serialized = JSON.stringify(message),
    split = Math.floor(serialized.length / 2);
  const hash = crypto.createHash("sha256").update(serialized).digest("hex");
  const items = [serialized.slice(0, split), serialized.slice(split)].map((data, index) => ({
    id: `f-${index}`,
    runId: "run-1",
    role: "system",
    type: "error",
    createdAt: 100,
    payload: { encoding: "gateway-message-json-utf8", sha256: hash, data },
    fragment: { messageId: message.id, index, count: 2 },
  }));
  const { backend } = await readyBackend((request) =>
    request.params.cursor === null
      ? page("messages", [items[1]], "older")
      : page("messages", [items[0]]),
  );
  const read = await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`);
  assert.equal(
    read.messages[0].content[0].text,
    "错误：当前 Agent 登录验证失败，请前往「模型」检查账号状态或重新登录后重试",
  );
});

test("draft session 尚未绑定 Codex thread 时显示空历史而不是首用错误", async () => {
  let historyCalls = 0;
  const { backend } = await readyBackend((request) => {
    if (request.method !== "chat.history") throw new Error(`unexpected ${request.method}`);
    historyCalls += 1;
    throw Object.assign(new Error("draft session has no thread"), {
      code: "CHAT_SESSION_NOT_READY",
    });
  });
  assert.deepEqual(await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`), {
    messages: [],
  });
  assert.equal(historyCalls, 1);
});

test("history reassembles strict UTF-8 fragments across page boundaries", async () => {
  const message = {
    id: "large-message",
    role: "assistant",
    content: [{ type: "text", text: "你好🌋".repeat(4000) }],
  };
  const json = JSON.stringify(message);
  const split = Math.floor(json.length / 2);
  const pieces = [json.slice(0, split), json.slice(split)];
  const hash = crypto.createHash("sha256").update(json).digest("hex");
  const items = pieces.map((data, index) => ({
    id: `fragment-${index}`,
    runId: "run-1",
    role: "assistant",
    type: "text",
    payload: { encoding: "gateway-message-json-utf8", sha256: hash, data },
    createdAt: 100,
    fragment: { messageId: "large-message", index, count: 2 },
  }));
  const { backend } = await readyBackend((request) =>
    request.params.cursor === null
      ? page("messages", [items[1]], "next")
      : page("messages", [items[0]]),
  );
  assert.deepEqual((await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`)).messages, [
    message,
  ]);
});

test("history rejects duplicate, corrupt, non-contiguous and non-advancing pages", async () => {
  const message = { id: "m", role: "assistant", content: [{ type: "text", text: "ok" }] };
  const json = JSON.stringify(message);
  const hash = crypto.createHash("sha256").update(json).digest("hex");
  const fragment = (index, data = json.slice(index ? 1 : 0, index ? undefined : 1)) => ({
    id: `f-${index}`,
    runId: null,
    role: "assistant",
    type: "text",
    payload: { encoding: "gateway-message-json-utf8", sha256: hash, data },
    createdAt: 100,
    fragment: { messageId: "m", index, count: 2 },
  });
  for (const values of [
    [fragment(0), fragment(0)],
    [fragment(0), fragment(1, "tampered")],
  ]) {
    const { backend } = await readyBackend(() => page("messages", values));
    await assert.rejects(
      () => backend.getHistory(`agent:shoggoth-default:${SESSION_A}`),
      /Shoggoth/,
    );
  }
  const { backend } = await readyBackend(() => page("messages", [], "same"));
  await assert.rejects(() => backend.getHistory(`agent:shoggoth-default:${SESSION_A}`), /Shoggoth/);
});

test("history enforces its total budget while pages are accumulated", async () => {
  let historyCalls = 0;
  const largeText = "x".repeat(40 * 1024);
  const { backend } = await readyBackend(
    (request) => {
      historyCalls += 1;
      const id = `large-${historyCalls}`;
      return page(
        "messages",
        [
          historyItem(
            {
              id,
              role: "assistant",
              content: [{ type: "text", text: largeText }],
            },
            { id: `history-${historyCalls}` },
          ),
        ],
        `cursor-${historyCalls}`,
      );
    },
    { maxPages: 1000 },
  );
  await assert.rejects(
    () => backend.getHistory(`agent:shoggoth-default:${SESSION_A}`),
    (error) => error.code === "CHAT_HISTORY_TOO_LARGE",
  );
  assert.ok(
    historyCalls > 800 && historyCalls < 830,
    "must fail near 32MiB rather than retaining every page",
  );
});

test("send streams cumulative hooks, preserves cursor over a transient failure, and terminates exactly once", async () => {
  let subscribeCalls = 0;
  const delays = [];
  const { backend, calls } = await readyBackend(
    (request) => {
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: run() };
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 1)
          return subscription(
            [
              event(1, "text.delta", { delta: "Hel" }),
              event(2, "reasoning.delta", { delta: "why" }),
            ],
            { nextCursor: 2, latestSeq: 4, hasMore: true },
          );
        if (subscribeCalls === 2)
          throw Object.assign(new Error("socket token=private"), { code: "SERVICE_DISCONNECTED" });
        return subscription(
          [
            event(3, "text.delta", { delta: "lo" }),
            event(4, "terminal", { status: "completed", resultSummary: "Hello", errorCode: null }),
          ],
          { cursor: 2, nextCursor: 4, latestSeq: 4 },
        );
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      delay: async (ms) => {
        delays.push(ms);
      },
    },
  );
  const seen = { delta: [], thinking: [], final: [], error: [] };
  const expectedModel = {
    bindingId: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
    model: "gpt-6.1-terra",
  };
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    undefined,
    {
      delta: (value) => seen.delta.push(value),
      thinking: (value) => seen.thinking.push(value),
      final: (...args) => seen.final.push(args),
      error: (value) => seen.error.push(value),
    },
    { expectedModel },
  );
  assert.deepEqual(
    calls.find((entry) => entry.request.method === "chat.send").request.params.expectedModel,
    expectedModel,
  );
  assert.deepEqual(seen, {
    delta: ["Hel", "Hello"],
    thinking: ["why"],
    final: [["Hello", false, { runId: "run-1", displayId: "native-run:run-1" }]],
    error: [],
  });
  assert.equal(backend.getSessionRows()[0].derivedTitle, "hi");
  assert.equal(delays.length >= 1, true);
  assert.equal(
    calls.find((entry) => entry.request.method === "chat.send").requestOptions.timeoutMs,
    15_000,
    "chat.send 必须比 8 秒外置加密预算更长，避免首次持久化尚未收敛就由 UI 报超时",
  );
  const cursors = calls
    .filter((entry) => entry.request.method === "run.subscribe")
    .map((entry) => entry.request.params.afterSeq);
  assert.deepEqual(cursors, [0, 2, 2]);
});

test("a transient status probe cannot cancel an active send before its terminal event", async () => {
  let subscribeCalls = 0;
  let statusCalls = 0;
  let releaseTerminal;
  let markTerminalSubscriptionStarted;
  const terminalGate = new Promise((resolve) => {
    releaseTerminal = resolve;
  });
  const terminalSubscriptionStarted = new Promise((resolve) => {
    markTerminalSubscriptionStarted = resolve;
  });
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 1) {
          return subscription([event(1, "text.delta", { delta: "partial" })], {
            nextCursor: 1,
            latestSeq: 2,
          });
        }
        markTerminalSubscriptionStarted();
        await terminalGate;
        return subscription(
          [
            event(2, "terminal", {
              status: "completed",
              resultSummary: "partial",
              errorCode: null,
            }),
          ],
          { cursor: 1, nextCursor: 2, latestSeq: 2 },
        );
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        if (statusCalls === 2) {
          throw Object.assign(new Error("transient status timeout"), { code: "REQUEST_TIMEOUT" });
        }
        return readyStatus(true);
      },
    },
  );
  const generation = backend._generation;
  const seen = { delta: [], final: [], error: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    delta: (value) => seen.delta.push(value),
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });
  await terminalSubscriptionStarted;
  const status = await backend.getStatus();
  releaseTerminal();
  await sending;

  assert.equal(status.connected, false);
  assert.equal(status.info.cacheStale, true);
  assert.equal(backend._generation, generation);
  assert.deepEqual(seen, {
    delta: ["partial"],
    final: [["partial", false, { runId: "run-1", displayId: "native-run:run-1" }]],
    error: [],
  });
});

test("an accepted run reconnects after backend generation recovery instead of reporting unavailable", async () => {
  let statusCalls = 0;
  let subscribeCalls = 0;
  let releaseSubscription;
  let markSubscriptionStarted;
  const subscriptionGate = new Promise((resolve) => {
    releaseSubscription = resolve;
  });
  const subscriptionStarted = new Promise((resolve) => {
    markSubscriptionStarted = resolve;
  });
  const { backend, calls } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 1) {
          markSubscriptionStarted();
          await subscriptionGate;
          return subscription([event(1, "text.delta", { delta: "stale partial" })], {
            nextCursor: 1,
            latestSeq: 1,
          });
        }
        return subscription(
          [
            event(1, "text.delta", { delta: "Recovered answer" }),
            event(2, "terminal", {
              status: "completed",
              resultSummary: "Recovered answer",
              errorCode: null,
            }),
          ],
          { nextCursor: 2, latestSeq: 2 },
        );
      }
      if (request.method === "run.get") return { run: run("running") };
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { delta: [], final: [], error: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    delta: (value) => seen.delta.push(value),
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });
  await subscriptionStarted;
  const status = await backend.getStatus();
  releaseSubscription();
  await sending;

  assert.equal(status.connected, false);
  assert.equal(subscribeCalls, 2);
  assert.equal(
    calls.some((entry) => entry.request.method === "run.get"),
    true,
  );
  assert.deepEqual(seen, {
    delta: ["Recovered answer"],
    final: [["Recovered answer", false, { runId: "run-1", displayId: "native-run:run-1" }]],
    error: [],
  });
});

test("an accepted run can finish while backend write readiness is still recovering", async () => {
  let statusCalls = 0;
  let releaseSubscription;
  let markSubscriptionStarted;
  const subscriptionGate = new Promise((resolve) => {
    releaseSubscription = resolve;
  });
  const subscriptionStarted = new Promise((resolve) => {
    markSubscriptionStarted = resolve;
  });
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      // A not-ready status only marks the cache stale; the accepted run keeps
      // streaming to its own terminal.
      if (request.method === "run.subscribe") {
        markSubscriptionStarted();
        await subscriptionGate;
        return subscription([
          event(1, "terminal", {
            status: "completed",
            resultSummary: "Completed while recovering",
            errorCode: null,
          }),
        ]);
      }
      if (request.method === "run.get") {
        return { run: run("completed", { resultSummary: "Completed while recovering" }) };
      }
      if (request.method === "chat.history") return page("items", []);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return readyStatus(statusCalls === 1);
      },
      readinessMaxAttempts: 1,
    },
  );
  const seen = { final: [], error: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });
  await subscriptionStarted;
  const status = await backend.getStatus();
  releaseSubscription();
  await sending;

  assert.equal(status.connected, false);
  assert.deepEqual(seen.final, [
    ["Completed while recovering", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
});

test("transient subscribe loss reconciles the accepted run before resuming its stream", async () => {
  let subscribeCalls = 0;
  let runGets = 0;
  const cursors = [];
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        cursors.push(request.params.afterSeq);
        if (subscribeCalls === 1) {
          return subscription([event(1, "text.delta", { delta: "Durable " })], {
            nextCursor: 1,
            latestSeq: 2,
          });
        }
        if (subscribeCalls === 2) {
          throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
        }
        return subscription(
          [
            event(2, "text.delta", { delta: "answer" }),
            event(3, "terminal", {
              status: "completed",
              resultSummary: "Durable answer",
              errorCode: null,
            }),
          ],
          { cursor: 1, nextCursor: 3, latestSeq: 3 },
        );
      }
      if (request.method === "run.get") {
        runGets += 1;
        return { run: run("running") };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { maxPollErrors: 1 },
  );
  const seen = { final: [], error: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });

  assert.equal(runGets, 1);
  assert.equal(subscribeCalls, 3);
  assert.deepEqual(cursors, [0, 1, 1]);
  assert.deepEqual(seen.final, [
    ["Durable answer", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
});

test("persistent subscribe failures back off across successful run reconciliations", async () => {
  let subscribeCalls = 0;
  let runGets = 0;
  const delays = [];
  const controller = new AbortController();
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 4) controller.abort();
        throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
      }
      if (request.method === "run.get") {
        runGets += 1;
        return { run: run("running") };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      maxPollErrors: 1,
      delay: async (milliseconds) => {
        delays.push(milliseconds);
      },
    },
  );
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {},
    {
      signal: controller.signal,
    },
  );

  assert.equal(subscribeCalls, 4);
  assert.equal(runGets, 3);
  assert.deepEqual(delays, [25, 50, 100]);
});

test("a terminal run found during observer reconciliation keeps its real failure", async () => {
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
      }
      if (request.method === "run.get") {
        return { run: run("failed", { errorCode: "MODEL_FAILED" }) };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { maxPollErrors: 1 },
  );
  const seen = { final: [], error: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });

  assert.deepEqual(seen.final, []);
  assert.deepEqual(seen.error, ["Shoggoth 任务未完成 (MODEL_FAILED)"]);
});

test("a completed run found during reconciliation replaces partial text with durable history", async () => {
  let subscribeCalls = 0;
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 1) {
          return subscription([event(1, "text.delta", { delta: "Partial" })], {
            nextCursor: 1,
            latestSeq: 2,
          });
        }
        throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
      }
      if (request.method === "run.get") {
        return { run: run("completed", { resultSummary: "durable summary" }) };
      }
      if (request.method === "chat.history") {
        return page("messages", [
          historyItem({
            id: "assistant-history",
            role: "assistant",
            content: [{ type: "text", text: "Complete durable answer" }],
          }),
        ]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { maxPollErrors: 1 },
  );
  const seen = { final: [], error: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });

  assert.deepEqual(seen.final, [
    ["Complete durable answer", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
});

test("a stream reset forces completed text to come from durable run history", async () => {
  let subscribeCalls = 0;
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") {
      return { disposition: "started", reason: null, run: run() };
    }
    if (request.method === "run.subscribe") {
      subscribeCalls += 1;
      if (subscribeCalls === 1) {
        return subscription([event(1, "text.delta", { delta: "prefix" })], {
          nextCursor: 1,
          latestSeq: 1,
        });
      }
      if (subscribeCalls === 2) {
        return {
          runId: "run-1",
          streamId: STREAM_B,
          events: [],
          cursor: 2,
          nextCursor: 2,
          hasMore: false,
          baseSeq: 1,
          latestSeq: 2,
          gap: {
            code: "STREAM_RESET",
            requestedStreamId: STREAM_A,
            currentStreamId: STREAM_B,
            requestedAfterSeq: 1,
            baseSeq: 1,
            latestSeq: 2,
          },
          snapshot: { run: run("running", { eventSeq: 2 }) },
        };
      }
      return {
        runId: "run-1",
        streamId: STREAM_B,
        events: [
          {
            ...event(3, "terminal", {
              status: "completed",
              resultSummary: "prefix + lost suffix",
              errorCode: null,
            }),
            streamId: STREAM_B,
          },
        ],
        cursor: 2,
        nextCursor: 3,
        hasMore: false,
        baseSeq: 1,
        latestSeq: 3,
        gap: null,
        snapshot: null,
      };
    }
    if (request.method === "chat.history") {
      return page("messages", [
        historyItem({
          id: "assistant-run-1",
          role: "assistant",
          content: [{ type: "text", text: "prefix + lost suffix" }],
        }),
      ]);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const seen = { final: [], error: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });

  assert.deepEqual(seen.final, [
    ["prefix + lost suffix", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
});

test("terminal reconciliation selects durable history from the exact completed run", async () => {
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
      }
      if (request.method === "run.get") {
        return { run: run("completed", { resultSummary: "old run summary" }) };
      }
      if (request.method === "chat.history") {
        return page("messages", [
          historyItem({
            id: "assistant-old",
            role: "assistant",
            content: [{ type: "text", text: "old run answer" }],
          }),
          historyItem(
            {
              id: "assistant-new",
              role: "assistant",
              content: [{ type: "text", text: "new run answer" }],
            },
            { id: "history-2", runId: "run-2", createdAt: 200 },
          ),
        ]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { maxPollErrors: 1 },
  );
  const seen = { final: [], error: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });

  assert.deepEqual(seen.final, [
    ["old run answer", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
});

test("consumer abort during accepted-run reconciliation stays silent", async () => {
  let releaseRunGet;
  let markRunGetStarted;
  const runGetGate = new Promise((resolve) => {
    releaseRunGet = resolve;
  });
  const runGetStarted = new Promise((resolve) => {
    markRunGetStarted = resolve;
  });
  const controller = new AbortController();
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
      }
      if (request.method === "run.get") {
        markRunGetStarted();
        await runGetGate;
        return { run: run("running") };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    { maxPollErrors: 1 },
  );
  const seen = { final: [], error: [] };
  const sending = backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      final: (...args) => seen.final.push(args),
      error: (value) => seen.error.push(value),
    },
    { signal: controller.signal },
  );
  await runGetStarted;
  controller.abort();
  releaseRunGet();
  await sending;

  assert.deepEqual(seen, { final: [], error: [] });
});

test("consumer abort does not wait for the shared backend recovery cycle", async () => {
  let statusCalls = 0;
  let releaseSubscription;
  let markSubscriptionStarted;
  let releaseRecovery;
  let markRecoveryStarted;
  const subscriptionGate = new Promise((resolve) => {
    releaseSubscription = resolve;
  });
  const subscriptionStarted = new Promise((resolve) => {
    markSubscriptionStarted = resolve;
  });
  const recoveryGate = new Promise((resolve) => {
    releaseRecovery = resolve;
  });
  const recoveryStarted = new Promise((resolve) => {
    markRecoveryStarted = resolve;
  });
  const controller = new AbortController();
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        markSubscriptionStarted();
        await subscriptionGate;
        throw Object.assign(new Error("observer disconnected"), { code: "SERVICE_DISCONNECTED" });
      }
      if (request.method === "run.get") {
        throw Object.assign(new Error("run lookup unavailable"), { code: "SERVICE_UNAVAILABLE" });
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      maxPollErrors: 1,
      serviceStatus: async () => {
        statusCalls += 1;
        if (statusCalls <= 2) return restartedStatus(statusCalls);
        markRecoveryStarted();
        await recoveryGate;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { final: [], error: [] };
  let settled = false;
  const sending = backend
    .sendMessage(
      `agent:shoggoth-default:${SESSION_A}`,
      "hi",
      null,
      {
        final: (...args) => seen.final.push(args),
        error: (value) => seen.error.push(value),
      },
      { signal: controller.signal },
    )
    .finally(() => {
      settled = true;
    });
  await subscriptionStarted;
  await backend.getStatus();
  await recoveryStarted;
  releaseSubscription();
  await waitForCondition(() => backend._state === "recovering");
  controller.abort();
  await waitForCondition(() => settled);

  assert.deepEqual(seen, { final: [], error: [] });
  releaseRecovery();
  await sending;
  assert.equal(await backend.start(), true);
});

test("generation recovery preserves an already delivered approval response", async () => {
  let statusCalls = 0;
  let subscribeCalls = 0;
  let releaseSecond;
  let markSecondStarted;
  let releaseThird;
  let markThirdStarted;
  const secondGate = new Promise((resolve) => {
    releaseSecond = resolve;
  });
  const secondStarted = new Promise((resolve) => {
    markSecondStarted = resolve;
  });
  const thirdGate = new Promise((resolve) => {
    releaseThird = resolve;
  });
  const thirdStarted = new Promise((resolve) => {
    markThirdStarted = resolve;
  });
  const controller = new AbortController();
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 1) {
          return subscription(
            [
              event(1, "approval", {
                requestId: "request-1",
                kind: "command",
                reason: "Approve recovery",
              }),
            ],
            { nextCursor: 1, latestSeq: 1 },
          );
        }
        if (subscribeCalls === 2) {
          markSecondStarted();
          await secondGate;
          return subscription([], { cursor: 1, nextCursor: 1, latestSeq: 1 });
        }
        markThirdStarted();
        await thirdGate;
        return subscription([], { cursor: 1, nextCursor: 1, latestSeq: 1 });
      }
      if (request.method === "run.get") {
        return { run: run("waiting_approval", { waitingRequestId: "request-1" }) };
      }
      if (request.method === "run.approval.respond") {
        return { requestId: "request-1", state: "responded", run: run("running") };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const prompts = [];
  const sending = backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      prompt: (value) => prompts.push(value),
    },
    { signal: controller.signal },
  );
  await waitForCondition(() => prompts.length === 1);
  await secondStarted;
  await backend.getStatus();
  releaseSecond();
  await thirdStarted;

  assert.equal(backend._promptByRequest.size, 1);
  await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_A}`, {
    requestId: "request-1",
    choice: "once",
  });
  controller.abort();
  releaseThird();
  await sending;
});

test("generation recovery expires a prompt already resolved by another client", async () => {
  let statusCalls = 0;
  let subscribeCalls = 0;
  let releaseSecond;
  let markSecondStarted;
  let releaseThird;
  let markThirdStarted;
  const secondGate = new Promise((resolve) => {
    releaseSecond = resolve;
  });
  const secondStarted = new Promise((resolve) => {
    markSecondStarted = resolve;
  });
  const thirdGate = new Promise((resolve) => {
    releaseThird = resolve;
  });
  const thirdStarted = new Promise((resolve) => {
    markThirdStarted = resolve;
  });
  const controller = new AbortController();
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (subscribeCalls === 1) {
          return subscription(
            [
              event(1, "approval", {
                requestId: "request-1",
                kind: "command",
                reason: "Approve recovery",
              }),
            ],
            { nextCursor: 1, latestSeq: 1 },
          );
        }
        if (subscribeCalls === 2) {
          markSecondStarted();
          await secondGate;
          return subscription([], { cursor: 1, nextCursor: 1, latestSeq: 1 });
        }
        markThirdStarted();
        await thirdGate;
        return subscription([], { cursor: 1, nextCursor: 1, latestSeq: 1 });
      }
      if (request.method === "run.get") return { run: run("running") };
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const prompts = [];
  const expired = [];
  const sending = backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      prompt: (value) => prompts.push(value),
      promptExpire: (value) => expired.push(value),
    },
    { signal: controller.signal },
  );
  await waitForCondition(() => prompts.length === 1);
  await secondStarted;
  await backend.getStatus();
  releaseSecond();
  await thirdStarted;

  assert.deepEqual(expired, [{ requestId: "request-1" }]);
  assert.equal(backend._promptByRequest.size, 0);
  controller.abort();
  releaseThird();
  await sending;
});

test("a resumed status expires the exact prompt resolved by another observer", async () => {
  const { backend } = await readyBackend(() => {
    throw new Error("unexpected request");
  });
  const expired = [];
  const context = {
    sessionKey: SESSION_A,
    run: run("waiting_approval"),
    hooks: { promptExpire: (value) => expired.push(value) },
  };
  const state = { text: "", reasoning: "", settled: false, lastStatus: "waiting_approval" };
  await backend._consumeEvent(
    context,
    state,
    event(1, "approval", {
      requestId: "request-1",
      kind: "command",
      reason: "Approve",
    }),
  );
  await backend._consumeEvent(
    context,
    state,
    event(2, "status", {
      status: "running",
      requestId: "request-1",
    }),
  );

  assert.deepEqual(expired, [{ requestId: "request-1" }]);
  assert.equal(backend._promptByRequest.size, 0);
});

test("a Service restart still settles a returned completed terminal exactly once", async () => {
  let statusCalls = 0;
  let releaseSubscription;
  let markSubscriptionStarted;
  const subscriptionGate = new Promise((resolve) => {
    releaseSubscription = resolve;
  });
  const subscriptionStarted = new Promise((resolve) => {
    markSubscriptionStarted = resolve;
  });
  const { backend, calls } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        markSubscriptionStarted();
        await subscriptionGate;
        return subscription([
          event(1, "text.delta", { delta: "from returned page" }),
          event(2, "terminal", { status: "completed", resultSummary: "summary", errorCode: null }),
        ]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { final: [], error: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });
  await subscriptionStarted;
  const status = await backend.getStatus();
  releaseSubscription();
  await sending;

  assert.equal(status.connected, false);
  assert.deepEqual(seen.final, [
    ["from returned page", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
  assert.equal(
    calls.some((entry) => entry.request.method === "chat.history"),
    false,
  );
});

test("a completed terminal remains final when generation changes during history fallback", async () => {
  let statusCalls = 0;
  let releaseHistory;
  let markHistoryStarted;
  const historyGate = new Promise((resolve) => {
    releaseHistory = resolve;
  });
  const historyStarted = new Promise((resolve) => {
    markHistoryStarted = resolve;
  });
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        return subscription([
          event(1, "terminal", {
            status: "completed",
            resultSummary: "durable summary",
            errorCode: null,
          }),
        ]);
      }
      if (request.method === "chat.history") {
        markHistoryStarted();
        await historyGate;
        return page("messages", [
          historyItem({
            id: "assistant-history",
            role: "assistant",
            content: [{ type: "text", text: "stale history text" }],
          }),
        ]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { final: [], error: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });
  await historyStarted;
  const status = await backend.getStatus();
  releaseHistory();
  await sending;

  assert.equal(status.connected, false);
  assert.deepEqual(seen.final, [
    ["durable summary", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
  assert.deepEqual(seen.error, []);
});

test("consumer abort stays silent when it arrives during completed-terminal history fallback", async () => {
  let releaseHistory;
  let markHistoryStarted;
  const historyGate = new Promise((resolve) => {
    releaseHistory = resolve;
  });
  const historyStarted = new Promise((resolve) => {
    markHistoryStarted = resolve;
  });
  const { backend } = await readyBackend(async (request) => {
    if (request.method === "chat.send") {
      return { disposition: "started", reason: null, run: run() };
    }
    if (request.method === "run.subscribe") {
      return subscription([
        event(1, "terminal", {
          status: "completed",
          resultSummary: "durable summary",
          errorCode: null,
        }),
      ]);
    }
    if (request.method === "chat.history") {
      markHistoryStarted();
      await historyGate;
      return page("messages", [
        historyItem({
          id: "assistant-history",
          role: "assistant",
          content: [{ type: "text", text: "history text" }],
        }),
      ]);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const controller = new AbortController();
  const seen = { final: [], error: [] };
  const sending = backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      final: (...args) => seen.final.push(args),
      error: (value) => seen.error.push(value),
    },
    { signal: controller.signal },
  );
  await historyStarted;
  controller.abort();
  releaseHistory();
  await sending;

  assert.deepEqual(seen, { final: [], error: [] });
});

test("native operation reads carry durable Service authority only after exact identity validation", async () => {
  const crypto = require("node:crypto");
  const operation = `send-${crypto
    .createHash("sha256")
    .update("shoggoth-chat-send\0")
    .update(SESSION_A)
    .update("\0")
    .update("original-client")
    .digest("hex")}`;
  let foreign = false;
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.operation.get")
      return {
        status: "found",
        run: run("running", {
          idempotencyKey: `shoggoth:chat-send:${foreign ? "foreign" : operation}`,
        }),
      };
    throw new Error(`unexpected ${request.method}`);
  });
  const key = `agent:shoggoth-default:${SESSION_A}`;
  assert.equal(
    (await backend.getChatOperation(key, "original-client")).stateAuthority,
    "native-service",
  );
  foreign = true;
  await assert.rejects(backend.getChatOperation(key, "original-client"), {
    code: "WORK_RUN_CONTROL_MISMATCH",
  });
});

test("an internal send error can recover the original queued Run and deliver its terminal once", async () => {
  let operationId;
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "chat.send") {
      operationId = request.params.operationId;
      throw Object.assign(new Error("send acknowledgement failed"), { code: "INTERNAL_ERROR" });
    }
    if (request.method === "chat.operation.get") {
      assert.deepEqual(request.params, { operationId, sessionKey: SESSION_A });
      return {
        status: "found",
        run: run("queued", { idempotencyKey: `shoggoth:chat-send:${operationId}` }),
      };
    }
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "text", { text: "recovered answer" }),
          event(2, "terminal", {
            status: "completed",
            resultSummary: "recovered answer",
            errorCode: null,
          }),
        ],
        { latestSeq: 2, nextCursor: 2 },
      );
    if (request.method === "chat.history") return page("messages", []);
    throw new Error(`unexpected ${request.method}`);
  });
  const seen = { accepted: 0, final: [], errors: [] };
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    "original-client",
    {
      final: (text) => seen.final.push(text),
      error: (message) => seen.errors.push(message),
    },
    {
      onAccepted: () => {
        seen.accepted += 1;
      },
    },
  );
  assert.deepEqual(seen, { accepted: 1, final: ["recovered answer"], errors: [] });
  assert.equal(calls.filter(({ request }) => request.method === "chat.send").length, 1);
});

test("an explicit internal send rejection stays a failure and needs no receipt lookup", async () => {
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "chat.send") {
      throw Object.assign(new Error("preflight failed"), {
        code: "INTERNAL_ERROR",
        admissionAccepted: false,
      });
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const errors = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", "rejected-client", {
    error: (_text, metadata) => errors.push(metadata),
  });
  assert.deepEqual(errors, [{ code: "INTERNAL_ERROR", admissionAccepted: false }]);
  assert.equal(
    calls.some(({ request }) => request.method === "chat.operation.get"),
    false,
  );
});

test("negotiated chat receipt confirms acceptance before the WorkRun exists", async () => {
  let receipt;
  let observations = 0;
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "chat.send.accept") {
      receipt = {
        version: 1,
        operationId: request.params.operationId,
        sessionKey: SESSION_A,
        runId: run().id,
        acceptedAt: 123,
      };
      return receipt;
    }
    if (request.method === "chat.operation.get") {
      assert.deepEqual(request.params, {
        operationId: receipt.operationId,
        sessionKey: SESSION_A,
        includeAcceptance: true,
      });
      assert.equal(seen.accepted, 1);
      observations += 1;
      if (observations === 1) return { status: "accepted", run: null, receipt };
      return {
        status: "found",
        run: run("queued", { idempotencyKey: `shoggoth:chat-send:${receipt.operationId}` }),
      };
    }
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "text", { text: "projected answer" }),
          event(2, "terminal", {
            status: "completed",
            resultSummary: "projected answer",
            errorCode: null,
          }),
        ],
        { latestSeq: 2, nextCursor: 2 },
      );
    if (request.method === "chat.history") return page("messages", []);
    throw new Error(`unexpected ${request.method}`);
  });
  backend._chatAcceptanceV1 = true;
  const seen = { accepted: 0, final: [], errors: [] };
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hello",
    "accepted-client",
    {
      final: (text) => seen.final.push(text),
      error: (message) => seen.errors.push(message),
    },
    {
      onAccepted: () => {
        seen.accepted += 1;
      },
    },
  );
  assert.deepEqual(seen, { accepted: 1, final: ["projected answer"], errors: [] });
  assert.equal(observations, 2);
  assert.deepEqual(
    calls
      .filter((entry) => entry.request.method.startsWith("chat.send"))
      .map((entry) => entry.request.method),
    ["chat.send.accept"],
  );
});

test("legacy recovery pins the original native identity and never resends the prompt", async () => {
  const calls = [];
  const { backend } = await readyBackend((request) => {
    calls.push(request);
    if (request.method === "chat.operation.get") return { status: "unresolved", run: null };
    if (request.method === "chat.operation.reconcile") return { status: "not_admitted", run: null };
    throw new Error(`unexpected ${request.method}`);
  });
  const key = `agent:shoggoth-default:${SESSION_A}`;
  assert.equal((await backend.getChatOperation(key, "legacy-client")).canReconcile, true);
  assert.deepEqual(await backend.reconcileChatOperation(key, "legacy-client", 123), {
    status: "not_admitted",
    run: null,
  });
  const operations = calls.filter((request) => request.method.startsWith("chat.operation."));
  assert.equal(operations[0].params.operationId, operations[1].params.operationId);
  assert.equal(operations[1].params.sessionKey, SESSION_A);
  assert.equal(operations[1].params.createdAt, 123);
  assert.equal(
    calls.some((request) => request.method === "chat.send"),
    false,
  );
  await assert.rejects(backend.reconcileChatOperation(key, "legacy-client", 0), {
    code: "CHAT_IDEMPOTENCY_KEY_INVALID",
  });
});

test("a Service restart still settles a returned failed terminal exactly once", async () => {
  let statusCalls = 0;
  let releaseSubscription;
  let markSubscriptionStarted;
  const subscriptionGate = new Promise((resolve) => {
    releaseSubscription = resolve;
  });
  const subscriptionStarted = new Promise((resolve) => {
    markSubscriptionStarted = resolve;
  });
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        markSubscriptionStarted();
        await subscriptionGate;
        return subscription([
          event(1, "terminal", {
            status: "failed",
            resultSummary: null,
            errorCode: "MODEL_FAILED",
          }),
        ]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { final: [], error: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
  });
  await subscriptionStarted;
  const status = await backend.getStatus();
  releaseSubscription();
  await sending;

  assert.equal(status.connected, false);
  assert.deepEqual(seen.final, []);
  assert.deepEqual(seen.error, ["Shoggoth 任务未完成 (MODEL_FAILED)"]);
});

test("a generation change rejects a returned terminal bound to another run", async () => {
  let statusCalls = 0;
  let releaseSubscription;
  let markSubscriptionStarted;
  const subscriptionGate = new Promise((resolve) => {
    releaseSubscription = resolve;
  });
  const subscriptionStarted = new Promise((resolve) => {
    markSubscriptionStarted = resolve;
  });
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe") {
        markSubscriptionStarted();
        await subscriptionGate;
        const foreignTerminal = event(1, "terminal", {
          status: "completed",
          resultSummary: "foreign",
          errorCode: null,
        });
        foreignTerminal.runId = "run-foreign";
        return { ...subscription([foreignTerminal]), runId: "run-foreign" };
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { final: [], error: [], status: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
    status: (value) => seen.status.push(value.kind),
  });
  await subscriptionStarted;
  const status = await backend.getStatus();
  releaseSubscription();
  await sending;

  assert.equal(status.connected, false);
  assert.deepEqual(seen.final, []);
  assert.deepEqual(seen.error, []);
  assert.equal(seen.status.at(-1), "needs_verification");
});

test("a Service restart settles a send that is still awaiting chat.send", async () => {
  let statusCalls = 0;
  let releaseSend;
  let markSendStarted;
  const sendGate = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const sendStarted = new Promise((resolve) => {
    markSendStarted = resolve;
  });
  const { backend } = await readyBackend(
    async (request) => {
      if (request.method === "chat.send") {
        markSendStarted();
        await sendGate;
        throw Object.assign(new Error("late send failure"), { code: "SERVICE_UNAVAILABLE" });
      }
      if (request.method === "chat.operation.get") return { status: "unresolved", run: null };
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        statusCalls += 1;
        return restartedStatus(statusCalls);
      },
    },
  );
  const seen = { final: [], error: [], status: [] };
  const sending = backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
    status: (value) => seen.status.push(value.kind),
  });
  await sendStarted;
  const status = await backend.getStatus();
  releaseSend();
  await sending;

  assert.equal(status.connected, false);
  assert.deepEqual(seen.final, []);
  assert.deepEqual(seen.error, []);
  assert.equal(seen.status.at(-1), "needs_verification");
});

test("send exposes at most one terminal hook when a malformed interaction precedes terminal", async () => {
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") {
      return { disposition: "started", reason: null, run: run() };
    }
    if (request.method === "run.subscribe") {
      return subscription([
        event(1, "approval", { requestId: "" }),
        event(2, "terminal", {
          status: "completed",
          resultSummary: "done",
          errorCode: null,
        }),
      ]);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const seen = { final: [], error: [], status: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => seen.final.push(args),
    error: (value) => seen.error.push(value),
    status: (value) => seen.status.push(value.kind),
  });

  assert.deepEqual(seen.final, []);
  assert.deepEqual(seen.error, []);
  assert.equal(seen.status.at(-1), "needs_verification");
});

test("status timeouts mark a started snapshot stale but never drop it", async () => {
  let statusCalls = 0;
  const { backend } = await readyBackend(
    () => {
      throw new Error("unexpected request");
    },
    {
      readinessMaxAttempts: 1,
      serviceStatus: () => {
        statusCalls += 1;
        if (statusCalls === 1 || statusCalls === 3) return readyStatus(true);
        throw Object.assign(new Error("status timeout"), { code: "REQUEST_TIMEOUT" });
      },
    },
  );
  const generation = backend._generation;

  assert.equal((await backend.getStatus()).connected, false);
  assert.equal((await backend.getStatus()).connected, true);
  assert.equal((await backend.getStatus()).connected, false);
  assert.equal((await backend.getStatus()).connected, false);
  assert.equal(backend._generation, generation);
  assert.equal(backend.getAgents().length, 1);
  await backend.stop();
});

test("a stale status gate refreshes before sending and rejects an unavailable Service as not admitted", async () => {
  let healthy = true;
  let sends = 0;
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send") {
        sends += 1;
        return { disposition: "started", reason: null, run: run() };
      }
      if (request.method === "run.subscribe")
        return subscription([
          event(1, "terminal", {
            status: "completed",
            resultSummary: "recovered",
            errorCode: null,
          }),
        ]);
      throw new Error(`unexpected ${request.method}`);
    },
    {
      serviceStatus: () => {
        if (!healthy) throw Object.assign(new Error("status timeout"), { code: "REQUEST_TIMEOUT" });
        return readyStatus(true);
      },
    },
  );
  try {
    healthy = false;
    assert.equal((await backend.getStatus()).connected, false);
    await assert.rejects(
      backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", "stale-send"),
      { code: "SERVICE_UNAVAILABLE", admissionAccepted: false },
    );
    assert.equal(sends, 0);
    healthy = true;
    const finals = [];
    await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", "recovered-send", {
      final: (text) => finals.push(text),
    });
    assert.equal(sends, 1);
    assert.deepEqual(finals, ["recovered"]);
  } finally {
    await backend.stop();
  }
});

test("send derives a session-bound stable Service operationId from the client idempotency key", async () => {
  const value = fakeBackend((request) => {
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") {
      return page("sessions", [session(SESSION_A), session(SESSION_B)]);
    }
    if (request.method === "chat.send") {
      return {
        disposition: "started",
        reason: null,
        run: run("running", {
          sourceId: request.params.sessionKey,
          idempotencyKey: request.params.operationId,
        }),
      };
    }
    if (request.method === "run.subscribe") {
      return subscription([
        event(1, "terminal", { status: "completed", resultSummary: "done", errorCode: null }),
      ]);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await value.backend.start(), true);
  value.calls.length = 0;
  const { backend, calls } = value;
  const clientKey = "client-send-idempotency-0001";
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "same", clientKey, {});
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "same", clientKey, {});
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_B}`, "same", clientKey, {});
  const operationIds = calls
    .filter((entry) => entry.request.method === "chat.send")
    .map((entry) => entry.request.params.operationId);
  assert.equal(operationIds.length, 3);
  assert.equal(operationIds[0], operationIds[1]);
  assert.notEqual(operationIds[0], operationIds[2]);
  assert.match(operationIds[0], /^send-[0-9a-f]{64}$/u);
  assert.equal(operationIds[0].includes(clientKey), false, "client key 不应原样扩散到日志/状态");
});

test("completed text does not duplicate a delta and commentary seals before the final segment", async () => {
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "text.delta", { delta: "note" }),
          event(2, "text", { text: "note", phase: "commentary", segmentId: "progress-note" }),
          event(3, "text.delta", { delta: "answer" }),
          event(4, "text", { text: "answer", phase: "final_answer" }),
          event(5, "terminal", { status: "completed", resultSummary: "answer", errorCode: null }),
        ],
        { nextCursor: 5, latestSeq: 5 },
      );
    throw new Error(`unexpected ${request.method}`);
  });
  const seen = { delta: [], interim: [], final: [] };
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    delta: (value, meta) => seen.delta.push(meta?.replyPhase ? [value, meta.replyPhase] : value),
    interim: (value, meta) => {
      assert.equal(meta.activityId, "progress-note");
      seen.interim.push(value);
    },
    final: (value) => seen.final.push(value),
  });
  // The final_answer completion repeats the same full text once, tagged, so an
  // unmarked streamed segment can switch to the final reply; it never appends.
  assert.deepEqual(seen, {
    delta: ["note", "answer", ["answer", "final_answer"]],
    interim: ["note"],
    final: ["answer"],
  });
});

test("a sealed native text identity ignores replay without dropping identical later messages", async () => {
  const backend = new ShoggothBackend({
    requestService: async () => {
      throw Error("offline fixture");
    },
  });
  const seen = [];
  const context = {
    sessionKey: SESSION_A,
    run: run(),
    hooks: {
      delta: (text) => seen.push(["delta", text]),
      interim: (text) => seen.push(["interim", text]),
    },
  };
  const state = { text: "", reasoning: "", settled: false };
  const text = "I will open the browser.";
  await backend._consumeEvent(
    context,
    state,
    event(1, "text.delta", { itemId: "note-1", delta: text }),
  );
  await backend._consumeEvent(
    context,
    state,
    event(2, "text", { itemId: "note-1", text, phase: "commentary" }),
  );
  await backend._consumeEvent(
    context,
    state,
    event(3, "text", { itemId: "note-1", text, phase: "commentary" }),
  );
  await backend._consumeEvent(
    context,
    state,
    event(4, "text.delta", { itemId: "note-1", delta: text }),
  );
  await backend._consumeEvent(
    context,
    state,
    event(5, "text.delta", { itemId: "note-2", delta: text }),
  );
  await backend._consumeEvent(
    context,
    state,
    event(6, "text", { itemId: "note-2", text, phase: "commentary" }),
  );
  assert.deepEqual(
    seen,
    [
      ["delta", text],
      ["interim", text],
      ["delta", text],
      ["interim", text],
    ],
    "identity, not text equality, decides whether a sealed paragraph has already been displayed",
  );
});

test("history watchers replay tools but do not reopen rendered paragraphs or resolved prompts", async () => {
  const backend = new ShoggothBackend({
    requestService: async () => {
      throw Error("offline fixture");
    },
  });
  const text = "I will open the browser.";
  const prompt = (requestId) => ({
    requestId,
    method: "mcpServer/elicitation/request",
    kind: "mcp_elicitation",
    serverName: "shoggoth",
    mode: "form",
    message: "Allow browser?",
    requestedSchema: { type: "object", properties: {}, required: [] },
  });
  const events = [
    event(1, "text.delta", { itemId: "note-1", segmentId: "note-segment-1", delta: text }),
    event(2, "text", { itemId: "note-1", segmentId: "note-segment-1", text, phase: "commentary" }),
    event(3, "prompt", prompt("old-request")),
    event(4, "status", { status: "running", requestId: "old-request" }),
    event(5, "tool.start", { toolCallId: "browser-1", tool: { name: "browser_status" } }),
    event(6, "text.delta", { itemId: "note-2", segmentId: "note-segment-2", delta: text }),
    event(7, "text", { itemId: "note-2", segmentId: "note-segment-2", text, phase: "commentary" }),
    event(8, "prompt", prompt("new-request")),
    event(9, "status", { status: "running", requestId: "new-request" }),
    event(10, "text.delta", { itemId: "answer", segmentId: "answer-segment", delta: "Answer" }),
    event(11, "text", {
      itemId: "answer",
      segmentId: "answer-segment",
      text: "Answer",
      phase: "final_answer",
    }),
    event(12, "terminal", { status: "completed", resultSummary: "Answer", errorCode: null }),
  ];
  backend._sessionTarget = () => ({ sessionKey: SESSION_A, profile: profile() });
  backend._findActiveRun = async () => run("running", { eventSeq: 5 });
  backend._call = async (method) => {
    assert.equal(
      method,
      "run.subscribe",
      "watching must never send another prompt or answer a request",
    );
    return subscription(events, { nextCursor: 12, latestSeq: 12 });
  };
  const history = {
    messages: [
      {
        id: "canonical-note-1",
        role: "assistant",
        shoggoth: { runId: "run-1" },
        content: [
          { type: "text", text, segmentId: "note-segment-1", sourceEventId: "canonical-note-1" },
        ],
      },
    ],
  };
  const original = JSON.stringify(history);
  for (let refresh = 0; refresh < 3; refresh++) {
    const seen = { interim: [], prompt: [], tools: [], final: [] };
    await backend.watchSession(
      `agent:shoggoth-default:${SESSION_A}`,
      {
        interim: (value) => seen.interim.push(value),
        prompt: (value) => seen.prompt.push(value.requestId),
        tool: (value) => seen.tools.push(value.toolCallId),
        final: (value) => seen.final.push(value),
      },
      { history },
    );
    assert.deepEqual(
      seen.interim,
      [text],
      "only the new paragraph streams, even if its wording matches history",
    );
    assert.deepEqual(
      seen.prompt,
      ["new-request"],
      "historical resolved requests cannot become new waiting/expired steps",
    );
    assert.deepEqual(seen.tools, ["browser-1"], "tool replay still restores the live process");
    assert.deepEqual(seen.final, ["Answer"]);
  }
  assert.equal(
    JSON.stringify(history),
    original,
    "history is a consumer snapshot and must remain unchanged",
  );
  const otherRun = { messages: [{ ...history.messages[0], shoggoth: { runId: "other-run" } }] };
  const paragraphs = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    { interim: (value) => paragraphs.push(value) },
    { history: otherRun },
  );
  assert.deepEqual(
    paragraphs,
    [text, text],
    "history from another Run cannot suppress this Run's text",
  );
});

test("a history-seeded observer keeps the prefix when a later Page publication arrives", async () => {
  const backend = new ShoggothBackend({
    requestService: async () => {
      throw Error("offline fixture");
    },
  });
  const history = {
    messages: [
      {
        role: "assistant",
        shoggoth: { runId: "run-1" },
        content: [
          {
            type: "text",
            text: "Before the page.",
            segmentId: "note-segment",
            sourceEventId: "source-note",
          },
        ],
      },
    ],
  };
  const page = {
    type: "page_artifact",
    schemaVersion: 1,
    pageId: "page-1",
    revision: 1,
    sourceEventId: "source-page",
    segmentId: "page-segment",
    title: "Browser result",
    summary: "Result",
    width: "wide",
    lang: "en",
  };
  const events = [
    event(1, "text.delta", { segmentId: "note-segment", delta: "Before the page." }),
    event(2, "text", { segmentId: "note-segment", text: "Before the page.", phase: "commentary" }),
    event(3, "page_artifact", {
      part: page,
      sourceEventId: page.sourceEventId,
      segmentId: page.segmentId,
      transcriptSeq: 2,
    }),
    event(4, "text.delta", { segmentId: "answer-segment", delta: "After the page." }),
    event(5, "text", {
      segmentId: "answer-segment",
      text: "After the page.",
      phase: "final_answer",
    }),
    event(6, "terminal", {
      status: "completed",
      resultSummary: "After the page.",
      errorCode: null,
    }),
  ];
  backend._sessionTarget = () => ({ sessionKey: SESSION_A, profile: profile() });
  backend._findActiveRun = async () => run("running", { eventSeq: 2 });
  backend._call = async (method) => {
    if (method === "run.subscribe") return subscription(events);
    throw Error("canonical history temporarily unavailable");
  };
  const views = [],
    paragraphs = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    {
      interim: (text) => paragraphs.push(text),
      nativeContent: (mode, parts) => views.push({ mode, parts }),
    },
    { history },
  );
  assert.deepEqual(paragraphs, [], "a canonical prefix must not create another standalone bubble");
  assert.deepEqual(
    views.at(-1),
    {
      mode: "final",
      parts: [
        history.messages[0].content[0],
        page,
        { type: "text", segmentId: "answer-segment", text: "After the page." },
      ],
    },
    "the full native snapshot must retain the prefix on its original side of the page",
  );
});

test("a stream reset retires the historical prompt filter before new low-sequence requests", async () => {
  const backend = new ShoggothBackend({
    requestService: async () => {
      throw Error("offline fixture");
    },
  });
  const controller = new AbortController();
  backend._sessionTarget = () => ({ sessionKey: SESSION_A, profile: profile() });
  backend._findActiveRun = async () => run("running", { eventSeq: 100 });
  let subscriptions = 0;
  backend._call = async (method) => {
    assert.equal(method, "run.subscribe");
    if (++subscriptions === 1) return nonterminalStreamReset(run("running", { eventSeq: 2 }));
    return subscription(
      [
        {
          ...event(3, "approval", {
            requestId: "fresh-after-reset",
            kind: "command",
            command: "pwd",
          }),
          streamId: STREAM_B,
        },
      ],
      { nextCursor: 3, latestSeq: 3 },
    );
  };
  const prompts = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    {
      prompt: (value) => {
        prompts.push(value.requestId);
        controller.abort();
      },
    },
    { signal: controller.signal, history: { messages: [] } },
  );
  assert.deepEqual(
    prompts,
    ["fresh-after-reset"],
    "new requests in the replacement stream remain actionable",
  );
  assert.equal(subscriptions, 2);
});

test("native Codex commentary closes live before the final answer starts", async () => {
  const nativeMessages = [
    { method: "item/agentMessage/delta", params: { itemId: "note-1", delta: "Checking sources." } },
    {
      method: "item/completed",
      params: {
        item: {
          id: "note-1",
          type: "agentMessage",
          text: "Checking sources.",
          phase: "commentary",
        },
      },
    },
    { method: "item/agentMessage/delta", params: { itemId: "answer-1", delta: "The **answer**." } },
    {
      method: "item/completed",
      params: {
        item: {
          id: "answer-1",
          type: "agentMessage",
          text: "The **answer**.",
          phase: "final_answer",
        },
      },
    },
  ];
  const events = nativeMessages.map((message, index) => {
    const normalized = normalizeCodexEvent({
      ...message,
      params: {
        ...message.params,
        threadId: "thread-1",
        turnId: "turn-1",
      },
    });
    return event(index + 1, normalized.type === "text_delta" ? "text.delta" : normalized.type, {
      method: normalized.method,
      itemId: normalized.itemId,
      ...(normalized.delta !== undefined ? { delta: normalized.delta } : {}),
      ...(normalized.text !== undefined ? { text: normalized.text } : {}),
      ...(normalized.phase !== undefined ? { phase: normalized.phase } : {}),
    });
  });
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe")
      return subscription(
        [
          ...events,
          event(5, "terminal", {
            status: "completed",
            resultSummary: "The **answer**.",
            errorCode: null,
          }),
        ],
        { nextCursor: 5, latestSeq: 5 },
      );
    throw new Error(`unexpected ${request.method}`);
  });
  const seen = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    delta: (text, meta) =>
      seen.push(meta?.replyPhase ? ["delta", text, meta.replyPhase] : ["delta", text]),
    interim: (text) => seen.push(["interim", text]),
    final: (text) => seen.push(["final", text]),
  });
  assert.deepEqual(
    seen,
    [
      ["delta", "Checking sources."],
      ["interim", "Checking sources."],
      ["delta", "The **answer**."],
      ["delta", "The **answer**.", "final_answer"],
      ["final", "The **answer**."],
    ],
    "the first bubble must finish before any final-answer text is displayed",
  );
});

test("hook exceptions are isolated and a throwing final never turns into a second error", async () => {
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "text.delta", { delta: "answer" }),
          event(2, "terminal", { status: "completed", resultSummary: "answer", errorCode: null }),
        ],
        { nextCursor: 2, latestSeq: 2 },
      );
    throw new Error(`unexpected ${request.method}`);
  });
  let errors = 0;
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    delta: () => {
      throw new Error("consumer delta failed");
    },
    final: () => {
      throw new Error("consumer final failed");
    },
    error: () => {
      errors += 1;
    },
  });
  assert.equal(errors, 0);
});

test("tool prefers its explicit name/safe display fields and incremental plan text remains visible", async () => {
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "tool.start", {
            itemId: "tool-1",
            toolCallId: "tool-1",
            tool: {
              kind: "mcpToolCall",
              name: "linear.create",
              displayArgs: { title: "T" },
              status: "inProgress",
            },
          }),
          event(2, "tool.update", {
            itemId: "tool-1",
            toolCallId: "tool-1",
            tool: {
              kind: "mcpToolCall",
              name: "linear.create",
              displayArgs: { title: "Updated T" },
              status: "inProgress",
            },
          }),
          event(3, "tool.result", {
            itemId: "tool-1",
            toolCallId: "tool-1",
            tool: {
              kind: "mcpToolCall",
              name: "linear.create",
              status: "completed",
              resultSummary: "Issue created",
              durationMs: 420,
            },
          }),
          event(4, "plan", {
            plan: [{ step: "Inspect repository", status: "inProgress" }],
            delta: "Apply fix",
          }),
          event(5, "terminal", { status: "completed", resultSummary: "done", errorCode: null }),
        ],
        { nextCursor: 5, latestSeq: 5 },
      );
    if (request.method === "chat.history") return page("messages", []);
    throw new Error(`unexpected ${request.method}`);
  });
  const tools = [];
  const plans = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    tool: (value) => tools.push(value),
    plan: (value) => plans.push(value),
    final: () => {},
  });
  assert.equal(tools[0].name, "linear.create");
  assert.deepEqual(tools[0].args, { title: "T" });
  assert.equal(tools[1].phase, "update");
  assert.deepEqual(tools[1].args, { title: "Updated T" });
  assert.equal(tools[2].result, "Issue created");
  assert.equal(tools[2].durationS, 0.42);
  assert.deepEqual(plans, [
    [
      { content: "Inspect repository", status: "in_progress" },
      { content: "Apply fix", status: "in_progress" },
    ],
  ]);
});

test("tool result without a useful summary does not repeat terminal status as gray detail", async () => {
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "tool.start", {
            itemId: "tool-blank",
            toolCallId: "tool-blank",
            tool: {
              kind: "search",
              name: "Web search:",
              displayArgs: { query: "agent trajectory" },
              status: "in_progress",
            },
          }),
          event(2, "tool.result", {
            itemId: "tool-blank",
            toolCallId: "tool-blank",
            tool: { kind: "search", name: "Web search:", status: "completed", success: true },
          }),
          event(3, "terminal", { status: "completed", resultSummary: "done", errorCode: null }),
        ],
        { nextCursor: 3, latestSeq: 3 },
      );
    if (request.method === "chat.history") return page("messages", []);
    throw new Error(`unexpected ${request.method}`);
  });
  const tools = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    tool: (value) => tools.push(value),
    final: () => {},
  });
  assert.deepEqual(tools[0].args, { query: "agent trajectory" });
  assert.equal(tools[1].result, undefined);
});

test("native execution status clears queue UI while unknown lifecycle noise stays hidden", async () => {
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "status", { status: "running" }),
          event(2, "status", { status: "inProgress" }),
          event(3, "status", { status: "compacting" }),
          event(4, "status", { status: "compacted" }),
          event(5, "terminal", { status: "completed", resultSummary: "done", errorCode: null }),
        ],
        { nextCursor: 5, latestSeq: 5 },
      );
    if (request.method === "chat.history") return page("messages", []);
    throw new Error(`unexpected ${request.method}`);
  });
  const statuses = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    status: (value) => statuses.push(value),
    final: () => {},
  });
  assert.deepEqual(statuses, [
    { kind: "starting", text: "starting", stage: "preparing" },
    { kind: "running", text: "running", nativeRunId: "run-1", steer: true },
    { kind: "compacting", text: "compacting" },
    { kind: "compacted", text: "compacted" },
  ]);
});

test("retry status and terminal rate limits reach chat hooks and clear active waiting", async () => {
  const { backend } = fakeBackend(() => {
    throw new Error("unexpected service request");
  });
  const statuses = [],
    errors = [];
  const context = {
    sessionKey: SESSION_A,
    run: run(),
    hooks: {
      status: (status) => statuses.push(status),
      error: (message) => errors.push(message),
    },
  };
  const state = { text: "", reasoning: "", settled: false };
  backend._activeBySession.set(SESSION_A, { runId: context.run.id, status: "running" });
  const retry = {
    status: "retrying",
    reason: "RUNTIME_RATE_LIMITED",
    message: "private provider trace",
  };
  await backend._consumeEvent(context, state, event(1, "status", retry));
  await backend._consumeEvent(context, state, event(2, "status", retry));
  await backend._consumeEvent(context, state, event(3, "status", { status: "running" }));
  assert.deepEqual(statuses, [
    { kind: "retrying", text: "retrying", reason: "RUNTIME_RATE_LIMITED" },
    { kind: "running", text: "running" },
  ]);
  assert.equal(state.settled, false);
  assert.equal(backend._activeBySession.has(SESSION_A), true);
  backend._emitRunStatus(context.hooks, state, "retrying", {
    reason: "RUNTIME_UPSTREAM_UNAVAILABLE",
    message: "private provider trace",
  });
  assert.deepEqual(statuses.at(-1), {
    kind: "retrying",
    text: "retrying",
    reason: "RUNTIME_UPSTREAM_UNAVAILABLE",
  });
  assert.equal(JSON.stringify(statuses).includes("private provider trace"), false);
  const terminal = event(4, "terminal", { status: "failed", errorCode: "RUNTIME_RATE_LIMITED" });
  assert.equal(await backend._consumeEvent(context, state, terminal), true);
  await backend._consumeEvent(context, state, terminal);
  assert.deepEqual(errors, ["模型服务限流，本次回复未完成。请稍后重试，或更换模型"]);
  assert.equal(state.settled, true);
  assert.equal(backend._activeBySession.has(SESSION_A), false);
});

test("queued ack and stream reset expose the durable reason and elapsed start before running", async () => {
  const queued = run("queued", { startedAt: null });
  let polls = 0;
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send")
      return { disposition: "queued", reason: "RUNTIME_ACCOUNT_ACTIVE_LIMIT", run: queued };
    if (request.method === "run.subscribe" && ++polls === 1)
      return {
        ...cursorGapSnapshot(queued),
        snapshot: {
          run: queued,
          queue: { status: "queued", reason: "BACKEND_ACTIVE_LIMIT", queuedAt: 123 },
        },
      };
    if (request.method === "run.subscribe" && polls === 2)
      return {
        ...cursorGapSnapshot(queued),
        snapshot: {
          run: queued,
          queue: {
            status: "queued",
            reason: "CONTEXT_COMPACTING",
            queuedAt: 123,
            stage: "reconnecting",
          },
        },
      };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(4, "status", { status: "starting" }),
          event(5, "status", { status: "running" }),
          event(6, "terminal", { status: "completed", resultSummary: "done", errorCode: null }),
        ],
        { cursor: 3, nextCursor: 6, latestSeq: 6 },
      );
    if (request.method === "chat.history") return page("messages", []);
    throw new Error(`unexpected ${request.method}`);
  });
  const statuses = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "queue test", null, {
    status: (status) => statuses.push(status),
    final: () => {},
  });
  assert.deepEqual(statuses[0], { kind: "starting", text: "starting", stage: "preparing" });
  assert.equal(statuses[1].kind, "queued");
  assert.equal(statuses[1].reason, "RUNTIME_ACCOUNT_ACTIVE_LIMIT");
  assert.deepEqual(statuses[2], {
    kind: "queued",
    text: "queued",
    reason: "BACKEND_ACTIVE_LIMIT",
    queuedAt: 123,
  });
  assert.deepEqual(statuses[3], { kind: "starting", text: "starting", stage: "reconnecting" });
  assert.deepEqual(
    statuses.slice(4).map((status) => status.kind),
    ["starting", "running"],
  );
});

test("a quiet accepted tool reports one diagnostic per interval and continues normally after a polling gap", async () => {
  const active = run("running");
  const samples = [];
  let clock = 0,
    polls = 0;
  const { backend, calls } = await readyBackend(
    (request) => {
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: active };
      if (request.method === "chat.history") return page("messages", []);
      assert.equal(request.method, "run.subscribe");
      polls++;
      if (polls === 1)
        return subscription([
          event(1, "tool.start", { toolCallId: "tool-1", tool: { name: "fixture" } }),
        ]);
      if (polls === 5)
        return subscription(
          [
            event(2, "terminal", {
              status: "completed",
              resultSummary: "finished",
              errorCode: null,
            }),
          ],
          { cursor: 1, nextCursor: 2, latestSeq: 2 },
        );
      clock = [0, 0, 46_000, 55_000, 200_000][polls];
      return subscription([], { cursor: 1, nextCursor: 1, latestSeq: 1 });
    },
    {
      readinessNow: () => clock,
      sendLatencyDiagnostics: { record: (sample) => samples.push(sample), async close() {} },
    },
  );
  const finals = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "quiet tool fixture", null, {
    final: (text) => finals.push(text),
  });
  assert.deepEqual(finals, ["finished"]);
  assert.deepEqual(
    samples
      .filter((sample) => sample.stage.startsWith("client_observer_"))
      .map((sample) => sample.stage),
    ["client_observer_quiet_tool", "client_observer_resumed"],
  );
  assert.equal(calls.filter((call) => call.request.method === "chat.send").length, 1);
  assert.ok(!calls.some((call) => call.request.method === "run.abort"));
});

test("a response timeout records one backpressure diagnostic per streak without replay", async () => {
  const samples = [];
  let clock = 0,
    polls = 0;
  const { backend, calls } = await readyBackend(
    (request) => {
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: run("running") };
      if (request.method === "chat.history") return page("messages", []);
      assert.equal(request.method, "run.subscribe");
      polls++;
      if (polls <= 2) {
        clock += 6000;
        throw Object.assign(new Error("Fixture response timeout"), {
          code: "REQUEST_TIMEOUT",
          serviceBusy: true,
        });
      }
      return subscription([
        event(1, "terminal", { status: "completed", resultSummary: "finished", errorCode: null }),
      ]);
    },
    {
      readinessNow: () => clock,
      sendLatencyDiagnostics: { record: (sample) => samples.push(sample), async close() {} },
    },
  );
  const finals = [];
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "observer pressure fixture",
    null,
    { final: (text) => finals.push(text) },
  );
  assert.deepEqual(finals, ["finished"]);
  assert.deepEqual(
    samples
      .filter((sample) => sample.stage.startsWith("client_observer_"))
      .map((sample) => [sample.stage, sample.durationMs]),
    [["client_observer_response_backpressure", 6000]],
  );
  assert.equal(calls.filter((call) => call.request.method === "chat.send").length, 1);
  assert.ok(!calls.some((call) => call.request.method === "run.abort"));
});

test("STREAM_RESET consumes its snapshot without duplicating live events and terminal history can fill missing text", async () => {
  const terminal = run("completed", { resultSummary: null, eventSeq: 9 });
  const finalMessage = {
    id: "answer",
    role: "assistant",
    content: [{ type: "text", text: "Recovered answer" }],
  };
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send")
      return { disposition: "completed", reason: null, run: terminal };
    if (request.method === "run.subscribe")
      return {
        runId: "run-1",
        streamId: STREAM_A,
        events: [],
        cursor: 0,
        nextCursor: 0,
        hasMore: false,
        baseSeq: 0,
        latestSeq: 0,
        gap: {
          code: "STREAM_RESET",
          requestedStreamId: null,
          currentStreamId: STREAM_A,
          requestedAfterSeq: 0,
          baseSeq: 0,
          latestSeq: 0,
        },
        snapshot: { run: terminal },
      };
    if (request.method === "chat.history") return page("messages", [historyItem(finalMessage)]);
    throw new Error(`unexpected ${request.method}`);
  });
  const finals = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    final: (...args) => finals.push(args),
  });
  assert.deepEqual(finals, [
    ["Recovered answer", false, { runId: "run-1", displayId: "native-run:run-1" }],
  ]);
});

test("approval and MCP input responses use active run/request and value only for one question", async () => {
  const requests = [];
  const { backend } = await readyBackend(
    (request) => {
      requests.push(request);
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: run("waiting_input") };
      if (request.method === "run.subscribe")
        return subscription(
          [
            event(1, "prompt", {
              requestId: "request-1",
              kind: "mcp_elicitation",
              message: "Choose",
              requestedSchema: {
                type: "object",
                properties: { answer: { type: "string", title: "Answer" } },
                required: ["answer"],
              },
            }),
          ],
          { nextCursor: 1, latestSeq: 1 },
        );
      if (request.method === "run.input.respond")
        return {
          requestId: "request-1",
          state: "responded",
          run: run("running", { eventSeq: 2 }),
        };
      throw Object.assign(new Error("stop polling"), { code: "SERVICE_UNAVAILABLE" });
    },
    { maxPollErrors: 1 },
  );
  const controller = new AbortController();
  const pending = backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      prompt: () => controller.abort(),
    },
    { signal: controller.signal },
  );
  await pending;
  await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_A}`, {
    requestId: "request-1",
    action: "submit",
    answers: { answer: "yes" },
  });
  assert.deepEqual(
    requests.find((request) => request.method === "run.input.respond").params.answers,
    { answer: "yes" },
  );
});

test("MCP prompt questions preserve schema id/type/options/title/description/required metadata", async () => {
  const controller = new AbortController();
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send")
      return { disposition: "started", reason: null, run: run("waiting_input") };
    if (request.method === "run.subscribe")
      return subscription(
        [
          event(1, "prompt", {
            requestId: "schema-request",
            kind: "mcp_elicitation",
            message: "Configure",
            requestedSchema: {
              type: "object",
              properties: {
                project: {
                  type: "string",
                  title: "Project",
                  description: "Choose a project\nAlpha: First project\nBeta: Second project",
                  enum: ["alpha", "beta"],
                  enumNames: ["Alpha", "Beta"],
                },
                note: { type: "string", title: "Note", description: "Optional note" },
              },
              required: ["project"],
            },
          }),
        ],
        { nextCursor: 1, latestSeq: 1 },
      );
    throw new Error(`unexpected ${request.method}`);
  });
  const prompts = [];
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      prompt: (value) => {
        prompts.push(value);
        controller.abort();
      },
    },
    { signal: controller.signal },
  );
  assert.deepEqual(prompts[0].fields, [
    {
      id: "project",
      type: "choice",
      label: "Project",
      description: "Choose a project",
      required: true,
      secret: false,
      options: [
        { value: "alpha", label: "Alpha", description: "First project" },
        { value: "beta", label: "Beta", description: "Second project" },
      ],
    },
    {
      id: "note",
      type: "text",
      label: "Note",
      description: "Optional note",
      required: false,
      secret: false,
      options: [],
    },
  ]);
});

test("empty-schema MCP tool permission fallback is exact and per-request only", async () => {
  const requests = [];
  const value = fakeBackend((request) => {
    requests.push(request);
    if (request.method === "profile.list") return page("profiles", [profile()]);
    if (request.method === "chat.session.list") {
      return page("sessions", [session(), session(SESSION_B)]);
    }
    if (request.method === "run.input.respond")
      return {
        requestId: request.params.requestId,
        state: "responded",
        run: run("running", { id: request.params.runId, sourceId: SESSION_A, eventSeq: 2 }),
      };
    throw new Error(`unexpected ${request.method}`);
  });
  assert.equal(await value.backend.start(), true);
  value.calls.length = 0;
  const keyA = `agent:shoggoth-default:${SESSION_A}`;
  const prompts = [];
  const context = (sessionKey, runId) => ({
    key: `agent:shoggoth-default:${sessionKey}`,
    sessionKey,
    run: run("waiting_input", { id: runId, sourceId: sessionKey }),
    hooks: { prompt: (promptValue) => prompts.push(promptValue) },
  });
  const state = () => ({ text: "", reasoning: "", settled: false, lastStatus: null });
  const permission = (requestId, toolName = "external_agent_run", message = null) => ({
    runId: "ignored",
    streamId: STREAM_A,
    seq: 1,
    type: "prompt",
    payload: {
      requestId,
      method: "mcpServer/elicitation/request",
      kind: "mcp_elicitation",
      serverName: "shoggoth",
      mode: "form",
      message: message || `Allow the shoggoth MCP server to run tool "${toolName}"?`,
      requestedSchema: { type: "object", properties: {}, required: [] },
    },
  });

  await value.backend._consumeEvent(
    context(SESSION_A, "run-a1"),
    state(),
    permission("permission-a1"),
  );
  assert.deepEqual(prompts[0], {
    version: 1,
    requestId: "permission-a1",
    runId: "run-a1",
    kind: "mcp_permission",
    title: "工具授权",
    message: "允许 shoggoth MCP 运行工具“external_agent_run”？",
    fields: [],
    approvalChoices: ["once", "deny"],
    approvalDetails: { serverName: "shoggoth", toolName: "external_agent_run" },
    expiresAt: null,
  });
  await value.backend.respondChatPrompt(keyA, {
    requestId: "permission-a1",
    choice: "once",
  });
  const firstResponse = requests.find((request) => request.method === "run.input.respond");
  assert.deepEqual(
    { action: firstResponse.params.action, answers: firstResponse.params.answers },
    {
      action: "submit",
      answers: {},
    },
  );

  await value.backend._consumeEvent(
    context(SESSION_A, "run-a2"),
    state(),
    permission("permission-a2"),
  );
  assert.equal(prompts.length, 2, "同一工具的新请求必须再次显式审核");
  assert.equal(requests.filter((request) => request.method === "run.input.respond").length, 1);

  await value.backend._consumeEvent(
    context(SESSION_A, "run-a3"),
    state(),
    permission("permission-other", "external_agent_file_write"),
  );
  assert.deepEqual(prompts[2].approvalChoices, ["once", "deny"]);
  await assert.rejects(
    value.backend.respondChatPrompt(keyA, {
      requestId: "permission-other",
      choice: "session",
    }),
    (error) => error?.code === "RUN_INPUT_RESPONSE_INVALID",
  );
  await value.backend._consumeEvent(
    context(SESSION_B, "run-b1"),
    state(),
    permission("permission-b1"),
  );
  assert.equal(prompts.length, 4, "工具变化或会话变化后必须重新审核");

  await value.backend._consumeEvent(
    context(SESSION_A, "run-malformed"),
    state(),
    permission("permission-malformed", "external_agent_run", "Allow everything"),
  );
  assert.equal(prompts.length, 5, "空字段 MCP 请求应进入手动同意，不能误作无效表单");
  assert.equal(prompts.at(-1).message, "Allow everything");
  assert.deepEqual(
    prompts.at(-1).approvalDetails,
    { serverName: "shoggoth" },
    "generic consent must not invent a tool identity",
  );
  assert.equal(requests.filter((request) => request.method === "run.input.respond").length, 1);

  await value.backend.stop();
});

test("prompt timeout expires the exact card and reports an actionable error", async () => {
  const { backend } = await readyBackend(() => {
    throw new Error("unexpected request");
  });
  const expired = [];
  const errors = [];
  backend._activeBySession.set(SESSION_A, {
    runId: "run-timeout",
    requestId: "permission-timeout",
    status: "waiting_input",
  });
  await backend._settleTerminal(
    {
      key: `agent:shoggoth-default:${SESSION_A}`,
      sessionKey: SESSION_A,
      run: run("waiting_input", { id: "run-timeout" }),
      hooks: {
        promptExpire: (value) => expired.push(value),
        error: (value) => errors.push(value),
      },
      poll: { cancelled: false },
      generation: backend._generation,
    },
    {
      text: "",
      reasoning: "",
      settled: false,
      lastStatus: "waiting_input",
    },
    run("interrupted", {
      id: "run-timeout",
      waitingRequestId: null,
      errorCode: "CODEX_PROMPT_TIMEOUT",
    }),
  );
  assert.deepEqual(expired, [{ requestId: "permission-timeout" }]);
  assert.deepEqual(errors, ["等待补充信息已超时（30 分钟）。任务已中断，请重新发送并及时完成输入"]);
  assert.equal(backend._promptByRequest.size, 0);
});

test("Service 重启导致的任务中断显示明确重试提示", async () => {
  const { backend } = await readyBackend(() => {
    throw new Error("unexpected request");
  });
  const errors = [];
  await backend._settleTerminal(
    {
      key: `agent:shoggoth-default:${SESSION_A}`,
      sessionKey: SESSION_A,
      run: run("running", { id: "run-service-restarted" }),
      hooks: { error: (value) => errors.push(value) },
      poll: { cancelled: false },
      generation: backend._generation,
    },
    {
      text: "",
      reasoning: "",
      settled: false,
      lastStatus: "running",
    },
    run("interrupted", {
      id: "run-service-restarted",
      errorCode: "SERVICE_RESTARTED",
    }),
  );
  assert.deepEqual(errors, ["Agent Service 已重启，本次任务已中断，请重试"]);
});

test("chat request failures distinguish archived inspiration and missing login without exposing raw errors", async () => {
  for (const [code, expected] of [
    [
      "INSPIRATION_ARCHIVED",
      "此会话关联的灵感已归档，请先在「灵感便签」中恢复它，或切换到普通聊天会话",
    ],
    [
      "INSPIRATION_NOT_FOUND",
      "此会话关联的灵感已删除或不存在，历史记录仍可查看；请切换到普通聊天会话继续",
    ],
    ["RUNTIME_AUTH_REQUIRED", "当前 Agent 尚未登录或登录已失效，请前往「模型」登录后重试"],
  ]) {
    let calls = 0;
    const { backend } = await readyBackend((request) => {
      assert.equal(request.method, "chat.send");
      calls += 1;
      throw Object.assign(new Error("private raw diagnostic"), { code });
    });
    const errors = [];
    await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hello", "request-error", {
      error: (message) => errors.push(message),
    });
    assert.deepEqual(errors, [expected]);
    assert.equal(calls, 1);
  }
});

test("a resend the Service confirmed it never admitted is shown as not accepted, not as an internal error", async () => {
  const { mapChatServiceError } = require("../app/agent-service/chat-service-protocol");
  const mapped = mapChatServiceError(
    Object.assign(new Error("原发送已确认未受理"), { code: "WORK_RUN_SEND_REJECTED" }),
  );
  assert.equal(mapped.code, "WORK_RUN_SEND_REJECTED");
  const { backend } = await readyBackend((request) => {
    assert.equal(request.method, "chat.send");
    throw Object.assign(new Error(mapped.message), { code: mapped.code, admissionAccepted: false });
  });
  const errors = [],
    statuses = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hello", "rejected-send", {
    error: (message, meta) => errors.push({ message, ...meta }),
    status: (value) => statuses.push(value.kind),
  });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "WORK_RUN_SEND_REJECTED");
  assert.equal(errors[0].message, "这条消息没有被受理，请重新发送");
  assert.equal(errors[0].admissionAccepted, false, "the composer can restore the message");
  assert.equal(statuses.includes("needs_verification"), false);
});

test("a busy inspiration rejects the chat send as not admitted instead of an uncertain receipt", async () => {
  const { backend } = await readyBackend((request) => {
    assert.equal(request.method, "chat.send");
    throw Object.assign(new Error("这条灵感已有未结束的执行"), {
      code: "INSPIRATION_BUSY",
      admissionAccepted: false,
    });
  });
  const errors = [];
  const statuses = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "拿铁", "busy-send", {
    error: (message, meta) => errors.push({ message, ...meta }),
    status: (value) => statuses.push(value.kind),
  });
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, "INSPIRATION_BUSY");
  assert.equal(
    errors[0].admissionAccepted,
    false,
    "the Session can restore the message instead of verifying it",
  );
  assert.equal(statuses.includes("needs_verification"), false);
});

test("public runtime failures reach both live chat and canonical history", async () => {
  const messages = require("../app/agent-service/product-context-protocol").MESSAGES;
  for (const code of [
    "PRODUCT_COMPACTION_FAILED",
    "PRODUCT_COMPACTION_AUTH_REQUIRED",
    "PRODUCT_COMPACTION_QUOTA_EXHAUSTED",
    "PRODUCT_COMPACTION_RATE_LIMITED",
    "PRODUCT_COMPACTION_CONNECTION_LOST",
    "PRODUCT_COMPACTION_UPSTREAM_UNAVAILABLE",
    "PRODUCT_COMPACTION_TIMEOUT",
    "RUNTIME_FACTS_UNKNOWN",
    "PRODUCT_COMPACTION_MODEL_UNAVAILABLE",
    "PRODUCT_COMPACTION_OUTPUT_INVALID",
    "PRODUCT_COMPACTION_OUTCOME_UNKNOWN",
    "RUNTIME_HOST_RESTARTED",
    "RUNTIME_UPSTREAM_UNAVAILABLE",
  ]) {
    const message =
      code === "RUNTIME_UPSTREAM_UNAVAILABLE"
        ? "上游模型服务不可用，请稍后重试，或选择其他可用模型"
        : code === "RUNTIME_HOST_RESTARTED"
          ? "原生 Runtime 已重启，本次任务已中断；请查看已保存的会话记录后决定是否重试，任务不会自动重发"
          : messages[code];
    const { backend } = await readyBackend((request) => {
      assert.equal(request.method, "chat.history");
      return page("messages", [
        historyItem(
          {
            id: "error-1",
            role: "system",
            timestamp: 200,
            content: [{ type: "text", text: code }],
          },
          { type: "error" },
        ),
      ]);
    });
    const errors = [];
    await backend._settleTerminal(
      {
        key: `agent:shoggoth-default:${SESSION_A}`,
        sessionKey: SESSION_A,
        run: run(),
        hooks: { error: (value) => errors.push(value) },
        poll: { cancelled: false },
        generation: backend._generation,
      },
      { text: "", reasoning: "", settled: false, lastStatus: "running" },
      run("failed", { errorCode: code }),
    );
    assert.deepEqual(errors, [message]);
    const historical = (await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`))
      .messages[0];
    assert.equal(historical.content[0].text, `错误：${message}`);
    if (code.startsWith("PRODUCT_COMPACTION_")) assert.equal(historical.errorCode, code);
  }
});

test("only the same interrupted chat turn uses a verified follow-up notice live and on reload", async () => {
  const original = "RUNTIME_TURN_INTERRUPTED",
    display = "FOLLOW_UP_CREATED_REPLY_INTERRUPTED";
  const { transcriptHistoryItem } = require("../app/agent-service/chat-service-controller");
  const item = transcriptHistoryItem({
    id: "terminal-error",
    runId: "run-1",
    kind: "error",
    occurredAt: 200,
    seq: 1,
    contextExcluded: false,
    content: { transcriptType: "terminal", status: "interrupted", errorCode: display },
  });
  item.payload.message.notice = "followUpCreated";
  const { backend } = await readyBackend((request) => {
    assert.equal(request.method, "chat.history");
    return page("messages", [item]);
  });
  const errors = [],
    key = `agent:shoggoth-default:${SESSION_A}`;
  const context = {
    key,
    sessionKey: SESSION_A,
    run: run(),
    poll: { cancelled: false },
    generation: backend._generation,
    hooks: { error: (text, meta) => errors.push({ text, code: meta.code }) },
  };
  await backend._consumeEvent(
    context,
    { settled: false },
    event(1, "terminal", { status: "interrupted", errorCode: original }),
  );
  const [saved] = (await backend.getHistory(key)).messages;
  assert.equal(saved.notice, "followUpCreated");
  assert.deepEqual(errors, [{ code: display, text: saved.content[0].text }]);
  assert.match(errors[0].text, /^跟进已创建，无需重复确认/u);
  const other = run("interrupted", { id: "run-2", errorCode: original });
  await backend._settleTerminal({ ...context, run: other }, { settled: false }, other);
  assert.equal(errors[1].code, original);
  assert.match(errors[1].text, /尚无法确认完整执行结果/u);
  for (const errorCode of ["OPENCODE_POLL_TIMEOUT", "RUNTIME_CONNECTION_LOST"]) {
    await backend._consumeEvent(
      context,
      { settled: false },
      event(1, "terminal", { status: "interrupted", errorCode }),
    );
    assert.equal(errors.at(-1).code, display);
    const otherTurn = run("interrupted", { id: "run-2", errorCode });
    await backend._settleTerminal({ ...context, run: otherTurn }, { settled: false }, otherTurn);
    assert.equal(errors.at(-1).code, errorCode);
    assert.equal(
      errors.at(-1).text,
      require("../app/agent-service/chat-error-messages.json").runtime[errorCode],
    );
  }
});

test("real failure detail is identical in live errors, history and terminal snapshot recovery", async () => {
  const code = "ANTIGRAVITY_REGION_UNSUPPORTED";
  const failure = {
    message: "User location is not supported for the API use.",
    httpStatus: 400,
    upstreamCode: "FAILED_PRECONDITION",
  };
  const { transcriptHistoryItem } = require("../app/agent-service/chat-service-controller");
  const item = transcriptHistoryItem({
    id: "terminal-error",
    runId: "run-1",
    kind: "error",
    occurredAt: 200,
    seq: 1,
    contextExcluded: false,
    content: {
      transcriptType: "terminal",
      status: "failed",
      errorCode: code,
      failure,
      resultSummary: null,
    },
  });
  const { backend } = await readyBackend((request) => {
    assert.equal(request.method, "chat.history");
    return page("messages", [item]);
  });
  const errors = [];
  const context = () => ({
    key: `agent:shoggoth-default:${SESSION_A}`,
    sessionKey: SESSION_A,
    run: run(),
    hooks: { error: (value) => errors.push(value) },
    poll: { cancelled: false },
    generation: backend._generation,
  });
  const state = () => ({ text: "", reasoning: "", settled: false, lastStatus: "running" });
  await backend._consumeEvent(
    context(),
    state(),
    event(1, "terminal", { status: "failed", errorCode: code, failure }),
  );
  await backend._settleTerminal(context(), state(), run("failed", { errorCode: code }));
  const history = await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`);
  assert.equal(errors.length, 2);
  assert.equal(errors[0], errors[1]);
  assert.match(errors[0], /上游原因：User location is not supported for the API use\./u);
  assert.match(errors[0], /HTTP 400 · FAILED_PRECONDITION/u);
  assert.ok(!errors[0].includes("检查登录"));
  assert.equal(history.messages[0].content[0].text, `错误：${errors[0]}`);
});

test("a saved error without failure detail keeps its code in history for the error-area remedy", async () => {
  const code = "CONTEXT_COMPACTION_REQUIRED";
  const { transcriptHistoryItem } = require("../app/agent-service/chat-service-controller");
  const item = transcriptHistoryItem({
    id: "terminal-error",
    runId: "run-1",
    kind: "error",
    occurredAt: 200,
    seq: 1,
    contextExcluded: false,
    content: { transcriptType: "terminal", status: "failed", errorCode: code, resultSummary: null },
  });
  assert.equal(item.payload.message.errorCode, code);
  assert.equal(item.payload.message.failure, undefined);
  const { backend } = await readyBackend((request) => {
    assert.equal(request.method, "chat.history");
    return page("messages", [item]);
  });
  const [historical] = (await backend.getHistory(`agent:shoggoth-default:${SESSION_A}`)).messages;
  assert.equal(historical.errorCode, code, "the reloaded error still offers Compact context");
  assert.match(historical.content[0].text, /^错误：对话上下文已满/u);
});

test("a saved Codex gateway outage is redacted and presented as a service failure", async () => {
  const code = "RUNTIME_MODEL_UNAVAILABLE";
  const routeToken = "a1".repeat(32);
  const failure = {
    httpStatus: 502,
    message: `unexpected status 502 Bad Gateway: Model service temporarily unavailable., url: http://127.0.0.1:12345/${routeToken}/responses`,
  };
  const legacy = historyItem(
    {
      id: "error-1",
      role: "system",
      errorCode: code,
      failure,
      content: [{ type: "text", text: code }],
    },
    { type: "error" },
  );
  const original = structuredClone(legacy);
  const { backend } = await readyBackend(() => page("messages", [legacy]));
  const errors = [];
  const key = `agent:shoggoth-default:${SESSION_A}`;
  const context = () => ({
    key,
    sessionKey: SESSION_A,
    run: run(),
    hooks: { error: (value) => errors.push(value) },
    poll: { cancelled: false },
    generation: backend._generation,
  });
  await backend._consumeEvent(
    context(),
    { text: "", settled: false },
    event(1, "terminal", { status: "failed", errorCode: code, failure }),
  );
  await backend._settleTerminal(
    context(),
    { text: "", settled: false },
    run("failed", { errorCode: code }),
  );
  const {
    messages: [message],
  } = await backend.getHistory(key);
  assert.deepEqual(errors, [errors[0], errors[0]]);
  assert.equal(message.content[0].text, `错误：${errors[0]}`);
  assert.equal(message.errorCode, "RUNTIME_UPSTREAM_UNAVAILABLE");
  assert.match(
    message.content[0].text,
    /^错误：上游模型服务不可用[^\n]*\n[\s\S]+\nHTTP 502\n错误码：RUNTIME_UPSTREAM_UNAVAILABLE$/u,
  );
  assert.doesNotMatch(
    JSON.stringify({ message, errors }),
    /127\.0\.0\.1|\/responses|账号或登录方式不支持/u,
  );
  assert.ok(!JSON.stringify({ message, errors }).includes(routeToken));
  assert.deepEqual(legacy, original);
});

test("unknown provider causes are shown without invented login advice, and canceled turns stay non-errors", async () => {
  const { backend } = await readyBackend(() => {
    throw new Error("no history needed");
  });
  const errors = [],
    finals = [];
  const context = {
    key: `agent:shoggoth-default:${SESSION_A}`,
    sessionKey: SESSION_A,
    run: run(),
    hooks: { error: (value) => errors.push(value), final: (...args) => finals.push(args) },
    poll: { cancelled: false },
    generation: backend._generation,
  };
  const failure = { message: "Project verification is required. token=secret123" };
  await backend._settleTerminal(
    context,
    { settled: false },
    run("failed", { errorCode: "ANTIGRAVITY_TURN_FAILED" }),
    { failure },
  );
  assert.match(errors[0], /Project verification is required/u);
  assert.ok(!/secret123|检查登录|未提供/u.test(errors[0]));
  await backend._settleTerminal(context, { text: "partial", settled: false }, run("canceled"), {
    failure,
  });
  assert.equal(errors.length, 1);
  assert.equal(finals[0][2].stopReason, "aborted");
});

test("Runtime 启动阶段错误显示可操作信息而不是通用失败", async () => {
  const { backend } = await readyBackend(() => {
    throw new Error("unexpected request");
  });
  const expected = new Map([
    [
      "RUNTIME_AUTH_REQUIRED",
      "当前 Agent 登录验证失败，请前往「模型」检查账号状态或重新登录后重试",
    ],
    ["RUNTIME_AUTH_STATUS_UNAVAILABLE", "暂时无法读取 Agent 登录状态，请稍后重试"],
    [
      "PI_TOOL_DESCRIPTION_TOO_LARGE",
      "Pi 无法加载 Shoggoth 工具，因为工具说明超出大小限制。本次消息未发送。请更新 Shoggoth 后重试。",
    ],
    [
      "PI_TOOL_CATALOG_TOO_LARGE",
      "Pi 无法加载 Shoggoth 工具，因为工具目录超出传输容量。本次消息未发送。",
    ],
    ["CODEX_NATIVE_AUTH_READ_FAILED", "暂时无法读取本机 Codex 登录状态，请稍后重试"],
    [
      "CODEX_RUNTIME_CLEANUP_INCOMPLETE",
      "尚未确认上一次 Codex 进程已退出。请重启 Shoggoth 后台，再重新发送消息。",
    ],
    [
      "RUNTIME_PERMISSION_REQUIRED",
      "当前权限不允许 Agent 执行所需操作，请检查会话的工作区和权限设置后重试",
    ],
    [
      "RUNTIME_WORKSPACE_UNAVAILABLE",
      "会话工作目录不存在或不可访问；请恢复该目录或使用默认工作区新建会话，本次任务未发送",
    ],
    [
      "RUNTIME_APPROVAL_UNAVAILABLE",
      "Antigravity 的非交互模式无法弹出原生工具授权，本次操作已被拒绝；请检查权限设置，调整后可在当前会话重新发送",
    ],
    [
      "RUNTIME_QUOTA_EXHAUSTED",
      "当前账号额度已用尽，本次请求已停止，不会继续排队。请等待额度恢复、补充额度或更换账号后重试",
    ],
    [
      "RUNTIME_SPENDING_LIMIT_REACHED",
      "当前账号已达到消费上限，本次请求已停止，不会继续排队。请检查服务商的消费上限设置，恢复后重试",
    ],
    [
      "RUNTIME_ACCOUNT_BLOCKED",
      "模型服务商返回账号受限（account blocked），请前往服务商检查账号状态；解除限制或更换可用账号后重试",
    ],
    ["RUNTIME_UPSTREAM_UNAVAILABLE", "上游模型服务不可用，请稍后重试，或选择其他可用模型"],
    [
      "GROK_ACP_OUTBOUND_FRAME_TOO_LARGE",
      "消息或附件超过 Grok CLI 的传输大小限制，本次消息未发送；请缩小附件或减少内容后重试",
    ],
    [
      "ANTIGRAVITY_APPROVAL_FORMAT_UNSUPPORTED",
      "暂时无法识别 Antigravity 的原生授权界面，本次操作已停止；请检查 CLI 与 Shoggoth 的版本兼容性",
    ],
    [
      "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
      "未能确认 CLI 是否已接受本次任务，已暂停自动重试以避免重复执行；请先检查原生会话的执行结果",
    ],
    [
      "RUNTIME_RECOVERY_UNAVAILABLE",
      "Service 重启后无法确认原任务的完整结果或恢复执行绑定，已停止自动恢复；请检查原生会话结果后决定是否重试",
    ],
    ["CODEX_SYSTEM_BINARY_NOT_FOUND", "未找到可执行的本机 Codex，请先安装 Codex 并检查 PATH"],
    [
      "CODEX_RUNTIME_VERSION_MISMATCH",
      "本机 Codex 版本与当前 App 不兼容，请检查 Codex 和 App 的版本",
    ],
    ["CODEX_RUNTIME_VERSION_PROBE_FAILED", "无法读取 Codex 版本，请检查本机安装与执行权限"],
    ["CODEX_SCHEMA_ERROR", "Codex 协议校验失败，请检查 CLI 与 App 的版本兼容性"],
    ["RUNTIME_TURN_FAILED", "Agent 本次任务执行失败，请查看原生会话的错误原因后决定是否重试"],
    [
      "RUNTIME_START_FAILED",
      "启动 Agent Runtime 失败，请重试；若持续失败，请检查 CLI 安装与登录状态",
    ],
    ["RUNTIME_START_RUNTIME_ACQUIRE_FAILED", "获取 Agent Runtime 失败，请重试"],
    [
      "RUNTIME_START_RUNTIME_AUTHENTICATION_FAILED",
      "暂时无法读取 Agent 登录状态，本次任务尚未发送。请稍后重试；若仍失败，请前往「模型」检查账号状态或重新登录。",
    ],
    ["RUNTIME_START_PROCESS_SPAWN_FAILED", "启动 Agent Runtime 进程失败，请重试或检查 CLI 安装"],
    [
      "RUNTIME_START_BOOTSTRAP_ROLE_FAILED",
      "启动 Shoggoth Helper 失败，请重试；若持续失败请在「设置 → 后台服务」重启后台（或从菜单栏「退出后端」后重开）",
    ],
    ["RUNTIME_START_RPC_INITIALIZE_FAILED", "初始化 Agent Runtime 通信失败，请重试"],
    [
      "RUNTIME_START_MCP_INITIALIZE_FAILED",
      "初始化 Shoggoth 工具失败，请重试；若持续失败请在「设置 → 后台服务」重启后台（或从菜单栏「退出后端」后重开）",
    ],
    ["RUNTIME_START_SESSION_START_OR_RESUME_FAILED", "创建或恢复 Agent 会话失败，请重试"],
    ["RUNTIME_START_TURN_START_FAILED", "发送本次任务失败；为避免重复执行，未自动重放"],
    ["CODEX_START_FAILED", "启动 Codex Runtime 失败，请重试"],
    ["CODEX_TURN_FAILED", "Codex 本次任务执行失败，请查看原生会话的错误原因后决定是否重试"],
    ["CODEX_START_RUNTIME_ACQUIRE_FAILED", "获取 Agent Runtime 失败，请重试"],
    ["CODEX_START_PROCESS_SPAWN_FAILED", "启动 Codex 进程失败，请重试或检查安装完整性"],
    [
      "CODEX_START_BOOTSTRAP_ROLE_FAILED",
      "启动 Shoggoth Helper 失败，请重试；若持续失败请在「设置 → 后台服务」重启后台（或从菜单栏「退出后端」后重开）",
    ],
    ["CODEX_START_RPC_INITIALIZE_FAILED", "初始化 Codex 通信失败，请重试"],
    [
      "CODEX_START_MCP_INITIALIZE_FAILED",
      "初始化 Shoggoth 工具失败，请重试；若持续失败请在「设置 → 后台服务」重启后台（或从菜单栏「退出后端」后重开）",
    ],
    ["CODEX_START_SESSION_START_OR_RESUME_FAILED", "创建或恢复 Agent 会话失败，请重试"],
    ["CODEX_START_TURN_START_FAILED", "发送本次任务失败；为避免重复执行，未自动重放"],
  ]);
  for (const [errorCode, message] of expected) {
    const errors = [];
    const failure =
      errorCode === "PI_TOOL_DESCRIPTION_TOO_LARGE"
        ? {
            message: "工具 memory_save 的说明为 16386 字节，上限为 16384 字节。Pi 启动退出码为 1。",
          }
        : errorCode === "PI_TOOL_CATALOG_TOO_LARGE"
          ? { message: "Shoggoth 工具目录响应超过 262144 字节的传输上限。Pi 启动退出码为 1。" }
          : null;
    await backend._settleTerminal(
      {
        key: `agent:shoggoth-default:${SESSION_A}`,
        sessionKey: SESSION_A,
        run: run("starting", { id: `run-${errorCode}` }),
        hooks: { error: (value) => errors.push(value) },
        poll: { cancelled: false },
        generation: backend._generation,
      },
      {
        text: "",
        reasoning: "",
        settled: false,
        lastStatus: "starting",
      },
      run("failed", { id: `run-${errorCode}`, errorCode }),
      failure ? { failure } : undefined,
    );
    assert.deepEqual(
      errors,
      [failure ? `${message}\n启动详情：${failure.message}\n错误码：${errorCode}` : message],
      errorCode,
    );
  }
});

test("CURSOR_GAP and nonterminal STREAM_RESET restore waiting interaction state from snapshots", async () => {
  for (const kind of ["approval", "input"]) {
    let subscribeCalls = 0;
    const controller = new AbortController();
    const requests = [];
    const { backend } = await readyBackend((request) => {
      requests.push(request);
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: run() };
      if (request.method === "run.subscribe") {
        subscribeCalls += 1;
        if (kind === "input" && subscribeCalls === 1) return subscription([]);
        const recoveryCall = kind === "approval" ? 2 : 3;
        if (subscribeCalls === recoveryCall) {
          return subscription(
            [
              kind === "approval"
                ? event(1, "approval", {
                    requestId: "snapshot-request",
                    kind: "command",
                    reason: "Approve recovery",
                  })
                : event(1, "prompt", {
                    requestId: "snapshot-request",
                    kind: "mcp_elicitation",
                    message: "Recover answer",
                    requestedSchema: {
                      type: "object",
                      properties: { answer: { type: "string", title: "Answer" } },
                      required: ["answer"],
                    },
                  }),
            ],
            { nextCursor: 1, latestSeq: 1 },
          );
        }
        const waiting = run(kind === "approval" ? "waiting_approval" : "waiting_input", {
          waitingRequestId: "snapshot-request",
          eventSeq: 3,
        });
        return kind === "approval" ? cursorGapSnapshot(waiting) : nonterminalStreamReset(waiting);
      }
      if (request.method === "run.approval.respond")
        return {
          requestId: "snapshot-request",
          state: "responded",
          run: run("running", { eventSeq: 4 }),
        };
      if (request.method === "run.input.respond")
        return {
          requestId: "snapshot-request",
          state: "responded",
          run: run("running", { eventSeq: 4 }),
        };
      throw new Error(`unexpected ${request.method}`);
    });
    const prompts = [];
    await backend.sendMessage(
      `agent:shoggoth-default:${SESSION_A}`,
      "hi",
      null,
      {
        prompt: (value) => {
          prompts.push(value);
          controller.abort();
        },
      },
      { signal: controller.signal },
    );
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0].requestId, "snapshot-request");
    if (kind === "approval") {
      await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_A}`, {
        requestId: "snapshot-request",
        choice: "once",
      });
    } else {
      await backend.respondChatPrompt(`agent:shoggoth-default:${SESSION_A}`, {
        requestId: "snapshot-request",
        action: "submit",
        answers: { answer: "yes" },
      });
    }
    assert.equal(
      requests.some(
        (request) => request.method === `run.${kind === "approval" ? "approval" : "input"}.respond`,
      ),
      true,
    );
  }
});

test("a transport failure leaves the accepted run to verify, and stop clears active/prompt runtime maps", async () => {
  const seen = [];
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: run() };
      if (request.method === "run.subscribe")
        throw Object.assign(new Error("offline"), { code: "SERVICE_DISCONNECTED" });
      if (request.method === "run.get")
        throw Object.assign(new Error("still offline"), { code: "SERVICE_DISCONNECTED" });
      throw new Error(`unexpected ${request.method}`);
    },
    { maxPollErrors: 1 },
  );
  const statuses = [];
  await backend.sendMessage(`agent:shoggoth-default:${SESSION_A}`, "hi", null, {
    error: (value) => seen.push(value),
    status: (value) => statuses.push(value.kind),
  });
  assert.deepEqual(seen, []);
  assert.equal(statuses.at(-1), "needs_verification");

  backend._activeBySession.set(SESSION_A, { runId: "run-1", status: "running" });
  backend._promptByRequest.set("request-1", { sessionKey: SESSION_A, runId: "run-1" });
  await backend.stop();
  assert.equal(backend._activeBySession.size, 0);
  assert.equal(backend._promptByRequest.size, 0);
});

test("all session operations fail closed when gateway agent and Service session ownership differ", async () => {
  const p2 = profile({ id: "profile-2", agentId: "shoggoth-two", name: "Two" });
  const calls = [];
  const { backend } = fakeBackend((request) => {
    calls.push(request.method);
    if (request.method === "profile.list") return page("profiles", [profile(), p2]);
    if (request.method === "chat.session.list")
      return page(
        "sessions",
        request.params.profileId === p2.id
          ? [session(SESSION_B, { profileId: p2.id })]
          : [session()],
      );
    throw new Error("session operation must not reach Service");
  });
  await backend.start();
  const mismatched = `agent:shoggoth-default:${SESSION_B}`;
  const before = calls.length;
  for (const operation of [
    () => backend.getHistory(mismatched),
    () => backend.sendMessage(mismatched, "hi", null, {}),
    () => backend.renameSession(mismatched, "x"),
    () => backend.deleteSession(mismatched),
    () => backend.abortChat(mismatched),
    () => backend.steerChat(mismatched, "x"),
    () =>
      backend.respondChatPrompt(mismatched, { kind: "approval", requestId: "r", choice: "once" }),
  ])
    await assert.rejects(operation, /Shoggoth/);
  assert.equal(calls.length, before);
});

test("a steering request for a finished run cannot be redirected into its successor", async () => {
  const active = run("running");
  const steered = [];
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.list") return page("runs", [active]);
    if (request.method === "chat.steer") {
      steered.push(request.params.runId);
      return { accepted: true, runId: active.id, turnId: active.runtimeTurnRef.turnId };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const key = `agent:shoggoth-default:${SESSION_A}`;
  await assert.rejects(backend.steerChat(key, "older turn", "finished-run"), {
    code: "WORK_RUN_CONTROL_MISMATCH",
  });
  await backend.steerChat(key, "current turn", active.id);
  assert.deepEqual(steered, [active.id]);
});

test("watchSession reconnects to an active run and local cancellation never aborts it", async () => {
  const methods = [];
  const controller = new AbortController();
  const active = run("waiting_approval", { waitingRequestId: "watch-request", eventSeq: 3 });
  const { backend } = await readyBackend((request) => {
    methods.push(request.method);
    if (request.method === "run.list") return page("runs", [active]);
    if (request.method === "run.subscribe") return cursorGapSnapshot(active);
    throw new Error(`unexpected ${request.method}`);
  });
  const prompts = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    {
      prompt: (value) => {
        prompts.push(value);
        controller.abort();
      },
    },
    { signal: controller.signal },
  );
  assert.equal(prompts[0].requestId, "watch-request");
  assert.equal(methods.includes("chat.abort"), false);
});

test("opening a waiting inspiration session replays its pending request as a chat prompt card", async () => {
  const controller = new AbortController();
  const ideaId = "11111111-2222-4333-8444-555555555555";
  const waiting = run("waiting_input", {
    source: "inspiration",
    sourceId: ideaId,
    waitingRequestId: "idea-request",
    eventSeq: 3,
  });
  const methods = [];
  const { backend } = await readyBackend(
    (request) => {
      methods.push(request.method);
      if (request.method === "run.list") return page("runs", [waiting]);
      if (request.method === "run.subscribe") return cursorGapSnapshot(waiting);
      throw new Error(`unexpected ${request.method}`);
    },
    { sessions: [session(SESSION_A, { inspirationId: ideaId, inspirationTitle: "咖啡记录工具" })] },
  );
  const prompts = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    {
      prompt: (value) => {
        prompts.push(value);
        controller.abort();
      },
    },
    { signal: controller.signal },
  );
  assert.equal(prompts[0]?.requestId, "idea-request");
  assert.equal(prompts[0].fields.length, 1, "the input request keeps its form field");
  assert.equal(methods.includes("chat.abort"), false);
});

test("a new watcher replays an already-cached prompt card from an authoritative gap", async () => {
  let subscriptions = 0;
  const firstController = new AbortController();
  const secondController = new AbortController();
  const waiting = run("waiting_approval", { waitingRequestId: "replay-request", eventSeq: 3 });
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.list") return page("runs", [waiting]);
    if (request.method === "run.subscribe") {
      subscriptions += 1;
      if (subscriptions === 1)
        return subscription(
          [
            event(1, "approval", {
              requestId: "replay-request",
              kind: "command",
              command: "pwd",
              reason: "Need permission",
            }),
          ],
          { nextCursor: 1, latestSeq: 1 },
        );
      return cursorGapSnapshot(waiting);
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const firstPrompts = [];
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      prompt: (value) => {
        firstPrompts.push(value);
        firstController.abort();
      },
    },
    { signal: firstController.signal },
  );
  assert.equal(firstPrompts.length, 1);
  assert.equal(backend._promptByRequest.size, 1);

  const replayed = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    {
      prompt: (value) => {
        replayed.push(value);
        secondController.abort();
      },
    },
    { signal: secondController.signal },
  );
  assert.equal(replayed.length, 1);
  assert.equal(replayed[0].requestId, "replay-request");
  assert.equal(replayed[0].message, "Need permission");
  assert.equal(backend._promptByRequest.size, 1, "replay must not duplicate prompt cache");
});

test("watchSession emits immediate inFlight status even when the active stream is empty", async () => {
  const controller = new AbortController();
  let subscriptions = 0;
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "run.list") return page("runs", [run("running")]);
      if (request.method === "run.subscribe") {
        subscriptions += 1;
        return subscription([]);
      }
      throw new Error(`unexpected ${request.method}`);
    },
    {
      delay: async () => {
        controller.abort();
      },
    },
  );
  const statuses = [];
  await backend.watchSession(
    `agent:shoggoth-default:${SESSION_A}`,
    {
      status: (value) => statuses.push(value),
    },
    { signal: controller.signal },
  );
  assert.deepEqual(statuses, [
    { kind: "running", text: "running", nativeRunId: "run-1", steer: true },
  ]);
  assert.equal(subscriptions, 1);
});

test("a running CURSOR_GAP snapshot restores inFlight status for send observers", async () => {
  const controller = new AbortController();
  const { backend } = await readyBackend(
    (request) => {
      if (request.method === "chat.send")
        return { disposition: "started", reason: null, run: run("running") };
      if (request.method === "run.subscribe")
        return cursorGapSnapshot(run("running", { eventSeq: 3 }));
      throw new Error(`unexpected ${request.method}`);
    },
    {
      delay: async () => {
        controller.abort();
      },
    },
  );
  const statuses = [];
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      status: (value) => statuses.push(value),
    },
    { signal: controller.signal },
  );
  assert.deepEqual(statuses, [
    { kind: "starting", text: "starting", stage: "preparing" },
    { kind: "running", text: "running", nativeRunId: "run-1", steer: true },
  ]);
});

test("watchSession treats queued as controllable and keeps polling until its terminal event", async () => {
  const queued = run("queued", { resultSummary: null, eventSeq: 1 });
  let subscriptions = 0;
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.list") return page("runs", [queued]);
    if (request.method === "run.subscribe") {
      subscriptions += 1;
      if (subscriptions === 1) return subscription([]);
      return subscription(
        [
          event(1, "text.delta", { delta: "queued finished" }),
          event(2, "terminal", {
            status: "completed",
            resultSummary: "queued finished",
            errorCode: null,
          }),
        ],
        { nextCursor: 2, latestSeq: 2 },
      );
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const finals = [];
  const statuses = [];
  await backend.watchSession(`agent:shoggoth-default:${SESSION_A}`, {
    final: (text) => finals.push(text),
    status: (value) => statuses.push(value),
  });
  assert.equal(subscriptions, 2);
  assert.deepEqual(statuses, [{ kind: "queued", text: "queued", nativeRunId: "run-1" }]);
  assert.deepEqual(finals, ["queued finished"]);
});

test("reopening a waiting session reads its current approval before a long historical event stream", async () => {
  for (const collide of [false, true]) {
    const controller = new AbortController();
    const active = run("waiting_approval", { waitingRequestId: "current-request", eventSeq: 300 });
    const subscriptions = [];
    const { backend } = await readyBackend((request) => {
      if (request.method === "run.list") return page("runs", [active]);
      if (request.method === "run.subscribe") {
        subscriptions.push(request.params.streamId);
        if (request.params.streamId === null || (collide && subscriptions.length === 1)) {
          const streamId = request.params.streamId || STREAM_A;
          return {
            ...subscription(
              [
                {
                  ...event(1, "approval", {
                    requestId: "old-request",
                    kind: "command",
                    command: "old command",
                  }),
                  streamId,
                },
              ],
              { hasMore: true, latestSeq: 300 },
            ),
            streamId,
          };
        }
        return federationInteractionReset(
          request,
          active,
          {
            requestId: "current-request",
            kind: "command",
            command: "current command",
          },
          collide ? subscriptions[0] : STREAM_A,
        );
      }
      assert.fail(`Reopening must not invoke ${request.method}`);
    });
    const prompts = [];
    const errors = [];
    await backend.watchSession(
      `agent:shoggoth-default:${SESSION_A}`,
      {
        prompt: (value) => {
          prompts.push(value);
          controller.abort();
        },
        error: (message) => errors.push(message),
      },
      { signal: controller.signal },
    );
    assert.deepEqual(errors, [], JSON.stringify(subscriptions));
    assert.deepEqual(
      prompts.map((value) => value.requestId),
      ["current-request"],
    );
    assert.equal(subscriptions.length, collide ? 2 : 1);
  }
});

test("reopening does not revive an active run cached before the Service stopped", async () => {
  let subscriptions = 0;
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.list") return page("runs", []);
    if (request.method === "run.subscribe") subscriptions++;
    assert.fail(`Unexpected ${request.method}`);
  });
  backend._activeBySession.set(SESSION_A, {
    runId: "run-1",
    status: "waiting_approval",
    run: run("waiting_approval", { waitingRequestId: "old-request" }),
  });
  await backend.watchSession(`agent:shoggoth-default:${SESSION_A}`, {
    prompt: () => assert.fail("An expired approval must not return"),
    error: () => assert.fail("A historical terminal belongs to history"),
  });
  assert.equal(subscriptions, 0);
  assert.equal(backend._activeBySession.has(SESSION_A), false);
});

test("abortChat finds a queued run and sends its exact id to chat.abort", async () => {
  const queued = run("queued", { id: "run-queued", idempotencyKey: "idem-queued" });
  const aborts = [];
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.list") return page("runs", [queued]);
    if (request.method === "chat.abort") {
      aborts.push(structuredClone(request.params));
      return {
        run: run("canceled", {
          id: "run-queued",
          idempotencyKey: "idem-queued",
          runtimeSessionRef: null,
          runtimeTurnRef: null,
          startedAt: null,
        }),
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  assert.deepEqual(await backend.abortChat(`agent:shoggoth-default:${SESSION_A}`), {
    stateAuthority: "native-service",
    status: "terminal",
    runId: queued.id,
    runStatus: "canceled",
  });
  assert.equal(aborts.length, 1);
  assert.equal(aborts[0].runId, "run-queued");
  assert.equal(aborts[0].sessionKey, SESSION_A);
});

test("native Stop resolves the original receipt after reload and observes projection without a second stop", async () => {
  let receipt,
    projected = false,
    missing = false,
    cancellations = 0;
  const { backend, calls } = await readyBackend((request) => {
    if (request.method === "chat.operation.get") {
      assert.equal(request.params.sessionKey, SESSION_A);
      assert.equal(request.params.includeAcceptance, true);
      receipt ||= {
        version: 1,
        operationId: request.params.operationId,
        sessionKey: SESSION_A,
        runId: "run-original",
        acceptedAt: 123,
      };
      if (missing || request.params.operationId !== receipt.operationId)
        return { status: "unresolved", run: null };
      return projected
        ? {
            status: "found",
            run: run("canceled", {
              id: receipt.runId,
              idempotencyKey: `shoggoth:chat-send:${receipt.operationId}`,
            }),
          }
        : { status: "accepted", run: null, receipt };
    }
    if (request.method === "chat.send.cancel") {
      cancellations += 1;
      assert.deepEqual(request.params, { operationId: receipt.operationId, sessionKey: SESSION_A });
      return receipt;
    }
    if (request.method === "run.get")
      return { run: run("completed", { id: "run-already-finished" }) };
    assert.fail(`unexpected ${request.method}`);
  });
  backend._chatAcceptanceV1 = true;
  const key = `agent:shoggoth-default:${SESSION_A}`,
    idempotencyKey = "original-client-operation";
  assert.deepEqual(await backend.abortChat(key, undefined, { idempotencyKey }), {
    stateAuthority: "native-service",
    status: "verification",
    runId: "run-original",
  });
  missing = true;
  assert.deepEqual(await backend.abortChat(key, undefined, { idempotencyKey, observeOnly: true }), {
    stateAuthority: "native-service",
    status: "verification",
    runId: null,
  });
  missing = false;
  projected = true;
  assert.deepEqual(await backend.abortChat(key, undefined, { idempotencyKey, observeOnly: true }), {
    stateAuthority: "native-service",
    status: "terminal",
    runId: "run-original",
    runStatus: "canceled",
  });
  assert.deepEqual(await backend.abortChat(key, "run-already-finished", { observeOnly: true }), {
    stateAuthority: "native-service",
    status: "terminal",
    runId: "run-already-finished",
    runStatus: "completed",
  });
  assert.equal(cancellations, 1);
  assert.equal(
    calls.some(({ request }) =>
      ["chat.send", "chat.send.accept", "chat.abort", "run.list"].includes(request.method),
    ),
    false,
  );
});

test("an unconfirmed active native Stop retains the original run and approval observation", async () => {
  const waiting = run("waiting_approval", { waitingRequestId: "waiting-approval" });
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.get") return { run: waiting };
    if (request.method === "chat.abort")
      throw Object.assign(new Error("Lost Stop response"), { code: "REQUEST_TIMEOUT" });
    assert.fail(`unexpected ${request.method}`);
  });
  backend._activeBySession.set(SESSION_A, {
    runId: waiting.id,
    run: waiting,
    status: waiting.status,
  });
  backend._promptByRequest.set(waiting.waitingRequestId, {
    runId: waiting.id,
    sessionKey: SESSION_A,
  });
  const key = `agent:shoggoth-default:${SESSION_A}`;
  await assert.rejects(backend.abortChat(key, waiting.id), { code: "REQUEST_TIMEOUT" });
  assert.equal(backend._activeBySession.get(SESSION_A).runId, waiting.id);
  assert.equal(backend._promptByRequest.get(waiting.waitingRequestId).runId, waiting.id);
});

test("targeted abort cancels the queued UI Run and preserves the producer's observer and prompt", async () => {
  const queued = run("queued", { id: "run-ui-queued", idempotencyKey: "idem-ui-queued" });
  const aborts = [];
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.get") {
      assert.equal(request.params.runId, queued.id);
      return { run: queued };
    }
    if (request.method === "chat.abort") {
      aborts.push(structuredClone(request.params));
      return { run: { ...queued, status: "canceled", finishedAt: 200 } };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const producer = { runId: "run-1", status: "running", run: run() };
  const prompt = { sessionKey: SESSION_A, runId: "run-1" };
  backend._activeBySession.set(SESSION_A, producer);
  backend._promptByRequest.set("producer-prompt", prompt);
  await backend.abortChat(`agent:shoggoth-default:${SESSION_A}`, queued.id);
  assert.equal(aborts.length, 1);
  assert.equal(aborts[0].runId, queued.id);
  assert.equal(aborts[0].sessionKey, SESSION_A);
  assert.deepEqual(backend._activeBySession.get(SESSION_A), producer);
  assert.deepEqual(backend._promptByRequest.get("producer-prompt"), prompt);
});

test("a stale, foreign or invalid targeted abort never falls back to the active generation", async () => {
  let current = run("completed", { id: "run-old" });
  const aborts = [];
  const { backend } = await readyBackend((request) => {
    if (request.method === "run.get") return { run: current };
    if (request.method === "chat.abort") {
      aborts.push(request.params);
      return {};
    }
    throw new Error(`unexpected ${request.method}`);
  });
  const producer = { runId: "run-1", status: "running", run: run() };
  backend._activeBySession.set(SESSION_A, producer);
  const key = `agent:shoggoth-default:${SESSION_A}`;
  await backend.abortChat(key, "run-old");
  current = run("queued", { id: "run-foreign", sourceId: SESSION_B });
  await assert.rejects(backend.abortChat(key, current.id), { code: "WORK_RUN_CONTROL_MISMATCH" });
  current = run("queued", { id: "run-other" });
  await assert.rejects(backend.abortChat(key, "run-expected"), {
    code: "WORK_RUN_CONTROL_MISMATCH",
  });
  for (const invalid of [null, "", 7, {}]) {
    await assert.rejects(backend.abortChat(key, invalid), { code: "WORK_RUN_CONTROL_MISMATCH" });
  }
  assert.deepEqual(aborts, []);
  assert.deepEqual(backend._activeBySession.get(SESSION_A), producer);
});

test("sendMessage evicts _acceptedChatOperations in finally when confirmation returns null or throws", async () => {
  let seenDuringConfirm = false;
  let throwOnRead = false;
  const { backend } = await readyBackend((request) => {
    if (request.method === "chat.send.accept") {
      return {
        version: 1,
        operationId: request.params.operationId,
        sessionKey: SESSION_A,
        runId: "run-unconfirmed",
        acceptedAt: 100,
      };
    }
    if (request.method === "chat.operation.get") {
      seenDuringConfirm = backend._acceptedChatOperations.has(SESSION_A);
      if (throwOnRead) throw Object.assign(new Error("boom"), { code: "INTERNAL_ERROR" });
      return { status: "unresolved", run: null };
    }
    if (request.method === "memory.active.status") return { status: "idle" };
    throw new Error(`unexpected ${request.method}`);
  });
  backend._chatAcceptanceV1 = true;
  backend.maxPollErrors = 1;
  const key = `agent:shoggoth-default:${SESSION_A}`;
  const statuses = [];
  await backend.sendMessage(key, "first", "op-null", { status: (s) => statuses.push(s) });
  assert.equal(seenDuringConfirm, true);
  assert.equal(backend._acceptedChatOperations.has(SESSION_A), false);
  assert.ok(statuses.some((s) => s?.kind === "needs_verification"));

  seenDuringConfirm = false;
  throwOnRead = true;
  await backend.sendMessage(key, "second", "op-throw", { status: (s) => statuses.push(s) });
  assert.equal(seenDuringConfirm, true);
  assert.equal(backend._acceptedChatOperations.has(SESSION_A), false);
});

test("_clearSessionRuntime evicts matching or unconditional _acceptedChatOperations entries", () => {
  const backend = new ShoggothBackend({});
  const receipt = {
    version: 1,
    operationId: "op-1",
    sessionKey: SESSION_A,
    runId: "run-1",
    acceptedAt: 100,
  };
  backend._acceptedChatOperations.set(SESSION_A, receipt);
  backend._clearSessionRuntime(SESSION_A, "run-other");
  assert.equal(backend._acceptedChatOperations.get(SESSION_A), receipt);
  backend._clearSessionRuntime(SESSION_A, "run-1");
  assert.equal(backend._acceptedChatOperations.has(SESSION_A), false);
  backend._acceptedChatOperations.set(SESSION_A, receipt);
  backend._clearSessionRuntime(SESSION_A);
  assert.equal(backend._acceptedChatOperations.has(SESSION_A), false);
});

test("bare abortChat validates cached receipt, evicts stale entries, and falls back to _findActiveRun", async () => {
  const staleReceipt = {
    version: 1,
    operationId: "op-stale",
    sessionKey: SESSION_A,
    runId: "run-stale",
    acceptedAt: 100,
  };
  const currentRun = run("running", {
    id: "run-current",
    idempotencyKey: "shoggoth:chat-send:op-current",
  });
  let operationGetResponse = {
    status: "found",
    run: run("completed", {
      id: "run-stale",
      idempotencyKey: `shoggoth:chat-send:${staleReceipt.operationId}`,
    }),
  };
  const methods = [];
  const aborts = [];
  const { backend } = await readyBackend((request) => {
    methods.push(request.method);
    if (request.method === "chat.operation.get") {
      assert.equal(request.params.operationId, staleReceipt.operationId);
      return operationGetResponse;
    }
    if (request.method === "run.list") return page("runs", [currentRun]);
    if (request.method === "chat.abort") {
      aborts.push(structuredClone(request.params));
      return {
        run: run("canceled", { id: currentRun.id, idempotencyKey: currentRun.idempotencyKey }),
      };
    }
    throw new Error(`unexpected ${request.method}`);
  });
  backend._chatAcceptanceV1 = true;
  const key = `agent:shoggoth-default:${SESSION_A}`;

  // Case 1: cached receipt already completed -> evict and abort current active run
  backend._acceptedChatOperations.set(SESSION_A, staleReceipt);
  assert.deepEqual(await backend.abortChat(key), {
    stateAuthority: "native-service",
    status: "terminal",
    runId: currentRun.id,
    runStatus: "canceled",
  });
  assert.equal(backend._acceptedChatOperations.has(SESSION_A), false);
  assert.equal(aborts.length, 1);
  assert.equal(aborts[0].runId, currentRun.id);
  assert.equal(methods.includes("chat.send.cancel"), false);

  // Case 2: cached receipt is unresolved -> evict and abort current active run
  operationGetResponse = { status: "unresolved", run: null };
  backend._acceptedChatOperations.set(SESSION_A, staleReceipt);
  assert.deepEqual(await backend.abortChat(key), {
    stateAuthority: "native-service",
    status: "terminal",
    runId: currentRun.id,
    runStatus: "canceled",
  });
  assert.equal(backend._acceptedChatOperations.has(SESSION_A), false);
  assert.equal(aborts.length, 2);
  assert.equal(aborts[1].runId, currentRun.id);
  assert.equal(methods.includes("chat.send.cancel"), false);
});

test("abort is best-effort, while local cancellation and stop never call chat.abort", async () => {
  const methods = [];
  let release;
  let markSubscribed;
  const wait = new Promise((resolve) => {
    release = resolve;
  });
  const subscribed = new Promise((resolve) => {
    markSubscribed = resolve;
  });
  const { backend } = await readyBackend(async (request) => {
    methods.push(request.method);
    if (request.method === "chat.send") return { disposition: "started", reason: null, run: run() };
    if (request.method === "run.subscribe") {
      markSubscribed();
      await wait;
      return subscription([], { latestSeq: 0 });
    }
    if (request.method === "chat.abort") return { run: run("canceled") };
    if (request.method === "run.list") return page("runs", []);
    throw new Error(`unexpected ${request.method}`);
  });
  const controller = new AbortController();
  const seen = { final: [], error: [] };
  const pending = backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    {
      final: (...args) => seen.final.push(args),
      error: (value) => seen.error.push(value),
    },
    { signal: controller.signal },
  );
  await subscribed;
  controller.abort();
  release();
  await pending;
  assert.deepEqual(seen, { final: [], error: [] });
  assert.equal(methods.includes("chat.abort"), false);
  await backend.abortChat(`agent:shoggoth-default:${SESSION_A}`);
  assert.equal(methods.includes("chat.abort"), true);
  await backend.stop();
});

test("malformed attachments cannot reach chat.send", async () => {
  const { backend, calls } = await readyBackend(() => {
    throw new Error("must not call");
  });
  const before = calls.length;
  const errors = [];
  await backend.sendMessage(
    `agent:shoggoth-default:${SESSION_A}`,
    "hi",
    null,
    { error: (message) => errors.push(message) },
    { attachments: [{ type: "image" }] },
  );
  assert.match(errors[0], /附件无效/);
  assert.equal(calls.length, before);
  await backend.stop();
});

test("storage recovery metadata survives Backend sanitization without copying private fields", async () => {
  let failing = false;
  const f = await readyBackend(
    () => {
      throw new Error("must not send");
    },
    {
      serviceStatus: () => {
        if (!failing) return readyStatus(true);
        throw Object.assign(Error("private storage path"), {
          code: "SERVICE_RECOVERY_REQUIRED",
          systemIssue: "STORAGE_FULL",
          privatePath: "private",
        });
      },
    },
  );
  try {
    failing = true;
    await assert.rejects(f.backend._call("service.status", {}), (error) => {
      assert.equal(error.code, "SERVICE_RECOVERY_REQUIRED");
      assert.equal(error.systemIssue, "STORAGE_FULL");
      assert.equal(error.privatePath, undefined);
      assert.equal(error.message.includes("private"), false);
      assert.equal(error.admissionAccepted, undefined);
      return true;
    });
  } finally {
    failing = false;
    await f.backend.stop();
  }
});

test("confirmed storage recovery survives transient status failure and clears only on fresh healthy proof", async () => {
  let mode = "healthy";
  const f = await readyBackend(
    () => {
      throw new Error("no task must be sent");
    },
    {
      serviceStatus: () => {
        if (mode === "healthy") return readyStatus(true);
        throw Object.assign(new Error("private path must not be projected"), {
          code: mode === "recovery" ? "SERVICE_RECOVERY_REQUIRED" : "REQUEST_TIMEOUT",
        });
      },
    },
  );
  try {
    const generation = f.backend._generation;
    f.backend._promptByRequest.set("accepted-fixture-operation", "retained fixture input");
    mode = "recovery";
    const failed = await f.backend.getStatus();
    assert.equal(failed.connected, false);
    assert.equal(failed.info.recoveryCode, "SERVICE_RECOVERY_REQUIRED");
    assert.ok(!JSON.stringify(failed).includes("private path"));
    mode = "timeout";
    assert.equal((await f.backend.getStatus()).info.recoveryCode, "SERVICE_RECOVERY_REQUIRED");
    assert.equal(f.backend._generation, generation);
    assert.equal(
      f.backend._promptByRequest.get("accepted-fixture-operation"),
      "retained fixture input",
    );
    assert.equal(f.backend.getAgents().length, 1);
    mode = "healthy";
    const recovered = await f.backend.getStatus();
    assert.equal(recovered.connected, true);
    assert.equal(recovered.info.recoveryCode, undefined);
    mode = "timeout";
    assert.equal((await f.backend.getStatus()).info.recoveryCode, undefined);
    assert.equal(f.calls.filter((item) => item.request.method === "chat.send").length, 0);
  } finally {
    await f.backend.stop();
  }
});

test("cold readiness reports only the confirmed storage code without retrying a permanently poisoned sample", async () => {
  const f = fakeBackend(
    () => {
      throw new Error("no discovery must begin");
    },
    {
      readinessMaxAttempts: 3,
      serviceStatus: () => {
        throw Object.assign(new Error("private storage error"), {
          code: "SERVICE_RECOVERY_REQUIRED",
        });
      },
    },
  );
  try {
    assert.equal(await f.backend.start(), false);
    const status = f.backend._statusResult();
    assert.equal(status.info.recoveryCode, "SERVICE_RECOVERY_REQUIRED");
    assert.equal(status.connected, false);
    assert.equal(f.calls.filter((item) => item.request.method === "service.status").length, 1);
    assert.ok(!JSON.stringify(status).includes("private storage"));
  } finally {
    await f.backend.stop();
  }
});
