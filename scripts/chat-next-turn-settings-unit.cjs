"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { requestService, readClientToken } = require("../app/agent-service/client");
const { PROTOCOL_VERSION } = require("../app/agent-service/server");
const { waitUntil } = require("./shoggoth-work-run-coordinator-unit.cjs");
const rpc = (f, method, params) =>
  requestService(f.paths, {
    token: readClientToken(f.paths),
    version: PROTOCOL_VERSION,
    method,
    params,
  });
const select = (f, session, runtime, model) =>
  rpc(f, "chat.session.runtime.model.set", {
    profileId: f.profile.id,
    sessionKey: session.sessionKey,
    bindingId: f.binding(runtime).id,
    model,
    revision: f.service.chatSessionStore.getSession(session.sessionKey).revision,
    acceptAdjustments: true,
  });
const setThinking = (f, session, thinkingLevel) =>
  rpc(f, "chat.session.settings.set", {
    sessionKey: session.sessionKey,
    patch: { thinkingLevel },
  });
const highCapable = {
  thinkingOptions: ["low", "high"],
  thinkingDefault: "low",
  fastTier: "priority",
};
const { conversationThinkingDefault } = require("../app/agent-service/chat-model-settings");

test("the conversation default chooses the second distinct supported effort", () => {
  const choose = (options) =>
    conversationThinkingDefault({ thinkingOptions: options, thinkingDefault: null });
  assert.equal(choose(["ultra", "low", "max", "medium", "high"]), "max");
  assert.equal(choose(["high", "medium", "low"]), "medium");
  assert.equal(choose(["maximum", "extra_high", "xhigh", "high"]), "extra_high");
  assert.equal(choose(["off", "high"]), "high");
  assert.equal(choose([]), null);
  assert.equal(
    conversationThinkingDefault({ thinkingOptions: ["adaptive"], thinkingDefault: "adaptive" }),
    "adaptive",
  );
});

async function setCatalogCapabilities(f, runtime, capabilitiesFor) {
  await rpc(f, "profile.binding.models.list", {
    profileId: f.profile.id,
    bindingId: f.binding(runtime).id,
    cursor: null,
    limit: 100,
  });
  const handle = [...f.transport.handles.values()].find((entry) => entry.runtime === runtime);
  const owner = runtime === "codex" ? handle.host : handle;
  const method = runtime === "codex" ? "modelList" : "modelsList";
  const list = owner[method].bind(owner);
  owner[method] = async (params) => {
    const page = await list(params);
    return {
      ...page,
      data: page.data.map((model) => {
        const capabilities = capabilitiesFor(model.model);
        return { ...model, capabilities, defaultReasoningEffort: capabilities.thinkingDefault };
      }),
    };
  };
}

for (const runtime of ["codex", "pi", "deepseek-harness"])
  test(`${runtime}: new conversations dispatch the catalog default until an explicit choice`, async () => {
    const f = await openHandoffFixture({ catalogs: { [runtime]: ["fixture-model"] } });
    try {
      const session = f.createSession();
      if (runtime !== "codex") await f.switch(session.sessionKey, runtime);
      await setCatalogCapabilities(f, runtime, () => ({
        thinkingOptions: ["low", "medium", "high", "max", "ultra"],
        thinkingDefault: "low",
        fastTier: null,
      }));
      const first = await f.send(session.sessionKey, "ranked-default-first");
      assert.equal(first.status, "running", first.errorCode);
      const turn = () => f.transport.hosts.get(runtime).lastTurnStartParams;
      const effort = () => (runtime === "codex" ? turn().effort : turn().thinkingLevel);
      assert.equal(effort(), "max");
      assert.equal(
        turn().serviceTier,
        undefined,
        "the default effort leaves inherited speed alone",
      );
      assert.equal(
        f.service.chatSessionStore.getSession(session.sessionKey).modelSettings?.thinkingLevel ??
          null,
        null,
      );
      await f.complete(first);

      if (runtime === "codex")
        await rpc(f, "chat.session.permission.set", {
          sessionKey: session.sessionKey,
          mode: "request-approval",
        });
      const createChild = async (operationId) =>
        (
          await rpc(f, "chat.session.create", {
            operationId,
            profileId: f.profile.id,
            parentSessionKey: session.sessionKey,
            workspace: f.workspace,
            createdAt: Date.now(),
          })
        ).session;
      const defaultChild = await createChild("ranked-default-child");
      const defaultChildRun = await f.send(defaultChild.sessionKey, "ranked-default-child-first");
      assert.equal(defaultChildRun.status, "running", defaultChildRun.errorCode);
      assert.equal(effort(), "max");
      await f.complete(defaultChildRun);

      await setThinking(f, session, "low");
      const second = await f.send(session.sessionKey, "ranked-default-override");
      assert.equal(second.status, "running", second.errorCode);
      assert.equal(effort(), "low");
      await f.complete(second);

      const child = await createChild("ranked-explicit-child");
      assert.equal(
        child.modelSettings.thinkingLevel,
        "low",
        "the child inherits its parent's explicit effort",
      );
    } finally {
      await f.close();
    }
  });

