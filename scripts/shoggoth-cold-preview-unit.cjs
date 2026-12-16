#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const { createRequire } = require("node:module");

const { resolveServicePaths } = require("../app/agent-service/paths");
const { createAgentService } = require("../app/agent-service/server");
const { GroupChatStore } = require("../app/agent-service/group-chat-store");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { createShoggothColdPreview } = require("../app/core/shoggoth-cold-preview");

function makeTempRoot(prefix) {
  const root = fs.mkdtempSync(path.join("/private/tmp", prefix));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  return { root, paths, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

function makePlainBroker() {
  return {
    open() {},
    close() {},
    loadOrCreateForService() {
      return Promise.reject(new Error("unused"));
    },
    async encrypt(buf) {
      return Buffer.from(buf);
    },
    async decrypt(buf) {
      return Buffer.from(buf);
    },
  };
}

function snapshotTree(dir) {
  const entries = [];
  const walk = (current) => {
    if (!fs.existsSync(current)) return;
    for (const name of fs.readdirSync(current).sort()) {
      const full = path.join(current, name);
      const stat = fs.lstatSync(full);
      const rel = path.relative(dir, full);
      entries.push(
        `${rel}:${stat.isDirectory() ? "d" : "f"}:${stat.size}:${Math.trunc(stat.mtimeMs)}`,
      );
      if (stat.isDirectory()) walk(full);
    }
  };
  walk(dir);
  return entries;
}

async function seedAuthoritativeState(paths) {
  const runtimePool = { get() {}, async stopAll() {} };
  const service = createAgentService({ paths, cryptoBroker: makePlainBroker(), runtimePool });
  await service.start();
  try {
    const profile = service.productStore.listAgentProfilesReadOnly().find((item) => item.enabled);
    assert.ok(profile, "default enabled profile should exist");
    const session = service.chatSessionStore
      .listSessions()
      .find((item) => item.profileId === profile.id && item.status !== "archived");
    assert.ok(session, "default session should exist");

    const baseTs = Date.now() - 100_000;
    for (let i = 0; i < 65; i += 1) {
      service.transcriptStore.appendEvent({
        profileId: profile.id,
        sessionId: session.id,
        id: `seed-ev-${i}`,
        runId: `seed-run-${Math.floor(i / 2)}`,
        kind: i % 2 === 0 ? "user" : "assistant",
        occurredAt: baseTs + i * 100,
        contextExcluded: false,
        content: { text: `seed-message-${i}` },
      });
    }

    const { groupId } = service.groupChatStore.createGroup({
      operationId: "op-seed-group-1",
      name: "Cold Preview Group",
      purpose: "Verify read-only startup preview",
      members: [
        {
          backendId: "shoggoth",
          agentId: profile.agentId,
          profileId: profile.id,
          displayName: profile.name,
        },
        {
          backendId: "openclaw",
          agentId: "peer-agent-2",
          profileId: null,
          displayName: "Peer Agent",
        },
      ],
    });
    service.groupChatStore.appendUserMessage({
      groupId,
      clientMessageId: "client-msg-seed-1",
      body: "hello group cold preview",
      mentionMemberIds: [],
    });

    const companion = service.chatSessionStore.createSession({
      operationId: "screen-companion-cold-start",
      profileId: profile.id,
      permissionMode: "default",
      workspace: paths.defaultWorkspaceDir,
      createdAt: baseTs + 80_000,
    });
    // Also create a background-task child session and confirm cold preview hides it
    const childSession = service.chatSessionStore.createSession({
      operationId: "op-bg-child-session-1",
      profileId: profile.id,
      permissionMode: "default",
      workspace: paths.defaultWorkspaceDir,
      createdAt: baseTs + 90_000,
    });
    const bgDir = path.join(paths.stateDir, "background-tasks");
    fs.mkdirSync(bgDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(bgDir, "index-v1.json"),
      JSON.stringify({
        version: 1,
        tasks: [{ id: "bgt-" + "a".repeat(48), childSessionKey: childSession.sessionKey }],
      }),
      { mode: 0o600 },
    );

    return {
      profile,
      session,
      bgChildGatewayKey: `agent:${profile.agentId}:${childSession.sessionKey}`,
      companionKey: `agent:${profile.agentId}:${companion.sessionKey}`,
      gatewayKey: `agent:${profile.agentId}:${session.sessionKey}`,
      groupId,
    };
  } finally {
    await service.stop({ notify: false });
  }
}

test("ShoggothBackend coldPreview serves agents, sessions, paginated history, and group chats read-only during starting, then seamlessly hands off to live Service", async () => {
  const { root, paths, cleanup } = makeTempRoot("shog-cold-preview-e2e-");
  let liveService = null;
  let backend = null;
  try {
    const seeded = await seedAuthoritativeState(paths);
    const beforeFiles = snapshotTree(root);

    const registry = new BackendRegistry();
    backend = new ShoggothBackend({
      paths,
      coldPreview: true,
      readinessIntervalMs: 25,
      readinessTimeoutMs: 10_000,
    });
    registry.register(backend);
    registry.setInspirationOwner(backend);

    let readyNotified = 0;
    const startPromise = backend.start({
      onPartialReady: () => {
        readyNotified += 1;
      },
    });

    // Immediately while Service has NOT started yet:
    const statusBefore = await backend.getStatus();
    assert.equal(statusBefore.connected, false);
    assert.equal(statusBefore.info.state, "starting");
    assert.equal(statusBefore.info.starting, true);
    assert.deepEqual(statusBefore.info.readyAgentIds, []);
    assert.equal(
      backend.ownsAgentId(seeded.profile.agentId),
      false,
      "must not own agent for writes during cold preview",
    );
    assert.equal(
      backend.getChatCacheScope(seeded.gatewayKey),
      null,
      "native history must never persist to browser cache",
    );

    const agentSnap = registry.aggregateAgentSnapshot();
    assert.equal(
      agentSnap.agents.some((a) => a.id === seeded.profile.agentId),
      true,
    );
    assert.deepEqual(agentSnap.incompleteBackends, ["shoggoth"]);

    const sessionSnap = registry.aggregateSessionSnapshot();
    assert.equal(
      sessionSnap.rows.find((row) => row.key === seeded.companionKey)?.source,
      "companion",
    );
    assert.equal(
      sessionSnap.rows.some((r) => r.key === seeded.gatewayKey),
      true,
    );
    assert.equal(
      sessionSnap.rows.some((r) => r.key === seeded.bgChildGatewayKey),
      false,
      "background-task child sessions must stay hidden during cold preview",
    );
    assert.deepEqual(sessionSnap.incompleteBackends, ["shoggoth"]);

    // Paged direct chat history returns immediately with provisional: true
    const first = await registry.getChatHistoryPage(seeded.gatewayKey, { limit: 25 });
    assert.equal(first.observer, backend);
    assert.equal(first.payload.provisional, true);
    assert.equal(first.payload.hasMore, true);
    assert.ok(typeof first.payload.nextCursor === "string" && first.payload.nextCursor.length > 0);
    assert.equal(first.payload.messages.length, 25);
    assert.equal(first.payload.messages.at(-1).content[0].text, "seed-message-64");

    // Earlier page also works strictly read-only during cold preview
    const second = await registry.getChatHistoryPage(seeded.gatewayKey, {
      limit: 25,
      cursor: first.payload.nextCursor,
    });
    assert.equal(second.payload.provisional, true);
    assert.equal(second.payload.messages.length, 25);
    assert.equal(second.payload.messages.at(-1).content[0].text, "seed-message-39");

    // Group chat list / detail / messages work strictly read-only during cold preview
    const groups = await registry.listGroupChats({ includeArchived: false });
    assert.equal(
      groups.groups.some((entry) => entry.group.id === seeded.groupId),
      true,
    );
    const groupDetail = await registry.getGroupChat(seeded.groupId);
    assert.equal(groupDetail.group.name, "Cold Preview Group");
    const groupHistory = await registry.listGroupChatMessages(seeded.groupId, { limit: 20 });
    assert.equal(
      groupHistory.messages.some((msg) => msg.body === "hello group cold preview"),
      true,
    );

    // Zero disk writes occurred during the entire cold preview window
    const afterColdPreviewFiles = snapshotTree(root);
    assert.deepEqual(
      afterColdPreviewFiles,
      beforeFiles,
      "cold preview must perform zero disk writes",
    );

    // Now boot the real Agent Service in the background
    liveService = createAgentService({
      paths,
      cryptoBroker: makePlainBroker(),
      runtimePool: { get() {}, async stopAll() {} },
    });
    await liveService.start();

    const started = await startPromise;
    assert.equal(started, true, "backend.start() must succeed once live Service boots");
    assert.equal(readyNotified, 1);
    assert.equal(
      backend._coldPreview,
      null,
      "cold preview must be closed and discarded on started",
    );
    assert.equal(backend.ownsAgentId(seeded.profile.agentId), true);
    assert.equal(backend.getChatCacheScope(seeded.gatewayKey)?.memoryOnly, true);
    assert.equal(
      registry.aggregateSessionSnapshot().rows.find((row) => row.key === seeded.companionKey)
        ?.source,
      "companion",
    );

    // Live history replaces cold preview with non-provisional authoritative page & distinct sourceId
    const liveFirst = await registry.getChatHistoryPage(seeded.gatewayKey, { limit: 25 });
    assert.equal(liveFirst.payload.provisional, undefined);
    assert.notEqual(liveFirst.payload.sourceId, first.payload.sourceId);
    assert.equal(liveFirst.payload.messages.at(-1).content[0].text, "seed-message-64");

    // Stale cold-preview cursor is cleanly rejected as CHAT_HISTORY_CURSOR_INVALID by live Service
    await assert.rejects(
      () =>
        registry.getChatHistoryPage(seeded.gatewayKey, {
          limit: 25,
          cursor: first.payload.nextCursor,
        }),
      { code: "CHAT_HISTORY_CURSOR_INVALID" },
    );
  } finally {
    if (backend) await backend.stop().catch(() => {});
    if (liveService) await liveService.stop({ notify: false }).catch(() => {});
    cleanup();
  }
});

test("coldPreview fail-closed boundaries: opt-in default off, existing service.sock skipped, partial tail/missing manifest rejected, GroupChatStore readOnly rejects writes", async () => {
  const { paths, cleanup } = makeTempRoot("shog-cold-preview-safety-");
  let backendDefault = null;
  let backendWarm = null;
  let backendCorrupt = null;
  try {
    const seeded = await seedAuthoritativeState(paths);

    // 1. Default (without coldPreview: true) keeps existing behavior unchanged
    backendDefault = new ShoggothBackend({
      paths,
      readinessIntervalMs: 50,
      readinessTimeoutMs: 2_000,
    });
    void backendDefault.start();
    assert.deepEqual(backendDefault.getAgents(), []);
    assert.deepEqual(backendDefault.getSessionRows(), []);
    await backendDefault.stop();

    // 2. GroupChatStore({ readOnly: true }) reads cleanly and rejects all writes
    const roGroups = new GroupChatStore({ paths, readOnly: true }).openReadOnly();
    assert.equal(roGroups.listGroups({ includeArchived: false }).length, 1);
    assert.throws(
      () =>
        roGroups.createGroup({
          operationId: "op-deny",
          name: "Must Fail",
          purpose: "",
          members: [
            {
              backendId: "shoggoth",
              agentId: seeded.profile.agentId,
              profileId: seeded.profile.id,
              displayName: seeded.profile.name,
              internalSessionKey: "int-deny-1",
            },
            {
              backendId: "openclaw",
              agentId: "peer-deny-2",
              displayName: "Peer Deny",
              internalSessionKey: "int-deny-2",
            },
          ],
        }),
      { code: "GROUP_CHAT_UNAVAILABLE" },
    );
    roGroups.close();

    // 3. Existing service.sock (warm launch or crash leftover) skips cold preview
    fs.mkdirSync(path.dirname(paths.socketPath), { recursive: true, mode: 0o700 });
    fs.writeFileSync(paths.socketPath, "", { mode: 0o600 });
    backendWarm = new ShoggothBackend({
      paths,
      coldPreview: true,
      readinessIntervalMs: 50,
      readinessTimeoutMs: 2_000,
    });
    void backendWarm.start();
    assert.deepEqual(
      backendWarm.getAgents(),
      [],
      "must skip cold preview when service.sock exists",
    );
    await backendWarm.stop();
    fs.unlinkSync(paths.socketPath);

    // 4. Unsettled partial crash tail fails closed (returns null)
    const transcriptDir = path.join(
      paths.agentsDir,
      seeded.profile.id,
      "transcripts",
      seeded.session.id,
    );
    const eventsPath = path.join(transcriptDir, "events.jsonl");
    const originalEvents = fs.readFileSync(eventsPath);
    fs.appendFileSync(eventsPath, '{"partial":true', "utf8");
    const previewPartial = createShoggothColdPreview({
      paths,
      compareProfiles: (a, b) => a.createdAt - b.createdAt,
      runtimeAccountReferenceCounts: () => new Map(),
      profileToAgent: (p) => ({ id: p.agentId, name: p.name }),
      profileAtRuntimeBinding: (p) => p,
      sessionToRow: (p, s) => ({
        key: `agent:${p.agentId}:${s.sessionKey}`,
        updatedAt: s.updatedAt,
      }),
      parseGatewaySessionKey: (k) => {
        const [, agentId, ...rest] = String(k).split(":");
        return { agentId, sessionKey: rest.join(":") };
      },
      reassembleHistory: (items) => items,
      projectNativeHistory: (items) => items,
    });
    assert.ok(previewPartial, "preview itself still opens for other settled sessions");
    assert.equal(
      previewPartial.getHistoryPage(seeded.gatewayKey, { limit: 25 }, {}),
      null,
      "partial crash tail must fail closed to null",
    );
    previewPartial.close();
    fs.writeFileSync(eventsPath, originalEvents);

    // 5. Missing manifest fails closed (returns null)
    const manifestPath = path.join(transcriptDir, "manifest.json");
    const originalManifest = fs.readFileSync(manifestPath);
    fs.unlinkSync(manifestPath);
    backendCorrupt = new ShoggothBackend({
      paths,
      coldPreview: true,
      readinessIntervalMs: 50,
      readinessTimeoutMs: 2_000,
    });
    void backendCorrupt.start();
    const preview = backendCorrupt._ensureColdPreview();
    assert.ok(preview);
    assert.equal(
      preview.getHistoryPage(seeded.gatewayKey, { limit: 25 }, backendCorrupt),
      null,
      "missing manifest must fail closed to null",
    );
    await backendCorrupt.stop();
    fs.writeFileSync(manifestPath, originalManifest);
  } finally {
    if (backendDefault) await backendDefault.stop().catch(() => {});
    if (backendWarm) await backendWarm.stop().catch(() => {});
    if (backendCorrupt) await backendCorrupt.stop().catch(() => {});
    cleanup();
  }
});

test("chatHistoryPager + chatHistoryRuntime revalidate provisional cold-preview pages when Agent becomes ready without ever writing persistent cache", async () => {
  const uiRequire = createRequire(path.resolve(__dirname, "../app/manage-ui/package.json"));
  const temp = fs.mkdtempSync(path.join("/private/tmp", "shog-pager-prov-"));
  try {
    uiRequire("esbuild").buildSync({
      entryPoints: [path.resolve(__dirname, "../app/manage-ui/src/lib/chatHistoryPager.ts")],
      outfile: path.join(temp, "pager.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
    });
    uiRequire("esbuild").buildSync({
      entryPoints: [path.resolve(__dirname, "../app/manage-ui/src/lib/chatHistoryRuntime.ts")],
      outfile: path.join(temp, "runtime.cjs"),
      bundle: true,
      platform: "node",
      format: "cjs",
    });
    const { createChatHistoryPager } = require(path.join(temp, "pager.cjs"));
    const { createChatHistoryController } = require(path.join(temp, "runtime.cjs"));

    const sessionKey = "agent:native-alpha:main";
    let mode = "cold-preview";
    let putCachedCalls = 0;
    const commits = [];
    let onCommit = null;
    const waitNextCommit = () =>
      new Promise((resolve) => {
        onCommit = resolve;
      });

    const makeRows = (count, prefix) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${prefix}-${i}`,
        role: i % 2 === 0 ? "user" : "assistant",
        content: [{ type: "text", text: `${prefix}-msg-${i}` }],
      }));
    const coldLatest = makeRows(50, "cold-latest");
    const liveLatest = makeRows(50, "live-latest");

    const pager = createChatHistoryPager({
      id: (row) => row.id,
      window: (messages, count) => ({
        start: Math.max(0, messages.length - count),
        count: messages.length,
        needsEarlier: false,
      }),
      request: async (_key, cursor) => {
        if (mode === "cold-preview") {
          return {
            messages: coldLatest,
            hasMore: true,
            nextCursor: "cold-cursor-1",
            sourceId: "cold-preview:source-1",
            provisional: true,
          };
        }
        if (cursor === "cold-cursor-1") {
          throw Object.assign(new Error("cursor invalid"), { code: "CHAT_HISTORY_CURSOR_INVALID" });
        }
        return {
          messages: liveLatest,
          hasMore: false,
          nextCursor: null,
          sourceId: "live:source-2",
        };
      },
    });

    const controller = createChatHistoryController({
      backendOfSession: () => "shoggoth",
      agentOfSession: () => "native-alpha",
      getCacheScope: async () =>
        mode === "cold-preview" ? null : { scope: "a".repeat(64), memoryOnly: true },
      getCached: async () => null,
      putCached: async () => {
        putCachedCalls += 1;
      },
      deleteCached: async () => {},
      clearCachedExcept: async () => {},
      prepare: async (_key, raw) => raw,
      requestCanonical: (key) => pager.refresh(key),
      latestWindow: pager.latestWindow,
      releaseCanonical: (raw) => pager.release(raw),
      isInFlight: () => false,
      commitOpen: () => {},
      commitCanonical: (key, msgs, raw) => {
        const provisional = pager.isProvisional(raw);
        assert.equal(pager.commit(raw), true);
        const entry = { key, count: msgs.length, provisional, sourceId: pager.current?.sourceId };
        commits.push(entry);
        if (provisional) controller.markNeedsRevalidate(key);
        const notify = onCommit;
        onCommit = null;
        notify?.(entry);
      },
      commitFailure: (_key, error) => {
        throw error;
      },
    });

    // 1. Open during cold-preview -> commits provisional history immediately, never writes cache
    pager.reset(sessionKey);
    const firstCommit = waitNextCommit();
    await controller.open(sessionKey);
    await firstCommit;
    assert.equal(commits.length, 1);
    assert.equal(commits[0].provisional, true);
    assert.equal(commits[0].sourceId, "cold-preview:source-1");
    assert.equal(pager.current?.provisional, true);
    assert.equal(putCachedCalls, 0);

    // 2. If user clicks "earlier" right as backend switches from cold-preview to live,
    //    pager recovers seamlessly from CHAT_HISTORY_CURSOR_INVALID without throwing
    mode = "live";
    const recovered = await pager.earlier(sessionKey);
    assert.equal(pager.isProvisional(recovered), false);
    assert.equal(pager.sourceOf(recovered), "live:source-2");
    pager.release(recovered);

    // 3. When Agent becomes ready, revalidateReady() triggers silent live refresh!
    const secondCommit = waitNextCommit();
    await controller.revalidateReady(["native-alpha"]);
    await secondCommit;
    assert.equal(commits.length, 2);
    assert.equal(commits[1].provisional, false);
    assert.equal(commits[1].sourceId, "live:source-2");
    assert.equal(commits[1].count, 50);
    assert.equal(pager.current?.provisional, false);
    assert.equal(putCachedCalls, 0, "native history must never persist to IndexedDB");
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
});
