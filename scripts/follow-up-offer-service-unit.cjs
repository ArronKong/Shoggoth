"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const watch = require("../app/agent-service/condition-watch-protocol");
const { fixture, rule, source } = require("./fixtures/follow-up-watch.cjs");

test("D4 starts with a fresh observation, recovers measured history and delivers one comparison to the original chat", async (t) => {
  const f = await fixture(t);
  await f.create();
  assert.equal(f.requests.length, 1);
  assert.equal((await f.detail()).offer.history.count, 0);
  assert.equal((await f.list())[0].kind, "product_offer");
  assert(!Object.hasOwn((await f.list())[0], "offer"));
  await f.tick("699", 0);
  assert.equal(f.reviews.length, 0, "the matching trial price must not trigger");
  assert.equal((await f.get()).priceHistory.lastAmount, 69_900);
  await f.tick("599");
  await f.restart("B");
  const {
    sessionKey,
    offer: { history },
  } = await f.detail();
  const { validHistory } = require("../app/agent-service/follow-up-protocol");
  const scoped = (await f.detail(undefined, sessionKey)).offer.history;
  assert.deepEqual(scoped.points, [
    { observedAt: f.time - 60_000, amount: 69_900 },
    { observedAt: f.time, amount: 59_900 },
  ]);
  assert.equal(validHistory(scoped, true), true);
  assert.equal(validHistory(scoped, false), false);
  for (const points of [
    scoped.points.slice(1),
    [...scoped.points].reverse(),
    scoped.points.map((p) => ({ ...p, freshAt: p.observedAt })),
    scoped.points.map((p) => ({ ...p, amount: p.amount + 1 })),
  ]) {
    assert.equal(validHistory({ ...scoped, points }, true), false);
  }
  await assert.rejects(f.detail(undefined, sessionKey + "-other"), { code: "WATCH_NOT_FOUND" });
  assert.deepEqual(history, {
    count: 2,
    firstAt: f.time - 60_000,
    lastAt: f.time,
    minAmount: 59_900,
    maxAmount: 69_900,
    lastAmount: 59_900,
  });
  await f.tick("475.50");
  assert.equal(f.reviews.length, 1);
  assert.deepEqual(f.reviews[0].observation.priceHistory, {
    ...history,
    currency: "CNY",
    shippingCountry: null,
  });
  assert.equal(f.events.length, 1);
  const report = f.events[0].content.proactiveNotice.sources[0].detail;
  assert.match(report, /共 2 次实测/);
  assert.match(report, /比此前实测最低价低 .*123\.50/);
  assert.match(report, /未计运费/);
  assert.equal((await f.detail()).offer.history.count, 3);
  await f.restart("B");
  await f.tick("475.50");
  assert.equal(f.events.length, 1);
  await f.change("watch.update", {
    definition: { ...rule, source: { ...source, sku: "BLUE-512" } },
  });
  assert.deepEqual(await f.list(), []);
  assert.equal((await f.get()).priceHistory.count, 0);
});

test("D4 never fabricates a comparison for a first hit, and removes a finished watch from the list", async (t) => {
  const f = await fixture(t);
  await f.create({ ...rule, stopAfterDelivery: true });
  await f.tick("480", 0);
  assert.equal(f.events.length, 1);
  assert.match(f.events[0].content.proactiveNotice.sources[0].detail, /此前没有可比较的实测记录/);
  assert.equal((await f.detail()).state, "completed");
  assert.deepEqual(await f.list(), []);
});

test("D4 a failed read breaks the anomaly confirmation chain and unverified lows never enter history", async (t) => {
  const f = await fixture(t);
  await f.create();
  await f.tick("699", 0);
  await f.tick("19");
  assert.equal((await f.detail()).reason, "offer_verification_pending");
  f.seller = "Other Store";
  await f.tick("19");
  assert.equal((await f.detail()).reason, "WATCH_OFFER_UNVERIFIED");
  delete f.seller;
  await f.tick("19", 120_000);
  assert.equal(f.reviews.length, 0);
  assert.equal((await f.detail()).reason, "offer_verification_pending");
  await f.tick("19");
  assert.equal((await f.detail()).reason, "offer_anomalous");
  assert.equal((await f.detail()).offer.history.lastAmount, 69_900);
  assert.equal(f.reviews.length, 1);
  const report = f.events[0].content.proactiveNotice.sources[0].detail;
  assert.match(report, /疑似异常标价/);
  assert.doesNotMatch(report, /比此前实测最低价低/);
});

test("D4 rechecks ownership and stage on lookup, restart, resume and queued review", async (t) => {
  const f = await fixture(t, "A");
  await assert.rejects(f.create(), { code: "WATCH_UNAVAILABLE" });
  await f.restart("B");
  await f.create();
  await f.tick("600", 0);
  assert.deepEqual(await f.list("agent-two"), []);
  await assert.rejects(f.detail("agent-two"), { code: "WATCH_NOT_FOUND" });
  f.hidden = true;
  assert.deepEqual(await f.list(), []);
  await assert.rejects(f.detail(), { code: "WATCH_ACCESS_DENIED" });
  f.hidden = false;
  f.price = "499";
  f.time += 60_000;
  f.service.tick();
  await Promise.all([...f.service.tasks.values()].map((task) => task.promise));
  assert.equal(f.store.pendingReviews(f.time, 2).length, 1);
  await f.restart(null);
  assert.equal((await f.detail()).state, "paused");
  assert.equal((await f.detail()).reason, "FOLLOW_UP_DISABLED");
  await f.tick("450");
  assert.equal(f.reviews.length, 0);
  await assert.rejects(f.change("watch.setEnabled", { enabled: true }), {
    code: "WATCH_UNAVAILABLE",
  });
  await f.restart("B");
  assert.equal((await f.detail()).state, "paused");
  await f.change("watch.setEnabled", { enabled: true });
  await f.tick("600");
  assert.equal((await f.detail()).offer.history.count, 3);
  assert.equal(f.events.length, 0);
});

test("D4 cannot be selected for inventory alerts and never reinterprets a legacy price watch", async (t) => {
  const f = await fixture(t);
  assert.throws(
    () => watch.normalizeDefinition({ ...rule, predicate: { op: "equals", value: true } }),
    { code: "WATCH_INVALID" },
  );
  const { compareHistory, ...legacy } = source;
  await f.create({ ...rule, source: legacy });
  assert.deepEqual(
    (await f.list()).map((row) => [row.kind, row.id]),
    [["watch", f.id]],
  );
  const ordinary = await f.detail();
  assert.equal(ordinary.kind, "watch");
  assert(!Object.hasOwn(ordinary, "offer"));
  assert(!Object.hasOwn(await f.get(), "priceHistory"));
});
