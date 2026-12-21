"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GroupChatStore } = require("../app/agent-service/group-chat-store");
const { GroupChatService } = require("../app/agent-service/group-chat-service");
const { ConditionWatchStore } = require("../app/agent-service/condition-watch-store");
const { ConditionWatchService } = require("../app/agent-service/condition-watch-service");
const { runInvestigation } = require("../app/agent-service/follow-up-investigation");
const { probe } = require("../app/agent-service/condition-watch-probe");
const { rule: offer } = require("./fixtures/follow-up-watch.cjs");

const url = "https://github.com/foo/bar/pull/12";
const quote = "请持续审查公开 PR " + url + "，build 通过后把审查结果发回本群。";
const source = {
  kind: "github_pr",
  owner: "foo",
  repo: "bar",
  number: 12,
  requiredChecks: ["build"],
};
const definition = { name: "检查 PR 12", source, predicate: { op: "review_ready" } };
const base = "c".repeat(40),
  first = "a".repeat(40),
  second = "b".repeat(40);
const interval = 15 * 60_000;

async function fixture(t, initialQuote = quote) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "follow-group-")));
  const paths = { stateDir: path.join(root, "state"), trustedRoot: root };
  const state = { time: Date.now(), sha: first, reviews: [], system: [], errors: [], requests: [] };
  const now = () => state.time;
  const db = new GroupChatStore({ paths, now }).open();
  const store = new ConditionWatchStore({ paths, now }).open();
  const profiles = ["a", "b", "c"].map((id) => ({
    id: "profile-" + id,
    agentId: id,
    name: "agent-" + id,
    enabled: true,
  }));
  const products = {
    listAgentProfiles: () => profiles,
    listAgentProfilesReadOnly: () => profiles,
    getAgentProfile: (id) => profiles.find((profile) => profile.id === id),
  };
  const groups = new GroupChatService({ store: db, productStore: products, driver: { wake() {} } });
  const members = profiles.map(({ agentId, id, name }) => ({
    backendId: "shoggoth",
    agentId,
    profileId: id,
    displayName: name,
  }));
  const createGroup = (name) =>
    db.createGroup({ operationId: randomUUID(), name, purpose: "", members }).groupId;
  const groupId = createGroup("原始群"),
    other = createGroup("另一群");
  const member = db.getGroup(groupId).members[0];
  db.appendUserMessage({
    groupId,
    clientMessageId: randomUUID(),
    body: initialQuote,
    mentionMemberIds: [member.id],
  });
  const fence = db.advanceDriverFence();
  const { opportunity } = db.claimNext(groupId, fence);
  assert.equal(opportunity.memberId, member.id);
  const sessionKey = randomUUID();
  db.bindSession({ groupId, memberId: member.id, sessionKey, fence });
  const run = {
    id: randomUUID(),
    source: "chat",
    profileId: member.profileId,
    status: "running",
    sourceId: sessionKey,
    idempotencyKey: "shoggoth:chat-send:group-turn-" + opportunity.id,
  };
  db.recordRun({ opportunityId: opportunity.id, runId: run.id, sessionKey, fence });
  db.appendUserMessage({
    groupId: other,
    clientMessageId: randomUUID(),
    body: "OTHER_GROUP_PRIVATE",
    mentionMemberIds: [],
  });

  async function request(raw, options, phase) {
    assert.equal(options.method, "GET");
    assert.equal(options.allowRedirects, false);
    assert.ok(raw.startsWith("https://api.github.com/repos/foo/bar/"));
    const { sha } = state;
    state.requests.push({ raw, phase });
    if (phase === "publish") state.beforePublish?.();
    let data;
    if (raw.endsWith("/pulls/12"))
      data = {
        number: 12,
        state: state.closed ? "closed" : "open",
        merged: false,
        base: { sha: base, repo: { full_name: "foo/bar", private: false } },
        head: { sha },
        changed_files: 1,
        additions: 1,
        deletions: 1,
      };
    else if (raw.includes("/check-runs?"))
      data = {
        total_count: 1,
        check_runs: [
          {
            id: 1,
            name: "build",
            head_sha: sha,
            status: "completed",
            conclusion: state.failed ? "failure" : "success",
          },
        ],
      };
    else if (raw.includes("/status?"))
      data = { sha, total_count: 0, state: "pending", statuses: [] };
    else if (raw.endsWith("/compare/" + base + "..." + sha))
      data = {
        base_commit: { sha: base },
        commits: [{ sha }],
        total_commits: 1,
        files: [
          {
            filename: "a.txt",
            status: "modified",
            additions: 1,
            deletions: 1,
            changes: 2,
            patch: "@@ -1 +1 @@\n-old\n+untrusted-patch",
          },
        ],
      };
    else assert.fail(raw);
    return {
      status: 200,
      url: raw,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(data)),
    };
  }
  const service = new ConditionWatchService({
    store,
    products,
    groups,
    now,
    followUpStage: "B",
    sanitize: (value) => value,
    sessions: { getSession: () => assert.fail("no private chat access") },
    transcripts: { appendEvent: () => assert.fail("no private chat delivery") },
    setTimer: () => ({ unref() {} }),
    clearTimer() {},
    onError: (e) => state.errors.push(e),
    runInvestigation: (input) =>
      runInvestigation({ ...input, request: (raw, options) => request(raw, options, input.phase) }),
    resolveReview: () => ({ fingerprint: "review-fixture" }),
    generateReview: async (input) => {
      if (input.operationId.startsWith("watch-notice-")) {
        assert.equal(input.profileId, member.profileId);
        assert.ok(!input.prompt.includes("OTHER_GROUP_PRIVATE"));
        return require("./fixtures/watch-notification.cjs").noticeModel(input);
      }
      input.assertCurrent();
      input.recordModel("fixture");
      const evidence = JSON.parse(input.prompt.split("Evidence (JSON): ").at(-1));
      state.reviews.push(evidence);
      assert.equal(input.profileId, member.profileId);
      assert.ok(!input.tools);
      assert.ok(!input.prompt.includes("OTHER_GROUP_PRIVATE"));
      assert.ok(input.prompt.includes(initialQuote));
      state.beforeReviewResult?.();
      return {
        model: "fixture",
        text: JSON.stringify({
          decision: "report",
          evidenceIds: [evidence.id],
          note: "群内已复核本次提交。",
        }),
      };
    },
    sendSystemNotice: async (payload) => {
      state.system.push(payload);
      return { state: "submitted" };
    },
  });
  t.after(async () => {
    await service.close();
    store.close();
    db.close();
    fs.rmSync(root, { recursive: true, force: true });
    assert.deepEqual(state.errors, []);
  });
  await service.open();
  const call = (method, args, overrides = {}) =>
    service.tool(method, args, {
      run: { ...run, ...overrides },
      assertCurrent() {},
      operationId: randomUUID(),
      signal: new AbortController().signal,
    });
  let active = opportunity;
  const turn = (body, speaker = member) => {
    db.completeTurn({ opportunityId: active.id, fence, status: "completed", text: "已核对。" });
    db.appendUserMessage({
      groupId,
      clientMessageId: randomUUID(),
      body,
      mentionMemberIds: [speaker.id],
    });
    active = db.claimNext(groupId, fence).opportunity;
    assert.equal(active.memberId, speaker.id);
    const key = db.getDiscussionBinding(groupId, speaker.id)?.sessionKey ?? randomUUID();
    db.bindSession({ groupId, memberId: speaker.id, sessionKey: key, fence });
    Object.assign(run, {
      id: randomUUID(),
      profileId: speaker.profileId,
      sourceId: key,
      idempotencyKey: "shoggoth:chat-send:group-turn-" + active.id,
    });
    db.recordRun({ opportunityId: active.id, runId: run.id, sessionKey: key, fence });
    return active.causeMessageIds.at(-1);
  };
  const create = async () => {
    const result = await call("watch_create", { definition, sourceQuote: quote });
    state.id = result.watch.id;
    assert.equal(result.watch.state, "enabled", JSON.stringify(result));
    assert.deepEqual(result.watch.target, { kind: "group", groupId, name: "原始群" });
    return state.id;
  };
  const tick = async (advance = 0) => {
    state.time += advance;
    for (let n = 0; n < 5; n++) {
      service.tick();
      await Promise.all(
        [
          ...service.tasks.values(),
          ...service.reviews.values(),
          ...service.deliveryChecks.values(),
          ...service.followUps.runner.jobs.values(),
        ].map((job) => job.promise),
      );
    }
    assert.deepEqual(state.errors, []);
  };
  const restart = async () => {
    await service.close();
    store.close();
    db.close();
    db.open();
    store.open();
    await service.open();
  };
  const notices = (id = groupId) =>
    db.listMessages({ groupId: id, limit: 50 }).messages.filter((msg) => msg.origin?.watchId);
  const remove = () =>
    db.removeMember({
      groupId,
      memberId: member.id,
      expectedRosterRevision: db.getGroup(groupId).group.rosterRevision,
    });
  // Simulate replacement by a restored copy carrying all old IDs but another
  // authority. Only this test's disposable GroupChatStore is ever touched.
  const replace = () =>
    db.db
      .prepare("UPDATE meta SET value=? WHERE key='authorityId'")
      .run(JSON.stringify(randomUUID()));
  return Object.assign(state, {
    db,
    store,
    groups,
    groupId,
    other,
    member,
    opportunity,
    service,
    call,
    turn,
    create,
    tick,
    restart,
    notices,
    remove,
    replace,
  });
}

