"use strict";

// Native background tasks on a real Service: real Product/Chat/Transcript/
// File stores, Coordinator, chat controller and product tool controller. Only
// the native Runtime transport is a fixture (FakeHost), so each turn stays open
// until the test completes it, which gives the acceptance order a wait point.
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { waitUntil } = require("./fixtures/runtime-bridge-harness.cjs");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { PROTOCOL_VERSION } = require("../app/agent-service/server");
const {
  BACKGROUND_TASK_RUNTIMES,
  isBackgroundTaskReportEvent,
  isBackgroundTaskOperation,
} = require("../app/agent-service/background-task-protocol");
const {
  DEFAULT_NATIVE_RUNTIME_ACCOUNT_ID_BY_RUNTIME: accountIds,
} = require("../app/agent-service/runtime-account");
const { isRuntimeAvailable } = require("../app/runtime-availability");

const TIMEOUT = 8_000;

async function open(t, options = {}) {
  const f = await openHandoffFixture({
    serviceOptions: { memoryCore: false, ...options.serviceOptions },
    root: options.root,
    transport: options.transport,
  });
  if (!options.keep) t.after(() => f.close());
  const config = f.service.nativeRuntimeConfig.read();
  f.service.nativeRuntimeConfig.apply({
    ...config,
    revision: config.revision + 1,
    maxActive: 16,
    // The App enables context lifecycle by default (config-store); published
    // reports reach a continuing native thread through that path.
    flags: { ...config.flags, runtimeAdmissionV1: true, runtimeContextLifecycleV1: true },
  });
  return f;
}

function callTool(f, run, name, args) {
  const current = f.service.workRunCoordinator.getRun(run.id);
  const { runtimeProfileId, runtimeAccountId } = current.runtimeSessionRef;
  return f.service.workRunCoordinator.invokeRuntimeCapability(
    { runId: run.id, runtimeProfileId, runtimeAccountId, kind: "mcp" },
    (scope) =>
      f.service.mcpProductToolController.handle(
        name,
        args,
        { profileId: run.profileId, callId: crypto.randomUUID() },
        scope,
      ),
  );
}

function rpc(f, method, params) {
  return requestService(
    f.paths,
    { token: readClientToken(f.paths), version: PROTOCOL_VERSION, method, params },
    { timeoutMs: TIMEOUT },
  );
}

async function running(f, runId) {
  await waitUntil(
    () => f.service.workRunCoordinator.getRun(runId)?.status === "running",
    `Run ${runId} running`,
    TIMEOUT,
  );
  return f.service.workRunCoordinator.getRun(runId);
}

function task(f, taskId) {
  return f.service.backgroundTaskStore.get(taskId);
}

// An explicit project directory isolates unrelated fixture conversations.
function ownSession(f, profileId = f.profile.id) {
  const workspace = fs.mkdtempSync(path.join(f.root, "chat-"));
  return f.service.chatSessionStore.createSession({
    operationId: `create-${crypto.randomUUID()}`,
    profileId,
    workspace,
    createdAt: Date.now(),
  });
}

async function childRun(f, taskId) {
  await waitUntil(() => task(f, taskId)?.generations.at(-1).runId, "child run accepted", TIMEOUT);
  return running(f, task(f, taskId).generations.at(-1).runId);
}

function reports(f, session) {
  return f.service.transcriptStore
    .listEvents(session.profileId, session.id)
    .filter(isBackgroundTaskReportEvent);
}

async function delivered(f, session, count = 1) {
  await waitUntil(
    () => reports(f, session).length >= count,
    `${count} report(s) delivered`,
    TIMEOUT,
  );
  return reports(f, session);
}

