"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { fixture, rule, source } = require("./fixtures/follow-up-watch.cjs");
const protocol = require("../app/agent-service/follow-up-protocol");
const { compareHistory, ...ordinary } = source;

const request = async (f, method, input) => {
  const args = protocol.validateParams(method, { agentId: "fixture-agent", ...input });
  return protocol.validateResult(method, await f.service.followUps.handle(method, args), args);
};
const list = async (f, agentId = "fixture-agent") =>
  (await request(f, "followUp.list", { agentId, view: "all" })).items;
const command = (f, action, more = {}) =>
  request(f, "followUp.command", {
    id: f.id,
    operationId: randomUUID(),
    expectedRevision: f.store.get(f.id).revision,
    action,
    ...more,
  });

test("ordinary watches pin a supported model without replacing the plan or losing a concurrent pause", async (t) => {
  const f = await fixture(t);
  const modelSelection = { bindingId: randomUUID(), model: "review-mini" };
  const configure = () => {
    f.service.reviewBindings = () => [modelSelection.bindingId];
    f.service.resolveReview = (_profile, choice) => ({ fingerprint: choice?.model ?? "default" });
    f.service.validateReviewModel = async () => {};
  };
  configure();
  f.price = "699";
  await f.create({ ...rule, source: ordinary });
  await f.tick("699", 0);
  const pending = Promise.withResolvers();
  f.service.validateReviewModel = () => pending.promise;
  const late = command(f, "set_model", { modelSelection });
  await command(f, "watch_pause");
  pending.resolve();
  await assert.rejects(late, { code: "REVISION_CONFLICT" });
  assert.equal((await f.detail()).tracking.modelSelection, null);
  const before = f.store.get(f.id);
  const edit = { operationId: randomUUID(), expectedRevision: before.revision, modelSelection };
  const saved = await command(f, "set_model", edit);
  assert.equal(saved.item.state, "paused");
  assert.deepEqual(await command(f, "set_model", edit), saved);
  const after = f.store.get(f.id);
  for (const key of ["epoch", "version", "definition", "binding", "checkpoint", "nextDueAt"])
    assert.deepEqual(after[key], before[key]);
  await f.restart("B");
  configure();
  const detail = await f.detail();
  assert.deepEqual(detail.tracking.modelSelection, modelSelection);
  assert(
    detail.tracking.timeline.some(
      (entry) => entry.kind === "updated" && entry.summary === "modelSelection",
    ),
  );
  assert(!JSON.stringify(detail.tracking.timeline).includes(modelSelection.model));
  let reviewed;
  f.onReview = (input) => {
    reviewed = input.reviewSelection;
  };
  await command(f, "watch_resume");
  await f.tick("399");
  assert.deepEqual(reviewed, modelSelection);
});

test("ordinary check timing excludes interruption and counts only the recovered read", async (t) => {
  const f = await fixture(t, null);
  await f.create({ ...rule, source: ordinary });
  f.time += 180000;
  const { check } = f.store.claim(f.id, f.time);
  assert.equal(check.coverageGap, true);
  f.time += 450;
  f.store.recover();
  const retried = f.store.claim(f.id, f.time);
  f.time += 34;
  f.store.settle(retried.check, {
    outcome: "silent",
    reason: "filtered",
    checkpoint: { observedAt: f.time },
  });
  assert.deepEqual((await f.detail()).tracking.usage.timing, {
    onlineMs: null,
    recoveryMs: 34,
    userWaitMs: null,
  });
  f.time += 180000;
  const delayed = f.store.claim(f.id, f.time);
  f.time += 12;
  f.store.settle(delayed.check, {
    outcome: "silent",
    reason: "filtered",
    checkpoint: { observedAt: f.time },
  });
  assert.deepEqual((await f.detail()).tracking.usage.timing, {
    onlineMs: 12,
    recoveryMs: 34,
    userWaitMs: null,
  });
});

