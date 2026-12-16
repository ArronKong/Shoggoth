#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { createRequire } from "node:module";
const require = createRequire(new URL("../app/manage-ui/package.json", import.meta.url));
const ts = require("typescript");
const exports = {};
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(new URL("../app/manage-ui/src/lib/turnTimeline.ts", import.meta.url), "utf8"),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    },
  ).outputText,
  { exports },
);
const preambles = {};
vm.runInNewContext(
  ts.transpileModule(
    fs.readFileSync(
      new URL("../app/manage-ui/src/lib/openclawPreambles.ts", import.meta.url),
      "utf8",
    ),
    {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    },
  ).outputText,
  { exports: preambles },
);
const cards = {};
for (const file of ["chatBackgroundCards", "chatUiContent"]) {
  vm.runInNewContext(
    ts.transpileModule(
      fs.readFileSync(new URL(`../app/manage-ui/src/lib/${file}.ts`, import.meta.url), "utf8"),
      {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
      },
    ).outputText,
    { exports: cards, TextEncoder, TextDecoder },
  );
}
const source = fs.readFileSync(
  new URL("../app/manage-ui/src/pages/ChatPage.tsx", import.meta.url),
  "utf8",
);
const ast = ts.createSourceFile(
  "ChatPage.tsx",
  source,
  ts.ScriptTarget.Latest,
  true,
  ts.ScriptKind.TSX,
);
const functions = new Set([
  "absorbTurnTimelines",
  "normalize",
  "contentToText",
  "isToolResultBlock",
  "toolResultBlockText",
  "toolResultBlockDuration",
  "toolResultBlockArgs",
  "planEntriesFromBlock",
  "groupMessages",
  "isContextMaintenanceNotice",
  "activityOwnerOf",
  "knownInputEstimate",
  "latestPageRevisions",
  "indexChatAnnotations",
  "isErrorTurn",
  "msgText",
  "projectInputReports",
  "inputReports",
  "publishedHtmlAttachment",
  "formatToolOutput",
]);
const constants = new Set(["TURN_GAP_MS", "STREAM_ERROR_FALLBACK_TEXT"]);
const helpers = ast.statements.filter(
  (node) =>
    (ts.isFunctionDeclaration(node) && functions.has(node.name?.text)) ||
    (ts.isVariableStatement(node) &&
      node.declarationList.declarations.some((d) => constants.has(d.name.getText(ast)))),
);
assert.equal(helpers.length, functions.size + constants.size);
// Media, cards and approval payloads are absent from these transcript fixtures.
// Exercise the actual history normalizer and folding code, including run identity.
const context = {
  ...preambles,
  ...cards,
  parseChatAnnotations: () => null,
  turnElapsedMs: exports.turnElapsedMs,
  stepsFromParts: exports.stepsFromParts,
  activityOnlyProgress: exports.activityOnlyProgress,
  mergeObservedTurnSteps: exports.mergeNativeTurnSteps,
  withoutPlanSteps: (steps) => steps.filter((s) => s.kind !== "plan"),
  normalizeOpenClawMediaFacts: () => [],
  nativeChatMedia: () => ({ attachments: [], images: [], files: [] }),
  interruptedApprovalEntry: () => null,
  validPluginAppCallId: exports.validPluginAppCallId,
};
vm.runInNewContext(
  ts.transpileModule(helpers.map((node) => node.getText(ast)).join("\n"), {
    compilerOptions: { target: ts.ScriptTarget.ES2022 },
  }).outputText,
  context,
);
const { absorbTurnTimelines, normalize } = context;
const timelines = (messages) =>
  absorbTurnTimelines(messages)
    .flatMap((m) => m.parts)
    .filter((p) => p.type === "timeline");
{
  const make = (ts, extra) => ({
    id: "event-" + ts,
    role: "assistant",
    nativeRunId: "parent",
    ts,
    parts: [{ type: "text", text: "body-" + ts }],
    ...extra,
  });
  const ask = make(5, { promptRequestId: "ask", promptQuestion: "How often?" });
  const report = make(10, { nativeRunId: undefined, backgroundReport: { taskId: "early" } });
  const reply = make(15, { role: "user", promptResponse: true, promptRequestId: "ask" });
  const question = {
    id: ask.id,
    role: "assistant",
    shoggoth: { runId: "parent", promptRequestId: "ask" },
    content: ask.parts,
  };
  const page = {
    role: "assistant",
    shoggoth: { runId: "parent" },
    content: [
      {
        type: "page_artifact",
        schemaVersion: 1,
        pageId: "page",
        revision: 1,
        sourceEventId: "src",
        segmentId: "seg",
        title: "Page",
        summary: "",
        width: "wide",
        lang: "en",
      },
    ],
  };
  assert.equal(
    cards.groupNativeUiHistory([page, question])[1],
    question,
    "pages never absorb the question's event ID",
  );
  const saved = [make(1), make(3), ask, report, reply, make(16), make(19)];
  const tasks = [2, 17].map((createdAt) => ({ createdAt, sourceRunId: "parent" }));
  const project = (rows) => context.groupMessages(rows, undefined, tasks).flatMap((g) => g.msgs);
  const result = project(saved);
  assert.deepEqual(
    Array.from(
      result.filter((m) => m.backgroundCards),
      (m) => m.ts,
    ),
    [1, 16],
  );
  assert.equal(result[4].promptQuote.id, ask.id);
  assert.equal(result[4].promptQuote.text, ask.promptQuestion);
  assert.equal(project([ask, reply])[1].promptQuote, undefined, "adjacent answers stay compact");
  assert.equal(
    project([ask, report, { ...reply, nativeRunId: "other" }])[2].promptQuote,
    undefined,
  );
  assert.equal(
    project([ask, report, reply, make(19)])[0].backgroundCards[0],
    tasks[0],
    "no preamble",
  );
  const selected = { selection: { eventId: "source" }, sourceRunId: "parent", createdAt: 21 };
  assert.equal(
    cards.attachBackgroundCards(
      [{ ...make(1), canonicalSourceEventId: "source" }, ...saved],
      [selected],
    )[0].backgroundCards[0],
    selected,
    "a selection stays on its exact source",
  );
  const pending = make(6, {
    pending: true,
    parts: [
      {
        type: "prompt",
        promptEntry: {
          kind: "user_input",
          version: 1,
          runId: "parent",
          requestId: "ask",
        },
      },
    ],
  });
  const published = context.inputReports(saved);
  for (const rows of [[pending], [ask, report, pending]]) {
    const projected = context.projectInputReports(rows, published);
    assert.deepEqual(
      Array.from(projected),
      [pending, report],
      "reopening keeps one live form before one report",
    );
  }
  assert.deepEqual(
    Array.from(context.projectInputReports([ask, reply], published)),
    [ask, report, reply],
    "the answer receipt preserves the intervening publication",
  );
  assert.ok(!saved.some((m) => m.promptQuote || m.backgroundCards), "history remains unmodified");
}
{
  const page = (pageId, revision) => ({
    type: "page_artifact",
    pageArtifact: { pageId, revision, title: revision === 1 ? pageId : "报告的最终标题" },
  });
  const message = (nativeRunId, ...parts) => ({ role: "assistant", nativeRunId, parts });
  const visiblePages = (messages) =>
    Array.from(
      context
        .groupMessages(messages)
        .flatMap((group) => group.msgs.flatMap((item) => item.parts))
        .flatMap((part) => (part.pageArtifact ? [part.pageArtifact] : [])),
    );
  const initial = page("report", 1);
  const revised = page("report", 2);
  const other = page("another-report", 2);
  assert.deepEqual(
    visiblePages([message("run-one", initial, revised)]),
    [revised.pageArtifact],
    "two revisions in a live snapshot display one updated card",
  );
  const messages = [
    message("run-one", initial, other),
    { role: "user", nativeRunId: "run-one", parts: [{ type: "text", text: "补充说明" }] },
    message("run-one", revised, revised, initial),
    message("run-two", initial),
  ];
  const original = JSON.stringify(messages);
  assert.deepEqual(
    visiblePages(messages),
    [other.pageArtifact, revised.pageArtifact, initial.pageArtifact],
    "history and live overlap across a steering message keep only the latest revision per Page and Run",
  );
  assert.equal(
    JSON.stringify(messages),
    original,
    "display projection preserves original messages and Page revisions",
  );
}
const turn = (run, start = 1000, delay = 180000, id = "call") => [
  {
    role: "assistant",
    nativeRunId: run,
    ts: start,
    parts: [
      {
        type: "toolCall",
        toolCallId: id,
        toolName: "run_command",
        toolArgs: { command: "python3 report.py" },
      },
    ],
  },
  {
    role: "toolResult",
    nativeRunId: run,
    ts: start + delay,
    parts: [
      {
        type: "toolResult",
        toolCallId: id,
        toolName: "run_command",
        text: "failed",
        isError: true,
        durationS: delay / 1000,
      },
    ],
  },
  {
    role: "assistant",
    nativeRunId: run,
    ts: start + delay + 1000,
    parts: [{ type: "text", text: "Final reply" }],
  },
];
const sample = turn("run-1");
const before = JSON.stringify(sample);
let folded = timelines(sample);
assert.equal(folded.length, 1, "a long tool and its result in one Run share one timeline");
assert.equal(folded[0].steps.length, 1, "a long tool result is not a second tool");
assert.equal(folded[0].steps[0].status, "error");
assert.equal(folded[0].steps[0].durationS, 180);
assert.equal(folded[0].steps[0].toolCallId, "call");
assert.equal(JSON.stringify(sample), before, "history is only projected, never rewritten");
const final = absorbTurnTimelines(sample).at(-1);
assert.equal(final.parts.at(-1).text, "Final reply", "final text survives folding");
assert.equal(
  timelines([...sample, ...turn("run-1", 600000, 120000, "later")]).length,
  1,
  "long silence inside an identified Run is not a new turn",
);
assert.equal(
  timelines([...sample, ...turn("run-2", 183000, 1000, "other")]).length,
  2,
  "different Runs separate even less than 90 seconds apart",
);
assert.equal(
  timelines(turn(undefined)).length,
  1,
  "exact tool call ownership survives a long wait without a Run ID",
);
assert.equal(
  timelines([...turn(undefined, 1000, 1000), ...turn(undefined, 200000, 1000, "old-next")]).length,
  2,
);
for (const boundary of [
  { role: "user" },
  { role: "assistant", divider: true },
  { role: "assistant", notice: "runInterrupted" },
  { role: "assistant", local: true },
  { role: "assistant", pending: true },
]) {
  assert.equal(
    timelines([...sample, { ...boundary, parts: [] }, ...turn("run-1", 183000, 1000, "after")])
      .length,
    2,
    `explicit boundary is stronger than Run identity: ${JSON.stringify(boundary)}`,
  );
}
// OpenClaw sends the authoritative run in __openclaw, including tool results and
// custom nested-tool receipts. Two waits longer than 90 seconds are still one run.
const metadata = (id, runId = "gateway-run") => ({ id, runId });
const gatewayHistory = [
  { role: "user", content: "Check the configuration.", timestamp: 1000 },
  { role: "assistant", __openclaw: metadata("intro"), content: "Checking now.", timestamp: 2000 },
  {
    role: "assistant",
    __openclaw: metadata("call-a"),
    timestamp: 3000,
    content: [
      {
        type: "toolCall",
        id: "slow-a",
        name: "openclaw",
        arguments: { description: "Inspect configuration" },
      },
    ],
  },
  {
    role: "toolResult",
    __openclaw: metadata("result-a"),
    timestamp: 332000,
    toolCallId: "slow-a",
    toolName: "openclaw",
    content: "configuration",
    isError: false,
  },
  {
    role: "assistant",
    __openclaw: metadata("call-b"),
    timestamp: 333000,
    content: [
      {
        type: "toolCall",
        id: "slow-b",
        name: "wait",
        arguments: { description: "Wait for verification" },
      },
    ],
  },
  {
    role: "toolResult",
    __openclaw: metadata("result-b"),
    timestamp: 607000,
    toolCallId: "slow-b",
    toolName: "wait",
    content: "verification failed",
    isError: true,
  },
  {
    role: "custom",
    __openclaw: metadata("nested"),
    timestamp: 608000,
    content: [
      { type: "toolCall", id: "nested-call", name: "exec", arguments: { command: "echo fixture" } },
      {
        type: "toolResult",
        toolCallId: "nested-call",
        name: "exec",
        content: "fixture",
        is_error: false,
      },
    ],
  },
  {
    role: "assistant",
    __openclaw: metadata("final"),
    timestamp: 609000,
    content: "Verification complete.",
  },
];
const originalGatewayHistory = JSON.stringify(gatewayHistory);
const normalizedGatewayHistory = gatewayHistory.map(normalize);
folded = timelines(normalizedGatewayHistory);
assert.equal(
  folded.length,
  1,
  "OpenClaw canonical run metadata keeps both long waits in one activity",
);
assert.deepEqual(
  Array.from(folded[0].steps, (step) => step.toolCallId),
  ["slow-a", "slow-b", "nested-call"],
  "results pair with their calls instead of appearing as duplicate tools",
);
assert.deepEqual(
  Array.from(folded[0].steps, (step) => step.status),
  ["ok", "error", "ok"],
);
assert.equal(folded[0].steps[0].durationS, 329);
assert.equal(folded[0].steps[1].durationS, 274);
assert.equal(
  normalizedGatewayHistory[2].nativeRunId,
  undefined,
  "external run identity does not become a native display identity",
);
assert.equal(
  absorbTurnTimelines(normalizedGatewayHistory).at(-1).parts.at(-1).text,
  "Verification complete.",
);
assert.equal(
  JSON.stringify(gatewayHistory),
  originalGatewayHistory,
  "canonical source records remain unchanged",
);
const nextGatewayTurn = gatewayHistory.slice(2).map((message, index) =>
  normalize({
    ...message,
    timestamp: 610000 + index * 1000,
    __openclaw: metadata(`next-${index}`, "other-gateway-run"),
  }),
);
assert.equal(
  timelines([...normalizedGatewayHistory, ...nextGatewayTurn]).length,
  2,
  "different external runs stay separate without a time gap",
);
for (const boundary of [
  { role: "user" },
  { role: "assistant", divider: true },
  { role: "assistant", notice: "runInterrupted" },
  { role: "assistant", local: true },
  { role: "assistant", pending: true },
]) {
  assert.equal(
    timelines([
      ...normalizedGatewayHistory,
      { ...boundary, parts: [] },
      ...normalizedGatewayHistory.slice(1),
    ]).length,
    2,
    `explicit boundary remains stronger than external run identity: ${JSON.stringify(boundary)}`,
  );
}
for (const runId of [undefined, null, "", 123, {}]) {
  const legacy = gatewayHistory.map((message) =>
    normalize({
      ...message,
      toolCallId: undefined,
      content: Array.isArray(message.content)
        ? message.content.map((part) => ({ ...part, id: undefined, toolCallId: undefined }))
        : message.content,
      __openclaw: { ...message.__openclaw, runId },
    }),
  );
  assert.equal(
    timelines(legacy).length,
    3,
    "without Run or call ownership, legacy gap boundaries remain",
  );
}

