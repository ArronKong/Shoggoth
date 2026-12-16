"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { runtimeHandleV1 } = require("../app/agent-service/runtime-handle-v1");
const { createAcpHandle } = require("../app/agent-service/runtime-acp-handle");
const { validApprovalRecoveryTrace } = require("../app/agent-service/runtime-approval-recovery");
const {
  runtimeOperationSupport,
  assertRuntimeOperation,
} = require("../app/agent-service/runtime-capability-evidence");
const { supports } = require("../app/agent-service/runtime-support");
const { createWorkDispatcher } = require("../app/agent-service/work-run");
const { RuntimeAccountAdmission } = require("../app/agent-service/runtime-account-admission");
const {
  RUNTIME_ACCOUNT_RUNTIMES,
  DEFAULT_RUNTIME_ACCOUNTS,
} = require("../app/agent-service/runtime-account");
const {
  openFixture,
  sendAndDrain,
  createRealTransportHost,
  recoveryStore,
  waitUntil,
  SESSION_KEY,
} = require("./shoggoth-work-run-coordinator-unit.cjs");

const hash = (value) => createHash("sha256").update(value).digest("hex");
const unsupported = { code: "RUNTIME_CAPABILITY_UNSUPPORTED" };
const policy = { approvalPolicy: "on-request", sandbox: "workspace-write" };

function sample(runtime = "codex") {
  const frozen = {
    runtime,
    ...Object.fromEntries(
      [
        "executable",
        "adapter",
        "binding",
        "workspace",
        "owner",
        "call",
        "tool",
        "toolVersion",
        "arguments",
        "writeTarget",
        "authorization",
        "credential",
        "policy",
      ].map((key) => [key, hash(key)]),
    ),
  };
  const attempt = (name) =>
    Object.fromEntries(
      ["run", "instance", "attempt", "request"].map((key) => [key, hash(name + key)]),
    );
  const old = attempt("old"),
    next = attempt("new");
  return [
    { event: "suspended", ...old, ...frozen, dispatch: "not_started" },
    {
      event: "terminated",
      ...old,
      process: "exited",
      callback: "revoked",
      dispatch: "not_started",
    },
    {
      event: "released",
      run: old.run,
      workspace: frozen.workspace,
      writers: "drained",
      account: "released",
    },
    {
      event: "otherCompleted",
      run: hash("peer"),
      workspace: frozen.workspace,
      writes: "completed",
    },
    {
      event: "readmitted",
      ...next,
      workspace: frozen.workspace,
      account: "admitted",
      dispatcher: "admitted",
    },
    { event: "revalidated", ...next, ...frozen, access: "authorized" },
    { event: "restored", ...next, ...frozen, claim: "consumed", dispatch: "once" },
  ];
}

async function isolatedAdapter(t, binding, trace) {
  const terminated = Promise.withResolvers();
  t.after(async () => {
    terminated.resolve();
    await Promise.resolve();
  });
  const host = {
    ...binding,
    terminated: terminated.promise,
    nativeApprovalsAvailable: true,
    runtimeIdentity: { digest: trace[0].executable },
    permissionPolicy: policy,
    agentCapabilities: {
      loadSession: true,
      sessionCapabilities: { resume: {} },
      approvalRecovery: true,
      trace,
    },
  };
  const noDispatch = () => assert.fail("A capability check cannot invoke the host");
  if (binding.runtime === "ext-acp") {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "approval-acp-")));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const rpc = {
      subscribe() {},
      registerServerRequestHandler() {},
      async request(method) {
        assert.equal(method, "initialize");
        return { protocolVersion: 1, agentCapabilities: host.agentCapabilities };
      },
    };
    return createAcpHandle({
      binding,
      rpc,
      home: root,
      workspace: root,
      stateDir: root,
      trustedRoot: root,
      stop: noDispatch,
      terminated: terminated.promise,
      host: { ...host, transport: "acp", acpBridge: { registerServerRequestHandler: noDispatch } },
    });
  }
  const adapter = require("../app/agent-service/" + binding.runtime + "-runtime-adapter");
  const Adapter = adapter[Object.keys(adapter).find((name) => name.endsWith("RuntimeAdapter"))];
  const pool = { get: async () => host, stop: noDispatch, stopAll: noDispatch };
  return new Adapter({ runtimePool: pool }).acquire(binding);
}