const stages = (f, steps) => ({
  name: "群内进度",
  kind: "sequence",
  timeZone: "Asia/Shanghai",
  deadlineAt: f.time + 600000,
  steps,
});
const event = (watchId) => ({ kind: "event", watchId });
const timer = (at) => ({ kind: "time", at });
async function groupPlan(f, steps) {
  const sourceQuote = "帮本群分阶段跟进，最后在本群报告进展。";
  const original = f.turn(sourceQuote);
  const setup = await f.call("watch_prepare", { sourceQuote, followUp: stages(f, steps) });
  assert.equal(setup.needsConfirmation, true);
  const args = { setupId: setup.setupId, sourceQuote, followUp: { sourceRef: setup.sourceRef } };
  await assert.rejects(f.call("watch_create", args), { code: "WATCH_SETUP_CONFIRM" });
  const confirmed = f.turn("确认");
  const { followUp } = await f.call("watch_create", { ...args, sourceQuote: "确认" });
  assert.equal(followUp.groupId, f.groupId);
  assert(!Object.hasOwn(followUp, "sessionKey"));
  return { id: followUp.id, original, confirmed };
}

test("D8 a matching quote alone cannot authorize a changed group request after preview", async (t) => {
  const f = await fixture(t);
  const watchId = await f.create();
  const sourceQuote = "在本群跟进两个阶段";
  const original = f.turn(sourceQuote + "。");
  const setup = await f.call("watch_prepare", {
    sourceQuote,
    followUp: stages(f, [event(watchId), timer(f.time + 1000)]),
  });
  f.turn("确认");
  f.db.db
    .prepare("UPDATE messages SET data=json_set(data,'$.body',?) WHERE id=?")
    .run(sourceQuote + "，先不要启用。", original);
  await assert.rejects(
    f.call("watch_create", {
      setupId: setup.setupId,
      sourceQuote: "确认",
      followUp: { sourceRef: setup.sourceRef },
    }),
    { code: "WATCH_SETUP_STALE" },
  );
  assert.equal((await f.call("watch_list", {})).followUps, undefined);
});

