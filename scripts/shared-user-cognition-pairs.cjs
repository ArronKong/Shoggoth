"use strict";
// F1: the observer checks actual selected evidence, never grades the model's
// answer on its behalf. The optional blind export contains fictional data only.
const test = require("node:test"),
  assert = require("node:assert/strict");
const { Worker } = require("node:worker_threads");
const { once } = require("node:events");
const crypto = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
const {
  constraints,
  eligibleText,
  reconcile,
  select,
  evidenceLine,
  facetsFor,
} = require("../app/agent-service/shoggoth-memory/profile-evidence.cjs");
const { workspaceMemoryRef } = require("../app/agent-service/memory-workspace");
const { estimateContextTokens } = require("../app/agent-service/conversation-context-budget");
const { lexicalTerms } = require("../app/agent-service/memory-content");
const { people, pairSet } = require("./fixtures/user-cognition-cases.cjs");
const { natureLabel } = require("../app/agent-service/shoggoth-memory/profile-guidance.cjs");

test("a facet can rank a relevant fact but a generic decision or planning question cannot select a profile", () => {
  const rows = [];
  function add(content, facet) {
    const r = makeRecord(content, 0, "demo");
    r.id = r.entryId = String(rows.length);
    r.labels = facetsFor([{ facet, span: [0, content.length] }], content);
    assert.equal(r.labels[0]?.facet, facet);
    rows.push(r);
    return r;
  }
  const article = add("对于署名稿，我在意速度，也在意可信度。", "07");
  const belief = add("我相信书馆每周二都免费。", "06");
  const hometown = add("我重视家乡的自然环境。", "07");
  add("我认为秋天更适合穿长袖。", "06");
  const family = add("我希望晚饭后陪家人，减少长期会议。", "09");
  const drawing = add("我希望将来学油画。", "09");
  const ink = add("我希望将来学国画。", "09");
  for (let i = 0; i < 300; i++) add("我希望长期学习第" + i + "类植物的培育方法。", "09");
  reconcile(rows);
  const terms = new Map(rows.map((r) => [r.id, lexicalTerms(r.content)]));
  const pick = (query, extra = {}) =>
    select(rows, query, "2026-12-17", { visible: () => true, terms, ...extra });
  assert.deepEqual(pick("署名稿抢发与核实怎么取舍？"), [article]);
  assert.deepEqual(pick("帮我计划一下明天怎么排查打印机故障。"), []);
  assert.deepEqual(pick("怎么选择长期学习计划？"), []);
  assert.deepEqual(pick("拟定每周晚饭后例会，怎么安排？"), [family]);
  assert.deepEqual(pick("书馆周二免费吗？"), [belief]);
  assert.deepEqual(pick("帮我规划油画练习。"), [drawing]);
  assert.deepEqual(new Set(pick("我想学画画，怎么安排？")), new Set([drawing, ink]));
  assert.deepEqual(new Set(pick("你觉得我重视什么？")), new Set([article, hometown]));
  assert.deepEqual(pick("我重视什么？", { public: true }), []);
  assert.deepEqual(pick("我重视什么？", { visible: (r) => r !== article }), [hometown]);
  assert.deepEqual(pick("Why is planning so important?"), []);
  assert.deepEqual(pick("这次不要用我的偏好，帮我写署名稿。"), []);
  assert.match(evidenceLine(article), /价值观与动机/u);
  assert.doesNotMatch(evidenceLine(article), /判断标准|优先/u);
  assert.match(evidenceLine(belief), /个人看法/u);
  assert.match(evidenceLine(family), /长期愿景/u);
});

