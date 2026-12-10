#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { HermesBackend } = require("../app/core/hermes-backend");
const { ChatSessionStore } = require("../app/agent-service/chat-session-store");
const { TranscriptStore } = require("../app/agent-service/transcript-store");
const { SessionBoardStore } = require("../app/agent-service/session-board-store");
const { ShoggothPageStore } = require("../app/agent-service/page-store");
const { PermissionEngine } = require("../app/agent-service/permission-engine");
const { resolveServicePaths } = require("../app/agent-service/paths");

const tests = [];
function test(name, fn) {
  tests.push({ name, fn });
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("ShoggothBackend parity: environments, describe, branches, fork, board, canvas pin, html widget, and standing grants", async () => {
  const tmpDir = makeTempDir("shoggoth-parity-");
  try {
    const paths = resolveServicePaths({
      userDataRoot: tmpDir,
      cacheRoot: path.join(tmpDir, "cache"),
    });
    const sessionStore = new ChatSessionStore({ paths });
    const transcriptStore = new TranscriptStore({ paths });
    const boardStore = new SessionBoardStore({ storageDir: path.join(paths.stateDir, "session-boards") });
    const pageStore = new ShoggothPageStore({
      storageDir: path.join(paths.stateDir, "pages"),
      compiler: {
        compile: async (source) => ({
          ok: true,
          compiledJs: "export default function Page() { return null; }",
          metadata: { title: "Metrics Dashboard", summary: "Live local metrics summary", width: "column", lang: "en" },
          referencedAssets: [],
          durationMs: 1,
          source,
        }),
        close: async () => {},
      },
    });
    const toolsByName = new Map([
      ["workspace_read", { name: "workspace_read", description: "Read workspace files", risk: "read", enabled: true }],
      ["shell_exec", { name: "shell_exec", description: "Execute shell command", risk: "confirm", enabled: true }],
    ]);
    const toolRegistry = {
      revision: 1,
      get: (name) => toolsByName.get(name) || null,
      list: () => [...toolsByName.values()],
    };
    const permissionEngine = new PermissionEngine({
      paths,
      toolRegistry,
    });

    sessionStore.open();
    await transcriptStore.open();
    boardStore.open();
    pageStore.open();
    permissionEngine.open(["default"]);

    // Seed a standing grant ("allow" override) for profile "default"
    permissionEngine.setProfileOverride("default", "shell_exec", "allow", permissionEngine.revision);

    // Seed a parent session + 3 transcript events (user -> assistant -> user)
    const baseNow = Date.now();
    const rootSession = sessionStore.createSession({
      operationId: "op-create-root",
      profileId: "default",
      workspace: tmpDir,
      createdAt: baseNow,
    });
    transcriptStore.ensureSession({ profileId: "default", sessionId: rootSession.id });
    const ev1 = transcriptStore.appendEvent({
      profileId: "default",
      sessionId: rootSession.id,
      id: "ev-user-1",
      runId: null,
      kind: "user",
      content: "Hello Shoggoth",
      runtimeRef: null,
      contextExcluded: false,
      occurredAt: baseNow + 100,
    });
    transcriptStore.appendEvent({
      profileId: "default",
      sessionId: rootSession.id,
      id: "ev-assistant-1",
      runId: null,
      kind: "assistant",
      content: "Hello! How can I help?",
      runtimeRef: null,
      contextExcluded: false,
      occurredAt: baseNow + 200,
    });
    const ev3 = transcriptStore.appendEvent({
      profileId: "default",
      sessionId: rootSession.id,
      id: "ev-user-2",
      runId: null,
      kind: "user",
      content: "Fork from this prompt",
      runtimeRef: null,
      contextExcluded: false,
      occurredAt: baseNow + 300,
    });
    assert.ok(ev1 && ev3);

    // Seed a canvas page in ShoggothPageStore
    const savedPage = await pageStore.savePage({
      id: "metrics-canvas",
      badge: "Canvas",
      source: `export const meta = { title: "Metrics Dashboard", summary: "Live local metrics summary" };
export default function Page() { return <div>Metrics</div>; }`,
    });
    assert.equal(savedPage.ok, true);
    assert.equal(savedPage.page.id, "metrics-canvas");

    // In-process RPC router mirroring app/agent-service/server.js handlers
    const extractText = (content) => (typeof content === "string" ? content : "");
    const backend = new ShoggothBackend({
      paths,
      runtimeCliAuth: [
        {
          runtime: "codex",
          name: "Codex CLI",
          binaryPath: "/usr/local/bin/codex",
          runtimeAccountId: "codex-native",
          accountHome: tmpDir,
          processHome: tmpDir,
          homeEnv: null,
          accountKind: "native-user",
          credentialProbe: "runtime",
          credentialFile: null,
          loginArgs: ["login"],
          logoutArgs: ["logout"],
          docsUrl: "https://example.com/codex",
        },
      ],
      requestService: async (_paths, req) => {
        const p = req.params || {};
        if (req.method === "chat.session.describe") {
          const session = sessionStore.getSession(p.sessionKey);
          if (!session) return { session: null };
          const events = transcriptStore.listEvents(session.profileId, session.id);
          const activeLeafEntryId = events.length ? events[events.length - 1].id : undefined;
          const last = [...events].reverse().find((e) => e.kind === "user" || e.kind === "assistant");
          return {
            session,
            activeLeafEntryId,
            lastMessagePreview: last ? extractText(last.content) : undefined,
          };
        }
        if (req.method === "chat.session.branches.list") {
          const session = sessionStore.getSession(p.sessionKey);
          if (!session) return { branches: [] };
          const all = sessionStore.listProfileSessions(session.profileId);
          const byKey = new Map(all.map((s) => [s.sessionKey, s]));
          const findRoot = (item) => {
            let cur = item;
            const seen = new Set();
            while (cur?.parentSessionKey && byKey.has(cur.parentSessionKey) && !seen.has(cur.sessionKey)) {
              seen.add(cur.sessionKey);
              cur = byKey.get(cur.parentSessionKey);
            }
            return cur?.sessionKey || item.sessionKey;
          };
          const rootKey = findRoot(session);
          const branches = all
            .filter((s) => findRoot(s) === rootKey)
            .map((s) => {
              const events = transcriptStore.listEvents(s.profileId, s.id);
              const updatedMs = typeof s.updatedAt === "number" ? s.updatedAt : s.createdAt;
              return {
                leafEntryId: events.length ? events[events.length - 1].id : s.sessionKey,
                headline: s.title || s.sessionKey,
                messageCount: events.filter((e) => e.kind === "user" || e.kind === "assistant").length,
                ...(Number.isFinite(updatedMs) ? { updatedAt: new Date(updatedMs).toISOString() } : {}),
                active: s.sessionKey === session.sessionKey,
              };
            });
          return { branches };
        }
        if (req.method === "chat.session.fork") {
          const source = sessionStore.getSession(p.sessionKey);
          const targetEvent = transcriptStore.getEvent(source.profileId, source.id, p.entryId);
          const forkedSession = sessionStore.createSession({
            operationId: p.operationId,
            profileId: source.profileId,
            workspace: source.workspace ?? null,
            createdAt: baseNow + 1000,
            parentSessionKey: source.sessionKey,
            forkSource: { sessionKey: source.sessionKey, entryId: p.entryId },
          });
          transcriptStore.clonePrefix({
            profileId: source.profileId,
            sourceSessionId: source.id,
            targetSessionId: forkedSession.id,
            beforeEventId: p.entryId,
          });
          return {
            session: forkedSession,
            editorText: extractText(targetEvent.content),
          };
        }
        if (req.method === "board.get") {
          return { snapshot: boardStore.getBoard(p.sessionKey) };
        }
        if (req.method === "board.update") {
          return { snapshot: boardStore.updateBoard(p.sessionKey, p.ops) };
        }
        if (req.method === "board.widget.pinCanvas") {
          const foundPage = await pageStore.getPage(p.docId);
          return boardStore.pinCanvas(p.sessionKey, {
            name: p.name,
            docId: p.docId,
            ...(p.title !== undefined ? { title: p.title } : {}),
            ...(p.placement !== undefined ? { placement: p.placement } : {}),
          }, foundPage);
        }
        if (req.method === "board.widget.grant") {
          return {
            snapshot: boardStore.decideGrant(p.sessionKey, {
              name: p.name,
              revision: p.revision,
              instanceId: p.instanceId,
              decision: p.decision,
            }),
          };
        }
        if (req.method === "board.widget.html") {
          const fetched = boardStore.getHtmlWidget(p.sessionKey, p);
          if (!fetched.ok) return { ok: false, reason: fetched.reason };
          return {
            ok: true,
            htmlBase64: fetched.html.toString("base64"),
            boardRevision: fetched.boardRevision,
            widgetIdentity: fetched.widgetIdentity,
            viewGeneration: fetched.viewGeneration,
          };
        }
        if (req.method === "permission.grants.list") {
          return { grants: permissionEngine.listStandingGrants({ limit: p.limit }) };
        }
        if (req.method === "permission.grants.revoke") {
          return permissionEngine.revokeStandingGrant(p.grantId);
        }
        throw new Error(`Unexpected RPC: ${req.method}`);
      },
      readToken: () => "test-token",
    });

    backend._state = "ready";
    backend._profilesById.set("default", {
      id: "default",
      agentId: "shoggoth",
      name: "Shoggoth Default",
      runtime: "codex",
      defaultModel: "gpt-5.4",
      enabled: true,
      workspace: tmpDir,
    });
    backend._profilesByAgent.set("shoggoth", backend._profilesById.get("default"));

    const registry = new BackendRegistry();
    registry.register(backend);
    const gatewayKey = `agent:shoggoth:${rootSession.sessionKey}`;

    // 1. listEnvironments
    const envs = await registry.listEnvironments("shoggoth");
    assert.equal(envs.supported, true);
    assert.equal(envs.methods["environments.list"], true);
    assert.equal(envs.methods["sessions.fork"], true);
    assert.ok(envs.environments.some((e) => e.id === "shoggoth:local"));
    assert.ok(envs.environments.some((e) => e.id === "shoggoth:workspace:default"));
    assert.ok(envs.environments.some((e) => e.id === "shoggoth:cli:codex"));

    // 2. describeSession
    const desc = await registry.describeSession("shoggoth", "shoggoth", gatewayKey);
    assert.equal(desc.supported, true);
    assert.equal(desc.session?.key, gatewayKey);
    assert.equal(desc.session?.activeLeafEntryId, "ev-user-2");
    assert.equal(desc.session?.lastMessagePreview, "Fork from this prompt");

    // 3. forkSessionAtEntry
    const forked = await registry.forkSessionAtEntry("shoggoth", "shoggoth", gatewayKey, "ev-user-2");
    assert.equal(forked.supported, true);
    assert.equal(forked.editorText, "Fork from this prompt");
    assert.notEqual(forked.sessionKey, gatewayKey);

    // Verify forked session description carries parentSessionKey & forkSource
    const forkedDesc = await registry.describeSession("shoggoth", "shoggoth", forked.sessionKey);
    assert.equal(forkedDesc.session?.parentSessionKey, gatewayKey);
    assert.deepEqual(forkedDesc.session?.forkSource, { sessionKey: gatewayKey, entryId: "ev-user-2" });
    assert.equal(forkedDesc.session?.activeLeafEntryId, "ev-assistant-1");

    // 4. listSessionBranches
    const branches = await registry.listSessionBranches("shoggoth", "shoggoth", forked.sessionKey);
    assert.equal(branches.supported, true);
    assert.equal(branches.branches.length, 2);
    assert.equal(branches.branches.filter((b) => b.active).length, 1);

    // 5. getSessionBoard + updateSessionBoard + pinSessionBoardCanvas + fetchSessionBoardHtmlWidget
    const emptyBoard = await registry.getSessionBoard("shoggoth", "shoggoth", gatewayKey);
    assert.equal(emptyBoard.supported, true);
    assert.equal(emptyBoard.methods["board.get"], true);
    assert.equal(emptyBoard.capabilities["board-widget-put-canvas-doc"], true);
    assert.equal(emptyBoard.snapshot?.tabs.length, 0);

    const withTab = await registry.updateSessionBoard("shoggoth", "shoggoth", gatewayKey, [
      { kind: "tab_create", tabId: "overview", title: "Overview", chatDock: "left" },
    ]);
    assert.equal(withTab.supported, true);
    assert.equal(withTab.snapshot?.tabs.length, 1);
    assert.equal(withTab.snapshot?.revision, 1);

    const pinned = await registry.pinSessionBoardCanvas("shoggoth", "shoggoth", gatewayKey, {
      name: "metrics-widget",
      docId: "metrics-canvas",
      title: "Metrics Card",
      placement: { tabId: "overview", size: "md" },
    });
    assert.equal(pinned.supported, true);
    assert.equal(pinned.resolvedWidgetName, "metrics-widget");
    const widget = pinned.snapshot?.widgets.find((w) => w.name === "metrics-widget");
    assert.ok(widget);
    assert.equal(widget.content.kind, "html");
    assert.equal(widget.sizeW, 6);
    assert.ok(widget.instanceId);

    const htmlFetch = await registry.fetchSessionBoardHtmlWidget("shoggoth", "shoggoth", gatewayKey, {
      name: widget.name,
      revision: widget.revision,
      instanceId: widget.instanceId,
    });
    assert.equal(htmlFetch.supported, true);
    assert.equal(htmlFetch.ok, true);
    assert.ok(Buffer.isBuffer(htmlFetch.html));
    assert.match(htmlFetch.html.toString("utf8"), /Metrics Card/);

    // 6. put pending non-HTML widget + decideSessionBoardWidgetGrant
    const putNonHtml = boardStore.putWidget(gatewayKey, {
      name: "crm-mcp",
      tabId: "overview",
      title: "CRM Explorer",
      contentKind: "mcp-app",
      sizeW: 6,
      sizeH: 4,
      grantState: "pending",
      declared: { netOrigins: ["https://api.example.com"], tools: ["crm.search"] },
    });
    const mcpWidget = putNonHtml.snapshot.widgets.find((w) => w.name === "crm-mcp");
    assert.ok(mcpWidget);
    assert.equal(mcpWidget.grantState, "pending");

    const granted = await registry.decideSessionBoardWidgetGrant("shoggoth", "shoggoth", gatewayKey, {
      name: mcpWidget.name,
      revision: mcpWidget.revision,
      instanceId: mcpWidget.instanceId,
      decision: "granted",
    });
    assert.equal(granted.supported, true);
    assert.equal(granted.snapshot?.widgets.find((w) => w.name === "crm-mcp")?.grantState, "granted");

    // 7. listStandingGrants + revokeStandingGrant
    const listedGrants = await registry.listStandingGrants("shoggoth");
    assert.equal(listedGrants.supported, true);
    assert.equal(listedGrants.grants.length, 1);
    assert.equal(listedGrants.grants[0].grantId, "shoggoth-perm:default:shell_exec");

    const revoked = await registry.revokeStandingGrant("shoggoth", listedGrants.grants[0].grantId);
    assert.equal(revoked.supported, true);
    assert.equal(revoked.outcome, "revoked");

    const revokedAgain = await registry.revokeStandingGrant("shoggoth", listedGrants.grants[0].grantId);
    assert.equal(revokedAgain.outcome, "already-revoked");

    const afterRevoke = await registry.listStandingGrants("shoggoth");
    assert.equal(afterRevoke.grants.length, 0);

    await permissionEngine.close();
    await pageStore.close();
    boardStore.close();
    await transcriptStore.close();
    await sessionStore.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HermesBackend parity: read-only listEnvironments and describeSession while fork/branches/board stay unsupported", async () => {
  const hermes = new HermesBackend({ id: "hermes", name: "Hermes" });
  hermes.dashboards.set("default", { profile: "default", baseUrl: "http://127.0.0.1:9119" });
  hermes.dashboards.set("research", { profile: "research", baseUrl: "http://127.0.0.1:9120" });
  hermes.profileById.set("hermes-default", "default");
  hermes.profileById.set("hermes-research", "research");
  hermes.sessionRows = [
    {
      key: "agent:hermes-research:sess-1",
      agentId: "hermes-research",
      label: "Literature Review",
      lastMessagePreview: "Summarizing papers...",
      model: "claude-sonnet-4",
      modelProvider: "anthropic",
      createdAt: 1717200000000,
      updatedAt: 1717203600000,
      archived: false,
    },
  ];

  const registry = new BackendRegistry();
  registry.register(hermes);

  const envs = await registry.listEnvironments("hermes");
  assert.equal(envs.supported, true);
  assert.equal(envs.methods["environments.list"], true);
  assert.equal(envs.methods["sessions.describe"], true);
  assert.equal(envs.methods["sessions.branches.list"], false);
  assert.equal(envs.methods["sessions.fork"], false);
  assert.equal(envs.environments.length, 2);
  assert.ok(envs.environments.some((e) => e.id === "hermes:profile:research"));

  const desc = await registry.describeSession("hermes", "hermes-research", "agent:hermes-research:sess-1");
  assert.equal(desc.supported, true);
  assert.equal(desc.methods["sessions.describe"], true);
  assert.equal(desc.methods["sessions.fork"], false);
  assert.equal(desc.session?.label, "Literature Review");
  assert.equal(desc.session?.placement?.profileId, "research");

  const branches = await registry.listSessionBranches("hermes", "hermes-research", "agent:hermes-research:sess-1");
  assert.equal(branches.supported, false);

  const fork = await registry.forkSessionAtEntry("hermes", "hermes-research", "agent:hermes-research:sess-1", "ev-1");
  assert.equal(fork.supported, false);

  const board = await registry.getSessionBoard("hermes", "hermes-research", "agent:hermes-research:sess-1");
  assert.equal(board.supported, false);
});

(async () => {
  let failures = 0;
  for (const item of tests) {
    try {
      await item.fn();
      console.log(`PASS: ${item.name}`);
    } catch (error) {
      failures += 1;
      console.error(`FAIL: ${item.name}`);
      console.error(error);
    }
  }
  if (failures > 0) process.exit(1);
  console.log(`shoggoth-parity-unit: ${tests.length} passed`);
})();