for (const stage of [null, "B"])
  test(
    "Ordinary watches retain identity and history through panel commands " + (stage || "v5"),
    async (t) => {
      const f = await fixture(t, stage);
      await f.create({ ...rule, source: ordinary });
      await f.tick("699", 0);
      const before = f.store.get(f.id);
      const items = await list(f);
      assert.equal(items.length, 1);
      assert.equal(items[0].sourceKind, "product_offer");
      assert.equal(items[0].kind, "watch");
      assert(!JSON.stringify(items).includes("merchant.example"));
      assert(!Object.hasOwn(items[0], "intervalMs"));
      assert.equal((await f.detail()).intervalMs, 60000);
      assert.deepEqual(await list(f, "agent-two"), []);
      await assert.rejects(command(f, "watch_cancel", { agentId: "agent-two" }), {
        code: "WATCH_NOT_FOUND",
      });
      f.hidden = true;
      assert.deepEqual(await list(f), []);
      await assert.rejects(command(f, "watch_pause"), { code: "WATCH_ACCESS_DENIED" });
      f.hidden = false;
      const edit = {
        name: "确认报价",
        intervalMs: 120000,
        operationId: randomUUID(),
        expectedRevision: before.revision,
      };
      await assert.rejects(command(f, "watch_edit", { ...edit, source }), {
        code: "WATCH_INVALID",
      });
      const edited = await command(f, "watch_edit", edit);
      assert.equal(edited.item.name, edit.name);
      assert.deepEqual(await command(f, "watch_edit", edit), edited);
      assert.deepEqual(f.store.get(f.id).checkpoint, before.checkpoint);
      assert.deepEqual(f.store.get(f.id).binding, before.binding);
      assert.deepEqual(f.store.get(f.id).definition.source, before.definition.source);
      await assert.rejects(command(f, "watch_pause", { expectedRevision: before.revision }), {
        code: "REVISION_CONFLICT",
      });
      assert.equal((await command(f, "watch_pause")).item.state, "paused");
      await f.restart(stage);
      assert.equal((await f.detail()).intervalMs, 120000);
      assert.equal((await command(f, "watch_resume")).item.state, "waiting");
      const cancel = { operationId: randomUUID(), expectedRevision: f.store.get(f.id).revision };
      const finished = await command(f, "watch_cancel", cancel);
      assert.equal(finished.item.state, "completed");
      assert.deepEqual(await command(f, "watch_cancel", cancel), finished);
      assert.deepEqual(await list(f), []);
      assert.equal(f.store.get(f.id).state, "completed");
      const record = await f.detail();
      assert.equal(record.tracking.group, "history");
      assert.deepEqual(record.tracking.actions, []);
      const history = await request(f, "followUp.list", {
        agentId: "fixture-agent",
        view: "history",
        limit: 1,
      });
      assert.deepEqual(
        history.items.map((row) => row.id),
        [f.id],
      );
      assert.equal(history.nextCursor, null);
      assert.deepEqual(
        record.tracking.timeline
          .filter((e) => ["updated", "canceled", "paused", "resumed"].includes(e.kind))
          .map((e) => e.kind),
        ["canceled", "resumed", "paused", "updated"],
      );
      assert.equal(f.reviews.length, 1); // The fixture starts below threshold and both edits preserve its initial review.
      assert.equal(record.tracking.usage.modelCalls, f.reviews.length);
      assert.equal(record.tracking.usage.tokens, null); // Fixture does not return token accounting.
      await assert.rejects(command(f, "watch_resume"), { code: "REVISION_CONFLICT" });
      await f.restart(stage);
      assert.deepEqual(await list(f), []);
    },
  );

