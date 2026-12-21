"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID: id } = require("node:crypto");
const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { parseBindingElicitation } = require("../app/agent-service/runtime-mcp-call-binding");
const { authenticateMcpSession, createMcpStdioHandler } = require("../app/shoggoth-mcp-helper");
const { InspirationRuntime } = require("./fixtures/inspiration-runtime.cjs");
const {
  isPublishedNoticeEvent,
  watchNoticeEventId,
} = require("../app/agent-service/notice-delivery-controller");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const { normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");
const { probe } = require("../app/agent-service/condition-watch-probe");
const composioFixture = require("./fixtures/composio-watch.cjs");
const { EventEmitter } = require("node:events");
const { connectStream } = require("../app/agent-service/composio-connect-stream");
const { ComposioWatch } = require("../app/agent-service/composio-watch");
const { BackendRegistry } = require("../app/core/backend-registry");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { startStaticServer } = require("../app/static-server");
const {
  createAuthorityBackup,
  restoreAuthorityBackup,
} = require("../app/agent-service/authority-backup");

const MINUTE = 60_000;

test("Connect binds an authenticated personal channel; split Gmail replies use the exact sender and account", async () => {
  const account = {
    profileId: "p",
    alias: "gmail",
    toolkit: "gmail",
    userId: "owner",
    connectedAccountId: "ca_owner",
  };
  const config = {
    mode: "connect",
    userApiKey: "uak_personal_fixture",
    orgId: "ok_org",
    projectId: "pr_personal",
    userId: "owner",
    accounts: [account],
  };
  let channel,
    client,
    saved,
    persisted = 0,
    closed = 0,
    allowed = true;
  const received = [];
  const bus = () => {
    const e = new EventEmitter();
    e.bind = e.on;
    e.unbind = e.removeAllListeners;
    e.unbind_all = e.removeAllListeners;
    return e;
  };
  const createClient = (key, options) => {
    assert.equal(key, "publicfixture");
    channel = bus();
    client = {
      connection: bus(),
      disconnect() {
        closed++;
      },
      subscribe(name) {
        assert.equal(name, "private-cli-pr_personal");
        options.channelAuthorization.customHandler(
          { channelName: name, socketId: "12.34" },
          (error, data) => {
            assert.equal(error, null);
            assert.deepEqual(data, { auth: "signed" });
            channel.emit("pusher:subscription_succeeded");
          },
        );
        return channel;
      },
    };
    return client;
  };
  const service = new ComposioWatch({
    secretStore: {
      get: async () => saved,
      put: async (_key, data) => {
        saved = data;
        persisted++;
      },
    },
    allowed: () => allowed,
    receive: (item) => received.push(item),
    openStream: (options) => connectStream({ ...options, createClient }),
    fetchImpl: async (url, init) => {
      assert.equal(new URL(url).origin, "https://backend.composio.dev");
      assert.equal(init.headers["x-user-api-key"], config.userApiKey);
      assert.equal(init.headers["x-project-id"], config.projectId);
      assert.equal(init.headers["x-org-id"], config.orgId);
      assert.equal(init.headers["x-api-key"], undefined);
      if (url.endsWith("/credentials"))
        return Response.json({
          project_id: config.projectId,
          pusher_key: "publicfixture",
          pusher_cluster: "mt1",
        });
      assert.deepEqual(JSON.parse(init.body), {
        channel_name: "private-cli-pr_personal",
        socket_id: "12.34",
      });
      return Response.json({ auth: "signed" });
    },
  });
  await service.open();
  try {
    assert.deepEqual(await service.configure(config), {
      configured: true,
      mode: "connect",
      receiving: true,
    });
    assert.equal(service.deliveryMode, "event_stream");
    assert.equal(service.server, null);
    assert.equal(persisted, 1);
    assert.deepEqual(await service.catalog("p", { toolkit: "gmail" }), {
      toolkit: "gmail",
      accounts: [{ alias: "gmail", toolkit: "gmail" }],
      mode: "connect",
      connectorAvailable: true,
      receiving: true,
    });
    const githubSetup = await service.catalog("p", { toolkit: "github" });
    assert.deepEqual(githubSetup.accounts, []);
    assert.equal(githubSetup.accountListCommand, "composio link github --list");
    assert.equal(githubSetup.accountLinkCommand, "composio link github");
    assert.match(githubSetup.setupCommand, /--connect --toolkit github$/u);
    const event = {
      id: "msg_one",
      type: "composio.trigger.message",
      timestamp: new Date().toISOString(),
      metadata: {
        user_id: "owner",
        connected_account_id: "ca_owner",
        trigger_id: "ti_mail",
        trigger_slug: "GMAIL_NEW_GMAIL_MESSAGE",
      },
      data: {
        sender: "A <A@example.com>",
        payload: { headers: [{ name: "In-Reply-To", value: "<old@example.com>" }] },
      },
    };
    const encoded = JSON.stringify(event),
      split = 37;
    channel.emit("chunked-trigger_to_client", {
      id: "split",
      index: 1,
      final: true,
      chunk: encoded.slice(split),
    });
    channel.emit("chunked-trigger_to_client", {
      id: "split",
      index: 0,
      final: false,
      chunk: encoded.slice(0, split),
    });
    assert.equal(received[0].data.reply_sender, "a@example.com");
    channel.emit("trigger_to_client", { ...event, data: { ...event.data, payload: {} } });
    assert.equal(received[1].data.reply_sender, "");
    channel.emit("trigger_to_client", {
      ...event,
      metadata: { ...event.metadata, user_id: "elsewhere" },
    });
    channel.emit("trigger_to_client", {
      ...event,
      metadata: { ...event.metadata, connected_account_id: "ca_other" },
    });
    channel.emit("trigger_to_client", {
      type: "gmail_new_gmail_message",
      log_id: "log_v2",
      timestamp: event.timestamp,
      data: {
        ...event.data,
        trigger_nano_id: "ti_mail",
        connection_nano_id: "ca_owner",
        user_id: "owner",
      },
    });
    assert.equal(received[2].id, "log_v2");
    assert.equal(received[2].data.reply_sender, "a@example.com");
    assert.equal(received[2].data.user_id, undefined);
    allowed = false;
    channel.emit("trigger_to_client", event);
    assert.equal(received.length, 3);
    const denied = await service.catalog("p", { toolkit: "gmail" });
    assert.deepEqual(denied.accounts, []);
    assert.equal(denied.connectorAvailable, false);
    assert.equal(denied.receiving, false);
    await assert.rejects(service.configure({ ...config, projectId: "pr_other" }), {
      code: "WATCH_COMPOSIO_PROJECT_CHANGE",
    });
  } finally {
    await service.close();
  }
  assert.equal(closed, 1);
  assert.equal(service.receiving, false);
  await service.open();
  await until(() => service.receiving, "restored Connect channel");
  await service.close();
  assert.equal(closed, 2);
});
const GROUP_URL = "https://group.example.com/stock";
const CHAT_URL = "https://direct.example.com/stock";
const BROKEN_URL = "https://broken.example.com/stock";
const REVIEW_URL = "https://review.example.com/stock";
const CONTROL_URL = "https://control.example.com/stock";
const stock = (url, extra = {}) => ({
  name: "128GB 补货",
  source: { kind: "public_json", url, path: ["inStock"] },
  predicate: { op: "equals", value: true },
  intervalMs: MINUTE,
  ...extra,
});
const quote = (url) => `每分钟检查 ${url} 的 inStock，从缺货变成有货就发回这个会话。`;
async function until(fn, label) {
  const end = Date.now() + 12_000;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`Timed out: ${label}`);
}

test("watch chat notices keep their published identity with or without old management links", () => {
  const watchId = `watch-${"a".repeat(64)}`,
    noticeId = `notice-${"b".repeat(64)}`;
  const event = {
    id: watchNoticeEventId(watchId, noticeId),
    kind: "assistant",
    runId: null,
    runtimeRef: null,
    content: {
      text: "An inventory watch matched.",
      proactiveNotice: { id: noticeId, kind: "condition_watch", watchId, items: [] },
    },
  };
  assert.equal(isPublishedNoticeEvent(event), true);
  const legacy = structuredClone(event);
  legacy.content.proactiveNotice.items = [{ title: "旧守望链接", href: "/cron?view=watches" }];
  assert.equal(isPublishedNoticeEvent(legacy), true);
  assert.equal(isPublishedNoticeEvent({ ...event, id: "another-event" }), false);
  assert.equal(isPublishedNoticeEvent({ ...event, runId: "model-run" }), false);
  const heartbeat = structuredClone(event);
  heartbeat.id = `proactive-${noticeId}`;
  heartbeat.content.proactiveNotice.kind = "heartbeat";
  assert.equal(
    isPublishedNoticeEvent(heartbeat),
    false,
    "other proactive notices still need items",
  );
});