for (const runtime of [...RUNTIME_ACCOUNT_RUNTIMES, "ext-acp"]) {
  test(
    runtime +
      " V1 session resume, interruption and server requests cannot authorize deferred tool calls",
    async (t) => {
      const trace = sample(runtime);
      assert.ok(validApprovalRecoveryTrace(trace));
      const binding = { runtime, runtimeProfileId: "profile", runtimeAccountId: "account" };
      const raw = await isolatedAdapter(t, binding, trace);
      const handle = runtimeHandleV1(raw, binding);
      const evidence = handle.capabilityEvidence;
      assert.equal(handle.capabilities.serverRequests, true);
      assert.equal(handle.capabilities["turn.interrupt"], true);
      assert.equal(runtimeOperationSupport(evidence, "resume").supported, true);
      assert.equal(runtimeOperationSupport(evidence, "approvalRecovery").supported, false);
      assert.throws(() => assertRuntimeOperation(handle, "approvalRecovery"), unsupported);
      const forged = { ...structuredClone(evidence), approvalRecovery: true, trace };
      for (const key of runtimeOperationSupport(evidence, "approvalRecovery").missing) {
        forged.observations[key] = { state: "supported", source: "adapter-contract" };
      }
      assert.equal(runtimeOperationSupport(forged, "approvalRecovery").supported, false);
      assert.throws(
        () => assertRuntimeOperation({ capabilityEvidence: forged }, "approvalRecovery"),
        unsupported,
      );
    },
  );
}

test("legacy handles keep existing behavior but cannot opt into approval recovery without evidence", () => {
  assert.doesNotThrow(() => assertRuntimeOperation({}, "chat"));
  assert.throws(() => assertRuntimeOperation({}, "approvalRecovery"), unsupported);
  const input = {
    binding: { enabled: true, runtime: "codex" },
    facts: { installed: true, authenticated: true, permissionEnforcementProven: true },
    requirements: { permissionPolicy: policy, workspace: process.cwd() },
  };
  assert.equal(supports(input).supported, true);
  input.requirements.operation = "approvalRecovery";
  assert.deepEqual(supports(input), { supported: false, ...unsupported });
});

test("conformance needs termination before lock release, distinct readmission and one exactly matching call", () => {
  for (const [i, event] of sample().entries()) {
    const missing = sample();
    missing.splice(i, 1);
    assert.equal(validApprovalRecoveryTrace(missing), false);
    const swapped = sample(),
      other = (i + 1) % swapped.length;
    [swapped[i], swapped[other]] = [swapped[other], swapped[i]];
    assert.equal(validApprovalRecoveryTrace(swapped), false);
    for (const key of Object.keys(event)) {
      const changed = sample();
      changed[i][key] = i === 3 && key === "run" ? changed[0].run : hash("changed");
      assert.equal(validApprovalRecoveryTrace(changed), false, event.event + "." + key);
    }
  }
  for (const process of ["running", "paused", "interrupted", "unknown"]) {
    const trace = sample();
    trace[1].process = process;
    assert.equal(validApprovalRecoveryTrace(trace), false);
  }
  for (const key of ["instance", "run", "attempt", "request"]) {
    const reused = sample();
    for (const step of reused.slice(4)) step[key] = reused[0][key];
    assert.equal(validApprovalRecoveryTrace(reused), false);
  }
  const callback = sample(),
    getter = sample(),
    proxy = sample();
  let invoked = false;
  callback[0].resolveResponse = () => {
    invoked = true;
  };
  Object.defineProperty(getter[1], "callback", {
    get() {
      invoked = true;
      return "revoked";
    },
  });
  proxy[6] = new Proxy(proxy[6], {
    get() {
      invoked = true;
    },
  });
  assert.equal(validApprovalRecoveryTrace(callback), false);
  assert.equal(validApprovalRecoveryTrace(getter), false);
  assert.equal(validApprovalRecoveryTrace(proxy), false);
  assert.equal(invoked, false);
});

