"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const {
  digest,
  normalizeDefinition,
  toolArguments,
} = require("../app/agent-service/condition-watch-protocol");
const {
  probe,
  evaluate,
  previewSample,
  readFeed,
  elementText,
} = require("../app/agent-service/condition-watch-probe");
const { requestPublic } = require("../app/agent-service/web-service");
const { setupWebhook } = require("./configure-composio-watch.cjs");
const { WatchSetupRequests } = require("../app/agent-service/condition-watch-setup");
const { transcriptEventId } = require("../app/agent-service/transcript-store");

test("watch requests accept multiline human excerpts and validate limits and proposal shapes", () => {
  const sourceQuote = "我希望收到提醒。\n\n账号已配置\t好了";
  assert.equal(toolArguments("watch_prepare", { sourceQuote }).sourceQuote, sourceQuote);
  for (const invalid of ["", "\u0000", "文".repeat(683)]) {
    assert.throws(() => toolArguments("watch_prepare", { sourceQuote: invalid }));
  }
  for (const extra of [
    { definition: null },
    { earlierUserQuotes: ["旧的消息"] },
    { cancel: true },
    { source: { kind: "log_file", url: "https://example.com/" } },
  ]) {
    assert.throws(() => toolArguments("watch_prepare", { sourceQuote, ...extra }));
  }
});

test("only a recorded choice can carry its own turn's watch request through an interaction", () => {
  const target = { kind: "chat", profileId: "owner", sessionId: "chat" };
  const identity = { runId: "run", sessionId: target.sessionId };
  const author = {
    ...identity,
    seq: 1,
    id: "request",
    kind: "user",
    content: { text: "Watch my email" },
  };
  const requestId = "delivery";
  const prompt = {
    ...identity,
    seq: 2,
    id: transcriptEventId("chat-request", requestId),
    kind: "input",
    content: {
      transcriptType: "prompt",
      requestId,
      mode: "form",
      message: "Delivery?",
      requestedSchema: {
        type: "object",
        properties: { mode: { type: "string", enum: ["push", "cancel"] } },
      },
    },
  };
  const answer = {
    ...identity,
    seq: 3,
    id: transcriptEventId("interactive-response", requestId),
    kind: "user",
    content: { transcriptType: "interaction.response", requestId, text: "补充：mode: push" },
  };
  let events = [author, prompt, answer];
  let candidates = [];
  const setup = new WatchSetupRequests({
    store: {
      getSetup: (_target, id) => candidates.find((row) => row.id === id),
      setupsForMessage: () => candidates,
    },
    transcripts: {
      eventsView: () => events,
      getEvent: (_profile, _session, id) => events.find((row) => row.id === id),
      displayEvent: (_profile, _session, event) => {
        if (event.content.displayRef === "missing") throw new Error("missing display body");
        return event.id === prompt.id ? prompt : answer;
      },
    },
  });
  assert.equal(setup.latestUser(target), author);
  const bound = { ...target, messageId: author.id };
  assert.equal(setup.current(bound, "push").quote, author.content.text);
  assert.throws(() => setup.current(bound, "cancel"), { code: "WATCH_SETUP_QUOTE" });
  const approvalId = "permission";
  const approval = {
    ...prompt,
    seq: 4,
    id: transcriptEventId("chat-request", approvalId),
    content: {
      ...prompt.content,
      requestId: approvalId,
      requestedSchema: {
        type: "object",
        properties: {
          confirm_product_action: { type: "string", enum: ["确认执行", "取消"] },
        },
      },
    },
  };
  const granted = {
    ...answer,
    seq: 5,
    id: transcriptEventId("interactive-response", approvalId),
    content: {
      ...answer.content,
      requestId: approvalId,
      text: "补充：confirm_product_action: 确认执行",
    },
  };
  events = [author, prompt, answer, approval, granted];
  assert.equal(setup.current(bound, "push").choice.id, answer.id);
  assert.throws(() => setup.current(bound, "确认执行"), { code: "WATCH_SETUP_QUOTE" });
  events = [author, prompt, answer];
  const excerpt = "my email";
  const saved = {
    id: "saved",
    refs: [{ id: author.id, start: 6, end: 14, hash: digest(excerpt) }],
  };
  candidates = [saved];
  assert.equal(setup.current(bound, "push").setupId, saved.id);
  assert.equal(setup.current(bound, "push").quote, author.content.text);
  const longText = author.content.text + "。".repeat(2500) + "Only urgent messages";
  events = [{ ...author, content: { text: longText } }, prompt, answer];
  assert.equal(setup.current(bound, "push").quote, excerpt);
  candidates = [];
  const longRequest = setup.current(bound, "push");
  assert(Buffer.byteLength(longRequest.quote) <= 2048);
  assert.equal(longRequest.requirements, longText);
  events = [author, prompt, answer];
  candidates = [saved];
  candidates.push({ ...saved, id: "second" });
  assert.throws(() => setup.current(bound, "push"), { code: "WATCH_SETUP_AMBIGUOUS" });
  assert.equal(setup.current(bound, "push", saved.id).setupId, saved.id);
  candidates = [];
  const largePrompt = { ...prompt, content: { transcriptType: "prompt", displayRef: "prompt" } };
  const largeAnswer = {
    ...answer,
    content: { transcriptType: "interaction.response", displayRef: "answer" },
  };
  events = [author, largePrompt, largeAnswer];
  assert.equal(setup.latestUser(target), author);
  events = [
    author,
    { ...largePrompt, content: { ...largePrompt.content, displayRef: "missing" } },
    largeAnswer,
  ];
  assert.equal(setup.latestUser(target), largeAnswer);
  for (const text of ["补充：mode: cancel", "补充：取消补充", "补充：mode: an edited answer"]) {
    events = [author, prompt, { ...answer, content: { ...answer.content, text } }];
    assert.equal(setup.latestUser(target), events.at(-1));
  }
  for (const barrier of [
    { ...answer, contextExcluded: true },
    { ...answer, id: "different-response" },
  ]) {
    events = [author, prompt, barrier];
    assert.equal(setup.latestUser(target), barrier);
  }
  events = [{ ...author, runId: "previous" }, prompt, answer];
  assert.equal(setup.latestUser(target), answer);
  events = [author, { ...prompt, runId: "previous" }, answer];
  assert.equal(setup.latestUser(target), answer);
  events = [
    author,
    prompt,
    answer,
    { ...author, seq: 4, id: "amend", content: { transcriptType: "steer", text: "Cancel" } },
  ];
  assert.equal(setup.latestUser(target), events.at(-1));
  assert.throws(() => setup.assertLatest({ ...target, messageId: author.id }), {
    code: "WATCH_SETUP_STALE",
  });
});