// Gateway 2026.9.9 projects Cron inputs as forwarded assistant messages and
// strips the [cron:...] envelope. Producer provenance and the boundary survive.
const projectedCronInput = {
  role: "assistant",
  timestamp: 183000,
  content: "你是定时任务后台执行器。生成《设计师日报》。This is an unattended scheduled run.",
  provenance: { kind: "internal_system", sourceTool: "cron", jobId: "fixture-cron" },
  __openclaw: { id: "cron-input", turnBoundary: true },
  senderLabel: "Forwarded from Cron: designers-daily-digest",
  senderSession: { label: "Cron: designers-daily-digest" },
};
const cronInputBefore = JSON.stringify(projectedCronInput);
const normalizedCronInput = normalize(projectedCronInput);
assert.equal(
  normalizedCronInput.role,
  "user",
  "a projected Cron input retains input semantics for hiding, previews and unread",
);
assert.equal(
  normalizedCronInput.provenance.sourceTool,
  "cron",
  "the existing visibility rule can still identify the producer",
);
assert.equal(
  timelines([...sample, normalizedCronInput, ...turn("run-1", 184000, 1000, "after-cron")]).length,
  2,
  "a hidden projected Cron input must separate runs even with a reused run identity",
);
assert.equal(
  JSON.stringify(projectedCronInput),
  cronInputBefore,
  "normalization never changes the Gateway's source message",
);
for (const output of [
  {
    ...projectedCronInput,
    __openclaw: { id: "final" },
    content: "设计师日报暂停：bird 当前无可用数据（0/10）。",
  },
  { ...projectedCronInput, provenance: undefined },
  { ...projectedCronInput, provenance: { kind: "external_user", sourceTool: "cron" } },
  { ...projectedCronInput, provenance: { kind: "internal_system", sourceTool: "exec" } },
  { ...projectedCronInput, provenance: undefined, automation: "cron" },
])
  assert.equal(
    normalize(output).role,
    "assistant",
    "assistant output requires both official Cron provenance and an input boundary to be reclassified",
  );