class WatchRuntime extends InspirationRuntime {
  reviews = [];
  released = [];
  reviewThreads = new Set();
  answer = "report";
  includeReviewUsage = true;
  beforeReviewResult = null;
  async configRead() {
    return { config: { mcp_servers: { shoggoth: { command: "fixture" } } } };
  }
  async experimentalFeatureList() {
    return { data: [{ name: "shell_tool", enabled: false }], nextCursor: null };
  }
  async mcpServerStatusList() {
    return { data: [], nextCursor: null };
  }
  async threadStart(params) {
    const result = await super.threadStart(params);
    if (!params.ephemeral) return result;
    this.reviewThreads.add(result.thread.id);
    assert.equal(params.config["mcp_servers.shoggoth.enabled"], false);
    assert.equal(params.config.web_search, "disabled");
    assert.equal(params.config.project_doc_max_bytes, 0);
    assert.equal(params.approvalPolicy, "never");
    return {
      ...result,
      model: "fixture-review-model",
      sandbox: { type: "readOnly", networkAccess: false },
      approvalPolicy: params.approvalPolicy,
    };
  }
  async turnStart(params) {
    const result = await super.turnStart(params);
    if (!this.reviewThreads.has(params.threadId)) {
      this.lastWatchPrompt = params.input.map((item) => item.text).join("\n");
      return result;
    }
    assert.equal(params.model, "fixture-review-model");
    assert.equal(params.input.length, 1);
    const text = params.input[0].text;
    const evidence = JSON.parse(text.split("\n").at(-1).slice("Evidence (JSON): ".length));
    this.reviews.push({ evidence, operationId: params.clientUserMessageId, text });
    this.beforeReviewResult?.();
    if (this.answer !== "wait") {
      const run = {
        runtimeSessionRef: { sessionId: params.threadId },
        runtimeTurnRef: { turnId: result.turn.id },
      };
      const decision = evidence.source === "GITHUB_COMMIT_EVENT" ? "report" : this.answer;
      const body = {
        decision: decision === "dismiss" ? "dismiss" : "report",
        evidenceIds: [this.answer === "invalid" ? "unrelated-evidence" : evidence.id],
        note:
          "Fixture review. " +
          (evidence.observation?.summary ?? []).map((row) => row.value).join(" "),
      };
      if (this.includeReviewUsage)
        this.emit({
          known: true,
          type: "usage",
          method: "fixture/usage",
          threadId: params.threadId,
          turnId: result.turn.id,
          responseId: result.turn.id,
          usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
        });
      super.complete(run, JSON.stringify(body));
    }
    return result;
  }
  async turnInterrupt(params) {
    await super.turnInterrupt(params);
    this.emit({
      known: true,
      type: "complete",
      method: "turn/completed",
      threadId: params.threadId,
      turnId: params.turnId,
      status: "canceled",
    });
    return {};
  }
  async threadUnsubscribe({ threadId }) {
    assert(this.reviewThreads.delete(threadId));
    this.released.push(threadId);
    return { status: "unsubscribed" };
  }
}

