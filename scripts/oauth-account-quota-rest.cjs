"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { CodexRuntimeHost } = require("../app/agent-service/codex-runtime-host");
const { CodexSchemaContract } = require("../app/agent-service/codex-schema-contract");
const { AntigravityRuntimeAdapter } = require("../app/agent-service/antigravity-runtime-adapter");
const { runtimeHandleV1 } = require("../app/agent-service/runtime-handle-v1");
const {
  NATIVE_CODEX_RUNTIME_ACCOUNT_ID: NATIVE,
  SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID: MANAGED,
  NATIVE_ANTIGRAVITY_RUNTIME_ACCOUNT_ID: ANTIGRAVITY,
} = require("../app/agent-service/runtime-account");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { OpenClawBackend } = require("../app/core/openclaw-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { startStaticServer } = require("../app/static-server");

function fixtureCodex(schemaContract, accountId, percent, resetsAt) {
  const calls = [];
  const account = {
    type: "chatgpt",
    planType: "plus",
    email: `${accountId.split("-")[0]}@example.test`,
  };
  const limits = {
    limitId: "codex",
    primary: { usedPercent: percent, windowDurationMins: 300, resetsAt },
  };
  const state = {
    account,
    workspaceId: accountId,
    quota: {
      accountId,
      rateLimits: limits,
      rateLimitResetCredits: { availableCount: 2, credits: null },
      rateLimitsByLimitId: {
        codex: { ...limits, secondary: { usedPercent: 110, windowDurationMins: 10_080, resetsAt } },
        "codex-extra": { limitName: "Extra models", primary: { usedPercent: 0 } },
      },
    },
  };
  const host = Object.assign(Object.create(CodexRuntimeHost.prototype), {
    schemaContract,
    nativeAccountId: accountId,
    state: "ready",
    accountRevision: 0,
    registeredSecrets: [],
    calls,
    _markFatal: async () => {
      assert.fail("an optional usage response cannot stop the runtime");
    },
    rpc: {
      async request(method, params) {
        calls.push(method);
        if (method === "account/read") {
          assert.deepEqual(params, { refreshToken: false });
          return {
            account: state.account,
            requiresOpenaiAuth: true,
            ...(state.account.type === "chatgpt"
              ? {
                  workspaceRouting: {
                    chatgptAccountId: state.workspaceId,
                    backendOrigin: "https://example.test",
                    accountRoutingOverride: "NO_CONSTRAINT",
                  },
                }
              : {}),
          };
        }
        assert.equal(method, "account/rateLimits/read");
        assert.equal(params, undefined);
        return state.read ? state.read() : state.quota;
      },
    },
  });
  return { host, state, limits };
}

function fixtureOpenClaw(resetAt) {
  const backend = new OpenClawBackend();
  const calls = [];
  const state = { owner: "oauth:selected", oldGateway: false };
  backend._configSnapshot = async () => ({
    parsed: { agents: { entries: { main: {}, other: {} } } },
  });
  backend._providerCatalogSnapshot = () => ({
    providers: { openai: { label: "OpenAI", oauth: ["login"] } },
  });
  backend._isLocalGateway = () => false;
  backend.request = async (method, params) => {
    assert.equal(method, "models.authStatus");
    calls.push(params);
    if (state.oldGateway && params.refreshUsage) throw new Error("Unexpected refreshUsage");
    return {
      providers: [
        {
          provider: "openai",
          profiles: ["oauth:selected", "oauth:other"].map((profileId) => ({
            profileId,
            status: "ok",
            type: "oauth",
            source: "saved",
            email: `${params.agentId}-${profileId.split(":").at(-1)}@example.test`,
          })),
          ...(params.refreshUsage && {
            usage: {
              // The second agent has a local credential with the same profile id.
              authProfileId: params.agentId === "main" ? state.owner : "oauth:selected",
              windows: [{ label: "5h", usedPercent: params.agentId === "main" ? 25 : 82, resetAt }],
            },
          }),
        },
      ],
    };
  };
  return { backend, calls, state };
}

async function run() {
  const fixture = await openHandoffFixture({
    builtinCliProfiles: true,
    validateHandles: true,
    catalogs: { codex: ["fixture-model"], antigravity: ["fixture-model"] },
  });
  let server;
  try {
    const schema = new CodexSchemaContract();
    const resetsAt = Math.floor(Date.now() / 1000) + 3_600;
    const managed = fixtureCodex(schema, "managed-private-id", 28, resetsAt);
    const native = fixtureCodex(schema, "native-private-id", 61, resetsAt);
    const openClaw = fixtureOpenClaw(resetsAt * 1_000);
    let antigravityReads = 0;
    const antigravityHost = {
      controlInstance: true,
      terminated: new Promise(() => {}),
      subscribe: () => () => {},
      authenticationState: async () => ({ authenticated: true, credentialPresent: true }),
      modelsList: async () => ({
        data: [
          {
            model: "fixture-model",
            displayName: "Fixture Model",
            description: "",
            isDefault: true,
            hidden: false,
          },
        ],
        nextCursor: null,
      }),
      accountQuotaRead: async () => {
        antigravityReads += 1;
        return { status: "unsupported" };
      },
    };
    const antigravityAdapter = new AntigravityRuntimeAdapter({
      runtimePool: {
        get: async () => antigravityHost,
        stop: async () => {},
        stopAll: async () => {},
      },
    });
    const manager = fixture.service.runtimeManager;
    const acquire = manager.acquire.bind(manager);
    manager.acquire = async (binding, options) => {
      if (binding.runtimeAccountId === ANTIGRAVITY)
        return runtimeHandleV1(await antigravityAdapter.acquire(binding), binding);
      const handle = await acquire(binding, options);
      const codex =
        binding.runtimeAccountId === MANAGED
          ? managed
          : binding.runtimeAccountId === NATIVE
            ? native
            : null;
      if (codex) {
        handle.host.accountRead = (input) => codex.host.accountRead(input);
        handle.host.accountQuotaRead = () => codex.host.accountQuotaRead();
      }
      return handle;
    };
    const registry = new BackendRegistry();
    const backend = new ShoggothBackend({
      paths: fixture.paths,
      runtimeCliAuth: [MANAGED, NATIVE, ANTIGRAVITY].map((runtimeAccountId) => ({
        runtimeAccountId,
        runtime: runtimeAccountId === ANTIGRAVITY ? "antigravity" : "codex",
        name: runtimeAccountId,
        binaryPath: process.execPath,
        accountHome: fixture.root,
        processHome: fixture.root,
        homeEnv: null,
        accountKind: runtimeAccountId === MANAGED ? "shoggoth-managed" : "native-user",
        credentialProbe: "runtime",
        credentialFile: null,
        loginArgs: [],
        logoutArgs: [],
        docsUrl: "https://example.test",
      })),
    });
    for (const profile of fixture.service.productStore.listAgentProfiles())
      backend._profilesByAgent.set(profile.id, profile);
    let disabled = [];
    const originalRuns = fixture.service.workRunCoordinator.listRuns().length;
    registry.register(backend);
    registry.register(openClaw.backend);
    registry.setDisabledBackendsProvider(() => disabled);
    const userDataRoot = path.join(fixture.root, "ui");
    fs.mkdirSync(userDataRoot, { mode: 0o700 });
    const startServer = () =>
      startStaticServer(0, { registry, homeDir: fixture.root, userDataRoot });
    server = await startServer();
    const nativeQuota = (provider = MANAGED, options) =>
      fetch(`${server.url}/__api/oauth/quota?backend=shoggoth&provider=${provider}`, options);
    const nativeAccount = async (provider = MANAGED, quotaOnly = true) =>
      (
        await (
          await fetch(`${server.url}/__api/oauth?backend=shoggoth${quotaOnly ? "&view=quota" : ""}`)
        ).json()
      ).providers.find((entry) => entry.id === provider);
    const gatewayAccount = async (quotaOnly = false) =>
      (
        await (
          await fetch(`${server.url}/__api/oauth?backend=openclaw${quotaOnly ? "&view=quota" : ""}`)
        ).json()
      ).providers[0];
    const gatewayQuota = async () =>
      (await fetch(`${server.url}/__api/oauth/quota?backend=openclaw&provider=openai`)).json();

    const response = await nativeQuota();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const snapshot = await response.json();
    assert.equal(snapshot.status, "available");
    assert.equal(snapshot.accountName, "managed@example.test");
    assert.equal(snapshot.resetCredits, 2);
    assert.deepEqual(snapshot.windows, [
      { label: null, durationMinutes: 300, usedPercent: 28, resetsAt: resetsAt * 1_000 },
      { label: null, durationMinutes: 10_080, usedPercent: 100, resetsAt: resetsAt * 1_000 },
      { label: "Extra models", durationMinutes: null, usedPercent: 0, resetsAt: null },
    ]);
    assert.doesNotMatch(JSON.stringify(snapshot), /managed-private-id/);
    assert.match(snapshot.quotaScope, /^[a-f0-9]{64}$/u);
    const nativeSnapshot = await (await nativeQuota(NATIVE)).json();
    assert.equal(nativeSnapshot.accountName, "native@example.test");
    assert.equal(nativeSnapshot.windows[0].usedPercent, 61);

    assert.equal(await nativeAccount(ANTIGRAVITY, true), undefined);
    const antigravity = await nativeAccount(ANTIGRAVITY, false);
    assert.equal(antigravity.status.loggedIn, true);
    assert.equal(antigravity.canReadQuota, undefined);
    assert.equal(antigravity.quotaSource, undefined);
    assert.equal(antigravity.cachedQuota, undefined);
    assert.deepEqual(await (await nativeQuota(ANTIGRAVITY)).json(), { status: "unsupported" });
    assert.equal(antigravityReads, 0);

    const cacheFile = path.join(userDataRoot, "ui-state", "oauth-account-quotas.json");
    assert.equal(fs.statSync(cacheFile).mode & 0o777, 0o600);
    assert.doesNotMatch(fs.readFileSync(cacheFile, "utf8"), /managed-private-id|native-private-id/);
    await server.close();
    server = await startServer();
    const accountReads = managed.host.calls.filter(
      (method) => method === "account/rateLimits/read",
    ).length;
    assert.deepEqual((await nativeAccount()).cachedQuota, snapshot);
    assert.deepEqual((await nativeAccount(MANAGED, false)).cachedQuota, snapshot);
    assert.deepEqual((await nativeAccount(NATIVE)).cachedQuota, nativeSnapshot);
    assert.equal(
      managed.host.calls.filter((method) => method === "account/rateLimits/read").length,
      accountReads,
      "restored quota is available without waiting for a provider read",
    );

    const rerouted = Promise.withResolvers();
    const oldRequestStarted = Promise.withResolvers();
    managed.state.read = () => {
      oldRequestStarted.resolve();
      return rerouted.promise;
    };
    const staleRead = nativeQuota();
    try {
      await Promise.race([
        oldRequestStarted.promise,
        staleRead.then(() => assert.fail("quota did not reach Codex")),
      ]);
      // Two workspaces can have the same email and share the same RuntimeAccount slot.
      managed.state.workspaceId = "switched-private-id";
      const switched = await nativeAccount();
      assert.notEqual(switched.quotaScope, snapshot.quotaScope);
      assert.equal(switched.cachedQuota, undefined);
      assert.deepEqual((await nativeAccount(NATIVE)).cachedQuota, nativeSnapshot);
      assert.doesNotMatch(fs.readFileSync(cacheFile, "utf8"), /managed@example\.test/);
      managed.state.workspaceId = "managed-private-id";
      assert.equal(
        (await nativeAccount()).cachedQuota,
        undefined,
        "switching back still needs a fresh read",
      );
    } finally {
      rerouted.resolve(managed.state.quota);
    }
    assert.deepEqual(await (await staleRead).json(), { status: "unavailable" });
    managed.state.read = undefined;
    const refreshed = await (await nativeQuota()).json();
    managed.state.read = () => {
      throw new Error("fixture quota service unavailable");
    };
    assert.deepEqual(await (await nativeQuota()).json(), { status: "unavailable" });
    assert.deepEqual(
      (await nativeAccount()).cachedQuota,
      refreshed,
      "temporary failure preserves a successful snapshot",
    );
    managed.state.read = undefined;

    native.state.quota = { rateLimits: native.limits }; // Legacy single-bucket response.
    assert.equal((await (await nativeQuota(NATIVE)).json()).windows.length, 1);
    native.state.account = { type: "apiKey" };
    const nativeCalls = native.host.calls.length;
    assert.deepEqual(await (await nativeQuota(NATIVE)).json(), { status: "unsupported" });
    assert.deepEqual(native.host.calls.slice(nativeCalls), ["account/read"]);
    const apiKeyAccount = await nativeAccount(NATIVE);
    assert.equal(apiKeyAccount.quotaScope, null);
    assert.equal(apiKeyAccount.cachedQuota, undefined);
    assert.doesNotMatch(fs.readFileSync(cacheFile, "utf8"), /native@example\.test/);
    const disabledCalls = native.host.calls.length;
    disabled = ["codex"];
    assert.deepEqual(await (await nativeQuota(NATIVE)).json(), { status: "unsupported" });
    assert.equal(native.host.calls.length, disabledCalls, "a disconnected CLI is never read");
    assert.equal((await nativeQuota("bad/provider")).status, 400);
    assert.equal((await nativeQuota(MANAGED, { method: "POST" })).status, 405);

    managed.state.quota.accountId = "different-private-id";
    assert.deepEqual(await (await nativeQuota()).json(), { status: "unavailable" });
    managed.state.quota.accountId = "managed-private-id";
    const began = Promise.withResolvers();
    const pending = Promise.withResolvers();
    managed.state.read = () => {
      began.resolve();
      return pending.promise;
    };
    const read = nativeQuota();
    try {
      await Promise.race([
        began.promise,
        read.then(() => assert.fail("quota read did not reach Codex")),
      ]);
      const admission = fixture.service.runtimeAccountAdmission;
      admission.finishMutation(
        admission.beginMutation({
          runtimeAccountId: MANAGED,
          operationId: "rotate-fixture-account",
        }),
      );
    } finally {
      pending.resolve(managed.state.quota);
    }
    assert.deepEqual(await (await read).json(), { status: "unavailable" });
    managed.state.read = () => ({ rateLimits: { primary: { usedPercent: "invalid" } } });
    assert.deepEqual(await (await nativeQuota()).json(), { status: "unavailable" });
    managed.state.read = () => ({
      rateLimits: {},
      rateLimitResetCredits: { availableCount: 0, credits: [] },
    });
    assert.deepEqual(await (await nativeQuota()).json(), { status: "unsupported" });
    managed.state.read = () => ({
      rateLimits: {},
      rateLimitResetCredits: { availableCount: 1, credits: null },
    });
    const resetOnly = await (await nativeQuota()).json();
    assert.equal(resetOnly.status, "available");
    assert.deepEqual(resetOnly.windows, []);
    assert.equal(resetOnly.resetCredits, 1);
    managed.state.account = { ...managed.state.account, email: "bad\nname@example.test" };
    assert.equal(Object.hasOwn(await (await nativeQuota()).json(), "accountName"), false);
    assert.equal(fixture.service.workRunCoordinator.listRuns().length, originalRuns);
    assert.equal(managed.host.state, "ready");

    const account = await gatewayAccount(true);
    assert.equal(account.status.loggedIn, true);
    assert.equal(account.canReadQuota, true);
    assert.equal(
      openClaw.calls.some((params) => params.refreshUsage),
      false,
      "loading the card does not refresh usage",
    );
    const beforeQuota = openClaw.calls.length;
    const gateway = await gatewayQuota();
    assert.equal(gateway.accountName, "main-selected@example.test");
    assert.deepEqual(gateway.windows, [
      { label: "5h", durationMinutes: null, usedPercent: 25, resetsAt: resetsAt * 1_000 },
    ]);
    assert.equal(
      openClaw.calls.slice(beforeQuota).every((params) => params.refreshUsage === true),
      true,
    );
    assert.match(gateway.quotaScope, /^[a-f0-9]{64}$/u);
    assert.deepEqual((await gatewayAccount()).cachedQuota, gateway);
    openClaw.state.owner = "oauth:other";
    assert.deepEqual(
      await gatewayQuota(),
      { status: "unsupported" },
      "another account's quota cannot be borrowed across scopes",
    );
    openClaw.state.oldGateway = true;
    assert.deepEqual(await gatewayQuota(), { status: "unsupported" });
    assert.equal((await gatewayAccount()).status.loggedIn, true);
    console.log(
      "PASS account quota over REST and Service IPC, restart recovery, account changes, late reads, and OpenClaw attribution",
    );
  } finally {
    try {
      await server?.close();
    } finally {
      await fixture.close();
    }
  }
}

module.exports = { run };
if (require.main === module)
  run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