test("project setup reuses a matching V3 webhook, creates an empty project subscription and preserves a different destination", async () => {
  const url = "https://example.com/webhooks/composio";
  const subscription = {
    secret: "fixture-signing-secret",
    version: "V3",
    webhook_url: url,
    enabled_events: ["composio.trigger.message"],
  };
  const writes = [];
  const api = (items) => async (resource, body) => {
    assert.equal(resource, "webhook_subscriptions");
    if (!body) return { items };
    writes.push(body);
    return subscription;
  };
  assert.equal(await setupWebhook(api([subscription]), url), subscription.secret);
  await assert.rejects(
    setupWebhook(
      api([{ ...subscription, webhook_url: "https://other.example.com/webhooks/composio" }]),
      url,
    ),
  );
  assert.equal(writes.length, 0);
  assert.equal(await setupWebhook(api([]), url), subscription.secret);
  assert.deepEqual(writes, [
    { webhook_url: url, version: "V3", enabled_events: ["composio.trigger.message"] },
  ]);
});

const NOW = Date.UTC(2026, 10, 13, 2);
const signal = AbortSignal.timeout(3_000);
const stock = (extra = {}) =>
  normalizeDefinition({
    name: "Stock",
    source: { kind: "public_json", url: "https://shop.example.com/items/128", path: ["stock"] },
    predicate: { op: "equals", value: true },
    ...extra,
  });