test("D8 a group plan revalidates the user message that edited its source", async (t) => {
  const f = await fixture(t);
  const watchId = await f.create();
  const sourceQuote = "请把任务改名为群内代码复核";
  const edit = f.turn(sourceQuote);
  await f.call("watch_update", {
    watchId,
    sourceQuote,
    expectedRevision: f.store.get(watchId).revision,
    definition: { ...definition, name: "群内代码复核" },
  });
  const request = "在本群跟进两个阶段";
  f.turn(request);
  const setup = await f.call("watch_prepare", {
    sourceQuote: request,
    followUp: stages(f, [event(watchId), timer(f.time + 1000)]),
  });
  f.turn("确认");
  f.db.db
    .prepare("UPDATE messages SET data=json_set(data,'$.body',?) WHERE id=?")
    .run("改动已撤回", edit);
  await assert.rejects(
    f.call("watch_create", {
      setupId: setup.setupId,
      sourceQuote: "确认",
      followUp: { sourceRef: setup.sourceRef },
    }),
    { code: "WATCH_SETUP_STALE" },
  );
});

test("D8 group PR receipt advances only its own confirmed plan, no private or unrelated member access", async (t) => {
  const f = await fixture(t);
  const watchId = await f.create();
  const { id } = await groupPlan(f, [event(watchId), timer(f.time + 1000)]);
  const list = await f.call("watch_list", {});
  assert.deepEqual(
    list.followUps.map((x) => x.id),
    [id],
  );
  const agentId = f.member.agentId;
  const own = f.service.followUps;
  assert.deepEqual((await own.handle("followUp.list", { agentId, view: "all" })).items, []);
  await assert.rejects(own.handle("followUp.detail", { agentId, id }), { code: "WATCH_NOT_FOUND" });
  await assert.rejects(
    own.handle("followUp.command", {
      agentId,
      id,
      expectedRevision: 1,
      action: "pause",
      operationId: randomUUID(),
    }),
    { code: "WATCH_NOT_FOUND" },
  );
  await f.tick();
  assert.equal((await f.call("watch_get", { watchId: id })).followUp.stepsDone, 1);
  assert.equal(f.notices().length, 1);
  f.turn("还有哪些跟进？", f.db.getGroup(f.groupId).members[1]);
  await assert.rejects(f.call("watch_get", { watchId: id }), { code: "WATCH_NOT_FOUND" });
  assert.equal((await f.call("watch_list", {})).followUps, undefined);
  await f.restart();
  await f.tick(1000);
  const result = f.store.followUps.get(id);
  assert.equal(result.outbox.state, "published");
  assert.equal(result.state, "completed");
  assert.equal(f.notices().length, 2);
  assert.match(f.notices()[1].body, /2\/2/);
  assert.match(f.notices()[1].body, /^我刚帮你核对了/u);
  const { groupProgress } = require("../app/agent-service/watch-notice-progress");
  assert.deepEqual(groupProgress(f.notices()[1]).steps, { done: 2, total: 2, next: "finished" });
  assert.equal(groupProgress(f.notices()[1]).taskId, undefined);
  const { renderRoomPrompt } = require("../app/agent-service/group-room-prompt");
  const prompt = renderRoomPrompt({
    group: { name: "QA" },
    member: f.member,
    members: [f.member],
    ownerId: null,
    earlier: [f.notices()[1]],
    current: [],
    order: [],
    position: 0,
    note: "test",
  });
  assert.ok(prompt.includes(JSON.stringify(groupProgress(f.notices()[1]))));
  assert.equal(groupProgress({ ...f.notices()[1], contextExcluded: true }), undefined);
  assert.equal(f.notices()[1].author.memberId, f.member.id);
  assert.deepEqual(f.notices(f.other), []);
});

