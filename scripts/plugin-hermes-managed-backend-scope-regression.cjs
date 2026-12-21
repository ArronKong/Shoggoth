"use strict";
const assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  http = require("node:http");
const { createHermesLocalRuntimeScope } = require("../app/core/hermes-local-runtime-scope");
const { HermesBackend } = require("../app/core/hermes-backend");
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/sg-hermes-scope-"));
fs.chmodSync(root, 0o700);
function dir(...parts) {
  const p = path.join(root, ...parts);
  fs.mkdirSync(p, { recursive: true, mode: 0o700 });
  return p;
}
function file(parts, text = "fixture") {
  const p = path.join(root, ...parts);
  fs.writeFileSync(p, text, { mode: 0o600 });
  return p;
}
const runtimeRoot = dir("runtime"),
  stateDir = dir("private"),
  home = dir("private", "home"),
  workspace = dir("private", "workspace");
dir("runtime", "hermes_cli");
dir("runtime", "python", "bin");
dir("runtime", "venv", "bin");
dir("private", "profiles", "coder");
const interpreterPath = file(["runtime", "python", "bin", "python3.11"]),
  entryPath = file(["runtime", "hermes_cli", "main.py"]),
  configPath = file(["private", "config.yaml"]);
const execution = {
  runtimeRoot,
  stateDir,
  home,
  workspace,
  interpreterPath,
  entryPath,
  configPath,
  env: { HOME: home, HERMES_HOME: stateDir },
};
let selected = execution,
  endpoint,
  server,
  backend;
const scope = createHermesLocalRuntimeScope({
  getManagedExecution: () => selected,
  getManagedEndpoint: () => endpoint,
});
const originalEnv = process.env.HERMES_HOME;
process.env.HERMES_HOME = path.join(root, "ordinary-user");
let count = 0,
  lastRequest,
  lateResponse;
