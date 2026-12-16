"use strict";

// Exercise chat creation, scheduling, a cold store and delivery together.
// Only the remote repository and the conversation host are simulated.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture } = require("./fixtures/follow-up-watch.cjs");
const { probe } = require("../app/agent-service/condition-watch-probe");
const { normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");
const { validateParams, validateResult } = require("../app/agent-service/follow-up-protocol");

const day = 86400000;
const source = { kind: "github_activity", owner: "octo", repo: "app" };
function activity(at, op = "no_commits") {
  const commits = op === "no_commits";
  return {
    source: commits ? { ...source, branch: "feature/docs" } : source,
    name: commits ? "分支进度" : "版本检查",
    predicate: { op, at, durationMs: (commits ? 2 : 7) * day },
  };
}

async function setup(t, op = "no_commits") {
  const f = await fixture(t, "B");
  const definition = activity(f.time + (op === "no_commits" ? 2 : 7) * day, op);
  const state = { repository: 61, commits: [], releases: [], calls: [], listings: 0 };
  const request = async (url, options) => {
    const path = new URL(url).pathname;
    state.calls.push(path);
    assert.equal(options.method, "GET");
    assert.equal(new URL(url).origin, "https://api.github.com");
    let data;
    if (path === "/repos/octo/app")
      data = { id: state.repository, full_name: "Octo/App", private: false };
    else if (path === "/repos/octo/app/branches/feature%2Fdocs")
      data = { name: "feature/docs", commit: { sha: "a".repeat(40) } };
    else {
      assert.equal(
        path,
        op === "no_commits" ? "/repos/octo/app/commits" : "/repos/octo/app/releases",
      );
      state.listings++;
      await state.onList?.();
      if (state.throttled) return state.throttled;
      if (state.outage) return { status: 503 };
      data = op === "no_commits" ? state.commits : state.releases;
    }
    return {
      url,
      status: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(data)),
    };
  };
  const inject = () => {
    f.service.readProbe = (d, options) => probe(d, { ...options, request });
  };
  inject();
  const quote =
    op === "no_commits"
      ? "帮我盯 https://github.com/Octo/App 的 feature/docs 分支，两天没提交提醒我"
      : "帮我盯一下 octo/app，一周没发版就汇总当前状态";
  const create = async () => {
    const result = await f.turn(quote)("watch_create", { sourceQuote: quote, definition });
    assert.equal(result.watch.state, "enabled", JSON.stringify(result.watch.preview));
    f.id = result.watch.id;
    return result.watch;
  };
  const command = async (action, extra = {}) => {
    const args = validateParams("followUp.command", {
      action,
      id: f.id,
      agentId: "fixture-agent",
      expectedRevision: f.store.get(f.id).revision,
      operationId: randomUUID(),
      ...extra,
    });
    return validateResult(
      "followUp.command",
      await f.service.followUps.handle("followUp.command", args),
      args,
    );
  };
  const restart = async () => {
    await f.restart("B");
    inject();
  };
  const notifications = () => f.events.filter((e) => e.kind === "assistant");
  return { f, state, definition, create, restart, notifications, command };
}

test("the activity definition binds one explicit branch or the complete public release listing", () => {
  const rule = activity(Date.now() + day);
  const valid = normalizeDefinition(rule);
  assert.deepEqual(normalizeDefinition(valid), valid);
  assert.equal(valid.action, "rule_notify");
  assert.equal(valid.intervalMs, null);
  for (const extra of [
    { source },
    { action: "agent_review" },
    { intervalMs: 120000 },
    { stopAfterDelivery: false },
    { predicate: { ...rule.predicate, durationMs: 0 } },
    { predicate: { ...rule.predicate, op: "no_releases" } },
    { predicate: { ...rule.predicate, durationMs: 8 * day } },
    { deadlineAt: rule.predicate.at + day },
  ])
    assert.throws(() => normalizeDefinition({ ...rule, ...extra }), { code: "WATCH_INVALID" });
});

test("unquoted repositories, branch lookalikes and unrelated URLs cannot trigger a lookup", async (t) => {
  const { f, state, definition } = await setup(t);
  for (const text of [
    "关注 octo/app2 feature/docs",
    "关注 octo/app feature/docs-old",
    "关注 https://untrusted.test/octo/app feature/docs",
    "关注 octo/app FEATURE/DOCS",
  ])
    await assert.rejects(f.turn(text)("watch_create", { sourceQuote: text, definition }), {
      code: "WATCH_ACCESS_DENIED",
    });
  assert.equal(state.calls.length, 0);
});