test("dispatch → independent second answer → one report with the file → follow-up sees it", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const { service } = f;
  // The default GUI chat writes at the Agent root. A custom project folder
  // would miss contention between that root and a nested task writer.
  const {
    ensureAgentWorkspace,
    isAgentHomeWorkspace,
  } = require("../app/agent-service/chat-workspace");
  const source = service.chatSessionStore.createSession({
    profileId: f.profile.id,
    operationId: "default-workspace-chat",
    workspace: ensureAgentWorkspace(f.paths, f.profile.id),
    createdAt: Date.now(),
  });
  const parent = await f.send(
    source.sessionKey,
    "user-op-1",
    "Research the three pricing pages in the background.",
  );
  assert.equal(parent.status, "running");

  const receipt = await callTool(f, parent, "background_task_start", {
    brief: "Compare pricing of products A, B and C\nBuild a table and report the cheapest plan.",
  });
  assert.match(receipt.task.taskId, /^bgt-[a-f0-9]{48}$/u);
  assert.equal(receipt.task.title, "Compare pricing of products A, B and C");
  assert.match(receipt.note, /Do not poll/u);
  const record = task(f, receipt.task.taskId);
  const child = service.chatSessionStore.getSession(record.childSessionKey);
  assert.ok(child, "the child session exists");
  assert.notEqual(child.sessionKey, source.sessionKey);
  assert.equal(child.profileId, source.profileId);
  assert.equal(
    child.runtimeBindingId,
    service.chatSessionStore.getSession(source.sessionKey).runtimeBindingId,
  );
  assert.notEqual(child.workspace, source.workspace, "the child writes in its own task directory");
  assert.equal(isAgentHomeWorkspace(f.paths, source.profileId, child.workspace), true);
  assert.equal(isAgentHomeWorkspace(f.paths, "other-profile", child.workspace), false);
  assert.equal(child.workspace.startsWith(source.workspace + path.sep), false);
  const listed = await rpc(f, "chat.session.list", {
    profileId: source.profileId,
    cursor: null,
    limit: 100,
    includeArchived: true,
  });
  assert.equal(
    listed.sessions.some((item) => item.sessionKey === child.sessionKey),
    false,
    "the child stays out of the session list",
  );
  assert.equal(
    listed.sessions.some((item) => item.sessionKey === source.sessionKey),
    true,
  );

  // The clone has started before the source conversation moves on.
  const bg = await childRun(f, receipt.task.taskId);
  assert.notEqual(bg.id, parent.id);
  assert.equal(bg.sourceId, child.sessionKey);
  assert.equal(
    isBackgroundTaskOperation(bg.idempotencyKey.replace("shoggoth:chat-send:", "")),
    true,
  );
  assert.equal(
    bg.runtimeSessionRef.runtimeProfileId,
    parent.runtimeSessionRef.runtimeProfileId,
    "same runtime binding",
  );
  assert.notEqual(
    bg.runtimeSessionRef.sessionId,
    parent.runtimeSessionRef.sessionId,
    "a separate runtime session",
  );
  const brief = service.transcriptStore
    .listEvents(child.profileId, child.id)
    .find((event) => event.kind === "user");
  assert.match(brief.content.text, /^\[Shoggoth background task\]/u);
  assert.match(brief.content.text, /Task brief:\nCompare pricing/u);

  await f.complete(parent, "I handed this to the background; ask me anything meanwhile.");
  const second = await f.send(source.sessionKey, "user-op-2", "What does the renewal clause mean?");
  assert.equal(
    second.status,
    "running",
    "the source conversation admits its next turn while the clone runs",
  );
  await f.complete(second, "It renews yearly unless cancelled 30 days ahead.");
  assert.equal(
    service.workRunCoordinator.getRun(bg.id).status,
    "running",
    "the clone is still working",
  );
  assert.equal(reports(f, source).length, 0);

  // The clone publishes a deliverable, then finishes.
  const csv = "product,price\nA,10\nB,8\nC,12\n".padEnd(4095, "A") + "青竹,12\n";
  fs.writeFileSync(path.join(child.workspace, "pricing.csv"), csv);
  const published = await callTool(f, bg, "artifact_publish", {
    runId: bg.id,
    name: "pricing.csv",
    kind: "report",
    mimeType: "text/csv",
    relativePath: "pricing.csv",
  });
  assert.match(published.file.url, /pricing\.csv|files/u);
  const binary = Buffer.from([0, 255, 36, 17]);
  fs.writeFileSync(path.join(child.workspace, "sample.bin"), binary);
  await callTool(f, bg, "artifact_publish", {
    runId: bg.id,
    name: "sample.bin",
    kind: "report",
    mimeType: "application/octet-stream",
    relativePath: "sample.bin",
  });
  await f.complete(bg, "B is the cheapest at 8. The full comparison is attached.");

  const [report] = await delivered(f, source);
  assert.equal(report.content.backgroundTaskReport.taskId, receipt.task.taskId);
  assert.equal(report.content.backgroundTaskReport.status, "completed");
  assert.match(report.content.text, /B is the cheapest at 8/u);
  assert.equal(report.content.backgroundTaskReport.files.length, 2);
  assert.match(
    report.content.text,
    new RegExp(published.file.url.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"), "u"),
  );
  const secondAnswer = service.transcriptStore
    .listEvents(source.profileId, source.id)
    .filter((event) => event.runId === second.id && event.kind === "assistant")
    .at(-1);
  assert.ok(
    report.seq > secondAnswer.seq,
    "the report arrives after the independent second answer",
  );
  await waitUntil(
    () => task(f, receipt.task.taskId).generations[0].report.state === "delivered",
    "delivery receipt",
    TIMEOUT,
  );

  // A duplicate terminal notification delivers nothing more.
  await service.backgroundTaskService.deliver(receipt.task.taskId);
  await service.backgroundTaskService.recover();
  assert.equal(reports(f, source).length, 1);
  assert.equal(reports(f, child).length, 0, "nothing is posted into the clone's own session");

  const history = await rpc(f, "chat.history", {
    sessionKey: source.sessionKey,
    cursor: null,
    limit: 50,
  });
  const projected = history.messages
    .map((item) => item.payload?.message ?? item)
    .find((message) => message?.shoggoth?.backgroundTaskReport);
  assert.equal(projected?.shoggoth.backgroundTaskReport.taskId, receipt.task.taskId);

  // The next source turn carries the report and its readable file path.
  const host = f.transport.hosts.get("codex");
  const followUp = await f.send(
    source.sessionKey,
    "user-op-3",
    "Add the enterprise plan of B to the table.",
  );
  // Codex receives conversation data as injected items before turn/start.
  assert.equal(host.lastTurnStartParams.clientUserMessageId, "user-op-3");
  const sent = JSON.stringify(host.lastInjectedItems);
  assert.match(sent, /Background task report/u);
  assert.match(sent, /B is the cheapest at 8/u);
  assert.match(sent, /pricing\.csv: \//u, "the model can locate the file locally");
  const taskId = receipt.task.taskId;
  const { files } = await callTool(f, followUp, "background_task_get", { taskId });
  const { fileId } = files.find((file) => file.name === "pricing.csv");
  const binaryId = files.find((file) => file.name === "sample.bin").fileId;
  const binaryPage = await callTool(f, followUp, "background_task_get", {
    taskId,
    fileId: binaryId,
  });
  assert.equal(binaryPage.encoding, "base64");
  assert.deepEqual(Buffer.from(binaryPage.data, "base64"), binary);
  const page = await callTool(f, followUp, "background_task_get", { taskId, fileId });
  assert.equal(page.encoding, "utf8");
  assert.equal(page.nextOffset, 4095);
  const last = await callTool(f, followUp, "background_task_get", {
    taskId,
    fileId,
    offset: page.nextOffset,
  });
  assert.equal(last.nextOffset, null);
  assert.equal(last.encoding, "utf8");
  assert.equal(page.data + last.data, csv);
  await expectCode(
    callTool(f, followUp, "background_task_get", { taskId, fileId: "0".repeat(64) }),
    "MCP_TOOL_NOT_FOUND",
  );
  await f.complete(followUp, "Added.");
  const outsider = await f.send(
    ownSession(f).sessionKey,
    "outsider-read",
    "Read a different chat's file.",
  );
  await expectCode(
    callTool(f, outsider, "background_task_get", { taskId, fileId }),
    "BACKGROUND_TASK_NOT_FOUND",
  );
  await f.complete(outsider, "Unavailable.");
});

function hostFor(f, run) {
  const ref = f.service.workRunCoordinator.getRun(run.id).runtimeSessionRef;
  return [...f.transport.handles.values()].find(
    (handle) =>
      handle.runtime === ref.runtime &&
      handle.runtimeProfileId === ref.runtimeProfileId &&
      handle.runtimeAccountId === ref.runtimeAccountId,
  ).host;
}

test("a report delivered during an input wait reaches the same suspended turn, separate from user answers", {
  timeout: 60_000,
}, async (t) => {
  const {
    createMcpStdioHandler,
    MCP_STDIO_PROTOCOL_VERSION,
  } = require("../app/shoggoth-mcp-helper");
  const f = await open(t);
  const session = f.createSession();
  const parent = await f.send(
    session.sessionKey,
    "op-input-report",
    "Research and schedule updates.",
  );
  const { task: job } = await callTool(f, parent, "background_task_start", {
    brief: "Private brief: check releases.",
  });
  const bg = await childRun(f, job.taskId);
  const ref = f.service.workRunCoordinator.getRun(parent.id).runtimeTurnRef;
  const handler = createMcpStdioHandler({
    runtimeProfileId: ref.runtimeProfileId,
    runtimeAccountId: ref.runtimeAccountId,
    sessionToken: crypto.randomBytes(32).toString("base64url"),
    requestService: async () => assert.fail("no polling"),
  });
  t.after(() => handler.close());
  await handler({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: MCP_STDIO_PROTOCOL_VERSION,
      capabilities: { elicitation: {} },
      clientInfo: { name: "fixture", version: "1.0" },
    },
  });
  const ask = (id) =>
    handler(
      {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: {
          name: "request_user_input",
          arguments: {
            questions: [{ header: "Frequency", question: "How often?", id: "frequency" }],
          },
        },
      },
      {
        requestClient: (_, params) =>
          hostFor(f, parent).request(
            "mcpServer/elicitation/request",
            {
              ...params,
              serverName: "shoggoth",
              mode: "form",
              threadId: ref.sessionId,
              turnId: ref.turnId,
            },
            id,
          ),
      },
    );
  const wait = async () => {
    const current = () => f.service.workRunCoordinator.getRun(parent.id);
    await waitUntil(
      () => current().status === "waiting_input",
      "parent waiting for input",
      TIMEOUT,
    );
    return current().waitingRequestId;
  };
  const answer = (requestId) =>
    rpc(f, "run.input.respond", {
      runId: parent.id,
      requestId,
      operationId: crypto.randomUUID(),
      createdAt: Date.now(),
      action: "submit",
      answers: { frequency: "每3天检查一次" },
    });
  const first = ask(2);
  const requestId = await wait();
  await f.complete(bg, "Private report text");
  await delivered(f, session);
  await answer(requestId);
  const result = (await first).result;
  const answers = { frequency: { answers: ["每3天检查一次"] } };
  assert.deepEqual(result.structuredContent.answers, answers);
  assert.deepEqual(result.structuredContent.deliveredBackgroundReports, [
    { taskId: job.taskId, generation: 1, status: "completed" },
  ]);
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
  assert.doesNotMatch(JSON.stringify(result), /Private|workspace|sessionKey/u);
  const history = await rpc(f, "chat.history", {
    sessionKey: session.sessionKey,
    cursor: null,
    limit: 20,
  });
  const rows = history.messages
    .filter((item) => item.type === "text")
    .slice(-3)
    .map((item) => item.payload.message);
  assert.equal(rows[0].shoggoth.promptRequestId, requestId);
  assert.equal(rows[1].shoggoth.backgroundTaskReport.taskId, job.taskId);
  assert.equal(rows[2].shoggoth.promptRequestId, requestId);
  assert.equal(rows[2].content[0].text, "每3天检查一次");
  const second = ask(3);
  await answer(await wait());
  assert.deepEqual(
    (await second).result.structuredContent,
    { answers },
    "previous reports do not recur",
  );
  await f.complete(parent, "Done.");
  assert.equal(reports(f, session).length, 1);
});

async function interrupt(f, run) {
  const current = f.service.workRunCoordinator.getRun(run.id);
  const raw = hostFor(f, run);
  const thread = raw.threads.find((item) => item.id === current.runtimeSessionRef.sessionId);
  const turn = thread.turns.find((item) => item.id === current.runtimeTurnRef.turnId);
  turn.status = "interrupted";
  raw.emit({
    known: true,
    type: "complete",
    method: "turn/completed",
    threadId: thread.id,
    turnId: turn.id,
    status: "interrupted",
  });
  await f.service.workRunCoordinator.waitForIdle(run.id).catch(() => {});
}

async function expectCode(promise, code) {
  await assert.rejects(
    promise,
    (error) => error?.code === code || (assert.equal(error?.code, code), false),
  );
}

