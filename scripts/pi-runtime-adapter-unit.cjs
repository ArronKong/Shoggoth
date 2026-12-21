#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough, Writable } = require("node:stream");
const { test } = require("node:test");

const ROOT = path.resolve(__dirname, "..");
const { PiRuntimeAdapter, PI_CAPABILITIES } = require(
  path.join(ROOT, "app", "agent-service", "pi-runtime-adapter.js"),
);
const { PiRuntimePool } = require(path.join(ROOT, "app", "agent-service", "pi-runtime-pool.js"));
const { PiRuntimeLedger, emptyPiUsage } = require(
  path.join(ROOT, "app", "agent-service", "pi-runtime-ledger.js"),
);
const { readRuntimeAuthenticationState } = require(
  path.join(ROOT, "app", "agent-service", "runtime-adapter.js"),
);
const { PiRpcJsonlDecoder, encodePiRpcCommand } = require(
  path.join(ROOT, "app", "agent-service", "pi-rpc-jsonl.js"),
);
const {
  DEFAULT_PI_PERMISSION_POLICY,
  buildPiRpcArgs,
  parsePiModelRef,
  parsePiVersion,
  preparePiHome,
  resolvePiLaunch,
} = require(path.join(ROOT, "app", "agent-service", "pi-runtime-paths.js"));
const { NATIVE_PI_RUNTIME_ACCOUNT_ID } = require(
  path.join(ROOT, "app", "agent-service", "runtime-account.js"),
);

const PI_BINDING = Object.freeze({
  runtime: "pi",
  runtimeProfileId: "pi-main",
  runtimeAccountId: NATIVE_PI_RUNTIME_ACCOUNT_ID,
});

let nextPid = 72_000;

class FakeChild extends EventEmitter {
  constructor(options = {}) {
    super();
    this.pid = nextPid += 1;
    this.stdout = new PassThrough();
    this.stderr = new PassThrough();
    this.closed = false;
    this.input = "";
    this.barrier = "";
    this.stdin = options.ignoreInput
      ? null
      : new Writable({
          write: (chunk, _encoding, callback) => {
            const text = chunk.toString("utf8");
            this.input += text;
            options.onInput?.(this, text);
            callback();
          },
          final: (callback) => {
            callback();
            options.onInputEnd?.(this);
          },
        });
    this.stdio = options.turn
      ? [
          this.stdin,
          this.stdout,
          this.stderr,
          new Writable({
            write: (chunk, _encoding, callback) => {
              this.barrier += chunk.toString("utf8");
              callback();
            },
          }),
        ]
      : [this.stdin, this.stdout, this.stderr];
  }

  send(message) {
    if (!this.closed) this.stdout.write(`${JSON.stringify(message)}\n`);
  }

  finish(code = 0, signal = null) {
    if (this.closed) return;
    this.closed = true;
    this.stdout.end();
    this.stderr.end();
    queueMicrotask(() => this.emit("close", code, signal));
  }

  kill(signal = "SIGTERM") {
    this.finish(signal === "SIGKILL" ? null : 0, signal);
    return true;
  }
}

function rpcModel() {
  return {
    id: "gpt-5.6",
    name: "GPT-5.6",
    api: "openai-responses",
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    reasoning: true,
    input: ["text", "image"],
    cost: { input: 1, output: 1, cacheRead: 1, cacheWrite: 1 },
    contextWindow: 128000,
    maxTokens: 32000,
  };
}

