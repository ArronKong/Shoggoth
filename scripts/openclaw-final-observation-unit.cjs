"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { OpenClawBackend } = require("../app/core/openclaw-backend");

const PARAMS = {
  agentId: "main",
  sessionKey: "agent:main:dashboard:example",
  idempotencyKey: "run-1",
  message: "test",
};

function fixture() {
  const sent = [];
  const socket = { readyState: 1, send: (raw) => sent.push(JSON.parse(raw)), close() {} };
  const backend = new OpenClawBackend({ authResolver: {} });
  backend._ws = socket;
  function receive(payload, options = {}) {
    const frame = { type: "res", id: options.id || sent.at(-1).id, ok: true, payload };
    const from = options.socket || socket;
    backend._observeFinalResponse(frame, from);
    const pending = backend._pending.get(frame.id);
    if (pending?.socket === from) {
      backend._pending.delete(frame.id);
      pending.resolve(payload);
    }
  }
  return { backend, socket, sent, receive };
}

const accepted = () => ({
  runId: PARAMS.idempotencyKey,
  sessionKey: PARAMS.sessionKey,
  agentId: PARAMS.agentId,
  status: "accepted",
});
const final = () => ({
  runId: PARAMS.idempotencyKey,
  status: "ok",
  result: { payloads: [{ text: "answer" }] },
});

test("agent acceptance resolves immediately while its second exact RPC response remains observable", async (t) => {
  const { backend, receive } = fixture();
  t.after(() => backend.stop());
  const observed = [];
  const response = backend.requestWithFinalObservation("agent", PARAMS, {
    onFinal: (value) => observed.push(value),
  });
  receive(accepted());
  assert.equal((await response).status, "accepted");
  assert.equal(backend._pending.size, 0);
  assert.equal(backend._finalObservers.size, 1);
  receive(final());
  assert.equal(observed.length, 1);
  assert.equal(observed[0].payload.result.payloads[0].text, "answer");
  assert.equal(backend._finalObservers.size, 0);
  receive(final());
  assert.equal(observed.length, 1);
});

test("observer rejects wrong request, socket, run, session, or Agent identities", async (t) => {
  for (const mismatch of ["request", "socket", "run", "session", "agent"]) {
    const { backend, receive } = fixture();
    t.after(() => backend.stop());
    const observed = [],
      closed = [];
    const response = backend.requestWithFinalObservation("agent", PARAMS, {
      onFinal: (value) => observed.push(value),
      onClose: () => closed.push(true),
    });
    receive(accepted());
    await response;
    const payload = final(),
      options = {};
    if (mismatch === "request") options.id = "another-request";
    if (mismatch === "socket") options.socket = {};
    if (mismatch === "run") payload.runId = "another-run";
    if (mismatch === "session") payload.sessionKey = "another-session";
    if (mismatch === "agent") payload.agentId = "another-agent";
    receive(payload, options);
    assert.equal(observed.length, 0);
    if (["request", "socket"].includes(mismatch)) {
      assert.equal(closed.length, 0);
      receive(final());
      assert.equal(observed.length, 1);
    } else {
      assert.equal(closed.length, 1);
      assert.equal(backend._finalObservers.size, 0);
    }
  }
});

test("an acceptance timeout retains only its bounded observer so late output can reconcile", async (t) => {
  const { backend, receive } = fixture();
  t.after(() => backend.stop());
  const observed = [];
  const response = backend.requestWithFinalObservation(
    "agent",
    PARAMS,
    { onFinal: (value) => observed.push(value) },
    5,
  );
  await assert.rejects(response, /timeout/u);
  assert.equal(backend._pending.size, 0);
  assert.equal(backend._finalObservers.size, 1);
  receive(final());
  assert.equal(observed.length, 1);
  assert.equal(backend._finalObservers.size, 0);
});