test("waiting approvals and input retain actual WorkDispatcher writer and RuntimeAccountAdmission capacity", () => {
  const runs = new Map();
  const dispatcher = createWorkDispatcher({
    store: {
      getAgentProfile: () => ({
        enabled: true,
        concurrency: { maxActive: 2, maxWorkspaceWrites: 2 },
      }),
      getWorkRun: (id) => runs.get(id),
      listWorkRuns: () => [...runs.values()],
      putWorkRun: (run) => {
        runs.set(run.id, run);
        return run;
      },
      getWorkRunByIdempotencyKey: () => null,
      recoverActiveRunAfterServiceRestart: () => assert.fail(),
    },
  });
  const account = DEFAULT_RUNTIME_ACCOUNTS.find((row) => row.runtime === "codex");
  const admission = new RuntimeAccountAdmission({
    runtimeAccountLookup: () => account,
    resolveMaxActive: () => 1,
  });
  const slot = (runId) => ({ runId, runtimeAccountId: account.id });
  for (const id of ["first", "peer"])
    dispatcher.enqueue({
      id,
      idempotencyKey: id,
      source: "chat",
      sourceId: id,
      profileId: "profile",
      workspace: process.cwd(),
    });
  assert.equal(admission.admit(slot("first")).disposition, "started");
  assert.equal(dispatcher.admit("first").disposition, "started");
  dispatcher.transition("first", "running");
  for (const status of ["waiting_approval", "waiting_input", "running"]) {
    dispatcher.transition("first", status, { waitingRequestId: "request" });
    assert.throws(() => assertRuntimeOperation({}, "approvalRecovery"), unsupported);
    assert.throws(() => dispatcher.requeueBeforeDispatch("first"), {
      code: "WORK_RUN_REQUEUE_UNSAFE",
    });
    assert.equal(dispatcher.admit("peer").reason, "WORKSPACE_WRITE_BUSY");
    assert.equal(admission.admit(slot("peer")).reason, "RUNTIME_ACCOUNT_ACTIVE_LIMIT");
  }
  dispatcher.transition("first", "completed");
  admission.release(slot("first"));
  assert.equal(admission.admit(slot("peer")).disposition, "started");
  assert.equal(dispatcher.admit("peer").disposition, "started");
});

test("a pending callback cannot be answered after Coordinator restart or reconstructed from execution history", async () => {
  const store = recoveryStore();
  const first = await openFixture({ runExecutionStore: store });
  const { ack } = await sendAndDrain(first);
  const run = first.coordinator.getRun(ack.run.id);
  const response = first.host.request(
    "item/commandExecution/requestApproval",
    {
      threadId: run.runtimeSessionRef.sessionId,
      turnId: run.runtimeTurnRef.turnId,
      itemId: "fixture-item",
      command: "fixture-only",
      cwd: run.workspace,
    },
    "old-transport-id",
  );
  const pending = first.coordinator.getRun(run.id);
  assert.equal(pending.status, "waiting_approval");
  assert.ok(store.records.has(run.id));
  assert.doesNotMatch(
    JSON.stringify(store.records.get(run.id)),
    /fixture-only|old-transport-id|resolveResponse/,
  );
  await first.coordinator.close();
  assert.deepEqual(await response, { decision: "cancel" });
  const next = await openFixture({
    runExecutionStore: store,
    dispatcher: first.dispatcher,
    inbox: first.inbox,
    sessions: first.sessions,
    threads: structuredClone(first.host.threads),
  });
  try {
    await assert.rejects(
      next.coordinator.respondApproval({
        operationId: "old-answer",
        runId: run.id,
        requestId: pending.waitingRequestId,
        choice: "once",
      }),
    );
    assert.equal(next.host.turnStartCalls, 0);
    assert.equal(next.coordinator.getMemoryStats().pendingRequests, 0);
  } finally {
    await next.coordinator.close();
  }
});

test("isolated Codex RPC child keeps the live approval until its own response, never a new turn", async () => {
  const transport = createRealTransportHost({
    serverRequestTimeoutMs: 5000,
    fixturePath: path.join(__dirname, "fixtures", "codex-host-isolation-fake.cjs"),
  });
  let value;
  try {
    await transport.host.initialize();
    value = await openFixture({ host: transport.host, sandbox: "read-only" });
    const { coordinator } = value;
    const { run } = await coordinator.send({
      operationId: "rpc-approval",
      prompt: "fixture",
      sessionKey: SESSION_KEY,
    });
    const current = () => coordinator.getRun(run.id);
    await waitUntil(() => current().status === "waiting_approval", 3000, "approval");
    const pending = current();
    assert.throws(() => assertRuntimeOperation(transport.host, "approvalRecovery"), unsupported);
    assert.equal(current().status, "waiting_approval");
    assert.equal(fs.existsSync(transport.responsePath), false);
    await coordinator.respondApproval({
      operationId: "decline",
      runId: run.id,
      requestId: pending.waitingRequestId,
      choice: "deny",
    });
    await waitUntil(
      () =>
        fs.existsSync(transport.responsePath) &&
        fs.readFileSync(transport.responsePath, "utf8").endsWith("\n"),
      2000,
      "approval receipt",
    );
    const reply = JSON.parse(fs.readFileSync(transport.responsePath, "utf8"));
    assert.equal(reply.id, "raw-request-1");
    assert.equal(reply.turnId, pending.runtimeTurnRef.turnId);
    assert.deepEqual(reply.result, { decision: "decline" });
    assert.equal(current().status, "running");
    assert.deepEqual(current().runtimeTurnRef, pending.runtimeTurnRef);
  } finally {
    await value?.coordinator.close();
    await transport.close();
  }
});

