"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { until } = require("../mcp-connector-agent-lanes-e2e.cjs");

async function turn(fixture, profile, session, prompt, action, outcome) {
  const { ipc } = fixture;
  const { run } = await ipc("chat.send", {
    operationId: randomUUID(),
    sessionKey: session.sessionKey,
    prompt,
    createdAt: Date.now(),
  });
  return finishTurn(fixture, profile, run, action, outcome);
}

// A renderer-initiated turn must use the same bound capability as an IPC turn.
async function finishTurn(fixture, profile, run, action, outcome = "complete") {
  const { service } = fixture;
  const active = await until(
    () => service.workDispatcher.getRun(run.id),
    (row) => row?.status === "running" && !!row.runtimeTurnRef,
    "runtime-bound direct chat",
  );
  const coordinator = service.workRunCoordinator;
  const call = (name, args) =>
    coordinator.invokeRuntimeCapability({ ...active.runtimeTurnRef, runId: run.id }, (scope) =>
      service.mcpProductToolController.handle(
        name,
        args,
        { profileId: profile.id, callId: randomUUID() },
        scope,
      ),
    );
  const result = await action(call);
  const context = coordinator.runContexts.get(run.id),
    id = randomUUID();
  const prefix = path.join(fixture.root, "group-control", id);
  fs.writeFileSync(
    prefix + ".request.json",
    JSON.stringify({
      id,
      action: outcome,
      threadId: context.threadId,
      turnId: context.turnId,
      text: result.needsConfirmation
        ? JSON.stringify(result.preview) + "\n请确认启用这项跟进。"
        : "已启用跟进。",
    }),
    { mode: 0o600 },
  );
  const response = await until(
    () => {
      try {
        return JSON.parse(fs.readFileSync(prefix + ".response.json", "utf8"));
      } catch {
        return null;
      }
    },
    Boolean,
    "local runtime completion",
  );
  assert.equal(response.error, undefined);
  await coordinator.waitForTerminal(run.id);
  return result;
}

module.exports = { turn, finishTurn };
