#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, after } = require("node:test");

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hermes-profile-reconnect-"));
process.env.HERMES_HOME = home;
for (const profile of ["coder", "owl"])
  fs.mkdirSync(path.join(home, "profiles", profile), { recursive: true });
after(() => fs.rmSync(home, { recursive: true, force: true }));
const { HermesBackend } = require("../app/core/hermes-backend");

const id = "hermes-coder";
const dashboard = (profile, port) => ({
  profile,
  port,
  baseUrl: `http://127.0.0.1:${port}`,
  token: profile,
  spawned: false,
});
function fixture() {
  const config = { hermesMode: "local" };
  const be = new HermesBackend({
    port: 9119,
    getConfig: () => config,
    bin: path.join(home, "no-cli"),
  });
  be._installProfileRows(["default", "coder"]);
  const primary = dashboard("default", 9119);
  be.dashboards.set("default", primary);
  const spawned = [];
  const notify = [];
  be._startHooks = { onPartialReady: () => notify.push(be.getSessionRows()) };
  be._httpGet = async (url, { token }) => {
    if (url.endsWith("/")) throw Object.assign(new Error("unused port"), { code: "ECONNREFUSED" });
    if (url.endsWith("/api/status"))
      return {
        status: 200,
        body: JSON.stringify({ hermes_home: be._hermesHomeForProfile(token) }),
      };
    assert.match(url, /\/api\/sessions\?/u);
    return { status: 200, body: JSON.stringify({ sessions: [{ id: token + "-chat" }] }) };
  };
  be._spawnDashboard = async (profile, port) => {
    const candidate = dashboard(profile, port);
    spawned.push(candidate);
    return candidate;
  };
  return {
    be,
    config,
    primary,
    spawned,
    notify,
    row: () => be.sessionRows.find((r) => r.agentId === id),
  };
}

test("offline roster, HTTP/JSON failure, healthy empty list and removal", async () => {
  const { be, row } = fixture();
  await be.refreshSessions();
  assert.equal(row().key, "agent:hermes-coder:main");
  assert.equal(row().agentOffline, true);
  be.dashboards.set("coder", dashboard("coder", 9120));
  await be.refreshSessions();
  assert.equal(row().sessionId, "coder-chat");
  assert.equal(row().agentOffline, undefined);
  for (const response of [
    { status: 503 },
    { status: 200, body: "{" },
    { status: 200, body: "{}" },
  ]) {
    be._httpGet = async () => response;
    await be.refreshSessions();
    assert.equal(row().sessionId, "coder-chat");
    assert.equal(row().agentOffline, true);
  }
  be.dashboards.delete("coder");
  await be.refreshSessions();
  assert.equal(row().sessionId, "coder-chat");
  be.dashboards.set("coder", dashboard("coder", 9120));
  be._httpGet = async () => ({ status: 200, body: '{"sessions":[]}' });
  await be.refreshSessions();
  assert.equal(row().key, "agent:hermes-coder:main");
  assert.equal(row().agentOffline, undefined);
  be._installProfileRows(["default"]);
  assert.equal(row(), undefined);
});

test("target-only reconnect coalesces, publishes sessions, leaves healthy dashboards running", async () => {
  const { be, primary, spawned, notify, row } = fixture();
  assert.equal(be.getBackendDescriptor().surfaces.agentReconnect, true);
  assert.deepEqual((await be.getStatus()).info.reconnectableAgentIds, [id]);
  const first = be.reconnectAgent(id);
  const second = be.reconnectAgent(id);
  assert.deepEqual((await be.getStatus()).info.connectingAgentIds, [id]);
  assert.deepEqual(await Promise.all([first, second]), [{ connected: true }, { connected: true }]);
  assert.equal(spawned.length, 1);
  assert.equal(notify.length, 1);
  assert.equal(row().sessionId, "coder-chat");
  assert.equal(be.dashboards.get("default"), primary);
  assert.deepEqual((await be.getStatus()).info.readyAgentIds, ["hermes-default", id]);
  await be.reconnectAgent(id);
  assert.equal(spawned.length, 1);
});

