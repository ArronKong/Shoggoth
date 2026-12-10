#!/usr/bin/env node
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const Module = require("node:module");
class Socket extends EventEmitter {
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];
  constructor(url) {
    super();
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    Socket.instances.push(this);
  }
  send(raw) {
    this.sent.push(JSON.parse(raw));
  }
  close(code, reason) {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.emit("close", code, reason);
  }
  terminate() {
    this.close();
  }
  receive(frame) {
    this.emit("message", Buffer.from(JSON.stringify(frame)));
  }
}
class Server extends EventEmitter {
  handleUpgrade(_req, socket, _head, callback) {
    callback(socket.client);
  }
}
const originalLoad = Module._load;
let OpenClawBackend, attachChatBroker;
try {
  Module._load = function (name, ...args) {
    return name === "ws"
      ? { WebSocket: Socket, WebSocketServer: Server }
      : originalLoad.call(this, name, ...args);
  };
  ({ OpenClawBackend } = require("../app/core/openclaw-backend"));
  ({ attachChatBroker } = require("../app/core/chat-broker"));
} finally {
  Module._load = originalLoad;
}
const { generateIdentity } = require("../app/core/device-auth");
const { endpointDigest } = require("../app/core/upstream-endpoint-generation");
const identity = generateIdentity();
const auth = { ...identity, token: "isolated-fixture-token", scopes: ["operator.read"] };
const hello = {
  type: "hello-ok",
  protocol: 4,
  server: { version: "2026.9.1" },
  features: { methods: [], events: [], capabilities: [] },
  auth: {
    role: "operator",
    scopes: ["operator.read"],
    deviceToken: "issued-fixture-token",
    issuedAtMs: 1,
  },
  policy: { maxPayload: 100000, maxBufferedBytes: 200000 },
};
const tick = () => new Promise((resolve) => setImmediate(resolve));
function deferred() {
  let resolve, reject;
  const promise = new Promise((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}
function resolverFixture() {
  const pending = [],
    urls = [],
    stored = [];
  return {
    pending,
    urls,
    stored,
    resolver: {
      resolveConnectAuth() {
        throw new Error("synchronous resolver must not run");
      },
      resolveConnectAuthAsync(url) {
        urls.push(url);
        const wait = deferred();
        pending.push(wait);
        return wait.promise;
      },
      storeDeviceToken(...args) {
        stored.push(args);
      },
      clearDeviceToken() {},
    },
  };
}
async function authenticate(socket) {
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce" } });
  await tick();
  const request = socket.sent.find((frame) => frame.method === "connect");
  assert.ok(request);
  socket.receive({ type: "res", id: request.id, ok: true, payload: hello });
  await tick();
}
test("management awaits async auth once, remains responsive, and stores tokens for the frozen URL", async (t) => {
  Socket.instances.length = 0;
  const f = resolverFixture();
  const backend = new OpenClawBackend({
    getUpstreamUrl: () => "ws://gateway-a.invalid",
    authResolver: f.resolver,
  });
  t.after(() => backend.stop());
  const one = backend._connect(),
    two = backend._connect();
  assert.equal(one, two);
  assert.equal(f.pending.length, 1);
  await tick();
  assert.equal(Socket.instances.length, 0);
  f.pending[0].resolve(auth);
  await tick();
  const socket = Socket.instances[0];
  assert.equal(socket.url, "ws://gateway-a.invalid");
  await authenticate(socket);
  await one;
  assert.equal(backend._ready, true);
  assert.deepEqual(f.stored, [["issued-fixture-token", 1, "ws://gateway-a.invalid"]]);
});
test("stop promptly cancels auth, and a late old resolver cannot clear the next connection", async (t) => {
  Socket.instances.length = 0;
  const f = resolverFixture();
  const backend = new OpenClawBackend({
    getUpstreamUrl: () => "ws://gateway-a.invalid",
    authResolver: f.resolver,
  });
  t.after(() => backend.stop());
  const old = backend._connect();
  const rejected = assert.rejects(old, /backend stopped/u);
  await backend.stop();
  await rejected;
  const current = backend._connect();
  f.pending[0].resolve(auth);
  await tick();
  assert.equal(Socket.instances.length, 0);
  assert.equal(backend._connecting, current);
  f.pending[1].resolve(auth);
  await tick();
  await authenticate(Socket.instances[0]);
  await current;
});
test("endpoint changes during auth reject the old attempt without opening either socket", async (t) => {
  Socket.instances.length = 0;
  const f = resolverFixture();
  let url = "ws://gateway-a.invalid";
  const backend = new OpenClawBackend({ getUpstreamUrl: () => url, authResolver: f.resolver });
  t.after(() => backend.stop());
  const connection = backend._connect(),
    rejected = assert.rejects(connection, /superseded/u);
  url = "ws://gateway-b.invalid";
  f.pending[0].resolve(auth);
  await rejected;
  assert.deepEqual(f.urls, ["ws://gateway-a.invalid"]);
  assert.equal(Socket.instances.length, 0);
  assert.equal(backend._connecting, null);
});
test("late hello cannot persist its token or mutate readiness after endpoint changes", async (t) => {
  Socket.instances.length = 0;
  const f = resolverFixture();
  let url = "ws://gateway-a.invalid";
  const backend = new OpenClawBackend({ getUpstreamUrl: () => url, authResolver: f.resolver });
  t.after(() => backend.stop());
  const connection = backend._connect(),
    rejected = assert.rejects(connection, /superseded/u);
  f.pending[0].resolve(auth);
  await tick();
  const socket = Socket.instances[0];
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce" } });
  await tick();
  url = "ws://gateway-b.invalid";
  socket.receive({ type: "res", id: socket.sent[0].id, ok: true, payload: hello });
  await rejected;
  assert.equal(backend._ready, false);
  assert.equal(backend._gatewayHello, null);
  assert.deepEqual(f.stored, []);
});
test("an asynchronous auth failure releases single flight without unhandled work", async (t) => {
  const f = resolverFixture(),
    backend = new OpenClawBackend({ authResolver: f.resolver });
  t.after(() => backend.stop());
  const connection = backend._connect(),
    rejected = assert.rejects(connection, /fixture failed/u);
  f.pending[0].reject(new Error("fixture failed"));
  await rejected;
  assert.equal(backend._connecting, null);
  assert.equal(backend._cancelConnecting, null);
});
test("widget auth cannot send a bearer after stop or endpoint change", async (t) => {
  const originalFetch = global.fetch;
  let fetches = 0;
  global.fetch = async () => {
    fetches++;
    throw new Error("unexpected fetch");
  };
  t.after(() => {
    global.fetch = originalFetch;
  });
  for (const action of ["stop", "endpoint"]) {
    const f = resolverFixture();
    let url = "ws://gateway-a.invalid";
    const backend = new OpenClawBackend({ getUpstreamUrl: () => url, authResolver: f.resolver });
    t.after(() => backend.stop());
    backend._connect = async () => {};
    const resource = backend.fetchWidgetResource(
      "/__openclaw__/canvas/documents/cv_test/index.html",
    );
    await tick();
    if (action === "stop") await backend.stop();
    else url = "ws://gateway-b.invalid";
    f.pending[0].resolve(auth);
    assert.equal((await resource).reason, "upstream-error");
    assert.deepEqual(f.urls, ["ws://gateway-a.invalid"]);
  }
  assert.equal(fetches, 0);
});
test("status awaits identity and does not reconnect after stop during auth", async (t) => {
  Socket.instances.length = 0;
  const f = resolverFixture();
  const backend = new OpenClawBackend({ authResolver: f.resolver });
  t.after(() => backend.stop());
  const status = backend.getStatus();
  await backend.stop();
  f.pending[0].resolve(null);
  const result = await status;
  assert.equal(result.connected, false);
  assert.equal(result.info.hasIdentity, false);
  assert.equal(Socket.instances.length, 0);
});
function brokerFixture(t) {
  Socket.instances.length = 0;
  const f = resolverFixture(),
    server = new EventEmitter();
  server.address = () => ({ port: 12345 });
  let gatewayUrl = "ws://gateway-a.invalid",
    generation = null;
  f.resolver.getGatewayUrl = () => gatewayUrl;
  f.resolver.getGatewayGeneration = () => generation;
  attachChatBroker(server, {
    getUpstreamUrl: () => "ws://proxy.invalid",
    authResolver: f.resolver,
  });
  const client = new EventEmitter();
  Object.assign(client, {
    readyState: 1,
    sent: [],
    send(raw) {
      this.sent.push(JSON.parse(raw));
    },
    close(code, reason) {
      if (this.readyState !== 1) return;
      this.readyState = 3;
      this.closeReason = reason;
      this.emit("close", code, reason);
    },
  });
  t.after(() => client.close());
  server.emit(
    "upgrade",
    { url: "/__chatws", headers: { host: "127.0.0.1:12345", origin: "http://127.0.0.1:12345" } },
    { client },
    Buffer.alloc(0),
  );
  return {
    ...f,
    client,
    changeEndpoint(url = "ws://gateway-b.invalid", value = null) {
      gatewayUrl = url;
      generation = value;
    },
  };
}
async function authenticateBroker(f, socket) {
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce" } });
  await tick();
  f.pending.at(-1).resolve(auth);
  await tick();
  const request = socket.sent.find((frame) => frame.method === "connect");
  assert.ok(request);
  socket.receive({ type: "res", id: request.id, ok: true, payload: hello });
  await tick();
}
test("broker opens the proxy at once and resolves gateway auth only for a real challenge", async (t) => {
  const f = brokerFixture(t);
  f.client.emit(
    "message",
    Buffer.from(JSON.stringify({ type: "req", id: "early", method: "sessions.list", params: {} })),
  );
  const socket = Socket.instances[0];
  assert.equal(socket.url, "ws://proxy.invalid");
  assert.equal(f.pending.length, 0);
  await authenticateBroker(f, socket);
  assert.deepEqual(f.urls, ["ws://gateway-a.invalid"]);
  assert.equal(socket.sent.at(-1).id, "early");
  assert.deepEqual(f.stored, [["issued-fixture-token", 1, "ws://gateway-a.invalid"]]);
});
test("broker answers the proxy's degraded challenge without resolving gateway auth", async (t) => {
  const f = brokerFixture(t);
  f.client.emit(
    "message",
    Buffer.from(JSON.stringify({ type: "req", id: "early", method: "sessions.list", params: {} })),
  );
  const socket = Socket.instances[0];
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "degraded-1", degraded: true },
  });
  const request = socket.sent.find((frame) => frame.method === "connect");
  assert.deepEqual(request.params, {});
  socket.receive({ type: "res", id: request.id, ok: true, payload: { degraded: true } });
  await tick();
  assert.deepEqual(f.client.sent.find((frame) => frame.event === "gateway.ready")?.payload, {
    degraded: true,
  });
  assert.equal(socket.sent.at(-1).id, "early");
  assert.equal(f.pending.length, 0);
  assert.deepEqual(f.urls, []);
  assert.deepEqual(f.stored, []);
});
test("broker sends no credential after browser closes or gateway changes during auth", async (t) => {
  for (const action of ["close", "endpoint"]) {
    const f = brokerFixture(t);
    const socket = Socket.instances[0];
    socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce" } });
    await tick();
    if (action === "close") f.client.close();
    else f.changeEndpoint();
    f.pending[0].resolve(auth);
    await tick();
    assert.equal(
      socket.sent.some((frame) => frame.method === "connect"),
      false,
    );
    if (action === "close") assert.equal(socket.readyState, 3);
    else assert.equal(f.client.readyState, 1);
  }
});
test("a real challenge without an identity still closes the browser socket", async (t) => {
  const f = brokerFixture(t);
  const socket = Socket.instances[0];
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce" } });
  await tick();
  f.pending[0].resolve(null);
  await tick();
  assert.equal(f.client.closeReason, "no operator identity");
  assert.equal(
    socket.sent.some((frame) => frame.method === "connect"),
    false,
  );
});
test("an explicitly unavailable managed namespace never reads a legacy identity", async (t) => {
  const f = brokerFixture(t);
  f.changeEndpoint("");
  const socket = Socket.instances[0];
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "nonce", gatewayBinding: endpointDigest("", null) },
  });
  await tick();
  assert.equal(f.pending.length, 0);
  assert.equal(f.client.closeReason, "no operator identity");
});
test("broker refuses an old auth challenge after the real endpoint changes behind a fixed proxy", async (t) => {
  const f = brokerFixture(t);
  const socket = Socket.instances[0];
  f.changeEndpoint();
  socket.receive({ type: "event", event: "connect.challenge", payload: { nonce: "nonce" } });
  await tick();
  assert.equal(socket.sent.length, 0);
  assert.equal(f.pending.length, 0);
  assert.equal(socket.readyState, 1);
  assert.equal(f.client.readyState, 1);
  assert.deepEqual(f.stored, []);
});