test("preview and edge comparison keep independent state and confirm on fresh observations", () => {
  const rule = stock({ confirmation: 2 });
  const sample = (value) => ({
    value,
    binding: { url: rule.source.url },
    validator: { etag: '"1"' },
  });
  assert.equal(previewSample(rule, sample(true), NOW).matches, true);
  let result = evaluate(rule, null, sample(false), NOW);
  assert.equal(result.outcome, "seed");
  result = evaluate(rule, result.checkpoint, { unchanged: true }, NOW + 60_000);
  assert.equal(result.reason, "not_modified");
  result = evaluate(rule, result.checkpoint, sample(true), NOW + 120_000);
  assert.equal(result.reason, "confirmation_pending");
  assert.equal(result.checkpoint.baseline.value, false);
  assert.equal(result.checkpoint.validator, null);
  result = evaluate(rule, result.checkpoint, sample(true), NOW + 180_000);
  assert.equal(result.outcome, "hit");
  assert.deepEqual(result.evidence, { previous: false, value: true, unit: null });
  assert.equal(evaluate(rule, result.checkpoint, sample(true), NOW + 240_000).outcome, "silent");
  assert.throws(() => evaluate(rule, result.checkpoint, sample("true"), NOW), {
    code: "WATCH_SOURCE_INVALID",
  });
  const immediate = stock({ notifyIfInitiallyMatched: true, confirmation: 2 });
  const first = evaluate(immediate, null, sample(true), NOW);
  assert.equal(first.checkpoint.baseline, null);
  assert.equal(evaluate(immediate, first.checkpoint, sample(true), NOW + 60_000).outcome, "hit");
});

test("public fetch is bounded, validates the selected field and honors source backoff", async () => {
  const options = {
    now: NOW,
    signal,
    request: async (url, input) => {
      assert.equal(input.allowProxyFakeIp, false);
      assert.equal(input.maxBytes, 1024 * 1024);
      assert.equal(input.allowRedirects, true);
      assert.throws(
        () => input.redirectTarget(new URL(url), new URL("https://other.example.com/")),
        { code: "WATCH_SOURCE_DENIED" },
      );
      return {
        url,
        status: 200,
        headers: { "content-type": "application/json; charset=utf-8", etag: '"stock"' },
        body: Buffer.from('{"stock":false}'),
      };
    },
  };
  const result = await probe(stock(), { ...options, preview: true });
  assert.equal(result.value, false);
  assert.equal(result.validator.etag, '"stock"');
  assert.equal(
    (
      await probe(stock(), {
        ...options,
        validator: result.validator,
        request: async (url, input) => {
          assert.equal(input.headers["If-None-Match"], '"stock"');
          assert.equal(input.allowRedirects, false);
          return { url, status: 304, headers: {} };
        },
      })
    ).unchanged,
    true,
  );
  await assert.rejects(
    probe(stock(), {
      ...options,
      request: async (url) => ({ url, status: 429, headers: { "retry-after": "420" } }),
    }),
    { code: "WATCH_RATE_LIMITED", retryAfter: NOW + 420_000 },
  );
  await assert.rejects(
    requestPublic("https://shop.example.com/", {
      signal,
      allowProxyFakeIp: false,
      lookup: async () => [{ address: "198.18.0.10", family: 4 }],
      request: () => assert.fail("no connection"),
    }),
    { code: "WEB_URL_BLOCKED" },
  );
  assert.throws(
    () =>
      stock({
        source: {
          kind: "public_json",
          url: "https://shop.example.com/?access_token=abc",
          path: [],
        },
      }),
    { code: "WATCH_SOURCE_DENIED" },
  );
});