test("controls act only on the chosen task: steer, continue after finishing, stop without a report", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const { service } = f;
  const source = f.createSession();
  const parent = await f.send(source.sessionKey, "op-control", "Two background jobs please.");
  const first = (
    await callTool(f, parent, "background_task_start", { brief: "Job one: summarize the notes" })
  ).task;
  const second = (
    await callTool(f, parent, "background_task_start", { brief: "Job two: draft the email" })
  ).task;
  assert.notEqual(first.taskId, second.taskId);
  const listed = await callTool(f, parent, "background_task_get", {});
  assert.deepEqual(
    listed.tasks.map((item) => item.taskId),
    [first.taskId, second.taskId],
  );
  assert.equal(
    listed.bindings.some((binding) => binding.current && binding.runtime === "codex"),
    true,
  );
  const oneRun = await childRun(f, first.taskId);
  const twoRun = await childRun(f, second.taskId);

  // An extra instruction reaches the running turn of the chosen task only.
  const steered = await callTool(f, parent, "background_task_send", {
    taskId: first.taskId,
    message: "Also count the action items.",
  });
  assert.equal(steered.delivered, "steered");
  const oneHost = hostFor(f, oneRun);
  assert.equal(
    oneHost.lastTurnSteerParams.threadId,
    service.workRunCoordinator.getRun(oneRun.id).runtimeSessionRef.sessionId,
  );
  assert.match(JSON.stringify(oneHost.lastTurnSteerParams.input), /Also count the action items/u);
  const update = {
    sessionKey: source.sessionKey,
    taskId: first.taskId,
    operationId: "steer-replay",
    message: "Group by owner.",
  };
  assert.equal((await rpc(f, "background.task.send", update)).delivered, "steered");

  // Stopping the second task stops only that run; a requested stop posts no report.
  const stopping = await callTool(f, parent, "background_task_cancel", { taskId: second.taskId });
  assert.equal(["stopping", "canceled"].includes(stopping.task.status), true);
  await interrupt(f, twoRun);
  await waitUntil(
    () => task(f, second.taskId).generations[0].terminal,
    "second task terminal",
    TIMEOUT,
  );
  assert.equal(task(f, second.taskId).generations[0].report.state, "withheld");
  assert.equal(
    service.workRunCoordinator.getRun(oneRun.id).status,
    "running",
    "the other task keeps running",
  );
  await f.complete(parent, "Both are running.");

  await f.complete(oneRun, "Summary done: 3 action items.");
  await delivered(f, source, 1);
  assert.equal((await rpc(f, "background.task.send", update)).delivered, "steered");
  await expectCode(
    rpc(f, "background.task.send", { ...update, message: "Do a different job." }),
    "BACKGROUND_TASK_CONFLICT",
  );
  assert.equal(task(f, first.taskId).generations.length, 1);
  // A finished task continues with a new run in the same child session.
  const followUp = await f.send(source.sessionKey, "op-continue", "Ask job one to add owners.");
  const continued = await callTool(f, followUp, "background_task_send", {
    taskId: first.taskId,
    message: "Add an owner to each item.",
  });
  assert.equal(continued.delivered, "new_run");
  assert.equal(continued.task.generation, 2);
  const oneRun2 = await childRun(f, first.taskId);
  assert.notEqual(oneRun2.id, oneRun.id);
  assert.equal(oneRun2.sourceId, task(f, first.taskId).childSessionKey);
  await f.complete(followUp, "Sent.");
  await f.complete(oneRun2, "Owners added.");
  const all = await delivered(f, source, 2);
  assert.deepEqual(
    all.map((event) => [
      event.content.backgroundTaskReport.taskId,
      event.content.backgroundTaskReport.generation,
    ]),
    [
      [first.taskId, 1],
      [first.taskId, 2],
    ],
  );
  assert.equal(
    all.some((event) => event.content.backgroundTaskReport.taskId === second.taskId),
    false,
  );
});

test("ownership: other conversations, other Agents and background sessions cannot reach a task", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t, { serviceOptions: { backgroundTaskRuntimes: ["codex"] } });
  const { service } = f;
  const a = ownSession(f);
  const b = ownSession(f);
  const runA = await f.send(a.sessionKey, "op-a", "Background job in A.");
  const started = (await callTool(f, runA, "background_task_start", { brief: "Job A" })).task;
  await f.complete(runA, "Dispatched.");
  const runB = await f.send(b.sessionKey, "op-b", "Look at A's job.");
  await expectCode(
    callTool(f, runB, "background_task_get", { taskId: started.taskId }),
    "BACKGROUND_TASK_NOT_FOUND",
  );
  await expectCode(
    callTool(f, runB, "background_task_cancel", { taskId: started.taskId }),
    "BACKGROUND_TASK_NOT_FOUND",
  );
  assert.deepEqual((await callTool(f, runB, "background_task_get", {})).tasks, []);

  // A background session cannot dispatch further work (depth one).
  const child = await childRun(f, started.taskId);
  await expectCode(
    callTool(f, child, "background_task_start", { brief: "nested" }),
    "BACKGROUND_TASK_SOURCE_REQUIRED",
  );
  // Its memory writes stay closed: its input is a brief, not the user's words.
  const memory = service.mcpProductToolController.conversationMemoryService;
  assert.throws(
    () =>
      memory.bind("memory_save", { scope: "user" }, service.workRunCoordinator.getRun(child.id)),
    (error) => error.code === "MCP_TOOL_FORBIDDEN",
  );
  assert.throws(
    () => memory.bind("memory_forget", { id: "m1" }, service.workRunCoordinator.getRun(child.id)),
    (error) => error.code === "MCP_TOOL_FORBIDDEN",
  );
  // Reading the Agent's own memory and conversations stays open to the task.
  const childSource = { source: "chat", sourceId: child.sourceId };
  assert.equal(
    Array.isArray(
      (await callTool(f, child, "memory_search", { ...childSource, query: "job" })).items,
    ),
    true,
  );
  assert.equal(
    typeof (await callTool(f, child, "conversation_search", { ...childSource, query: "job" })),
    "object",
  );
  // Only bindings that passed background verification can be chosen.
  await expectCode(
    callTool(f, runB, "background_task_start", {
      brief: "unsupported",
      bindingRef: f.binding("deepseek-harness").id,
    }),
    "BACKGROUND_TASK_BINDING_UNAVAILABLE",
  );
  await expectCode(
    callTool(f, runB, "background_task_start", { brief: "unknown", bindingRef: "no-such-binding" }),
    "BACKGROUND_TASK_BINDING_UNAVAILABLE",
  );

  // A second Agent with the same name receives only its own report.
  const PROFILE_FIELDS = [
    "id",
    "backendId",
    "agentId",
    "name",
    "runtime",
    "runtimeProfileId",
    "runtimeAccountId",
    "providerRef",
    "defaultModel",
    "defaultCwd",
    "permissionPolicy",
    "concurrency",
    "isDefault",
    "enabled",
    "createdAt",
    "updatedAt",
  ];
  const base = Object.fromEntries(PROFILE_FIELDS.map((key) => [key, f.profile[key]]));
  const twin = service.productStore.putAgentProfile({
    ...base,
    id: "twin-agent",
    agentId: "twin-agent",
    runtimeProfileId: "twin-agent",
    isDefault: false,
  });
  service.agentDefinitionStore.ensureProfile({ profileId: twin.id });
  const twinSession = ownSession(f, twin.id);
  const twinRun = await f.send(twinSession.sessionKey, "op-twin", "Twin background job.");
  const twinTask = (await callTool(f, twinRun, "background_task_start", { brief: "Twin job" }))
    .task;
  const twinChild = await childRun(f, twinTask.taskId);
  assert.equal(twinChild.profileId, twin.id);
  await f.complete(child, "A is done.");
  await f.complete(twinChild, "Twin is done.");
  const [reportA] = await delivered(f, a);
  const [reportTwin] = await delivered(f, twinSession);
  assert.match(reportA.content.text, /A is done/u);
  assert.match(reportTwin.content.text, /Twin is done/u);
  assert.equal(reports(f, b).length, 0);
  for (const run of [runA, runB, twinRun]) await f.complete(run, "ok");
});

