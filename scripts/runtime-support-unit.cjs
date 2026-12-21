"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { supports, createRuntimeSupportFacts } = require("../app/agent-service/runtime-support");
const binding = { id: "binding", revision: 1, runtime: "codex", runtimeProfileId: "runtime",
  runtimeAccountId: "account", enabled: true };
const requirements = { model: "known", permissionMode: "read-only",
  permissionPolicy: { approvalPolicy: "on-request", sandbox: "read-only" }, workspace: null };
const facts = { releaseEnabled: true, installed: true, authenticated: true, models: ["known"],
  attachmentKinds: ["image", "file"], permissionEnforcementProven: true, generation: 1 };

test("supports distinguishes unavailable facts and never substitutes a runtime or model", () => {
  assert.deepEqual(supports({ binding, facts, requirements }), { supported: true });
  for (const [patch, code] of [
    [{ releaseEnabled: false }, "RUNTIME_RELEASE_DISABLED"], [{ installed: false }, "RUNTIME_NOT_INSTALLED"],
    [{ installed: "unknown" }, "RUNTIME_FACTS_UNKNOWN"], [{ authenticated: false }, "ACCOUNT_NOT_AUTHENTICATED"],
    [{ authenticated: "unknown" }, "ACCOUNT_AUTH_UNKNOWN"], [{ models: [] }, "MODEL_ROUTE_UNSUPPORTED"],
    [{ permissionEnforcementProven: false }, "PERMISSION_ENFORCEMENT_UNPROVEN"],
  ]) assert.deepEqual(supports({ binding, facts: { ...facts, ...patch }, requirements }), { supported: false, code });
  assert.equal(supports({ binding, facts, requirements: { ...requirements, attachmentKinds: ["video"] } }).code,
    "ATTACHMENT_UNSUPPORTED");
  assert.equal(supports({ binding: { ...binding, runtime: "deepseek-harness" }, facts, requirements }).code,
    "PERMISSION_ENFORCEMENT_UNPROVEN");
});

test("a present but unproven credential stays selectable like the execution gate", async () => {
  assert.deepEqual(supports({ binding, facts: { ...facts, authenticated: "unverified" }, requirements }),
    { supported: true });
  const profile = { permissionPolicy: requirements.permissionPolicy };
  const host = { authenticationState: async () => ({ authenticated: false, credentialPresent: true }),
    modelsList: async () => ({ data: [{ model: "known" }], nextCursor: null }) };
  const unverified = await createRuntimeSupportFacts({ runtimeManager: { acquire: async () => host } })
    .read(binding, profile);
  assert.equal(unverified.authenticated, "unverified");
  assert.deepEqual(supports({ binding, facts: unverified, requirements }), { supported: true });
  const signedOut = await createRuntimeSupportFacts({ runtimeManager: { acquire: async () => ({ ...host,
    authenticationState: async () => ({ authenticated: false, credentialPresent: false }) }) } })
    .read(binding, profile);
  assert.equal(supports({ binding, facts: signedOut, requirements }).code, "ACCOUNT_NOT_AUTHENTICATED");
});

test("fact discovery shares pending work, is bounded, and account generation invalidates cache", async () => {
  let generation = 1, calls = 0, finish;
  const cache = createRuntimeSupportFacts({ timeoutMs: 10, maxPending: 1,
    runtimeAccountAdmission: { read: () => ({ generation }) },
    discover: async () => { calls++; await new Promise(resolve => { finish = resolve; }); return facts; } });
  const profile = { permissionPolicy: requirements.permissionPolicy };
  const first = cache.read(binding, profile);
  const second = cache.read(binding, profile);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal((await cache.read({ ...binding, id: "other" }, profile)).installed, "unknown");
  assert.equal(calls, 1);
  assert.equal((await first).authenticated, "unknown");
  assert.equal((await second).authenticated, "unknown");
  finish(); await new Promise(resolve => setImmediate(resolve));
  assert.equal((await cache.read(binding, profile)).authenticated, true);
  generation++;
  const changed = cache.read(binding, profile);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 2); finish(); await changed;
});

test("disabled bindings do not start discovery", async () => {
  const cache = createRuntimeSupportFacts({ discover: () => { throw new Error("must not acquire"); } });
  const result = await cache.read({ ...binding, enabled: false }, {});
  assert.deepEqual(supports({ binding: { ...binding, enabled: false }, facts: result, requirements }),
    { supported: false, code: "BINDING_DISABLED" });
});