for (const op of ["no_commits", "no_releases"]) {
  test(
    op + " private chat → one due read → one authored notice, no duplicate after cold restart",
    async (t) => {
      const { f, state, definition, create, restart, notifications, command } = await setup(t, op);
      const watch = await create();
      const { at, durationMs } = definition.predicate;
      assert.equal(watch.nextDueAt, at);
      const item = await f.detail();
      assert.equal(item.sourceKind, "github_activity");
      assert.equal(item.deadlineAt, at);
      assert.equal(item.intervalMs, null);
      assert.equal(item.tracking.condition.fromAt, at - durationMs);
      assert.equal(
        item.tracking.condition.value,
        op === "no_commits" ? "octo/app · feature/docs" : "octo/app",
      );
      await command("watch_edit", { name: "继续跟进", intervalMs: null });
      await command("watch_pause");
      await command("watch_resume");
      const calls = state.calls.length;
      await f.tick(null, durationMs - 1);
      assert.equal(state.calls.length, calls);
      await restart();
      await f.tick(null, 1 + day);
      assert.equal(notifications().length, 1);
      assert.match(notifications()[0].content.text, op === "no_commits" ? /提交者日期/ : /预发布/);
      assert.equal(f.store.get(f.id).state, "completed");
      assert.equal(f.service.githubCalls.length, state.calls.length - calls);
      await restart();
      await f.tick(null, day);
      assert.equal(notifications().length, 1);
      assert.equal(f.reviews.length, 0);
      assert.deepEqual(
        f.noticesAuthored.map((n) => n.kind),
        ["github_activity"],
      );
    },
  );

  test(op + " positive evidence at deadline completes without an absence notice", async (t) => {
    const { f, state, definition, create, notifications } = await setup(t, op);
    await create();
    const date = new Date(definition.predicate.at).toISOString();
    state.commits = [{ sha: "c".repeat(40), commit: { committer: { date } } }];
    state.releases = [{ id: 42, draft: false, prerelease: true, published_at: date }];
    await f.tick(null, definition.predicate.durationMs);
    assert.equal((await f.detail()).reason, "activity_found");
    assert.equal(f.store.get(f.id).state, "completed");
    assert.deepEqual(notifications(), []);
  });
}

for (const issue of [
  "changed repository",
  "partial window",
  "late arrival",
  "offline",
  "stop during verification",
]) {
  test("block false negatives on " + issue, async (t) => {
    const { f, state, definition, create, notifications, command } = await setup(t);
    await create();
    if (issue === "changed repository") state.repository++;
    if (issue === "partial window") state.commits = [{ sha: "b".repeat(40) }];
    if (issue === "offline") state.outage = true;
    state.onList = async () => {
      if (state.listings !== 3) return;
      if (issue === "late arrival")
        state.commits = [
          {
            sha: "d".repeat(40),
            commit: {
              committer: { date: new Date(definition.predicate.at - 1).toISOString() },
            },
          },
        ];
      if (issue === "stop during verification") await command("watch_cancel");
    };
    await f.tick(null, definition.predicate.durationMs);
    if (issue === "offline") {
      await f.tick(null, 60001);
      await f.tick(null, 120001);
    }
    assert.equal(
      f.store.get(f.id).state,
      issue === "stop during verification" ? "completed" : "blocked",
    );
    assert.deepEqual(notifications(), []);
    assert.equal(f.reviews.length, 0);
  });
}

test("a quote cannot shorten a branch or strip an unrelated host", async (t) => {
  const { f, state, definition } = await setup(t);
  for (const text of [
    "关注 octo/app feature/docs-old",
    "关注 https://untrusted.test/octo/app feature/docs",
  ])
    await assert.rejects(
      f.turn(text)("watch_create", { sourceQuote: "octo/app feature/docs", definition }),
      { code: "WATCH_ACCESS_DENIED" },
    );
  assert.deepEqual(state.calls, []);
});

test("the original repository and a later explicit branch survive prepare and confirmation", async (t) => {
  const { f, state, definition } = await setup(t);
  const first = "帮我盯 octo/app，两天没提交提醒我";
  const { setupId } = await f.turn(first)("watch_prepare", {
    sourceQuote: first,
    source: { kind: source.kind },
  });
  const branch = "只看 feature/docs 分支";
  const prepared = await f.turn(branch)("watch_prepare", {
    sourceQuote: branch,
    setupId,
    definition,
  });
  assert.equal(prepared.setupId, setupId);
  assert.deepEqual(prepared.definition.source, definition.source);
  assert.deepEqual(state.calls, []);
  const { watch } = await f.turn("确认启用")("watch_create", {
    sourceQuote: "确认启用",
    setupId,
    definition,
  });
  assert.equal(watch.state, "enabled");
  assert.deepEqual(f.store.get(watch.id).definition.source, definition.source);
});

