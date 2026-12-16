"use strict";

const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { normalizeDefinition, digest } = require("../app/agent-service/condition-watch-protocol");

const owner = "owner@example.test",
  recipient = "vendor@example.test";
const accountId = "ca_fixture",
  userId = "fixture-user",
  apiKey = "uak_fixture_boundary";
const slug = "GMAIL_NEW_GMAIL_MESSAGE",
  triggerId = "ti_fixture";
const originalId = (index) => (256 + index).toString(16);
const replyId = (index) => (512 + index).toString(16);
const threadId = (index) => (768 + index).toString(16);

function fakeMailbox(state) {
  const message = (index, reply) => ({
    id: reply ? replyId(index) : originalId(index),
    threadId: threadId(index),
    internalDate: String(reply ? reply.at : state.sentAt),
    labelIds: reply ? [] : ["SENT"],
    payload: {
      headers: [
        { name: "From", value: reply ? recipient : owner },
        { name: "To", value: reply ? owner : recipient },
        { name: "Subject", value: "Fixture quotation" },
        {
          name: "Message-ID",
          value: `<${reply ? replyId(index) : originalId(index)}@example.test>`,
        },
        ...(reply ? [{ name: "In-Reply-To", value: `<${originalId(index)}@example.test>` }] : []),
      ],
    },
  });
  const thread = (index) => {
    const reply = state.replies.find((row) => row.index === index);
    return reply ? [message(index), message(index, reply)] : [message(index)];
  };
  const envelope = (data) => Response.json({ successful: true, data });
  return async (rawUrl, init) => {
    const url = new URL(rawUrl);
    assert.equal(url.origin, "https://backend.composio.dev");
    assert.equal(init.headers["x-user-api-key"], apiKey);
    const route = url.pathname.replace("/api/v3.1/", "");
    const tool = route.split("/").at(-1);
    if (route === "connected_accounts")
      return Response.json({
        items: [{ id: accountId, user_id: userId, toolkit: { slug: "gmail" }, status: "ACTIVE" }],
      });
    if (route === "triggers_types/" + slug)
      return Response.json({ slug, type: "webhook", toolkit: { slug: "gmail" } });
    const tools = [
      "GMAIL_GET_PROFILE",
      "GMAIL_LIST_HISTORY",
      "GMAIL_FETCH_MESSAGE_BY_THREAD_ID",
      "GMAIL_FETCH_MESSAGE_BY_MESSAGE_ID",
    ];
    if (tools.includes(tool) && route === "tools/" + tool)
      return Response.json({ slug: tool, version: "fixture" });
    const body = JSON.parse(init.body);
    assert.equal(body.connected_account_id, accountId);
    assert.equal(body.user_id, userId);
    if (route === "trigger_instances/" + slug + "/upsert")
      return Response.json({ type: "webhook", trigger_id: triggerId });
    if (!tools.includes(tool) || route !== "tools/execute/" + tool) {
      state.forbidden.push(route);
      assert.fail("Unexpected endpoint " + route);
    }
    const args = body.arguments;
    state.reads.push(tool);
    state.onRead?.();
    const historyId = String(100 + state.replies.length + (state.historyOffset ?? 0));
    if (tool === "GMAIL_GET_PROFILE") return envelope({ emailAddress: owner, historyId });
    if (tool === "GMAIL_LIST_HISTORY") {
      if (state.expireHistory)
        return Response.json({ successful: false, error: "404 history expired" });
      const history = state.replies.map(({ index }, offset) => ({
        id: String(101 + offset + (state.historyOffset ?? 0)),
        messagesAdded: [{ message: { id: replyId(index), threadId: threadId(index) } }],
      }));
      return envelope({
        historyId,
        history: history.filter((row) => Number(row.id) > Number(args.start_history_id)),
      });
    }
    if (tool === "GMAIL_FETCH_MESSAGE_BY_THREAD_ID") {
      const index = parseInt(args.thread_id, 16) - 768;
      assert.ok(state.indices.includes(index));
      const snapshot = { id: args.thread_id, messages: thread(index) };
      if (state.heldRead?.index === index) {
        const held = state.heldRead;
        held.entered.resolve({ tool, replyIds: snapshot.messages.slice(1).map((row) => row.id) });
        // Intentionally ignore abort at the remote boundary: the caller must
        // discard a successful body that was already being returned.
        await held.released.promise;
      }
      return envelope(snapshot);
    }
    assert.equal(args.format, "metadata");
    const found = state.indices.flatMap(thread).find((row) => row.id === args.message_id);
    assert.ok(found);
    return envelope(found);
  };
}

