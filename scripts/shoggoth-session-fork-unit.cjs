"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { webcrypto } = crypto;
const { createRequire } = require("node:module");

const { resolveServicePaths } = require("../app/agent-service/paths");
const { ChatSessionStore } = require("../app/agent-service/chat-session-store");
const { TranscriptStore } = require("../app/agent-service/transcript-store");
const { createChatServiceController } = require("../app/agent-service/chat-service-controller");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");

const uiRequire = createRequire(path.resolve(__dirname, "../app/manage-ui/package.json"));

function makeFixture() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-session-fork-"));
  const paths = resolveServicePaths({
    trustedRoot: temp,
    stateRoot: path.join(temp, "state"),
    profileRoot: path.join(temp, "profile"),
    cacheRoot: path.join(temp, "cache"),
  });
  const profileId = "agent-1";
  const bindingId = "11111111-1111-4111-8111-111111111111";
  const binding = {
    id: bindingId,
    profileId,
    runtime: "codex",
    runtimeAccountId: "acct-1",
    enabled: true,
  };
  const profile = {
    id: profileId,
    name: "Test Agent",
    enabled: true,
    runtime: "codex",
    defaultCwd: path.join(temp, "workspace"),
    workspaceDir: path.join(temp, "workspace"),
    defaultRuntimeBindingId: bindingId,
    defaultModelRef: { providerId: "openai", modelId: "gpt-5" },
  };
  fs.mkdirSync(profile.workspaceDir, { recursive: true });

  const chatSessionStore = new ChatSessionStore({
    paths,
    getProfileBinding: () => binding,
    acquireWriterLease: () => ({ release() {} }),
  }).open();
  const transcriptStore = new TranscriptStore({ paths });
  transcriptStore.open();
  const controller = createChatServiceController({
    paths,
    cursorSecret: Buffer.alloc(32, 7),
    productStore: {
      listAgentProfiles: () => [profile],
      getAgentProfile: (id) => (id === profileId ? profile : null),
    },
    chatSessionStore,
    coordinator: {
      listRuns: () => [],
      getRun: () => null,
      send: () => { throw new Error("unexpected send"); },
      subscribeRun: () => () => {},
    },
    transcriptStore,
  });

  let seq = 1;
  const createSourceSession = () => {
    const session = chatSessionStore.createSession({
      operationId: `op-create-${seq++}`,
      profileId,
      workspace: null,
      createdAt: Date.now(),
    });
    transcriptStore.ensureSession({ profileId, sessionId: session.id });
    return session;
  };
  const appendMsg = (session, kind, content) => transcriptStore.appendEvent({
    profileId,
    sessionId: session.id,
    id: crypto.randomUUID(),
    kind,
    runId: null,
    occurredAt: Date.now() + seq++,
    content,
  });

  return {
    temp,
    profile,
    chatSessionStore,
    transcriptStore,
    controller,
    createSourceSession,
    appendMsg,
    cleanup() {
      try { transcriptStore.close(); } catch {}
      try { chatSessionStore.close(); } catch {}
      fs.rmSync(temp, { recursive: true, force: true });
    },
  };
}