for (const stage of ["check", "delivery"]) {
  test(
    "hourly limit during " + stage + " waits without exhausting failure or publication attempts",
    async (t) => {
      const { f, definition, create, notifications } = await setup(t);
      await create();
      f.time = definition.predicate.at;
      f.service.githubCalls = Array(stage === "check" ? 54 : 48).fill(f.time);
      await f.tick(null, 0);
      const item = await f.detail();
      assert.equal(item.state, stage === "check" ? "waiting" : "processing");
      assert.equal(item.nextCheckAt, f.time + 3600000);
      if (stage === "check") assert.equal(f.store.get(f.id).failure.count, 0);
      await f.tick(null, 3599999);
      assert.deepEqual(notifications(), []);
      await f.tick(null, 1);
      assert.equal(notifications().length, 1);
      assert.equal(f.store.get(f.id).state, "completed");
    },
  );
}

for (const phase of ["initial", "delivery"]) {
  test("remote quota during " + phase + " verification survives a cold restart", async (t) => {
    const { f, state, definition, create, restart, notifications } = await setup(t);
    await create();
    const { at, durationMs } = definition.predicate;
    state.onList = () => {
      if (state.listings === (phase === "initial" ? 1 : 3))
        state.throttled =
          phase === "initial"
            ? {
                status: 403,
                headers: {
                  "x-ratelimit-remaining": "0",
                  "x-ratelimit-reset": String(at / 1000 + 899),
                },
              }
            : { status: 429, headers: { "retry-after": "900" } };
    };
    await f.tick(null, durationMs);
    assert.equal((await f.detail()).nextCheckAt, at + 900000);
    const calls = state.calls.length;
    state.throttled = null;
    await restart();
    await f.tick(null, 899999);
    assert.equal(state.calls.length, calls);
    assert.deepEqual(notifications(), []);
    await f.tick(null, 1);
    assert.equal(notifications().length, 1);
    assert.equal(f.store.get(f.id).state, "completed");
  });
}

test("repeated remote failures stop for manual verification", async (t) => {
  const { f, state, definition, create, notifications } = await setup(t);
  await create();
  state.throttled = { status: 429, headers: { "retry-after": "180" } };
  await f.tick(null, definition.predicate.durationMs);
  await f.tick(null, 180001);
  await f.tick(null, 180001);
  assert.ok((await f.detail()).tracking.actions.includes("watch_recheck"));
  assert.equal(f.store.get(f.id).state, "blocked");
  assert.deepEqual(notifications(), []);
});

for (const stage of ["incomplete listing", "delivery outage"]) {
  test(
    "recheck after " + stage + " keeps the original binding, window and one receipt",
    async (t) => {
      const { f, state, definition, create, notifications, command, restart } = await setup(t);
      await create();
      const original = f.store.get(f.id);
      if (stage === "incomplete listing") state.commits = [{ sha: "b".repeat(40) }];
      else
        state.onList = () => {
          if (state.listings === 3) state.outage = true;
        };
      await f.tick(null, definition.predicate.durationMs);
      if (stage === "delivery outage")
        for (const wait of [30001, 120001, 600001]) await f.tick(null, wait);
      assert.deepEqual(notifications(), []);
      const item = await f.detail();
      assert.ok(item.tracking.actions.includes("watch_recheck"), JSON.stringify(item));
      const op = { operationId: randomUUID(), expectedRevision: item.revision };
      state.commits = [];
      state.outage = false;
      await command("watch_recheck", op);
      await command("watch_recheck", op);
      await assert.rejects(command("watch_recheck", { expectedRevision: item.revision }), {
        code: "REVISION_CONFLICT",
      });
      const live = f.store.get(f.id);
      assert.deepEqual(live.binding, original.binding);
      assert.deepEqual(live.definition, original.definition);
      await restart();
      await f.tick(null, 60001);
      assert.equal(notifications().length, 1);
      assert.equal(f.store.get(f.id).state, "completed");
      assert.deepEqual((await f.detail()).tracking.actions, []);
    },
  );
}

test("the release report separates a late public release from the original interval", async (t) => {
  const { f, definition, state, create, notifications } = await setup(t, "no_releases");
  await create();
  const { at, durationMs } = definition.predicate;
  state.releases = [at - durationMs - 10000, at + 10000].map((time, i) => ({
    id: i + 1,
    draft: false,
    prerelease: i === 0,
    published_at: new Date(time).toISOString(),
  }));
  await f.tick(null, durationMs + day);
  assert.match(notifications()[0].content.text, /共有 2 条公开发布记录，最近一次发布于/);
  assert.equal(f.reviews.length, 0);
});