test("GitHub stable release polling permits TLS-authenticated fake-IP only for the official latest endpoint", async () => {
  const url = "https://api.github.com/repos/ArronKong/Shoggoth/releases/latest";
  const latest = (target) =>
    normalizeDefinition({
      name: "Stable release",
      source: { kind: "public_json", url: target, path: ["tag_name"] },
      predicate: { op: "changed" },
    });
  const read = (expected, body) => async (target, options) => {
    assert.equal(options.allowProxyFakeIp, expected);
    if (expected) assert.equal(options.allowRedirects, false);
    return {
      url: target,
      status: 200,
      headers: { "content-type": "application/json" },
      body: Buffer.from(JSON.stringify(body)),
    };
  };
  const definition = latest(url);
  const first = await probe(definition, {
    signal,
    now: NOW,
    preview: true,
    request: read(true, { tag_name: "v1.0.0" }),
  });
  const seed = evaluate(definition, null, first, NOW);
  const second = await probe(definition, {
    signal,
    now: NOW + 300_000,
    binding: first.binding,
    request: read(true, { tag_name: "v1.1.0" }),
  });
  assert.equal(seed.outcome, "seed");
  assert.deepEqual(evaluate(definition, seed.checkpoint, second, NOW + 300_000).evidence, {
    previous: "v1.0.0",
    value: "v1.1.0",
    unit: null,
  });
  for (const target of [
    url + "?other=1",
    url.replace("/latest", "/tags"),
    url.replace("api.github.com", "api.github.com.example.org"),
  ]) {
    await probe(latest(target), {
      signal,
      now: NOW,
      preview: true,
      request: read(false, { tag_name: "v1.0.0" }),
    });
  }
  await assert.rejects(
    probe(definition, {
      signal,
      now: NOW,
      preview: true,
      request: (target, options) =>
        requestPublic(target, {
          ...options,
          lookup: async () => [{ address: "127.0.0.1", family: 4 }],
          request: () => assert.fail("no connection"),
        }),
    }),
    { code: "WEB_URL_BLOCKED" },
  );
});

test("static HTML and feeds ignore executable markup and validate identities", () => {
  assert.equal(
    elementText(
      '<!DOCTYPE html><div id="stock">In <b>stock</b><script>ignored()</script></div>',
      "stock",
    ),
    "In stock",
  );
  assert.throws(
    () => elementText('<span id="stock">Yes</span><span id="stock">No</span>', "stock"),
    { code: "WATCH_SOURCE_INVALID" },
  );
  assert.throws(
    () =>
      readFeed(
        '<!DOCTYPE rss SYSTEM "file:///ignored"><rss><channel/></rss>',
        "https://example.com/feed",
        NOW,
      ),
    { code: "WATCH_SOURCE_INVALID" },
  );
  const rule = normalizeDefinition({
    name: "Updates",
    source: { kind: "feed", url: "https://example.com/feed" },
    predicate: { op: "new_item", titleContains: "Example Widget" },
  });
  const parse = (rows) => ({
    value: readFeed(`<rss version="2.0"><channel>${rows}</channel></rss>`, rule.source.url, NOW),
  });
  const entry = (id, title) =>
    `<item><guid>${id}</guid><title>${title}</title><link>/news/${id}</link></item>`;
  const first = entry("old", "Example Widget earlier");
  const newEntry = entry("new", "Example Widget latest");
  const seed = evaluate(rule, null, parse(first), NOW);
  const hit = evaluate(rule, seed.checkpoint, parse(first + newEntry + newEntry), NOW + 60_000);
  assert.equal(hit.outcome, "hit");
  assert.deepEqual(hit.evidence, {
    count: 1,
    items: [{ title: "Example Widget latest", url: "https://example.com/news/new" }],
  });
  assert.equal(
    evaluate(rule, hit.checkpoint, parse(newEntry + first), NOW + 120_000).outcome,
    "silent",
  );
  const atom = readFeed(
    '<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>one</id><title>Title</title><link href="/a"/></entry></feed>',
    rule.source.url,
    NOW,
  );
  assert.equal(atom[0].url, "https://example.com/a");
});

test("directory sampling checks the granted directory identity and reads only direct ordinary names", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-source-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inbox = path.join(root, "inbox");
  fs.mkdirSync(inbox);
  fs.writeFileSync(path.join(inbox, "new.txt"), "private file contents");
  fs.writeFileSync(path.join(inbox, ".env"), "ignored");
  fs.symlinkSync(path.join(inbox, "new.txt"), path.join(inbox, "link"));
  const rule = normalizeDefinition({
    name: "Files",
    source: { kind: "directory", path: "inbox" },
    predicate: { op: "new_entry" },
  });
  const seeded = await probe(rule, { signal, now: NOW, workspace: root });
  assert.deepEqual(seeded.value, ["new.txt"]);
  fs.renameSync(inbox, path.join(root, "old"));
  fs.mkdirSync(inbox);
  await assert.rejects(
    probe(rule, { signal, now: NOW, workspace: root, binding: seeded.binding }),
    { code: "WATCH_SOURCE_DENIED" },
  );
  await assert.rejects(probe(rule, { signal, now: NOW, workspace: root, protectedRoots: [root] }), {
    code: "WATCH_SOURCE_DENIED",
  });
});