test("chat.session.fork copies strictly preceding events, keeps original immutable, and returns forkSource + editor payload", async () => {
  const f = makeFixture();
  try {
    await f.controller.open();
    const sourceSession = f.createSourceSession();

    const u1 = f.appendMsg(sourceSession, "user", { text: "First prompt" });
    const a1 = f.appendMsg(sourceSession, "assistant", { text: "First reply" });
    const smallBase64 = Buffer.from("hello-img").toString("base64");
    const u2 = f.appendMsg(sourceSession, "user", {
      text: "Second prompt to edit",
      attachments: [{ mimeType: "image/png", data: smallBase64 }],
    });
    const a2 = f.appendMsg(sourceSession, "assistant", { text: "Second reply" });

    const originalEventsBefore = f.transcriptStore.listEvents(f.profile.id, sourceSession.id);
    assert.equal(originalEventsBefore.length, 4);

    const forked = await f.controller.handle("chat.session.fork", {
      operationId: "op-fork-1",
      sessionKey: sourceSession.sessionKey,
      entryId: u2.id,
      createdAt: Date.now(),
    });

    assert.ok(forked.session && forked.session.sessionKey !== sourceSession.sessionKey);
    assert.deepEqual(forked.session.forkSource, {
      sessionKey: sourceSession.sessionKey,
      entryId: u2.id,
    });
    assert.equal(forked.editorText, "Second prompt to edit");
    assert.equal(Boolean(forked.attachmentsOmitted), false);
    assert.deepEqual(forked.editorAttachments, [{ mimeType: "image/png", data: smallBase64 }]);

    // Verify forked session transcript has ONLY u1 and a1 (strictly preceding u2).
    const forkedSession = f.chatSessionStore.getSession(forked.session.sessionKey);
    assert.ok(forkedSession);
    assert.deepEqual(forkedSession.forkSource, {
      sessionKey: sourceSession.sessionKey,
      entryId: u2.id,
    });
    const forkedEvents = f.transcriptStore.listEvents(f.profile.id, forkedSession.id);
    assert.equal(forkedEvents.length, 2);
    assert.equal(forkedEvents[0].kind, "user");
    assert.equal(forkedEvents[0].content.text, "First prompt");
    assert.equal(forkedEvents[1].kind, "assistant");
    assert.equal(forkedEvents[1].content.text, "First reply");
    assert.equal(a1.content.text, "First reply");
    assert.equal(a2.content.text, "Second reply");
    assert.equal(u1.content.text, "First prompt");

    // Verify original session transcript is completely unchanged.
    const originalEventsAfter = f.transcriptStore.listEvents(f.profile.id, sourceSession.id);
    assert.equal(originalEventsAfter.length, 4);
    assert.deepEqual(
      originalEventsAfter.map((e) => e.id),
      originalEventsBefore.map((e) => e.id),
    );
  } finally {
    f.cleanup();
  }
});

test("chat.session.fork omits oversized attachments and rejects invalid targets", async () => {
  const f = makeFixture();
  try {
    await f.controller.open();
    const sourceSession = f.createSourceSession();

    // 12 attachments exceeds FORK_ATTACHMENT_MAX_COUNT (10); extras must be omitted.
    const small = Buffer.from("img").toString("base64");
    const manyAttachments = Array.from({ length: 12 }, () => ({ mimeType: "image/png", data: small }));
    const uBig = f.appendMsg(sourceSession, "user", {
      text: "Prompt with 12 images",
      attachments: manyAttachments,
    });
    const a1 = f.appendMsg(sourceSession, "assistant", { text: "Reply" });

    const res = await f.controller.handle("chat.session.fork", {
      operationId: "op-fork-limits",
      sessionKey: sourceSession.sessionKey,
      entryId: uBig.id,
      createdAt: Date.now(),
    });
    assert.equal(res.editorText, "Prompt with 12 images");
    assert.equal(res.editorAttachments.length, 10);
    assert.equal(res.attachmentsOmitted, true);

    // Reject unknown session.
    await assert.rejects(
      () => f.controller.handle("chat.session.fork", {
        operationId: "op-fork-missing",
        sessionKey: "00000000-0000-4000-8000-000000000000",
        entryId: uBig.id,
        createdAt: Date.now(),
      }),
      (err) => err && err.code === "CHAT_SESSION_NOT_FOUND",
    );

    // Reject assistant entryId (must target a persisted user message).
    await assert.rejects(
      () => f.controller.handle("chat.session.fork", {
        operationId: "op-fork-asst",
        sessionKey: sourceSession.sessionKey,
        entryId: a1.id,
        createdAt: Date.now(),
      }),
      (err) => err && err.code === "CHAT_SESSION_INVALID",
    );
  } finally {
    f.cleanup();
  }
});

