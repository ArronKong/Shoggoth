"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const net = require("node:net");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { HermesGatewaySocket } = require("../app/core/hermes-gateway-rpc");
const { materialize, DEFAULT_SOURCE } = require("./hermes-selection-host-patch.cjs");
const { execFileSync } = require("node:child_process");
const SOURCE = process.env.SHOGGOTH_TEST_HERMES_SOURCE || DEFAULT_SOURCE;
const PYTHON = process.env.SHOGGOTH_TEST_HERMES_PYTHON || path.join(SOURCE, "venv/bin/python");
const ADAPTER = "shoggoth_shared_capabilities";
const MODEL = "sgh-selection-offline-model";
const token = "sgh-selection-local-session-token";
const root = fs.mkdtempSync("/private/tmp/sgh-selection-proof-");
const HOST = path.join(root, "host");
const requests = [];
const events = [];
let host;
let socket;
let holdResponse;
let releaseHold;
let logSize = 0;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function wait(predicate, label, timeout = 40000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await predicate()) return;
    if (host?.exitCode != null) throw new Error("Hermes process exited before " + label);
    await sleep(100);
  }
  throw new Error(label + " timeout");
}
function reply(response, body) {
  if (response.writableEnded || response.destroyed) return;
  const message = { role: "assistant", content: "Offline selected turn completed" };
  response.writeHead(200, {
    "content-type": body.stream ? "text/event-stream" : "application/json",
  });
  if (!body.stream)
    response.end(
      JSON.stringify({
        id: "sgh-local",
        object: "chat.completion",
        created: 1,
        model: MODEL,
        choices: [{ index: 0, message, finish_reason: "stop" }],
        usage: { prompt_tokens: 16, completion_tokens: 8, total_tokens: 24 },
      }),
    );
  else {
    response.write(
      "data: " +
        JSON.stringify({
          id: "sgh-local",
          object: "chat.completion.chunk",
          created: 1,
          model: MODEL,
          choices: [{ index: 0, delta: message, finish_reason: null }],
        }) +
        "\n\n",
    );
    response.write(
      "data: " +
        JSON.stringify({
          id: "sgh-local",
          object: "chat.completion.chunk",
          created: 1,
          model: MODEL,
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        }) +
        "\n\n",
    );
    response.end("data: [DONE]\n\n");
  }
}
const server = http.createServer(async (req, res) => {
  if (req.method === "GET" && req.url === "/v1/models") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: MODEL, object: "model" }] }));
    return;
  }
  if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
    res.writeHead(404);
    res.end();
    return;
  }
  let raw = "";
  for await (const c of req) {
    raw += c;
    if (raw.length > 4000000) {
      res.destroy();
      return;
    }
  }
  const body = JSON.parse(raw);
  requests.push(body);
  const users = body.messages.filter((m) => m.role === "user");
  if (JSON.stringify(users.at(-1)?.content).includes("SGH hold-") && !holdResponse) {
    holdResponse = res;
    releaseHold = () => {
      reply(res, body);
      holdResponse = null;
      releaseHold = null;
    };
    return;
  }
  reply(res, body);
});
async function freePort() {
  const s = net.createServer();
  await new Promise((resolve, reject) => {
    s.once("error", reject);
    s.listen(0, "127.0.0.1", resolve);
  });
  const port = s.address().port;
  await new Promise((r) => s.close(r));
  return port;
}
async function createSession() {
  const result = await socket.request("session.create", {
    cols: 100,
    source: "desktop",
    model: MODEL,
    provider: "custom",
    cwd: path.join(root, "workspace"),
  });
  assert.equal(typeof result.session_id, "string");
  return result.session_id;
}
function envelope(generation, tag) {
  return {
    version: 1,
    operation_id: "op-" + tag,
    dispatch_ref: "ref-" + tag,
    selection_digest: crypto.createHash("sha256").update(tag).digest("hex"),
    required_adapter_id: ADAPTER,
    adapter_generation: generation,
  };
}
async function receipt(sid, e) {
  return (
    await socket.request("prompt.selection.get", { session_id: sid, operation_id: e.operation_id })
  ).selection_dispatch;
}
async function settled(sid, e, state) {
  let result;
  await wait(async () => {
    result = await receipt(sid, e);
    return result.state === state;
  }, "receipt " + state);
  return result;
}
async function run() {
  assert.ok(
    process.argv.slice(2).every((arg) => arg === "--unit"),
    "Only --unit is accepted; no live/remote mode exists",
  );
  const patch = await materialize({ source: SOURCE, output: HOST });
  const testEnv = {
    HOME: root,
    HERMES_HOME: path.join(root, "unit-home"),
    PATH: process.env.PATH || "/usr/bin:/bin",
    PYTHONPATH: HOST,
    PYTHONDONTWRITEBYTECODE: "1",
    LANG: "en_US.UTF-8",
  };
  fs.mkdirSync(testEnv.HERMES_HOME);
  execFileSync(PYTHON, [path.join(__dirname, "fixtures/hermes-selection-dispatch-unit.py")], {
    cwd: HOST,
    env: testEnv,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
  });
  execFileSync(PYTHON, ["scripts/gen_gateway_contracts.py", "--check"], {
    cwd: HOST,
    env: testEnv,
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 15000,
  });
  if (process.argv.includes("--unit")) {
    console.log(
      JSON.stringify({
        ok: true,
        sourceCommit: patch.sourceCommit,
        unitTests: 18,
        generatedContracts: true,
        notProductAcceptance: true,
      }),
    );
    return;
  }
  const home = path.join(root, "home");
  const plugin = path.join(home, "plugins", ADAPTER);
  fs.mkdirSync(plugin, { recursive: true });
  fs.mkdirSync(path.join(root, "workspace"));
  const gateLog = path.join(root, "gate.jsonl");
  fs.writeFileSync(
    path.join(plugin, "plugin.yaml"),
    "name: " +
      ADAPTER +
      "\nversion: 0.1.0\ndescription: Isolated selection admission proof.\nauthor: Shoggoth\nkind: standalone\n",
  );
  fs.writeFileSync(
    path.join(plugin, "__init__.py"),
    `import json\nimport pathlib\nimport time\n\ndef register(ctx):\n    def gate(*, selection, identity):\n        with pathlib.Path(${JSON.stringify(gateLog)}).open('a') as out:\n            out.write(json.dumps({'selection':dict(selection), 'identity':dict(identity)}) + '\\n')\n        if selection['dispatch_ref'].startswith('ref-gate-error'):\n            raise RuntimeError('synthetic gate failure')\n        if selection['dispatch_ref'].startswith('ref-gate-timeout'):\n            time.sleep(3)\n        return {'dispatch_ref':selection['dispatch_ref'], 'selection_digest':selection['selection_digest'], 'adapter_generation':selection['adapter_generation'], 'context':'   ' if selection['dispatch_ref'].startswith('ref-gate-empty-context') else 'Selected fixture capability SGH_SELECTED_CONTEXT'}\n    def finish(*, selection, identity, outcome):\n        if selection['dispatch_ref'].startswith('ref-finish-error'):\n            raise RuntimeError('synthetic finish failure')\n        with pathlib.Path(${JSON.stringify(gateLog)}).open('a') as out:\n            out.write(json.dumps({'phase':'finish','selection':dict(selection), 'identity':dict(identity), 'outcome':outcome}) + '\\n')\n        return {key:selection[key] for key in ('dispatch_ref','selection_digest','adapter_generation')}\n    ctx.register_selection_dispatch_gate(gate, metadata={'instance_id':'sgh-fixture-instance','agent_id':'hermes-default'}, finish=finish)\n`,
  );
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  fs.writeFileSync(
    path.join(home, "config.yaml"),
    `model:\n  default: ${MODEL}\n  provider: custom\n  base_url: http://127.0.0.1:${server.address().port}/v1\n  api_key: fixture-only\n  api_mode: chat_completions\n  context_length: 128000\nauxiliary:\n  title_generation:\n    enabled: false\n    model_upgrade_enabled: false\nplugins:\n  enabled: [${ADAPTER}]\n  entries:\n    ${ADAPTER}:\n      allow_selection_dispatch_gate: true\ndashboard:\n  input_mode: interrupt\n  process_isolation:\n    enabled: false\n`,
  );
  const port = await freePort();
  host = spawn(
    PYTHON,
    ["-m", "hermes_cli.main", "serve", "--isolated", "--port", String(port), "--no-open"],
    {
      cwd: HOST,
      env: {
        HOME: root,
        HERMES_HOME: home,
        PATH: process.env.PATH || "/usr/bin:/bin",
        PYTHONPATH: HOST,
        PYTHONDONTWRITEBYTECODE: "1",
        LANG: "en_US.UTF-8",
        HERMES_DASHBOARD_SESSION_TOKEN: token,
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    },
  );
  const logs = [];
  for (const stream of [host.stdout, host.stderr])
    stream.on("data", (c) => {
      logs.push(String(c));
      logSize += c.length;
      while (logSize > 12000) {
        logSize -= Buffer.byteLength(logs.shift() || "");
      }
    });
  await wait(async () => {
    try {
      const s = new HermesGatewaySocket(
        { baseUrl: "http://127.0.0.1:" + port, token },
        { label: "selection-proof", onEvent: (e) => events.push(e) },
      );
      try {
        await s.ensureConnected();
        socket = s;
        return true;
      } catch {
        s.close();
        return false;
      }
    } catch {
      return false;
    }
  }, "Gateway ready");
  const ordinary = await createSession();
  const beforeOrdinary = requests.length;
  await socket.request("prompt.submit", { session_id: ordinary, text: "SGH ordinary turn" });
  await wait(() => requests.length > beforeOrdinary, "ordinary model");
  await wait(
    () => events.some((e) => e.type === "message.complete" && e.session_id === ordinary),
    "ordinary complete",
  );
  assert.equal(requests.length, beforeOrdinary + 1);
  assert.ok(!JSON.stringify(requests.at(-1)).includes("SGH_SELECTED_CONTEXT"));
  const sid = await createSession();
  const caps = await socket.request("prompt.selection.capabilities", { session_id: sid });
  assert.equal(caps.version, 1);
  assert.equal(caps.adapters.length, 1);
  assert.equal(caps.adapters[0].required_adapter_id, ADAPTER);
  assert.equal(caps.adapters[0].instance_id, "sgh-fixture-instance");
  assert.equal(caps.adapters[0].agent_id, "hermes-default");
  assert.ok(caps.runtime_session_id);
  const generation = caps.adapters[0].adapter_generation;
  const selected = envelope(generation, "normal");
  const baseline = requests.length;
  const accepted = await socket.request("prompt.submit", {
    session_id: sid,
    text: "SGH selected no tool turn",
    selection_dispatch: selected,
  });
  assert.ok(accepted.selection_dispatch.dispatch_id);
  const done = await settled(sid, selected, "complete");
  assert.equal(requests.length, baseline + 1);
  assert.ok(JSON.stringify(requests.at(-1)).includes("SGH_SELECTED_CONTEXT"));
  for (const k of ["operation_id", "dispatch_ref", "selection_digest", "adapter_generation"])
    assert.ok(!JSON.stringify(requests.at(-1)).includes(selected[k]), "nonmodel envelope " + k);
  assert.ok(done.actual_task_id && done.actual_turn_id && done.actual_session_id);
  assert.equal(done.actual_session_id, caps.runtime_session_id);
  assert.equal(done.dispatch_id, accepted.selection_dispatch.dispatch_id);
  for (const k of Object.keys(selected)) assert.equal(done[k], selected[k]);
  const replayBefore = requests.length;
  const replay = await socket.request("prompt.submit", {
    session_id: sid,
    text: "SGH selected no tool turn",
    selection_dispatch: selected,
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.selection_dispatch.dispatch_id, done.dispatch_id);
  await sleep(150);
  assert.equal(requests.length, replayBefore);
  await assert.rejects(
    () =>
      socket.request("prompt.submit", {
        session_id: sid,
        text: "different selected prompt",
        selection_dispatch: selected,
      }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  const missing = envelope(generation, "missing");
  missing.required_adapter_id = "missing_adapter";
  const missingCount = requests.length;
  await assert.rejects(
    () =>
      socket.request("prompt.submit", {
        session_id: sid,
        text: "SGH absent adapter",
        selection_dispatch: missing,
      }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  await sleep(100);
  assert.equal(requests.length, missingCount);
  for (const tag of ["gate-error", "gate-timeout", "gate-empty-context"]) {
    const ns = await createSession();
    const e = envelope(generation, tag);
    const count = requests.length;
    await socket.request("prompt.submit", {
      session_id: ns,
      text: "SGH denied turn",
      selection_dispatch: e,
    });
    const failed = await settled(ns, e, "failed");
    assert.equal(
      failed.error_code,
      tag === "gate-error"
        ? "SELECTION_GATE_FAILED"
        : tag === "gate-timeout"
          ? "SELECTION_GATE_TIMEOUT"
          : "SELECTION_PROOF_INVALID",
    );
    await sleep(tag === "gate-timeout" ? 1100 : 100);
    assert.equal(requests.length, count);
    assert.ok(failed.actual_task_id && failed.actual_turn_id);
  }
  const queueSid = await createSession();
  const hold = envelope(generation, "hold");
  await socket.request("prompt.submit", {
    session_id: queueSid,
    text: "SGH hold-1",
    selection_dispatch: hold,
  });
  await wait(() => releaseHold != null, "held model");
  const holdReplay = await socket.request("prompt.submit", {
    session_id: queueSid,
    text: "SGH hold-1",
    selection_dispatch: hold,
  });
  assert.equal(holdReplay.replayed, true);
  const immutableRequest = JSON.stringify(requests.at(-1));
  const steerCount = requests.length;
  await assert.rejects(
    () =>
      socket.request("prompt.submit", { session_id: queueSid, text: "SGH ordinary correction" }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  for (const method of ["session.steer", "session.redirect"])
    await assert.rejects(
      () => socket.request(method, { session_id: queueSid, text: "SGH direct correction" }),
      (e) => e.jsonRpc && e.code === 4096,
    );
  await assert.rejects(
    () => socket.request("session.undo", { session_id: queueSid }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  await assert.rejects(
    () =>
      socket.request("prompt.submit", {
        session_id: queueSid,
        text: "SGH rewind",
        truncate_before_user_ordinal: 0,
        confirm_truncate: true,
        confirm_empty_truncate: true,
      }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  assert.equal(JSON.stringify(requests.at(-1)), immutableRequest);
  assert.equal(requests.length, steerCount);
  await assert.rejects(
    () =>
      socket.request("prompt.submit", {
        session_id: queueSid,
        text: "SGH selected steer",
        selection_dispatch: envelope(generation, "steer"),
      }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  assert.equal(requests.length, steerCount);
  const queued = [envelope(generation, "queued-a"), envelope(generation, "queued-b")];
  for (const e of queued) {
    const q = await socket.request("prompt.submit", {
      session_id: queueSid,
      text: "SGH identical queue text",
      selection_dispatch: e,
      queued: true,
    });
    assert.equal(q.status, "queued");
    assert.equal(q.selection_dispatch.state, "queued");
    for (const k of Object.keys(e)) assert.equal(q.selection_dispatch[k], e[k]);
  }
  const queueBaseline = requests.length;
  releaseHold();
  const receipts = [];
  for (const e of [hold, ...queued]) receipts.push(await settled(queueSid, e, "complete"));
  assert.equal(requests.length, queueBaseline + 2);
  assert.equal(new Set(receipts.map((r) => r.actual_turn_id)).size, 3);
  assert.ok(receipts.every((r) => r.actual_task_id));
  assert.equal(new Set(receipts.map((r) => r.actual_task_id + ":" + r.actual_turn_id)).size, 3);
  const gateEvents = fs.readFileSync(gateLog, "utf8").trim().split("\n").map(JSON.parse);
  for (const r of [done, ...receipts]) {
    const match = gateEvents.filter(
      (e) => e.phase !== "finish" && e.selection.operation_id === r.operation_id,
    );
    assert.equal(match.length, 1);
    assert.deepEqual(match[0].identity, {
      runtime_session_id: r.actual_session_id,
      task_id: r.actual_task_id,
      turn_id: r.actual_turn_id,
    });
    const finish = gateEvents.filter(
      (e) => e.phase === "finish" && e.selection.operation_id === r.operation_id,
    );
    assert.equal(finish.length, 1);
    assert.equal(finish[0].outcome, "complete");
    assert.deepEqual(finish[0].identity, match[0].identity);
  }
  await assert.rejects(
    () =>
      socket.request("prompt.selection.get", {
        session_id: ordinary,
        operation_id: selected.operation_id,
      }),
    (e) => e.jsonRpc && e.code === 4096,
  );
  const stoppedSid = await createSession();
  const stopped = envelope(generation, "stopped");
  await socket.request("prompt.submit", {
    session_id: stoppedSid,
    text: "SGH hold-3",
    selection_dispatch: stopped,
  });
  await wait(() => releaseHold != null, "stop held model");
  const cancelledQueue = envelope(generation, "cancelled-queue");
  const cancelledAccepted = await socket.request("prompt.submit", {
    session_id: stoppedSid,
    text: "SGH cancelled queue",
    selection_dispatch: cancelledQueue,
    queued: true,
  });
  assert.equal(cancelledAccepted.selection_dispatch.state, "queued");
  const stoppedCount = requests.length;
  await socket.request("session.interrupt", { session_id: stoppedSid });
  const cancelledReceipt = await settled(stoppedSid, cancelledQueue, "cancelled");
  assert.equal(cancelledReceipt.actual_task_id, null);
  assert.equal(cancelledReceipt.error_code, "SELECTION_CANCELLED");
  await sleep(100);
  assert.equal(requests.length, stoppedCount);
  const stoppedReceipt = await settled(stoppedSid, stopped, "stopped");
  releaseHold?.();
  const stoppedEvents = fs
    .readFileSync(gateLog, "utf8")
    .trim()
    .split("\n")
    .map(JSON.parse)
    .filter((e) => e.phase === "finish" && e.selection.operation_id === stopped.operation_id);
  assert.equal(stoppedEvents.length, 1);
  assert.equal(stoppedEvents[0].outcome, "stopped");
  assert.deepEqual(stoppedEvents[0].identity, {
    runtime_session_id: stoppedReceipt.actual_session_id,
    task_id: stoppedReceipt.actual_task_id,
    turn_id: stoppedReceipt.actual_turn_id,
  });
  const unconfirmedSid = await createSession();
  const unconfirmed = envelope(generation, "finish-error");
  const unconfirmedCount = requests.length;
  await socket.request("prompt.submit", {
    session_id: unconfirmedSid,
    text: "SGH finish confirmation failure",
    selection_dispatch: unconfirmed,
  });
  const unknown = await settled(unconfirmedSid, unconfirmed, "unknown");
  assert.equal(unknown.error_code, "SELECTION_FINISH_UNCONFIRMED");
  assert.equal(requests.length, unconfirmedCount + 1);
  const unconfirmedReplay = await socket.request("prompt.submit", {
    session_id: unconfirmedSid,
    text: "SGH finish confirmation failure",
    selection_dispatch: unconfirmed,
  });
  assert.equal(unconfirmedReplay.replayed, true);
  assert.equal(unconfirmedReplay.selection_dispatch.state, "unknown");
  await sleep(100);
  assert.equal(requests.length, unconfirmedCount + 1);
  const revokedSid = await createSession();
  await socket.request("prompt.submit", { session_id: revokedSid, text: "SGH hold-2" });
  await wait(() => releaseHold != null, "revoke held model");
  const revoke = envelope(generation, "revoked");
  await socket.request("prompt.submit", {
    session_id: revokedSid,
    text: "SGH queued revoked",
    selection_dispatch: revoke,
    queued: true,
  });
  const revokedCount = requests.length;
  const config = path.join(home, "config.yaml");
  const originalConfig = fs.readFileSync(config, "utf8");
  fs.writeFileSync(
    config,
    originalConfig.replace(
      "allow_selection_dispatch_gate: true",
      "allow_selection_dispatch_gate: false",
    ),
  );
  releaseHold();
  const failedRevoke = await settled(revokedSid, revoke, "failed");
  assert.equal(failedRevoke.error_code, "SELECTION_ADAPTER_UNAVAILABLE");
  await sleep(200);
  assert.equal(requests.length, revokedCount);
  fs.writeFileSync(config, originalConfig);
  const resumeCount = requests.length;
  for (const [oldSid, originalReceipt, originalEnvelope, prompt] of [
    [sid, done, selected, "SGH selected no tool turn"],
    [unconfirmedSid, unknown, unconfirmed, "SGH finish confirmation failure"],
  ]) {
    await socket.request("session.close", { session_id: oldSid });
    const resumed = await socket.request("session.resume", {
      session_id: originalReceipt.actual_session_id,
      cols: 100,
      source: "desktop",
    });
    assert.notEqual(resumed.session_id, oldSid);
    const resumedCaps = await socket.request("prompt.selection.capabilities", {
      session_id: resumed.session_id,
    });
    assert.equal(resumedCaps.runtime_session_id, originalReceipt.actual_session_id);
    const queried = await receipt(resumed.session_id, originalEnvelope);
    assert.deepEqual(queried, originalReceipt);
    const replayed = await socket.request("prompt.submit", {
      session_id: resumed.session_id,
      text: prompt,
      selection_dispatch: originalEnvelope,
    });
    assert.equal(replayed.replayed, true);
    assert.deepEqual(replayed.selection_dispatch, originalReceipt);
    await assert.rejects(
      () =>
        socket.request("prompt.selection.get", {
          session_id: oldSid,
          operation_id: originalEnvelope.operation_id,
        }),
      (e) => e.jsonRpc && e.code === 4001,
    );
  }
  await sleep(200);
  assert.equal(
    requests.length,
    resumeCount,
    "resume and unknown replay must not issue model requests",
  );
  const ordinaryActive = await createSession();
  await socket.request("prompt.submit", { session_id: ordinaryActive, text: "SGH hold-4" });
  await wait(() => releaseHold != null, "ordinary active model");
  const ordinaryActiveCount = requests.length;
  const ordinarySteer = await socket.request("session.steer", {
    session_id: ordinaryActive,
    text: "SGH ordinary steer",
  });
  assert.equal(ordinarySteer.status, "queued");
  const ordinaryRedirect = await socket.request("prompt.submit", {
    session_id: ordinaryActive,
    text: "SGH ordinary redirect",
  });
  assert.equal(ordinaryRedirect.status, "redirected");
  await wait(() => requests.length > ordinaryActiveCount, "ordinary redirect model");
  assert.ok(!JSON.stringify(requests.at(-1)).includes("SGH_SELECTED_CONTEXT"));
  releaseHold?.();
  await wait(
    () => events.some((e) => e.type === "message.complete" && e.session_id === ordinaryActive),
    "ordinary active complete",
  );
  const eventSid = await createSession();
  const eventOffset = events.length;
  await socket.request("prompt.submit", { session_id: eventSid, text: "SGH hold-ordinary-events" });
  await wait(() => releaseHold != null, "ordinary held event turn");
  const eventQueued = envelope(generation, "queued-event-identity");
  const eventAck = await socket.request("prompt.submit", {
    session_id: eventSid,
    text: "SGH selected queued event identity",
    selection_dispatch: eventQueued,
    queued: true,
  });
  assert.equal(eventAck.status, "queued");
  assert.equal(eventAck.selection_dispatch.actual_turn_id, null);
  assert.equal(
    events
      .slice(eventOffset)
      .some(
        (e) =>
          e.selection_dispatch?.operation_id === eventQueued.operation_id &&
          e.selection_dispatch?.actual_turn_id,
      ),
    false,
  );
  releaseHold();
  const eventDone = await settled(eventSid, eventQueued, "complete");
  await wait(
    () =>
      events
        .slice(eventOffset)
        .some(
          (e) =>
            e.type === "message.complete" &&
            e.selection_dispatch?.operation_id === eventQueued.operation_id,
        ),
    "queued selected terminal event",
  );
  const eventFrames = events.slice(eventOffset).filter((e) => e.session_id === eventSid);
  const previousComplete = eventFrames.findIndex(
    (e) => e.type === "message.complete" && !e.selection_dispatch,
  );
  const selectedBound = eventFrames.findIndex(
    (e) =>
      e.type === "selection.dispatch.bound" &&
      e.selection_dispatch?.operation_id === eventQueued.operation_id,
  );
  assert.ok(previousComplete >= 0 && selectedBound > previousComplete);
  for (const e of eventFrames.filter(
    (e) =>
      e.type === "message.delta" ||
      e.type === "message.complete" ||
      e.type === "selection.dispatch.bound",
  )) {
    if (!e.selection_dispatch) {
      assert.ok(eventFrames.indexOf(e) < selectedBound);
      continue;
    }
    const p = e.selection_dispatch;
    for (const k of Object.keys(eventQueued)) assert.equal(p[k], eventQueued[k]);
    assert.equal(p.actual_session_id, eventDone.actual_session_id);
    assert.equal(p.runtime_session_id, eventDone.actual_session_id);
    assert.equal(p.actual_task_id, eventDone.actual_task_id);
    assert.equal(p.actual_turn_id, eventDone.actual_turn_id);
    assert.equal(p.dispatch_id, eventDone.dispatch_id);
  }
  assert.ok(
    eventFrames.some(
      (e) =>
        e.type === "message.delta" &&
        e.selection_dispatch?.operation_id === eventQueued.operation_id,
    ),
  );
  assert.ok(
    eventFrames.some(
      (e) => e.type === "message.complete" && e.selection_dispatch?.state === "complete",
    ),
  );
  console.log(
    JSON.stringify({
      ok: true,
      host: "hermes",
      pinnedCommit: patch.sourceCommit,
      unitTests: 18,
      generatedContracts: true,
      normalPromptSubmit: true,
      ordinaryModelRequests: 1,
      selectedNoToolModelRequests: 1,
      adapterAbsenceModelRequests: 0,
      gateErrorModelRequests: 0,
      gateTimeoutModelRequests: 0,
      emptyGateContextModelRequests: 0,
      queuedRevocationModelRequests: 0,
      immutableQueuedTurns: 2,
      exactIdentity: true,
      nonModelEnvelope: true,
      replayNoResend: true,
      selectedSteerRejected: true,
      selectedActiveOrdinaryMutationRejected: true,
      ordinaryActiveSteerRedirectPreserved: true,
      queuedStopModelRequests: 0,
      physicalOwnerResumeQuery: true,
      unknownResumeNoRemint: true,
      queuedEventIdentityIsolated: true,
      exactCompletion: true,
      exactStoppedOutcome: true,
      finishFailureUnknownNoResend: true,
      notProductAcceptance: true,
    }),
  );
}
run()
  .catch((e) => {
    console.error(
      "Hermes selection proof failed: " +
        (e.code === "EPERM" ? "loopback permission denied" : e.message),
    );
    process.exitCode = 1;
  })
  .finally(async () => {
    socket?.close();
    releaseHold?.();
    if (host?.pid) {
      try {
        process.kill(-host.pid, "SIGTERM");
      } catch {}
      await Promise.race([new Promise((r) => host.once("close", r)), sleep(4000)]);
      if (host.exitCode == null) {
        try {
          process.kill(-host.pid, "SIGKILL");
        } catch {}
      }
    }
    await new Promise((r) => server.close(r));
    fs.rmSync(root, { recursive: true, force: true });
  });
