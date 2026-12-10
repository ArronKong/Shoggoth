"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { ChatSessionStore } = require("../app/agent-service/chat-session-store");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { validateChatServiceParams } = require("../app/agent-service/chat-service-protocol");
const { startInspirationFixture } = require("./fixtures/inspiration-service-fixture.cjs");
const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
const { agentWorkspaceRoot, managedChatWorkspace } = require("../app/agent-service/chat-workspace");

test("old default sessions move when idle, keep their history and replay correctly after restart", async () => {
  const f = await startInspirationFixture({ agentCount: 2 });
  try {
    const { service, paths } = f;
    const store = service.chatSessionStore,
      coordinator = service.workRunCoordinator;
    const profile = service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID);
    const home = agentWorkspaceRoot(paths, profile.id);
    const create = {
      operationId: "old-default-session",
      profileId: profile.id,
      createdAt: Date.now(),
    };
    const oldDir = managedChatWorkspace(home, create.operationId);
    fs.mkdirSync(oldDir, { recursive: true });
    const oldFile = path.join(oldDir, "old work.txt");
    fs.writeFileSync(oldFile, "keep my work");
    const session = store.createSession({
      ...create,
      workspace: oldDir,
      defaultBindingId: profile.defaultBindingId,
    });
    store.requestBinding(session.sessionKey, "old-binding", create.createdAt);
    store.completeBinding(session.sessionKey, "old-binding", "old-native-thread");
    const eventId = require("node:crypto").randomUUID();
    service.transcriptStore.appendEvent({
      id: eventId,
      profileId: profile.id,
      sessionId: session.id,
      runId: null,
      kind: "assistant",
      occurredAt: create.createdAt,
      contextExcluded: false,
      content: { text: "prior answer" },
    });
    const run = service.workDispatcher.enqueue({
      id: "old-queued-run",
      source: "chat",
      sourceId: session.sessionKey,
      idempotencyKey: "old-workspace-test",
      profileId: profile.id,
      workspace: oldDir,
      retryOf: null,
    });
    assert.equal(
      coordinator.adoptIdleChatWorkspace(store.getSession(session.sessionKey)).workspace,
      oldDir,
    );
    service.workDispatcher.transition(run.id, "canceled");
    const moved = coordinator.adoptIdleChatWorkspace(store.getSession(session.sessionKey));
    assert.equal(moved.workspace, home);
    assert.equal(moved.id, session.id);
    assert.equal(moved.runtimeSessionId, null);
    assert.equal(moved.retiredRuntimeSessions.at(-1).runtimeSessionId, "old-native-thread");
    assert.equal(fs.readFileSync(oldFile, "utf8"), "keep my work");
    const project = store.createSession({
      ...create,
      operationId: "explicit-project",
      workspace: oldDir,
      defaultBindingId: profile.defaultBindingId,
    });
    assert.equal(coordinator.adoptIdleChatWorkspace(project).workspace, oldDir);
    const systemMain = store.createSession({
      ...create,
      operationId: `default-session-${require("node:crypto").randomUUID()}`,
      workspace: f.root,
      defaultBindingId: profile.defaultBindingId,
    });
    assert.equal(coordinator.adoptIdleChatWorkspace(systemMain).workspace, f.root);
    const target = service.proactiveStore.getTarget(profile.id);
    service.proactiveStore.setTarget(profile.id, { ...target, sessionKey: systemMain.sessionKey });
    assert.equal(
      coordinator.adoptIdleChatWorkspace(systemMain).workspace,
      home,
      "an authoritative Main created with a previously configured project also defaults to the Agent home",
    );
    await service.stop({ notify: false });
    await service.start();
    const { requestService, readClientToken } = require("../app/agent-service/client");
    const replay = await requestService(paths, {
      token: readClientToken(paths),
      version: require("../app/agent-service/server").PROTOCOL_VERSION,
      method: "chat.session.create",
      params: { ...create, workspace: null },
    });
    assert.equal(replay.session?.sessionKey ?? replay.sessionKey, session.sessionKey);
    assert.equal(service.chatSessionStore.getSession(session.sessionKey).workspace, home);
    assert.equal(service.chatSessionStore.getCreateOperation(create.operationId).workspace, oldDir);
    assert.equal(service.chatSessionStore.getSession(systemMain.sessionKey).workspace, home);
    assert.equal(
      service.transcriptStore.getEvent(profile.id, session.id, eventId).content.text,
      "prior answer",
    );
  } finally {
    await f.close();
  }
});