// These tests exercise Service intent storage, never runtime capability
// evidence. Only the native fixture crosses the Pi process boundary.
function deferredFixture(t) {
  const { DeferredApprovalBroker } = require("../app/agent-service/deferred-approval-broker");
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-deferred-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = { trustedRoot: root, stateDir: path.join(root, "state") };
  const state = { version: "a", phase: "running", now: 1000, dispatches: 0, alive: true };
  const intent = { runId: "run", tool: "fixture", text: "isolated" };
  const data = new Map();
  const cryptoBroker = {
    async encrypt(bytes) {
      const id = hash(bytes);
      data.set(id, Buffer.from(bytes));
      return Buffer.from(id);
    },
    async decrypt(bytes) {
      return Buffer.from(data.get(bytes.toString()));
    },
  };
  const make = () =>
    new DeferredApprovalBroker({
      paths,
      cryptoBroker,
      now: () => state.now,
      timeoutMs: 50,
      assertOpen: () => assert.equal(state.alive, true),
      adapter: {
        version: state.version,
        check(value, phase) {
          assert.deepEqual(value, intent);
          assert.equal(state.phase, phase);
        },
        display(value) {
          return { argumentsPreview: value.text };
        },
        async restore(value, confirm, consume) {
          await confirm();
          consume();
          state.dispatches++;
          throw new Error("ambiguous result");
        },
      },
    });
  const broker = make();
  const publish = async () => {
    await broker.prepare(intent);
    assert.deepEqual(broker.list(), []);
    broker.stopped(intent.runId);
    assert.deepEqual(broker.list(), []);
    state.phase = "completed";
    broker.released(intent.runId);
    const [{ requestId, argumentDigest }] = broker.list();
    return { requestId, argumentDigest, approved: true };
  };
  return { state, broker, make, publish, intent };
}

test("deferred intent requires process settlement, completed Run, exact adapter version and fresh desktop authority", async (t) => {
  const { state, broker, make, publish } = deferredFixture(t);
  const params = await publish();
  await assert.rejects(broker.resolve(params));
  await assert.rejects(broker.resolve(params, async () => false));
  await assert.rejects(
    broker.resolve(params, async (consume) => {
      if (consume) throw new Error("view closed");
      return true;
    }),
  );
  assert.equal(state.dispatches, 0);
  await broker.close();
  state.version = "b";
  const changed = make();
  await changed.open();
  assert.deepEqual(changed.list(), []);
  await changed.close();
});

test("a canceled Run or a close while a decision is in flight cannot authorize a write", async (t) => {
  const { state, broker, intent } = deferredFixture(t);
  await broker.prepare(intent);
  broker.stopped(intent.runId);
  state.phase = "canceled";
  broker.released(intent.runId);
  assert.deepEqual(broker.list(), []);
  state.phase = "running";
  await broker.prepare(intent);
  broker.stopped(intent.runId);
  state.phase = "completed";
  broker.released(intent.runId);
  const [entry] = broker.list();
  const response = broker.resolve({ ...entry, approved: true }, async () => true);
  const stopped = broker.close();
  await assert.rejects(response);
  await stopped;
  assert.equal(state.dispatches, 0);
});

test("an ambiguous dispatch is consumed before side effects and never retried on restart", async (t) => {
  const { state, broker, make, publish } = deferredFixture(t);
  const params = await publish();
  await assert.rejects(
    broker.resolve(params, async () => true),
    /ambiguous result/,
  );
  await assert.rejects(broker.resolve(params, async () => true));
  assert.equal(state.dispatches, 1);
  await broker.close();
  const next = make();
  await next.open();
  assert.deepEqual(next.list(), []);
  await next.close();
});

test("approval expiry and on-disk substitution between verification and claim both abort dispatch", async (t) => {
  for (const expire of [true, false]) {
    const { state, broker, publish } = deferredFixture(t);
    const params = await publish();
    await assert.rejects(
      broker.resolve(params, async (consume) => {
        if (!consume) return true;
        if (expire) state.now += 51;
        else fs.writeFileSync(path.join(broker.dir, fs.readdirSync(broker.dir)[0]), "changed");
        return true;
      }),
    );
    assert.equal(state.dispatches, 0);
    await broker.close();
  }
});