assert.equal(
  normalize({ ...projectedCronInput, role: "user", provenance: undefined, __openclaw: undefined })
    .role,
  "user",
  "a human follow-up with the same task words is unchanged",
);
console.log(
  "PASS projected OpenClaw Cron input: producer identity, turn boundaries, assistant output and immutable source",
);

const hermes = turn(undefined).map((message) => ({ ...message, historySource: "hermes" }));
assert.equal(timelines(hermes).length, 1, "Hermes tool latency does not split a stored turn");
assert.equal(
  timelines([...hermes, { role: "user", automation: "cron", parts: [] }, ...hermes]).length,
  2,
  "hidden scheduled inputs must still separate independent Hermes runs",
);

console.log(
  "chat-turn-timeline-unit: PASS (native, OpenClaw and Hermes long runs, exact pairing, errors, independent runs, explicit boundaries, immutable history)",
);

// A precise toolCallId remains an ownership link in older records with no Run ID.
const linkedLegacy = [
  {
    id: "legacy-call",
    role: "assistant",
    timestamp: 1000,
    content: [
      {
        type: "toolCall",
        id: "legacy-search",
        name: "web_search",
        arguments: { query: "fixture" },
      },
    ],
  },
  {
    id: "legacy-result",
    role: "toolResult",
    timestamp: 151000,
    toolCallId: "legacy-search",
    toolName: "web_search",
    content: "legacy fixture result",
  },
  { id: "legacy-answer", role: "assistant", timestamp: 152000, content: "legacy answer" },
].map((raw) => {
  const m = normalize(raw);
  return { ...m, actionId: m.id };
});
const detachedProjection = absorbTurnTimelines(
  linkedLegacy.map((m, index) => (index === 2 ? { ...m, ts: 310000 } : m)),
);
assert.equal(
  detachedProjection.filter((m) => m.role === "toolResult").length,
  0,
  "the exact tool result stays in its process even when the later answer is delayed too",
);
const linkedProjection = absorbTurnTimelines(linkedLegacy);
assert.equal(
  linkedProjection.filter((m) => m.role === "toolResult").length,
  0,
  "a delayed result with an exact call owner must not escape the process card",
);
assert.equal(timelines(linkedLegacy).length, 1);
const linkedStep = timelines(linkedLegacy)[0].steps[0];
assert.equal(linkedStep.toolCallId, "legacy-search");
assert.equal(
  linkedStep.output,
  "legacy fixture result",
  "folding retains the actual result, not just its call",
);
assert.equal(linkedStep.durationS, 150);