function rpcFixture(behavior = {}) {
  const trustedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-pi-"));
  fs.chmodSync(trustedRoot, 0o700);
  const binDir = path.join(trustedRoot, "bin");
  const workspace = path.join(trustedRoot, "workspace");
  fs.mkdirSync(binDir, { mode: 0o700 });
  fs.mkdirSync(workspace, { mode: 0o700 });
  const nativeHome = path.join(fs.realpathSync(trustedRoot), ".pi", "agent");
  fs.mkdirSync(nativeHome, { recursive: true, mode: 0o700 });
  const binaryCandidate = path.join(binDir, "pi");
  fs.writeFileSync(binaryCandidate, behavior.nodeShebang ? "#!/usr/bin/env node\n" : "fixture\n", {
    mode: 0o700,
  });
  const binaryPath = fs.realpathSync(binaryCandidate);
  const nodeCandidate = path.join(binDir, "node");
  if (behavior.nodeShebang) fs.writeFileSync(nodeCandidate, "fixture\n", { mode: 0o700 });
  const nodePath = behavior.nodeShebang ? fs.realpathSync(nodeCandidate) : null;
  const extensionPath = path.join(trustedRoot, "shoggoth-pi-extension.mjs");
  fs.writeFileSync(extensionPath, "export default function () {}\n", { mode: 0o600 });
  const spawns = [];
  const bindings = [];
  const reservations = [];
  const revocations = [];
  const groupKills = [];
  const children = [];
  let reservationSequence = 0;
  const mcpGateIssuer = {
    reserveMcpServer(input) {
      assert.equal(
        input.parentLauncherExecutable,
        "/bin/sh",
        "Pi must reserve its waiting shell before bind releases fd 3",
      );
      reservations.push(input);
      reservationSequence += 1;
      const reservationId = reservationSequence.toString(16).padStart(64, "0");
      return {
        reservationId,
        name: "shoggoth",
        command: binaryPath,
        args: ["bootstrap", "--shoggoth-internal-role=mcp"],
        env: [{ name: "SHOGGOTH_RUNTIME_MCP_GATE_NONCE", value: reservationId }],
      };
    },
    bindMcpServer(input) {
      bindings.push(input);
      return { bound: true };
    },
    revokeMcpServer(input) {
      revocations.push(input);
      return { revoked: true };
    },
  };

  function rpcChild(
    options,
    { turn = false, sessionId = "control", sessionDir = trustedRoot } = {},
  ) {
    let buffered = "";
    const messages = turn && behavior.priorMessages ? behavior.priorMessages.slice() : [];
    const baselineCount = messages.length;
    let prompted = false;
    let confirmationSent = false;
    const sessionFile = path.join(sessionDir, `${sessionId}.jsonl`);
    const child = new FakeChild({
      turn,
      onInput(current, text) {
        buffered += text;
        let newline;
        // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
        while ((newline = buffered.indexOf("\n")) >= 0) {
          const line = buffered.slice(0, newline);
          buffered = buffered.slice(newline + 1);
          const command = JSON.parse(line);
          if (command.type === "get_state") {
            if (!turn && behavior.controlFailure) {
              current.send({
                id: command.id,
                type: "response",
                command: command.type,
                success: false,
                error: behavior.controlFailure,
              });
              continue;
            }
            if (!turn && behavior.incompatibleState) {
              current.send({
                id: command.id,
                type: "response",
                command: command.type,
                success: true,
                data: { model: null },
              });
              continue;
            }
            if (turn && behavior.holdState) continue;
            if (turn && behavior.closeBeforeState) {
              if (behavior.closeBeforeStateStderr)
                current.stderr.write(behavior.closeBeforeStateStderr);
              current.finish(1);
              continue;
            }
            current.send({
              id: command.id,
              type: "response",
              command: "get_state",
              success: true,
              data: {
                model: behavior.noModels ? null : rpcModel(),
                thinkingLevel: "medium",
                isStreaming: prompted,
                isCompacting: false,
                steeringMode: "all",
                followUpMode: "one-at-a-time",
                sessionFile,
                sessionId,
                autoCompactionEnabled: true,
                messageCount: messages.length,
                pendingMessageCount: 0,
              },
            });
          } else if (command.type === "get_available_models") {
            behavior.catalogRequests = (behavior.catalogRequests || 0) + 1;
            const reply = () =>
              current.send({
                id: command.id,
                type: "response",
                command: "get_available_models",
                success: !behavior.catalogError,
                ...(behavior.catalogError
                  ? { error: behavior.catalogError }
                  : { data: { models: behavior.noModels ? [] : [rpcModel()] } }),
              });
            // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
            if (behavior.holdCatalog) (behavior.catalogReplies ||= []).push(reply);
            else reply();
          } else if (command.type === "compact" && behavior.compactNothing) {
            current.send({
              id: command.id,
              type: "response",
              command: "compact",
              success: false,
              error: "Nothing to compact (session too small)",
            });
          } else if (
            [
              "get_commands",
              "compact",
              "get_available_thinking_levels",
              "set_thinking_level",
              "get_session_stats",
            ].includes(command.type)
          ) {
            if (command.type === "get_session_stats")
              behavior.statsRequests = (behavior.statsRequests || 0) + 1;
            const data =
              command.type === "get_commands"
                ? {
                    commands: [
                      {
                        name: "skill:project-check",
                        description: "Check this workspace",
                        source: "skill",
                      },
                      {
                        name: "project-summary",
                        description: "Summarize changes",
                        source: "prompt",
                      },
                    ],
                  }
                : command.type === "compact"
                  ? { tokensBefore: 100 }
                  : command.type === "get_available_thinking_levels"
                    ? { levels: ["medium", "high"] }
                    : command.type === "get_session_stats"
                      ? { sessionId, messageCount: 0, ...(behavior.contextStats || {}) }
                      : {};
            current.send({
              id: command.id,
              type: "response",
              command: command.type,
              success: true,
              data,
            });
          } else if (command.type === "prompt") {
            prompted = true;
            messages.push({ role: "user", content: command.message, timestamp: 1 });
            if (behavior.closeAfterPrompt) {
              if (behavior.closeAfterPromptStderr)
                current.stderr.write(behavior.closeAfterPromptStderr);
              current.finish(1);
              continue;
            }
            if (behavior.holdPromptAck) continue;
            current.send({ id: command.id, type: "response", command: "prompt", success: true });
            queueMicrotask(() => {
              if (behavior.modelOnly) {
                settle(current);
                return;
              }
              // Pi includes a growing assistant snapshot alongside small deltas.
              // Repeated snapshots can exceed a lifetime wire budget while every
              // individual frame and retained assistant message stay small.
              if (behavior.snapshotUpdates)
                current.send({
                  type: "message_start",
                  message: { role: "assistant", content: [] },
                });
              for (let index = 0; index < (behavior.snapshotUpdates || 0); index++) {
                current.send({
                  type: "message_update",
                  message: {
                    role: "assistant",
                    content: [{ type: "thinking", thinking: "x".repeat(256 * 1024) }],
                  },
                  assistantMessageEvent: { type: "thinking_delta", delta: "." },
                });
              }
              for (const text of behavior.progressTexts || []) {
                const message = {
                  role: "assistant",
                  content: [
                    { type: "text", text },
                    { type: "toolCall", id: "progress-tool", name: "web_search", arguments: {} },
                  ],
                  stopReason: "toolUse",
                };
                messages.push(message);
                current.send({
                  type: "message_start",
                  message: { role: "assistant", content: [] },
                });
                current.send({
                  type: "message_update",
                  assistantMessageEvent: { type: "text_delta", delta: text },
                });
                current.send({ type: "message_end", message });
              }
              current.send({ type: "message_start", message: { role: "assistant", content: [] } });
              current.send({
                type: "message_update",
                usage: rpcModel().usage,
                assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "完成" },
              });
              current.send({
                type: "tool_execution_start",
                toolCallId: "tool-one",
                toolName: "web_search",
                args: { query: "native agent trajectory" },
              });
              current.send({
                type: "tool_execution_end",
                toolCallId: "tool-one",
                toolName: "web_search",
                result: { content: [{ type: "text", text: "3 results" }] },
                isError: false,
              });
              if (behavior.requestConfirmation || behavior.requestProductConfirmation) {
                confirmationSent = true;
                current.send(
                  behavior.requestProductConfirmation
                    ? {
                        type: "extension_ui_request",
                        id: "product-confirmation-one",
                        method: "select",
                        title: "[[shoggoth-product-confirmation]]确认修改",
                        options: ["确认执行", "取消"],
                      }
                    : {
                        type: "extension_ui_request",
                        id: "confirmation-one",
                        method: "confirm",
                        title: "Allow Pi edit?",
                        // What resources/pi/shoggoth-pi-extension.mjs sends for non-bash tools.
                        message: JSON.stringify({ path: "src/app.js", oldText: "a", newText: "b" }),
                      },
                );
                return;
              }
              settle(current);
            });
          } else if (command.type === "extension_ui_response") {
            if (confirmationSent) settle(current);
          } else if (command.type === "get_messages") {
            if (turn) behavior.historyReads = (behavior.historyReads || 0) + 1;
            current.send({
              id: command.id,
              type: "response",
              command: "get_messages",
              success: true,
              data: { messages },
            });
          } else if (command.type === "steer") {
            current.send({ id: command.id, type: "response", command: "steer", success: true });
          } else if (command.type === "clear_queue") {
            current.send({
              id: command.id,
              type: "response",
              command: "clear_queue",
              success: true,
              data: { steering: [], followUp: [] },
            });
          } else if (command.type === "abort") {
            if (behavior.partialOnAbort) {
              const message = {
                role: "assistant",
                content: [{ type: "text", text: "完成" }],
                stopReason: "aborted",
              };
              messages.push(message);
              current.send({ type: "message_end", message });
            }
            current.send({ id: command.id, type: "response", command: "abort", success: true });
            current.send({ type: "agent_settled" });
          }
        }
      },
      onInputEnd(current) {
        if (!turn && behavior.lingerControl) return;
        if (!turn || !behavior.lingerAfterSettledTurn) current.finish(0);
      },
    });
    function settle(current) {
      const assistant = {
        role: "assistant",
        content: [{ type: "text", text: "完成" }],
        api: "openai-responses",
        provider: "openai",
        model: "gpt-5.6",
        responseId: "pi-response-one",
        usage: {
          input: 100,
          output: 5,
          cacheRead: 10,
          cacheWrite: 2,
          reasoning: 2,
          totalTokens: 105,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: behavior.assistantError ? "error" : "stop",
        ...(behavior.assistantError ? { errorMessage: behavior.assistantError } : {}),
        timestamp: 2,
      };
      messages.push(assistant);
      current.send({ type: "message_end", message: assistant });
      if (behavior.priorMessages)
        current.send({
          type: "agent_end",
          messages: messages.slice(baselineCount + (behavior.missingTail ? 1 : 0)),
        });
      current.send({ type: "agent_settled" });
    }
    return child;
  }

  const spawnProcess = (command, args, options) => {
    let child;
    if (command === binaryPath && args[0] === "--version") {
      child = new FakeChild({ ignoreInput: true });
      queueMicrotask(() => {
        child.stdout.write(`${behavior.version || "0.84.4"}\n`);
        child.finish(0);
      });
    } else if (command === binaryPath && args[0] === "auth") {
      child = new FakeChild({ ignoreInput: true });
      queueMicrotask(() => {
        behavior.onAuthCheck?.();
        if (behavior.holdAuthCheck) return;
        child.stdout.write(
          JSON.stringify({
            status: behavior.authReady === false ? "not_ready" : "ready",
            provider: "openai",
          }) + "\n",
        );
        child.finish(behavior.authReady === false ? 1 : 0);
      });
    } else if (command === binaryPath) {
      child = rpcChild(options);
    } else {
      const binaryIndex = args.indexOf(binaryPath);
      const piArgs = args.slice(binaryIndex + 1);
      const sessionId = piArgs[piArgs.indexOf("--session-id") + 1];
      const sessionDir = piArgs[piArgs.indexOf("--session-dir") + 1];
      child = rpcChild(options, { turn: true, sessionId, sessionDir });
    }
    children.push(child);
    if (behavior.ignoreKill && command === "/bin/sh") child.kill = () => false;
    if (behavior.lingerControl && command === binaryPath && args.includes("rpc"))
      child.kill = () => false;
    const contextIndex = args.indexOf("--append-system-prompt");
    spawns.push({
      command,
      args,
      options,
      child,
      systemAppend: contextIndex < 0 ? null : fs.readFileSync(args[contextIndex + 1], "utf8"),
    });
    return child;
  };
  const pool = new PiRuntimePool({
    paths: { stateDir: path.join(trustedRoot, "state"), trustedRoot },
    binaryPath,
    extensionPath,
    homedir: trustedRoot,
    parentEnv: {
      PATH: binDir,
      LANG: "C.UTF-8",
      SECRET_TOKEN: "must-not-leak",
      ...behavior.parentEnv,
    },
    spawnProcess,
    mcpGateIssuer,
    acceptanceTimeoutMs: 1_000,
    requestTimeoutMs: 1_000,
    ...(behavior.defaultPromptTimeout
      ? {}
      : { promptTimeoutMs: behavior.promptTimeoutMs || 2_000 }),
    shutdownGraceMs: 100,
    killGraceMs: 100,
    now: behavior.now,
    killProcessGroup(pid, signal) {
      groupKills.push({ pid, signal });
      if (behavior.ignoreKill) return;
      children.find((child) => child.pid === pid)?.finish(0, signal);
    },
  });
  return {
    adapter: new PiRuntimeAdapter({ runtimePool: pool }),
    binaryPath,
    bindings,
    children,
    groupKills,
    nodePath,
    nativeHome,
    pool,
    reservations,
    revocations,
    spawns,
    trustedRoot,
    workspace,
    cleanup() {
      for (const child of children) child.finish();
      fs.rmSync(trustedRoot, { recursive: true, force: true });
    },
  };
}

async function waitFor(predicate, label, timeoutMs = 1_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await predicate();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail(`timed out waiting for ${label}`);
}

for (const mode of ["dispatch", "cancel", "refuse command launch"]) {
  test(`Pi verifies the published turn immediately before its RPC write: ${mode}`, async () => {
    const value = rpcFixture();
    try {
      const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
      const raw = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      const runtime = require("../app/agent-service/runtime-handle-v1").runtimeHandleV1(
        raw,
        PI_BINDING,
      );
      assert.equal(runtime.usesTurnSendGuard, true);
      const { session } = await runtime.sessionStart({
        source: "chat:guarded",
        cwd: value.workspace,
        model: "openai/gpt-5.6",
        permissionPolicy,
      });
      const controller = new AbortController();
      const count = () =>
        value.spawns
          .flatMap((entry) => entry.child.input.trim().split("\n").filter(Boolean).map(JSON.parse))
          .filter((row) => ["prompt", "compact"].includes(row.type)).length;
      const launched = value.spawns.filter((row) => row.command === "/bin/sh").length;
      let guard, phase;
      const response = runtime.turnStart({
        sessionId: session.id,
        operationId: "guarded-turn",
        cwd: value.workspace,
        prompt: mode === "refuse command launch" ? "/compact updated" : "Verify this turn",
        context: "Guarded context",
        model: "openai/gpt-5.6",
        permissionPolicy,
        signal: controller.signal,
        withTurnSendGuard: (name, submit) =>
          new Promise((resolve, reject) => {
            phase = name;
            guard = (allow) => {
              if (!allow) {
                reject(
                  Object.assign(new Error("fixture stale source"), {
                    code: "CONTEXT_SOURCE_STALE",
                  }),
                );
                return;
              }
              submit();
              resolve();
            };
          }),
      });
      response.catch(() => {});
      await waitFor(() => guard, "Pi physical guard");
      assert.equal(count(), 0);
      if (mode === "dispatch") {
        assert.equal(phase, "turn");
        guard(true);
        const receipt = await response;
        assert.equal(count(), 1);
        await waitFor(() => raw.host.turnProcesses.size === 0, "Pi child close");
        assert.ok(receipt.turn.id);
      } else if (mode === "cancel") {
        controller.abort();
        await assert.rejects(response, { code: "WORK_RUN_COORDINATOR_STALE_RUN" });
        assert.throws(() => guard(true), { code: "RUNTIME_HANDLE_TERMINATED" });
        guard(false);
        assert.equal(count(), 0);
      } else {
        assert.equal(phase, "context");
        assert.equal(value.spawns.filter((row) => row.command === "/bin/sh").length, launched);
        guard(false);
        await assert.rejects(response, { code: "CONTEXT_SOURCE_STALE" });
        assert.equal(count(), 0);
      }
    } finally {
      await value.adapter.stopAll().catch(() => {});
      value.cleanup();
    }
  });
}

