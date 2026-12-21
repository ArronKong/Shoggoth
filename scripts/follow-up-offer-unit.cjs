"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");
const {
  probe,
  evaluate,
  previewSample,
  replayProbe,
} = require("../app/agent-service/condition-watch-probe");
const { summarizePriceHistory } = require("../app/agent-service/condition-watch-offer-history");

const time = Date.UTC(2026, 10, 20, 10),
  step = 60_000,
  day = step * 1440;
const invalid = { code: "WATCH_INVALID" },
  unverified = { code: "WATCH_OFFER_UNVERIFIED" };
const identity = {
  kind: "product_offer",
  compareHistory: true,
  url: "https://shop.example.org/product",
  sku: "BLUE-256",
  seller: "North",
  currency: "CNY",
  condition: "NewCondition",
};
const product = { "@type": "Product", sku: identity.sku, name: "Blue 256 GB" };
const original = {
  "@type": "Offer",
  priceCurrency: identity.currency,
  itemCondition: identity.condition,
  seller: { name: identity.seller },
  availability: "InStock",
};
function rule(source = {}, patch = {}) {
  return normalizeDefinition({
    name: "蓝色 256 GB",
    source: { ...identity, ...source },
    predicate: { op: "lte", unit: "CNY", value: 90_000 },
    ...patch,
  });
}

function read(definition, now, price, options = {}) {
  return probe(definition, {
    now,
    clock: options.clock,
    signal: new AbortController().signal,
    preview: !!options.preview,
    validator: options.validator,
    request: async (url, { headers }) => {
      if (definition.source.compareHistory) assert.equal(headers["Cache-Control"], "no-cache");
      if (options.validator) assert.equal(headers["If-None-Match"], options.validator.etag);
      const row = {
        ...product,
        ...options.product,
        offers: { ...original, price, ...options.offer },
      };
      return {
        status: options.status ?? 200,
        url,
        headers: {
          "content-type": "application/ld+json",
          date: new Date(now).toUTCString(),
          etag: '"quote-' + price + '"',
          ...options.headers,
        },
        body: Buffer.from(JSON.stringify(options.data ?? row)),
      };
    },
  });
}

async function run(definition, checkpoint, now, price, options) {
  return evaluate(definition, checkpoint, await read(definition, now, price, options), now);
}

function freight(country, price) {
  return {
    shippingDestination: { addressCountry: country },
    shippingRate: { currency: "CNY", value: price },
  };
}

test("comparisons require an exact seller, condition and numeric price rule", () => {
  for (const patch of [
    { seller: undefined },
    { condition: undefined },
    { compareHistory: "yes" },
    { shippingCountry: ["CN"] },
    { jsonFields: { rows: [], price: ["cost"], sku: ["id"], currency: ["cur"] } },
  ]) {
    assert.throws(() => rule(patch), invalid);
  }
  assert.throws(
    () => evaluate({ ...rule(), predicate: { op: "equals", value: true } }, null, {}, time),
    invalid,
  );
  assert.throws(() => rule({}, { predicate: { op: "equals", value: true } }), invalid);
  assert.ok(!Object.hasOwn(rule({ compareHistory: false }).source, "compareHistory"));
  assert.equal(summarizePriceHistory(null, rule({ compareHistory: false }), time), null);
});

test("only actual observations count, and a hit compares against earlier prices including silent samples", async () => {
  const d = rule(),
    first = await run(d, null, time, "1200");
  const second = await run(d, first.checkpoint, time + step, "1100.99");
  const hit = await run(d, second.checkpoint, time + 2 * step, "900");
  assert.deepEqual([first.outcome, second.outcome, hit.outcome], ["seed", "silent", "hit"]);
  assert.deepEqual(hit.evidence.priceHistory, {
    count: 2,
    minAmount: 110099,
    maxAmount: 120000,
    lastAmount: 110099,
    firstAt: time,
    lastAt: time + step,
    currency: "CNY",
    shippingCountry: null,
  });
  assert.equal(hit.evidence.previous, 110099);
  const current = summarizePriceHistory(hit.checkpoint, d, time + 2 * step);
  assert.equal(current.count, 3);
  assert.equal(current.minAmount, 90000);
  assert.equal(first.checkpoint.priceHistory.length, 1);
  const lower = await run(d, hit.checkpoint, time + 3 * step, "850");
  assert.equal(lower.outcome, "silent");
  assert.equal(lower.checkpoint.priceHistory.length, 4);
});