async function runService(root, state, withFixture) {
  const { createAgentService, PROTOCOL_VERSION } = require("../app/agent-service/server");
  const { resolveServicePaths } = require("../app/agent-service/paths");
  const { requestService, readClientToken } = require("../app/agent-service/client");
  const { DEFAULT_AGENT_PROFILE_ID } = require("../app/agent-service/product-store");
  const { probe } = require("../app/agent-service/condition-watch-probe");
  const { ShoggothBackend } = require("../app/core/shoggoth-backend");
  const { buildActivityPage, computeTaskStats } = require("../app/core/dashboard-activity");
  const paths = resolveServicePaths({
    homeDir: root,
    trustedRoot: root,
    stateRoot: root + "/state",
    profileRoot: root + "/profiles",
    cacheRoot: root + "/cache",
  });
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (value) => Buffer.from(value),
    decryptString: (value) => Buffer.from(value).toString(),
  };
  const fetchImpl = fakeMailbox(state),
    desktop = [];
  const ordinaryUrl = "https://fixture.example.test/item";
  const service = createAgentService({
    paths,
    safeStorage,
    followUpStage: "A",
    now: () => state.now,
    prewarmMcpAuth: false,
    autoSparkNotes: false,
    setCronTimer: () => 1,
    clearCronTimer() {},
    composioWatchConnectFetch: fetchImpl,
    composioWatchFetch: fetchImpl,
    ...(state.manualTimers && {
      setConditionWatchTimer: () => ({}),
      clearConditionWatchTimer() {},
    }),
    composioWatchOpenStream: () => ({
      online: true,
      ready: Promise.resolve(),
      close: async () => {},
    }),
    conditionWatchReadProbe: (definition, options) =>
      probe(definition, {
        ...options,
        request: async (url) => {
          assert.equal(url, ordinaryUrl);
          return {
            url,
            status: 200,
            headers: { "content-type": "application/json" },
            body: Buffer.from(JSON.stringify({ available: state.ordinaryAvailable === true })),
          };
        },
      }),
    notificationSender: async (notice) => {
      desktop.push(notice);
      return { state: "submitted" };
    },
  });
  await service.start();
  const watch = service.conditionWatchService;
  const store = service.conditionWatchStore.followUps;
  const backend = new ShoggothBackend({ paths });
  let ordinaryReviews = 0;
  watch.resolveReview = () => ({
    fingerprint: "fixture",
    runtime: "codex",
    bindingId: "fixture",
    model: "fixture",
  });
  watch.generateReview = async (input) => {
    if (input.operationId.startsWith("watch-notice-"))
      return require("./fixtures/watch-notification.cjs").noticeModel(input);
    const { prompt, recordModel } = input;
    const line = prompt.split("\n").at(-1);
    assert.ok(line.startsWith("Evidence (JSON): "));
    const { id } = JSON.parse(line.slice("Evidence (JSON): ".length));
    assert.equal(typeof id, "string");
    ordinaryReviews++;
    recordModel("fixture");
    return {
      model: "fixture",
      text: JSON.stringify({
        decision: "report",
        evidenceIds: [id],
        note: "The fixture item is available.",
      }),
    };
  };
  const published = watch.onDirectPublished;
  const eventAt = new Map(),
    destinations = new Map(),
    timings = new Map();
  let interruptedSession = null;
  watch.onDirectPublished = (payload) => {
    if (payload.sessionKey === interruptedSession) process.kill(process.pid, "SIGKILL");
    const index = destinations.get(payload.sessionKey);
    if (eventAt.has(index)) {
      const entries = timings.get(index) ?? [];
      entries.push(performance.now() - eventAt.get(index));
      timings.set(index, entries);
    }
    return published(payload);
  };
  const ipc = (method, params) =>
    requestService(paths, {
      id: randomUUID(),
      token: readClientToken(paths),
      version: PROTOCOL_VERSION,
      method,
      params,
    });
  const commands = {
    async seed({ records, multiple, sessionsOnly = false }) {
      const profiles = [service.productStore.getAgentProfile(DEFAULT_AGENT_PROFILE_ID)];
      if (multiple) {
        const created = await ipc("agent.create", {
          operationId: randomUUID(),
          backendId: "shoggoth",
          name: "Fixture Agent 2",
          defaultCwd: null,
          createdAt: state.now,
        });
        profiles.push(service.productStore.getAgentProfile(created.profile.id));
      }
      const accounts = [];
      for (const profile of profiles) {
        accounts.push(
          await watch.composio.authorizePersonal(
            {
              mode: "connect",
              userApiKey: apiKey,
              userId,
              orgId: "org_fixture",
              projectId: "project_fixture",
            },
            profile.id,
            "gmail",
            accountId,
            () => {},
          ),
        );
      }
      const rows = [];
      for (const record of records) {
        const profile = profiles[record.owner ?? 0];
        const account = accounts[record.owner ?? 0];
        const { session } = await ipc("chat.session.create", {
          operationId: randomUUID(),
          profileId: profile.id,
          workspace: null,
          createdAt: state.now,
        });
        const messageId = randomUUID();
        const target = {
          kind: "chat",
          profileId: profile.id,
          sessionId: session.id,
          sessionKey: session.sessionKey,
          messageId,
        };
        service.transcriptStore.ensureSession({ profileId: profile.id, sessionId: session.id });
        service.transcriptStore.appendEvent({
          profileId: profile.id,
          sessionId: session.id,
          id: messageId,
          runId: null,
          runtimeRef: null,
          kind: "user",
          occurredAt: state.now,
          contextExcluded: false,
          content: { text: "Follow this mock message" },
        });
        if (sessionsOnly) continue;
        const rule = {
          name: "Fixture " + record.index,
          account,
          messageId: originalId(record.index),
          recipient,
          deadlineAt: record.deadlineAt,
          timeZone: record.timeZone ?? "Asia/Shanghai",
          onReply: "notify",
          ifNoReply: "remind",
          fromNow: true,
        };
        const definition = normalizeDefinition({
          name: rule.name,
          source: { kind: "composio_trigger", account, slug, config: {} },
          predicate: { op: "new_event" },
        });
        const { binding, mail } = await watch.followUps.gmail.bind({
          ...rule,
          profileId: profile.id,
        });
        const subscription = await watch.composio.subscribe(
          { target, definition, binding },
          undefined,
          () => {},
        );
        const id = "follow-" + digest([profile.id, session.id]);
        store.create(
          {
            id,
            target,
            definition,
            followUp: rule,
            binding: { ...binding, triggerId: subscription.triggerId },
            source: mail,
            state: "waiting",
            nextDueAt: state.now,
            force: true,
          },
          "fixture:" + id,
        );
        rows.push({ ...target, id, agentId: profile.agentId || profile.id, index: record.index });
        destinations.set(session.sessionKey, record.index);
      }
      return rows;
    },
    async drive(input) {
      const known = new Set(state.replies.map((reply) => reply.index));
      const enqueuedAt = performance.now();
      for (const reply of input.replies)
        if (!known.has(reply.index)) eventAt.set(reply.index, enqueuedAt);
      state.now = input.now;
      state.replies = input.replies;
      if (input.historyOffset !== undefined) state.historyOffset = input.historyOffset;
      if (input.expireHistory !== undefined) state.expireHistory = input.expireHistory;
      if (input.ordinaryAvailable !== undefined) state.ordinaryAvailable = input.ordinaryAvailable;
      for (const index of input.hints ?? []) {
        watch.acceptComposioEvent({
          accountId,
          userId,
          triggerId,
          slug,
          id: "push-" + index,
          data: { id: replyId(index), threadId: threadId(index) },
        });
      }
      for (let turn = 0; turn < 24; turn++) {
        watch.tick();
        const jobs = [
          ...watch.followUps.runner.jobs.values(),
          ...watch.tasks.values(),
          ...watch.reviews.values(),
        ];
        if (!jobs.length && watch.followUps.runner.yielding) {
          // The test's wall clock is frozen. Chat admission uses real monotonic time.
          await new Promise((resolve) => setTimeout(resolve, 100));
          continue;
        }
        if (!jobs.length) break;
        await Promise.all(jobs.map((job) => job.promise));
        assert.ok(turn < 23, "Follow-up runner did not settle at a fixed clock");
      }
      return commands.inspect(input.rows);
    },
    async deadlineBatch({ rows, now, replies }) {
      // Measure only the clock edge -> durable terminal decision. The
      // Service has already started. IPC and chat publication finish later.
      const { AsyncLocalStorage } = require("node:async_hooks");
      const owner = new AsyncLocalStorage();
      const costs = new Map(rows.map((row) => [originalId(row.index), { reads: 0, checks: 0 }]));
      const gmail = watch.followUps.gmail;
      const check = gmail.check,
        verify = watch.followUps.verifyMailbox,
        patch = store.patch;
      const firstRead = state.reads.length,
        samples = [];
      state.onRead = () => {
        owner.getStore().reads++;
      };
      gmail.check = function (input, ...args) {
        const cost = costs.get(input.mail.messageId);
        cost.checks++;
        return owner.run(cost, () => check.call(this, input, ...args));
      };
      watch.followUps.verifyMailbox = function (row, ...args) {
        return owner.run(costs.get(row.source.messageId), () => verify.call(this, row, ...args));
      };
      store.patch = function (row, change, ...args) {
        const saved = patch.call(this, row, change, ...args);
        if (row.state === "checking" && saved.state === "completed") {
          samples.push({
            ms: performance.now() - begin,
            reason: saved.reason,
            checkedAt: saved.lastVerifiedAt,
          });
        }
        return saved;
      };
      const begin = performance.now();
      try {
        const snapshot = await commands.drive({ rows, now, replies });
        const outcomes = store.db
          .prepare(`SELECT n.state, count(*) AS count FROM follow_up_system_notices n
          JOIN follow_up_outbox o ON n.notice_id=o.id GROUP BY n.state`)
          .all();
        return {
          snapshot,
          samples,
          costs: [...costs.values()],
          reads: state.reads.length - firstRead,
          outcomes,
          reviews: store.db.prepare("SELECT count(*) AS n FROM review_attempts").get().n,
          actions: store.db.prepare("SELECT count(*) AS n FROM follow_up_actions").get().n,
        };
      } finally {
        store.patch = patch;
        gmail.check = check;
        watch.followUps.verifyMailbox = verify;
        delete state.onRead;
        owner.disable();
      }
    },
    async inspect(rows) {
      assert.deepEqual(state.forbidden, []);
      return Promise.all(
        rows.map(async (row) => {
          const { item } = await ipc("followUp.detail", { agentId: row.agentId, id: row.id });
          const events = service.transcriptStore.eventsView(row.profileId, row.sessionId);
          return {
            item,
            eventIds: events.filter((event) => event.kind === "assistant").map((event) => event.id),
          };
        }),
      );
    },
    list(agentId) {
      return ipc("followUp.list", { agentId });
    },
    detail(input) {
      return ipc("followUp.detail", input);
    },
    change(input) {
      return ipc("followUp.command", { ...input, operationId: randomUUID() });
    },
    async enterHeldRead({ row, now, replies }) {
      assert.equal(state.heldRead, undefined);
      state.now = now;
      state.replies = replies;
      const held = {
        index: row.index,
        entered: Promise.withResolvers(),
        released: Promise.withResolvers(),
      };
      state.heldRead = held;
      watch.tick();
      const job = watch.followUps.runner.jobs.get(row.id);
      assert.ok(job, "the chosen follow-up must start a read");
      return Promise.race([
        held.entered.promise,
        job.promise.then(() => {
          throw new Error("read finished before the fixture could hold it");
        }),
      ]);
    },
    async releaseHeldRead(id) {
      const held = state.heldRead;
      assert.ok(held);
      const job = watch.followUps.runner.jobs.get(id);
      state.heldRead = undefined;
      held.released.resolve();
      await job?.promise;
    },
    async revokeMailbox() {
      await watch.composio.configure(null);
      watch.refreshEventAccess();
    },
    evidence(id) {
      const row = store.get(id);
      return {
        state: row.state,
        reason: row.reason,
        epoch: row.epoch,
        revision: row.revision,
        deadlineAt: row.followUp.deadlineAt,
        cursor: row.source.historyId,
        fact: row.fact?.messageId ?? null,
        outbox: row.outbox?.kind ?? null,
      };
    },
    interruptAfterPublication(sessionKey) {
      interruptedSession = sessionKey;
    },
    deliveryState(id) {
      const { state: recordState, outbox, target } = store.get(id);
      return {
        recordState,
        state: outbox?.state,
        reason: outbox?.reason ?? null,
        sessionKey: target.sessionKey,
      };
    },
    async replaceSession(row) {
      const sessions = service.chatSessionStore;
      const binding = sessions.requestBinding(row.sessionKey, randomUUID(), state.now);
      sessions.completeBinding(
        row.sessionKey,
        binding.operationId,
        "fixture-thread-" + row.sessionId,
      );
      // Complete the remote-delete acknowledgement locally. The fixture has no
      // real runtime thread, but persists the production session tombstone.
      const deletion = sessions.requestDelete(row.sessionKey, randomUUID(), state.now);
      assert.equal(sessions.completeRemoteOperation(deletion.operationId), null);
      assert.equal(sessions.getSession(row.sessionKey), null);
      const { session } = await ipc("chat.session.create", {
        operationId: randomUUID(),
        profileId: row.profileId,
        workspace: null,
        createdAt: state.now,
      });
      return { profileId: row.profileId, sessionId: session.id, sessionKey: session.sessionKey };
    },
    async tickDeliveries(input) {
      state.now = input.now;
      watch.tick();
      await Promise.all([...watch.followUps.runner.jobs.values()].map((job) => job.promise));
    },
    sessionNotices(row) {
      return service.transcriptStore
        .eventsView(row.profileId, row.sessionId)
        .filter((event) => event.kind === "assistant")
        .map((event) => event.id);
    },
    async seedOrdinary() {
      const profileId = DEFAULT_AGENT_PROFILE_ID;
      const { session } = await ipc("chat.session.create", {
        operationId: randomUUID(),
        profileId,
        workspace: null,
        createdAt: state.now,
      });
      const id = "watch-" + digest(["ordinary", session.id]);
      const target = {
        kind: "chat",
        profileId,
        sessionId: session.id,
        sessionKey: session.sessionKey,
      };
      const definition = normalizeDefinition({
        name: "Ordinary fixture item",
        source: { kind: "public_json", url: ordinaryUrl, path: ["available"] },
        predicate: { op: "equals", value: true },
        intervalMs: 60_000,
      });
      const saved = service.conditionWatchStore.create(id, definition, target);
      await ipc("watch.test", { watchId: id, expectedRevision: saved.revision });
      const { revision } = service.conditionWatchStore.get(id);
      await ipc("watch.setEnabled", {
        watchId: id,
        expectedRevision: revision,
        enabled: true,
        operationId: randomUUID(),
      });
      return { id, sessionKey: session.sessionKey };
    },
    async dashboard(sinceMs) {
      const entries = await backend.getRecentConditionWatchActivities({ sinceMs });
      const page = buildActivityPage(entries, { kind: "task" });
      return { items: page.items, stats: computeTaskStats(entries, { sinceMs }) };
    },
    async dashboardPages(sinceMs) {
      const pages = [];
      let cursor = null;
      do {
        const page = await ipc("watch.activities", { sinceMs, cursor, limit: 6 });
        pages.push(page.items);
        cursor = page.nextCursor;
        assert.ok(pages.length < 10, "Dashboard cursor must advance");
      } while (cursor);
      return pages;
    },
    ordinary(id) {
      return ipc("watch.history", { watchId: id, limit: 10, cursor: null });
    },
    metrics() {
      return {
        byIndex: Object.fromEntries(timings),
        reads: state.reads.length,
        desktopDestinations: desktop.map((notice) => notice.coordination.target.sessionKey),
        workRuns: service.productStore.listWorkRuns().length,
        ordinaryReviews,
      };
    },
    async stop() {
      await service.stop();
      return { reads: state.reads.length, forbidden: state.forbidden, desktop: desktop.length };
    },
  };
  if (withFixture) {
    try {
      return await withFixture({ commands, ipc });
    } finally {
      await service.stop();
    }
  }
  process.on("message", async ({ id, op, input }) => {
    try {
      const value = await commands[op](input);
      process.send({ id, value }, () => {
        if (op === "stop") process.disconnect();
      });
    } catch (error) {
      process.send({ id, error: { message: error.message, code: error.code, stack: error.stack } });
    }
  });
  process.send({ ready: true });
}

module.exports = { fakeMailbox, runService };

if (require.main === module)
  runService(process.argv[2], { ...JSON.parse(process.argv[3]), forbidden: [], reads: [] }).catch(
    (error) => {
      process.send({ fatal: error.stack }, () => process.exit(1));
    },
  );