test("auth and catalog observations do not erase each other's independent proof", async () => {
  const profile = { permissionPolicy: requirements.permissionPolicy };
  const failure = () => { throw Object.assign(new Error("private"), { code: "REQUEST_TIMEOUT" }); };
  const host = { authenticationState: async () => ({ authenticated: true }), modelsList: failure };
  let result = await createRuntimeSupportFacts({ runtimeManager: { acquire: async () => host } }).read(binding, profile);
  assert.equal(result.authenticated, true);
  assert.equal(result.installed, true);
  assert.equal(result.catalogState, "unverified");
  assert.equal(supports({ binding, facts: result, requirements }).code, "RUNTIME_FACTS_UNKNOWN");
  assert.deepEqual(supports({ binding, facts: result, requirements: { ...requirements, model: null } }), { supported: true });
  result = await createRuntimeSupportFacts({ runtimeManager: { acquire: async () => ({ ...host,
    authenticationState: failure, modelsList: async () => ({ data: [{ model: "known" }] }) }) } }).read(binding, profile);
  assert.equal(result.authenticated, "unknown");
  assert.deepEqual(result.models, ["known"]);
  assert.equal(result.catalogState, "verified");
  assert.equal(supports({ binding, facts: result, requirements }).code, "ACCOUNT_AUTH_UNKNOWN");
});

test("a configured source acquires its own runtime without reading an account or catalog", async () => {
  const calls = [];
  const cache = createRuntimeSupportFacts({ runtimeManager: { async acquire(_binding, { executionContract } = {}) {
    calls.push(executionContract?.provider.providerRef ?? "management");
    return {
      accountRead: async () => { calls.push("account/read"); return { account: null, requiresOpenaiAuth: true }; },
      modelsList: async () => { calls.push("model/list"); return { data: [{ model: "known" }] }; },
    };
  } } });
  const profile = { permissionPolicy: requirements.permissionPolicy };
  const executionContract = { provider: { providerRef: "custom", providerRevision: 1, credentialRevision: 1 }, providerFence: {} };
  const selected = await cache.read(binding, profile, { executionContract });
  assert.equal(selected.authenticated, "unverified");
  assert.deepEqual(supports({ binding, facts: selected, requirements: { ...requirements, model: null } }), { supported: true });
  assert.equal((await cache.read(binding, profile)).authenticated, false);
  assert.deepEqual(await cache.read(binding, profile, { executionContract }), selected);
  await cache.read(binding, profile, { executionContract: { ...executionContract,
    provider: { ...executionContract.provider, credentialRevision: 2 } } });
  assert.deepEqual(calls, ["custom", "management", "account/read", "model/list", "custom"]);
});

test("a late discovery cannot publish facts after account or context identity changes", async () => {
  for (const change of ["account", "context", "clear"]) {
    let generation = 1, identity = "first", finish;
    const cache = createRuntimeSupportFacts({ timeoutMs: 1000,
      runtimeAccountAdmission: { read: () => ({ generation }) }, contextIdentity: () => identity,
      discover: () => new Promise(resolve => { finish = () => resolve(facts); }) });
    const profile = { permissionPolicy: requirements.permissionPolicy };
    const reading = cache.read(binding, profile);
    await new Promise(resolve => setImmediate(resolve));
    if (change === "account") generation++;
    else if (change === "context") identity = "second";
    else cache.clear();
    finish();
    assert.equal((await reading).authenticated, "unknown", change);
    const next = cache.read(binding, profile);
    await new Promise(resolve => setImmediate(resolve));
    finish();
    assert.equal((await next).authenticated, true);
  }
});

test("clearing facts retains the bound on unfinished discovery", async () => {
  let finish, calls = 0;
  const cache = createRuntimeSupportFacts({ timeoutMs: 1000, maxPending: 1,
    discover: () => { calls++; return new Promise(resolve => { finish = resolve; }); } });
  const reading = cache.read(binding, {});
  await new Promise(resolve => setImmediate(resolve));
  cache.clear();
  assert.equal((await cache.read(binding, {})).installed, "unknown");
  assert.equal(calls, 1);
  finish(facts);
  assert.equal((await reading).installed, "unknown");
});

