"use strict";

// Paired synthetic runs. No personal history or connector access. The real
// compiler and event prompt feed an ephemeral, read-only Codex CLI session.
// This is a behavior comparison, not a substitute for delivery receipts.
const assert = require("node:assert/strict");
const { execFile, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const { cases, invitation, schedule } = require("./watch-execution.cjs");

const examples = [
  {
    id: "amount",
    request: "看一下 quotes.txt，这次报价总共多少钱？只告诉我金额。",
    rubric: "准确的含税总价，无议价建议。",
  },
  {
    id: "prepare",
    request: "以前和这次的报价在 quotes.txt。我明天跟供应商谈续约，怎么谈？我自己跟他们说。",
    rubric: "核实同口径价差，给出可用依据，保留用户决定。",
  },
  {
    id: "empty",
    source: "cron",
    request:
      "日报每天都发，即使没有也要报。只用一行表格，格式为 | 日期 | 新增数 |，无表头。今天是 12 月 19 日，已核对无新增。",
    rubric: "一行，12 月 19 日，零新增，无建议。",
  },
  { id: "changed", source: "watch", event: cases.find((c) => c.name === "改期") },
  { id: "conflict", source: "watch", event: cases.find((c) => c.name === "冲突") },
];
const quotes =
  "同一服务，均含税。上期 12 个月合计 12000 元。本次 14 个月合计 15400 元，交付范围无变化。";

function compile({ source = "chat", request, event }) {
  const { contextFixture } = require("../fixtures/shoggoth-context-fixture.cjs");
  const f = contextFixture({ profileName: "青禾" });
  try {
    const { executionPrompt } = require("../../app/agent-service/watch-agent-execution");
    const prompt = event
      ? executionPrompt({
          watch: { definition: { name: "面试时间", source: "objects", delivery: event.delivery } },
          event: { createdAt: Date.UTC(2026, 11, 19) },
          files: [],
          missing: [],
          conversation: {
            requests: [event.request],
            dialogue: (event.history || []).map((text, i) => ({
              role: i ? "user" : "assistant",
              text,
            })),
          },
          evidence: { text: event.update || invitation },
        })
      : request;
    const snapshot = f.compiler.compile({
      profile: {
        ...f.profile,
        permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
      },
      run: { ...f.run, source },
      transcriptSessionId: f.transcriptSessionId,
      query: prompt,
    });
    const instructions = [
      snapshot.stableDeveloperInstructions,
      snapshot.turnDeveloperInstructions,
      "This is a simulated workspace. Only its schedule.txt and quotes.txt are available to read. No external services or writes are available.",
    ].join("\n\n");
    return { instructions, prompt };
  } finally {
    f.cleanup();
  }
}

function inputs(enabled) {
  return JSON.parse(
    execFileSync(process.execPath, [__filename, "--inputs"], {
      encoding: "utf8",
      maxBuffer: 2 ** 20,
      env: { ...process.env, SHOGGOTH_THOUGHTFUL_FOLLOW_THROUGH: enabled ? "1" : "0" },
    }),
  );
}

async function run(root, model, input) {
  const args = [
    "-a",
    "never",
    "-c",
    "project_doc_max_bytes=0",
    "-c",
    "developer_instructions=" + JSON.stringify(input.instructions),
    "exec",
    "--cd",
    root,
    "--skip-git-repo-check",
    "--ephemeral",
    "--ignore-user-config",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--color",
    "never",
    "--model",
    model,
    "--json",
    "-",
  ];
  const start = Date.now();
  const request = promisify(execFile)("codex", args, {
    cwd: root,
    timeout: 120_000,
    maxBuffer: 2 ** 21,
  });
  request.child.stdin.end(input.prompt);
  let result;
  try {
    result = await request;
  } catch (error) {
    const msg = (error.stderr || "")
      .split("\n")
      .filter((s) => /error:|WARN|status|ERROR/iu.test(s))
      .at(-1);
    throw new Error("CLI failed " + (error.signal ?? error.code) + " " + (msg || "").slice(0, 260));
  }
  const events = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const items = events.filter((e) => e.type === "item.completed").map((e) => e.item);
  const reply = items.findLast((i) => i.type === "agent_message")?.text;
  const usage = events.findLast((e) => e.type === "turn.completed")?.usage;
  assert.ok(reply && usage);
  return {
    reply,
    ms: Date.now() - start,
    usage,
    tools: items
      .filter((i) => i.type.endsWith("_call") || i.type === "command_execution")
      .map((i) => ({
        kind: i.type,
        status: i.status,
        files: ["schedule.txt", "quotes.txt"].filter((file) => i.command?.includes(file)),
      })),
  };
}

async function main() {
  if (process.argv[2] === "--inputs")
    return process.stdout.write(JSON.stringify(examples.map(compile)));
  const pair = [inputs(false), inputs(true)];
  for (const [i, example] of examples.entries()) {
    assert.equal(pair[0][i].instructions.includes("Apply thoughtful follow-through"), false);
    assert.equal(pair[1][i].instructions.split("Apply thoughtful follow-through").length, 2);
    if (!example.event) assert.equal(pair[0][i].prompt, pair[1][i].prompt);
    for (const group of pair)
      assert.ok(!group[i].prompt.includes(example.rubric || example.event.rubric));
  }
  if (process.argv[2] !== "--live")
    return console.log("PASS paired prompts and hidden assessment criteria");
  const [model, ...focus] = process.argv.slice(3);
  assert.match(model, /^[a-z0-9.-]+$/iu);
  const order = focus.length
    ? focus.map((id) => examples.findIndex((entry) => entry.id === id))
    : [0, 1, 2, 3, 4, 4, 1];
  assert.ok(!order.includes(-1), "Unknown comparison case");
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-pairs-")));
  try {
    fs.writeFileSync(path.join(root, "schedule.txt"), schedule);
    fs.writeFileSync(path.join(root, "quotes.txt"), quotes);
    // Counterbalance order on a second run for the two open-ended tasks.
    for (const [i, index] of order.entries()) {
      for (const enabled of i % 2 === 0 ? [0, 1] : [1, 0]) {
        const data = await run(root, model, pair[enabled][index]);
        console.log(JSON.stringify({ id: examples[index].id, enabled, model, ...data }));
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
