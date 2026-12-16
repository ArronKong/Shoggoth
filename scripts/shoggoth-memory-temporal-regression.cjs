"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { A, DAY, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const { runtimeProbe } = require("./fixtures/memory-runtime-probe.cjs");
const timezone = "Asia/Shanghai",
  startMs = Date.parse("2026-12-08T09:00:00+08:00");
const queries = [
  ["2026-12-08", "A"],
  ["上周二", "A"],
  ["现在", "E"],
];
const answers = (text) =>
  [...text.matchAll(/灵感便签默认使用模型 ([A-E])/gu)].map((m) => m[1]).join("");
for (const [provider, sharing, dates] of [
  ["shoggoth-e5", true, false],
  ["shoggoth-e5", true, true],
  ["none", true, false],
  ["none", false, true],
])
  test(`date recall into runtime · ${provider} · shared=${sharing} · inline=${dates}`, {
    timeout: 150000,
  }, async (t) => {
    const { send, runtimePool } = runtimeProbe();
    const f = await fixture(t, { runtimePool, startMs, timezone, memorySearch: { provider } });
    if (!sharing) await f.sharing(false);
    for (const [i, letter] of [..."ABCDE"].entries()) {
      f.advance([0, 2, 2, 1, 2][i] * DAY);
      const date = f.owner.sessionCapture.day(A, f.now()).day;
      const note = await f.dailyNote(
        `- ${dates ? date + " " : ""}灵感便签默认使用模型 ${letter}。`,
      );
      assert.equal(note.appended, true);
    }
    const results = [];
    const selected = new Map();
    const take = f.owner.takeActiveMemory.bind(f.owner);
    f.owner.takeActiveMemory = (input) => {
      const value = take(input);
      if (value?.content) selected.set(input.run.id, value.content);
      return value;
    };
    f.model = async () => ({ text: JSON.stringify({ summary: "NONE" }) });
    for (const [when, expected] of queries) {
      const question = when + (dates && when.includes("-") ? " " : "") + "灵感便签默认用什么模型？";
      const before = f.modelCalls();
      const input = f.turn(question);
      const found = await f.search(question, input, { record: false });
      await f.finish(input);
      const { context, dispatchMs, run } = await send(f, question);
      const fragment =
        context.match(/<active_memory_plugin>[\s\S]*?<\/active_memory_plugin>/u)?.[0] || "";
      const date = expected === "A" ? "08" : "15";
      if (expected === "A")
        assert.ok(context.includes("The request concerns 2026-12-08 in local time."));
      assert.equal(
        context.includes("Include the topic and this exact date in the first memory_search query."),
        expected === "A",
      );
      results.push({
        when,
        expected,
        candidates: answers(found.results.map((r) => r.snippet).join("\n")),
        selected: answers(selected.get(run.id) || ""),
        delivered: answers(fragment),
        otherContext: answers(context.replace(fragment, "")),
        liveAnswer: null,
        cited: fragment.includes(`memory/2026-12-${date}.md#L`),
        calls: f.modelCalls() - before,
        dispatchMs: Math.round(dispatchMs),
      });
    }
    const coverage = f.owner.host(A).searchIndex.vectorCoverage();
    console.log(
      JSON.stringify({ version: 1, timezone, provider, sharing, dates, coverage, results }),
    );
    if (provider !== "none") assert.equal(coverage.pending, 0);
    for (const row of results) {
      assert.equal(row.candidates[0], row.expected);
      assert.equal(row.selected[0], row.expected);
      assert.equal(row.selected, row.delivered);
      assert.equal(row.delivered[0], row.expected);
      assert.equal(row.cited, true);
      assert.equal(row.calls, 0);
    }
  });

test("an authorized older date outranks the requester's wrong day without copying borrowed facts", async (t) => {
  const f = await fixture(t, { startMs: startMs + 7 * DAY, timezone });
  await f.dailyNote("- 灵感便签默认使用模型 E。");
  await f.saveForeign("2026-12-08 灵感便签默认使用模型 A。");
  const query = "上周二灵感便签默认用什么模型？";
  const search = async () => {
    const input = f.turn(query);
    const result = await f.search(query, input, { limit: 1, minScore: 0, record: false });
    await f.finish(input);
    return result.results[0];
  };
  const hit = await search();
  assert.equal(hit?.borrowed, true);
  assert.equal(hit.persistPolicy, "reference_only");
  assert.equal(answers(hit.snippet), "A");
  assert.equal(
    f.owner
      .host(A)
      .database.db.prepare(
        "SELECT count(*) n FROM memory_index_chunks WHERE text LIKE '%模型 A。%'",
      )
      .get().n,
    0,
  );
  await f.sharing(false);
  assert.doesNotMatch((await search())?.snippet || "", /模型 [AE]。/u);
});
test("new turn inherits the subject only, changes civil day at midnight and does not invent missing dates", {
  timeout: 90000,
}, async (t) => {
  const { runtimePool, send } = runtimeProbe();
  const f = await fixture(t, { runtimePool, startMs, timezone });
  await f.dailyNote("- 灵感便签默认使用模型 A。");
  f.advance(7 * DAY);
  await f.dailyNote("- 灵感便签默认使用模型 E。");
  f.model = async () => ({ text: '{"summary":"NONE"}' });
  const content = (request) =>
    request.context.match(/<active_memory_plugin>[\s\S]*?<\/active_memory_plugin>/u)?.[0] || "";
  const first = await send(f, "上周二灵感便签默认用什么模型？");
  assert.equal(answers(content(first)), "A");
  const follow = await send(f, "那现在呢？", first.session);
  assert.equal(answers(content(follow))[0], "E", content(follow));
  f.advance(16 * 3600 * 1000);
  assert.equal(f.owner.sessionCapture.day(A, f.now()).day, "2026-12-16");
  const yesterday = await send(f, "昨天灵感便签默认用什么模型？");
  assert.equal(answers(content(yesterday)), "E");
  const before = f.modelCalls();
  const miss = await send(f, "2026-12-04 灵感便签默认使用什么模型？");
  assert.equal(answers(content(miss)), "");
  assert.equal(f.modelCalls() - before, 1);
});