test("create protocol accepts a parent identity but rejects raw settings and invalid identities", () => {
  const params = {
    operationId: "create-child",
    profileId: "profile-1",
    workspace: null,
    createdAt: 100,
    parentSessionKey: "11111111-1111-4111-8111-111111111111",
  };
  assert.doesNotThrow(() => validateChatServiceParams("chat.session.create", params));
  for (const patch of [
    { parentSessionKey: "bad" },
    { parentSessionKey: null },
    { model: "gpt-5.5" },
    { modelSettings: { thinkingLevel: "low", serviceTier: null } },
  ]) {
    assert.throws(() => validateChatServiceParams("chat.session.create", { ...params, ...patch }), {
      code: "INVALID_PARAMS",
    });
  }
});

test("backend and Service inherit the authoritative selection, even with an explicit workspace", async () => {
  const f = await startInspirationFixture({ agentCount: 2 });
  try {
    const profile = f.service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID);
    const parent = f.service.chatSessionStore
      .listSessions()
      .find((item) => item.profileId === profile.id);
    assert.equal(
      parent.permissionMode,
      "auto-review",
      "the Agent's initial conversation uses Approve for me",
    );
    assert.equal(
      f.backend.getChatCapabilities(profile.agentId).permissions.defaultMode,
      "auto-review",
    );
    const parentKey = `agent:${profile.agentId}:${parent.sessionKey}`;
    await f.backend.setSessionPermission(parentKey, { mode: "request-approval" });
    f.service.chatSessionStore.setModelOverride(parent.sessionKey, "gpt-5.5");
    f.service.chatSessionStore.setModelSettings(parent.sessionKey, {
      thinkingLevel: "low",
      serviceTier: null,
    });
    const childKey = await f.backend.createSession(profile.agentId, {
      parentSessionKey: parentKey,
      workspace: f.root,
      model: "ignored-stale-ui-model",
      modelProvider: "ignored-stale-ui-provider",
    });
    const child = f.service.chatSessionStore.getSession(childKey.split(":").at(-1));
    assert.equal(child.modelOverride, "gpt-5.5");
    assert.equal(child.modelSettings.thinkingLevel, "low");
    assert.equal(child.runtimeBindingId, parent.runtimeBindingId);
    assert.equal(child.runtimeSessionId, null);
    assert.equal(child.workspace, f.root);
    assert.equal(
      child.permissionMode,
      "request-approval",
      "the user's choice wins over the creation default",
    );
    assert.equal(
      f.backend.getSessionRows().find((row) => row.key === childKey).permissionMode,
      "request-approval",
      "creation publishes the child's authoritative permission before any turn",
    );
    const legacy = f.service.chatSessionStore.createSession({
      operationId: "legacy-parent",
      profileId: profile.id,
      workspace: f.root,
      createdAt: Date.now(),
      defaultBindingId: parent.runtimeBindingId,
    });
    assert.equal(legacy.permissionMode, null);
    f.backend._upsertSession(profile, legacy);
    const legacyKey = `agent:${profile.agentId}:${legacy.sessionKey}`;
    const derivedLegacyMode = f.backend
      .getSessionRows()
      .find((row) => row.key === legacyKey).permissionMode;
    assert.notEqual(
      derivedLegacyMode,
      "auto-review",
      "a legacy parent display can be derived from profile policy",
    );
    const legacyChildKey = await f.backend.createSession(profile.agentId, {
      parentSessionKey: legacyKey,
      workspace: f.root,
    });
    assert.equal(
      f.service.chatSessionStore.getSession(legacyChildKey.split(":").at(-1)).permissionMode,
      "auto-review",
    );
    assert.equal(
      f.backend.getSessionRows().find((row) => row.key === legacyChildKey).permissionMode,
      "auto-review",
      "a child with the initial default must not copy its legacy parent's derived display value",
    );
    const freshKey = await f.backend.createSession(profile.agentId, { workspace: f.root });
    assert.equal(
      f.service.chatSessionStore.getSession(freshKey.split(":").at(-1)).permissionMode,
      "auto-review",
      "a new independent session uses the initial default",
    );
    const other = f.service.productStore.listAgentProfiles().find((item) => item.id !== profile.id);
    const count = f.service.chatSessionStore.listSessions().length;
    await assert.rejects(
      f.backend.createSession(other.agentId, { parentSessionKey: parentKey, workspace: f.root }),
      { code: "CHAT_SESSION_INVALID" },
    );
    await assert.rejects(
      f.ipc("chat.session.create", {
        operationId: "foreign-child",
        profileId: other.id,
        parentSessionKey: parent.sessionKey,
        workspace: f.root,
        createdAt: Date.now(),
      }),
      { code: "CHAT_SESSION_INVALID" },
    );
    assert.equal(f.service.chatSessionStore.listSessions().length, count);
  } finally {
    await f.close();
  }
});

