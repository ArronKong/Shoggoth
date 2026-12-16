"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const {
  normalizeDefinition,
  toolArguments,
  toolDefinitions,
} = require("../app/agent-service/condition-watch-protocol");
const { planAmendment } = require("../app/agent-service/tracking-plan");

const main = { kind: "public_html", url: "https://main.example.com/", elementId: "main" };
const page = { kind: "public_html", url: "https://other.example.com/news", elementId: "news" };
const definition = normalizeDefinition({
  name: "新闻",
  source: main,
  action: "rule_notify",
  predicate: { op: "changed" },
  confirmation: 3,
});
const watch = { state: "enabled", target: { kind: "chat" }, binding: {}, definition };
const both = { ...watch, definition: { ...definition, additionalPage: page } };
const request = "再帮我盯一个网站 " + page.url;
const amend = { additionalPage: page };
const denied = { code: "WATCH_ACCESS_DENIED" };
const plan = (quote, text = quote, patch = amend, task = watch) =>
  planAmendment(task, patch, quote, 10, text);

test("direct repeat changes only, preserving the confirmation threshold, primary and revision scope", () => {
  for (const quote of [
    request,
    request + "。",
    request + "#news",
    request + " 的 #news，有变化就提醒我",
    "也监控这个页面：" + page.url,
    "帮我再盯一个网站 " + page.url,
    "追加监控来源 " + page.url,
    "Also watch " + page.url,
    "Monitor " + page.url + " too",
  ]) {
    for (const state of ["enabled", "paused"]) {
      assert.deepEqual(plan(quote, quote, amend, { ...watch, state }), {
        definition: both.definition,
        changes: ["additionalPage"],
        additions: [page],
        addsReview: false,
      });
    }
  }
  assert.throws(
    () => plan(request, request, amend, { ...watch, target: { kind: "group" } }),
    denied,
  );
  for (const patch of [{ state: "draft" }, { state: "completed" }, { binding: null }])
    assert.throws(() => plan(request, request, amend, { ...watch, ...patch }), {
      code: "WATCH_CONFLICT",
    });
  for (const change of [
    { action: "agent_review" },
    { stopAfterDelivery: true },
    { source: page },
    { source: { kind: "public_json", url: main.url, path: [] } },
    { predicate: { op: "contains", value: "news" } },
    { dailyDigest: { at: "08:00", timeZone: "Asia/Shanghai" } },
    { comparePage: page },
    ...[
      null,
      main,
      { ...page, url: "https://MAIN.example.com" },
      { ...page, url: page.url + "#news" },
      { ...page, elementId: "" },
      { ...page, extra: true },
      { ...page, url: "https://localhost/news" },
      { ...page, url: page.url + "?token=abc" },
      { kind: "feed", url: page.url },
    ].map((additionalPage) => ({ additionalPage })),
  ])
    assert.throws(() => normalizeDefinition({ ...both.definition, ...change }));
  for (const change of [
    { confirmation: 1 },
    { name: "new" },
    { source: { ...main, elementId: "other" } },
  ])
    assert.throws(() => plan(request, request, { ...amend, ...change }));
});

test("requires the complete affirmative turn, a single intact URL and matching selector", () => {
  for (const text of [
    "不要" + request,
    "例子：" + request,
    "如果" + request,
    request + "，算了",
    request + "？",
    request + "。不要执行",
    request + "/longer",
    request + "?q=2",
    request + "!",
    request + ".",
    request + ",",
    request + "#",
    request + "#else",
    request + "#news#news",
    request + " 的 #other",
    request + " " + main.url,
    "添加一个网站 " + page.url,
    "请对比 " + page.url,
    "另一个网址 " + page.url,
    "再帮我盯一个网站 @",
    "Do not also watch " + page.url,
    "https://example.com/?q=再帮我盯一个网站 " + page.url,
    "再帮我盯一个网站 https://example.com/?next=" + page.url,
  ]) {
    assert.throws(() => plan(text), denied, text);
    assert.throws(() => plan(request, text), denied, text);
  }
  const query = { ...page, url: page.url + "?a=1&b=2" };
  assert.deepEqual(
    plan("再帮我盯一个网站 " + query.url, undefined, { additionalPage: query }).additions,
    [query],
  );
});

test("removal requires explicit extra target and cannot replace a live page", () => {
  const remove = (quote) => plan(quote, quote, { additionalPage: null }, both);
  for (const quote of [
    "取消对附加网站 " + page.url + " 的监听，继续监控原网站",
    "移除附加网站",
    "取消监控 " + page.url,
    "Remove the second website",
  ]) {
    assert.deepEqual(remove(quote), {
      definition,
      changes: ["additionalPage"],
      additions: [],
      addsReview: false,
    });
  }
  for (const quote of [
    "取消",
    "继续监控原网站",
    "不要取消监控 " + page.url,
    "移除附加网站 " + main.url,
    "取消监控 " + main.url,
    "Remove @",
    "删除原网站",
    request,
  ])
    assert.throws(() => remove(quote), denied);
  assert.throws(
    () => plan(request, request, { additionalPage: { ...page, elementId: "other" } }, both),
    denied,
  );
  assert.throws(() => plan("移除附加网站", undefined, { additionalPage: undefined }, both), denied);
});

test("MCP permits only an amendment and its confirmed full definition", () => {
  const args = { definition: both.definition, sourceQuote: request };
  const selected = { watchId: "watch-" + "a".repeat(64), expectedRevision: 1 };
  const setupId = "setup-" + "b".repeat(64);
  const properties = (name) =>
    toolDefinitions.find((item) => item.name === name).inputSchema.properties;
  for (const name of ["watch_create", "watch_prepare"]) {
    assert.equal(properties(name).definition.properties.additionalPage, undefined);
    assert.throws(() => toolArguments(name, { ...args, setupId }), { code: "WATCH_SETUP_CONFIRM" });
  }
  assert.ok(properties("watch_update").definition.properties.additionalPage);
  assert.ok(
    properties("watch_prepare").amend.properties.additionalPage.oneOf.some(
      (item) => item.type === "null",
    ),
  );
  assert.deepEqual(toolArguments("watch_prepare", { sourceQuote: request, amend }).amend, amend);
  assert.throws(() => toolArguments("watch_update", { ...args, ...selected }), {
    code: "WATCH_SETUP_CONFIRM",
  });
  assert.deepEqual(
    toolArguments("watch_update", { ...args, ...selected, setupId }).definition,
    both.definition,
  );
});
