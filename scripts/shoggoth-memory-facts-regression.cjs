"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict");
const { A, DAY, fixture } = require("./fixtures/memory-repair-fixture.cjs");
const {
  calendarQuery,
  civilDay,
  grade,
  factWindow,
  rankCalendar,
  iso,
} = require("../app/agent-service/shoggoth-memory/recall-calendar.cjs");
const {
  graphRows,
  windowOf,
  relations,
} = require("../app/agent-service/shoggoth-memory/fact-index.cjs");
const { workspaceMemoryRefs } = require("../app/agent-service/memory-workspace");
const { runtimeProbe } = require("./fixtures/memory-runtime-probe.cjs");
const fixed = "2026-12-15",
  day = civilDay(fixed);
const note = (date, snippet) => ({ path: `memory/${date}.md`, snippet });
const plan = (q) => calendarQuery(q, fixed);
const select = (q, rows) =>
  rankCalendar(
    rows.filter((row) => grade(plan(q), windowOf(row)) > 0),
    plan(q),
    windowOf,
  );
const dates = [
  "2026-12-14",
  "2026-12-13",
  "2026-12-07",
  "2026-12-08",
  "2026-12-09",
  "2026-12-10",
  "2026-12-11",
  "2026-12-12",
  "2026-12-15",
  "2026-12-16",
];
const relative = [
  "昨天",
  "前天",
  "上周一",
  "上周二",
  "上星期三",
  "上周四",
  "上周五",
  "上周六",
  "今天",
  "明天",
];
const records = dates.map((date, i) => note(date, `第${i}个方案`));
test("v1 calendar holdouts • 6 x 10 • date, relative, current, comparison, exception, unknown", () => {
  for (let i = 0; i < 10; i++) {
    const date = dates[i],
      old = note(date, `项目${i}使用旧值`);
    assert.equal(select(`${date}采用哪一版？`, records)[0], records[i]);
    assert.equal(select(`${relative[i]}的安排`, records)[0], records[i]);
    const actual = note("2026-12-13", `项目${i}采用蓝色`);
    const future = note("2026-12-14", `${iso(day + i + 1)}起采用红色`);
    assert.equal(select(`目前项目${i}的颜色`, [future, actual])[0], actual);
    const pair = select(`对比${date}与2026-11-28`, [
      old,
      ...records.filter((r) => r.path !== old.path),
      note("2026-11-28", "初稿"),
    ]);
    assert.deepEqual(new Set(pair.map((r) => r.snippet)), new Set([old.snippet, "初稿"]));
    const temp = note(fixed, `仅限${iso(day - i)}临时使用绿色`);
    assert.equal(select("现在用什么", [temp, actual])[0], i ? actual : temp);
    assert.deepEqual(select(`2025年11月${i + 1}日的决定`, records), []);
  }
  for (const q of ["提醒我明天开会", "他说「昨天」", "刚才那个", "明天提醒我"])
    assert.equal(plan(q), null);
  assert.equal(iso(calendarQuery("昨天", "2027-01-01").spans[0].start), "2026-12-31");
  assert.equal(iso(calendarQuery("昨天", "2026-03-09").spans[0].start), "2026-03-08");
  assert.equal(factWindow("下周二评审", civilDay("2026-12-11")).start, day);
  const limited = note("2026-12-09", "12月10日到12月12日使用绿色");
  assert.deepEqual(select("12月11日用什么", [limited]), [limited]);
  assert.deepEqual(select("现在用什么", [limited]), []);
});
test("v1 relation holdouts • 5 x 6 • explicit aliases, paths, ambiguity, handover, missing links", () => {
  for (const project of ["Shoggoth", "旅行笔记", "星空", "蓝鲸", "书架", "彩虹"]) {
    const part = note(dates[2], `灵感便签是 ${project} 的功能。`);
    const alias = note(dates[3], `${project} 又叫闪记`);
    const before = note(dates[3], "小王负责灵感便签设计");
    const after = note(dates[0], "小陈接手灵感便签设计");
    const activity = note(dates[0], "小王在改快捷输入");
    const question = `${project} 做便签设计的人最近在做什么`;
    assert.deepEqual(graphRows([alias, part], "闪记有哪些功能？"), [alias, part]);
    assert.deepEqual(graphRows([activity, part, before], question, plan(question)), [
      part,
      before,
      activity,
    ]);
    const second = note(dates[3], "小林负责灵感便签设计");
    assert.deepEqual(graphRows([part, before, second, activity], question, plan(question)), [
      part,
      before,
      second,
    ]);
    assert.deepEqual(graphRows([after, before], "灵感便签现在谁负责", plan("现在")), [after]);
    assert.deepEqual(graphRows([before, after], "灵感便签谁负责"), [after]);
    const ambiguous = note(dates[3], "其他产品又叫闪记");
    assert.deepEqual(graphRows([part, alias, ambiguous], "闪记是什么？"), [alias, ambiguous]);
    assert.deepEqual(graphRows([after, before], "灵感便签上周二谁负责", plan("上周二")), [before]);
    assert.deepEqual(graphRows([part, activity], question, plan(question)), [part]);
  }
  assert.deepEqual(relations("小王和小陈一起开会。小王可能负责设计。"), []);
});
test("new index can reach beyond 24 hits, ignore other workspaces, rebuild and withdraw", {
  timeout: 90000,
}, async (t) => {
  const f = await fixture(t, {
    startMs: Date.parse("2026-11-15T09:00:00+08:00"),
    timezone: "Asia/Shanghai",
  });
  const write = (content, workspace = f.workspace) =>
    f.owner.propose({
      profileId: A,
      workspace,
      scope: "workspace",
      type: "semantic",
      content,
      classification: "explicit",
      sourceRefs: ["user-edit:relations", ...workspaceMemoryRefs(workspace, "workspace")],
    });
  const search = async (q) => {
    const input = f.turn(q);
    const results = (await f.search(q, input, { maxResults: 3, minScore: 0, record: false }))
      .results;
    await f.finish(input);
    return results.map((r) => r.snippet);
  };
  for (let i = 0; i < 27; ++i) {
    await f.dailyNote(`- 灵感便签默认使用模型 序号${i}。`);
    f.advance(DAY);
  }
  assert.match((await search("2026-11-15 灵感便签默认用什么模型？"))[0], /序号0。/u);
  await write("灵感便签是 Shoggoth 的功能。");
  const bridge = await write("小王负责灵感便签设计。");
  await write("小王在改快捷输入。");
  await write("小王在改另一个项目的隐私页面。", f.workspace + "-other");
  const q = "Shoggoth 做便签设计的人最近在做什么？";
  const rows = await search(q);
  for (const phrase of ["Shoggoth", "小王负责", "快捷输入"])
    assert.ok(rows.join("").includes(phrase), JSON.stringify(rows));
  assert.doesNotMatch(rows.join(""), /隐私页面/u);
  const db = f.owner.host(A).database.db;
  assert.ok(db.prepare("SELECT COUNT(*) n FROM memory_fact_edges").get().n > 0);
  db.exec("DROP TABLE memory_fact_lookup; DROP TABLE memory_fact_edges");
  assert.match((await search(q)).join(""), /快捷输入/u);
  await f.owner.delete({
    profileId: A,
    id: bridge.id,
    reason: "forgotten",
    operationId: require("node:crypto").randomUUID(),
  });
  assert.doesNotMatch((await search(q)).join(""), /小王负责|隐私页面/u);
});

test("all three separately sourced links reach the same native request", {
  timeout: 60000,
}, async (t) => {
  const { runtimePool, send } = runtimeProbe();
  const f = await fixture(t, { runtimePool, timezone: "Asia/Shanghai" });
  for (const text of [
    "灵感便签是 Shoggoth 的功能。",
    "小王负责灵感便签设计。",
    "小王在改快捷输入。",
  ]) {
    await f.dailyNote("- " + text);
    f.advance(DAY);
  }
  const before = f.modelCalls();
  const { context } = await send(f, "Shoggoth 做便签设计的人最近在做什么？");
  const text = context.match(/<active_memory_plugin>[\s\S]*?<\/active_memory_plugin>/u)?.[0];
  assert.ok(text);
  for (const fact of ["Shoggoth", "小王负责", "快捷输入"]) assert.ok(text.includes(fact), text);
  assert.equal(f.modelCalls(), before);
});