test("foreign port skipped, two profiles cannot claim one port", async () => {
  const { be, spawned } = fixture();
  be._installProfileRows(["default", "coder", "owl"]);
  const get = be._httpGet;
  be._httpGet = async (url, opts) =>
    url.endsWith(":9120/")
      ? { status: 200, body: '__HERMES_SESSION_TOKEN__="default"' }
      : get(url, opts);
  await Promise.all([be.reconnectAgent(id), be.reconnectAgent("hermes-owl")]);
  assert.deepEqual(spawned.map((d) => d.port).sort(), [9121, 9122]);
});

test("unverified candidate is discarded and other profiles are unaffected", async () => {
  const { be, primary, notify } = fixture();
  const discarded = [];
  be._discardStartedDashboard = async (d) => discarded.push(d);
  be._dashboardIdentity = async () => ({ home });
  await assert.rejects(be.reconnectAgent(id), /身份/);
  assert.equal(discarded.length, 1);
  assert.deepEqual([...be.dashboards.values()], [primary]);
  assert.equal(notify.length, 0);
  assert.deepEqual((await be.getStatus()).info.reconnectableAgentIds, [id]);
});

for (const change of ["stop", "delete", "remote", "disable", "recreate"]) {
  test(`late dashboard cannot undo ${change}`, async () => {
    const { be, config, notify, row } = fixture();
    const gate = Promise.withResolvers();
    be._spawnOrReuseDashboard = () => gate.promise;
    const pending = be.reconnectAgent(id);
    if (change === "stop") {
      await be.stop();
      be._retryStartSoon = () => assert.fail("unexpected restart");
      await be.getStatus();
    } else if (change === "delete") {
      be._httpRequest = async () => ({ status: 204 });
      await be.deleteAgent(id);
    } else if (change === "remote") config.hermesMode = "remote";
    else if (change === "disable") config.disabledBackends = ["hermes"];
    else {
      be._installProfileRows(["default"]);
      be._installProfileRows(["default", "coder"]);
    }
    gate.resolve(dashboard("coder", 9120));
    await assert.rejects(pending, /变化/);
    assert.equal(be.dashboards.has("coder"), false);
    if (change === "delete" || change === "stop") assert.equal(row(), undefined);
    assert.equal(notify.length, 0);
  });
}

test("remote, managed, ambiguous and missing identities cannot start a local dashboard", async () => {
  const { be, config, spawned } = fixture();
  config.hermesMode = "remote";
  assert.equal(be.getBackendDescriptor().surfaces.agentReconnect, false);
  await assert.rejects(be.reconnectAgent(id));
  config.hermesMode = "local";
  be._installProfileRows(["default", "coder", "CODER"]);
  await assert.rejects(be.reconnectAgent(id));
  await assert.rejects(be.reconnectAgent("hermes-missing"));
  const managed = new HermesBackend({ getManagedExecution: () => ({}) });
  managed._installProfileRows(["coder"]);
  assert.equal(managed.getBackendDescriptor().surfaces.agentReconnect, false);
  await assert.rejects(managed.reconnectAgent(id));
  assert.equal(spawned.length, 0);
});

test("stale session fetch cannot replace a recovered profile or a new identity", async () => {
  const { be, row } = fixture();
  const gate = Promise.withResolvers();
  const get = be._httpGet;
  be._httpGet = (url, options) => (options.token === "default" ? gate.promise : get(url, options));
  const late = be.refreshSessions();
  await be.reconnectAgent(id);
  gate.resolve({ status: 503 });
  await late;
  assert.equal(row().sessionId, "coder-chat");
  assert.equal(row().agentOffline, undefined);
  be._installProfileRows(["default", "CODER"]);
  assert.equal(row().key, "agent:hermes-coder:main");
  assert.equal(row().agentOffline, true);
});