test("preview and replay do not become history, first hit explicitly has no prior samples", async () => {
  const d = rule();
  const trial = await read(d, time, "850", { preview: true });
  const preview = previewSample(d, trial, time);
  assert.equal(preview.matches, true);
  assert.ok(!Object.hasOwn(preview, "initialEvaluation"));
  assert.throws(() => evaluate(d, null, trial, time), unverified);
  assert.equal(replayProbe(d, "hit", time).outcome, "hit");
  const hit = await run(d, null, time + step, "850");
  assert.deepEqual(hit.evidence.priceHistory, {
    count: 0,
    minAmount: null,
    maxAmount: null,
    lastAmount: null,
    firstAt: null,
    lastAt: null,
    currency: "CNY",
    shippingCountry: null,
  });
  assert.equal(hit.checkpoint.priceHistory.length, 1);
});

test("a 304 never counts or refreshes a price. Missing freshness, cache hits and repeated server dates cannot alter prices", async () => {
  const d = rule();
  const { checkpoint: prior } = await run(d, null, time, "999");
  const same = await run(d, prior, time + step, null, { status: 304, validator: prior.validator });
  assert.equal(same.reason, "not_modified");
  assert.deepEqual(same.checkpoint.priceHistory, prior.priceHistory);
  const later = time + 2 * step;
  for (const headers of [
    { age: "8" },
    { age: "-1" },
    { date: undefined },
    { date: "yesterday" },
    { date: new Date(time).toUTCString() },
    { date: new Date(later + step).toUTCString() },
  ]) {
    await assert.rejects(run(d, prior, later, "700", { headers }), unverified);
  }
  await assert.rejects(run(d, prior, later, "700", { status: 403 }), {
    code: "WATCH_SOURCE_UNAVAILABLE",
  });
  assert.equal(prior.priceHistory[0].amount, 99900);
  const expired = await run(d, prior, time + day * 30 + 1, null, {
    status: 304,
    validator: prior.validator,
  });
  assert.deepEqual(expired.checkpoint.priceHistory, []);
});

test("rejects missing or inconsistent offers and never crosses country, price basis or identity boundaries", async () => {
  const d = rule();
  for (const offer of [
    { seller: null },
    { itemCondition: "UsedCondition" },
    { seller: "Other" },
    { priceCurrency: "USD" },
    { sku: "BLUE-128" },
    { price: null },
    { priceBasis: "regular", eligibility: "members only" },
  ]) {
    await assert.rejects(read(d, time, 700, { offer }), unverified);
  }
  await assert.rejects(
    read(d, time, 700, { product: { sku: undefined, gtin: identity.sku } }),
    unverified,
  );
  const { checkpoint: prior } = await run(d, null, time, 1200);
  for (const changed of [
    { seller: "South" },
    { sku: "RED-256" },
    { condition: "UsedCondition" },
    { priceBasis: "member", eligibility: "Gold" },
    { shippingCountry: "CN" },
    { url: "https://shop.example.org/new" },
  ]) {
    assert.equal(summarizePriceHistory(prior, rule(changed), time).count, 0);
  }
  const delivered = rule({ shippingCountry: "CN" });
  await assert.rejects(read(delivered, time, 700), unverified);
  for (const other of [
    freight("CN", "3"),
    { ...freight("CN", "2"), doesNotShip: true },
    { ...freight("CN", "2"), shippingDestination: { addressCountry: "CN", addressRegion: "SH" } },
  ]) {
    await assert.rejects(
      read(delivered, time, 700, { offer: { shippingDetails: [freight("CN", "2"), other] } }),
      unverified,
    );
  }
  const sample = await read(delivered, time + step, 880, {
    offer: { shippingDetails: freight("CN", "10.01") },
  });
  const hit = evaluate(delivered, prior, sample, time + step);
  assert.equal(hit.evidence.priceHistory.count, 0);
  assert.equal(hit.evidence.priceHistory.shippingCountry, "CN");
  assert.equal(hit.checkpoint.priceHistory[0].amount, 89001);
  assert.throws(
    () => evaluate(rule({ shippingCountry: "US" }), null, sample, time + step),
    unverified,
  );
  assert.throws(() => evaluate(delivered, null, { ...sample, value: 10 }, time + step), unverified);
  assert.throws(
    () =>
      evaluate(
        delivered,
        null,
        { ...sample, offer: { ...sample.offer, shipping: null } },
        time + step,
      ),
    unverified,
  );
});