test("restart and duplicates: every stage resumes with the same operation and one report", {
  timeout: 90_000,
}, async (t) => {
  let f = await open(t, { keep: true });
  t.after(() => f.close());
  const source = f.createSession();
  const parent = await f.send(source.sessionKey, "op-restart", "Background job across a restart.");
  const started = (
    await callTool(f, parent, "background_task_start", { brief: "Survive a restart" })
  ).task;
  const before = await childRun(f, started.taskId);
  await f.complete(parent, "Started.");

  // Stage 1: the Service stops while the child is running.
  await f.close({ remove: false });
  f = await open(t, { root: f.root, transport: f.transport, keep: true });
  await waitUntil(
    () => {
      const run = f.service.workRunCoordinator.getRun(before.id);
      return run && run.status !== "starting";
    },
    "child recovered",
    TIMEOUT,
  );
  const recovered = f.service.workRunCoordinator.getRun(before.id);
  if (recovered.status === "running") await f.complete(recovered, "Finished after restart.");
  const [report] = await delivered(f, source);
  assert.equal(report.content.backgroundTaskReport.taskId, started.taskId);

  // Stage 2: the report was appended but its receipt was lost.
  f.service.backgroundTaskStore.update(started.taskId, (record) => {
    record.generations[0].report = { state: "pending", eventId: null, updatedAt: Date.now() };
  });
  await f.service.backgroundTaskService.recover();
  assert.equal(reports(f, source).length, 1);
  assert.equal(task(f, started.taskId).generations[0].report.state, "delivered");

  // Stage 3: the intent was saved, then the Service stopped before any child existed.
  const second = ownSession(f);
  const parent2 = await f.send(second.sessionKey, "op-intent", "Another job.");
  const service = f.service.backgroundTaskService;
  const original = service.start.bind(service);
  let interrupted = false;
  // Persist the intent through the real start path, but fail the first send.
  const getChat = service.getChat;
  service.getChat = () => ({
    handle: async (method, params, ...rest) => {
      if (method === "chat.send" && params.operationId.startsWith("bg-send-") && !interrupted) {
        interrupted = true;
        throw Object.assign(new Error("lost"), {
          code: "SERVICE_UNAVAILABLE",
          receiptUncertain: true,
        });
      }
      return getChat().handle(method, params, ...rest);
    },
  });
  const pending = (
    await original(f.service.workRunCoordinator.getRun(parent2.id), {
      operationId: "fixture-intent",
      brief: "Intent only",
    })
  ).task;
  assert.equal(pending.status, "starting");
  assert.equal(task(f, pending.taskId).generations[0].runId, null);
  service.getChat = getChat;
  await f.service.backgroundTaskService.recover();
  await f.service.backgroundTaskService.recover();
  const resumed = await childRun(f, pending.taskId);
  const sends = f.service.workRunCoordinator
    .listRuns({})
    .filter((run) => run.sourceId === task(f, pending.taskId).childSessionKey);
  assert.equal(sends.length, 1, "the resumed send used the same operation once");
  await f.complete(resumed, "Intent finished.");
  await f.complete(parent2, "ok");
  assert.equal((await delivered(f, second)).length, 1);
});

test("an archived source holds the report; a deleted source stops the child and posts nothing", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const { service } = f;
  const source = ownSession(f);
  const parent = await f.send(source.sessionKey, "op-archive", "Job before archiving.");
  const kept = (await callTool(f, parent, "background_task_start", { brief: "Keep me" })).task;
  const keptRun = await childRun(f, kept.taskId);
  await f.complete(parent, "ok");
  service.chatSessionStore.requestArchive(source.sessionKey, "archive-source", Date.now());
  service.chatSessionStore.completeRemoteOperation("archive-source");
  assert.equal(service.chatSessionStore.getSession(source.sessionKey).status, "archived");
  await f.complete(keptRun, "Result while archived.");
  // Native chats have no restore yet; the report stays held for its original destination.
  await waitUntil(
    () => task(f, kept.taskId).generations[0].report.state === "held",
    "report held",
    TIMEOUT,
  );
  assert.equal(reports(f, source).length, 0);
  assert.equal(task(f, kept.taskId).closedReason, null);

  const doomed = ownSession(f);
  const parent2 = await f.send(doomed.sessionKey, "op-delete", "Job before deleting.");
  const gone = (
    await callTool(f, parent2, "background_task_start", { brief: "Stop when my chat is deleted" })
  ).task;
  const goneRun = await childRun(f, gone.taskId);
  await f.complete(parent2, "ok");
  service.chatSessionStore.requestDelete(doomed.sessionKey, "delete-source", Date.now());
  service.chatSessionStore.completeRemoteOperation("delete-source");
  await waitUntil(
    () => hostFor(f, goneRun).turnInterruptCalls > 0 || task(f, gone.taskId).closedReason,
    "child stop requested",
    TIMEOUT,
  );
  await interrupt(f, goneRun).catch(() => {});
  await waitUntil(
    () => task(f, gone.taskId).closedReason === "source_deleted",
    "task closed",
    TIMEOUT,
  );
  assert.equal(task(f, gone.taskId).generations[0].report.state, "withheld");
});

test("cross runtime: each supported binding reports back to the same Agent's original Codex conversation", {
  timeout: 90_000,
}, async (t) => {
  const f = await open(t);
  const { service } = f;
  for (const [runtime, runtimeAccountId] of Object.entries(accountIds)) {
    if (isRuntimeAvailable(runtime) && !f.binding(runtime)) {
      service.productStore.addAgentRuntimeBinding(
        f.profile.id,
        { runtime, runtimeAccountId },
        { operationId: `bind-${runtime}` },
      );
    }
  }
  assert.deepEqual([...BACKGROUND_TASK_RUNTIMES].sort(), [
    "antigravity",
    "claude-code",
    "codex",
    "deepseek-harness",
    "grok-build",
    "opencode",
    "pi",
  ]);
  // The registry keeps disabled bindings for saved history. Only the bindings
  // enabled by this release are eligible to receive a new dispatch.
  const available = [...BACKGROUND_TASK_RUNTIMES].filter(isRuntimeAvailable).sort();
  assert.ok(available.includes("codex"));
  const source = ownSession(f);
  let reportCount = 0;
  for (const runtime of available) {
    const parent = await f.send(
      source.sessionKey,
      `ask-${runtime}`,
      `Use ${runtime} for the research.`,
    );
    const listed = await callTool(f, parent, "background_task_get", {});
    assert.deepEqual(listed.bindings.map((b) => b.runtime).sort(), available);
    const binding = f.binding(runtime);
    const { task: started } = await callTool(f, parent, "background_task_start", {
      brief: "Research",
      bindingRef: binding.id,
    });
    const child = service.chatSessionStore.getSession(task(f, started.taskId).childSessionKey);
    assert.equal(child.runtimeBindingId, binding.id);
    assert.equal(child.profileId, source.profileId);
    const worker = await childRun(f, started.taskId);
    assert.equal(worker.runtimeSessionRef.runtime, runtime);
    assert.equal(parent.runtimeSessionRef.runtime, "codex");
    await f.complete(parent, "Dispatched.");
    await f.complete(worker, `Research finished on ${runtime}.`);
    const deliveredReports = await delivered(f, source, ++reportCount);
    const report = deliveredReports.find(
      (event) => event.content.backgroundTaskReport.taskId === started.taskId,
    );
    assert.equal(report.content.text, `Research finished on ${runtime}.`);
  }
  assert.equal(
    service.chatSessionStore.getSession(source.sessionKey).runtimeBindingId,
    f.binding("codex").id,
  );
  const next = await f.send(source.sessionKey, "op-cross-next", "Summarize the Pi result.");
  assert.equal(next.runtimeSessionRef.runtime, "codex");
  assert.match(
    JSON.stringify(f.transport.hosts.get("codex").lastInjectedItems),
    /Research finished/u,
  );
  await f.complete(next, "done");

  // A binding must be qualified, enabled, and belong to this Profile.
  const PROFILE_FIELDS = [
    "id",
    "backendId",
    "agentId",
    "name",
    "runtime",
    "runtimeProfileId",
    "runtimeAccountId",
    "providerRef",
    "defaultModel",
    "defaultCwd",
    "permissionPolicy",
    "concurrency",
    "isDefault",
    "enabled",
    "createdAt",
    "updatedAt",
  ];
  const base = Object.fromEntries(PROFILE_FIELDS.map((key) => [key, f.profile[key]]));
  const other = service.productStore.putAgentProfile({
    ...base,
    id: "other-agent",
    agentId: "other-agent",
    runtimeProfileId: "other-agent",
    name: "Other",
    isDefault: false,
  });
  const otherBinding = service.productStore.getAgentRuntimeBindings(other.id).bindings[0];
  const before = service.backgroundTaskStore.list({}).length;
  const asker = await f.send(source.sessionKey, "op-cross-refuse", "Try other runtimes.");
  for (const runtime of BACKGROUND_TASK_RUNTIMES)
    if (!isRuntimeAvailable(runtime)) {
      await expectCode(
        callTool(f, asker, "background_task_start", {
          brief: "disabled runtime",
          bindingRef: runtime,
        }),
        "BACKGROUND_TASK_BINDING_UNAVAILABLE",
      );
    }
  await expectCode(
    callTool(f, asker, "background_task_start", { brief: "foreign", bindingRef: otherBinding.id }),
    "BACKGROUND_TASK_BINDING_UNAVAILABLE",
  );
  const { revision } = service.productStore.getAgentRuntimeBindings(f.profile.id);
  service.productStore.updateAgentRuntimeBinding(
    f.profile.id,
    f.binding("pi").id,
    { enabled: false },
    { revision },
  );
  await expectCode(
    callTool(f, asker, "background_task_start", { brief: "disabled pi", bindingRef: "pi" }),
    "BACKGROUND_TASK_BINDING_UNAVAILABLE",
  );
  assert.equal(service.backgroundTaskStore.list({}).length, before, "nothing is accepted");
  await f.complete(asker, "ok");
});