test("wrong profile at stale port and a timeout never grant ownership", async () => {
  const { be, spawned } = fixture();
  be.dashboards.set("coder", { ...dashboard("coder", 9120), token: "default" });
  const get = be._httpGet;
  be._httpGet = async (url, opts) => {
    if (url.endsWith(":9120/")) throw new Error("timeout");
    return get(url, opts);
  };
  assert.deepEqual((await be.getStatus()).info.readyAgentIds, ["hermes-default"]);
  await be.reconnectAgent(id);
  assert.deepEqual(
    spawned.map((d) => d.port),
    [9121],
  );
});

test("a disabled backend cannot trigger automatic process startup", async () => {
  const { be, config } = fixture();
  be.dashboards.clear();
  config.disabledBackends = ["hermes"];
  be._retryStartSoon = () => assert.fail("unexpected global restart");
  const { info } = await be.getStatus();
  assert.equal(info.reconnectableAgentIds, undefined);
  await assert.rejects(be.reconnectAgent(id));
});

test("targeted retry status check does not start every dashboard", async () => {
  const { be, spawned } = fixture();
  be.dashboards.clear();
  be._retryStartSoon = () => assert.fail("unexpected global restart");
  const { info } = await be.getStatus({ retryStart: false });
  assert.ok(info.reconnectableAgentIds.includes(id));
  await be.reconnectAgent(id);
  assert.deepEqual(
    spawned.map((d) => d.profile),
    ["coder"],
  );
});

test("an old profile listing cannot resurrect a confirmed deletion", async () => {
  const { be, primary, row } = fixture();
  const gate = Promise.withResolvers();
  be._httpGet = () => gate.promise;
  const late = be._refreshAgentsFor(primary);
  be._httpRequest = async () => ({ status: 204 });
  await be.deleteAgent(id);
  gate.resolve({ status: 200, body: JSON.stringify({ profiles: ["default", "coder"] }) });
  await late;
  assert.equal(be.profileById.has(id), false);
  assert.equal(row(), undefined);
  await assert.rejects(be.reconnectAgent(id));
});

test("fresh local profiles can use main but 503, missing and corrupt stores never erase history", async () => {
  const { be, row, spawned } = fixture();
  const get = be._httpGet;
  const emptyStore = {
    status: 503,
    body: JSON.stringify({
      detail: "Session store is not initialized. Start this profile's gateway to initialize it.",
    }),
  };
  let failure = emptyStore;
  be._httpGet = async (url, opts) =>
    opts.token === "coder" && url.includes("/api/sessions?") && failure ? failure : get(url, opts);
  await be.reconnectAgent(id);
  assert.equal(row().key, "agent:hermes-coder:main");
  assert.equal(row().agentOffline, undefined);
  failure = null;
  await be.refreshSessions();
  for (failure of [
    emptyStore,
    { status: 503, body: '{"detail":"busy"}' },
    { status: 200, body: '{"sessions":[],"storage":{"coder":"corrupt"}}' },
  ]) {
    await be.refreshSessions();
    assert.equal(row().agentOffline, true);
    assert.equal(row().sessionId, "coder-chat");
    const { info } = await be.getStatus();
    assert.deepEqual(info.readyAgentIds, ["hermes-default"]);
    assert.deepEqual(info.reconnectableAgentIds, [id]);
    assert.equal(info.agentConnectionErrors[id], "sessions_unavailable");
  }
  failure = null;
  await be.reconnectAgent(id);
  assert.equal(spawned.length, 1, "reuse healthy Dashboard when only the list query failed");
  assert.equal(row().agentOffline, undefined);
  assert.equal((await be.getStatus()).info.agentConnectionErrors, undefined);
});

