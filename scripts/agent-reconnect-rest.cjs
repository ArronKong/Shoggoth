"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AgentBackend } = require("../app/core/agent-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { startStaticServer } = require("../app/static-server");

class FakeBackend extends AgentBackend {
  constructor(id, { capable = true, connected = true, retryIds = [] } = {}) {
    super();
    this.fixtureId = id;
    this.capable = capable;
    this.connected = connected;
    this.retryIds = retryIds;
    this.readyIds = connected ? ["ready"] : [];
    this.connectingIds = ["pending"];
    this.calls = [];
    this.statusReads = 0;
  }

  get id() {
    return this.fixtureId;
  }

  getBackendDescriptor() {
    return { disconnectable: true, surfaces: { agentReconnect: this.capable } };
  }

  async getStatus(options) {
    this.statusReads++;
    assert.equal(
      options?.retryStart,
      false,
      "a scoped retry must suppress backend-wide auto-start",
    );
    await this.beforeStatus?.();
    return {
      id: this.id,
      name: this.name,
      connected: this.connected,
      info: {
        readyAgentIds: this.readyIds,
        reconnectableAgentIds: this.retryIds,
        connectingAgentIds: this.connectingIds,
      },
    };
  }

  async reconnectAgent(id) {
    this.calls.push(id);
    if (id === "unavailable") throw new Error("fixture secret /private/home/dashboard");
    this.retryIds = this.retryIds.filter((candidate) => candidate !== id);
    this.readyIds = [...this.readyIds, id];
    return { connected: true, token: "must not escape" };
  }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-agent-reconnect-rest-"));
  let server;
  try {
    const first = new FakeBackend("first", { retryIds: ["target", "unavailable"] });
    const second = new FakeBackend("second", { connected: false, retryIds: ["other-target"] });
    const unsupported = new FakeBackend("unsupported", { capable: false, retryIds: ["target"] });
    const registry = new BackendRegistry();
    let disabled = [];
    for (const backend of [first, second, unsupported]) registry.register(backend);
    registry.setDisabledBackendsProvider(() => disabled);
    server = await startStaticServer(0, {
      registry,
      homeDir: root,
      userDataRoot: path.join(root, "data"),
    });

    const endpoint = (id = "target", query = "backend=first") =>
      `/__api/agents/${id}/reconnect?${query}`;
    const request = async (pathname, { method = "POST", origin = server.url, body } = {}) => {
      const response = await fetch(server.url + pathname, {
        method,
        headers: origin ? { Origin: origin } : {},
        body,
      });
      return {
        status: response.status,
        allow: response.headers.get("allow"),
        body: await response.json(),
      };
    };
    const failure = async (pathname, status, code) => {
      const result = await request(pathname);
      assert.equal(result.status, status);
      assert.equal(result.body.code, code);
      return result;
    };

    const get = await request(endpoint(), { method: "GET" });
    assert.equal(get.status, 405);
    assert.equal(get.allow, "POST");
    assert.equal((await request(endpoint(), { origin: null })).status, 403);
    assert.equal((await request(endpoint(), { body: "{}" })).status, 400);
    for (const query of [
      "",
      "backend=",
      "backend=first&backend=second",
      "backend=first&force=1",
      "backend=%2Ffirst",
    ]) {
      await failure(endpoint("target", query), 400, "AGENT_RECONNECT_INVALID");
    }
    await failure(endpoint("target%2Fready"), 400, "AGENT_RECONNECT_INVALID");
    assert.equal(first.statusReads + second.statusReads + unsupported.statusReads, 0);

    await failure(endpoint("target", "backend=missing"), 404, "AGENT_RECONNECT_UNAVAILABLE");
    await failure(endpoint("target", "backend=unsupported"), 404, "AGENT_RECONNECT_UNAVAILABLE");
    await failure(endpoint("other-target"), 404, "AGENT_RECONNECT_UNAVAILABLE");
    await failure(endpoint("ready"), 409, "AGENT_RECONNECT_BUSY");
    await failure(endpoint("pending"), 409, "AGENT_RECONNECT_BUSY");
    assert.equal(second.statusReads + unsupported.statusReads, 0);
    assert.deepEqual(first.calls, []);

    disabled = ["first"];
    const beforeDisabled = first.statusReads;
    await failure(endpoint(), 404, "AGENT_RECONNECT_UNAVAILABLE");
    assert.equal(first.statusReads, beforeDisabled);
    disabled = [];
    first.beforeStatus = () => {
      disabled = ["first"];
    };
    await failure(endpoint(), 404, "AGENT_RECONNECT_UNAVAILABLE");
    first.beforeStatus = null;
    disabled = [];
    registry.setDisabledBackendsProvider(() => {
      throw new Error("fixture private config path");
    });
    assert.deepEqual((await failure(endpoint(), 503, "AGENT_RECONNECT_FAILED")).body, {
      code: "AGENT_RECONNECT_FAILED",
      error: "Agent reconnect failed",
    });
    assert.deepEqual(first.calls, []);
    registry.setDisabledBackendsProvider(() => disabled);

    const ok = await request(endpoint());
    assert.equal(ok.status, 200);
    assert.deepEqual(ok.body, { connected: true });
    assert.deepEqual(first.calls, ["target"]);
    assert.deepEqual(first.readyIds, ["ready", "target"]);
    assert.deepEqual(second.calls, []);
    await failure(endpoint(), 409, "AGENT_RECONNECT_BUSY");

    const failed = await failure(endpoint("unavailable"), 503, "AGENT_RECONNECT_FAILED");
    assert.deepEqual(failed.body, {
      code: "AGENT_RECONNECT_FAILED",
      error: "Agent reconnect failed",
    });
    assert.deepEqual(first.calls, ["target", "unavailable"]);
    assert.deepEqual(second.calls, []);
    const offlineBackend = await request(endpoint("other-target", "backend=second"));
    assert.equal(offlineBackend.status, 200);
    assert.deepEqual(second.calls, ["other-target"]);
    assert.deepEqual(unsupported.calls, []);
    console.log("Agent reconnect REST and registry passed with isolated fixture backends.");
  } finally {
    if (server) await server.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

module.exports = { run: main };
if (require.main === module)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