test("a task keeps the conversation's approval choice; Grok asks instead of Auto blocking", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const store = f.service.chatSessionStore;
  f.service.productStore.addAgentRuntimeBinding(
    f.profile.id,
    { runtime: "grok-build", runtimeAccountId: accountIds["grok-build"] },
    { operationId: "bind-grok-build" },
  );
  // The conversation's choice is read when the task's session is created; the
  // fixture Codex host cannot run the dispatching turn itself in these modes.
  const dispatch = async (session, mode, bindingRef) => {
    const parent = await f.send(
      session.sessionKey,
      `${mode}-${bindingRef ?? "same"}`,
      "A long job.",
    );
    store.setPermissionMode(session.sessionKey, mode);
    const { task: started } = await callTool(f, parent, "background_task_start", {
      brief: "Research",
      ...(bindingRef ? { bindingRef } : {}),
    });
    const worker = await childRun(f, started.taskId);
    await f.complete(parent, "Dispatched.");
    await f.complete(worker, "Done.");
    return {
      mode: store.getSession(task(f, started.taskId).childSessionKey).permissionMode,
      runtime: worker.runtimeSessionRef.runtime,
    };
  };
  // Full access carries over to another Runtime.
  assert.deepEqual(await dispatch(ownSession(f), "full-access", "pi"), {
    mode: "full-access",
    runtime: "pi",
  });
  assert.deepEqual(await dispatch(ownSession(f), "full-access", "grok-build"), {
    mode: "full-access",
    runtime: "grok-build",
  });
  // Auto stays Auto, except on Grok, whose Auto would block without asking.
  assert.deepEqual(await dispatch(ownSession(f), "auto-review", "pi"), {
    mode: "auto-review",
    runtime: "pi",
  });
  assert.deepEqual(await dispatch(ownSession(f), "auto-review", "grok-build"), {
    mode: "request-approval",
    runtime: "grok-build",
  });
  // A Grok conversation's own task (same binding) asks as well.
  const grok = store.createSession({
    operationId: "grok-source",
    profileId: f.profile.id,
    workspace: fs.mkdtempSync(path.join(f.root, "chat-")),
    defaultBindingId: f.binding("grok-build").id,
    createdAt: Date.now(),
  });
  assert.deepEqual(await dispatch(grok, "auto-review"), {
    mode: "request-approval",
    runtime: "grok-build",
  });
  assert.equal(
    store.getSession(grok.sessionKey).permissionMode,
    "auto-review",
    "the conversation keeps its own choice",
  );
});

test("two bindings return distinct same-name files to their source chat on fixture hosts", {
  timeout: 60_000,
}, async (t) => {
  const candidates = ["antigravity", "grok-build"];
  const f = await open(t, { serviceOptions: { backgroundTaskRuntimes: candidates } });
  const source = ownSession(f);
  const parent = await f.send(source.sessionKey, "two-binding-files", "Compare both results.");
  const targets = [];
  for (const runtime of candidates) {
    f.service.productStore.addAgentRuntimeBinding(
      f.profile.id,
      { runtime, runtimeAccountId: accountIds[runtime] },
      { operationId: `bind-${runtime}` },
    );
    const {
      task: { taskId },
    } = await callTool(f, parent, "background_task_start", {
      brief: "Prepare a note.",
      bindingRef: runtime,
    });
    const worker = await childRun(f, taskId);
    assert.equal(worker.runtimeSessionRef.runtime, runtime);
    targets.push({ taskId, worker, value: `Fixture note from ${runtime}.` });
  }
  await f.complete(parent, "Dispatched.");
  for (const { worker, value } of targets) {
    fs.writeFileSync(path.join(worker.workspace, "note.txt"), value);
    await callTool(f, worker, "artifact_publish", {
      runId: worker.id,
      relativePath: "note.txt",
      name: "note.txt",
      kind: "report",
      mimeType: "text/plain",
    });
    await f.complete(worker, "Note attached.");
  }
  const notices = await delivered(f, source, 2);
  const next = await f.send(source.sessionKey, "read-two-binding-files", "Read both attachments.");
  for (const { taskId, value } of targets) {
    const report = notices.find((event) => event.content.backgroundTaskReport.taskId === taskId)
      .content.backgroundTaskReport;
    assert.equal(report.files.length, 1);
    assert.equal(report.files[0].name, "note.txt");
    const read = await callTool(f, next, "background_task_get", {
      taskId,
      fileId: report.files[0].fileId,
    });
    assert.equal(read.data, value);
  }
  await f.complete(next, "Both files read.");
});

test("a provider's region rejection reaches the original conversation exactly once", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  f.service.productStore.addAgentRuntimeBinding(
    f.profile.id,
    { runtime: "antigravity", runtimeAccountId: accountIds.antigravity },
    { operationId: "bind-antigravity" },
  );
  const source = ownSession(f);
  const parent = await f.send(source.sessionKey, "op-provider-failure", "Use Antigravity.");
  const { task: started } = await callTool(f, parent, "background_task_start", {
    brief: "Research",
    bindingRef: "antigravity",
  });
  await f.complete(parent, "Dispatched.");
  const worker = await childRun(f, started.taskId);
  const host = hostFor(f, worker);
  const thread = host.threads.find((item) => item.id === worker.runtimeSessionRef.sessionId);
  const turn = thread.turns.find((item) => item.id === worker.runtimeTurnRef.turnId);
  turn.status = "failed";
  turn.errorCode = "ANTIGRAVITY_REGION_UNSUPPORTED";
  host.emit({
    known: true,
    type: "complete",
    method: "turn/completed",
    threadId: thread.id,
    turnId: turn.id,
    status: "failed",
  });
  const [report] = await delivered(f, source);
  assert.equal(report.content.backgroundTaskReport.status, "failed");
  assert.equal(report.content.backgroundTaskReport.errorCode, turn.errorCode);
  assert.deepEqual(report.content.backgroundTaskReport.files, []);
  await f.service.backgroundTaskService.deliver(started.taskId);
  assert.equal(reports(f, source).length, 1);
});

test("non-steering runtimes queue once across restart and Stop discards unstarted follow-ups", {
  timeout: 90_000,
}, async (t) => {
  let f = await open(t, { keep: true });
  t.after(() => f.close());
  f.service.productStore.addAgentRuntimeBinding(
    f.profile.id,
    { runtime: "opencode", runtimeAccountId: accountIds.opencode },
    { operationId: "bind-opencode" },
  );
  const source = f.createSession();
  const parent = await f.send(source.sessionKey, "op-queue", "Use OpenCode.");
  const {
    task: { taskId },
  } = await callTool(f, parent, "background_task_start", {
    brief: "Research",
    bindingRef: "opencode",
  });
  await f.complete(parent, "Dispatched.");
  const first = await childRun(f, taskId);
  const handle = [...f.transport.handles.values()].find(
    (item) => item.runtimeProfileId === first.runtimeSessionRef.runtimeProfileId,
  );
  const send = (operationId, message) =>
    rpc(f, "background.task.send", { sessionKey: source.sessionKey, taskId, operationId, message });
  handle.turnSteer = async () => {
    throw Object.assign(new Error("Unknown receipt"), { code: "WORK_RUN_CONTROL_STALE" });
  };
  await expectCode(send("uncertain", "First attempt"), "BACKGROUND_TASK_UNAVAILABLE");
  assert.equal(
    task(f, taskId).generations.length,
    1,
    "uncertain delivery must not enqueue another copy",
  );
  // RuntimeHandleV1 omits methods the native adapter declares unsupported.
  handle.capabilities = { ...handle.capabilities, "turn.steer": false };
  delete handle.turnSteer;
  const queued = await send("extra-one", "Check the figures.");
  assert.equal(queued.delivered, "queued");
  assert.equal(queued.task.generation, 1);
  assert.equal((await send("extra-one", "Check the figures.")).delivered, "queued");
  await expectCode(send("extra-one", "Changed instruction."), "BACKGROUND_TASK_CONFLICT");
  assert.equal((await send("extra-two", "Check the sources.")).delivered, "queued");
  const detail = () => rpc(f, "background.task.get", { sessionKey: source.sessionKey, taskId });
  assert.equal((await detail()).queuedFollowUps, 2);
  assert.deepEqual(
    task(f, taskId).generations.map((g) => g.runId),
    [first.id, null, null],
  );

  await f.close({ remove: false });
  f = await open(t, { root: f.root, transport: f.transport, keep: true });
  await waitUntil(
    () => !["starting", "queued"].includes(f.service.workRunCoordinator.getRun(first.id)?.status),
    "first run recovered",
    TIMEOUT,
  );
  const recovered = f.service.workRunCoordinator.getRun(first.id);
  if (recovered.status === "running") await f.complete(recovered, "First report.");
  await waitUntil(
    () => task(f, taskId).generations[1].runId,
    "first queued instruction starts",
    TIMEOUT,
  );
  const second = await running(f, task(f, taskId).generations[1].runId);
  assert.equal(task(f, taskId).generations[2].runId, null);
  assert.equal((await detail()).queuedFollowUps, 1);
  assert.match(f.service.backgroundTaskStore.readPrompt(taskId, 2), /Check the figures/u);
  assert.equal((await send("extra-one", "Check the figures.")).delivered, "new_run");
  await rpc(f, "background.task.cancel", {
    sessionKey: source.sessionKey,
    taskId,
    operationId: "stop-pending",
  });
  await interrupt(f, second);
  await f.service.backgroundTaskService.recover();
  await waitUntil(
    () => task(f, taskId).generations[1].report.state === "withheld",
    "active generation canceled",
    TIMEOUT,
  );
  const canceled = task(f, taskId).generations[2];
  assert.equal(canceled.runId, null);
  assert.equal(canceled.report.state, "withheld");
  assert.equal((await detail()).queuedFollowUps, undefined);
  assert.equal((await detail()).task.generation, 2);
  assert.equal((await send("extra-two", "Check the sources.")).delivered, "canceled");
  assert.equal(
    task(f, taskId).generations.length,
    3,
    "replaying a discarded message cannot restart the task",
  );
  assert.equal(reports(f, source).length, 1);
});