test("log watches resume from a durable cursor and count only complete new matching lines", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-log-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "service.log");
  fs.writeFileSync(file, "ERROR old\nERROR pre-existing partial");
  const rule = normalizeDefinition({
    name: "Logs",
    source: { kind: "log_file", path: "service.log" },
    predicate: { op: "new_line", contains: "ERROR" },
  });
  const options = { workspace: root, signal: AbortSignal.timeout(5000), now: NOW };
  const preview = previewSample(rule, await probe(rule, { ...options, preview: true }), NOW);
  assert.deepEqual(preview.value, { count: 0 });
  let checkpoint = { logCursor: preview.logCursor, observedAt: null };
  async function check() {
    const sample = await probe(rule, {
      ...options,
      binding: preview.binding,
      logCursor: checkpoint.logCursor,
    });
    const result = evaluate(rule, checkpoint, sample, NOW);
    checkpoint = JSON.parse(JSON.stringify(result.checkpoint));
    return result;
  }
  fs.appendFileSync(file, "\nINFO ready\nERR");
  assert.equal((await check()).outcome, "seed");
  fs.appendFileSync(file, "OR sensitive-canary");
  assert.equal((await check()).outcome, "silent");
  fs.appendFileSync(file, "\r\nERROR again\n");
  const hit = await check();
  assert.deepEqual(hit.evidence, { count: 2, gap: false });
  assert.doesNotMatch(JSON.stringify(hit), /sensitive-canary/u);
  assert.equal((await check()).outcome, "silent");
  fs.renameSync(file, file + ".1");
  await assert.rejects(check(), { code: "ENOENT" });
  fs.writeFileSync(file, "ERROR after rotation\n");
  assert.deepEqual((await check()).evidence, { count: 1, gap: true });
  fs.writeFileSync(file, "ERROR replaced and regrown beyond the previous offset\n");
  assert.deepEqual((await check()).evidence, { count: 1, gap: true });
  fs.truncateSync(file, 0);
  assert.equal((await check()).reason, "coverage_gap");
  fs.appendFileSync(file, "x".repeat(256 * 1024) + "ERROR trailing oversize");
  assert.equal((await check()).reason, "coverage_gap");
  fs.appendFileSync(file, "\nERROR next line\n");
  assert.deepEqual((await check()).evidence, { count: 1, gap: false });
  assert.equal((await check()).outcome, "silent");
});

test("log reads reject links and protected roots, and log hits use Agent review", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-log-scope-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const protectedRoot = path.join(root, "private"),
    workspace = path.join(root, "workspace");
  fs.mkdirSync(protectedRoot);
  fs.mkdirSync(workspace);
  const canary = path.join(protectedRoot, "private.log"),
    filename = path.join(workspace, "service.log");
  fs.writeFileSync(canary, "ERROR private\n");
  const input = {
    name: "Logs",
    source: { kind: "log_file", path: "service.log" },
    predicate: { op: "new_line", contains: "ERROR" },
  };
  const rule = normalizeDefinition(input);
  const options = {
    workspace,
    protectedRoots: [protectedRoot],
    signal: AbortSignal.timeout(5000),
    now: NOW,
  };
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(canary, filename);
    await assert.rejects(probe(rule, options), { code: "WATCH_SOURCE_DENIED" });
    fs.unlinkSync(filename);
  }
  await assert.rejects(probe(rule, { ...options, workspace: protectedRoot }), {
    code: "WATCH_SOURCE_DENIED",
  });
  for (const filename of [".", "/service.log", "../service.log", ".git/service.log"]) {
    assert.throws(
      () => normalizeDefinition({ ...input, source: { ...input.source, path: filename } }),
      { code: "WATCH_INVALID" },
    );
  }
  assert.equal(normalizeDefinition({ ...input, action: "notify" }).action, "agent_review");
  assert.throws(() => normalizeDefinition({ ...input, predicate: { op: "new_line" } }), {
    code: "WATCH_INVALID",
  });
});