test("broker refresh rejects a late old resolver without closing native transport or sending the old credential", async (t) => {
  const f = brokerFixture(t);
  const socket = Socket.instances[0];
  await authenticateBroker(f, socket);
  f.changeEndpoint("ws://gateway-b.invalid", 2);
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "b", gatewayBinding: endpointDigest("ws://gateway-b.invalid", 2) },
  });
  await tick();
  assert.equal(f.pending.length, 2);
  f.changeEndpoint("ws://gateway-c.invalid", 3);
  f.pending[1].resolve({ ...auth, token: "must-not-be-sent-after-change" });
  await tick();
  assert.equal(socket.sent.length, 1);
  assert.equal(f.client.readyState, 1);
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "c", gatewayBinding: endpointDigest("ws://gateway-c.invalid", 3) },
  });
  await tick();
  f.pending[2].resolve({ ...auth, token: "current-fixture-token" });
  await tick();
  assert.equal(socket.sent.at(-1).params.auth.token, "current-fixture-token");
  assert.equal(JSON.stringify(socket.sent).includes("must-not-be-sent-after-change"), false);
});
test("broker ignores an old hello and forged source generation before persisting the exact new namespace token", async (t) => {
  const f = brokerFixture(t);
  const socket = Socket.instances[0];
  await authenticateBroker(f, socket);
  f.changeEndpoint("ws://gateway-b.invalid", 2);
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "b", gatewayBinding: endpointDigest("ws://gateway-b.invalid", 2) },
  });
  await tick();
  f.pending[1].resolve(auth);
  await tick();
  const oldRequest = socket.sent.at(-1);
  f.changeEndpoint("ws://gateway-c.invalid", 3);
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "forged", gatewayBinding: endpointDigest("ws://gateway-c.invalid", 2) },
  });
  await tick();
  assert.equal(f.pending.length, 2);
  socket.receive({
    type: "event",
    event: "connect.challenge",
    payload: { nonce: "c", gatewayBinding: endpointDigest("ws://gateway-c.invalid", 3) },
  });
  await tick();
  f.pending[2].resolve(auth);
  await tick();
  const currentRequest = socket.sent.at(-1);
  assert.notEqual(currentRequest.id, oldRequest.id);
  socket.receive({ type: "res", id: oldRequest.id, ok: true, payload: hello });
  await tick();
  assert.deepEqual(f.stored, [["issued-fixture-token", 1, "ws://gateway-a.invalid"]]);
  socket.receive({ type: "res", id: currentRequest.id, ok: true, payload: hello });
  await tick();
  assert.deepEqual(f.stored, [
    ["issued-fixture-token", 1, "ws://gateway-a.invalid"],
    ["issued-fixture-token", 1, "ws://gateway-c.invalid"],
  ]);
  assert.equal(f.client.readyState, 1);
});