for (const runtime of ["codex", "pi", "deepseek-harness"])
  test(`${runtime}: streaming picks leave current contract frozen and apply to the next turn`, async () => {
    const f = await openHandoffFixture({
      catalogs: {
        codex: ["fixture-model", "next-model"],
        pi: ["fixture-model", "next-model"],
        "deepseek-harness": ["fixture-model", "next-model"],
      },
    });
    try {
      const session = f.createSession();
      if (runtime !== "codex") await f.switch(session.sessionKey, runtime);
      const first = await f.send(session.sessionKey, `first-${runtime}`);
      const frozen = structuredClone(
        f.service.workRunCoordinator.runExecutionContracts.get(first.id),
      );
      const identity = f.service.chatSessionStore.getSession(session.sessionKey).runtimeSessionId;
      await setCatalogCapabilities(f, runtime, () => highCapable);
      await setThinking(f, session, "high");
      await select(f, session, runtime, "next-model");
      await rpc(f, "chat.session.permission.set", {
        sessionKey: session.sessionKey,
        mode:
          runtime === "pi"
            ? "full"
            : runtime === "deepseek-harness"
              ? "danger-full-access"
              : "full",
      });
      await rpc(f, "chat.session.settings.set", {
        sessionKey: session.sessionKey,
        patch: { fastMode: true },
      });
      assert.deepEqual(f.service.workRunCoordinator.runExecutionContracts.get(first.id), frozen);
      assert.equal(f.service.workRunCoordinator.getRun(first.id).status, "running");
      assert.equal(
        f.service.chatSessionStore.getSession(session.sessionKey).runtimeSessionId,
        identity,
      );
      await f.complete(first, "answer before future settings");
      const second = await f.send(session.sessionKey, `second-${runtime}`);
      assert.equal(second.status, "running", second.errorCode);
      const next = f.service.workRunCoordinator.runExecutionContracts.get(second.id);
      assert.equal(next.defaultModel, "next-model");
      assert.deepEqual(next.modelSettings, { thinkingLevel: "high", serviceTier: "priority" });
      const turn = f.transport.hosts.get(runtime).lastTurnStartParams;
      assert.equal(runtime === "codex" ? turn.effort : turn.thinkingLevel, "high");
      assert.notEqual(next.permissionMode, frozen.permissionMode);
      await f.complete(second);
    } finally {
      await f.close();
    }
  });

