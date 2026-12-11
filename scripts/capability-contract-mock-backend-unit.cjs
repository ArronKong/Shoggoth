"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { AgentBackend } = require("../app/core/agent-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { OpenClawBackend } = require("../app/core/openclaw-backend");
const { HermesBackend } = require("../app/core/hermes-backend");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");

class MockCustomBackend extends AgentBackend {
  constructor(id, { externalInspiration = true, chatOperation = true } = {}) {
    super();
    this._id = id;
    this._name = `Mock ${id}`;
    this._externalInspiration = externalInspiration;
    this._chatOperation = chatOperation;
    this._agents = [{ id: `${id}-agent`, name: "Acme Agent", backend: id }];
    this.historyCalls = [];
    this.operationCalls = [];
  }

  get id() {
    return this._id;
  }

  get name() {
    return this._name;
  }

  getBackendDescriptor() {
    return {
      id: this.id,
      name: this.name,
      connectionMode: "external-daemon",
      surfaces: {
        chat: true,
        agents: true,
        agentHarness: false,
        agentModelCatalog: true,
        optimisticHistory: false,
        sessionArchive: true,
        legacyThinkingDefaults: false,
        chatOperationKind: true,
        defaultAttachments: true,
        clientBuiltinSlash: false,
        quietModelPatch: false,
        authoritativeOperationRecovery: false,
        localFileReference: true,
      },
    };
  }

  async isAvailable() {
    return true;
  }

  getAgents() {
    return this._agents;
  }

  ownsAgentId(agentId) {
    return this._agents.some((agent) => agent.id === agentId);
  }

  async listAgents() {
    return this._agents;
  }

  supportsExternalInspirationSession() {
    return this._externalInspiration;
  }

  async getExternalInspirationHistory(sessionKey, params = {}) {
    this.historyCalls.push({ sessionKey, params });
    return {
      messages: [
        { role: "user", content: "hello acme", timestamp: 1000 },
        { role: "assistant", content: "reply from acme", timestamp: 1001, explicitTurnBoundaries: true },
      ],
    };
  }

  async getChatOperation(sessionKey, idempotencyKey, options = {}) {
    if (!this._chatOperation) return null;
    this.operationCalls.push({ sessionKey, idempotencyKey, options });
    return {
      operationId: idempotencyKey,
      sessionKey,
      state: "terminal",
      stateAuthority: "mock-acme",
      terminalReason: "completed",
    };
  }
}

test("BackendRegistry routes external inspiration history to a custom mock backend via capability contract", async () => {
  const registry = new BackendRegistry();
  const acme = new MockCustomBackend("acme-harness");
  const plain = new MockCustomBackend("plain-backend", { externalInspiration: false, chatOperation: false });
  registry.register(acme);
  registry.register(plain);

  // Seed agent ownership mapping via aggregateAgents()
  await registry.aggregateAgents();

  const resolved = registry.resolveExternalInspirationBackend("acme-harness-agent");
  assert.ok(resolved, "should resolve acme-harness for its owned agent");
  assert.equal(resolved.id, "acme-harness");

  const history = await registry.getExternalInspirationHistory(
    resolved.id,
    "agent:acme-harness-agent:inspiration:idea-42",
    { limit: 25 },
  );
  assert.equal(history.messages.length, 2);
  assert.equal(history.messages[1].explicitTurnBoundaries, true);
  assert.equal(acme.historyCalls.length, 1);
  assert.equal(acme.historyCalls[0].sessionKey, "agent:acme-harness-agent:inspiration:idea-42");

  // A backend that does not declare supportsExternalInspirationSession() is not resolved
  const unresolved = registry.resolveExternalInspirationBackend("plain-backend-agent");
  assert.equal(unresolved, null);
});

test("BackendRegistry resolves chat.operation.get backend dynamically for a custom mock backend", async () => {
  const registry = new BackendRegistry();
  const acme = new MockCustomBackend("acme-harness");
  registry.register(acme);
  await registry.aggregateAgents();

  const resolved = registry.resolveChatOperationBackend("acme-harness-agent");
  assert.ok(resolved);
  assert.equal(resolved.id, "acme-harness");

  const op = await resolved.getChatOperation(
    "agent:acme-harness-agent:main",
    "op-123",
    { operationKind: "chat" },
  );
  assert.equal(op.state, "terminal");
  assert.equal(op.operationId, "op-123");
  assert.equal(acme.operationCalls.length, 1);
});

test("Built-in backends declare consistent capability surfaces without relying on hardcoded UI branches", () => {
  const openclaw = new OpenClawBackend({ gatewayUrl: "ws://127.0.0.1:18789" });
  const hermes = new HermesBackend({ baseUrl: "http://127.0.0.1:8642" });
  const shoggoth = new ShoggothBackend({});

  const ocDesc = openclaw.getBackendDescriptor();
  const hmDesc = hermes.getBackendDescriptor();
  const sgDesc = shoggoth.getBackendDescriptor();

  // OpenClaw declares agentModelCatalog, archive, optimistic history, legacy thinking, default attachments & client slash
  assert.equal(ocDesc.surfaces.agentModelCatalog, true);
  assert.equal(ocDesc.surfaces.sessionArchive, true);
  assert.equal(ocDesc.surfaces.optimisticHistory, true);
  assert.equal(ocDesc.surfaces.legacyThinkingDefaults, true);
  assert.equal(ocDesc.surfaces.defaultAttachments, true);
  assert.equal(ocDesc.surfaces.clientBuiltinSlash, true);
  assert.equal(ocDesc.surfaces.chatOperationKind, true);
  assert.equal(openclaw.supportsExternalInspirationSession(), true);

  // Hermes declares quietModelPatch, no agentModelCatalog or sessionArchive
  assert.notEqual(hmDesc.surfaces.agentModelCatalog, true);
  assert.equal(hmDesc.surfaces.quietModelPatch, true);
  assert.notEqual(hmDesc.surfaces.sessionArchive, true);
  assert.equal(hermes.supportsExternalInspirationSession(), true);

  // Shoggoth declares authoritativeOperationRecovery & localFileReference
  assert.equal(sgDesc.surfaces.authoritativeOperationRecovery, true);
  assert.equal(sgDesc.surfaces.localFileReference, true);
  assert.notEqual(sgDesc.surfaces.sessionArchive, true);
  assert.equal(shoggoth.supportsExternalInspirationSession(), false);
});