for (const interrupted of [false, true])
  test(`Pi settles progress messages live without terminal replay (${interrupted ? "stop" : "complete"})`, async () => {
    const progressTexts = ["准备检查页面。", "已完成第一阶段。", "继续核对第二阶段。"];
    // A tool-only assistant still consumes a native message identity.
    const value = rpcFixture({
      progressTexts: ["", ...progressTexts],
      requestConfirmation: interrupted,
      partialOnAbort: interrupted,
    });
    try {
      const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
      const runtime = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      const { session } = await runtime.sessionStart({
        source: "chat:long-progress",
        cwd: value.workspace,
        model: "openai/gpt-5.6",
        permissionPolicy,
      });
      const events = [];
      runtime.subscribe((event) => events.push(event));
      let waiting = false;
      if (interrupted)
        runtime.registerServerRequestHandler("item/fileChange/requestApproval", () => {
          waiting = true;
          return new Promise(() => {});
        });
      const receipt = await runtime.turnStart({
        sessionId: session.id,
        operationId: "long-progress",
        prompt: "check stages",
        cwd: value.workspace,
        model: "openai/gpt-5.6",
        permissionPolicy,
      });
      if (interrupted) {
        await waitFor(() => waiting, "pending confirmation");
        assert.deepEqual(
          events.filter((event) => event.type === "text").map((event) => event.text),
          progressTexts,
          "every finished message must be sealed before the user stops the task",
        );
        await runtime.turnInterrupt({ sessionId: session.id, turnId: receipt.turn.id });
      }
      await waitFor(() => runtime.host.turnProcesses.size === 0, "Pi terminal exit");
      const texts = events.filter((event) => event.type === "text");
      assert.deepEqual(
        texts.map((event) => event.text),
        [...progressTexts, "完成"],
        "terminal must not replay progress",
      );
      assert(texts.every((event) => event.method === "pi/message_end"));
      assert.deepEqual(
        texts.map((event) => event.phase),
        ["commentary", "commentary", "commentary", "final_answer"],
      );
      const read = await runtime.sessionRead({ sessionId: session.id, includeTurns: true });
      const turn = read.session.turns[0];
      assert.equal(turn.status, interrupted ? "interrupted" : "completed");
      assert.deepEqual(
        turn.items.filter((item) => item.type === "agentMessage").map((message) => message.id),
        texts.map((event) => event.itemId),
        "history and live output must keep the same message identities",
      );
      await value.adapter.stopAll();
    } finally {
      value.cleanup();
    }
  });

test("Pi completes the original turn after more than 32 MiB of streaming snapshots", async () => {
  const value = rpcFixture({ snapshotUpdates: 140 });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const { session } = await runtime.sessionStart({
      source: "chat:large-wire",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    });
    let reasoning = 0,
      completed = 0;
    runtime.subscribe((event) => {
      if (event.type === "reasoning_delta") reasoning++;
      if (event.type === "complete") completed++;
    });
    const receipt = await runtime.turnStart({
      sessionId: session.id,
      operationId: "large-wire-original",
      prompt: "complete once",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    });
    await waitFor(() => runtime.host.turnProcesses.size === 0, "long-wire Pi terminal exit");
    const read = await runtime.sessionRead({ sessionId: session.id, includeTurns: true });
    assert.equal(read.session.turns.length, 1);
    assert.equal(read.session.turns[0].id, receipt.turn.id);
    assert.equal(read.session.turns[0].status, "completed");
    assert.equal(reasoning, 140);
    assert.equal(completed, 1);
  } finally {
    await value.adapter.stopAll();
    value.cleanup();
  }
});

test("Pi carries only explicit Node environment-proxy booleans and never NODE_OPTIONS", async () => {
  for (const value of ["1", "0", "invalid"]) {
    const fixture = rpcFixture({
      parentEnv: { NODE_USE_ENV_PROXY: value, NODE_OPTIONS: "--require private-do-not-load" },
    });
    try {
      const runtime = await fixture.adapter.acquire(PI_BINDING, {
        workspace: fixture.workspace,
        permissionPolicy: { approvalPolicy: "on-request", sandbox: "read-only" },
      });
      const env = runtime.host._spawnEnvironment();
      assert.equal(env.NODE_USE_ENV_PROXY, value === "invalid" ? undefined : value);
      assert.equal(env.NODE_OPTIONS, undefined);
    } finally {
      await fixture.pool.stopAll();
      fixture.cleanup();
    }
  }
});