test("a same-runtime pick during native session creation waits for the next turn", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: ["fixture-model", "next-model"] } });
  try {
    const session = f.createSession();
    const read = () => f.service.chatSessionStore.getSession(session.sessionKey);
    await setCatalogCapabilities(f, "codex", () => highCapable);
    const host = f.transport.hosts.get("codex");
    const start = host.threadStart.bind(host);
    const gate = Promise.withResolvers();
    host.threadStart = async (input) => {
      await gate.promise;
      return start(input);
    };
    const sending = f.send(session.sessionKey, "binding-first");
    let first;
    try {
      await waitUntil(() => read().status === "binding", 5000, "native binding");
      await select(f, session, "codex", "next-model");
      assert.equal(read().status, "binding");
      assert.equal(read().nextRuntimeSelection.model, "next-model");
    } finally {
      gate.resolve();
      first = await sending;
    }
    assert.equal(first.status, "running", first.errorCode);
    assert.equal(
      f.service.workRunCoordinator.runExecutionContracts.get(first.id).defaultModel,
      "fixture-model",
    );
    assert.equal(read().nextRuntimeSelection.model, "next-model");
    await f.complete(first);
    const second = await f.send(session.sessionKey, "binding-second");
    assert.equal(second.status, "running", second.errorCode);
    assert.equal(
      f.service.workRunCoordinator.runExecutionContracts.get(second.id).defaultModel,
      "next-model",
    );
    assert.equal(read().nextRuntimeSelection, undefined);
    await f.complete(second);
  } finally {
    await f.close();
  }
});

test("returning to the active model during a turn keeps its thread and the latest permission choice", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: ["fixture-model"], pi: ["pi-next"] } });
  try {
    const session = f.createSession();
    const read = () => f.service.chatSessionStore.getSession(session.sessionKey);
    const first = await f.send(session.sessionKey, "return-first");
    const frozen = structuredClone(
      f.service.workRunCoordinator.runExecutionContracts.get(first.id),
    );
    const thread = read().runtimeSessionId;
    await select(f, session, "pi", "pi-next");
    const staged = read();
    await select(f, session, "pi", "pi-next");
    assert.deepEqual(
      read(),
      staged,
      "the same next-turn pick does not invalidate an in-flight revision",
    );
    f.service.productStore.putModelProvider({
      id: "fixture-api",
      kind: "custom-responses",
      name: "Fixture",
      baseUrl: "https://fixture.example.invalid/v1",
      model: "fixture-model",
      models: ["fixture-model"],
      credentialRef: null,
      headers: null,
      awsRegion: null,
      awsProfile: null,
      validationStatus: "protocol_valid",
    });
    await f.controller.handle("chat.session.runtime.model.set", {
      profileId: session.profileId,
      sessionKey: session.sessionKey,
      bindingId: f.binding("codex").id,
      model: "fixture-model",
      modelProviderRef: "fixture-api",
      revision: read().revision,
      acceptAdjustments: true,
    });
    assert.equal(
      read().nextRuntimeSelection.modelProviderRef,
      "fixture-api",
      "a different source still requires handoff",
    );
    await rpc(f, "chat.session.permission.set", { sessionKey: session.sessionKey, mode: "full" });
    await select(f, session, "codex", "fixture-model");
    assert.equal(read().nextRuntimeSelection, undefined);
    assert.deepEqual(f.service.workRunCoordinator.runExecutionContracts.get(first.id), frozen);
    await f.complete(first);
    const second = await f.send(session.sessionKey, "return-second");
    assert.equal(second.status, "running", second.errorCode);
    assert.equal(
      f.service.workRunCoordinator.runExecutionContracts.get(second.id).permissionMode,
      "full",
    );
    assert.equal(read().runtimeSessionId, thread);
    assert.equal(read().retiredRuntimeSessions.length, 0);
    assert.equal(read().nextRuntimeSelection, undefined);
    await f.complete(second);
  } finally {
    await f.close();
  }
});

test("a draft with only switch receipts needs no model handoff, but detached history does", async () => {
  const f = await openHandoffFixture({ catalogs: { codex: ["fixture-model"], pi: ["pi-next"] } });
  try {
    const session = f.createSession();
    const { chatSessionStore, transcriptStore } = f.service;
    const read = () => chatSessionStore.getSession(session.sessionKey);
    const transfers = () =>
      transcriptStore
        .eventsView(session.profileId, session.id)
        .filter((event) => event.content.transcriptType === "context.transfer").length;
    await f.switch(session.sessionKey, "pi");
    const previous = transfers();
    assert.ok(previous > 0);
    await select(f, session, "codex", "fixture-model");
    assert.equal(read().runtimeBindingId, f.binding("codex").id);
    assert.equal(read().nextRuntimeSelection, undefined);
    assert.equal(transfers(), previous);
    transcriptStore.appendEvent({
      profileId: session.profileId,
      sessionId: session.id,
      id: "existing-message",
      kind: "user",
      content: { text: "Preserve this history" },
    });
    await select(f, session, "pi", "pi-next");
    assert.equal(read().runtimeBindingId, f.binding("codex").id);
    assert.equal(read().nextRuntimeSelection.model, "pi-next");
    assert.equal(transfers(), previous);
  } finally {
    await f.close();
  }
});