test("nature labels are limited to validated spans and share the selection budget with the source", () => {
  const one = "我认为海报应该用浅色。",
    two = "我希望今后学习海报排版。";
  const record = makeRecord(one + two, 0, "demo");
  record.labels = facetsFor(
    [
      { facet: "06", span: [0, one.length] },
      { facet: "09", span: [one.length, one.length + two.length] },
    ],
    record.content,
  );
  assert.ok(natureLabel(record).includes("个人看法，未经核实@0.." + one.length));
  assert.ok(natureLabel(record).includes("长期愿景@" + one.length + ".." + record.content.length));
  assert.ok(evidenceLine(record).endsWith(record.content));
  assert.equal(
    natureLabel({
      ...record,
      labels: [
        { facet: "fake", span: [0, 1] },
        { facet: "08", span: [-1, 8888] },
      ],
    }),
    "",
  );
  const original = makeRecord(one, 0, "demo");
  assert.ok(evidenceLine(original).includes("from 2026-12-01"));
  assert.equal(natureLabel(original), "");
  const rows = Array.from({ length: 7 }, (_, i) => {
    const r = makeRecord("我重视海报第" + i + "稿的" + "清晰度".repeat(55) + "。", i, "demo");
    r.labels = facetsFor([{ facet: "07", span: [0, r.content.length] }], r.content);
    return r;
  });
  reconcile(rows);
  const selected = select(rows, "设计海报", "2026-12-17", { visible: () => true });
  assert.ok(selected.length > 0 && selected.length <= 4);
  assert.ok(
    selected.reduce((sum, r) => sum + estimateContextTokens(evidenceLine(r) + "\n"), 0) <= 600,
  );
});
test("direct dimension questions stay within the requested kind and scope", () => {
  const texts = [
    "我是摄影师。",
    "我负责团队校对。",
    "我会写程序。",
    "我喜欢蓝色海报。",
    "我改稿先看对照。",
    "我相信长期积累。",
    "我很在意信誉。",
    "我规定自己每周写三篇。",
    "我想多练习写作。",
    "我曾在北京读书。",
  ];
  const questions = [
    "我是谁？",
    "我负责什么？",
    "我擅长什么？",
    "我喜欢什么？",
    "我的协作方式是什么？",
    "我相信什么？",
    "我在意什么？",
    "我的判断标准有哪些？",
    "我的长期目标是什么？",
    "我的个人经历有哪些？",
  ];
  const rows = texts.map((text, i) => {
    const r = makeRecord(text, i % 4, "example");
    r.id = r.entryId = String(i);
    r.labels = facetsFor([{ facet: String(i + 1).padStart(2, "0"), span: "all" }], text);
    return r;
  });
  reconcile(rows);
  const pick = (q, visible) => select(rows, q, "2026-12-17", { visible });
  for (const [i, q] of questions.entries()) {
    assert.deepEqual(
      pick(q, () => true).map((r) => r.id),
      [String(i)],
      q,
    );
    assert.deepEqual(
      pick(q, (r) => r !== rows[i]),
      [],
    );
  }
  assert.equal(natureLabel(rows[8]), "个人愿望");
  assert.deepEqual(
    pick("帮我规划长期学习计划。", () => true),
    [],
  );
});