assert.equal(
  linkedProjection.find((m) => m.id === "legacy-answer").turnStartId,
  "legacy-call",
  "unread body locates the process of the same turn",
);
assert.equal(linkedProjection.at(-1).parts.at(-1).text, "legacy answer");
assert.equal(
  timelines([...linkedLegacy, { role: "user", parts: [] }, ...linkedLegacy]).length,
  2,
  "a user boundary is stronger than a reused tool call id",
);
const unmatched = absorbTurnTimelines([
  { ...linkedLegacy[1], parts: [{ ...linkedLegacy[1].parts[0], toolCallId: "no-owner" }] },
]);
assert.equal(
  unmatched[0].role,
  "toolResult",
  "an unknown owner must stay inspectable rather than be attached to another turn",
);
console.log("PASS linked legacy tool results and process ownership for unread navigation");

// The reported Codex + third-party Responses turn: three public reasoning items,
// two tools, two in-turn compactions, a steering input, then an intentional stop.
// Exercise the native event -> durable history -> actual ChatPage projection.
{
  const { normalizeCodexEvent } = require(
    new URL("../app/agent-service/codex-event-normalizer.js", import.meta.url).pathname,
  );
  const { transcriptHistoryItem } = require(
    new URL("../app/agent-service/chat-service-controller.js", import.meta.url).pathname,
  );
  const events = [];
  const add = (kind, content, extra = {}) =>
    events.push({
      id: `event-${events.length}`,
      seq: events.length + 1,
      runId: "stopped-native",
      kind,
      occurredAt: 1000 + events.length * 1000,
      contextExcluded: false,
      content,
      ...extra,
    });
  const thought = (index) => {
    const event = normalizeCodexEvent({
      method: "item/completed",
      params: {
        threadId: "thread",
        turnId: "turn",
        item: {
          id: `reason-${index}`,
          type: "reasoning",
          summary: [],
          content: [`Public investigation ${index}`],
        },
      },
    });
    add("status", { transcriptType: "reasoning", ...event });
  };
  const tool = (index) => {
    add("tool_call", {
      transcriptType: "tool.start",
      toolCallId: `call-${index}`,
      tool: { name: "search" },
    });
    add("tool_result", {
      transcriptType: "tool.result",
      toolCallId: `call-${index}`,
      tool: { name: "search", status: "completed", resultSummary: "found", durationMs: 1000 },
    });
  };
  const compact = (index) =>
    add(
      "status",
      {
        transcriptType: "context.native.compacted",
        runtimeSessionId: "thread",
        compactionId: `compact-${index}`,
      },
      { contextExcluded: true },
    );
  const note = (index) =>
    add("assistant", {
      transcriptType: "text",
      phase: "commentary",
      text: `Public note ${index}`,
      segmentId: `note-${index}`,
    });
  add("user", { text: "Show me examples" });
  thought(1);
  note(1);
  tool(1);
  compact(1);
  thought(2);
  note(2);
  compact(2);
  add("user", { transcriptType: "steer", text: "Links only" });
  thought(3);
  note(3);
  tool(2);
  add("status", { transcriptType: "terminal", status: "canceled", errorCode: null });
  add(
    "status",
    { transcriptType: "context.native.compacted", runtimeSessionId: "thread" },
    { runId: "separate-compact-command", contextExcluded: true },
  );
  const original = JSON.stringify(events);
  const messages = events
    .map((event) => transcriptHistoryItem(event))
    .filter(Boolean)
    .map((item) => normalize(item.payload.message));
  const projected = absorbTurnTimelines(messages);
  const cards = projected.flatMap((message) =>
    message.parts.filter((part) => part.type === "timeline"),
  );
  assert.equal(cards.length, 1, "in-run compaction and steering keep a single activity card");
  const steps = cards[0].steps;
  assert.deepEqual(
    Array.from(
      steps.filter((step) => step.kind === "thinking"),
      (step) => step.text,
    ),
    ["Public investigation 1", "Public investigation 2", "Public investigation 3"],
    "stopping and reloading must retain every public reasoning item",
  );
  assert.deepEqual(
    Array.from(
      steps.filter((step) => step.kind === "tool"),
      (step) => step.toolCallId,
    ),
    ["call-1", "call-2"],
  );
  assert.deepEqual(
    Array.from(
      steps.filter((step) => step.kind === "status"),
      (step) => [step.statusKind, step.status],
    ),
    [
      ["compacted", "ok"],
      ["compacted", "ok"],
    ],
    "both completed cycles stay in the activity count",
  );
  assert.deepEqual(
    Array.from(
      projected.filter((message) => message.notice === "contextCompacted"),
      (message) => message.nativeRunId,
    ),
    ["separate-compact-command"],
    "an independent compaction retains its notice",
  );
  assert.equal(projected.filter((message) => message.role === "user").length, 2);
  const conversation = projected.flatMap((message) =>
    message.notice
      ? []
      : message.parts.filter((part) => part.type === "text").map((part) => part.text),
  );
  assert.deepEqual(Array.from(conversation), [
    "Show me examples",
    "Public note 1",
    "Public note 2",
    "Links only",
    "Public note 3",
  ]);
  assert.equal(JSON.stringify(events), original);
  console.log(
    "PASS stopped native turn retains three public reasoning steps, two tools, compactions and steering input",
  );
}