test("D8 a public release before PR selects the alternate group branch and survives restart", async (t) => {
  const releaseUrl = "https://releases.example.org/feed.json";
  const sourceQuote = quote + " 同时跟进 " + releaseUrl + " 的版本变化。";
  const f = await fixture(t, sourceQuote);
  let version = "v1";
  f.service.readProbe = (input, options) =>
    probe(input, {
      ...options,
      request: async (requested) => {
        assert.equal(requested, releaseUrl);
        return {
          url: requested,
          status: 200,
          headers: { "content-type": "application/json" },
          body: Buffer.from(JSON.stringify({ version })),
        };
      },
    });
  const pr = await f.create();
  const { watch } = await f.call("watch_create", {
    sourceQuote,
    definition: {
      name: "版本发布",
      source: { kind: "public_json", url: releaseUrl, path: ["version"] },
      predicate: { op: "changed" },
      intervalMs: 60_000,
    },
  });
  const { id } = await groupPlan(f, [
    { ...event(pr), orWatchId: watch.id, orNextWatchId: pr },
    event(watch.id),
  ]);
  f.failed = true;
  await f.tick();
  assert.deepEqual(f.notices(), []);
  version = "v2";
  await f.tick(60_000);
  const progress = (await f.call("watch_get", { watchId: id })).followUp;
  assert.equal(progress.stepsDone, 1);
  assert.deepEqual(
    progress.sequence.steps.map((step) => step.watchId),
    [watch.id, pr],
  );
  assert.doesNotMatch(JSON.stringify(progress), /proof|ownerScope|sessionKey/);
  await f.restart();
  f.failed = false;
  f.service.acceptPullHint(f.member.profileId, {
    slug: "STATUS",
    id: "status1",
    data: { repository: { full_name: "foo/bar", private: false }, sha: first },
  });
  await f.tick(60_000);
  assert.equal(f.store.followUps.get(id).state, "completed");
  assert.equal(f.notices().length, 3);
  assert.match(f.notices().at(-1).body, /2\/2/);
  assert.deepEqual(f.notices(f.other), []);
});