test("a fresh session atomically inherits binding, model and effort without sharing runtime history", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-inherit-"));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  const binding = (id, profileId = "profile-1") => ({
    id,
    profileId,
    enabled: true,
    runtime: id === "pi-binding" ? "pi" : "codex",
  });
  const options = {
    paths,
    now: () => 100,
    getProfileBinding: (profileId, id) => binding(id ?? "default-codex", profileId),
  };
  let store = new ChatSessionStore(options);
  try {
    store.open();
    const parent = store.createSession({
      operationId: "create-parent",
      profileId: "profile-1",
      workspace: "/tmp/project",
      createdAt: 100,
      defaultBindingId: "pi-binding",
    });
    store.setModelOverride(parent.sessionKey, "xiaomi/mimo-v2.6-flash");
    assert.deepEqual(
      store.getSession(parent.sessionKey).modelSettings,
      { thinkingLevel: null, serviceTier: null },
      "selecting a model must initialize its own defaults rather than inherit CLI overrides",
    );
    store.setModelSettings(parent.sessionKey, { thinkingLevel: "low", serviceTier: "priority" });
    const input = {
      operationId: "create-child",
      profileId: "profile-1",
      workspace: "/tmp/child",
      createdAt: 100,
      parentSessionKey: parent.sessionKey,
    };
    const child = store.createSession(input);
    assert.equal(child.runtimeBindingId, "pi-binding");
    assert.equal(child.modelOverride, "xiaomi/mimo-v2.6-flash");
    assert.deepEqual(child.modelSettings, { thinkingLevel: "low", serviceTier: "priority" });
    assert.equal(child.runtimeSessionId, null);
    assert.equal(child.status, "draft");
    assert.deepEqual(child.retiredRuntimeSessions, []);
    assert.equal(child.permissionMode, null);
    store.setModelOverride(parent.sessionKey, "xiaomi/mimo-v2.6-pro");
    assert.deepEqual(store.createSession(input), child, "a replay must keep the initial choices");
    const count = store.listSessions().length;
    assert.throws(
      () =>
        store.createSession({
          ...input,
          operationId: "create-foreign",
          profileId: "profile-other",
        }),
      { code: "CHAT_SESSION_INVALID" },
    );
    assert.equal(store.listSessions().length, count);
    store.close();
    store = new ChatSessionStore(options);
    store.open();
    assert.deepEqual(store.getSession(child.sessionKey), child, "choices must survive a restart");
  } finally {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