test("two failed cold launches get one delayed retry without disturbing healthy profiles", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { be, row, spawned } = fixture();
  const start = be._spawnOrReuseDashboard.bind(be);
  const read = be._httpGet;
  be._httpGet = (url, options) =>
    url.endsWith("/api/profiles")
      ? { status: 200, body: JSON.stringify({ profiles: ["default", "owl", "coder"] }) }
      : read(url, options);
  be.refreshModelChoices = async () => [];
  let attempts = 0;
  be._spawnOrReuseDashboard = async (profile, ...args) => {
    if (profile === "coder" && ++attempts <= 2) {
      be._noteProfileFailure(profile, "exit_1");
      return null;
    }
    return start(profile, ...args);
  };
  try {
    assert.equal(await be.start(), true);
    const other = be.dashboards.get("owl");
    assert.equal(attempts, 2);
    assert.equal(row().agentOffline, true);
    assert.equal((await be.getStatus()).info.agentConnectionErrors[id], "exit_1");
    t.mock.timers.tick(10_000);
    await be._profileReconnects.get(id).promise;
    assert.equal(row().sessionId, "coder-chat");
    assert.equal((await be.getStatus()).info.agentConnectionErrors, undefined);
    assert.equal(be.dashboards.get("owl"), other);
    assert.deepEqual(spawned.map((d) => d.profile).sort(), ["coder", "default", "owl"]);
    be._queueProfileRecovery(id, "coder");
    t.mock.timers.tick(60_000);
    assert.equal(attempts, 3);
  } finally {
    await be.stop();
  }
});

test("an owned Dashboard exiting after readiness marks only that profile offline and can recover", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { be, row, primary } = fixture();
  const proc = Object.assign(new (require("node:events").EventEmitter)(), { exitCode: null });
  const previous = { ...dashboard("coder", 9120), proc, spawned: true };
  await be._commitStartedDashboard("coder", previous, be._lifecycleGeneration);
  await be.refreshSessions();
  proc.exitCode = 1;
  proc.emit("exit", 1);
  assert.equal(row().agentOffline, true);
  const identity = be._dashboardIdentity.bind(be);
  let first = true;
  // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
  be._dashboardIdentity = (...args) => (first ? ((first = false), null) : identity(...args));
  t.mock.timers.tick(10_000);
  await be._profileReconnects.get(id).promise;
  assert.equal(row().agentOffline, undefined);
  assert.equal(be.dashboards.get("default"), primary);
  assert.notEqual(be.dashboards.get("coder"), previous);
});

test("delayed recovery cannot cross stop, disable, deletion or a conflicting identity", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const change of ["stop", "disable", "delete", "conflict"]) {
    const { be, config, spawned } = fixture();
    if (change === "conflict") be._noteProfileFailure("coder", "identity_mismatch");
    be._queueProfileRecovery(id, "coder");
    if (change === "stop") await be.stop();
    if (change === "disable") config.disabledBackends = ["hermes"];
    if (change === "delete") be._installProfileRows(["default"]);
    t.mock.timers.tick(20_000);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(spawned.length, 0, change);
    assert.equal(be._profileReconnects.size, 0);
  }
});

test("reconnect uses the sorted startup port when API order differs and reuses a verified external Dashboard", async () => {
  const { be, spawned } = fixture();
  be._installProfileRows(["default", "owl", "coder"]);
  const get = be._httpGet;
  be._installedCliVersion = async () => null;
  be._dashboardCwdIsRoot = async () => false;
  be._httpGet = async (url, opts) =>
    url.endsWith(":9120/")
      ? { status: 200, body: '__HERMES_SESSION_TOKEN__="coder"' }
      : get(url, opts);
  await be.reconnectAgent(id);
  assert.equal(be.dashboards.get("coder").reused, true);
  assert.equal(spawned.length, 0);
});

test("a status probe racing with a successful reconnect rechecks current siblings", async () => {
  const { be } = fixture();
  const gate = Promise.withResolvers();
  const compute = be._computeDashboardStatusRows.bind(be);
  be._computeDashboardStatusRows = (entries) =>
    entries.length === 1 ? gate.promise : compute(entries);
  const pending = be.getStatus();
  await be.reconnectAgent(id);
  gate.resolve([]);
  assert.deepEqual((await pending).info.readyAgentIds, ["hermes-default", id]);
});