test("selected SKU, integer currency, actual purchase terms and independent stock/price edges", async () => {
  const { money } = require("../app/agent-service/condition-watch-offer");
  const source = {
    kind: "product_offer",
    url: "https://store.example.com/spark",
    sku: "BLACK-128",
    currency: "CNY",
    seller: "Store",
    condition: "NewCondition",
  };
  const rule = normalizeDefinition({
    name: "补货降价",
    source,
    predicate: { op: "lte", value: 99900, unit: "CNY" },
  });
  const offer = {
    "@type": "Offer",
    priceCurrency: "CNY",
    price: "1299",
    itemCondition: "https://schema.org/NewCondition",
    seller: { name: "Store" },
    availability: "https://schema.org/InStock",
  };
  const read = (changes = {}, selection = rule, second = null, type = "application/ld+json") => {
    const rows = [
      { "@type": "Product", sku: "BLACK-64", name: "Other", offers: { ...offer, price: "899" } },
      {
        "@type": "Product",
        sku: "BLACK-128",
        name: "黑色 128GB",
        offers: { ...offer, ...changes },
      },
    ];
    if (second) rows.push(second);
    const json = JSON.stringify({ "@type": "ProductGroup", hasVariant: rows });
    return probe(selection, {
      signal: new AbortController().signal,
      now: NOW,
      request: async (url) => ({
        url,
        status: 200,
        headers: { "content-type": type },
        body: Buffer.from(
          type === "text/html"
            ? '<html><script type="application/ld+json">' + json + "</script></html>"
            : json,
        ),
      }),
    });
  };
  assert.equal((await read({}, rule, null, "text/html")).value, 129900);
  assert.equal(money("999.001", "CNY"), null);
  assert.equal(money("999.0100", "CNY"), 99901);
  assert.equal(money("999", "JPY"), 999);
  let cp;
  const states = [];
  for (const price of ["1299", "999.01", "999", "950", "1100", "990"]) {
    const result = evaluate(rule, cp, await read({ price }), NOW);
    cp = result.checkpoint;
    states.push(result.outcome);
    if (result.outcome === "hit") assert.equal(result.evidence.offer.sku, "BLACK-128");
  }
  assert.deepEqual(states, ["seed", "silent", "hit", "silent", "silent", "hit"]);
  assert.equal(evaluate(rule, null, await read({ price: "949" }), NOW).outcome, "hit");
  for (const wrong of [
    { seller: { name: "Other" } },
    { itemCondition: "UsedCondition" },
    { priceCurrency: "USD" },
    { sku: "BLACK-64" },
    { "@type": "AggregateOffer", lowPrice: "899" },
    { price: undefined },
    { validForMemberTier: { name: "Gold" } },
  ]) {
    await assert.rejects(read(wrong), { code: "WATCH_OFFER_UNVERIFIED" });
  }
  const delivered = normalizeDefinition({
    ...rule,
    source: { ...source, shippingCountry: "CN", requireInStock: true },
  });
  const withMemberPrice = {
    priceSpecification: { price: "899", validForMemberTier: { name: "Gold" } },
  };
  assert.equal((await read(withMemberPrice)).value, 129900);
  const member = normalizeDefinition({
    ...rule,
    source: { ...source, priceBasis: "member", eligibility: "Gold" },
  });
  assert.equal((await read(withMemberPrice, member)).value, 89900);
  await assert.rejects(read({ price: "949" }, delivered), { code: "WATCH_OFFER_UNVERIFIED" });
  const freight = {
    shippingDestination: { addressCountry: "CN" },
    shippingRate: { currency: "CNY", value: "10" },
  };
  await assert.rejects(read({ availability: "OnlineOnly", shippingDetails: freight }, delivered), {
    code: "WATCH_OFFER_UNVERIFIED",
  });
  assert.equal((await read({ price: "949", shippingDetails: freight }, delivered)).value, 95900);
  let unavailable = evaluate(
    delivered,
    null,
    await read({ price: "949", shippingDetails: freight, availability: "PreOrder" }, delivered),
    NOW,
  );
  assert.equal(unavailable.outcome, "seed");
  assert.equal(
    evaluate(
      delivered,
      unavailable.checkpoint,
      await read({ price: "949", shippingDetails: freight }, delivered),
      NOW,
    ).outcome,
    "hit",
  );
  const base = evaluate(rule, null, await read(), NOW).checkpoint;
  const anomaly = evaluate(rule, base, await read({ price: "1" }), NOW);
  assert.equal(anomaly.reason, "offer_verification_pending");
  assert.equal(anomaly.checkpoint.baseline.value, 129900);
  assert.equal(
    evaluate(
      rule,
      anomaly.checkpoint,
      { ...(await read({ price: "1" })), cacheAge: 180 },
      NOW + 60000,
    ).outcome,
    "silent",
  );
  const confirmed = evaluate(
    rule,
    anomaly.checkpoint,
    { ...(await read({ price: "1" })), freshAt: NOW + 60000 },
    NOW + 60000,
  );
  assert.equal(confirmed.evidence.offer.anomalous, true);
});

