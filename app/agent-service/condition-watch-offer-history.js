"use strict";

const { digest, fail, fields } = require("./condition-watch-protocol");
const { money } = require("./condition-watch-offer");

const MAX_AGE = 30 * 86_400_000;
const MAX_RECORDS = 60;
const enabled = (source) => source.kind === "product_offer" && source.compareHistory === true;
const timestamp = (value) => Number.isSafeInteger(value) && value > 0;
const unverified = () => fail("WATCH_OFFER_UNVERIFIED");

// The scope includes the source URL, SKU, merchant, condition, currency,
// price basis and eligibility, JSON mapping and delivery destination.
function retained(checkpoint, scope, now, floor) {
  if (checkpoint?.priceScope !== scope || !Array.isArray(checkpoint.priceHistory)) return [];
  const rows = [];
  for (const row of checkpoint.priceHistory.slice(-MAX_RECORDS)) {
    if (
      !fields(row, ["scope", "amount", "observedAt", "freshAt"]) ||
      row.scope !== scope ||
      !Number.isSafeInteger(row.amount) ||
      row.amount <= floor ||
      !timestamp(row.observedAt) ||
      !timestamp(row.freshAt) ||
      row.freshAt > row.observedAt ||
      row.observedAt > now ||
      row.observedAt < now - MAX_AGE ||
      row.observedAt <= rows.at(-1)?.observedAt ||
      row.freshAt <= rows.at(-1)?.freshAt
    )
      continue;
    rows.push(row);
  }
  return rows;
}

function summary(rows, source) {
  const amounts = rows.map((row) => row.amount);
  return {
    count: rows.length,
    firstAt: rows[0]?.observedAt ?? null,
    lastAt: rows.at(-1)?.observedAt ?? null,
    minAmount: rows.length ? Math.min(...amounts) : null,
    maxAmount: rows.length ? Math.max(...amounts) : null,
    lastAmount: amounts.at(-1) ?? null,
    currency: source.currency,
    shippingCountry: source.shippingCountry ?? null,
  };
}

function summarizePriceHistory(checkpoint, definition, now, { includePoints = false } = {}) {
  const { source } = definition;
  if (!enabled(source)) return null;
  const rows = retained(checkpoint, digest(source), now, money(1, source.currency));
  const result = summary(rows, source);
  if (includePoints) result.points = rows.map(({ observedAt, amount }) => ({ observedAt, amount }));
  return result;
}

function checkSample(definition, sample, prior, scope, now) {
  const { source, intervalMs } = definition;
  const { value, offer, freshAt } = sample;
  if (
    sample.priceScope !== scope ||
    sample.preview ||
    !offer ||
    offer.anomalous ||
    offer.sku !== source.sku ||
    !source.seller ||
    offer.seller !== source.seller ||
    !source.condition ||
    offer.condition !== source.condition ||
    offer.currency !== source.currency ||
    offer.priceBasis !== (source.priceBasis ?? "regular") ||
    value !== offer.amount ||
    !Number.isSafeInteger(value) ||
    value < 0 ||
    (source.requireInStock && !offer.availability) ||
    (source.shippingCountry
      ? !Number.isSafeInteger(offer.shipping) || offer.shipping < 0 || offer.shipping > value
      : offer.shipping !== null) ||
    sample.cacheAge !== 0 ||
    !timestamp(freshAt) ||
    freshAt > now ||
    now - freshAt > intervalMs ||
    freshAt <= prior?.priceFreshAt ||
    now <= prior?.observedAt
  )
    unverified();
}

function evaluatePriceHistory(definition, checkpoint, sample, now, evaluateScalar) {
  const { source, predicate } = definition;
  if (
    !enabled(source) ||
    !["lt", "lte"].includes(predicate.op) ||
    predicate.unit !== source.currency ||
    !Number.isSafeInteger(predicate.value) ||
    !timestamp(now)
  )
    fail();
  const scope = digest(source);
  const prior = checkpoint?.priceScope === scope ? checkpoint : null;
  const floor = money(1, source.currency);
  const rows = retained(prior, scope, now, floor);
  if (sample.unchanged) {
    if (!prior?.validator || prior.pending || prior.suspect) fail("WATCH_SOURCE_INVALID");
    return {
      checkpoint: { ...prior, observedAt: now, priceHistory: rows },
      outcome: "silent",
      reason: "not_modified",
      evidence: null,
    };
  }
  checkSample(definition, sample, prior, scope, now);
  const before = summary(rows, source);
  const key = digest(sample.offer);
  const confirmed = prior?.priceAnomalous && prior.priceAnomalyKey === key;
  // Apply the existing independent-read check even on a silent price.
  // Only a verified ordinary observation may be the next comparison point.
  const anomalous =
    confirmed ||
    sample.value - (sample.offer.shipping ?? 0) <= floor ||
    (before.lastAmount !== null && sample.value < before.lastAmount / 10);
  const validated = confirmed ? { ...sample, offer: { ...sample.offer, anomalous: true } } : sample;
  // An anomalous quote must never be used to confirm an ordinary quote,
  // or vice versa. Confirmation counts start only after anomaly review.
  const state =
    prior?.pending && !confirmed && (prior.priceAnomalous || anomalous)
      ? { ...prior, pending: null }
      : prior;
  const result = evaluateScalar(definition, state, validated, now, anomalous && !confirmed);
  const next = result.checkpoint;
  next.priceScope = scope;
  next.priceFreshAt = sample.freshAt;
  if (result.reason !== "offer_verification_pending") {
    if (anomalous) {
      next.priceAnomalous = true;
      next.priceAnomalyKey = key;
    } else if (
      result.reason !== "confirmation_pending" &&
      (!source.requireInStock || sample.offer.availability === "in_stock")
    ) {
      rows.push({ scope, amount: sample.value, observedAt: now, freshAt: sample.freshAt });
    }
  }
  next.priceHistory = rows.slice(-MAX_RECORDS);
  if (result.evidence) {
    result.evidence.previous = before.lastAmount;
    result.evidence.priceHistory = before;
  }
  return result;
}

module.exports = { summarizePriceHistory, evaluatePriceHistory };