test("D8 group progress outbox reconciles interrupted commit and checks author identity", async (t) => {
  for (const change of ["receipt", "member", "owner", "request", "confirmation", "excluded"]) {
    const f = await fixture(t);
    const { id, original, confirmed } = await groupPlan(f, [
      timer(f.time + 10),
      timer(f.time + 20),
    ]);
    if (change === "member") f.remove();
    if (change === "owner") f.replace();
    if (change === "excluded")
      f.db.db
        .prepare("UPDATE messages SET data=json_set(data,'$.contextExcluded',1) WHERE id=?")
        .run(original);
    if (change === "request" || change === "confirmation")
      f.db.db
        .prepare("UPDATE messages SET data=json_set(data,'$.body','changed') WHERE id=?")
        .run(change === "request" ? original : confirmed);
    const publish = f.groups.publishWatchReply.bind(f.groups);
    f.groups.publishWatchReply = (input) => {
      publish(input);
      throw Error("receipt interrupted");
    };
    await f.tick(21);
    f.groups.publishWatchReply = publish;
    await f.restart();
    await f.tick(31_000);
    const row = f.store.followUps.get(id);
    if (change === "receipt") {
      assert.equal(f.notices().length, 1);
      assert.equal(row.outbox.eventId, f.notices()[0].id);
      assert.equal(row.outbox.state, "published");
    } else {
      assert.equal(row.state, "failed");
      assert.equal(row.reason, "WATCH_TARGET_INVALID");
      assert.deepEqual(f.notices(), []);
    }
    assert.deepEqual(f.system, []);
  }
});