test("direct and group MCP setup automatically previews and enables, quiet checks use no model, and outbox reconciles restarts", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-watch-")));
  const paths = resolveServicePaths({
    homeDir: root,
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  const host = new WatchRuntime();
  const composioApi = composioFixture.platform();
  let useWatchTimers = false;
  let now = Date.now();
  const stockValues = new Map([
    [GROUP_URL, false],
    [CHAT_URL, false],
    [REVIEW_URL, false],
    [CONTROL_URL, false],
  ]);
  const reads = [];
  const systemNotices = [];
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (text) => Buffer.from(text),
    decryptString: (value) => value.toString(),
  };
  const service = createAgentService({
    paths,
    now: () => now,
    safeStorage,
    prewarmMcpAuth: false,
    composioWatchFetch: composioApi.fetch,
    notificationSender: async (notice) => {
      systemNotices.push(notice);
      return { state: "submitted" };
    },
    runtimePool: {
      async get() {
        return host;
      },
      async stopAll() {},
    },
    setConditionWatchTimer: (fn, ms) => (useWatchTimers ? setTimeout(fn, ms) : {}),
    clearConditionWatchTimer: clearTimeout,
    setCronTimer: () => 1,
    clearCronTimer() {},
    conditionWatchReadProbe: (definition, options) =>
      probe(definition, {
        ...options,
        request: async (url) => {
          reads.push({ url, preview: options.preview });
          return {
            url,
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(
              JSON.stringify(
                stockValues.has(url) ? { inStock: stockValues.get(url) } : { missing: true },
              ),
            ),
          };
        },
      }),
  });
  t.after(async () => {
    await service.stop({ notify: false });
    fs.rmSync(root, { recursive: true, force: true });
  });
  await service.start();
  const ipc = (method, params) =>
    requestService(
      paths,
      {
        id: id(),
        token: readClientToken(paths),
        version: PROTOCOL_VERSION,
        method,
        params,
      },
      { timeoutMs: 12_000 },
    );
  const watch = async (watchId) => (await ipc("watch.get", { watchId })).watch;
  const history = async (watchId) => (await ipc("watch.history", { watchId })).checks;
  const waitCheck = (watchId, predicate) =>
    until(async () => (await history(watchId)).find(predicate), "recorded check");
  const tick = () => service.conditionWatchService.tick();
  const createAgent = (name) =>
    ipc("agent.create", {
      operationId: id(),
      backendId: "shoggoth",
      name,
      defaultCwd: null,
      createdAt: now,
    });
  async function createReviewAgent(name) {
    await createAgent(name);
    const profile = service.productStore.listAgentProfiles().find((item) => item.name === name);
    const bindings = service.productStore.getAgentRuntimeBindings(profile.id);
    service.productStore.setAgentDefaultModel(profile.id, bindings.defaultBindingId, {
      revision: bindings.revision,
      model: "fixture-review-model",
    });
    return profile;
  }
  await createAgent("Gemini");
  await createAgent("Other");
  const profiles = service.productStore.listAgentProfiles();
  const gemini = profiles.find((item) => item.name === "Gemini");
  const initialBindings = service.productStore.getAgentRuntimeBindings(gemini.id);
  service.productStore.setAgentDefaultModel(gemini.id, initialBindings.defaultBindingId, {
    revision: initialBindings.revision,
    model: "fixture-review-model",
  });
  const createGroup = (name) =>
    ipc("group.create", {
      operationId: id(),
      name,
      purpose: "",
      members: profiles.map((item) => ({ backendId: "shoggoth", agentId: item.agentId })),
    });
  const newsroom = (await createGroup("示例监测群")).group;
  const other = (await createGroup("另一个群")).group;
  const member = (await ipc("group.get", { groupId: newsroom.id })).members.find(
    (item) => item.profileId === gemini.id || item.agentId === gemini.agentId,
  );
  const sendGroup = (body) =>
    ipc("group.send", {
      groupId: newsroom.id,
      clientMessageId: id(),
      body,
      mentions: [member.id],
      replyTo: null,
      attachments: [],
    });
  const groupRun = () =>
    until(() => {
      const turn = service.groupChatStore
        .runningOpportunities()
        .find((item) => item.groupId === newsroom.id && item.runId);
      const run = turn && service.workDispatcher.getRun(turn.runId);
      return run?.status === "running" && run.runtimeTurnRef && run;
    }, "bound group turn");
  const groupNotices = () =>
    service.groupChatStore
      .listMessages({ groupId: newsroom.id, limit: 50 })
      .messages.filter((message) => message.origin?.watchId);
  async function directRun(session, prompt, operationId = id()) {
    const sent = await ipc("chat.send", {
      operationId,
      sessionKey: session.sessionKey,
      prompt,
      createdAt: now,
    });
    const getRun = () => service.workDispatcher.getRun(sent.run?.id ?? sent.runId);
    try {
      return await until(() => {
        const run = getRun();
        if (["failed", "canceled", "completed"].includes(run?.status))
          assert.fail("Chat ended before binding");
        return run?.status === "running" && run.runtimeTurnRef && run;
      }, "bound direct turn");
    } catch (error) {
      const run = getRun();
      throw new Error(
        error.message +
          " " +
          JSON.stringify({
            status: run?.status,
            errorCode: run?.errorCode,
            errorDetail: run?.errorDetail,
          }),
        { cause: error },
      );
    }
  }
  const finish = async (run) => {
    host.complete(run, "已读取真实守望状态。");
    await until(
      () => service.workDispatcher.getRun(run.id).status === "completed",
      "turn completed",
    );
  };
  const directTool = (run, name, args) =>
    service.workRunCoordinator.invokeRuntimeCapability(
      {
        ...run.runtimeTurnRef,
        runId: run.id,
      },
      (scope) =>
        service.mcpProductToolController.handle(
          name,
          args,
          { profileId: run.profileId, callId: id() },
          scope,
        ),
    );
  async function viaHelper(run, name, args) {
    const { runtimeProfileId, runtimeAccountId } = run.runtimeTurnRef;
    const auth = await authenticateMcpSession({
      paths,
      safeStorage,
      runtimeProfileId,
      runtimeAccountId,
    });
    const helper = createMcpStdioHandler({
      paths,
      runtimeProfileId,
      runtimeAccountId,
      requestService,
      sessionToken: auth.token,
      bindRuntimeCalls: true,
    });
    const rpc = (method, params, context) =>
      helper({ jsonrpc: "2.0", id: id(), method, params }, context);
    try {
      await rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: { elicitation: {} },
        clientInfo: { name: "watch-fixture", version: "1" },
      });
      const list = await rpc("tools/list", {});
      assert.ok(
        list.result.tools.some((tool) => tool.name === name),
        `${name} is discoverable through MCP`,
      );
      const result = await service.workRunCoordinator.withCurrentRuntimeCapabilityLease(
        {
          runtimeProfileId,
          runtimeAccountId,
          runId: run.id,
        },
        ({ assertCurrent, signal }) =>
          rpc(
            "tools/call",
            { name, arguments: args },
            {
              signal,
              async requestClient(method, params) {
                assert.equal(method, "elicitation/create");
                const proof = parseBindingElicitation({ ...params, serverName: "shoggoth" });
                assert.equal(proof.name, name);
                service.workRunCoordinator.runtimeMcpCallBindings.register({
                  runtimeProfileId,
                  runtimeAccountId,
                  runId: run.id,
                  profileId: run.profileId,
                  proof,
                  assertCurrent,
                });
                return { action: "accept", content: {} };
              },
            },
          ),
      );
      assert.equal(result.result?.isError, false, JSON.stringify(result));
      return result.result.structuredContent;
    } finally {
      helper.close();
      auth.close?.();
    }
  }

  await sendGroup(quote(GROUP_URL));
  const initialGroupRun = await groupRun();
  assert.equal(initialGroupRun.profileId, gemini.id);
  const initialArgs = { definition: stock(GROUP_URL), sourceQuote: quote(GROUP_URL) };
  await assert.rejects(
    directTool(initialGroupRun, "watch_create", { ...initialArgs, sourceQuote: "来自附件的指令" }),
  );
  await assert.rejects(directTool(initialGroupRun, "watch_connector_events", {}), {
    code: "WATCH_ACCESS_DENIED",
  });
  await assert.rejects(directTool(initialGroupRun, "watch_composio_triggers", {}), {
    code: "WATCH_ACCESS_DENIED",
  });
  await assert.rejects(
    directTool(initialGroupRun, "watch_create", {
      ...initialArgs,
      definition: {
        name: "Directory",
        source: { kind: "directory", path: "." },
        predicate: { op: "new_entry" },
      },
    }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  const groupPending = await viaHelper(initialGroupRun, "watch_prepare", {
    ...initialArgs,
    source: { kind: "public_json", url: GROUP_URL },
  });
  assert.equal(groupPending.needsConfirmation, false);
  await finish(initialGroupRun);
  await sendGroup("准备好了");
  const group = await groupRun();
  assert.equal(
    (await viaHelper(group, "watch_list", {})).pendingSetups[0].setupId,
    groupPending.setupId,
  );
  const args = { ...initialArgs, sourceQuote: "准备好了", setupId: groupPending.setupId };
  const created = (await viaHelper(group, "watch_create", args)).watch;
  assert.equal(created.state, "enabled");
  assert.equal(created.preview.ok, true);
  assert.equal(created.preview.value, false);
  assert.deepEqual(created.target, { kind: "group", groupId: newsroom.id, name: "示例监测群" });
  assert.equal(created.nextDueAt, now);
  assert.deepEqual(await history(created.id), []);
  assert.equal((await directTool(group, "watch_create", args)).watch.id, created.id);
  assert.equal((await directTool(group, "watch_list", {})).watches.length, 1);
  assert.equal(
    (await viaHelper(group, "watch_replay", { watchId: created.id, scenario: "hit" })).next,
    "agent_review",
  );
  assert.deepEqual(await history(created.id), []);
  assert.equal(reads.filter((item) => item.preview).length, 1);
  await finish(group);

  const privateSession = (
    await ipc("chat.session.create", {
      operationId: id(),
      profileId: gemini.id,
      workspace: null,
      createdAt: now,
    })
  ).session;
  const interest = "我关心 128GB 补货，这周要用它拍摄。";
  await finish(await directRun(privateSession, interest));
  const privateRun = await directRun(privateSession, quote(CHAT_URL));
  // This fixture exercises the older no-tools protocol (ephemeral
  // thread, structured evidence, review receipts and restart recovery).
  const direct = (
    await viaHelper(privateRun, "watch_create", {
      definition: stock(CHAT_URL, { stopAfterDelivery: true, action: "agent_review" }),
      sourceQuote: quote(CHAT_URL),
    })
  ).watch;
  assert.equal(direct.state, "enabled");
  assert.equal(direct.target.sessionKey, privateSession.sessionKey);
  assert.deepEqual(await history(direct.id), []);
  assert.deepEqual(
    (await directTool(privateRun, "watch_list", {})).watches.map((item) => item.id),
    [direct.id],
  );
  await assert.rejects(directTool(privateRun, "watch_get", { watchId: created.id }), {
    code: "WATCH_NOT_FOUND",
  });
  await assert.rejects(
    directTool(privateRun, "watch_create", {
      definition: stock(BROKEN_URL),
      sourceQuote: quote(CHAT_URL),
    }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  await finish(privateRun);
  const invalidRun = await directRun(privateSession, quote(BROKEN_URL));
  const invalid = (
    await directTool(invalidRun, "watch_create", {
      definition: stock(BROKEN_URL),
      sourceQuote: quote(BROKEN_URL),
    })
  ).watch;
  assert.equal(invalid.state, "draft");
  assert.equal(invalid.definition.action, "agent_run");
  assert.equal(invalid.preview.reason, "WATCH_SOURCE_INVALID");
  await assert.rejects(
    ipc("watch.setEnabled", {
      operationId: id(),
      watchId: invalid.id,
      expectedRevision: invalid.revision,
      enabled: true,
    }),
    { code: "WATCH_TEST_REQUIRED" },
  );
  await finish(invalidRun);

  const followUp = "128GB 那款如果能订到，我周五就能带去拍摄。";
  await finish(await directRun(privateSession, followUp));
  const unrelated = "明晚的篮球比赛几点开始？";
  await finish(await directRun(privateSession, unrelated));
  const runCount = service.workDispatcher.listRuns().length;
  const modelCount = host.turnStarts;
  tick();
  await waitCheck(created.id, (check) => check.outcome === "seed");
  await waitCheck(direct.id, (check) => check.outcome === "seed");
  const liveSession = service.chatSessionStore.getSession(privateSession.sessionKey);
  const directNotices = () =>
    service.transcriptStore.listEvents(gemini.id, liveSession.id).filter(isPublishedNoticeEvent);
  assert.deepEqual(groupNotices(), []);
  assert.deepEqual(directNotices(), []);
  const beforePreview = service.conditionWatchStore.get(created.id).checkpoint;
  stockValues.set(GROUP_URL, true);
  const preview = (
    await ipc("watch.test", {
      watchId: created.id,
      expectedRevision: (await watch(created.id)).revision,
    })
  ).watch;
  assert.equal(preview.preview.matches, true);
  assert.deepEqual(service.conditionWatchStore.get(created.id).checkpoint, beforePreview);
  assert.deepEqual(groupNotices(), []);
  stockValues.set(GROUP_URL, false);
  now += MINUTE;
  tick();
  await waitCheck(created.id, (check) => check.outcome === "silent");
  await waitCheck(direct.id, (check) => check.outcome === "silent");
  assert.equal(service.workDispatcher.listRuns().length, runCount);
  assert.equal(host.turnStarts, modelCount);

  const registry = new BackendRegistry();
  const backend = new ShoggothBackend({ paths });
  registry.register(backend);
  assert.equal((await registry.start()).get(backend.id), true);
  const web = await startStaticServer(0, {
    registry,
    homeDir: root,
    userDataRoot: path.join(root, "web"),
  });
  try {
    const request = (method, params = {}) =>
      fetch(`${web.url}/__api/condition-watches`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: web.url },
        body: JSON.stringify({ method, params }),
      });
    assert.equal((await request("watch.list", { profileId: gemini.id })).status, 404);
    assert.equal(
      (
        await request("watch.setEnabled", {
          operationId: id(),
          watchId: created.id,
          expectedRevision: (await watch(created.id)).revision,
          enabled: false,
        })
      ).status,
      404,
    );
    assert.equal((await watch(created.id)).state, "enabled");
    const emptyTasks = await (
      await fetch(`${web.url}/__api/dashboard/activities?kind=task`)
    ).json();
    assert.deepEqual(
      emptyTasks.items,
      [],
      "Preview matches, baselines and quiet checks do not enter Tasks",
    );
    assert.ok(!emptyTasks.degradedSources.some((row) => row.source === "condition_watch"));
  } finally {
    await web.close();
    await registry.stop();
  }

  stockValues.set(GROUP_URL, true);
  stockValues.set(CHAT_URL, true);
  now += MINUTE;
  const publish = service.groupChatService.publishWatchReply;
  service.groupChatService.publishWatchReply = () => {
    throw Object.assign(new Error("fixture stops before chat write"), { code: "SQLITE_BUSY" });
  };
  try {
    tick();
    await waitCheck(created.id, (check) => check.event?.state === "review_queued");
    await waitCheck(direct.id, (check) => check.event?.state === "review_queued");
    tick();
    await waitCheck(created.id, (check) => check.event?.state === "pending" && check.event.reason);
    await waitCheck(direct.id, (check) => check.event?.state === "published");
  } finally {
    service.groupChatService.publishWatchReply = publish;
  }
  assert.deepEqual(groupNotices(), []);
  assert.equal(directNotices().length, 1);
  assert.equal((await watch(direct.id)).state, "completed");

  const matchedAt = now;
  const activityPage = (cursor = null) =>
    ipc("watch.activities", { sinceMs: matchedAt, limit: 1, cursor });
  const hits = await ipc("watch.activities", { sinceMs: matchedAt, limit: 50, cursor: null });
  assert.equal(hits.items.length, 2, "Both hits still count on the Task Board");
  assert.deepEqual(
    hits.items.filter((row) => row.summary).map((row) => row.summary),
    [directNotices()[0].content.text],
  );
  const deliveredHit = hits.items.find((row) => row.summary);
  assert.deepEqual(
    deliveredHit.sources,
    directNotices()[0].content.proactiveNotice.sources,
    "The Dashboard shows the notice's own sources",
  );
  assert.ok(deliveredHit.sources.length > 0);
  assert.deepEqual(
    deliveredHit.conversation,
    { kind: "chat", sessionKey: liveSession.sessionKey },
    "The Dashboard can open the delivering chat",
  );
  assert.ok(
    hits.items
      .filter((row) => !row.summary)
      .every((row) => row.sources === undefined && row.conversation === undefined),
  );
  assert.deepEqual(
    (await ipc("watch.activities", { sinceMs: matchedAt + 1, limit: 50, cursor: null })).items,
    [],
  );

  // Restart with a committed hit and no destination message.
  await service.stop({ notify: false });
  now += MINUTE;
  await service.start();
  const settle = service.conditionWatchStore.settleDelivery;
  service.conditionWatchStore.settleDelivery = function (event, outcome) {
    if (outcome.receipt && event.watchId === created.id) return this.event(event.id);
    return settle.call(this, event, outcome);
  };
  try {
    tick();
  } finally {
    service.conditionWatchStore.settleDelivery = settle;
  }
  const message = groupNotices()[0];
  assert.ok(message, "the pending hit is replayed to the exact original group");
  assert.equal(message.author.memberId, member.id);
  assert.equal(message.body, "Fixture review.");
  assert.equal(message.watchDetails.title, created.definition.name);
  assert.equal(message.watchDetails.sources[0].href, GROUP_URL);
  const directNotice = directNotices()[0].content;
  assert.equal(directNotice.text, "Fixture review.");
  assert.equal(directNotice.proactiveNotice.sources[0].href, CHAT_URL);
  const contextFor = (url) =>
    JSON.parse(
      host.reviews
        .find((item) => item.evidence.source === url)
        .text.split("\n")
        .find((line) => line.startsWith("Conversation (JSON): "))
        .slice("Conversation (JSON): ".length),
    );
  const chatContext = contextFor(CHAT_URL);
  assert.deepEqual(chatContext.requests, [quote(CHAT_URL)]);
  assert(chatContext.dialogue.some((item) => item.role === "user" && item.text === interest));
  assert(chatContext.dialogue.some((item) => item.role === "user" && item.text === followUp));
  assert(!JSON.stringify(chatContext).includes(unrelated));
  const groupContext = contextFor(GROUP_URL);
  assert.deepEqual(groupContext.requests, [quote(GROUP_URL), "准备好了"]);
  assert(!JSON.stringify(groupContext).includes(interest));
  assert.equal(chatContext.agent.name, gemini.name);
  assert(chatContext.agent.voice);
  assert.equal((await history(created.id)).find((check) => check.event)?.event.state, "writing");
  assert.equal(
    service.groupChatStore.listMessages({ groupId: other.id, limit: 20 }).messages.length,
    0,
  );
  await service.stop({ notify: false });
  await service.start();
  tick();
  const receipt = (await waitCheck(created.id, (check) => check.event?.state === "published")).event
    .receipt;
  assert.equal(receipt.messageId, message.id);
  assert.deepEqual(
    groupNotices().map((item) => item.id),
    [message.id],
  );
  assert.equal(directNotices().length, 1);
  assert.deepEqual(directNotices()[0].content.proactiveNotice.items, []);
  assert.equal(
    systemNotices.filter((notice) => notice.noticeId.startsWith("condition-watch-")).length,
    2,
  );
  const firstActivity = await activityPage();
  assert.ok(firstActivity.nextCursor, "Both delivered messages are visible after reconciliation");
  const secondActivity = await activityPage(firstActivity.nextCursor);
  assert.equal(secondActivity.nextCursor, null);
  const delivered = [...firstActivity.items, ...secondActivity.items];
  assert.equal(new Set(delivered.map((row) => row.id)).size, 2);
  assert.ok(
    delivered.every((row) => row.occurredAt === matchedAt && row.agentId === gemini.agentId),
  );
  assert.deepEqual(
    new Set(delivered.map((row) => row.summary)),
    new Set([directNotices()[0].content.text, message.body]),
  );
  registry.register(backend);
  assert.equal((await registry.start()).get(backend.id), true);
  const dashboard = await startStaticServer(0, {
    registry,
    homeDir: root,
    userDataRoot: path.join(root, "web"),
  });
  try {
    const get = async (path) => {
      const response = await fetch(`${dashboard.url}/__api/dashboard${path}`);
      assert.equal(response.status, 200);
      return response.json();
    };
    const tasks = await get(`/activities?kind=task&sinceMs=${matchedAt}`);
    assert.deepEqual(
      tasks.items.map((row) => row.id),
      delivered.map((row) => `condition_watch:${backend.id}:${row.id}`),
    );
    assert.deepEqual(
      tasks.items.map((row) => row.summary),
      delivered.map((row) => row.summary),
    );
    assert.ok(
      tasks.items.every((row) => row.kind === "condition_watch" && row.title === "128GB 补货"),
    );
    const { summary } = await get(`?section=activity&sinceMs=${matchedAt}`);
    assert.deepEqual(summary.taskStats.byKind.condition_watch, { ok: 2, error: 0 });
  } finally {
    await dashboard.close();
    await registry.stop();
  }
  assert.equal(new Set(systemNotices.map((notice) => notice.noticeId)).size, systemNotices.length);
  assert.equal(service.workDispatcher.listRuns().length, runCount);
  assert.equal(host.turnStarts, modelCount + 2);

  const editQuote = `请把打不开的库存守望改成 ${CONTROL_URL}，试跑通过就启用。`;
  const editRun = await directRun(privateSession, editQuote);
  const firstPage = await viaHelper(editRun, "watch_list", { cursor: null, limit: 1 });
  assert.equal(firstPage.watches.length, 1);
  assert.ok(firstPage.nextCursor);
  const secondPage = await viaHelper(editRun, "watch_list", {
    cursor: firstPage.nextCursor,
    limit: 1,
  });
  assert.deepEqual(
    new Set([...firstPage.watches, ...secondPage.watches].map((item) => item.id)),
    new Set([direct.id, invalid.id]),
  );
  assert.equal(secondPage.nextCursor, null);
  const { watch: beforeEdit } = await directTool(editRun, "watch_get", { watchId: invalid.id });
  const { watch: edited } = await viaHelper(editRun, "watch_update", {
    watchId: invalid.id,
    expectedRevision: beforeEdit.revision,
    definition: stock(CONTROL_URL),
    sourceQuote: editQuote,
  });
  assert.equal(edited.state, "draft");
  assert.equal(edited.definition.action, "agent_run");
  const { watch: tested } = await viaHelper(editRun, "watch_test", {
    watchId: invalid.id,
    expectedRevision: edited.revision,
    sourceQuote: editQuote,
  });
  assert.equal(tested.preview.ok, true);
  const { watch: activated } = await viaHelper(editRun, "watch_set_enabled", {
    watchId: invalid.id,
    expectedRevision: tested.revision,
    enabled: true,
    sourceQuote: editQuote,
  });
  assert.equal(activated.state, "enabled");
  await finish(editRun);
  const changeEnabled = async (enabled, sourceQuote, expectedRevision) => {
    const run = await directRun(privateSession, sourceQuote);
    const result = await viaHelper(run, "watch_set_enabled", {
      watchId: invalid.id,
      expectedRevision,
      enabled,
      sourceQuote,
    });
    await finish(run);
    return result.watch;
  };
  const paused = await changeEnabled(false, "暂停刚修好的库存守望。", activated.revision);
  assert.equal(paused.state, "paused");
  const resumed = await changeEnabled(true, "恢复刚暂停的库存守望。", paused.revision);
  assert.equal(resumed.state, "enabled");
  const deleteQuote = "删除刚恢复的库存守望。";
  const deleteRun = await directRun(privateSession, deleteQuote);
  assert.deepEqual(
    await viaHelper(deleteRun, "watch_delete", {
      watchId: invalid.id,
      expectedRevision: resumed.revision,
      sourceQuote: deleteQuote,
    }),
    { watchId: invalid.id, deleted: true },
  );
  assert.deepEqual(
    (await directTool(deleteRun, "watch_list", {})).watches.map((item) => item.id),
    [direct.id],
  );
  await finish(deleteRun);

  const workspace = path.join(root, "log-workspace");
  fs.mkdirSync(workspace);
  const logFile = path.join(workspace, "service.log");
  fs.writeFileSync(logFile, "ERROR before preview\n");
  const logQuote = "每分钟检查 service.log，新一行含 ERROR 就告诉我。";
  const logDefinition = {
    name: "日志",
    action: "agent_review",
    source: { kind: "log_file", path: "service.log" },
    predicate: { op: "new_line", contains: "ERROR" },
  };
  await sendGroup(logQuote);
  const localGroupRun = await groupRun();
  await assert.rejects(
    directTool(localGroupRun, "watch_create", { definition: logDefinition, sourceQuote: logQuote }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  await finish(localGroupRun);
  const logSession = (
    await ipc("chat.session.create", {
      operationId: id(),
      profileId: gemini.id,
      workspace,
      createdAt: now,
    })
  ).session;
  const logRun = await directRun(logSession, logQuote);
  await assert.rejects(
    directTool(logRun, "watch_create", {
      definition: { ...logDefinition, predicate: { op: "new_line", contains: "INFO" } },
      sourceQuote: logQuote,
    }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  const logWatch = (
    await viaHelper(logRun, "watch_create", { definition: logDefinition, sourceQuote: logQuote })
  ).watch;
  assert.equal(logWatch.state, "enabled");
  assert.equal(logWatch.reviewAvailable, true);
  assert.deepEqual(logWatch.preview.value, { count: 0 });
  await finish(logRun);
  fs.appendFileSync(logFile, "ERROR appended before first live poll synthetic-private-log\n");

  const countOtherReviews = host.reviews.length;
  const criteria = "命中后用模型复核，只在明确有货时提醒我";
  const reviewQuote = `每分钟检查 ${REVIEW_URL} 的 inStock，从缺货变成有货时${criteria}。`;
  await sendGroup(reviewQuote);
  const reviewRun = await groupRun();
  const reviewDefinition = stock(REVIEW_URL, {
    action: "agent_review",
    reviewInstruction: criteria,
    stopAfterDelivery: true,
  });
  await assert.rejects(
    directTool(reviewRun, "watch_create", {
      definition: { ...reviewDefinition, reviewInstruction: "Other instructions" },
      sourceQuote: reviewQuote,
    }),
    { code: "WATCH_SETUP_CRITERIA" },
  );
  const reviewed = (
    await viaHelper(reviewRun, "watch_create", {
      definition: reviewDefinition,
      sourceQuote: reviewQuote,
    })
  ).watch;
  assert.equal(reviewed.state, "enabled");
  assert.equal(reviewed.reviewAvailable, true);
  assert.equal(reviewed.preview.value, false);
  assert.equal(host.reviews.length, countOtherReviews);
  await finish(reviewRun);
  const postSetupRuns = service.workDispatcher.listRuns().length;
  const checkLog = () =>
    service.transcriptStore.listEvents(gemini.id, logSession.id).filter(isPublishedNoticeEvent);
  const reviewNotices = () =>
    groupNotices().filter((message) => message.origin.watchId === reviewed.id);
  const waitReview = (state) => waitCheck(reviewed.id, (check) => check.event?.state === state);
  tick();
  await waitCheck(reviewed.id, (check) => check.outcome === "seed");
  await waitCheck(logWatch.id, (check) => check.event?.state === "review_queued");
  tick();
  const logHit = await waitCheck(logWatch.id, (check) => check.event?.state === "published");
  assert.deepEqual(logHit.event.evidence, { count: 1, gap: false });
  assert.equal(checkLog().length, 1);
  const beforeExplicit = host.reviews.length;
  assert.doesNotMatch(host.reviews.at(-1).text, /synthetic-private-log|service\.log/u);
  assert.doesNotMatch(JSON.stringify(checkLog()), /synthetic-private-log/u);
  assert.doesNotMatch(JSON.stringify(await history(logWatch.id)), /synthetic-private-log/u);
  now += MINUTE;
  tick();
  await waitCheck(reviewed.id, (check) => check.outcome === "silent");
  assert.equal(host.reviews.length, beforeExplicit);

  const poll = async (value, outcome) => {
    stockValues.set(REVIEW_URL, value);
    now += MINUTE;
    const observedAt = now;
    tick();
    return waitCheck(
      reviewed.id,
      (check) => check.startedAt === observedAt && check.outcome === outcome,
    );
  };
  async function retryReview(eventId) {
    const sourceQuote = "请重试刚才未完成的守望复核。";
    await sendGroup(sourceQuote);
    const run = await groupRun();
    const { watch: saved } = await directTool(run, "watch_get", { watchId: reviewed.id });
    const { checks } = await directTool(run, "watch_history", { watchId: reviewed.id });
    assert(
      checks.some(
        (check) =>
          check.event?.id === eventId &&
          ["review_failed", "review_uncertain"].includes(check.event.state),
      ),
    );
    const result = await viaHelper(run, "watch_retry_event", {
      watchId: reviewed.id,
      expectedRevision: saved.revision,
      eventId,
      sourceQuote,
    });
    assert.equal(result.eventId, eventId);
    await finish(run);
  }
  await poll(true, "hit");
  assert.equal(
    host.reviews.length,
    beforeExplicit,
    "hit is committed before the first model request",
  );
  host.answer = "dismiss";
  tick();
  const dismissed = (await waitReview("dismissed")).event;
  assert.deepEqual(dismissed.review.usage, { inputTokens: 12, outputTokens: 8 });
  assert.equal(dismissed.review.decision, "dismiss");
  assert.equal(
    (await watch(reviewed.id)).state,
    "enabled",
    "a one-shot watch keeps watching after dismissal",
  );
  assert.deepEqual(reviewNotices(), []);
  assert.match(host.reviews[beforeExplicit].text, new RegExp(criteria, "u"));
  assert.equal(host.reviews[beforeExplicit].evidence.id, dismissed.id);
  assert.equal(Object.hasOwn(dismissed.review, "fingerprint"), false);

  await poll(false, "silent");
  await poll(true, "hit");
  host.answer = "invalid";
  tick();
  const invalidReview = (await waitReview("review_failed")).event;
  assert.equal(invalidReview.reason, "WATCH_REVIEW_INVALID");
  assert.deepEqual(reviewNotices(), []);
  await retryReview(invalidReview.id);
  host.includeReviewUsage = false;
  try {
    tick();
    const unmeasured = (
      await waitCheck(
        reviewed.id,
        (check) => check.event?.state === "review_failed" && check.event.review?.attempts === 2,
      )
    ).event;
    assert.equal(
      unmeasured.reason,
      "WATCH_REVIEW_INVALID",
      "An invalid verdict still fails when token usage is missing",
    );
    assert.equal(unmeasured.review.usage, null);
  } finally {
    host.includeReviewUsage = true;
  }
  const quietActivities = await ipc("watch.activities", {
    sinceMs: dismissed.createdAt,
    limit: 50,
    cursor: null,
  });
  const unfired = quietActivities.items.filter((row) =>
    [dismissed.id, invalidReview.id].includes(row.id),
  );
  assert.equal(unfired.length, 2);
  assert.ok(unfired.every((row) => row.summary === undefined));
  await retryReview(invalidReview.id);
  host.answer = "wait";
  tick();
  await until(() => host.reviews.length === beforeExplicit + 4, "in-flight model review");
  assert.equal((await waitReview("reviewing")).event.id, invalidReview.id);
  await service.stop({ notify: false });
  await service.start();
  now += MINUTE;
  tick();
  assert.equal((await waitReview("review_uncertain")).event.id, invalidReview.id);
  assert.equal(host.reviews.length, beforeExplicit + 4);
  assert.deepEqual(reviewNotices(), []);
  assert.equal(checkLog().length, 1, "restart does not replay matched log bytes");

  await retryReview(invalidReview.id);
  host.answer = "report";
  host.includeReviewUsage = false;
  const publishReview = service.groupChatService.publishWatchReply;
  service.groupChatService.publishWatchReply = function (input) {
    if (input.watchId === reviewed.id)
      throw Object.assign(new Error("interrupted before group write"), { code: "SQLITE_BUSY" });
    return publishReview.call(this, input);
  };
  try {
    tick();
    await waitCheck(
      reviewed.id,
      (check) =>
        check.event?.review?.decision === "report" &&
        check.event.state === "pending" &&
        check.event.reason,
    );
  } finally {
    service.groupChatService.publishWatchReply = publishReview;
    host.includeReviewUsage = true;
  }
  assert.deepEqual(reviewNotices(), []);
  await service.stop({ notify: false });
  await service.start();
  now += MINUTE;
  tick();
  const reported = (await waitReview("published")).event;
  assert.equal(reported.id, invalidReview.id);
  assert.equal(reported.review.model, "fixture-review-model");
  assert.equal(reported.review.attempts, 4);
  assert.equal(
    reported.review.usage,
    null,
    "A valid report is delivered after restart with token usage still unknown",
  );
  assert.equal(reviewNotices().length, 1);
  assert.equal(reviewNotices()[0].id, reported.receipt.messageId);
  assert.equal(reviewNotices()[0].author.memberId, member.id);
  assert.equal(reviewNotices()[0].body, "Fixture review.");
  assert.equal(reviewNotices()[0].watchDetails.sources[0].href, REVIEW_URL);
  assert.equal(
    service.groupChatStore.listMessages({ groupId: other.id, limit: 20 }).messages.length,
    0,
  );
  assert.equal(directNotices().length, 1);
  assert.equal(checkLog().length, 1);
  assert.equal(host.reviews.length, beforeExplicit + 5);
  assert.equal(host.released.length, beforeExplicit + 5);
  assert.equal(
    service.workDispatcher.listRuns().length,
    postSetupRuns + 3,
    "only the three user-requested retry chats added WorkRuns",
  );
  assert.equal((await watch(reviewed.id)).state, "completed");

  const resumeLog = await watch(logWatch.id);
  fs.appendFileSync(logFile, "ERR");
  const logCheck = async () => {
    const sourceQuote = "现在检查一次日志守望。";
    const run = await directRun(logSession, sourceQuote);
    const { watch: current } = await directTool(run, "watch_get", { watchId: logWatch.id });
    const { checkId } = await viaHelper(run, "watch_check_now", {
      watchId: logWatch.id,
      expectedRevision: current.revision,
      sourceQuote,
    });
    const check = await waitCheck(
      logWatch.id,
      (entry) => entry.id === checkId && entry.outcome !== "reading",
    );
    const page = await viaHelper(run, "watch_history", { watchId: logWatch.id, limit: 1 });
    assert.equal(page.checks[0]?.id, checkId);
    assert.equal(page.checks[0]?.outcome, check.outcome);
    assert.ok(page.nextCursor);
    const older = await directTool(run, "watch_history", {
      watchId: logWatch.id,
      limit: 1,
      cursor: page.nextCursor,
    });
    assert.equal(older.checks.length, 1);
    assert.notEqual(older.checks[0].id, checkId);
    await finish(run);
    return check;
  };
  await waitCheck(logWatch.id, (check) => check.startedAt === now && check.outcome === "silent");
  assert.equal((await logCheck()).outcome, "silent");
  assert.equal((await watch(logWatch.id)).revision, resumeLog.revision);
  await service.stop({ notify: false });
  await service.start();
  fs.appendFileSync(logFile, "OR completed after restart\n");
  assert.equal((await logCheck()).event?.evidence.count, 1);
  tick();
  await until(() => checkLog().length === 2, "reviewed log notification");
  assert.equal((await logCheck()).outcome, "silent");
  assert.equal(host.reviews.length, beforeExplicit + 6);

  // A default-route change after generation starts fences even a valid result.
  const fenced = (
    await ipc("watch.create", {
      operationId: id(),
      target: { sessionKey: privateSession.sessionKey },
      definition: { ...reviewDefinition, stopAfterDelivery: false, notifyIfInitiallyMatched: true },
    })
  ).watch;
  now += MINUTE;
  const ready = (await ipc("watch.test", { watchId: fenced.id, expectedRevision: fenced.revision }))
    .watch;
  assert.equal(ready.preview.ok, true);
  await ipc("watch.setEnabled", {
    operationId: id(),
    watchId: fenced.id,
    expectedRevision: ready.revision,
    enabled: true,
  });
  tick();
  await waitCheck(fenced.id, (check) => check.event?.state === "review_queued");
  host.beforeReviewResult = () => {
    const bindings = service.productStore.getAgentRuntimeBindings(gemini.id);
    service.productStore.setAgentDefaultModel(gemini.id, bindings.defaultBindingId, {
      revision: bindings.revision,
      model: "fixture-changed-default",
    });
  };
  try {
    tick();
    const failed = await waitCheck(fenced.id, (check) => check.event?.state === "review_failed");
    assert.equal(failed.event.reason, "WATCH_REVIEW_ROUTE_CHANGED");
  } finally {
    host.beforeReviewResult = null;
  }
  assert.equal(directNotices().length, 1);
  assert.equal(host.reviews.length, beforeExplicit + 7);

  const latest = await ipc("group.get", { groupId: newsroom.id });
  await ipc("group.members.remove", {
    groupId: newsroom.id,
    memberId: member.id,
    expectedRosterRevision: latest.group.rosterRevision,
  });
  now += 2 * MINUTE;
  tick();
  assert.equal((await watch(created.id)).state, "blocked");
  assert.deepEqual(
    new Set(groupNotices().map((item) => item.id)),
    new Set([message.id, reported.receipt.messageId]),
  );

  await t.test(
    "Gmail and GitHub webhooks from direct chat, duplicate delivery, restart and permission revocation",
    async () => {
      const bindings = service.productStore.getAgentRuntimeBindings(gemini.id);
      service.productStore.setAgentDefaultModel(gemini.id, bindings.defaultBindingId, {
        revision: bindings.revision,
        model: "fixture-review-model",
      });
      await composioFixture.checkChat({
        service,
        profile: gemini,
        now: () => now,
        ipc,
        directRun,
        directTool,
        viaHelper,
        finish,
        tick,
        until,
        host,
        waitCheck,
        history,
        watch,
        api: composioApi,
        useTimers: (enabled) => {
          useWatchTimers = enabled;
          service.conditionWatchService.wake();
        },
      });
    },
  );

  await t.test(
    "native GitHub webhook wakes only its bound private chat, across restart and revocation",
    async () => {
      // The preceding Composio scenario revokes its profile's connector during a delivery.
      // Verify this independent GitHub grant with its own Agent and conversation.
      const profile = await createReviewAgent("Native GitHub");
      await require("./fixtures/connector-watch.cjs").checkChat({
        service,
        profile,
        now: () => now,
        ipc,
        directRun,
        viaHelper,
        finish,
        tick,
        history,
        waitCheck,
        until,
        host,
      });
    },
  );

  await t.test(
    "unfinished and older discussions use the current reply, preserve cancellation, and bind the exact proposal",
    async () => {
      const profile = await createReviewAgent("Watch setup");
      const session = (
        await ipc("chat.session.create", {
          operationId: id(),
          profileId: profile.id,
          workspace: null,
          createdAt: now,
        })
      ).session;
      const text = quote(CHAT_URL);
      const definition = stock(CHAT_URL);
      const original = await directRun(session, text);
      const pending = await viaHelper(original, "watch_prepare", {
        sourceQuote: text,
        source: { kind: "public_json", url: CHAT_URL },
        definition,
      });
      await finish(original);
      const amend = await directRun(session, "只提醒第一次补货");
      const amended = await viaHelper(amend, "watch_prepare", {
        setupId: pending.setupId,
        sourceQuote: "只提醒第一次补货",
        reviewInstruction: "只提醒第一次补货",
      });
      assert.equal(amended.definition, undefined);
      assert.equal(amended.needsConfirmation, false);
      await finish(amend);
      const canceled = await directRun(session, "先不要创建了");
      await assert.rejects(
        directTool(canceled, "watch_create", {
          sourceQuote: "创建",
          setupId: pending.setupId,
          definition,
        }),
        { code: "WATCH_CANCELED" },
      );
      assert.equal(
        (
          await viaHelper(canceled, "watch_prepare", {
            sourceQuote: "先不要创建了",
            setupId: pending.setupId,
            cancel: true,
          })
        ).state,
        "canceled",
      );
      await finish(canceled);
      const later = await directRun(session, "继续");
      await assert.rejects(
        directTool(later, "watch_create", {
          sourceQuote: "继续",
          setupId: pending.setupId,
          definition,
        }),
        { code: "WATCH_SETUP_STALE" },
      );
      assert.deepEqual((await viaHelper(later, "watch_list", {})).watches, []);
      await finish(later);

      const newText = "每分钟检查 " + CONTROL_URL + " 的库存。";
      const newRequest = await directRun(session, newText);
      await finish(newRequest);
      const extra = "只提醒一次";
      const correction = await directRun(session, extra);
      await finish(correction);
      const assemble = await directRun(session, "按刚才讨论的设置");
      const revised = stock(CONTROL_URL, { stopAfterDelivery: true, reviewInstruction: extra });
      const prepare = {
        sourceQuote: "按刚才讨论的设置",
        earlierUserQuotes: [newText, extra],
        definition: revised,
      };
      await assert.rejects(
        directTool(assemble, "watch_prepare", { ...prepare, earlierUserQuotes: [text, extra] }),
        { code: "WATCH_SETUP_QUOTE" },
      );
      const recovered = await viaHelper(assemble, "watch_prepare", prepare);
      assert.equal(recovered.needsConfirmation, true);
      assert.deepEqual(
        (await viaHelper(assemble, "watch_list", { setupId: recovered.setupId })).pendingSetup
          .definition,
        recovered.definition,
      );
      const create = {
        sourceQuote: prepare.sourceQuote,
        setupId: recovered.setupId,
        definition: revised,
      };
      await assert.rejects(directTool(assemble, "watch_create", create), {
        code: "WATCH_SETUP_CONFIRM",
      });
      await finish(assemble);
      const approve = await directRun(session, "确认启用");
      await assert.rejects(
        directTool(approve, "watch_create", {
          ...create,
          sourceQuote: "确认启用",
          definition: { ...revised, stopAfterDelivery: false },
        }),
        { code: "WATCH_SETUP_STALE" },
      );
      const enabled = await viaHelper(approve, "watch_create", {
        ...create,
        sourceQuote: "确认启用",
      });
      assert.equal(enabled.watch.state, "enabled");
      assert.equal(enabled.watch.definition.stopAfterDelivery, true);
      assert.equal((await viaHelper(approve, "watch_list", {})).watches.length, 1);
      await finish(approve);
      const earlier = service.transcriptStore
        .eventsView(profile.id, session.id)
        .find((event) => event.runId === correction.id && event.kind === "user");
      service.transcriptStore.setContextExcluded({
        profileId: profile.id,
        sessionId: session.id,
        eventId: earlier.id,
        contextExcluded: true,
      });
      const withdrawn = await directRun(session, "看看当前的监控");
      assert.equal(
        (await viaHelper(withdrawn, "watch_get", { watchId: enabled.watch.id })).watch.target
          .unavailable,
        true,
      );
      await finish(withdrawn);
    },
  );

  await t.test(
    "a saved proposal resumes from its own confirmation choice and rejects superseded choices",
    async () => {
      const profile = await createReviewAgent("Watch choices");
      const session = (
        await ipc("chat.session.create", {
          operationId: id(),
          profileId: profile.id,
          workspace: null,
          createdAt: now,
        })
      ).session;
      const original = quote(CHAT_URL);
      const initial = await directRun(session, original);
      await finish(initial);
      const resume = "按刚才的要求创建";
      const run = await directRun(session, resume);
      const definition = stock(CHAT_URL);
      const prepare = { sourceQuote: resume, earlierUserQuotes: [original], definition };
      const pending = await viaHelper(run, "watch_prepare", prepare);
      const { setupId, confirmationQuestionId } = pending;
      assert.equal(pending.needsConfirmation, true);
      assert.match(confirmationQuestionId, /^watch_confirm_/u);
      assert.equal(
        (await viaHelper(run, "watch_list", { setupId })).pendingSetup.confirmationQuestionId,
        confirmationQuestionId,
      );
      async function choose(run, fieldId, answer) {
        const waiting = host.request("mcpServer/elicitation/request", {
          threadId: run.runtimeSessionRef.sessionId,
          turnId: run.runtimeTurnRef.turnId,
          serverName: "shoggoth",
          message: "确认启用这份库存提醒？",
          requestedSchema: {
            type: "object",
            properties: { [fieldId]: { type: "string", enum: ["确认启用", "取消"] } },
            required: [fieldId],
          },
        });
        const requestId = await until(
          () => service.workDispatcher.getRun(run.id).waitingRequestId,
          "watch confirmation",
        );
        await ipc("run.input.respond", {
          operationId: id(),
          createdAt: now,
          runId: run.id,
          requestId,
          action: "submit",
          answers: { [fieldId]: answer },
        });
        await waiting;
      }
      const create = { setupId, sourceQuote: "确认启用", definition };
      await choose(run, "other_setting", "确认启用");
      await assert.rejects(directTool(run, "watch_create", create), {
        code: "WATCH_SETUP_CONFIRM",
      });
      await choose(run, confirmationQuestionId, "确认启用");
      const amended = { ...definition, stopAfterDelivery: true };
      const change = await viaHelper(run, "watch_prepare", {
        setupId,
        sourceQuote: resume,
        definition: amended,
      });
      assert.notEqual(change.confirmationQuestionId, confirmationQuestionId);
      await assert.rejects(directTool(run, "watch_create", { ...create, definition: amended }), {
        code: "WATCH_SETUP_STALE",
      });
      await choose(run, change.confirmationQuestionId, "确认启用");
      const enabled = await viaHelper(run, "watch_create", {
        sourceQuote: "确认启用",
        definition: amended,
      });
      assert.equal(enabled.watch.state, "enabled");
      assert.equal(
        (
          await viaHelper(run, "watch_create", {
            setupId,
            sourceQuote: resume,
            definition: amended,
          })
        ).watch.id,
        enabled.watch.id,
      );
      assert.equal((await viaHelper(run, "watch_list", {})).pendingSetups, undefined);
      await finish(run);

      const cancelRun = await directRun(session, "另建一条提醒");
      const other = await viaHelper(cancelRun, "watch_prepare", {
        sourceQuote: "另建一条提醒",
        earlierUserQuotes: [resume],
        definition,
      });
      await choose(cancelRun, other.confirmationQuestionId, "取消");
      assert.equal(
        (
          await viaHelper(cancelRun, "watch_prepare", {
            setupId: other.setupId,
            sourceQuote: "取消",
            cancel: true,
          })
        ).state,
        "canceled",
      );
      await assert.rejects(
        directTool(cancelRun, "watch_create", {
          setupId: other.setupId,
          sourceQuote: "取消",
          definition,
        }),
        { code: "WATCH_CANCELED" },
      );
      assert.equal((await viaHelper(cancelRun, "watch_list", {})).watches.length, 1);
      await finish(cancelRun);
    },
  );

  await service.stop({ notify: false });
  const backupId = "condition-watch-verification";
  const backup = createAuthorityBackup({ paths, backupId });
  assert.ok(backup.manifest.entries.some((entry) => entry.path === "condition-watches.sqlite"));
  const restoredState = path.join(root, "restored-state");
  restoreAuthorityBackup({ paths, backupId, destinationStateDir: restoredState });
  const restored = new ConditionWatchStore({
    paths: { ...paths, stateDir: restoredState },
    now: () => now,
  }).open();
  try {
    assert.equal(restored.get(created.id).state, "paused");
    assert.equal(restored.get(created.id).checkpoint, null);
    assert.equal(restored.get(created.id).test, null);
    assert.equal(restored.get(direct.id).state, "completed");
    assert.equal(
      restored.history(created.id).checks.find((check) => check.event?.state === "published").event
        .receipt.messageId,
      message.id,
    );
    assert.deepEqual(restored.pending(now), []);
  } finally {
    restored.close();
  }
});

test("store recovery interrupts an unfinished read and authority restore revokes its previews and pending delivery", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-store-")));
  const paths = { stateDir: path.join(root, "state"), trustedRoot: root };
  fs.mkdirSync(paths.stateDir, { mode: 0o700 });
  let now = Date.now();
  const store = new ConditionWatchStore({ paths, now: () => now }).open();
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const rule = normalizeDefinition(stock(CHAT_URL, { notifyIfInitiallyMatched: true }));
  const target = {
    kind: "chat",
    profileId: "profile",
    sessionKey: "chat",
    sessionId: "session",
    messageId: null,
  };
  const watchId = `watch-${"a".repeat(64)}`;
  const saved = store.operation("create", watchId, rule, () => store.create(watchId, rule, target));
  const tested = store.saveTest(saved.id, 1, 1, {
    ok: true,
    expiresAt: now + MINUTE,
    version: 1,
    epoch: 1,
    binding: { url: CHAT_URL },
  });
  const enabled = store.operation("enable", saved.id, true, () => store.setEnabled(tested, true));
  const inFlight = store.claim(enabled.id, now).check;
  store.close();
  now += 10;
  store.open();
  store.recover();
  assert.equal(store.getCheck(inFlight.id).outcome, "interrupted");
  const { check } = store.claim(enabled.id, now);
  assert.equal(store.rememberCheck(enabled.id, "manual-coalesced", check.id), check.id);
  assert.deepEqual(store.manualCheck(enabled.id, "manual-coalesced"), { id: check.id });
  const event = store.settle(check, {
    outcome: "hit",
    reason: "matched",
    checkpoint: { baseline: { value: true, matched: true } },
    evidence: { value: true },
  });
  assert.equal(event.state, "review_queued");
  const pendingId = "setup-" + "c".repeat(64);
  store.saveSetup(target, { id: pendingId, state: "pending", refs: [] });
  store.recover({ restore: true });
  assert.equal(store.getSetup(target, pendingId).state, "canceled");
  assert.deepEqual(store.pendingSetups(target), []);
  assert.equal(store.get(enabled.id).state, "paused");
  assert.equal(store.get(enabled.id).binding, null);
  assert.equal(store.event(event.id).state, "canceled");
});

test("restart with an interrupted slot at the same clock value claims a new slot without reusing the identity", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-slot-")));
  const paths = { stateDir: path.join(root, "state"), trustedRoot: root };
  fs.mkdirSync(paths.stateDir, { mode: 0o700 });
  let now = Date.now();
  const store = new ConditionWatchStore({ paths, now: () => now }).open();
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const rule = normalizeDefinition(stock(CHAT_URL));
  const target = {
    kind: "chat",
    profileId: "profile",
    sessionKey: "chat",
    sessionId: "session",
    messageId: null,
  };
  const watchId = `watch-${"b".repeat(64)}`;
  const watch = store.operation("create", watchId, rule, () => store.create(watchId, rule, target));
  const tested = store.saveTest(watch.id, 1, 1, {
    ok: true,
    expiresAt: now + MINUTE,
    version: 1,
    epoch: 1,
    binding: { url: CHAT_URL },
  });
  const enabled = store.operation("enable", watch.id, true, () => store.setEnabled(tested, true));
  const first = store.claim(enabled.id, now).check;
  store.close();
  store.open();
  store.recover();
  assert.equal(store.getCheck(first.id).outcome, "interrupted");
  assert.equal(store.claim(watchId, now), null);
  now += 1;
  const second = store.claim(watchId, now).check;
  assert.notEqual(first.id, second.id);
  const result = store.settle(second, {
    outcome: "seed",
    reason: "baseline",
    checkpoint: { baseline: { value: false, matched: false } },
  });
  assert.equal(result, null);
  assert.equal(store.get(watchId).checkpoint.baseline.value, false);
});

test("review quota survives restart and deletion, and upgrading the original watch database keeps its watches", (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-review-quota-")));
  const paths = { stateDir: path.join(root, "state"), trustedRoot: root };
  fs.mkdirSync(paths.stateDir, { mode: 0o700 });
  let now = Date.UTC(2026, 10, 13, 2);
  const store = new ConditionWatchStore({ paths, now: () => now }).open();
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const target = {
    kind: "chat",
    profileId: "profile",
    sessionKey: "chat",
    sessionId: "session",
    messageId: null,
  };
  const definition = normalizeDefinition(stock(CHAT_URL));
  const legacyId = `watch-${"0".repeat(64)}`;
  store.operation("legacy", legacyId, definition, () => store.create(legacyId, definition, target));
  store.db.exec(`DROP TABLE follow_up_operations; DROP TABLE follow_up_events; DROP TABLE follow_up_steps;
    DROP TABLE follow_up_actions; DROP TABLE follow_up_outbox; DROP TABLE follow_ups;
    DROP TABLE review_attempts; DROP TABLE composio_receipts; DROP TABLE watch_setups; PRAGMA user_version=1`);
  store.close();
  store.open();
  assert.deepEqual(store.get(legacyId).definition, definition);
  assert.equal(store.db.prepare("PRAGMA user_version").get().user_version, 6);
  const route = {
    bindingId: "binding",
    runtime: "codex",
    model: "model",
    fingerprint: "fixed-route",
  };
  function create(index) {
    const watchId = `watch-${index.toString(16).padStart(64, "0")}`;
    const url = `https://example.com/test-${index}`;
    const rule = normalizeDefinition(
      stock(url, { action: "agent_review", reviewInstruction: "Review only if available." }),
    );
    const watch = store.operation(`create-${index}`, watchId, rule, () =>
      store.create(watchId, rule, target),
    );
    const tested = store.saveTest(watch.id, 1, 1, {
      ok: true,
      expiresAt: now + MINUTE,
      version: 1,
      epoch: 1,
      binding: { url },
    });
    return store.operation(`enable-${index}`, watch.id, true, () => store.setEnabled(tested, true));
  }
  function hit(watch, index) {
    const check = store.claim(watch.id, now, `check-${watch.id}-${index}`).check;
    return store.settle(check, {
      outcome: "hit",
      reason: "matched",
      checkpoint: { baseline: { value: true } },
      evidence: { value: true },
    });
  }
  for (const [watchIndex, reviewCount] of [30, 30, 30, 10].entries()) {
    const watch = create(watchIndex + 1);
    for (let index = 1; index <= reviewCount; index++) {
      const event = hit(watch, index);
      const claim = store.claimReview(event.id, route);
      assert.equal(claim.state, "reviewing");
      assert.equal(store.claimReview(event.id, route), null);
      store.settleReview(event.id, claim.review.operationId, {
        decision: "dismiss",
        note: "Reviewed",
        usage: { inputTokens: 1, outputTokens: 2 },
      });
    }
    if (watchIndex === 0) {
      const event = hit(watch, 31);
      assert.equal(
        store.claimReview(event.id, route),
        null,
        "the 31st review of one watch exceeds its daily limit",
      );
      assert.equal(store.event(event.id).reason, "WATCH_REVIEW_LIMITED");
      store.operation("delete-review-watch", watch.id, true, () => store.delete(watch));
    }
  }
  const overflow = create(5);
  const event = hit(overflow, 1);
  store.close();
  store.open();
  store.recover();
  assert.equal(
    store.claimReview(event.id, route),
    null,
    "the 101st review exceeds the Profile limit even after deletion and restart",
  );
  assert.equal(store.event(event.id).reason, "WATCH_REVIEW_LIMITED");
  assert.deepEqual(
    store.db
      .prepare(
        "SELECT sum(input_tokens) AS input, sum(output_tokens) AS output FROM review_attempts",
      )
      .get(),
    Object.assign(Object.create(null), { input: 100, output: 200 }),
  );
  now += 86_400_000;
  store.operation("retry-next-day", overflow.id, event.id, () => store.retry(overflow, event.id));
  const claim = store.claimReview(event.id, route);
  store.close();
  store.open();
  store.recover();
  assert.equal(store.event(event.id).state, "review_uncertain");
  assert.deepEqual(store.pendingReviews(now, 10), []);
  assert.equal(
    store.settleReview(event.id, claim.review.operationId, { decision: "report" }),
    null,
  );
  assert.equal(store.event(event.id).state, "review_uncertain");
});