function makeRecord(content, i, name) {
  const date = "2026-12-0" + (i + 1);
  const time = constraints(content, date, Date.parse(date + "T04:00:00Z"));
  return {
    id: String(i),
    entryId: String(i),
    status: "active",
    content,
    labels: [],
    time,
    workspaceRef: time.partition ? workspaceMemoryRef("/synthetic/" + name) : null,
  };
}
function evaluate(sample, person) {
  const records = sample.facts.map((text, index) => makeRecord(text, index, person[0]));
  for (const r of records)
    if (!eligibleText(r.content) || r.id === String(sample.removed)) r.status = "deleted";
  reconcile(records);
  const visible = (r) =>
    !sample.unavailable &&
    (!r.workspaceRef || workspaceMemoryRef("/synthetic/" + sample.workspace) === r.workspaceRef);
  const current = select(records, sample.q, "2026-12-17", { visible });
  const baseline = records.filter((r) => r.status === "active" && visible(r));
  return { current, baseline };
}
function blind(dir, samples) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const key = [],
    prompts = [];
  for (const { split, pair, side, sample, result } of samples)
    for (const version of ["baseline", "current"]) {
      const id = crypto.randomUUID();
      key.push({
        id,
        split,
        pair,
        side,
        version,
        rubric: sample.rubric,
        topic: (pair % 15) + 1,
        required: sample.expected.length,
        correction: pair % 15 === 7,
        resumed: Boolean(sample.resumed),
      });
      prompts.push({
        id,
        question: sample.q,
        history: sample.retained || "",
        context: result[version].map((r) => (version === "current" ? evidenceLine(r) : r.content)),
      });
    }
  for (const data of [prompts, key])
    for (let i = data.length - 1; i > 0; i--) {
      const j = crypto.randomInt(i + 1);
      [data[i], data[j]] = [data[j], data[i]];
    }
  for (const [name, data] of [
    ["questions", prompts],
    ["scoring-key", key],
  ])
    fs.writeFileSync(
      path.join(dir, name + ".jsonl"),
      data.map((x) => JSON.stringify(x)).join("\n") + "\n",
      { flag: "wx", mode: 0o600 },
    );
}
test("F1 eligibility and selection: 15 classes × 8 personas × two conditions (not a response score)", (t) => {
  const samples = [],
    failures = [];
  for (const [n, person] of people.entries())
    for (const [topic, pair] of pairSet(person, n).entries()) {
      for (const [side, sample] of pair.entries()) {
        const result = evaluate(sample, person);
        const actual = result.current.map((r) => Number(r.id)).sort();
        if (String(actual) !== String(sample.expected))
          failures.push([n, topic + 1, side, actual, sample.expected]);
        samples.push({
          split: n < 4 ? "tune" : "heldout",
          pair: n * 15 + topic,
          side,
          sample,
          result,
        });
      }
    }
  assert.equal(samples.length, 240);
  assert.equal(failures.length, 0, JSON.stringify(failures.slice(0, 12)));
  for (const split of ["tune", "heldout"]) {
    const rows = samples.filter((x) => x.split === split);
    const required = rows.reduce((s, x) => s + x.sample.expected.length, 0);
    const irrelevant = rows.filter((x) => !x.sample.expected.length);
    const cost = (key) =>
      rows.reduce(
        (s, x) =>
          s +
          x.result[key].reduce(
            (z, r) => z + estimateContextTokens(key === "current" ? evidenceLine(r) : r.content),
            0,
          ),
        0,
      );
    t.diagnostic(
      JSON.stringify({
        split,
        cases: rows.length,
        required,
        noPersonalEvidence: irrelevant.length,
        baselineWithUnneededEvidence: irrelevant.filter((x) => x.result.baseline.length).length,
        selectedWithUnneededEvidence: irrelevant.filter((x) => x.result.current.length).length,
        baselineTextEstimate: cost("baseline"),
        selectedWithTimeEstimate: cost("current"),
      }),
    );
  }
  if (process.env.SHOGGOTH_MEMORY_BLIND_DIR) blind(process.env.SHOGGOTH_MEMORY_BLIND_DIR, samples);
});
test("cold build, hot selection, and concurrent index replacement use complete immutable generations", async (t) => {
  for (const count of [100, 1000, 10000]) {
    const start = performance.now(),
      rows = [];
    for (let i = 0; i < count; i++)
      rows.push(
        makeRecord(
          i % 4 ? "我喜欢第" + i + "组产品插图。" : "我喜欢第" + i + "组海报。",
          0,
          "demo",
        ),
      );
    rows.forEach((r, index) => {
      const id = String(index);
      r.id = id;
      r.entryId = id;
    });
    reconcile(rows);
    const keywords = (items) => new Map(items.map((r) => [r.id, lexicalTerms(r.content)]));
    let terms = keywords(rows);
    const cold = performance.now() - start;
    const elapsed = [];
    const query = () => {
      const began = performance.now();
      const output = select(rows, "产品插图配色怎么做？", "2026-12-17", {
        terms,
        visible: () => true,
      });
      elapsed.push(performance.now() - began);
      assert.equal(output.length, 4);
      assert.ok(output.every((r) => r.content.includes("产品插图")));
      return output.map((r) => r.id);
    };
    const first = query();
    for (let i = 0; i < 40; i++) {
      if (i === 19) {
        const worker = new Worker(
          path.join(__dirname, "fixtures", "user-cognition-index-worker.cjs"),
          { workerData: rows.map((r) => [r.id, r.content]) },
        );
        const result = once(worker, "message");
        try {
          await once(worker, "online");
          worker.postMessage("build");
          assert.deepEqual(query(), first);
          const [replacement] = await result;
          assert.equal(replacement.size, rows.length);
          terms = replacement;
        } finally {
          await worker.terminate();
        }
      }
      assert.deepEqual(query(), first);
    }
    elapsed.sort((a, b) => a - b);
    t.diagnostic(
      JSON.stringify({
        count,
        coldMs: +cold.toFixed(2),
        warmSamples: elapsed.length,
        p95Ms: +elapsed[Math.ceil(elapsed.length * 0.95) - 1].toFixed(2),
      }),
    );
  }
});