test("old socket close does not flush new socket observations; stop and abort release callbacks", async (t) => {
  const { backend, socket, receive } = fixture();
  t.after(() => backend.stop());
  const controller = new AbortController();
  let closed = 0;
  const response = backend.requestWithFinalObservation("agent", PARAMS, {
    signal: controller.signal,
    onFinal() {},
    onClose() {
      closed++;
    },
  });
  receive(accepted());
  await response;
  backend._flushPending(new Error("old socket closed"), {});
  assert.equal(backend._finalObservers.size, 1);
  controller.abort();
  assert.equal(closed, 1);
  assert.equal(backend._finalObservers.size, 0);
  const next = backend.requestWithFinalObservation("agent", PARAMS, {
    onFinal() {},
    onClose() {
      closed++;
    },
  });
  receive(accepted(), { socket });
  await next;
  await backend.stop();
  assert.equal(closed, 2);
  assert.equal(backend._finalObservers.size, 0);
});

test("ordinary RPC behavior stays one-response and observer exceptions stay isolated", async (t) => {
  const { backend, receive } = fixture();
  t.after(() => backend.stop());
  const plain = backend.request("tasks.list", {});
  receive({ tasks: [] });
  assert.deepEqual(await plain, { tasks: [] });
  assert.equal(backend._finalObservers.size, 0);
  const observed = backend.requestWithFinalObservation("agent", PARAMS, {
    onFinal() {
      throw new Error("observer failure");
    },
  });
  receive(accepted());
  await observed;
  assert.doesNotThrow(() => receive(final()));
  assert.equal(backend._finalObservers.size, 0);
});

test("assistant drafts are bound to the original run and socket with ordered snapshots, excluding reasoning", async (t) => {
  const { backend, socket, receive } = fixture();
  t.after(() => backend.stop());
  const drafts = [];
  const response = backend.requestWithFinalObservation("agent", PARAMS, {
    onFinal() {},
    onAssistant: (data) => drafts.push(data),
  });
  receive(accepted());
  await response;
  const event = (seq, extra = {}, data = { text: "正在核对", delta: "核对" }) => ({
    type: "event",
    event: "agent",
    payload: {
      runId: PARAMS.idempotencyKey,
      sessionKey: PARAMS.sessionKey,
      stream: "assistant",
      seq,
      data,
      ...extra,
    },
  });
  backend._observeAssistantEvent(event(1), {});
  backend._observeAssistantEvent(event(1, { runId: "other" }), socket);
  backend._observeAssistantEvent(event(1, { sessionKey: "other" }), socket);
  backend._observeAssistantEvent(event(1, { agentId: "other" }), socket);
  backend._observeAssistantEvent(event(1, { stream: "thinking" }), socket);
  backend._observeAssistantEvent(event(1, {}, { text: "私有推理", phase: "analysis" }), socket);
  assert.equal(drafts.length, 0);
  backend._observeAssistantEvent(event(2), socket);
  backend._observeAssistantEvent(event(2), socket);
  backend._observeAssistantEvent(event(1), socket);
  backend._observeAssistantEvent(event(3, {}, { replace: true, text: "" }), socket);
  assert.deepEqual(drafts, [
    { text: "正在核对", delta: "核对" },
    { replace: true, text: "" },
  ]);
  receive(final());
  backend._observeAssistantEvent(event(4), socket);
  assert.equal(drafts.length, 2, "terminal response removes its draft observer");
});

test("direct OpenClaw chat RPC rejects unsupported plugin selection before sending a frame", async (t) => {
  const { backend, sent, receive } = fixture();
  t.after(() => backend.stop());
  for (const selection of [[], [{ installationId: "plugin-one", revision: 1 }]]) {
    await assert.rejects(
      backend.request("chat.send", { ...PARAMS, pluginSelection: selection }),
      (error) => error?.code === "PLUGIN_SELECTION_UNAVAILABLE",
    );
  }
  assert.equal(sent.length, 0);
  assert.equal(backend._pending.size, 0);
  const ordinary = backend.request("chat.send", PARAMS);
  assert.equal(sent.length, 1);
  receive({ runId: PARAMS.idempotencyKey, status: "started" });
  assert.equal((await ordinary).status, "started");
});