let serverProfiles = [{ name: "default" }, { name: "coder" }];
function reset() {
  selected = execution;
  endpoint = {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    token: "a".repeat(64),
    identity: { pid: process.pid, startIdentity: "scope-fixture", nonce: "b".repeat(64) },
    runtimeRoot,
    dataRoot: stateDir,
    interpreterPath,
    entryPath,
  };
}
test("legacy is explicit and does not acquire the managed host", () => {
  selected = undefined;
  assert.equal(scope.current(), undefined);
  assert.equal(scope.hermesHome(), process.env.HERMES_HOME);
  assert.equal(scope.assertDashboard({}), true);
  reset();
});
test("managed private data and profiles replace the ordinary user home", () => {
  assert.equal(scope.hermesHome(), stateDir);
  assert.equal(scope.userHome(), home);
  assert.equal(scope.profileHome("coder"), path.join(stateDir, "profiles", "coder"));
  assert.equal(scope.profileHome("default"), stateDir);
});
test("only the declared interpreter alias may resolve inside its candidate closure", () => {
  const alias = path.join(runtimeRoot, "venv", "bin", "python");
  fs.symlinkSync("../../python/bin/python3.11", alias);
  selected = { ...execution, interpreterPath: alias };
  assert.equal(scope.current().interpreterPath, alias);
  fs.unlinkSync(alias);
  fs.symlinkSync("/usr/bin/python3", alias);
  assert.throws(() => scope.current());
  fs.unlinkSync(alias);
  reset();
});
test("unavailable managed execution never falls back to global home", () => {
  selected = null;
  assert.throws(() => scope.hermesHome(), { code: "MANAGED_HERMES_HOST_UNAVAILABLE" });
  assert.throws(() => scope.assertLegacyProcess());
  reset();
});
test("paths, public permissions and symlinked profile roots fail closed", () => {
  selected = { ...execution, home: root };
  assert.throws(() => scope.current());
  reset();
  fs.chmodSync(configPath, 0o644);
  assert.throws(() => scope.current());
  fs.chmodSync(configPath, 0o600);
  fs.symlinkSync(home, path.join(stateDir, "profiles", "outside"));
  assert.throws(() => scope.profileHome("outside"));
  assert.throws(() => scope.bindDashboard("../default"));
  fs.unlinkSync(path.join(stateDir, "profiles", "outside"));
});
test("opaque dashboard binds owner, credential and profile query", () => {
  const d = scope.bindDashboard("coder");
  assert.equal(Object.isFrozen(d), true);
  assert.equal(scope.assertDashboard(d), true);
  assert.equal(JSON.stringify(d).includes(endpoint.token), false);
  const url = new URL(scope.requestUrl(d, endpoint.baseUrl + "/api/config?profile=default"));
  assert.equal(url.searchParams.get("profile"), "coder");
  assert.throws(() => scope.requestUrl(d, "http://localhost:1/api/config"));
  assert.throws(() =>
    scope.assertDashboard({ managed: true, profile: "coder", assertCurrent: () => true }),
  );
});
test("same endpoint with new owner rejects the old dashboard", () => {
  const d = scope.bindDashboard();
  endpoint = { ...endpoint, identity: { ...endpoint.identity, nonce: "c".repeat(64) } };
  assert.throws(() => d.baseUrl);
  assert.throws(() => d.token);
  reset();
});
test("mode changes and credential withdrawal retire the bound dashboard", () => {
  const d = scope.bindDashboard();
  selected = undefined;
  assert.throws(() => scope.assertDashboard(d));
  assert.throws(() => scope.requestUrl(d, "http://127.0.0.1/"));
  reset();
  const live = scope.bindDashboard();
  endpoint = null;
  assert.throws(() => live.assertCurrent());
  reset();
});
test("real HTTP managed startup multiplexes private profiles with zero CLI", async () => {
  let legacy = 0;
  backend = new HermesBackend({
    getConfig: () => ({
      hermesMode: "remote",
      hermesRemotes: [{ profile: "global", baseUrl: "http://localhost:1" }],
    }),
    getManagedExecution: () => selected,
    getManagedEndpoint: () => endpoint,
  });
  for (const name of [
    "_spawnOrReuseDashboard",
    "_spawnDashboard",
    "_reapStaleDashboard",
    "_dashboardCwdIsRoot",
  ])
    backend[name] = () => {
      legacy++;
      throw Error("unexpected CLI");
    };
  backend.refreshModelChoices = async () => [];
  assert.equal(await backend.start(), true);
  assert.deepEqual([...backend.dashboards.keys()].sort(), ["coder", "default"]);
  assert.equal(legacy, 0);
  assert.equal(backend._gatewayChatEnabled("default"), true);
  assert.equal(backend._selfUpdater, null);
  assert.throws(() => backend._clientForProfile("default"), {
    code: "MANAGED_HERMES_HOST_UNAVAILABLE",
  });
  assert.deepEqual(backend.runSelfUpdate(), { supported: false, reason: "managed-runtime" });
  assert.equal(backend.getChatCacheScope().length, 64);
});
test("managed candidate connection tests reject before arbitrary HTTP/token scraping", async () => {
  const before = count;
  await assert.rejects(backend.testConnection({ baseUrl: endpoint.baseUrl }), {
    code: "MANAGED_HERMES_LEGACY_CONNECTION_UNSUPPORTED",
  });
  selected = null;
  await assert.rejects(
    backend.testConnection({ baseUrl: endpoint.baseUrl, token: "caller-token" }),
    { code: "MANAGED_HERMES_LEGACY_CONNECTION_UNSUPPORTED" },
  );
  await assert.rejects(backend.testConnection({}), {
    code: "MANAGED_HERMES_LEGACY_CONNECTION_UNSUPPORTED",
  });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(count, before);
  reset();
});
test("real named-profile HTTP cannot cross to another profile", async () => {
  const d = backend.dashboards.get("coder");
  const r = await backend._httpGet(
    d.baseUrl + "/api/config?profile=default",
    { token: d.token },
    d,
  );
  assert.equal(r.status, 200);
  assert.equal(lastRequest.profile, "coder");
  assert.equal(lastRequest.authorization, "Bearer " + endpoint.token);
});
test("final HTTP send checks after JSON serialization; retired write has zero egress", async () => {
  const d = backend.dashboards.get("default"),
    before = count;
  await assert.rejects(
    () =>
      backend._httpRequest(
        "POST",
        d.baseUrl + "/api/config",
        {
          token: d.token,
          body: {
            toJSON() {
              endpoint = { ...endpoint, identity: { ...endpoint.identity, nonce: "d".repeat(64) } };
              return { model: "x" };
            },
          },
        },
        d,
      ),
    (e) => e.code === "UPSTREAM_ENDPOINT_RETIRED" && e.receiptUncertain === false,
  );
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(count, before);
  reset();
});
test("dispatched HTTP late acknowledgement is uncertain and never retried", async () => {
  const d = backend.dashboards.get("default"),
    before = count;
  const p = backend._httpRequest(
    "POST",
    d.baseUrl + "/api/late",
    { token: d.token, body: { model: "once" } },
    d,
  );
  while (!lateResponse) await new Promise((r) => setTimeout(r, 2));
  endpoint = { ...endpoint, identity: { ...endpoint.identity, nonce: "e".repeat(64) } };
  lateResponse.end("{}");
  await assert.rejects(
    p,
    (e) => e.code === "UPSTREAM_NEEDS_VERIFICATION" && e.receiptUncertain === true,
  );
  assert.equal(count, before + 1);
  reset();
});
test("managed profile refresh immediately binds new routes and retires removed routes", async () => {
  dir("private", "profiles", "helper");
  serverProfiles = [...serverProfiles, { name: "helper" }];
  await backend._refreshAgentsFor(backend.dashboards.get("default"));
  const helper = backend.dashboards.get("helper");
  assert(helper);
  assert.equal(helper.assertCurrent(), true);
  await backend._httpGet(helper.baseUrl + "/api/status", { token: helper.token }, helper);
  assert.equal(lastRequest.profile, "helper");
  let closes = 0;
  backend.gwSockets.set("helper", {
    close() {
      closes++;
    },
  });
  serverProfiles = serverProfiles.filter((p) => p.name !== "helper");
  await backend._refreshAgentsFor(backend.dashboards.get("default"));
  assert.equal(closes, 1);
  assert.equal(backend.gwSockets.has("helper"), false);
  assert.equal(backend.dashboards.has("helper"), false);
  assert.throws(
    () => backend._httpGet(helper.baseUrl + "/api/status", { token: helper.token }, helper),
    { code: "MANAGED_HERMES_HOST_UNAVAILABLE" },
  );
});
test("managed Agent details cannot advertise a user-global workspace link", async () => {
  const agent = backend.getAgents().find((a) => backend.profileById.get(a.id) === "coder");
  assert(agent);
  const current = await backend.getAgent(agent.id);
  assert.equal(Object.hasOwn(current, "workspace"), false);
  assert.equal(JSON.stringify(current).includes(stateDir), false);
  selected = undefined;
  assert.equal((await backend.getAgent(agent.id)).workspace, "~/.hermes/profiles/coder");
  reset();
});
test("backend stop retires a captured HTTP binding even while host stays live", async () => {
  const d = backend.dashboards.get("default");
  await backend.stop();
  const before = count;
  assert.throws(
    () => backend._httpRequest("POST", d.baseUrl + "/api/config", { token: d.token, body: {} }, d),
    { code: "MANAGED_HERMES_HOST_UNAVAILABLE" },
  );
  assert.equal(count, before);
  assert.equal(backend.dashboards.size, 0);
});
(async () => {
  try {
    server = http.createServer((req, res) => {
      count++;
      const u = new URL(req.url, "http://127.0.0.1");
      lastRequest = {
        profile: u.searchParams.get("profile"),
        authorization: req.headers.authorization,
      };
      res.setHeader("Content-Type", "application/json");
      if (u.pathname === "/api/late") {
        lateResponse = res;
        return;
      }
      if (u.pathname === "/api/health") res.end('{"ok":true,"version":"0.0.0-fixture"}');
      else if (u.pathname === "/api/profiles")
        res.end(JSON.stringify({ profiles: serverProfiles }));
      else if (u.pathname === "/api/sessions") res.end('{"sessions":[]}');
      else res.end('{"version":"0.0.0-fixture"}');
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    reset();
    for (const { name, fn } of tests) {
      await fn();
      process.stdout.write("PASS " + name + "\n");
    }
    process.stdout.write(
      JSON.stringify({
        verified: true,
        passed: tests.length,
        actualHttp: true,
        realManagedHost: false,
        globalCliSpawns: 0,
      }) + "\n",
    );
  } finally {
    await backend?.stop().catch(() => {});
    await new Promise((r) => (server ? server.close(r) : r()));
    if (originalEnv === undefined) delete process.env.HERMES_HOME;
    else process.env.HERMES_HOME = originalEnv;
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => {
  process.stderr.write(String(e.stack) + "\n");
  process.exitCode = 1;
});