test("runtime support reads catalogs beyond 256 models and stops on duplicate cursors", async () => {
  const all = Array.from({ length: 600 }, (_, index) => ({
    model: `provider/model-${index}`,
    isDefault: index === 0,
    contextWindow: 128_000 + index,
  }));
  const host = {
    authenticationState: async () => ({ authenticated: true }),
    modelsList: async ({ cursor, limit }) => {
      const offset = cursor === null ? 0 : Number(cursor);
      const slice = all.slice(offset, offset + limit);
      const next = offset + slice.length;
      return { data: slice, nextCursor: next < all.length ? String(next) : null };
    },
  };
  const profile = { permissionPolicy: requirements.permissionPolicy };
  const cache = createRuntimeSupportFacts({ runtimeManager: { acquire: async () => host } });
  const observed = await cache.read(binding, profile);
  assert.equal(observed.models.length, 600);
  assert.equal(observed.modelWindows["provider/model-599"], 128_599);
  assert.equal(cache.contextWindow(binding, profile, "provider/model-599"), 128_599);

  let stuckCalls = 0;
  const stuckHost = {
    authenticationState: async () => ({ authenticated: true }),
    modelsList: async () => {
      stuckCalls += 1;
      return { data: [{ model: "provider/stuck" }], nextCursor: "same-cursor" };
    },
  };
  const stuck = createRuntimeSupportFacts({ runtimeManager: { acquire: async () => stuckHost } });
  await stuck.read(binding, profile);
  assert.equal(stuckCalls, 2);
});

test("OpenCode supports PDF attachments with or without capabilityEvidence while keeping fail-closed permission guards", () => {
  const { runtimeSupportFactsForHandle } = require("../app/agent-service/runtime-support");
  const { runtimeCapabilityEvidence } = require("../app/agent-service/runtime-capability-evidence");
  const { nativeAttachmentParts } = require("../app/agent-service/opencode-attachments");
  const openCodeBinding = { ...binding, runtime: "opencode" };
  const openCodePolicy = { approvalPolicy: "on-request", sandbox: "danger-full-access" };
  const fallbackFacts = { ...runtimeSupportFactsForHandle(openCodeBinding, {}), authenticated: true };
  assert.deepEqual(fallbackFacts.attachmentKinds, ["image", "pdf", "file"]);
  assert.deepEqual(supports({
    binding: openCodeBinding,
    facts: fallbackFacts,
    requirements: { permissionMode: "auto-review", permissionPolicy: openCodePolicy, workspace: "/tmp", attachmentKinds: ["pdf"] },
  }), { supported: true });
  assert.equal(supports({
    binding: openCodeBinding,
    facts: fallbackFacts,
    requirements: { permissionMode: null, permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" }, workspace: "/tmp" },
  }).code, "PERMISSION_ENFORCEMENT_UNPROVEN");
  const evidence = runtimeCapabilityEvidence({
    capabilities: { "session.start": true, "session.list": true, "session.read": true, "turn.start": true, "turn.interrupt": true, events: true },
    host: { controlInstance: true, permissionPolicy: openCodePolicy },
  }, {
    runtime: openCodeBinding.runtime,
    runtimeProfileId: openCodeBinding.runtimeProfileId,
    runtimeAccountId: openCodeBinding.runtimeAccountId,
  }, "opencode-control");
  const evidencedFacts = { ...runtimeSupportFactsForHandle(openCodeBinding, { capabilityEvidence: evidence }), authenticated: true };
  assert.deepEqual(evidencedFacts.attachmentKinds, ["image", "pdf", "file"]);
  assert.deepEqual(supports({
    binding: openCodeBinding,
    facts: evidencedFacts,
    requirements: { permissionMode: "auto-review", permissionPolicy: openCodePolicy, workspace: "/tmp", attachmentKinds: ["pdf"] },
  }), { supported: true });
  assert.deepEqual(nativeAttachmentParts([
    { local: false, mimeType: "application/pdf", path: "/tmp/doc.pdf", name: "doc.pdf" },
    { local: false, mimeType: "image/png", path: "/tmp/pic.png", name: "pic.png" },
  ]).map(part => part.mime), ["image/png"]);
});