test("an anomalous hit requires fresh verification and never becomes the comparison price, even if repeated", async () => {
  const d = rule();
  const seed = await run(d, null, time, 1200);
  const suspect = await run(d, seed.checkpoint, time + step, "10");
  assert.equal(suspect.reason, "offer_verification_pending");
  assert.deepEqual(suspect.checkpoint.priceHistory, seed.checkpoint.priceHistory);
  await assert.rejects(
    run(d, suspect.checkpoint, time + 2 * step, "10", { headers: { age: "3" } }),
    unverified,
  );
  const verified = await run(d, suspect.checkpoint, time + 2 * step, "10");
  assert.equal(verified.evidence.offer.anomalous, true);
  assert.equal(verified.checkpoint.priceAnomalous, true);
  assert.equal(verified.evidence.priceHistory.minAmount, 120000);
  const repeat = await run(d, verified.checkpoint, time + 3 * step, "10");
  assert.equal(repeat.outcome, "silent");
  assert.equal(repeat.checkpoint.priceAnomalous, true);
  assert.deepEqual(repeat.checkpoint.priceHistory, seed.checkpoint.priceHistory);
  const ordinary = await run(d, repeat.checkpoint, time + 4 * step, "850");
  assert.ok(!ordinary.checkpoint.priceAnomalous);
  assert.equal(ordinary.checkpoint.priceHistory.length, 2);
  const silentSuspect = await run(d, ordinary.checkpoint, time + 5 * step, "2");
  assert.equal(silentSuspect.reason, "offer_verification_pending");
  const silentVerified = await run(d, silentSuspect.checkpoint, time + 6 * step, "2");
  assert.equal(silentVerified.outcome, "silent");
  assert.equal(silentVerified.checkpoint.priceAnomalous, true);
  assert.deepEqual(silentVerified.checkpoint.priceHistory, ordinary.checkpoint.priceHistory);
});

test("stock-ineligible and pending samples are not historical offers. confirmedOnly never promotes anomalous prices", async () => {
  const stock = rule({ requireInStock: true }, { confirmation: 2 });
  const unavailable = await run(stock, null, time, 600, { offer: { availability: "OutOfStock" } });
  assert.equal(unavailable.checkpoint.priceHistory.length, 0);
  const pending = await run(stock, unavailable.checkpoint, time + step, 700);
  assert.equal(pending.reason, "confirmation_pending");
  assert.equal(pending.checkpoint.priceHistory.length, 0);
  const confirmed = await run(stock, pending.checkpoint, time + 2 * step, 700);
  assert.equal(confirmed.evidence.priceHistory.count, 0);
  assert.equal(confirmed.checkpoint.priceHistory.length, 1);
  const strict = rule({ confirmedOnly: true });
  const low = await run(strict, null, time, 1);
  const repeated = await run(strict, low.checkpoint, time + step, 1);
  assert.equal(repeated.reason, "offer_verification_pending");
  assert.deepEqual(repeated.checkpoint.priceHistory, []);
});

test("bounded history survives serialization, filters expired samples and ignores malformed rows", async () => {
  const d = rule();
  let checkpoint;
  for (let i = 0; i < 65; i++) {
    const result = await run(d, checkpoint, time + i * step, String(1000 + i));
    checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
  }
  assert.equal(checkpoint.priceHistory.length, 60);
  const history = summarizePriceHistory(checkpoint, d, time + 65 * step);
  assert.equal(history.firstAt, time + 5 * step);
  assert.equal(history.maxAmount, 106400);
  assert.equal(summarizePriceHistory(checkpoint, d, time + 30 * day + 64 * step).count, 1);
  assert.equal(summarizePriceHistory(checkpoint, d, time + 30 * day + 64 * step + 1).count, 0);
  checkpoint.priceHistory[1].scope = "other";
  checkpoint.priceHistory[2].amount = "0";
  checkpoint.priceHistory[3].anomalous = true;
  assert.equal(summarizePriceHistory(checkpoint, d, time + 65 * step).count, 57);
});

