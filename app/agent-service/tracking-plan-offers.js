"use strict";

const { fail, digest, watchUrl } = require("./condition-watch-protocol");
const { offerSource, money } = require("./condition-watch-offer");

function normalizeComparisons(primary, predicate, requested) {
  if (
    primary.kind !== "product_offer" ||
    !primary.condition ||
    !primary.seller ||
    !["lt", "lte"].includes(predicate.op) ||
    !Array.isArray(requested) ||
    !requested.length ||
    requested.length > 2
  )
    fail();
  const hosts = new Set([watchUrl(primary.url).hostname]);
  return requested.map((item) => {
    if (item?.kind !== "product_offer" || item.compareHistory || !item.seller) fail();
    const source = offerSource(item);
    // Apply the same strict merchant metadata checks as price history.
    offerSource({ ...source, compareHistory: true });
    const host = watchUrl(source.url).hostname;
    if (
      hosts.has(host) ||
      ["sku", "currency", "condition", "eligibility", "shippingCountry"].some(
        (key) => source[key] !== primary[key],
      ) ||
      (source.priceBasis ?? "regular") !== (primary.priceBasis ?? "regular")
    )
      fail();
    hosts.add(host);
    return source;
  });
}

function addedListings(previous, proposal, quote) {
  const known = new Set((previous.compareOffers ?? []).map(digest));
  const urls = new Set();
  for (const text of quote.match(/https?:\/\/[^\s<>"'`，。；！？（）【】]+/giu) ?? []) {
    try {
      urls.add(watchUrl(text.replace(/[),.;!?]+$/u, "")).href);
    } catch {
      /* unrelated URL */
    }
  }
  const added = (proposal.compareOffers ?? []).filter((source) => !known.has(digest(source)));
  if (added.some((source) => !urls.has(source.url) || !quote.includes(source.seller)))
    fail("WATCH_ACCESS_DENIED");
  const additions = added.map(({ url, seller }) => ({ url, seller }));
  if (
    proposal.comparePage &&
    digest(proposal.comparePage) !== digest(previous.comparePage ?? null)
  ) {
    if (!urls.has(proposal.comparePage.url)) fail("WATCH_ACCESS_DENIED");
    additions.push(proposal.comparePage);
  }
  return additions;
}

async function compareListings(watch, row, { read, current, now }) {
  const { definition } = watch;
  const base = row.evidence.offer;
  const results = [];
  for (const source of definition.compareOffers) {
    current();
    const result = { url: source.url, seller: source.seller, status: "unverified" };
    try {
      const sample = await read({
        ...definition,
        source: { ...source, compareHistory: true, requireInStock: true },
      });
      current();
      const { offer, freshAt } = sample;
      const age = Math.min(300000, definition.intervalMs);
      if (
        base &&
        !base.anomalous &&
        base.availability === "in_stock" &&
        now() - row.createdAt <= age &&
        offer?.availability === "in_stock" &&
        offer.sku === base.sku &&
        offer.condition === base.condition &&
        offer.currency === base.currency &&
        offer.seller === source.seller &&
        offer.priceBasis === base.priceBasis &&
        sample.cacheAge === 0 &&
        Number.isSafeInteger(freshAt) &&
        freshAt <= now() &&
        now() - freshAt <= age &&
        offer.amount > money(1, source.currency) &&
        offer.amount >= base.amount / 10 &&
        offer.amount <= base.amount * 10
      ) {
        Object.assign(result, {
          status: "verified",
          amount: offer.amount,
          currency: offer.currency,
          shipping: offer.shipping,
          difference: offer.amount - base.amount,
          freshAt,
        });
      }
    } catch {
      current();
    }
    results.push(result);
  }
  return { ...row, evidence: { ...row.evidence, comparisons: results } };
}

module.exports = { normalizeComparisons, addedListings, compareListings };