test("a personal Cron selection uses published history only and grants no model dispatch", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const { chatSessionStore, transcriptStore, backgroundTaskService, workRunCoordinator } =
    f.service;
  const runId = crypto.randomUUID(),
    jobId = crypto.randomUUID();
  const source = chatSessionStore.ensureCronSession({
    runId,
    jobId,
    profileId: f.profile.id,
    workspace: null,
    runtimeSessionId: null,
    threadSource: null,
  });
  const { sessionKey, profileId } = source;
  transcriptStore.ensureSession({ profileId, sessionId: source.id });
  const append = (runId, text) =>
    transcriptStore.appendEvent({
      profileId,
      sessionId: source.id,
      runId,
      kind: "assistant",
      id: crypto.randomUUID(),
      occurredAt: Date.now(),
      content: { text, phase: "final_answer" },
    });
  const hidden = append(crypto.randomUUID(), "SILENT_DETAIL");
  const pending = append(crypto.randomUUID(), "UNPUBLISHED_DETAIL");
  const visible = append(runId, "PUBLIC_REPORT");
  const original = workRunCoordinator.getCronOutput.bind(workRunCoordinator);
  workRunCoordinator.getCronOutput = (id) =>
    id === hidden.runId
      ? { disposition: "silent" }
      : id === pending.runId
        ? { disposition: "pending" }
        : original(id);
  const ask = (event) =>
    rpc(f, "background.chat.start", {
      sessionKey,
      operationId: crypto.randomUUID(),
      selection: { eventId: event.id, part: 0, start: 0, end: 6 },
      selectedText: "PUBLIC",
      message: "Explain the data.",
    });
  await expectCode(ask(hidden), "BACKGROUND_TASK_SOURCE_REQUIRED");
  await expectCode(ask(pending), "BACKGROUND_TASK_SOURCE_REQUIRED");
  const { task: started } = await ask(visible);
  const child = await childRun(f, started.taskId);
  assert.equal(chatSessionStore.getSession(child.sourceId).permissionMode, "request-approval");
  const prompt = f.service.backgroundTaskStore.readPrompt(started.taskId, 1);
  assert.match(prompt, /PUBLIC_REPORT/u);
  assert.doesNotMatch(prompt, /SILENT_DETAIL|UNPUBLISHED_DETAIL/u);
  await expectCode(
    backgroundTaskService.start(
      {
        source: "chat",
        sourceId: sessionKey,
        profileId,
        status: "running",
        idempotencyKey: "shoggoth:chat-send:user-op",
      },
      { operationId: "blocked", brief: "Dispatch." },
    ),
    "BACKGROUND_TASK_SOURCE_REQUIRED",
  );
  await f.complete(child, "Private explanation.");
  assert.equal(reports(f, source).length, 0);
});

test("group side chats belong to the published author across renewal and stop on removal or deletion", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const {
    groupChatStore: groups,
    chatSessionStore: sessions,
    backgroundTaskService: background,
  } = f.service;
  const id = () => crypto.randomUUID();
  for (const name of ["Alice", "Bob"])
    await rpc(f, "agent.create", {
      operationId: id(),
      backendId: f.profile.backendId,
      name,
      defaultCwd: null,
      createdAt: Date.now(),
    });
  const members = [
    f.profile,
    ...f.service.productStore.listAgentProfiles().filter((p) => ["Alice", "Bob"].includes(p.name)),
  ].map(({ agentId, backendId }) => ({ agentId, backendId }));
  const setup = async () => {
    const {
      group,
      ownerScope,
      members: [author],
    } = await rpc(f, "group.create", { name: id(), operationId: id(), purpose: "", members });
    const target = { groupId: group.id, memberId: author.id, ownerScope };
    groups.ensureMemberBinding(target);
    const bind = () => {
      const parent = ownSession(f);
      sessions.setPermissionMode(parent.sessionKey, "full-access");
      groups.bindSession({ ...target, sessionKey: parent.sessionKey });
      return parent.sessionKey;
    };
    const raw = bind();
    groups.publishCronReply({
      target,
      profileId: f.profile.id,
      jobId: id(),
      runId: id(),
      text: "Public report.",
    });
    const message = groups.listMessages({ groupId: group.id }).messages.at(-1);
    const view = await rpc(f, "group.get", { groupId: group.id });
    const sessionKey = view.members[0].backgroundChatKey;
    assert.ok(sessionKey && !sessionKey.includes(raw));
    const input = {
      sessionKey,
      operationId: id(),
      selectedText: "Public",
      message: "Question",
      selection: { eventId: message.id, part: 0, start: 0, end: 6 },
    };
    return { group, target, input, bind, raw };
  };
  const first = await setup(),
    second = await setup();
  const ask = (input) => rpc(f, "background.chat.start", input);
  const { input, target, raw } = first;
  for (const sessionKey of [
    raw,
    second.input.sessionKey,
    input.sessionKey.replace(target.ownerScope, "ga1:" + id()),
  ]) {
    await expectCode(ask({ ...input, sessionKey }), "BACKGROUND_TASK_SOURCE_REQUIRED");
  }
  const { task: started } = await ask(input);
  const child = await childRun(f, started.taskId);
  assert.equal(child.profileId, f.profile.id);
  assert.equal(sessions.getSession(child.sourceId).permissionMode, "request-approval");
  const detail = (sessionKey) =>
    rpc(f, "background.task.get", { sessionKey, taskId: started.taskId });
  await expectCode(detail(second.input.sessionKey), "BACKGROUND_TASK_NOT_FOUND");
  await expectCode(detail(raw), "BACKGROUND_TASK_SOURCE_REQUIRED");
  groups.resetSession(target);
  assert.notEqual(first.bind(), raw);
  assert.equal((await ask(input)).task.taskId, started.taskId);
  await background.recover();
  assert.equal((await detail(input.sessionKey)).task.taskId, started.taskId);
  const verifyStop = async (run, taskId) => {
    await waitUntil(
      () => hostFor(f, run).turnInterruptCalls > 0 || task(f, taskId).closedReason,
      "group stop",
      TIMEOUT,
    );
    await interrupt(f, run).catch(() => {});
    await waitUntil(
      () => task(f, taskId).closedReason === "source_deleted",
      "closed after removal",
      TIMEOUT,
    );
    assert.equal(task(f, taskId).generations.at(-1).report.state, "withheld");
  };
  await rpc(f, "group.members.remove", {
    groupId: target.groupId,
    memberId: target.memberId,
    expectedRosterRevision: first.group.rosterRevision,
  });
  await verifyStop(child, started.taskId);
  await expectCode(detail(input.sessionKey), "BACKGROUND_TASK_SOURCE_REQUIRED");
  const other = (await ask(second.input)).task;
  const otherRun = await childRun(f, other.taskId);
  await rpc(f, "group.delete", {
    groupId: second.group.id,
    expectedMetadataRevision: second.group.metadataRevision,
  });
  await verifyStop(otherRun, other.taskId);
});