test("an idle model change uses the closest lower effort and inherits when no compatible level exists", async () => {
  const f = await openHandoffFixture({
    catalogs: { codex: ["fixture-model", "next-model", "no-effort", "higher-only"] },
  });
  try {
    const session = f.createSession();
    const capabilities = {
      "fixture-model": { ...highCapable, thinkingOptions: ["low", "high", "xhigh"] },
      "next-model": { ...highCapable, thinkingOptions: ["low", "medium", "high"] },
      "no-effort": { thinkingOptions: [], thinkingDefault: null, fastTier: null },
      "higher-only": { thinkingOptions: ["xhigh"], thinkingDefault: "xhigh", fastTier: null },
    };
    await setCatalogCapabilities(f, "codex", (model) => capabilities[model]);
    const savedLevel = () =>
      f.service.chatSessionStore.getSession(session.sessionKey).modelSettings.thinkingLevel;
    await setThinking(f, session, "xhigh");
    await select(f, session, "codex", "next-model");
    assert.equal(savedLevel(), "high");
    await setThinking(f, session, "low");
    const legacyPick = (model) =>
      rpc(f, "chat.session.model.set", { sessionKey: session.sessionKey, model });
    await legacyPick("fixture-model");
    assert.equal(savedLevel(), "low", "an explicit low choice is also preserved");
    await legacyPick("higher-only");
    assert.equal(
      savedLevel(),
      null,
      "let the runtime supply the default when no lower effort is available",
    );
    await setThinking(f, session, "xhigh");
    await select(f, session, "codex", "no-effort");
    assert.equal(savedLevel(), null);
    await select(f, session, "codex", "next-model");
    assert.equal(savedLevel(), null, "inherited effort remains inherited");
  } finally {
    await f.close();
  }
});

