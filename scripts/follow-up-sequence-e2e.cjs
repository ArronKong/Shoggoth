"use strict";

// Native controller + chat, SQLite, backend and HTTP are real. The only
// upstream source is the offer fixture's in-process JSON response.
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const Ajv = require("ajv");
const {
  MCP_PRODUCT_TOOL_DEFINITIONS,
} = require("../app/agent-service/mcp-product-tool-controller");
const { startOfferFixture, configureFollowUpModels } = require("./follow-up-rest-smoke.cjs");
const { turn } = require("./fixtures/follow-up-chat.cjs");

test("D1 chat → MCP schema → confirmed plan → REST, edits stay in the originating conversation", async (t) => {
  const { fixture, reads, sourceQuote, create } = await startOfferFixture();
  t.after(() => fixture.close());
  const { service, ipc } = fixture;
  const { profile, modelSelection } = configureFollowUpModels(service);
  const session = async () =>
    (
      await ipc("chat.session.create", {
        operationId: randomUUID(),
        profileId: profile.id,
        workspace: null,
        createdAt: Date.now(),
      })
    ).session;
  const chat = await session();
  const { watch } = await turn(fixture, profile, chat, sourceQuote, create);
  const ajv = new Ajv({ strict: false });
  const run = (scope, prompt, action) =>
    turn(fixture, profile, scope, prompt, (call) =>
      action((name, args) => {
        const validate = ajv.compile(
          MCP_PRODUCT_TOOL_DEFINITIONS.find((tool) => tool.name === name).inputSchema,
        );
        assert.equal(validate(args), true, JSON.stringify(validate.errors));
        return call(name, args);
      }),
    );
  const quote = "分阶段跟进蓝色 256 GB，等降价提醒，然后半小时后看进展。";
  const now = Date.now(),
    steps = [
      { kind: "event", watchId: watch.id },
      { kind: "time", at: now + 1800000 },
    ];
  const rule = {
    kind: "sequence",
    name: "比价进展",
    timeZone: "Asia/Shanghai",
    deadlineAt: now + 3600000,
    steps,
  };
  const setup = await run(chat, quote, (call) =>
    call("watch_prepare", { sourceQuote: quote, followUp: rule }),
  );
  assert(setup.needsConfirmation && setup.confirmationQuestionId);
  assert.equal(setup.preview.steps[0].name, watch.definition.name);
  const { followUp } = await run(chat, "确认", (call) =>
    call("watch_create", {
      sourceQuote: "确认",
      setupId: setup.setupId,
      followUp: { sourceRef: setup.sourceRef },
    }),
  );
  const { id } = followUp;
  assert.equal(followUp.kind, "sequence");
  const params = { agentId: profile.agentId || profile.id, backend: fixture.backend.id };
  const base = fixture.url + "/__api/follow-ups";
  const get = async (url, query) => {
    const response = await fetch(base + url + "?" + new URLSearchParams({ ...params, ...query }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response.json();
  };
  const post = async (row, action, status = 200, extra = {}) => {
    const response = await fetch(base + "/command", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: fixture.url,
      },
      body: JSON.stringify({
        ...params,
        id,
        operationId: randomUUID(),
        expectedRevision: row.revision,
        action,
        ...extra,
      }),
    });
    assert.equal(response.status, status);
    return (await response.json()).item;
  };
  const { items } = await get("", { state: "waiting", limit: 10 });
  const listed = items.find((row) => row.id === id);
  assert.equal(listed.nextStep, "event");
  assert.equal(listed.sessionKey, "agent:" + params.agentId + ":" + chat.sessionKey);
  assert(!Object.hasOwn(listed, "sequence"));
  const detail = async () => (await get("/detail", { id })).item;
  const first = await detail();
  assert.equal(first.sequence.steps[0].watchId, watch.id);
  assert.doesNotMatch(
    JSON.stringify(first),
    /epoch|merchant\.example|triggerId|sourceRef|afterEventSeq|TestStore|noticeId/,
  );
  await post(first, "replan", 400, { steps });
  const paused = await post(first, "pause");
  assert.equal(paused.state, "paused");
  await post(first, "pause", 409);
  const selected = await post(paused, "set_model", 200, { modelSelection });
  assert.equal(selected.state, "paused");
  assert.deepEqual((await detail()).sequence, first.sequence);
  const active = await post(selected, "resume");
  const correction = "接下来的核对时间改到四十分钟后";
  await run(chat, correction, (call) =>
    call("watch_update", {
      sourceQuote: correction,
      watchId: id,
      expectedRevision: active.revision,
      followUp: { action: "replan", steps: [steps[0], { kind: "time", at: now + 2400000 }] },
    }),
  );
  const changed = await detail();
  assert.deepEqual(changed.tracking.modelSelection, modelSelection);
  assert.equal(changed.sequence.steps[1].at, now + 2400000);
  await run(chat, "看看进展", async (call) => {
    const item = (await call("watch_get", { watchId: id })).followUp;
    assert.deepEqual(item.sequence, changed.sequence);
    const list = await call("watch_list", {});
    assert.deepEqual(
      list.followUps.map((row) => row.id),
      [id],
    );
    return list;
  });
  const other = await session();
  await run(other, "这里还有哪些跟进", async (call) => {
    const list = await call("watch_list", {});
    assert(!list.followUps);
    await assert.rejects(call("watch_get", { watchId: id }), { code: "WATCH_NOT_FOUND" });
    await assert.rejects(
      call("watch_prepare", { sourceQuote: "这里还有哪些跟进", followUp: rule }),
      { code: "WATCH_SOURCE_DENIED" },
    );
    return list;
  });
  assert.equal((await post(changed, "cancel")).state, "canceled");
  assert.deepEqual(
    (await get("", {})).items.map((row) => row.id),
    [watch.id],
  );
  assert.deepEqual(reads, [true, false]);
});