// Older Antigravity history can retain note ids but omit tool arguments and status.
// The chat projection still bounds progress, preserves the input boundary and
// keeps every moved note reachable by its original message id.
{
  const runId = "rename-legacy";
  const notes = Array.from({ length: 53 }, (_, i) => ({
    role: "assistant",
    id: `event-${i}`,
    nativeRunId: runId,
    parts: [{ type: "text", activity: true, segmentId: `note-${i}`, text: `进度 ${i}` }],
  }));
  const raw = [
    ...notes.slice(0, 51),
    {
      role: "user",
      nativeRunId: runId,
      promptResponse: true,
      parts: [{ type: "text", text: "确认" }],
    },
    ...notes.slice(51),
    { role: "assistant", nativeRunId: runId, parts: [{ type: "text", text: "已更名" }] },
  ];
  const saved = JSON.stringify(raw);
  const projected = absorbTurnTimelines(raw);
  const messages = projected.flatMap((message) =>
    message.parts.filter((part) => part.type === "text").map((part) => part.text),
  );
  assert.deepEqual(Array.from(messages), [
    "进度 0",
    "进度 1",
    "进度 50",
    "确认",
    "进度 51",
    "已更名",
  ]);
  const detail = projected[0].parts.find((part) => part.type === "timeline").steps;
  assert.equal(detail.length, 49);
  assert.equal(detail.at(-1).text, "进度 52");
  assert.equal(projected[0].sourceEventIds.length, detail.length);
  assert.ok(projected[0].sourceEventIds.includes("event-52"));
  assert.equal(JSON.stringify(raw), saved);
  console.log(
    "PASS long rename history folds 49 notes into the activity and retains the interaction and reply",
  );
}