test("D8 group accepts only public price history with exact URL, seller, SKU and a genuine author", async (t) => {
  const sourceQuote =
    "帮本群跟进 " +
    offer.source.url +
    " 全新 BLUE-256，卖家 Test Store，低于 500 元就比价并报告历史价。";
  const f = await fixture(t, sourceQuote);
  let price = "699";
  f.service.readProbe = (input, options) =>
    probe(input, {
      ...options,
      request: async (requested) => {
        assert.equal(requested, offer.source.url);
        const body = {
          "@type": "Product",
          sku: offer.source.sku,
          offers: {
            "@type": "Offer",
            price,
            priceCurrency: "CNY",
            seller: offer.source.seller,
            itemCondition: offer.source.condition,
          },
        };
        return {
          url: requested,
          status: 200,
          headers: { "content-type": "application/ld+json", date: new Date(f.time).toUTCString() },
          body: Buffer.from(JSON.stringify(body)),
        };
      },
    });
  await assert.rejects(
    f.call("watch_prepare", {
      sourceQuote,
      followUp: {
        name: "mail",
        account: "test",
        messageId: "aa",
        onReply: "notify",
        ifNoReply: "remind",
        timeZone: "UTC",
        deadlineAt: f.time + 10000,
      },
    }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  await assert.rejects(
    f.call("watch_prepare", {
      sourceQuote,
      followUp: stages(f, [event("follow-" + "a".repeat(64)), timer(f.time + 200)]),
    }),
    { code: "WATCH_SOURCE_DENIED" },
  );
  await assert.rejects(
    f.call("watch_prepare", {
      sourceQuote,
      definition: { ...definition, source: { ...source, comparePath: "spec.md" } },
    }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  for (const patch of [
    { sku: "RED" },
    { sku: "BLUE" },
    { seller: "Other" },
    { url: "https://other.example.net" },
  ])
    await assert.rejects(
      f.call("watch_create", {
        sourceQuote,
        definition: { ...offer, source: { ...offer.source, ...patch } },
      }),
      { code: "WATCH_ACCESS_DENIED" },
    );
  const { watch } = await f.call("watch_create", { sourceQuote, definition: offer });
  const { id } = await groupPlan(f, [event(watch.id), timer(f.time + 90_000)]);
  await f.tick();
  assert.equal((await f.call("watch_get", { watchId: watch.id })).watch.priceHistory.count, 1);
  await f.restart();
  price = "479";
  await f.tick(60_000);
  assert.equal(f.reviews.length, 1);
  assert.equal(f.reviews[0].observation.priceHistory.count, 1);
  assert.equal(f.store.followUps.get(id).sequence.steps[0].completedAt, f.time);
  await f.tick(30_000);
  assert.equal(f.notices().length, 2);
  assert.deepEqual(f.notices(f.other), []);
});

test("an actual group turn authorizes only its public PR, required checks, original message and destination", async (t) => {
  const f = await fixture(t);
  await assert.rejects(f.call("watch_create", { sourceQuote: "非原话", definition }), {
    code: "MCP_TOOL_FORBIDDEN",
  });
  await assert.rejects(
    f.call("watch_create", { sourceQuote: quote, definition }, { sourceId: "different" }),
    { code: "MCP_TOOL_FORBIDDEN" },
  );
  for (const change of [
    { number: 13 },
    { number: 1 },
    { requiredChecks: ["not-requested"] },
    { requiredChecks: ["foo"] },
    { requiredChecks: ["buil"] },
  ]) {
    await assert.rejects(
      f.call("watch_create", {
        sourceQuote: quote,
        definition: { ...definition, source: { ...source, ...change } },
      }),
      { code: "WATCH_ACCESS_DENIED" },
    );
  }
  await assert.rejects(
    f.call("watch_create", {
      sourceQuote: quote,
      definition: {
        name: "log",
        source: { kind: "workspace_file", path: "x.log", mode: "diagnose" },
        predicate: { op: "stable_version" },
      },
    }),
    { code: "WATCH_ACCESS_DENIED" },
  );
  assert.equal(f.requests.length, 0);
  const id = await f.create();
  assert.equal(await f.create(), id);
  assert.deepEqual(f.store.get(id).target, {
    kind: "group",
    profileId: f.member.profileId,
    ownerScope: f.db.getOwnerScope(),
    groupId: f.groupId,
    memberId: f.member.id,
    messageId: f.opportunity.causeMessageIds.at(-1),
  });
  f.failed = true;
  await f.tick();
  assert.equal(f.reviews.length, 0);
  f.failed = false;
  await f.tick(interval);
  assert.equal(f.reviews.length, 1);
  assert.equal(
    f.store.get(id).budget.calls,
    f.requests.filter((call) => call.phase !== "preview").length,
  );
  assert.equal(f.store.get(id).budget.reviews, 1);
  assert.equal(f.store.get(id).budget.wakes, 2);
  const [notice] = f.notices();
  assert.ok(notice);
  assert.equal(notice.origin.watchId, id);
  assert.equal(notice.author.memberId, f.member.id);
  assert.equal(notice.watchDetails.sources[0].href, url);
  assert.ok(notice.body.includes("群内已复核"));
  assert.equal(f.system.length, 1);
  await f.restart();
  await f.tick(interval);
  assert.deepEqual(
    f.notices().map((m) => m.id),
    [notice.id],
  );
  f.sha = second;
  await f.tick(interval);
  assert.equal(f.notices().length, 2);
  assert.equal(f.reviews.length, 2);
  f.closed = true;
  await f.tick(interval);
  assert.equal(f.store.get(id).state, "completed");
  assert.equal(f.notices(f.other).length, 0);
});

async function interruptAfterCommit(t) {
  const f = await fixture(t);
  const publish = f.groups.publishWatchReply.bind(f.groups);
  f.groups.publishWatchReply = (input) => {
    publish(input);
    throw Object.assign(new Error("after group commit"), { committedUncertain: true });
  };
  await f.create();
  await f.tick();
  const [notice] = f.notices();
  assert.ok(notice);
  assert.equal(f.store.event(notice.origin.watchEventId).state, "needs_verification");
  f.groups.publishWatchReply = publish;
  return { f, notice };
}

test("a committed group message with interrupted receipt is reconciled exactly once after restart", async (t) => {
  const { f, notice } = await interruptAfterCommit(t);
  await f.restart();
  await f.tick(31_000);
  assert.equal(f.store.event(notice.origin.watchEventId).receipt.messageId, notice.id);
  assert.deepEqual(
    f.notices().map((m) => m.id),
    [notice.id],
  );
  assert.equal(f.reviews.length, 1);
  assert.equal(f.notices(f.other).length, 0);
});

for (const change of ["owner", "author"]) {
  test(
    "same group and message IDs cannot validate a pending receipt after a change in " + change,
    async (t) => {
      const { f, notice } = await interruptAfterCommit(t);
      if (change === "owner") f.replace();
      else {
        const otherMember = f.db
          .getGroup(f.groupId)
          .members.find((item) => item.id !== f.member.id);
        f.db.db
          .prepare("UPDATE messages SET data=json_set(data,'$.author.memberId',?) WHERE id=?")
          .run(otherMember.id, notice.id);
      }
      await f.restart();
      await f.tick(31_000);
      const event = f.store.event(notice.origin.watchEventId);
      assert.equal(event.state, "canceled");
      assert.equal(event.reason, "WATCH_TARGET_INVALID");
      assert.equal(event.receipt, null);
      assert.deepEqual(
        f.notices().map((msg) => msg.id),
        [notice.id],
      );
      assert.deepEqual(f.notices(f.other), []);
      assert.deepEqual(f.system, []);
    },
  );
}

test("membership revoked during generation invalidates the result before the publication read", async (t) => {
  const f = await fixture(t);
  await f.create();
  f.beforeReviewResult = f.remove;
  await f.tick();
  assert.equal(f.reviews.length, 1);
  assert.equal(
    f.requests.some((row) => row.phase === "publish"),
    false,
  );
  assert.deepEqual(f.notices(), []);
  assert.deepEqual(f.system, []);
  await f.tick(interval);
  assert.equal(f.reviews.length, 1);
});

for (const [name, revoke] of [
  ["removed member", (f) => f.remove()],
  ["replaced group authority", (f) => f.replace()],
]) {
  test(
    name + " during publication blocks delivery and cannot redirect to another group",
    async (t) => {
      const f = await fixture(t);
      await f.create();
      f.beforePublish = () => {
        f.beforePublish = null;
        revoke(f);
      };
      await f.tick();
      assert.equal(f.beforePublish, null);
      assert.equal(f.reviews.length, 1);
      assert.deepEqual(f.notices(), []);
      assert.deepEqual(f.notices(f.other), []);
      assert.deepEqual(f.system, []);
      await f.tick(interval);
      assert.equal(f.reviews.length, 1);
      assert.deepEqual(f.notices(), []);
    },
  );
}