test("existing offers keep their original preview, no dates required, no comparison state", async () => {
  const { compareHistory, ...source } = identity;
  const d = normalizeDefinition({
    name: "普通降价",
    source,
    predicate: { op: "lte", unit: "CNY", value: 90000 },
  });
  const sample = await read(d, time, 850, { headers: { date: undefined } });
  const result = previewSample(d, sample, time).initialEvaluation;
  assert.equal(result.outcome, "hit");
  assert.ok(!Object.hasOwn(result.checkpoint, "priceHistory"));
  assert.ok(!Object.hasOwn(result.evidence, "priceHistory"));
});

test("HTTP freshness and offer validity use response arrival time only in comparison mode", async () => {
  const d = rule();
  const sentAt = time + 900,
    arrivedAt = time + 1125;
  const headers = { date: new Date(arrivedAt).toUTCString() };
  const options = { clock: () => arrivedAt, headers };
  const accepted = await read(d, sentAt, 800, {
    ...options,
    offer: { validFrom: new Date(time + 1000).toISOString() },
  });
  assert.equal(evaluate(d, null, accepted, arrivedAt).outcome, "hit");
  await assert.rejects(
    read(d, sentAt, 800, {
      ...options,
      offer: { validThrough: new Date(time + 1000).toISOString() },
    }),
    unverified,
  );
  await assert.rejects(
    read(d, sentAt, 800, { ...options, headers: { date: new Date(time + 2000).toUTCString() } }),
    unverified,
  );
  await assert.rejects(
    read(d, sentAt, 800, { ...options, clock: () => time + 600_000 }),
    unverified,
  );
  const old = rule({ compareHistory: false });
  const regular = await read(old, sentAt, 800, {
    headers,
    clock: () => assert.fail("legacy read must use existing clock"),
  });
  assert.equal(regular.value, 80000);
});

test("two-confirmation comparisons keep separate anomaly and ordinary-price evidence", async () => {
  const d = rule({}, { confirmation: 2 });
  const seed = await run(d, null, time, 1200);
  const suspect = await run(d, seed.checkpoint, time + step, 10);
  assert.equal(suspect.reason, "offer_verification_pending");
  const verified = await run(d, suspect.checkpoint, time + step * 2, 10);
  assert.equal(verified.reason, "confirmation_pending");
  assert.equal(verified.checkpoint.priceAnomalous, true);
  assert.deepEqual(verified.checkpoint.priceHistory, seed.checkpoint.priceHistory);
  const hit = await run(d, verified.checkpoint, time + step * 3, 10);
  assert.equal(hit.outcome, "hit");
  assert.equal(hit.evidence.offer.anomalous, true);
  assert.equal(hit.evidence.priceHistory.minAmount, 120000);
  assert.deepEqual(hit.checkpoint.priceHistory, seed.checkpoint.priceHistory);
  const ordinary = await run(d, verified.checkpoint, time + step * 3, 810);
  assert.equal(ordinary.reason, "confirmation_pending");
  assert.ok(!ordinary.checkpoint.priceAnomalous);
  const ordinaryHit = await run(d, ordinary.checkpoint, time + step * 4, 810);
  assert.equal(ordinaryHit.outcome, "hit");
  assert.equal(ordinaryHit.evidence.offer.anomalous, undefined);
  assert.equal(ordinaryHit.checkpoint.priceHistory.length, 2);
  const recovered = await run(d, hit.checkpoint, time + step * 4, 1000);
  assert.ok(!recovered.checkpoint.priceAnomalous);
  assert.equal(recovered.checkpoint.priceHistory.length, 2);
});

test("mapped JSON keeps verified minor units and price qualifiers separate", async () => {
  const d = rule({
    jsonFields: {
      rows: ["items"],
      sku: ["id"],
      price: ["minor"],
      currency: ["currency"],
      seller: ["vendor"],
      condition: ["quality"],
      priceBasis: ["basis"],
      eligibility: ["tier"],
    },
    priceBasis: "member",
    eligibility: "Gold",
    amountUnit: "minor",
  });
  const row = {
    id: identity.sku,
    minor: "89901",
    vendor: identity.seller,
    quality: identity.condition,
    currency: identity.currency,
    basis: "member",
    tier: "Gold",
  };
  const quote = await run(d, null, time, null, { data: { items: [row] } });
  assert.equal(quote.checkpoint.priceHistory[0].amount, 89901);
  for (const patch of [
    { tier: "Silver" },
    { vendor: undefined },
    { id: [identity.sku] },
    { minor: "899.01" },
  ]) {
    await assert.rejects(
      read(d, time, null, { data: { items: [{ ...row, ...patch }] } }),
      unverified,
    );
  }
});