test("a selected excerpt starts a background chat while revoked history stays filtered", {
  timeout: 60000,
}, async (t) => {
  const f = await open(t, { serviceOptions: { memoryCore: true } });
  const source = ownSession(f);
  const parent = await f.send(source.sessionKey, "reference-question", "VISIBLE_USER_CONTEXT");
  await f.complete(parent, "Initial answer.");
  const { transcriptStore, backgroundTaskService } = f.service;
  const appendAnswer = (text) =>
    transcriptStore.appendEvent({
      profileId: source.profileId,
      sessionId: source.id,
      id: crypto.randomUUID(),
      runId: parent.id,
      kind: "assistant",
      occurredAt: Date.now(),
      content: { text, phase: "final_answer" },
    });
  const withheld = appendAnswer("UNATTRIBUTED_PRIOR_HISTORY");
  const selectedText = "EXPLICITLY_SELECTED_EXCERPT";
  const anchor = appendAnswer(selectedText + " UNSELECTED_SOURCE_DETAILS");
  const policy = backgroundTaskService.recallPolicy;
  policy.recordReason({
    profileId: source.profileId,
    reason: "legacy_unknown",
    operationId: "older-memory-removal",
    item: {
      id: "older-memory",
      profileId: source.profileId,
      content: "An unrelated withdrawn memory.",
      sourceRefs: [],
    },
  });
  const view = policy.snapshot(source.profileId);
  assert.equal(
    view.isEventVisible(anchor),
    false,
    "the source remains excluded from automatic history",
  );
  assert.equal(view.isEventVisible(withheld), false);
  const result = await rpc(f, "background.chat.start", {
    sessionKey: source.sessionKey,
    operationId: "ask-explicitly",
    selection: { eventId: anchor.id, part: 0, start: 0, end: selectedText.length },
    selectedText,
    message: "NEW_QUESTION",
  });
  const child = await childRun(f, result.task.taskId);
  const prompt = f.service.backgroundTaskStore.readPrompt(result.task.taskId, 1);
  assert.match(prompt, /EXPLICITLY_SELECTED_EXCERPT/u);
  assert.match(prompt, /NEW_QUESTION/u);
  assert.match(prompt, /VISIBLE_USER_CONTEXT/u);
  assert.doesNotMatch(prompt, /UNATTRIBUTED_PRIOR_HISTORY|UNSELECTED_SOURCE_DETAILS/u);
  await f.complete(child, "The explicitly selected excerpt can be discussed privately.");
});

test("a background report keeps an explicitly sent Page revision alongside the final draft", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const source = ownSession(f);
  const parent = await f.send(source.sessionKey, "page-report", "对比两版行程。");
  const { task } = await callTool(f, parent, "background_task_start", {
    brief: "修改行程并重发第一版。",
  });
  await f.complete(parent, "正在整理。");
  const child = await childRun(f, task.taskId);
  const { publishPage } = require("./shoggoth-background-task-preview.cjs");
  const pageId = "trip-report";
  await publishPage(f, child, pageId, "初稿");
  const latest = await publishPage(f, child, pageId, "修订稿");
  const original = await callTool(f, child, "page_send", { pageId, revision: 1 });
  await f.complete(child, "两版行程已整理好。");
  const [report] = await delivered(f, source);
  assert.deepEqual(f.service.backgroundTaskService.reportPageParts(source, report), [
    latest,
    original.part,
  ]);
});

test("a background chat accepts only a valid Page publication in its own source conversation", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const source = ownSession(f);
  const parent = await f.send(source.sessionKey, "page-request", "PAGE_REQUEST_CONTEXT");
  const page = await callTool(f, parent, "page_write", {
    source: `
    import { Page, Section, Text } from "shoggoth/page";
    export default function Report() {
      return <Page title="行程报告" width="wide" lang="zh-Hans">
        <Section heading="路线"><Text>赛里木湖 UNSELECTED_PAGE_BODY</Text></Section>
      </Page>;
    }
  `,
  });
  assert.equal(page.publishedInChat, true);
  await f.complete(parent, "AFTER_PAGE_PUBLICATION");
  const { transcriptStore, backgroundTaskStore } = f.service;
  const anchor = transcriptStore.getEvent(source.profileId, source.id, page.part.sourceEventId);
  const selectedText = "赛里木湖";
  const ask = (eventId, sessionKey = source.sessionKey) =>
    rpc(f, "background.chat.start", {
      sessionKey,
      operationId: crypto.randomUUID(),
      selectedText,
      message: "建议停留多久？",
      selection: { eventId, part: 0, start: 0, end: selectedText.length },
    });
  await expectCode(ask(anchor.id, ownSession(f).sessionKey), "BACKGROUND_TASK_SOURCE_REQUIRED");
  await expectCode(ask("missing-page-event"), "BACKGROUND_TASK_SOURCE_REQUIRED");
  for (const { contextExcluded, ...overrides } of [
    { origin: "other" },
    { pageArtifact: null },
    { pageArtifact: page.part },
    { contextExcluded: true },
    { phase: "commentary" },
    { transcriptType: "interaction.response" },
  ]) {
    const id = crypto.randomUUID();
    transcriptStore.appendEvent({
      profileId: source.profileId,
      sessionId: source.id,
      id,
      runId: parent.id,
      kind: "artifact",
      occurredAt: Date.now(),
      contextExcluded: Boolean(contextExcluded),
      content: {
        ...anchor.content,
        pageArtifact: { ...page.part, sourceEventId: id },
        ...overrides,
      },
    });
    await expectCode(ask(id), "BACKGROUND_TASK_SOURCE_REQUIRED");
  }
  const { task: started } = await ask(anchor.id);
  assert.deepEqual(started.selection, {
    eventId: anchor.id,
    part: 0,
    start: 0,
    end: selectedText.length,
  });
  const child = await childRun(f, started.taskId);
  const prompt = backgroundTaskStore.readPrompt(started.taskId, 1);
  assert.match(prompt, /赛里木湖/u);
  assert.match(prompt, /建议停留多久？/u);
  assert.match(prompt, /PAGE_REQUEST_CONTEXT/u);
  assert.doesNotMatch(prompt, /UNSELECTED_PAGE_BODY|AFTER_PAGE_PUBLICATION/u);
  await f.complete(child, "建议至少半天。");
});

test("a background chat sends its first turn to the source conversation's selected model provider", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t);
  const { productStore, secretStore, chatSessionStore, transcriptStore } = f.service;
  const model = "deepseek-v4.1-flash";
  await secretStore.put("fixture-volcengine", "local-fixture-key", { kind: "custom-responses" });
  const provider = productStore.putModelProvider({
    id: "volcengine",
    kind: "custom-responses",
    name: "Volcengine",
    baseUrl: "https://volcengine.invalid/v1",
    model,
    models: [model],
    credentialRef: "fixture-volcengine",
    headers: null,
    awsRegion: null,
    awsProfile: null,
    validationStatus: "protocol_valid",
  });
  const parent = ownSession(f);
  const source = chatSessionStore.switchRuntime(parent.sessionKey, {
    bindingId: parent.runtimeBindingId,
    revision: parent.revision,
    model,
    modelProviderRef: provider.id,
    modelSettings: { thinkingLevel: "max", serviceTier: null },
  });
  const parentRun = await f.send(source.sessionKey, "provider-parent", "What's new?");
  await f.complete(parentRun, "The feature is GA.");
  const anchor = transcriptStore
    .listEvents(source.profileId, source.id)
    .findLast((event) => event.kind === "assistant");
  const started = await rpc(f, "background.chat.start", {
    sessionKey: source.sessionKey,
    operationId: "provider-child",
    selection: { eventId: anchor.id, part: 0, start: 15, end: 17 },
    selectedText: "GA",
    message: "GA是什么意思",
  });
  const run = await childRun(f, started.task.taskId);
  const child = chatSessionStore.getSession(run.sourceId);
  assert.equal(child.modelProviderRef, provider.id);
  assert.equal(child.modelOverride, model);
  assert.deepEqual(child.modelSettings, source.modelSettings);
  assert.equal(child.runtimeModelSource.source, provider.id);
  const host = f.transport.hosts.get("codex");
  const { codexModelProvider } = require("../app/agent-service/codex-session-provider");
  assert.equal(
    host.lastThreadStartParams.config.model_provider,
    codexModelProvider(productStore, provider.id).configId,
  );
  assert.equal(host.lastTurnStartParams.model, model);
  await f.complete(run, "GA means Generally Available.");
});

