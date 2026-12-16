"use strict";
// Isolated Service and real session selectors. No CLI accounts or screen input.
const assert = require("node:assert/strict");
const { openHandoffFixture } = require("./fixtures/runtime-handoff-service.cjs");
const { ShoggothBackend } = require("../app/core/shoggoth-backend");
const { BackendRegistry } = require("../app/core/backend-registry");

async function run() {
  const f = await openHandoffFixture({
    catalogs: { codex: ["fixture-model", "another-model"], pi: ["pi-only"] },
    prepareManager(manager) {
      manager.canSendScreenImage = (runtime) => runtime === "codex";
    },
  });
  try {
    const backend = new ShoggothBackend({ paths: f.paths });
    const registry = new BackendRegistry();
    registry.register(backend);
    backend._state = "started";
    await backend._refreshManagedProfiles();
    const [agent] = await registry.listCompanionAgents();
    const before = await backend.getCompanionModels(agent);
    assert.equal(before.key, null);
    assert.deepEqual(before.models.map((row) => row.id).sort(), ["another-model", "fixture-model"]);
    assert.equal(f.service.chatSessionStore.getCompanionSession(f.profile.id), null);
    const open = (selectedModel) =>
      registry.openCompanion({ ...agent, label: "陪伴", selectedModel });
    const initial = await open();
    const menu = await backend.getCompanionModels(agent);
    assert.equal(menu.key, initial.key);
    assert.deepEqual(menu.models.map((row) => row.id).sort(), ["another-model", "fixture-model"]);
    await assert.rejects(open("pi-only"), { code: "COMPANION_MODEL" });
    const selected = await open("another-model");
    assert.equal(selected.key, initial.key);
    assert.equal(selected.target.model, "another-model");
    assert.equal((await open()).target.model, "another-model");
    assert.equal((await backend.getCompanionModels(agent)).model, "another-model");
    assert.equal(
      f.service.productStore.getAgentProfile(f.profile.id).defaultModel,
      "fixture-model",
    );
    console.log("PASS companion model list, session-only selection and resume");
  } finally {
    await f.close();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