test("Pi shares one cold catalog probe and resumes a known model during stale refresh", async () => {
  let clock = Date.now();
  const behavior = { holdCatalog: true, now: () => clock };
  const value = rpcFixture(behavior);
  const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
  try {
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const control = await value.adapter.acquire(PI_BINDING, { permissionPolicy });
    const first = runtime.modelsList();
    const second = control.modelsList();
    await waitFor(() => behavior.catalogRequests === 1, "one shared cold catalog request");
    behavior.catalogReplies.shift()();
    await Promise.all([first, second]);
    assert.equal(behavior.catalogRequests, 1);
    const { session } = await runtime.sessionStart({
      source: "catalog-warm",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    clock += 5 * 60 * 1000;
    // The RPC reply remains held: completion proves resume did not await it.
    await runtime.sessionResume({
      sessionId: session.id,
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await waitFor(() => behavior.catalogRequests === 2, "single background refresh");
    await runtime.sessionResume({
      sessionId: session.id,
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    assert.equal(behavior.catalogRequests, 2);
    let settled = false;
    const changed = runtime
      .sessionStart({
        source: "catalog-new-model",
        model: "openai/unavailable",
        cwd: value.workspace,
        permissionPolicy,
      })
      .finally(() => {
        settled = true;
      });
    const rejected = assert.rejects(changed, { code: "RUNTIME_MODEL_UNAVAILABLE" });
    await Promise.resolve();
    assert.equal(settled, false, "a changed model must await current validation");
    behavior.catalogReplies.shift()();
    await rejected;
  } finally {
    await value.adapter.stopAll().catch(() => {});
    value.cleanup();
  }
});

test("Pi file identity change prevents stale reuse and discards an older probe", async () => {
  const behavior = {};
  const value = rpcFixture(behavior);
  const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
  try {
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    await runtime.modelsList();
    behavior.holdCatalog = true;
    const settings = path.join(runtime.host.home, "settings.json");
    fs.writeFileSync(settings, '{"defaultProvider":"fixture-a"}', { mode: 0o600 });
    const old = runtime.modelsList();
    await waitFor(() => behavior.catalogRequests === 2, "probe after configuration change");
    fs.writeFileSync(settings, '{"defaultProvider":"fixture-b-longer"}', { mode: 0o600 });
    const current = runtime.modelsList();
    await waitFor(() => behavior.catalogRequests === 3, "new identity needs its own probe");
    behavior.catalogReplies.shift()();
    behavior.catalogReplies.shift()();
    assert.equal((await current).data[0].model, "openai/gpt-5.6");
    assert.equal(
      (await old).data[0].model,
      "openai/gpt-5.6",
      "read-only identity race rejoins the current probe",
    );
    assert.equal((await runtime.modelsList()).data[0].model, "openai/gpt-5.6");
    assert.equal(behavior.catalogRequests, 3);
  } finally {
    await value.adapter.stopAll().catch(() => {});
    value.cleanup();
  }
});

test("Pi background catalog authentication failure invalidates warm session validation", async () => {
  let clock = Date.now();
  const behavior = { now: () => clock };
  const value = rpcFixture(behavior);
  const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
  try {
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    await runtime.authenticationState();
    const { session } = await runtime.sessionStart({
      source: "catalog-auth",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    clock += 5 * 60 * 1000;
    behavior.holdCatalog = true;
    behavior.catalogError = "Authentication required";
    assert.equal(
      (await runtime.authenticationState()).authenticated,
      true,
      "readiness rechecks auth without waiting on the known model's catalog refresh",
    );
    await runtime.sessionResume({
      sessionId: session.id,
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await waitFor(() => behavior.catalogReplies?.length === 1, "held auth error");
    behavior.catalogReplies.shift()();
    await waitFor(() => runtime.host.profileState.auth === null, "invalidate stale auth state");
    behavior.holdCatalog = false;
    await assert.rejects(
      runtime.sessionResume({
        sessionId: session.id,
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      }),
      { code: "AUTH_REQUIRED" },
    );
    assert.equal(
      value.spawns.some((entry) => entry.command === "/bin/sh"),
      false,
    );
  } finally {
    await value.adapter.stopAll().catch(() => {});
    value.cleanup();
  }
});

test("strict Pi JSONL and version/model helpers reject malformed input", () => {
  const decoder = new PiRpcJsonlDecoder({ maxFrameBytes: 1024, maxStreamBytes: 4096 });
  assert.deepEqual(decoder.push('{"type":"agent_settled"}\n'), [{ type: "agent_settled" }]);
  assert.deepEqual(decoder.finish(), []);
  assert.equal(encodePiRpcCommand({ type: "get_state" }), '{"type":"get_state"}\n');
  assert.throws(
    () =>
      new PiRpcJsonlDecoder({
        maxFrameBytes: 1024,
        maxStreamBytes: 1024,
      }).push("x".repeat(1025)),
    { code: "PI_RPC_STREAM_TOO_LARGE" },
  );
  const malformedUtf8 = Buffer.concat([
    Buffer.from('{"type":"'),
    Buffer.from([0xc3, 0x28]),
    Buffer.from('"}\n'),
  ]);
  assert.throws(
    () =>
      new PiRpcJsonlDecoder({
        maxFrameBytes: 1024,
        maxStreamBytes: 4096,
      }).push(malformedUtf8),
    { code: "PI_RPC_FRAME_INVALID" },
  );
  assert.deepEqual(parsePiVersion("0.84.4\n"), [0, 84, 4]);
  assert.deepEqual(parsePiVersion("1.2.0"), [1, 2, 0]);
  assert.equal(parsePiVersion("unknown"), null);
  assert.deepEqual(parsePiModelRef("openrouter/anthropic/claude-sonnet"), {
    provider: "openrouter",
    modelId: "anthropic/claude-sonnet",
  });
});

test("Pi args keep templates, load native skills only for a skill command, isolate extensions and map tool permissions", () => {
  assert.deepEqual(DEFAULT_PI_PERMISSION_POLICY, {
    approvalPolicy: "on-request",
    sandbox: "danger-full-access",
  });
  const trustedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-pi-paths-"));
  fs.chmodSync(trustedRoot, 0o700);
  const home = preparePiHome({ stateDir: path.join(trustedRoot, "state"), trustedRoot }, "pi-main");
  const args = buildPiRpcArgs({
    permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    sessionId: "11111111-1111-4111-8111-111111111111",
    sessionDir: path.join(home, "sessions"),
    extensionPath: path.join(trustedRoot, "extension.mjs"),
    model: "openai/gpt-5.6",
  });
  assert.ok(args.includes("--no-extensions"));
  assert.equal(args.includes("--no-skills"), true, "ordinary turns omit Pi's native skill index");
  assert.equal(
    buildPiRpcArgs({
      permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
      sessionId: "11111111-1111-4111-8111-111111111111",
      sessionDir: path.join(home, "sessions"),
      extensionPath: path.join(trustedRoot, "extension.mjs"),
      nativeSkills: true,
    }).includes("--no-skills"),
    false,
    "a /skill:name turn keeps native skills so the command expands",
  );
  assert.equal(args.includes("--no-prompt-templates"), false);
  assert.equal(args[args.indexOf("--exclude-tools") + 1], "bash,powershell");
  assert.equal(args[args.indexOf("--provider") + 1], "openai");
  assert.equal(args[args.indexOf("--model") + 1], "gpt-5.6");
  fs.rmSync(trustedRoot, { recursive: true, force: true });
});

test("Pi /compact on a short session completes as nothing to compact instead of failing the turn", async () => {
  const value = rpcFixture({ compactNothing: true });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:short-compact",
      developerInstructions: "Keep changes scoped.",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    const events = [];
    runtime.subscribe((event) => events.push(event));
    const result = await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "short-compact",
      prompt: "/compact",
      context: "Check only this workspace.",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await waitFor(
      () => events.some((event) => event.type === "complete" && event.turnId === result.turn.id),
      "compact completion",
    );
    const complete = events.find(
      (event) => event.type === "complete" && event.turnId === result.turn.id,
    );
    assert.equal(complete.status, "completed", complete.errorCode);
    assert.equal(
      events.some((event) => event.type === "context_compacted"),
      false,
      "nothing was compacted",
    );
    assert.ok(
      events.some((event) => event.type === "text" && /nothing to compact/u.test(event.text)),
    );
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Pi discovers workspace commands and executes built-ins as RPC, skills as raw commands", async () => {
  const value = rpcFixture();
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    assert.equal(runtime.capabilities["commands.list"], true);
    assert.equal(runtime.capabilities["commands.execute"], true);
    const catalog = await runtime.commandsList({ cwd: value.workspace });
    assert.equal(
      catalog.commands.find((command) => command.name === "skill:project-check").source,
      "Pi skill",
    );
    assert.equal(catalog.commands.find((command) => command.name === "tree").execution, "cli");
    const discovery = value.spawns.find(
      (entry) =>
        entry.child.input.includes('"get_commands"') && !entry.args.includes("--no-skills"),
    );
    assert.equal(discovery.options.cwd, value.workspace);
    assert.equal(discovery.args.includes("--no-skills"), false);
    assert.equal(discovery.args.includes("--no-extensions"), true);
    await assert.rejects(runtime.commandExecute({ text: "/tree" }), {
      code: "RUNTIME_COMMAND_CLI_ONLY",
    });
    const started = await runtime.sessionStart({
      source: "chat:commands",
      developerInstructions: "Keep changes scoped.",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    const events = [];
    runtime.subscribe((event) => events.push(event));
    for (const [index, prompt] of [
      "/compact preserve APIs",
      "/thinking high",
      "/session",
      "/skill:project-check src",
    ].entries()) {
      assert.equal(
        (
          await runtime.commandExecute({
            sessionId: started.session.id,
            cwd: value.workspace,
            text: prompt,
          })
        ).text,
        prompt,
      );
      const result = await runtime.turnStart({
        sessionId: started.session.id,
        operationId: `command-${index}`,
        prompt,
        context: "Check only this workspace.",
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      });
      await waitFor(
        () => events.some((event) => event.type === "complete" && event.turnId === result.turn.id),
        "command completion",
      );
      const turnSpawn = value.spawns.filter((entry) => entry.command === "/bin/sh").at(-1);
      const inputs = turnSpawn.child.input
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      if (index < 3)
        assert.equal(
          inputs.some((input) => input.type === "prompt"),
          false,
          "built-ins cannot become model prompts",
        );
      else
        assert.equal(
          inputs.find((input) => input.type === "prompt").message,
          prompt,
          "skill invocation must stay at the start",
        );
      assert.equal(
        turnSpawn.args.includes("--no-skills"),
        index < 3,
        "only a /skill: turn loads Pi's native skills",
      );
      if (index === 0)
        assert.equal(
          inputs.find((input) => input.type === "compact").customInstructions,
          "preserve APIs",
        );
      if (index === 1)
        assert.equal(inputs.find((input) => input.type === "set_thinking_level").level, "high");
      const contextPath = turnSpawn.args[turnSpawn.args.indexOf("--append-system-prompt") + 1];
      assert.match(contextPath, /\.shoggoth-command-/);
      assert.equal(
        fs.existsSync(contextPath),
        false,
        "private command context must be cleaned after completion",
      );
    }
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Pi normal turns append complete policy to the native system prompt and keep history free of policy copies", async () => {
  const value = rpcFixture({ defaultPromptTimeout: true });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    assert.equal(runtime.host.promptTimeoutMs, null, "ordinary turns have no total deadline");
    const started = await runtime.sessionStart({
      source: "chat:system-policy",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
      developerInstructions: "FULL_POLICY_WITH_RARE_CAPABILITY",
    });
    const events = [];
    runtime.subscribe((event) => events.push(event));
    for (let index = 1; index <= 2; index++) {
      const result = await runtime.turnStart({
        sessionId: started.session.id,
        operationId: `system-${index}`,
        prompt: `USER_${index}`,
        context: "DYNAMIC_DATA",
        turnDeveloperInstructions: `RUN_${index}`,
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      });
      await waitFor(
        () => events.some((event) => event.type === "complete" && event.turnId === result.turn.id),
        "normal turn completion",
      );
      const spawned = value.spawns.filter((entry) => entry.command === "/bin/sh").at(-1);
      assert.equal(spawned.systemAppend, `FULL_POLICY_WITH_RARE_CAPABILITY\n\nRUN_${index}`);
      assert.equal(
        spawned.args.includes("--system-prompt"),
        false,
        "native system prompt must remain enabled",
      );
      assert.equal(
        spawned.args.includes("--no-skills"),
        true,
        "ordinary turns do not carry Pi's native skill index",
      );
      const message = spawned.child.input
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
        .find((input) => input.type === "prompt").message;
      // Unchanged dynamic data already sits in the native history after turn 1.
      assert.equal(
        message,
        `${
          index === 1
            ? "DYNAMIC_DATA"
            : require("../app/agent-service/native-instruction-delivery").unchangedBlocksNotice([
                "context",
              ])
        }` + `\n\nCURRENT USER REQUEST\nUSER_${index}`,
      );
      assert.equal(
        fs.existsSync(spawned.args[spawned.args.indexOf("--append-system-prompt") + 1]),
        false,
      );
    }
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

for (const missingTail of [false, true])
  test(`Pi resumes with a verified current turn (incomplete snapshot: ${missingTail})`, async () => {
    const behavior = {
      priorMessages: [
        { role: "user", content: missingTail ? "earlier" : "x".repeat(33 * 1024 * 1024) },
      ],
      missingTail,
    };
    const value = rpcFixture(behavior);
    try {
      const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
      const runtime = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      const { session } = await runtime.sessionStart({
        source: "chat:oversized-history",
        cwd: value.workspace,
        model: "openai/gpt-5.6",
        permissionPolicy,
      });
      const observations = [];
      runtime.subscribe((event) => {
        if (event.type === "context_usage") observations.push(event.contextUsage);
      });
      for (const operationId of ["continue-one", "continue-two"]) {
        await runtime.turnStart({
          sessionId: session.id,
          operationId,
          prompt: "continue",
          observeContextUsage: true,
          model: "openai/gpt-5.6",
          cwd: value.workspace,
          permissionPolicy,
        });
        await waitFor(() => runtime.host.turnProcesses.size === 0, "Pi exit after continuation");
      }
      const read = await runtime.sessionRead({ sessionId: session.id, includeTurns: true });
      assert.deepEqual(
        read.session.turns.map((turn) => turn.status),
        ["completed", "completed"],
      );
      assert.equal(behavior.historyReads || 0, missingTail ? 2 : 0);
      assert.equal(observations.at(-1)?.quality, "estimated");
      if (!missingTail) assert.equal(observations.at(-1).usedTokens, 105);
    } finally {
      await value.adapter.stopAll().catch(() => {});
      value.cleanup();
    }
  });

test("Pi sends an oversized encoded image by its workspace path and keeps smaller images inline", async () => {
  const value = rpcFixture();
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:image-budget",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    });
    const root = fs.realpathSync(value.workspace);
    const large = path.join(root, "large.png"),
      small = path.join(root, "small.png");
    const pixel = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=",
      "base64",
    );
    for (const filename of [large, small]) fs.writeFileSync(filename, pixel, { mode: 0o600 });
    fs.truncateSync(large, 13 * 1024 * 1024);
    const attachments = [large, small].map((filename) => ({
      name: path.basename(filename),
      mimeType: "image/png",
      path: filename,
      workspacePath: filename,
    }));
    const prompt = require("../app/agent-service/chat-attachments").attachmentPrompt(
      "Describe these images",
      attachments,
    );
    await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "pi-image-budget",
      prompt,
      attachments,
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    const spawned = value.spawns.filter((entry) => entry.command === "/bin/sh").at(-1);
    const frame = spawned.child.input
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((input) => input.type === "prompt");
    assert.ok(frame.message.includes(large));
    assert.deepEqual(frame.images, [
      { type: "image", mimeType: "image/png", data: pixel.toString("base64") },
    ]);
    assert.ok(Buffer.byteLength(JSON.stringify(frame)) < 16 * 1024 * 1024);
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Node-script Pi turns bind and launch through the resolved Node executable", async () => {
  const value = rpcFixture({ nodeShebang: true });
  try {
    const launch = resolvePiLaunch(value.binaryPath, {
      fs,
      parentEnv: { PATH: path.dirname(value.binaryPath) },
      homedir: value.trustedRoot,
    });
    assert.deepEqual(launch, {
      command: value.nodePath,
      argsPrefix: [value.binaryPath],
    });
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:node-launch",
      developerInstructions: "",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "operation-node-launch",
      prompt: "verify launch",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    const turnSpawn = value.spawns.find((entry) => entry.command === "/bin/sh");
    const nodeIndex = turnSpawn.args.indexOf(value.nodePath);
    assert.notEqual(nodeIndex, -1);
    assert.equal(turnSpawn.args[nodeIndex + 1], value.binaryPath);
    assert.equal(value.reservations[0].parentExecutable, value.nodePath);
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Pi context observations are opt-in, use current stats, and refresh after manual compact", async () => {
  const behavior = { contextStats: { tokens: { total: 990000 }, contextUsage: { tokens: 64000 } } };
  const value = rpcFixture(behavior);
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const session = (
      await runtime.sessionStart({
        source: "chat:context",
        developerInstructions: "Scoped task.",
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      })
    ).session;
    const events = [];
    runtime.subscribe((event) => events.push(event));
    for (const [index, prompt] of ["first", "second", "/compact"].entries()) {
      if (index === 2) behavior.contextStats.contextUsage.tokens = null;
      const result = await runtime.turnStart({
        sessionId: session.id,
        operationId: `context-${index}`,
        prompt,
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
        observeContextUsage: index > 0,
      });
      await waitFor(
        () => events.some((event) => event.type === "complete" && event.turnId === result.turn.id),
        "context turn settled",
      );
      if (index === 0)
        assert.equal(behavior.statsRequests || 0, 0, "flag off makes no new stats RPC");
      if (index === 1) {
        const observation = events.findLast((event) => event.type === "context_usage");
        assert.equal(observation.contextUsage.usedTokens, 64000);
        assert.equal(observation.contextUsage.contextWindow, 128000);
        assert.equal(observation.contextUsage.quality, "estimated");
      }
    }
    assert.equal(behavior.statsRequests, 2);
    assert.equal(
      events.findLast((event) => event.type === "context_usage").contextUsage.quality,
      "unknown",
    );
    assert.equal(events.filter((event) => event.type === "context_compacted").length, 1);
    const commands = value.spawns.flatMap((entry) =>
      entry.child.input
        .trim()
        .split("\n")
        .filter(Boolean)
        .flatMap((line) => {
          try {
            return [JSON.parse(line).type];
          } catch {
            return [];
          }
        }),
    );
    assert.equal(
      commands.filter((command) => command === "compact").length,
      1,
      "observation never requests extra compaction",
    );
  } finally {
    await value.adapter.stopAll();
    value.cleanup();
  }
});

test("Pi ledger repairs pre-session unknown turns and ends stale unknown executions on reopen", () => {
  const trustedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-pi-ledger-"));
  fs.chmodSync(trustedRoot, 0o700);
  const options = {
    stateRoot: path.join(trustedRoot, "state"),
    trustedRoot,
    runtimeProfileId: "pi-main",
    workspaceShardId: "a".repeat(64),
  };
  try {
    const ledger = new PiRuntimeLedger({ ...options, now: () => 10 }).open();
    const turn = (id, operationId, fingerprint) => ({
      id,
      operationId,
      fingerprint,
      acceptance: "unknown",
      status: "failed",
      errorCode: "PI_PROCESS_CLOSED",
      executionEndedAt: null,
      assistantMessages: [],
      responseId: null,
      provider: null,
      model: null,
      usage: emptyPiUsage(),
      createdAt: 1,
      updatedAt: 1,
    });
    ledger.update((data) => {
      data.sessions.push(
        {
          id: "pi-session-before-prompt",
          remoteSessionId: "remote-before-prompt",
          sessionFile: null,
          source: "chat:before-prompt",
          cwd: trustedRoot,
          title: null,
          archived: false,
          createdAt: 1,
          updatedAt: 1,
          turns: [turn("pi-turn-before-prompt", "operation-before-prompt", "b".repeat(64))],
        },
        {
          id: "pi-session-after-prompt",
          remoteSessionId: "remote-after-prompt",
          sessionFile: path.join(trustedRoot, "after-prompt.jsonl"),
          source: "chat:after-prompt",
          cwd: trustedRoot,
          title: null,
          archived: false,
          createdAt: 1,
          updatedAt: 1,
          turns: [turn("pi-turn-after-prompt", "operation-after-prompt", "c".repeat(64))],
        },
      );
    });
    const recovered = new PiRuntimeLedger({ ...options, now: () => 20 }).open().snapshot();
    assert.equal(recovered.sessions[0].turns[0].acceptance, "failed");
    assert.equal(recovered.sessions[0].turns[0].errorCode, "PI_PROCESS_CLOSED");
    // The unknown receipt still fences its own operation, but no worker of the
    // previous generation can run it any more.
    assert.equal(recovered.sessions[1].turns[0].acceptance, "unknown");
    assert.equal(recovered.sessions[1].turns[0].executionEndedAt, 20);
    const legacy = structuredClone(recovered);
    legacy.schemaVersion = 1;
    for (const session of legacy.sessions) {
      for (const stored of session.turns) delete stored.executionEndedAt;
    }
    fs.writeFileSync(ledger.ledgerPath, JSON.stringify(legacy));
    const before = fs.readFileSync(ledger.ledgerPath);
    assert.throws(() => new PiRuntimeLedger(options).open(), { code: "PI_LEDGER_INVALID" });
    assert.deepEqual(fs.readFileSync(ledger.ledgerPath), before);
    for (const invalid of [-1, 1.5, 100, "20"]) {
      const malformed = structuredClone(recovered);
      malformed.sessions[1].turns[0].executionEndedAt = invalid;
      fs.writeFileSync(ledger.ledgerPath, JSON.stringify(malformed));
      assert.throws(() => new PiRuntimeLedger(options).open(), { code: "PI_LEDGER_INVALID" });
    }
    legacy.sessions[1].turns[0].executionEndedAt = 1;
    fs.writeFileSync(ledger.ledgerPath, JSON.stringify(legacy));
    assert.throws(() => new PiRuntimeLedger(options).open(), { code: "PI_LEDGER_INVALID" });
  } finally {
    fs.rmSync(trustedRoot, { recursive: true, force: true });
  }
});

test("adapter executes durable Pi RPC turn with models, MCP, elicitation and deletion", async () => {
  const value = rpcFixture({ requestConfirmation: true });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    assert.equal(PI_CAPABILITIES["turn.steer"], true);
    assert.equal(PI_CAPABILITIES["session.delete"], true);
    assert.deepEqual(await runtime.authenticationState(), {
      authenticated: true,
      credentialPresent: true,
    });
    const models = await runtime.modelsList();
    assert.equal(models.data[0].model, "openai/gpt-5.6");
    assert.equal(models.data[0].isDefault, true);
    assert.deepEqual(models.data[0].capabilities.thinkingOptions, [
      "off",
      "minimal",
      "low",
      "medium",
      "high",
    ]);
    const started = await runtime.sessionStart({
      source: "chat:one",
      developerInstructions: "Keep changes scoped.",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    const requests = [];
    runtime.registerServerRequestHandler("item/fileChange/requestApproval", async (params) => {
      requests.push(params);
      return { decision: "accept" };
    });
    const events = [];
    runtime.subscribe((event) => events.push(event));
    const receipt = await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "operation-one",
      prompt: "修复问题",
      attachments: [require("./fixtures/native-chat-image.cjs")(value.workspace)],
      thinkingLevel: "high",
      context: "只修改相关文件。",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    assert.match(receipt.turn.id, /^pi-turn-/u);
    await waitFor(() => events.some((event) => event.type === "complete"), "Pi turn completion");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].sessionId, started.session.id);
    assert.equal(requests[0].itemId, "confirmation-one");
    assert.equal(requests[0].grantRoot, value.workspace);
    assert.equal(requests[0].toolName, "edit");
    assert.deepEqual(requests[0].toolInput, { path: "src/app.js", oldText: "a", newText: "b" });
    assert.equal(requests[0].reason, undefined, "the confirm title only restates the tool");
    const turnSpawn = value.spawns.find((entry) => entry.command === "/bin/sh");
    assert.ok(turnSpawn);
    assert.equal(turnSpawn.options.env.PI_CODING_AGENT_DIR, value.nativeHome);
    assert.equal(turnSpawn.options.env.SECRET_TOKEN, undefined);
    assert.equal(turnSpawn.child.barrier, "go\n");
    const commands = turnSpawn.child.input
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(commands.find((command) => command.type === "set_thinking_level").level, "high");
    assert.ok(
      commands.findIndex((command) => command.type === "set_thinking_level") <
        commands.findIndex((command) => command.type === "prompt"),
    );
    const imageInput = turnSpawn.child.input
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((command) => command.type === "prompt").images;
    assert.equal(imageInput.length, 1);
    assert.equal(imageInput[0].mimeType, "image/png");
    assert.equal(imageInput[0].type, "image");
    assert.deepEqual(
      Buffer.from(imageInput[0].data, "base64"),
      fs.readFileSync(path.join(value.workspace, "中文 图片.png")),
    );
    assert.equal(value.bindings[0].parentPid, turnSpawn.child.pid);
    assert.ok(value.revocations.length >= 1);
    assert.equal(
      events.some((event) => event.type === "text_delta"),
      true,
    );
    assert.deepEqual(events.find((event) => event.type === "tool_start")?.tool, {
      kind: "other",
      name: "web_search",
      status: "in_progress",
      input: { query: "native agent trajectory" },
    });
    assert.deepEqual(events.find((event) => event.type === "tool_result")?.tool, {
      kind: "other",
      name: "web_search",
      status: "completed",
      success: true,
      output: { content: [{ type: "text", text: "3 results" }] },
    });
    assert.equal(events.find((event) => event.type === "usage").usage.totalTokens, 105);
    const read = await runtime.sessionRead({ sessionId: started.session.id, includeTurns: true });
    assert.equal(read.session.turns[0].status, "completed");
    assert.equal(read.session.turns[0].items[1].text, "完成");
    const sessionFile = path.join(
      value.trustedRoot,
      "state",
      "runtime-ledgers",
      "pi",
      "pi-main",
      runtime.host.ledger.workspaceShardId,
      "sessions",
      `${runtime.host.ledger.snapshot().sessions[0].remoteSessionId}.jsonl`,
    );
    fs.writeFileSync(sessionFile, "{}\n", { mode: 0o600 });
    await runtime.sessionDelete({ sessionId: started.session.id });
    assert.equal(fs.existsSync(sessionFile), false);
    const outside = path.join(value.trustedRoot, "outside-sessions");
    fs.mkdirSync(outside, { mode: 0o700 });
    const victim = path.join(outside, "victim.jsonl");
    fs.writeFileSync(victim, "keep\n", { mode: 0o600 });
    const linked = path.join(runtime.host.ledger.sessionDir, "linked");
    fs.symlinkSync(outside, linked);
    assert.throws(() => runtime.host._deleteSessionFile(path.join(linked, "victim.jsonl")), {
      code: "PI_SESSION_DELETE_FAILED",
    });
    assert.equal(fs.readFileSync(victim, "utf8"), "keep\n");
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Pi permission uses approval semantics and pauses the active turn deadline", async () => {
  const value = rpcFixture({ requestConfirmation: true, promptTimeoutMs: 100 });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:approval-wait",
      developerInstructions: "",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    let resolveApproval;
    let approvalCalls = 0;
    runtime.registerServerRequestHandler("item/fileChange/requestApproval", async () => {
      approvalCalls += 1;
      return new Promise((resolve) => {
        resolveApproval = resolve;
      });
    });
    const completions = [];
    runtime.subscribe((event) => {
      if (event.type === "complete") completions.push(event);
    });
    await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "operation-approval-wait",
      prompt: "wait",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await waitFor(() => approvalCalls === 1, "Pi approval handler");
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(completions.length, 0);
    resolveApproval({ decision: "accept" });
    await waitFor(() => completions.length === 1, "Pi completion after approval");
    assert.equal(completions[0].status, "completed");
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Pi input preserves MCP suggestions and returns a verbatim custom answer", async () => {
  const { PiRuntimeHost } = require("../app/agent-service/pi-runtime-host");
  const {
    encodeInputChoicesDescription,
    normalizeInteractiveRequestV1,
    validateInteractiveResponseV1,
  } = require("../app/core/shoggoth-interaction-contract");
  const host = Object.create(PiRuntimeHost.prototype);
  const answer = "麦乐鸡 🍟\n不要辣";
  const description = encodeInputChoicesDescription("想吃什么？", [
    { label: "汉堡", description: "单人餐" },
    { label: "炸鸡", description: "两件" },
  ]);
  host.serverRequestHandlers = new Map([
    [
      "mcpServer/elicitation/request",
      async (params) => {
        const request = normalizeInteractiveRequestV1({
          runId: "pi-input-run",
          eventType: "prompt",
          payload: {
            ...params,
            requestId: "pi-input",
            method: "mcpServer/elicitation/request",
            kind: "mcp_elicitation",
          },
        });
        assert.equal(request.fields[0].type, "choice_or_text");
        assert.deepEqual(
          request.fields[0].options.map((option) => option.label),
          ["汉堡", "炸鸡"],
        );
        const response = validateInteractiveResponseV1(request, {
          action: "submit",
          answers: { answer },
        });
        return { action: "accept", content: response.answers };
      },
    ],
  ]);
  assert.deepEqual(
    await host._onExtensionRequest(
      { sessionId: "pi-session", turnId: "pi-turn", settled: false },
      {
        method: "input",
        id: "pi-input",
        title: "餐品",
        placeholder: description,
      },
    ),
    { type: "extension_ui_response", id: "pi-input", value: answer },
  );
});

test("Pi product confirmation preserves its field identity and pauses the active turn deadline", async () => {
  const value = rpcFixture({ requestProductConfirmation: true, promptTimeoutMs: 100 });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:product-confirmation-wait",
      developerInstructions: "",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    let resolveConfirmation;
    let confirmationParams;
    runtime.registerServerRequestHandler("mcpServer/elicitation/request", async (params) => {
      confirmationParams = params;
      return new Promise((resolve) => {
        resolveConfirmation = resolve;
      });
    });
    const completions = [];
    runtime.subscribe((event) => {
      if (event.type === "complete") completions.push(event);
    });
    await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "operation-product-confirmation-wait",
      prompt: "wait",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await waitFor(
      () => typeof resolveConfirmation === "function",
      "Pi product confirmation handler",
    );
    assert.deepEqual(confirmationParams.requestedSchema, {
      type: "object",
      properties: {
        confirm_product_action: {
          type: "string",
          title: "确认修改",
          enum: ["确认执行", "取消"],
        },
      },
      required: ["confirm_product_action"],
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(completions.length, 0);
    resolveConfirmation({
      action: "accept",
      content: { confirm_product_action: "确认执行" },
    });
    await waitFor(() => completions.length === 1, "Pi completion after product confirmation");
    assert.equal(completions[0].status, "completed");
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

for (const version of ["0.84.4", "0.85.0", "1.2.0", "2.0.0", "next-dev"])
  test(`Pi admits ${version} by its read-only RPC contract`, async () => {
    const value = rpcFixture({ version });
    try {
      const runtime = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
      });
      assert.equal((await runtime.authenticationState()).authenticated, true);
      assert.ok(value.spawns.some((entry) => entry.child.input.includes('"get_state"')));
      assert.ok(!value.spawns.some((entry) => entry.child.input.includes('"prompt"')));
      assert.equal(value.reservations.length, 0);
    } finally {
      await value.pool.stopAll().catch(() => {});
      value.cleanup();
    }
  });

for (const version of ["1.2.0", "1.5.0", "2.0.0", "nightly"])
  test(`Pi protection admits ${version} with its verified RPC contract`, async () => {
    const value = rpcFixture({ version });
    let routes = 0;
    const adapter = new PiRuntimeAdapter({
      runtimePool: value.pool,
      secretGateway: {
        bindLocal: async () => {
          routes++;
          return { baseUrl: "http://127.0.0.1:9/fixture", close() {} };
        },
      },
    });
    try {
      const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
      const runtime = await adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      const { session } = await runtime.sessionStart({
        source: "version-contract",
        cwd: value.workspace,
        model: "openai/gpt-5.6",
        permissionPolicy,
        modelSecretScope: { profileId: "pi-fixture", sessionId: "owner" },
      });
      assert.equal(runtime.host.protocolProbeVerified, true);
      assert.equal(routes, 1);
      assert.equal(runtime.host.modelSecretEndpoints.get(session.id), "http://127.0.0.1:9/fixture");
    } finally {
      await adapter.stopAll();
      value.cleanup();
    }
  });

test("incompatible Pi protocol fails before a turn or MCP reservation", async () => {
  const value = rpcFixture({ version: "0.84.4", incompatibleState: true });
  try {
    await assert.rejects(
      value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
      }),
      { code: "RUNTIME_INCOMPATIBLE" },
    );
    assert.equal(value.spawns.filter((entry) => entry.command === "/bin/sh").length, 0);
    assert.equal(value.reservations.length, 0);
  } finally {
    await value.pool.stopAll().catch(() => {});
    value.cleanup();
  }
});

test("an unclosed compatibility probe blocks admission and repeated spawning", async () => {
  const value = rpcFixture({ lingerControl: true });
  try {
    await assert.rejects(value.adapter.acquire(PI_BINDING), { code: "PI_PROCESS_CLOSE_TIMEOUT" });
    const spawns = value.spawns.length;
    await assert.rejects(value.adapter.acquire(PI_BINDING), {
      code: "PI_RUNTIME_CLEANUP_INCOMPLETE",
    });
    assert.equal(value.spawns.length, spawns);
    assert.equal(value.reservations.length, 0);
  } finally {
    await value.pool.stopAll().catch(() => {});
    value.cleanup();
  }
});

for (const [failure, code] of [
  ["Unknown command: get_state", "RUNTIME_INCOMPATIBLE"],
  ["Temporary failure", "PI_RPC_REQUEST_FAILED"],
]) {
  test(`Pi protocol probe distinguishes ${failure}`, async () => {
    const value = rpcFixture({ controlFailure: failure });
    try {
      await assert.rejects(value.adapter.acquire(PI_BINDING), { code });
    } finally {
      await value.pool.stopAll().catch(() => {});
      value.cleanup();
    }
  });
}

test("authentication state degrades to logged-out before Pi has a model catalog", async () => {
  const value = rpcFixture({ noModels: true });
  try {
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    });
    assert.deepEqual(await runtime.authenticationState(), {
      authenticated: false,
      credentialPresent: false,
    });
    assert.deepEqual(await readRuntimeAuthenticationState(runtime), { status: "unauthenticated" });
    assert.equal(
      value.spawns.some((entry) => entry.args[0] === "auth"),
      false,
    );
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("empty Pi auth storage does not bypass the logged-out gate", async () => {
  const value = rpcFixture({ noModels: true });
  try {
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    });
    fs.writeFileSync(path.join(runtime.host.home, "auth.json"), "{}\n", { mode: 0o600 });
    assert.deepEqual(await runtime.authenticationState(), {
      authenticated: false,
      credentialPresent: false,
    });
    assert.deepEqual(await readRuntimeAuthenticationState(runtime), { status: "unauthenticated" });
    fs.writeFileSync(
      path.join(runtime.host.home, "auth.json"),
      JSON.stringify({
        openai: { type: "api_key", key: "test-only" },
      }),
      { mode: 0o600 },
    );
    assert.deepEqual(await runtime.authenticationState(), {
      authenticated: false,
      credentialPresent: true,
    });
    assert.deepEqual(await readRuntimeAuthenticationState(runtime), { status: "unverified" });
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("authentication rejects an unsafe native Pi credential file", async () => {
  const value = rpcFixture();
  try {
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    });
    const credential = path.join(runtime.host.home, "auth.json");
    fs.writeFileSync(credential, '{"token":"test-only"}\n', { mode: 0o644 });
    fs.chmodSync(credential, 0o644);
    await assert.rejects(runtime.authenticationState(), { code: "PI_CREDENTIAL_UNSAFE" });
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("stopping an active Pi turn signals its detached process group", async () => {
  const value = rpcFixture({ requestConfirmation: true });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:stop",
      developerInstructions: "",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    runtime.registerServerRequestHandler(
      "item/fileChange/requestApproval",
      () => new Promise(() => {}),
    );
    await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "operation-stop",
      prompt: "wait",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await value.adapter.stopAll();
    const turnSpawn = value.spawns.find((entry) => entry.command === "/bin/sh");
    assert.deepEqual(value.groupKills[0], { pid: turnSpawn.child.pid, signal: "SIGTERM" });
  } finally {
    value.cleanup();
  }
});

test("stopping reaps a settled Pi process that ignores stdin EOF", async () => {
  const value = rpcFixture({ lingerAfterSettledTurn: true });
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const started = await runtime.sessionStart({
      source: "chat:lingering",
      developerInstructions: "",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    const events = [];
    runtime.subscribe((event) => events.push(event));
    await runtime.turnStart({
      sessionId: started.session.id,
      operationId: "operation-lingering",
      prompt: "finish but keep the transport open",
      model: "openai/gpt-5.6",
      cwd: value.workspace,
      permissionPolicy,
    });
    await waitFor(() => events.some((event) => event.type === "complete"), "settled Pi turn");
    const turnSpawn = value.spawns.find((entry) => entry.command === "/bin/sh");
    assert.equal(turnSpawn.child.closed, false);
    assert.equal(runtime.host.activeTurns.size, 0);
    assert.equal(runtime.host.turnProcesses.size, 1);
    await value.adapter.stopAll();
    assert.equal(turnSpawn.child.closed, true);
    assert.equal(
      value.groupKills.some(
        ({ pid, signal }) => pid === turnSpawn.child.pid && signal === "SIGTERM",
      ),
      true,
    );
  } finally {
    value.cleanup();
  }
});

for (const marker of [
  "PI_TOOL_DESCRIPTION_TOO_LARGE memory_save 16386 16384",
  "PI_TOOL_CATALOG_TOO_LARGE 262144",
]) {
  test(`confirmed process exit releases Pi session without replay or a false not-sent claim (${marker})`, async () => {
    const behavior = { closeAfterPrompt: true, closeAfterPromptStderr: `${marker}\n` };
    const value = rpcFixture(behavior);
    try {
      const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
      const runtime = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      const events = [];
      runtime.subscribe((event) => events.push(event));
      const started = await runtime.sessionStart({
        source: "chat:unknown",
        developerInstructions: "",
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      });
      const input = {
        sessionId: started.session.id,
        operationId: "operation-unknown",
        prompt: "may have been accepted",
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      };
      await assert.rejects(runtime.turnStart(input), { code: "PI_PROCESS_CLOSED" });
      await waitFor(() => runtime.host.activeTurns.size === 0, "failed Pi turn");
      await assert.rejects(runtime.turnStart(input), { code: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN" });
      await runtime.sessionRead({ sessionId: started.session.id });
      const turn = runtime.host.ledger.snapshot().sessions[0].turns[0];
      assert.equal(turn.acceptance, "unknown");
      assert.equal(
        events.find((event) => event.method === "pi/error")?.errorCode,
        "PI_PROCESS_CLOSED",
      );
      assert(Number.isSafeInteger(turn.executionEndedAt));
      assert.equal(value.spawns.filter((entry) => entry.command === "/bin/sh").length, 1);
      await value.adapter.stop(PI_BINDING);
      const restarted = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      await restarted.sessionRead({ sessionId: started.session.id });
      await assert.rejects(restarted.turnStart(input), { code: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN" });
      behavior.closeAfterPrompt = false;
      await restarted.turnStart({ ...input, operationId: "next-operation", prompt: "continue" });
      await waitFor(() => restarted.host.activeTurns.size === 0, "next Pi turn");
      assert.equal(value.spawns.filter((entry) => entry.command === "/bin/sh").length, 2);
      await value.adapter.stopAll();
    } finally {
      value.cleanup();
    }
  });
}

test("Pi surfaces provider authentication errors without locking the conversation", async () => {
  const behavior = {};
  const value = rpcFixture(behavior);
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const { session } = await runtime.sessionStart({
      source: "chat:auth-failure",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    });
    const failures = [];
    runtime.host.subscribe((event) => {
      if (event.type === "complete") failures.push(event);
    });
    for (const [index, [message, expectedCode]] of [
      [
        "OAuth refresh failed for xai: xAI OAuth token refresh failed (HTTP 400): invalid_grant: User account is blocked",
        "RUNTIME_ACCOUNT_BLOCKED",
      ],
      ["OAuth refresh failed: invalid_grant: token expired", "AUTH_REQUIRED"],
      ["429 rate limit exceeded", "RUNTIME_RATE_LIMITED"],
      ["Rate limit reached for this API key, please retry later", "RUNTIME_RATE_LIMITED"],
      ["insufficient_quota: You exceeded your current quota", "RUNTIME_QUOTA_EXHAUSTED"],
      [
        "The 'gpt-5.4' model is not supported when using Codex with a ChatGPT account.",
        "RUNTIME_MODEL_UNAVAILABLE",
      ],
      [
        "The model `gpt-5.5` does not exist or you do not have access to it.",
        "RUNTIME_MODEL_UNAVAILABLE",
      ],
      [
        "Unsupported reasoning effort: max is not supported for this model",
        "RUNTIME_MODEL_SETTINGS_INVALID",
      ],
      ["server_overloaded: Selected model is at capacity", "RUNTIME_UPSTREAM_UNAVAILABLE"],
      ["Unexpected provider error", "PI_TURN_FAILED"],
      [null, undefined],
    ].entries()) {
      behavior.assistantError = message;
      await runtime.authenticationState();
      await runtime.turnStart({
        sessionId: session.id,
        operationId: `auth-check-${index}`,
        prompt: "check",
        cwd: value.workspace,
        model: "openai/gpt-5.6",
        permissionPolicy,
      });
      await waitFor(() => runtime.host.turnProcesses.size === 0, "provider failure exit");
      const read = await runtime.sessionRead({ sessionId: session.id, includeTurns: true });
      assert.equal(read.session.turns[index].errorCode, expectedCode);
      assert.equal(read.session.turns[index].status, message ? "failed" : "completed");
      if (message)
        assert.ok(
          failures[index].failure?.message,
          "provider diagnostic survives the terminal boundary",
        );
      else assert.equal(failures[index].failure, undefined);
      if (["AUTH_REQUIRED", "RUNTIME_ACCOUNT_BLOCKED"].includes(expectedCode))
        assert.equal(runtime.host.profileState.auth, null);
      else
        assert.notEqual(
          runtime.host.profileState.auth,
          null,
          "a provider limit must not invalidate the login",
        );
    }
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("model-only worker checks its default or explicit model before any prompt", async () => {
  for (const model of [null, "openai/gpt-5.6"]) {
    const value = rpcFixture({ authReady: false });
    try {
      const worker = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
        executionContract: { runId: "summary-auth", source: "compaction" },
      });
      await assert.rejects(
        worker.generateModelOnly({ model, prompt: "Summarize", operationId: "summary-auth" }),
        { code: "AUTH_REQUIRED" },
      );
      const check = value.spawns.find((entry) => entry.args[0] === "auth");
      assert.ok(check.args.includes("--no-refresh"));
      assert.equal(check.args[check.args.indexOf("--model") + 1], model || "openai/gpt-5.6");
      assert.equal(
        value.spawns.some((entry) => /"type":"prompt"/u.test(entry.child.input)),
        false,
        "no prompt is sent",
      );
      await value.adapter.stopAll();
    } finally {
      value.cleanup();
    }
  }
});

test("Pi default discovery reads its actual no-tools worker and reaps it without a prompt", async () => {
  const value = rpcFixture({});
  try {
    const worker = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
      executionContract: { runId: "discover-model", source: "memory_extraction" },
    });
    assert.deepEqual(await worker.resolveModelOnly({ operationId: "discover-model" }), {
      model: "openai/gpt-5.6",
      provider: "openai",
    });
    const spawns = value.spawns.filter((entry) => entry.args.includes("rpc"));
    assert.ok(spawns.length > 0);
    for (const entry of spawns) {
      assert.ok(entry.args.includes("--no-tools"));
      assert.ok(entry.args.includes("--no-session"));
      assert.doesNotMatch(entry.child.input, /"type":"prompt"/u);
      assert.ok(entry.child.closed);
    }
    assert.equal(worker.host.controlProcesses.size, 0);
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Pi explicit discovery passes the requested route to its worker and returns the worker's actual selection", async () => {
  const value = rpcFixture({});
  try {
    const worker = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
      executionContract: { runId: "discover-explicit", source: "memory_extraction" },
    });
    assert.deepEqual(
      await worker.resolveModelOnly({
        operationId: "discover-explicit",
        model: "openai/fixture-alias",
      }),
      { model: "openai/gpt-5.6", provider: "openai" },
    );
    const control = value.spawns.find(
      (entry) => entry.args.includes("--model") && entry.args.includes("fixture-alias"),
    );
    assert.ok(control);
    assert.equal(control.args[control.args.indexOf("--provider") + 1], "openai");
    assert.equal(control.args[control.args.indexOf("--model") + 1], "fixture-alias");
    assert.doesNotMatch(control.child.input, /"type":"prompt"/u);
    assert.ok(control.child.closed);
    assert.equal(worker.host.controlProcesses.size, 0);
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("Companion uses one inline image on a regular Pi chat turn", async () => {
  const value = rpcFixture();
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const worker = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const options = { model: "openai/gpt-5.6", cwd: value.workspace, permissionPolicy };
    const { session } = await worker.sessionStart({ ...options, source: "chat:companion" });
    await worker.turnStart({
      ...options,
      sessionId: session.id,
      prompt: "Here?",
      operationId: "companion",
      attachments: [{ mimeType: "image/jpeg", inlineData: "aGVsbG8=" }],
    });
    const prompts = value.spawns
      .flatMap((entry) =>
        entry.child.input
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line)),
      )
      .filter((row) => row.type === "prompt");
    assert.deepEqual(
      prompts.map((row) => row.images),
      [[{ type: "image", mimeType: "image/jpeg", data: "aGVsbG8=" }]],
    );
    assert.equal(worker.host.controlProcesses.size, 0);
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("authenticated tool-free worker preserves provider failure classification and completes normally", async () => {
  for (const [assistantError, code] of [
    [undefined, null],
    ["No API key configured", "AUTH_REQUIRED"],
    ["model_not_found", "RUNTIME_MODEL_UNAVAILABLE"],
    ["rate limit exceeded", "RUNTIME_RATE_LIMITED"],
  ]) {
    const value = rpcFixture({ modelOnly: true, assistantError });
    try {
      const worker = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
        executionContract: { runId: "summary-result", source: "compaction" },
      });
      const result = worker.generateModelOnly({
        model: "openai/gpt-5.6",
        prompt: "Summarize",
        operationId: "summary-result",
      });
      if (code) await assert.rejects(result, { code });
      else assert.equal((await result).text, "完成");
      assert.equal(worker.host.controlProcesses.size, 0);
      await value.adapter.stopAll();
    } finally {
      value.cleanup();
    }
  }
});

test("summary preflight fences changed Pi model storage and reaps cancellation", async () => {
  for (const cancel of [false, true]) {
    const behavior = { holdAuthCheck: cancel };
    const value = rpcFixture(behavior);
    try {
      const worker = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
        executionContract: { runId: "summary-preflight", source: "compaction" },
      });
      behavior.onAuthCheck = () =>
        fs.writeFileSync(path.join(worker.host.home, "models-store.json"), "{}\n", { mode: 0o600 });
      const controller = new AbortController();
      const result = worker.generateModelOnly({
        model: null,
        prompt: "Summarize",
        operationId: "summary-preflight",
        signal: controller.signal,
      });
      if (cancel) {
        await waitFor(
          () => value.spawns.some((entry) => entry.args[0] === "auth"),
          "preflight started",
        );
        controller.abort();
      }
      await assert.rejects(result, {
        code: cancel ? "MODEL_ONLY_CANCELED" : "RUNTIME_MODEL_CATALOG_CHANGED",
      });
      assert.equal(
        value.spawns.some((entry) => /"type":"prompt"/u.test(entry.child.input)),
        false,
      );
      assert.equal(worker.host.controlProcesses.size, 0);
      await value.adapter.stopAll();
    } finally {
      value.cleanup();
    }
  }
});

test("a read-only model worker is isolated from a warm writable chat Runtime", async () => {
  const value = rpcFixture({});
  try {
    const warm = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
    });
    const operationId = "memory-extraction-isolated-worker";
    const worker = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy: { approvalPolicy: "never", sandbox: "read-only" },
      executionContract: { runId: operationId, source: "memory_extraction" },
    });
    assert.notEqual(worker.host, warm.host);
    assert.equal(worker.host.mcpExecutionRunId, operationId);
    assert.equal(worker.host.permissionPolicy.sandbox, "read-only");
    assert.equal(warm.host.permissionPolicy.sandbox, "workspace-write");
    assert.equal(
      await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy: { approvalPolicy: "on-request", sandbox: "workspace-write" },
      }),
      warm,
    );
    await value.adapter.stopAll();
  } finally {
    value.cleanup();
  }
});

test("slow startup of an existing Pi session cannot poison it before prompt dispatch", async () => {
  const behavior = {};
  const value = rpcFixture(behavior);
  const keepAlive = setTimeout(() => {}, 3_000);
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const options = { workspace: value.workspace, permissionPolicy };
    const runtime = await value.adapter.acquire(PI_BINDING, options);
    const { session } = await runtime.sessionStart({
      source: "chat:slow-resume",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    });
    const input = {
      sessionId: session.id,
      operationId: "baseline",
      prompt: "first",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    };
    await runtime.turnStart(input);
    await waitFor(() => runtime.host.turnProcesses.size === 0, "baseline exit");
    assert(runtime.host.ledger.snapshot().sessions[0].sessionFile);
    behavior.holdState = true;
    behavior.ignoreKill = true;
    behavior.lingerAfterSettledTurn = true;
    runtime.host.acceptanceTimeoutMs = 100;
    await assert.rejects(runtime.turnStart({ ...input, operationId: "slow-start" }), {
      code: "PI_RPC_STARTUP_TIMEOUT",
    });
    const failed = runtime.host.ledger.snapshot().sessions[0].turns[1];
    assert.equal(failed.acceptance, "failed");
    const child = value.spawns.filter((entry) => entry.command === "/bin/sh").at(-1).child;
    assert.equal(child.closed, false);
    await assert.rejects(runtime.turnStart({ ...input, operationId: "before-startup-exit" }), {
      code: "RUNTIME_SESSION_BUSY",
    });
    const stateRequest = child.input
      .trim()
      .split("\n")
      .map(JSON.parse)
      .find((command) => command.type === "get_state");
    const stored = runtime.host.ledger.snapshot().sessions[0];
    child.send({
      id: stateRequest.id,
      type: "response",
      command: "get_state",
      success: true,
      data: { sessionId: stored.remoteSessionId, sessionFile: stored.sessionFile, messageCount: 2 },
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert(
      !child.input.includes('"type":"prompt"'),
      "late startup must never dispatch the failed request",
    );
    child.finish(null, "SIGKILL");
    await waitFor(() => runtime.host.turnProcesses.size === 0, "slow startup exit");
    await value.adapter.stop(PI_BINDING);
    behavior.holdState = false;
    behavior.ignoreKill = false;
    behavior.lingerAfterSettledTurn = false;
    const restarted = await value.adapter.acquire(PI_BINDING, options);
    await restarted.sessionRead({ sessionId: session.id });
    await restarted.turnStart({ ...input, operationId: "after-slow-start" });
    await waitFor(() => restarted.host.activeTurns.size === 0, "resumed Pi turn");
    await value.adapter.stopAll();
  } finally {
    clearTimeout(keepAlive);
    value.cleanup();
  }
});

test("an ambiguous Pi turn blocks continuation until the old process actually exits", async () => {
  const behavior = { holdPromptAck: true, ignoreKill: true, lingerAfterSettledTurn: true };
  const value = rpcFixture(behavior);
  const keepAlive = setTimeout(() => {}, 3_000);
  try {
    const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
    const runtime = await value.adapter.acquire(PI_BINDING, {
      workspace: value.workspace,
      permissionPolicy,
    });
    const { session } = await runtime.sessionStart({
      source: "chat:slow-exit",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    });
    runtime.host.acceptanceTimeoutMs = 100;
    const input = {
      sessionId: session.id,
      operationId: "ambiguous",
      prompt: "maybe running",
      cwd: value.workspace,
      model: "openai/gpt-5.6",
      permissionPolicy,
    };
    await assert.rejects(runtime.turnStart(input), { code: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN" });
    const child = value.spawns.find((entry) => entry.command === "/bin/sh").child;
    assert.equal(child.closed, false);
    await assert.rejects(runtime.sessionRead({ sessionId: session.id }), {
      code: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
    });
    await assert.rejects(runtime.turnStart({ ...input, operationId: "too-early" }), {
      code: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
    });
    child.finish(null, "SIGKILL");
    await waitFor(() => runtime.host.turnProcesses.size === 0, "confirmed process exit");
    await runtime.sessionRead({ sessionId: session.id });
    await assert.rejects(runtime.turnStart(input), { code: "RUNTIME_TURN_ACCEPTANCE_UNKNOWN" });
    behavior.holdPromptAck = false;
    behavior.ignoreKill = false;
    behavior.lingerAfterSettledTurn = false;
    await runtime.turnStart({ ...input, operationId: "safe-next-operation" });
    await waitFor(() => runtime.host.activeTurns.size === 0, "next operation completion");
    await value.adapter.stopAll();
  } finally {
    clearTimeout(keepAlive);
    value.cleanup();
  }
});

for (const [marker, expectedCode] of [
  ["", "PI_PROCESS_CLOSED"],
  ["PI_TOOL_DESCRIPTION_TOO_LARGE memory_save 16386 16384\n", "PI_TOOL_DESCRIPTION_TOO_LARGE"],
  ["PI_TOOL_CATALOG_TOO_LARGE 262144\n", "PI_TOOL_CATALOG_TOO_LARGE"],
  ["PI_TOOL_CATALOG_TOO_LARGE 262144 private-diagnostic\n", "PI_PROCESS_CLOSED"],
]) {
  test(`transport loss before get_state is definitely rejected with its safe startup cause (${marker.trim() || "no marker"})`, async () => {
    const value = rpcFixture({ closeBeforeState: true, closeBeforeStateStderr: marker });
    try {
      const permissionPolicy = { approvalPolicy: "on-request", sandbox: "workspace-write" };
      const runtime = await value.adapter.acquire(PI_BINDING, {
        workspace: value.workspace,
        permissionPolicy,
      });
      const started = await runtime.sessionStart({
        source: "chat:before-state",
        developerInstructions: "",
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      });
      const input = {
        sessionId: started.session.id,
        operationId: "operation-before-state",
        prompt: "not dispatched",
        model: "openai/gpt-5.6",
        cwd: value.workspace,
        permissionPolicy,
      };
      await assert.rejects(runtime.turnStart(input), (error) => {
        assert.equal(error.code, expectedCode);
        assert.equal(JSON.stringify(error).includes("private-diagnostic"), false);
        if (expectedCode === "PI_TOOL_CATALOG_TOO_LARGE")
          assert.match(error.failure?.message, /工具目录响应超过 262144 字节/u);
        return true;
      });
      await waitFor(() => runtime.host.activeTurns.size === 0, "pre-prompt Pi failure");
      const snapshot = runtime.host.ledger.snapshot();
      assert.equal(snapshot.sessions[0].sessionFile, null);
      assert.equal(snapshot.sessions[0].turns[0].acceptance, "failed");
      await assert.rejects(runtime.turnStart(input), { code: expectedCode });
      const turnSpawns = value.spawns.filter((entry) => entry.command === "/bin/sh");
      assert.equal(turnSpawns.length, 1, "duplicate operations are not replayed");
      assert.doesNotMatch(turnSpawns[0].child.input, /"type":"prompt"/u);
      await runtime.sessionRead({ sessionId: started.session.id, includeTurns: true });
      await value.adapter.stopAll();
    } finally {
      value.cleanup();
    }
  });
}