test("a writable heartbeat can expire in total silence, recover once, and replay never touches the file", async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "watch-heartbeat-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "beat");
  fs.writeFileSync(file, "private contents");
  fs.utimesSync(file, NOW / 1000, NOW / 1000);
  const rule = normalizeDefinition({
    name: "同步服务",
    source: { kind: "heartbeat_file", path: "beat" },
    predicate: { op: "stale_for", durationMs: 600000 },
  });
  const { replayProbe } = require("../app/agent-service/condition-watch-probe");
  let cp;
  const run = async (now) => {
    const sample = await probe(rule, {
      now,
      workspace: root,
      signal: new AbortController().signal,
    });
    const result = evaluate(rule, cp, sample, now);
    cp = result.checkpoint;
    return result;
  };
  assert.equal((await run(NOW)).outcome, "seed");
  assert.equal((await run(NOW + 600000)).reason, "heartbeat_missing");
  assert.equal((await run(NOW + 660000)).outcome, "silent");
  fs.utimesSync(file, (NOW + 680000) / 1000, (NOW + 680000) / 1000);
  assert.equal((await run(NOW + 690000)).reason, "heartbeat_recovered");
  assert.equal((await run(NOW + 700000)).outcome, "silent");
  const before = fs.statSync(file).mtimeMs;
  for (const scenario of ["hit", "silent", "error"])
    assert.equal(replayProbe(rule, scenario, NOW).outcome, scenario);
  assert.equal(fs.statSync(file).mtimeMs, before);
});

test("bound merchant JSON variant rows preserve currency minor units and unknown stock", async () => {
  const rule = normalizeDefinition({
    name: "128GB stock",
    source: {
      kind: "product_offer",
      url: "https://shop.example.com/api/skus",
      sku: "128",
      currency: "CNY",
      jsonFields: {
        rows: ["variants"],
        sku: ["sku"],
        price: ["amount"],
        currency: ["currency"],
        availability: ["available"],
      },
      amountUnit: "minor",
    },
    predicate: { op: "equals", value: true },
  });
  async function sample(rows) {
    return probe(rule, {
      signal: new AbortController().signal,
      now: NOW,
      request: async (url) => ({
        url,
        status: 200,
        headers: { "content-type": "application/json" },
        body: Buffer.from(JSON.stringify({ variants: rows })),
      }),
    });
  }
  const row = { sku: "128", amount: 99901, currency: "CNY", available: false };
  assert.equal((await sample([{ ...row, sku: "64", available: true }, row])).value, false);
  assert.equal((await sample([row])).offer.amount, 99901);
  await assert.rejects(sample([{ ...row, available: null }]), { code: "WATCH_OFFER_UNVERIFIED" });
  assert.equal((await sample([{ ...row, available: true }])).value, true);
});
