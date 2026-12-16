"use strict";

const { fail, fields, validText, watchUrl } = require("./condition-watch-protocol");

const list = (value) => (Array.isArray(value) ? value : value == null ? [] : [value]);
const term = (value) => (typeof value === "string" ? value.split(/[/#]/u).at(-1) : "");
const typed = (object, name) => list(object?.["@type"]).some((type) => term(type) === name);
const jsonKeys = [
  "rows",
  "sku",
  "price",
  "currency",
  "name",
  "seller",
  "condition",
  "availability",
  "url",
  "priceBasis",
  "eligibility",
  "shippingDetails",
];
const currencies = new Set(Intl.supportedValuesOf("currency"));

function offerSource(source) {
  if (
    !fields(
      source,
      ["kind", "url", "sku", "currency"],
      [
        "seller",
        "condition",
        "priceBasis",
        "eligibility",
        "shippingCountry",
        "requireInStock",
        "confirmedOnly",
        "jsonFields",
        "amountUnit",
        "compareHistory",
      ],
    ) ||
    !validText(source.sku, 120) ||
    !currencies.has(source.currency) ||
    (source.seller !== undefined && !validText(source.seller, 120)) ||
    (source.condition !== undefined &&
      !["NewCondition", "UsedCondition", "RefurbishedCondition"].includes(source.condition)) ||
    (source.priceBasis !== undefined &&
      !["regular", "member", "coupon", "trade_in"].includes(source.priceBasis)) ||
    (source.priceBasis && source.priceBasis !== "regular" && !validText(source.eligibility, 120)) ||
    (source.eligibility !== undefined && (!source.priceBasis || source.priceBasis === "regular")) ||
    (source.shippingCountry !== undefined &&
      (typeof source.shippingCountry !== "string" ||
        !/^[A-Z]{2}$/u.test(source.shippingCountry))) ||
    (source.compareHistory === true && (!source.seller || !source.condition)) ||
    ["requireInStock", "confirmedOnly", "compareHistory"].some(
      (key) => key in source && typeof source[key] !== "boolean",
    )
  )
    fail();
  if (source.jsonFields !== undefined) {
    const map = source.jsonFields;
    if (
      !fields(map, ["rows", "sku", "price", "currency"], jsonKeys.slice(4)) ||
      (source.compareHistory &&
        (!map.seller ||
          !map.condition ||
          (source.shippingCountry && !map.shippingDetails) ||
          (source.requireInStock && !map.availability) ||
          (source.eligibility && (!map.priceBasis || !map.eligibility)))) ||
      Object.entries(map).some(
        ([key, path]) =>
          !Array.isArray(path) ||
          path.length > 12 ||
          (key !== "rows" && !path.length) ||
          path.some(
            (part) =>
              !validText(part, 80) || ["__proto__", "prototype", "constructor"].includes(part),
          ),
      )
    )
      fail();
  }
  if (
    source.amountUnit !== undefined &&
    (!source.jsonFields || !["major", "minor"].includes(source.amountUnit))
  )
    fail();
  const normalized = { ...source, url: watchUrl(source.url).href };
  if (normalized.compareHistory === false) delete normalized.compareHistory;
  return normalized;
}

function money(value, currency) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const match = /^(\d{1,14})(?:\.(\d+))?$/u.exec(String(value).trim());
  if (!match) return null;
  const places = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
    .maximumFractionDigits;
  const fraction = match[2] || "";
  if (/[1-9]/u.test(fraction.slice(places))) return null;
  const result = Number(match[1] + fraction.slice(0, places).padEnd(places, "0"));
  return Number.isSafeInteger(result) ? result : null;
}

function stockState(value) {
  const state = term(value);
  if (["InStock", "LimitedAvailability"].includes(state)) return "in_stock";
  if (["OutOfStock", "SoldOut", "Discontinued"].includes(state)) return "out_of_stock";
  if (["PreOrder", "PreSale", "BackOrder"].includes(state)) return "preorder";
  return null;
}

function mappedOffers(root, source) {
  const read = (value, path) =>
    path?.reduce(
      (row, field) => (row != null && Object.hasOwn(row, field) ? row[field] : undefined),
      value,
    );
  const map = source.jsonFields,
    value = read(root, map.rows);
  const rows = Array.isArray(value) ? value : [value];
  if (rows.length > 1000) fail("WATCH_SOURCE_INVALID");
  return rows
    .filter((row) => {
      const sku = read(row, map.sku);
      return (
        (!source.compareHistory || typeof sku === "string" || Number.isSafeInteger(sku)) &&
        String(sku ?? "") === source.sku
      );
    })
    .map((row) => {
      const get = (field) => read(row, map[field]);
      const availability = get("availability");
      let price = get("price");
      if (source.amountUnit === "minor") {
        const scale = new Intl.NumberFormat("en", {
          style: "currency",
          currency: source.currency,
        }).resolvedOptions().maximumFractionDigits;
        if (typeof price === "string" && /^\d{1,15}$/u.test(price)) price = Number(price);
        if (!Number.isSafeInteger(price) || price < 0) fail("WATCH_OFFER_UNVERIFIED");
        const digits = String(price).padStart(scale + 1, "0");
        price = scale ? digits.slice(0, -scale) + "." + digits.slice(-scale) : digits;
      }
      return {
        "@type": "Product",
        sku: source.sku,
        name: get("name"),
        url: get("url"),
        offers: {
          "@type": "Offer",
          price,
          priceCurrency: get("currency"),
          seller: get("seller"),
          itemCondition: get("condition"),
          priceBasis: get("priceBasis"),
          eligibility: get("eligibility"),
          shippingDetails: get("shippingDetails"),
          availability:
            typeof availability === "boolean"
              ? availability
                ? "InStock"
                : "OutOfStock"
              : availability,
        },
      };
    });
}

function selectOffer(roots, source, predicate, url, now) {
  if (source.jsonFields) roots = mappedOffers(roots, source);
  const objects = [],
    byId = new Map();
  const queue = list(roots).slice();
  while (queue.length) {
    const node = queue.pop();
    if (!node || typeof node !== "object") continue;
    if (objects.length >= 5000) fail("WATCH_SOURCE_INVALID");
    objects.push(node);
    if (typeof node["@id"] === "string" && Object.keys(node).length > 1)
      byId.set(node["@id"], node);
    for (const child of Object.values(node))
      if (child && typeof child === "object") {
        const nested = list(child);
        if (queue.length + nested.length > 5000) fail("WATCH_SOURCE_INVALID");
        queue.push(...nested);
      }
  }
  const resolve = (node) => byId.get(node?.["@id"]) ?? node;
  const candidates = [];
  for (const product of objects.filter((object) => typed(object, "Product"))) {
    for (const ref of list(product.offers)) {
      const offer = resolve(ref);
      if (
        source.compareHistory &&
        typeof (offer?.sku ?? product.sku) !== "string" &&
        !Number.isSafeInteger(offer?.sku ?? product.sku)
      )
        continue;
      if (
        !typed(offer, "Offer") ||
        String(offer.sku ?? product.sku ?? product.gtin ?? "") !== source.sku ||
        (product.sku && offer.sku && String(product.sku) !== String(offer.sku))
      )
        continue;
      const seller =
        resolve(offer.seller)?.name ?? (typeof offer.seller === "string" ? offer.seller : null);
      const condition = term(offer.itemCondition ?? product.itemCondition);
      if (
        (source.seller && source.seller !== seller) ||
        (source.condition && source.condition !== condition)
      )
        continue;
      const date = offer.priceValidUntil ?? offer.validThrough;
      if (date && !(Date.parse(date.length === 10 ? date + "T23:59:59Z" : date) >= now)) continue;
      if (offer.validFrom && !(Date.parse(offer.validFrom) <= now)) continue;
      const availability = stockState(offer.availability);
      if ((source.requireInStock || predicate.op === "equals") && !availability) continue;
      let direct;
      try {
        direct = watchUrl(new URL(offer.url || product.url || url, url).href);
      } catch {
        continue;
      }
      const page = new URL(url);
      if (direct.origin !== page.origin) {
        // Some stores publish the same product page with and without www. Keep the bound URL.
        if (
          direct.hostname.replace(/^www\./u, "") !== page.hostname.replace(/^www\./u, "") ||
          direct.pathname !== page.pathname ||
          direct.search !== page.search
        )
          continue;
        direct = page;
      }
      const basis = source.priceBasis ?? "regular";
      const specs = list(offer.priceSpecification)
        .map(resolve)
        .filter((spec) => spec && typeof spec === "object");
      const offerBasis = offer.priceBasis ?? (offer.validForMemberTier ? "member" : "regular");
      // Merchant listings can publish the active price on the offer beside member or crossed-out prices.
      const priceOptions = offer.price != null && offerBasis === basis ? [offer] : specs;
      for (const spec of priceOptions) {
        const tier = resolve(spec.validForMemberTier ?? offer.validForMemberTier);
        const qualifier = spec.priceBasis ?? offer.priceBasis ?? (tier ? "member" : "regular");
        if (
          qualifier !== basis ||
          (basis !== "regular" &&
            (tier?.name ?? tier ?? spec.eligibility ?? offer.eligibility) !== source.eligibility) ||
          (source.compareHistory &&
            basis === "regular" &&
            (tier || spec.eligibility || offer.eligibility)) ||
          (spec.priceType && !["SalePrice", "RegularPrice"].includes(term(spec.priceType))) ||
          spec.eligibleQuantity ||
          offer.eligibleQuantity ||
          spec.referenceQuantity?.value > 1
        )
          continue;
        if ((spec.priceCurrency ?? offer.priceCurrency) !== source.currency) continue;
        let amount = money(spec.price, source.currency);
        if (amount === null) continue;
        let shipping = null;
        if (source.shippingCountry) {
          const destinations = list(offer.shippingDetails)
            .map(resolve)
            .filter(
              (detail) => detail?.shippingDestination?.addressCountry === source.shippingCountry,
            );
          const rates = destinations
            .filter(
              (detail) =>
                Object.keys(detail.shippingDestination).every((key) =>
                  ["@type", "addressCountry"].includes(key),
                ) &&
                detail.doesNotShip !== true &&
                !detail.eligibleTransactionVolume,
            )
            .map((detail) => detail.shippingRate)
            .filter((rate) => rate?.currency === source.currency)
            .map((rate) => money(rate.value, source.currency));
          if (
            !rates.length ||
            (source.compareHistory && rates.length !== destinations.length) ||
            rates.some((rate) => rate === null || rate !== rates[0])
          )
            continue;
          shipping = rates[0];
          amount += shipping;
          if (!Number.isSafeInteger(amount)) continue;
        }
        candidates.push({
          sku: source.sku,
          name: String(product.name ?? source.sku).slice(0, 160),
          seller: typeof seller === "string" ? seller.slice(0, 120) : null,
          condition,
          currency: source.currency,
          priceBasis: basis,
          amount,
          shipping,
          availability,
          url: direct.href,
        });
      }
    }
  }
  const distinct = new Map(candidates.map((offer) => [JSON.stringify(offer), offer]));
  if (distinct.size !== 1) fail("WATCH_OFFER_UNVERIFIED");
  const offer = [...distinct.values()][0];
  return {
    offer,
    value: predicate.op === "equals" ? offer.availability === "in_stock" : offer.amount,
  };
}

module.exports = { offerSource, selectOffer, money };
