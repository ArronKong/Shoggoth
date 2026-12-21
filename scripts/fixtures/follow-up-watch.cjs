"use strict";

// Isolated watches use the real probe, SQLite scheduler and delivery
// path. Only remote data, conversation host and review model are fixtures.
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runInvestigation } = require("../../app/agent-service/follow-up-investigation");
const { ConditionWatchService } = require("../../app/agent-service/condition-watch-service");
const { ConditionWatchStore } = require("../../app/agent-service/condition-watch-store");
const { probe } = require("../../app/agent-service/condition-watch-probe");
const watch = require("../../app/agent-service/condition-watch-protocol");
const follow = require("../../app/agent-service/follow-up-protocol");
const { noticeModel, isNotice } = require("./watch-notification.cjs");

const agentId = "fixture-agent";
const source = {
  kind: "product_offer",
  sku: "BLUE-256",
  currency: "CNY",
  url: "https://merchant.example.org/store",
  seller: "Test Store",
  condition: "NewCondition",
  compareHistory: true,
};
const rule = {
  name: "蓝色 256GB",
  source,
  intervalMs: 60_000,
  predicate: { op: "lte", value: 50_000, unit: "CNY" },
};

async function fixture(t, stage = "B") {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "price-follow-up-")));
  const stateDir = path.join(root, "state");
  fs.mkdirSync(stateDir, { mode: 0o700 });
  const profile = { agentId, id: "fixture-profile", enabled: true };
  const session = {
    workspace: root,
    sessionKey: randomUUID(),
    id: randomUUID(),
    profileId: profile.id,
    status: "ready",
  };
  const events = [],
    errors = [],
    reviews = [],
    requests = [];
  const data = {
    root,
    events,
    reviews,
    requests,
    noticesAuthored: [],
    price: "399",
    time: 1_790_000_000_000,
  };
  const now = () => data.time;
  const restart = async (nextStage) => {
    await data.service?.close();
    data.store?.close();
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const store = (data.store = new ConditionWatchStore({
      paths: { stateDir, trustedRoot: root },
      now,
      upgradeFollowUps: !!nextStage,
    }).open());
    data.service = new ConditionWatchService({
      store,
      followUpStage: nextStage,
      now,
      setTimer: () => ({ unref() {} }),
      clearTimer() {},
      onError: (e) => errors.push(e),
      products: {
        getWorkRun: () => null,
        getAgentProfile: (id) => id === profile.id && profile,
        listAgentProfilesReadOnly: () => [
          profile,
          { id: "fixture-other", agentId: "agent-two", enabled: true },
        ],
      },
      groups: { store: { isInternalSessionKey: () => false } },
      allowDirectory: () => !data.revoked,
      protectedRoots: [],
      runInvestigation: (input) =>
        runInvestigation({ ...input, request: (...args) => data.request(...args) }),
      privateSession: () => !!data.hidden,
      sessions: {
        getSession: (key) => (key === session.sessionKey ? session : null),
        touchSession() {},
      },
      getRunSessionKey: () => session.sessionKey,
      transcripts: {
        ensureSession() {},
        eventsView: () => events,
        getEvent: (_p, _s, id) => events.find((e) => e.id === id),
        appendEvent(event) {
          assert.equal(event.sessionId, session.id);
          assert(!events.some((e) => e.id === event.id));
          events.push(event);
          return event;
        },
      },
      sanitize: (value) => value,
      resolveReview: () => ({ fingerprint: "fixture" }),
      generateReview: async (input) => {
        if (isNotice(input)) return noticeModel(input, data.noticesAuthored);
        input.assertCurrent();
        input.recordModel("fixture");
        const evidence = JSON.parse(input.prompt.split("Evidence (JSON): ").at(-1));
        reviews.push(evidence);
        assert(!input.tools);
        await data.onReview?.(input);
        return {
          model: "fixture",
          text: JSON.stringify({
            decision: "report",
            evidenceIds: [evidence.id],
            note: "测试复核已完成。",
          }),
        };
      },
      readProbe: (definition, options) =>
        probe(definition, {
          ...options,
          request: async (url) => {
            requests.push({ url, preview: options.preview });
            const body = {
              "@type": "Product",
              name: rule.name,
              sku: source.sku,
              offers: {
                "@type": "Offer",
                price: data.price,
                priceCurrency: source.currency,
                seller: data.seller ?? source.seller,
                itemCondition: source.condition,
              },
            };
            return {
              url,
              status: 200,
              headers: {
                "content-type": "application/ld+json",
                date: new Date(now()).toUTCString(),
              },
              body: Buffer.from(JSON.stringify(body)),
            };
          },
        }),
    });
    await data.service.open();
  };
  t.after(async () => {
    await data.service.close();
    data.store.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(errors, []);
  });
  await restart(stage);
  const run = async (method, params) => {
    const args = watch.validateParams(method, params);
    return watch.validateResult(method, await data.service.handle(method, args));
  };
  const get = async () => (await run("watch.get", { watchId: data.id })).watch;
  const change = async (method, extra = {}) => {
    const args = { watchId: data.id, expectedRevision: data.store.get(data.id).revision, ...extra };
    if (method !== "watch.test") args.operationId = randomUUID();
    return (await run(method, args)).watch;
  };
  const create = async (definition = rule) => {
    const target = { sessionKey: session.sessionKey };
    const draft = await run("watch.create", { definition, operationId: randomUUID(), target });
    data.id = draft.watch.id;
    const tested = await change("watch.test");
    assert.equal(tested.preview.ok, true);
    return change("watch.setEnabled", { enabled: true });
  };
  const invoke = async (method, args) =>
    follow.validateResult(method, await data.service.followUps.handle(method, args), args);
  const list = async (id = agentId) => (await invoke("followUp.list", { agentId: id })).items;
  const detail = async (id = agentId, sessionKey, includeUsage) =>
    (
      await invoke("followUp.detail", {
        agentId: id,
        id: data.id,
        ...(sessionKey && { sessionKey }),
        ...(includeUsage !== undefined && { includeUsage }),
      })
    ).item;
  const tick = async (price, advance = 60_000) => {
    data.time += advance;
    data.price = price;
    for (let n = 0; n < 4; n++) {
      data.service.tick();
      await Promise.all(
        [
          ...data.service.tasks.values(),
          ...data.service.reviews.values(),
          ...data.service.deliveryChecks.values(),
        ].map((task) => task.promise),
      );
    }
    assert.deepEqual(errors, []);
  };
  const turn = (text) => {
    const run = {
      id: randomUUID(),
      source: "chat",
      profileId: profile.id,
      workspace: root,
      status: "running",
    };
    events.push({
      id: randomUUID(),
      runId: run.id,
      kind: "user",
      seq: events.length + 1,
      occurredAt: now(),
      content: { text },
    });
    return (name, args) =>
      data.service.tool(name, args, {
        run,
        assertCurrent() {},
        operationId: randomUUID(),
        signal: new AbortController().signal,
      });
  };
  return Object.assign(data, { restart, get, change, create, list, detail, tick, turn });
}

module.exports = { fixture, rule, source };