// Execute the actual footer/standalone selection as well as turn folding. A
// native terminal error is a system message, separate from the assistant tools.
{
  let activityMemo, standalone, footer;
  const visit = (node) => {
    if (ts.isVariableDeclaration(node)) {
      if (
        ts.isObjectBindingPattern(node.name) &&
        node.name.elements.some((element) => element.name.getText(ast) === "activityFooterGroups")
      ) {
        activityMemo = node.initializer.arguments[0];
      }
      if (node.name.getText(ast) === "standaloneActivityFor") standalone = node.initializer;
      if (node.name.getText(ast) === "footerActivityFor") footer = node.initializer;
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  assert(activityMemo && standalone && footer);
  const evaluate = (messages) => {
    context.groups = context.groupMessages(absorbTurnTimelines(messages));
    Object.assign(context, {
      activeKey: "failed-fixture",
      useCallback: (fn) => fn,
      liveTimelinesRef: { current: new Map() },
      observedRunBySessionRef: { current: new Map() },
      subagentActivity: { project: (_key, steps) => steps },
      liveStepsFor: () => [],
      visibleTimelineSteps: (steps) => steps,
    });
    vm.runInNewContext(
      ts.transpileModule(`var activityState = (${activityMemo.getText(ast)})();`, {
        compilerOptions: { target: ts.ScriptTarget.ES2022 },
      }).outputText,
      context,
    );
    Object.assign(context, context.activityState);
    vm.runInNewContext(
      ts.transpileModule(
        `var standaloneActivityFor = ${standalone.getText(ast)};
      var footerActivityFor = ${footer.getText(ast)};`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
      ).outputText,
      context,
    );
    return context;
  };
  const { transcriptHistoryItem } = require(
    new URL("../app/agent-service/chat-service-controller.js", import.meta.url).pathname,
  );
  const runId = "failed-cron-run";
  const events = [
    { kind: "user", content: { text: "Prepare the daily report" } },
    ...[88, 2572].flatMap((durationMs, index) => [
      {
        kind: "tool_call",
        content: {
          transcriptType: "tool.start",
          toolCallId: `call-${index}`,
          tool: { name: "command" },
        },
      },
      {
        kind: "tool_result",
        content: {
          transcriptType: "tool.result",
          toolCallId: `call-${index}`,
          tool: { name: "command", status: "completed", durationMs, resultSummary: "saved result" },
        },
      },
    ]),
    {
      kind: "error",
      content: {
        transcriptType: "terminal",
        status: "failed",
        errorCode: "RUNTIME_RATE_LIMITED",
        failure: {
          httpStatus: 429,
          message: "exceeded retry limit, last status: 429 Too Many Requests",
        },
      },
    },
  ].map((event, index) => ({
    ...event,
    id: `failed-${index}`,
    runId,
    seq: index + 1,
    occurredAt: 1000 + index * 3000,
    contextExcluded: false,
  }));
  const messages = events
    .map((event) => transcriptHistoryItem(event, "cron"))
    .filter(Boolean)
    .map((item) => ({
      ...normalize(item.payload.message),
      actionId: item.id,
    }));
  const saved = JSON.stringify(messages);
  let projection = evaluate(messages);
  let toolMessage = projection.groups.find((group) => group.role === "assistant").msgs[0];
  let errorGroup = projection.groups.find((group) => group.role === "system");
  assert.equal(
    projection.standaloneActivityFor(toolMessage),
    undefined,
    "a failed turn hides its standalone tool bubble",
  );
  let activity = projection.footerActivityFor(errorGroup, errorGroup.msgs.at(-1));
  assert(activity, "the terminal error footer owns the same Run's activity");
  assert.deepEqual(
    Array.from(activity.steps, (step) => step.durationS),
    [0.088, 2.572],
  );
  assert.equal(JSON.stringify(messages), saved, "activity placement never rewrites history");

  const next = turn("next-run", 30000, 1000, "next-tool").map((message, index) => ({
    ...message,
    actionId: `next-${index}`,
  }));
  projection = evaluate([...messages, ...next]);
  errorGroup = projection.groups.find((group) => group.role === "system");
  activity = projection.footerActivityFor(errorGroup, errorGroup.msgs.at(-1));
  assert.deepEqual(
    Array.from(activity.steps, (step) => step.toolCallId),
    ["call-0", "call-1"],
    "refreshing with another Run keeps the exact failed activity",
  );
  const nextGroup = projection.groups.at(-1);
  assert.deepEqual(
    Array.from(
      projection.footerActivityFor(nextGroup, nextGroup.msgs.at(-1)).steps,
      (step) => step.toolCallId,
    ),
    ["next-tool"],
  );

  projection = evaluate(
    messages.map((message) =>
      message.role === "system" ? { ...message, nativeRunId: "unrelated-error" } : message,
    ),
  );
  toolMessage = projection.groups.find((group) => group.role === "assistant").msgs[0];
  errorGroup = projection.groups.find((group) => group.role === "system");
  assert(
    projection.standaloneActivityFor(toolMessage),
    "an unrelated error cannot hide an orphaned tool record",
  );
  assert.equal(projection.footerActivityFor(errorGroup, errorGroup.msgs.at(-1)), undefined);

  projection = evaluate(
    messages.map((message) =>
      message.role === "system" ? { ...message, notice: "runInterrupted" } : message,
    ),
  );
  toolMessage = projection.groups.find((group) => group.role === "assistant").msgs[0];
  assert(
    projection.standaloneActivityFor(toolMessage),
    "a quiet notice without a footer cannot consume tool activity",
  );
  console.log(
    "PASS failed Cron activity moves into its error footer and stays scoped across refreshes",
  );
}