test("selected text starts a private background conversation at the chosen event and never publishes a report", {
  timeout: 60000,
}, async (t) => {
  const f = await open(t);
  const source = ownSession(f);
  const early = await f.send(
    source.sessionKey,
    "early-reference",
    "The original decision was ORCHARD.",
  );
  await f.complete(early, "Earlier background information. ".repeat(1050));
  const first = await f.send(
    source.sessionKey,
    "anchor-question",
    "The earlier reference is APRICOT.",
  );
  await f.complete(first, "There are two matching phrases: repeat and repeat.");
  const events = () => f.service.transcriptStore.listEvents(source.profileId, source.id);
  const anchor = events().findLast(
    (event) => event.kind === "assistant" && event.content.text?.includes("repeat"),
  );
  assert.ok(anchor);
  const later = await f.send(source.sessionKey, "later", "EXCLUDED_LATER_TURN");
  await f.complete(later, "Later answer.");
  const selection = {
    eventId: anchor.id,
    part: 0,
    start: anchor.content.text.lastIndexOf("repeat"),
    end: anchor.content.text.lastIndexOf("repeat") + 6,
  };
  const input = {
    sessionKey: source.sessionKey,
    operationId: "ask-on-selection",
    selection,
    selectedText: "repeat",
    message: "PRIVATE_QUESTION",
  };
  const start = await rpc(f, "background.chat.start", input);
  assert.deepEqual(start.task.selection, selection);
  const id = start.task.taskId;
  assert.equal((await rpc(f, "background.chat.start", input)).task.taskId, id);
  await assert.rejects(
    rpc(f, "background.chat.start", { ...input, sessionKey: ownSession(f).sessionKey }),
  );
  const child = await childRun(f, id);
  const prompt = f.service.backgroundTaskStore.readPrompt(id, 1);
  assert.match(prompt, /Earlier conversation recap[\s\S]*ORCHARD/u);
  assert.match(prompt, /APRICOT/u);
  assert.match(prompt, /PRIVATE_QUESTION/u);
  assert.doesNotMatch(prompt, /EXCLUDED_LATER_TURN/u);
  const whileRunning = await f.send(source.sessionKey, "parent-concurrent", "Hello again.");
  assert.equal(whileRunning.status, "running");
  const { tasks } = await callTool(f, whileRunning, "background_task_get", {});
  assert.ok(!tasks.some((task) => task.taskId === id));
  await f.complete(whileRunning, "Parent still independent.");
  await f.complete(child, "PRIVATE_ANSWER_1");
  await waitUntil(
    () => task(f, id).generations[0].report.state === "withheld",
    "private receipt",
    TIMEOUT,
  );
  await rpc(f, "background.task.send", {
    sessionKey: source.sessionKey,
    taskId: id,
    operationId: "again",
    message: "PRIVATE_FOLLOWUP",
  });
  const second = await childRun(f, id);
  assert.equal(second.sourceId, child.sourceId);
  const memory = f.service.mcpProductToolController.conversationMemoryService;
  assert.throws(() => memory.bind("memory_save", { scope: "user" }, second), {
    code: "MCP_TOOL_FORBIDDEN",
  });
  await f.complete(second, "PRIVATE_ANSWER_2");
  await waitUntil(
    () => task(f, id).generations[1].report.state === "withheld",
    "private follow-up",
    TIMEOUT,
  );
  await f.service.backgroundTaskService.recover();
  const detail = await rpc(f, "background.task.get", { sessionKey: source.sessionKey, taskId: id });
  assert.equal(detail.selectedText, "repeat");
  assert.equal(detail.messages[0].text, "PRIVATE_QUESTION");
  assert.match(JSON.stringify(detail.messages), /PRIVATE_ANSWER_2/u);
  const childSession = f.service.chatSessionStore.getSession(child.sourceId);
  assert.throws(
    () =>
      f.service.conversationRecallService.scanEligibleSession({
        profileId: source.profileId,
        sessionId: childSession.id,
      }),
    { code: "CONVERSATION_EVENT_NOT_FOUND" },
  );
  assert.doesNotMatch(JSON.stringify(events()), /PRIVATE_|backgroundTaskReport/u);
  const last = await f.send(
    source.sessionKey,
    "parent-after-private",
    "Tell me what we discussed here.",
  );
  const host = f.transport.hosts.get("codex");
  assert.equal(host.lastTurnStartParams.clientUserMessageId, "parent-after-private");
  assert.doesNotMatch(
    JSON.stringify([host.lastTurnStartParams, host.lastInjectedItems]),
    /PRIVATE_/u,
  );
  const matches = await callTool(f, last, "conversation_search", {
    source: "chat",
    sourceId: last.sourceId,
    query: "PRIVATE_ANSWER_2",
  });
  assert.equal(
    matches.results.some((row) => row.sessionId === childSession.id),
    false,
  );
  assert.doesNotMatch(JSON.stringify(matches.results), /PRIVATE_ANSWER_2|PRIVATE_FOLLOWUP/u);
  await f.complete(last, "Done.");
});

test("a failed private Grok turn can continue with memory enabled; a rejected follow-up never acknowledges delivery", {
  timeout: 60_000,
}, async (t) => {
  const f = await open(t, {
    serviceOptions: {
      memoryCore: true,
      grokMemoryImport: false,
      memoryCoreConfig: {
        memory: { search: { provider: "none" } },
        plugins: { entries: { "active-memory": { enabled: false } } },
      },
    },
  });
  const { productStore, chatSessionStore, transcriptStore, backgroundTaskService, memoryEngine } =
    f.service;
  productStore.addAgentRuntimeBinding(
    f.profile.id,
    { runtime: "grok-build", runtimeAccountId: accountIds["grok-build"] },
    { operationId: "bind-grok" },
  );
  const source = ownSession(f);
  chatSessionStore.switchRuntime(source.sessionKey, {
    bindingId: f.binding("grok-build").id,
    revision: source.revision,
  });
  const parent = await f.send(source.sessionKey, "source", "Who posted the update?");
  await f.complete(parent, "Tibo posted the update.");
  const anchor = transcriptStore
    .listEvents(source.profileId, source.id)
    .findLast((event) => event.kind === "assistant");
  const { task: opened } = await rpc(f, "background.chat.start", {
    sessionKey: source.sessionKey,
    operationId: "ask-about-tibo",
    selection: { eventId: anchor.id, part: 0, start: 0, end: 4 },
    selectedText: "Tibo",
    message: "Who is this?",
  });
  const first = await childRun(f, opened.taskId);
  assert.equal(first.runtimeSessionRef.runtime, "grok-build");
  const raw = hostFor(f, first);
  const thread = raw.threads.find((item) => item.id === first.runtimeSessionRef.sessionId);
  const turn = thread.turns.find((item) => item.id === first.runtimeTurnRef.turnId);
  turn.status = "failed";
  turn.error = { message: "No space left on device" };
  raw.emit({
    known: true,
    type: "complete",
    method: "turn/completed",
    threadId: thread.id,
    turnId: turn.id,
    status: "failed",
  });
  await waitUntil(
    () => task(f, opened.taskId).generations[0].terminal?.status === "failed",
    "first turn failed",
    TIMEOUT,
  );

  const child = chatSessionStore.getSession(first.sourceId);
  const sources = memoryEngine.host(source.profileId).sessions;
  assert.ok(sources.list(source.profileId).some((session) => session.id === source.id));
  assert.ok(!sources.list(source.profileId).some((session) => session.id === child.id));
  assert.throws(() => sources.read(source.profileId, child.id), { code: "MEMORY_SESSION_REVOKED" });
  const send = (operationId) =>
    rpc(f, "background.task.send", {
      sessionKey: source.sessionKey,
      taskId: opened.taskId,
      operationId,
      message: "Please continue.",
    });
  const getChat = backgroundTaskService.getChat;
  backgroundTaskService.getChat = () => ({
    handle() {
      throw Object.assign(new Error("Fixture rejection"), { admissionAccepted: false });
    },
  });
  try {
    await expectCode(send("rejected"), "BACKGROUND_TASK_SEND_REJECTED");
  } finally {
    backgroundTaskService.getChat = getChat;
  }
  assert.equal(task(f, opened.taskId).generations[1].runId, null);

  assert.equal((await send("retry")).delivered, "new_run");
  const next = await childRun(f, opened.taskId);
  assert.equal(next.sourceId, child.sessionKey);
  assert.equal(next.runtimeSessionRef.sessionId, first.runtimeSessionRef.sessionId);
  await f.complete(next, "Continued in the same conversation.");
  await expectCode(send("rejected"), "BACKGROUND_TASK_SEND_REJECTED");
  assert.equal((await send("retry")).delivered, "new_run");
  assert.equal(task(f, opened.taskId).generations.length, 3);
  assert.equal(
    transcriptStore
      .listEvents(source.profileId, child.id)
      .filter((event) => event.kind === "user" && event.content.text === "Please continue.").length,
    1,
  );
});