test("cross-Runtime model choice and later permission settings survive restart, then hand off once on the next send", async () => {
  let f = await openHandoffFixture({
    catalogs: { codex: ["fixture-model"], pi: ["fixture-model", "pi-next", "pi-later"] },
  });
  try {
    const session = f.createSession();
    await setCatalogCapabilities(f, "codex", () => highCapable);
    await setCatalogCapabilities(f, "pi", () => highCapable);
    await setThinking(f, session, "high");
    const first = await f.send(session.sessionKey, "cross-first", "PRESERVE THIS HISTORY");
    const frozen = structuredClone(
      f.service.workRunCoordinator.runExecutionContracts.get(first.id),
    );
    const selection = await select(f, session, "pi", "pi-next");
    assert.equal(selection.runtime, "pi");
    let saved = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(saved.runtimeBindingId, f.binding("codex").id);
    assert.equal(saved.runtimeSessionId, first.runtimeSessionRef.sessionId);
    assert.equal(saved.nextRuntimeSelection.model, "pi-next");
    assert.equal(saved.nextRuntimeSelection.modelSettings.thinkingLevel, "high");
    await rpc(f, "chat.session.permission.set", { sessionKey: session.sessionKey, mode: "full" });
    saved = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(saved.nextRuntimeSelection.permissionMode, "full");
    const menu = await rpc(f, "chat.session.runtime.state", {
      profileId: session.profileId,
      sessionKey: session.sessionKey,
    });
    assert.equal(
      menu.candidates.find((candidate) => candidate.bindingId === f.binding("pi").id).adjustments
        .permissionMode,
      "full",
      "the menu must report the permission that would actually be used for a subsequent pick",
    );
    await rpc(f, "chat.session.settings.set", {
      sessionKey: session.sessionKey,
      patch: { fastMode: true },
    });
    saved = f.service.chatSessionStore.getSession(session.sessionKey);
    assert.equal(saved.nextRuntimeSelection.modelSettings.serviceTier, "priority");
    await select(f, session, "pi", "pi-next");
    assert.deepEqual(
      f.service.chatSessionStore.getSession(session.sessionKey),
      saved,
      "selecting the queued model again keeps its explicit speed and revision",
    );
    await rpc(f, "chat.session.runtime.model.set", {
      profileId: f.profile.id,
      sessionKey: session.sessionKey,
      bindingId: f.binding("pi").id,
      model: "pi-later",
      revision: saved.revision,
      acceptAdjustments: false,
    });
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).nextRuntimeSelection.modelSettings
        .serviceTier,
      null,
      "a different model must not inherit an opt-in speed tier",
    );
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).nextRuntimeSelection.permissionMode,
      "full",
      "a later model choice keeps the permission already selected for the next turn",
    );
    assert.deepEqual(f.service.workRunCoordinator.runExecutionContracts.get(first.id), frozen);
    await f.complete(first, "FIRST ANSWER IS PRESERVED");
    const old = f;
    await old.close({ remove: false });
    f = await openHandoffFixture({
      root: old.root,
      transport: old.transport,
      catalogs: { codex: ["fixture-model"], pi: ["fixture-model", "pi-next", "pi-later"] },
    });
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).nextRuntimeSelection.model,
      "pi-later",
    );
    const second = await f.send(session.sessionKey, "cross-second");
    assert.equal(second.status, "running", second.errorCode);
    const next = f.service.workRunCoordinator.runExecutionContracts.get(second.id);
    assert.equal(next.runtime, "pi");
    assert.equal(next.defaultModel, "pi-later");
    assert.equal(next.permissionMode, "full");
    assert.equal(next.modelSettings.thinkingLevel, "high");
    assert.equal(f.transport.hosts.get("pi").lastTurnStartParams.thinkingLevel, "high");
    assert.match(next.dynamicContext, /PRESERVE THIS HISTORY/u);
    assert.equal(
      f.service.chatSessionStore.getSession(session.sessionKey).nextRuntimeSelection,
      undefined,
    );
    await f.complete(second);
  } finally {
    await f.close();
  }
});

test("future permission edits during approval do not grant the outstanding request or invalidate its inherited restart contract", async () => {
  let f = await openHandoffFixture();
  try {
    // An inherited policy can differ from an explicit mode with the same name.
    f.service.productStore.putAgentProfile({
      ...f.service.productStore.getAgentProfile(f.profile.id),
      permissionPolicy: { approvalPolicy: "on-failure", sandbox: "workspace-write" },
    });
    const session = f.createSession();
    const first = await f.send(session.sessionKey, "approval-first");
    const raw = f.transport.hosts.get("codex");
    const approval = raw.request(
      "item/fileChange/requestApproval",
      {
        threadId: first.runtimeSessionRef.sessionId,
        turnId: first.runtimeTurnRef.turnId,
        itemId: "pending-change",
        startedAtMs: 1,
        grantRoot: null,
        reason: null,
      },
      "pending-request",
    );
    await waitUntil(
      () => f.service.workRunCoordinator.getRun(first.id).status === "waiting_approval",
      1000,
      "approval",
    );
    await rpc(f, "chat.session.permission.set", { sessionKey: session.sessionKey, mode: "full" });
    assert.equal(f.service.workRunCoordinator.getRun(first.id).status, "waiting_approval");
    const old = f;
    await old.close({ remove: false });
    await approval;
    f = await openHandoffFixture({ root: old.root, transport: old.transport });
    await f.service.workRunCoordinator.waitForIdle(first.id);
    const restored = f.service.workRunCoordinator.getRun(first.id);
    assert.notEqual(restored.errorCode, "EXECUTION_BINDING_INVALID");
    assert.equal(raw.turnStartCalls, 1, "restart never replays the prompt");
  } finally {
    await f.close();
  }
});