test("OpenCode matches a single native Write and requires the same explicit rejection after abort", () => {
  const { matchWrite } = require("../app/agent-service/opencode-deferred-write");
  const workspace = "/private/tmp/fixture",
    filePath = workspace + "/note.txt",
    content = "hello\n";
  const active = { messageId: "msg_user", sessionId: "ses_a", model: "fixture/model" };
  const request = {
    id: "per_123",
    permission: "edit",
    sessionID: "ses_a",
    patterns: ["note.txt"],
    tool: { messageID: "msg_agent", callID: "call_a" },
    metadata: {
      filepath: filePath,
      diff:
        "Index: " +
        filePath +
        "\n" +
        "=".repeat(67) +
        "\n--- " +
        filePath +
        "\n+++ " +
        filePath +
        "\n@@ -0,0 +1,1 @@\n+hello\n",
    },
  };
  const messages = [
    { info: { role: "user", id: active.messageId, sessionID: active.sessionId }, parts: [] },
    {
      info: {
        role: "assistant",
        id: "msg_agent",
        parentID: active.messageId,
        sessionID: "ses_a",
        agent: "build",
        path: { cwd: workspace, root: workspace },
        providerID: "fixture",
        modelID: "model",
      },
      parts: [
        {
          type: "tool",
          tool: "write",
          messageID: "msg_agent",
          sessionID: "ses_a",
          callID: "call_a",
          id: "part_a",
          state: { status: "running", input: { filePath, content } },
        },
      ],
    },
  ];
  const call = matchWrite(request, messages, active, workspace);
  assert.deepEqual(call.args, { file_path: filePath, content });
  assert.equal(call.model, "fixture/model");
  assert.equal(matchWrite(request, messages, active, workspace, true), null);
  for (const mutate of [
    (r) => {
      r.tool.callID = "other";
    },
    (r) => {
      r.tool.messageID = "other";
    },
    (r) => {
      r.sessionID = "other";
    },
    (r) => {
      r.metadata.diff += "+hidden\n";
    },
    (r) => {
      r.patterns.push("*");
    },
    (_, p) => {
      p.tool = "edit";
    },
    (_, p) => {
      p.state.input.content += "changed";
    },
    (_, p) => {
      p.state.input.filePath = workspace + "/changed.txt";
    },
    (_, p) => {
      p.state.input.overwrite = true;
    },
    (_, p) => {
      p.state.status = "completed";
    },
    (_, p, m) => {
      m[1].parts.push(p);
    },
    (_, p, m) => {
      m[1].info.parentID = "other";
    },
    (_, p, m) => {
      m[1].info.modelID = "other";
    },
  ]) {
    const [r, m] = structuredClone([request, messages]);
    mutate(r, m[1].parts[0], m);
    assert.equal(matchWrite(r, m, active, workspace), null);
  }
  const state = messages[1].parts[0].state;
  state.status = "error";
  state.error = "Tool failed";
  assert.equal(matchWrite(request, messages, active, workspace, true), null);
  state.error = "The user rejected permission to use this specific tool call.";
  assert.deepEqual(matchWrite(request, messages, active, workspace, true), call);
});

test("a different executable, another runtime or a non-interactive OpenCode mode cannot opt into Write", async () => {
  const { verifiedBinary } = require("../app/agent-service/opencode-deferred-write");
  assert.equal(
    await verifiedBinary({
      fs,
      runtimeEnvironment: { binaryPath: __filename },
      assertRuntimeIdentityCurrent() {},
      runtimeIdentity: {},
    }),
    false,
  );
  const { createDeferredWrites } = require("../app/agent-service/pi-deferred-write");
  const { OpenCodeRuntimeHost } = require("../app/agent-service/opencode-runtime-host");
  const contract = {
    runId: "run",
    nativePermissionMode: "ask",
    permissionMode: "request-approval",
    permissionPolicy: { sandbox: "danger-full-access", approvalPolicy: "on-request" },
  };
  for (const [runtime, mode, enabled] of [
    ["codex", "request-approval", true],
    ["claude-code", "request-approval", true],
    ["opencode", "request-approval", false],
    ["opencode", "auto-review", true],
    ["opencode", "full-access", true],
  ]) {
    const broker = createDeferredWrites(
      { hookWorkspaceWriters: {} },
      { paths: { stateDir: os.tmpdir() }, pi: true, [runtime]: enabled },
      {},
    );
    const host = Object.assign(Object.create(OpenCodeRuntimeHost.prototype), {
      mcpExecutionRunId: "run",
    });
    broker.attach({ host }, { ...contract, runtime, permissionMode: mode });
    assert.equal(host.deferredWrite, undefined);
    await broker.close();
  }
});