test("Specialist watches share lifecycle commands without exposing a changed proposal", async (t) => {
  const f = await fixture(t);
  await f.create();
  assert.equal((await list(f))[0].kind, "product_offer");
  const previous = f.store.get(f.id);
  assert.equal((await command(f, "watch_pause")).item.state, "paused");
  assert.equal((await command(f, "watch_resume")).item.state, "waiting");
  const changed = (await command(f, "watch_edit", { name: "比价", intervalMs: 300000 })).item;
  assert.equal(changed.kind, "product_offer");
  assert.deepEqual(f.store.get(f.id).definition.source, previous.definition.source);
  await f.change("watch.update", { definition: { ...rule, source: ordinary } });
  assert.deepEqual(await list(f), []);
  await assert.rejects(command(f, "watch_resume"), { code: "WATCH_NOT_FOUND" });
});

test("An in-panel price edit keeps the exact product, currency and observed prices; an unrelated edit cannot change a predicate", async (t) => {
  const f = await fixture(t);
  await f.create();
  await f.tick("575", 0);
  const before = await f.detail();
  const edit = {
    name: before.name,
    intervalMs: before.intervalMs,
    targetAmount: 52000,
    expectedRevision: before.revision,
    operationId: randomUUID(),
  };
  const first = await command(f, "watch_edit", edit);
  assert.deepEqual(await command(f, "watch_edit", edit), first);
  await assert.rejects(command(f, "watch_edit", { ...edit, targetAmount: 53000 }), {
    code: "REVISION_CONFLICT",
  });
  await assert.rejects(command(f, "watch_edit", { ...edit, targetAmount: 0 }), {
    code: "WATCH_INVALID",
  });
  await assert.rejects(command(f, "watch_edit", { ...edit, unit: "USD" }), {
    code: "WATCH_INVALID",
  });
  const changed = await f.detail();
  assert.equal(changed.id, before.id);
  assert.equal(changed.offer.target, 52000);
  assert.deepEqual(changed.offer, { ...before.offer, target: 52000 });
  assert.equal(changed.tracking.timeline.filter((e) => e.summary === "predicate").length, 1);
  await f.restart("B");
  assert.equal((await f.detail()).offer.target, 52000);
  await f.create({
    name: "更新",
    source: { kind: "public_json", url: source.url, path: ["sku"] },
    predicate: { op: "changed" },
  });
  const other = await f.detail();
  await assert.rejects(
    command(f, "watch_edit", { name: other.name, intervalMs: other.intervalMs, targetAmount: 1 }),
    { code: "WATCH_INVALID" },
  );
  assert.deepEqual(await f.detail(), other);
});

test("History is permission-scoped and its receipt schema excludes leaked bindings and forged actions", async (t) => {
  const f = await fixture(t);
  await f.create();
  await command(f, "watch_cancel");
  const params = { agentId: "fixture-agent", view: "history", limit: 1 };
  const page = await request(f, "followUp.list", params);
  const [entry] = page.items;
  assert.equal(entry.tracking.group, "history");
  assert.deepEqual(
    (await request(f, "followUp.list", { ...params, agentId: "agent-two" })).items,
    [],
  );
  const bad = (tracking) => ({ ...page, items: [{ ...entry, tracking }] });
  for (const tracking of [
    { ...entry.tracking, actions: ["watch_resume"] },
    { ...entry.tracking, binding: "secret" },
    { ...entry.tracking, group: "active" },
    { ...entry.tracking, anchorRunId: "forged", updated: true, changes: ["click me"] },
  ])
    assert.throws(() => protocol.validateResult("followUp.list", bad(tracking), params), {
      code: "WATCH_UNAVAILABLE",
    });
  assert.throws(() => protocol.validateResult("followUp.list", page, { ...params, view: "all" }), {
    code: "WATCH_UNAVAILABLE",
  });
  f.hidden = true;
  assert.deepEqual((await request(f, "followUp.list", params)).items, []);
  await assert.rejects(f.detail(), { code: "WATCH_ACCESS_DENIED" });
  f.hidden = false;
  const store = f.store;
  store.delete(store.get(f.id));
  assert.equal(
    store.db.prepare("SELECT count(*) n FROM tracking_history WHERE task_id=?").get(f.id).n,
    0,
  );
});