test("ShoggothBackend.describeSession and forkSessionAtEntry project methods and forkSource", async () => {
  const f = makeFixture();
  try {
    await f.controller.open();
    const sourceSession = f.createSourceSession();
    const u1 = f.appendMsg(sourceSession, "user", { text: "Hello backend" });
    f.appendMsg(sourceSession, "assistant", { text: "Hi there" });

    const backend = new ShoggothBackend({
      id: "shoggoth",
      name: "Shoggoth",
    });
    backend._sessionTarget = (key) => {
      const sessionKey = String(key).replace(/^agent:[^:]+:/, "");
      const session = f.chatSessionStore.getSession(sessionKey);
      return {
        profile: f.profile,
        agentId: f.profile.id,
        sessionKey,
        session,
      };
    };
    backend._call = async (method, params) => f.controller.handle(method, params);

    const canonicalSourceKey = `agent:${f.profile.id}:${sourceSession.sessionKey}`;
    const desc = await backend.describeSession(f.profile.id, canonicalSourceKey);
    assert.equal(desc.supported, true);
    assert.equal(desc.methods["sessions.describe"], true);
    assert.equal(desc.methods["sessions.fork"], true);
    assert.equal(desc.session.forkSource, undefined);

    const forked = await backend.forkSessionAtEntry(f.profile.id, canonicalSourceKey, u1.id);
    assert.equal(forked.supported, true);
    assert.equal(forked.methods["sessions.fork"], true);
    assert.ok(forked.sessionKey && forked.sessionKey.startsWith(`agent:${f.profile.id}:`));
    assert.equal(forked.editorText, "Hello backend");

    const forkedDesc = await backend.describeSession(f.profile.id, forked.sessionKey);
    assert.equal(forkedDesc.supported, true);
    assert.equal(forkedDesc.methods["sessions.fork"], true);
    assert.deepEqual(forkedDesc.session.forkSource, {
      sessionKey: canonicalSourceKey,
      entryId: u1.id,
    });
  } finally {
    f.cleanup();
  }
});

test("sessionAdvancedModel.forkEntryIdAt supports user messages and walks back from completed assistant messages", () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "session-advanced-model-"));
  try {
    if (!globalThis.crypto) globalThis.crypto = webcrypto;
    const outFile = path.join(temp, "model.cjs");
    uiRequire("esbuild").buildSync({
      entryPoints: [path.resolve(__dirname, "../app/manage-ui/src/pages/chat-session-advanced/sessionAdvancedModel.ts")],
      outfile: outFile,
      bundle: true,
      platform: "node",
      format: "cjs",
    });
    const model = require(outFile);
    const methods = {
      "environments.list": false,
      "sessions.describe": true,
      "sessions.branches.list": false,
      "sessions.fork": true,
    };

    const transcript = [
      { role: "user", id: "u-1" },
      { role: "assistant", id: "a-1" },
      { role: "user", id: "u-cron", automation: "cron" },
      { role: "assistant", id: "a-cron" },
      { role: "user", id: "u-2" },
      { role: "assistant", id: "a-2-pending", pending: true },
      { role: "assistant", id: "a-2-done" },
    ];

    assert.equal(model.forkEntryIdAt(transcript, 0, methods), "u-1");
    assert.equal(model.forkEntryIdAt(transcript, 1, methods), "u-1", "assistant resolves to preceding user");
    assert.equal(model.forkEntryIdAt(transcript, 2, methods), null, "cron user message cannot fork");
    assert.equal(model.forkEntryIdAt(transcript, 3, methods), null, "assistant after cron user cannot fork");
    assert.equal(model.forkEntryIdAt(transcript, 4, methods), "u-2");
    assert.equal(model.forkEntryIdAt(transcript, 5, methods), null, "pending assistant cannot fork");
    assert.equal(model.forkEntryIdAt(transcript, 6, methods), "u-2", "completed assistant resolves to u-2");
    assert.equal(model.forkEntryIdAt(transcript, 6, { ...methods, "sessions.fork": false }), null);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
