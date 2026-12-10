#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");

const { resolveServicePaths } = require("../app/agent-service/paths");
const { TranscriptStore } = require("../app/agent-service/transcript-store");
const { NativeMcpStore } = require("../app/agent-service/native-mcp-store");
const { DESKTOP_PRESETS } = require("../app/agent-service/mcp-desktop-presets");
const { computeNextOccurrence } = require("../app/agent-service/native-cron-store");
const {
  validTimezone,
  validateOccurrence,
} = require("../app/agent-service/proactive-service-protocol");
const { createFederationMcpRegistrar } = require("../app/federation-mcp-registrar");
const {
  createExternalPluginAdapterRegistrar,
} = require("../app/external-plugin-adapter-registrar");
const { createAgentService } = require("../app/agent-service/server");

function makeTempRoot(prefix) {
  const root = fs.mkdtempSync(path.join("/private/tmp", prefix));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    profileRoot: path.join(root, "profile"),
    cacheRoot: path.join(root, "cache"),
  });
  return { root, paths, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

test("TranscriptStore.registerExistingSession defers loading settled journals while repairing partial tails and missing manifests", () => {
  const { paths, cleanup } = makeTempRoot("shog-cold-ts-");
  try {
    const store1 = new TranscriptStore({ paths });
    store1.open();
    store1.appendEvent({
      profileId: "profile-1",
      sessionId: "sess-settled",
      id: "ev-1",
      runId: "run-1",
      kind: "user",
      occurredAt: Date.now(),
      contextExcluded: false,
      content: { text: "hello settled" },
    });
    store1.appendEvent({
      profileId: "profile-1",
      sessionId: "sess-partial",
      id: "ev-2",
      runId: "run-2",
      kind: "user",
      occurredAt: Date.now(),
      contextExcluded: false,
      content: { text: "hello partial" },
    });
    store1.appendEvent({
      profileId: "profile-1",
      sessionId: "sess-no-manifest",
      id: "ev-3",
      runId: "run-3",
      kind: "user",
      occurredAt: Date.now(),
      contextExcluded: false,
      content: { text: "hello no manifest" },
    });
    store1.close();

    // Inject an unsettled partial crash tail into sess-partial
    const partialLog = path.join(
      paths.agentsDir,
      "profile-1",
      "transcripts",
      "sess-partial",
      "events.jsonl",
    );
    fs.appendFileSync(partialLog, '{"truncated":true', "utf8");
    // Remove manifest from sess-no-manifest
    const missingManifest = path.join(
      paths.agentsDir,
      "profile-1",
      "transcripts",
      "sess-no-manifest",
      "manifest.json",
    );
    fs.unlinkSync(missingManifest);

    const store2 = new TranscriptStore({ paths });
    store2.open();
    store2.registerExistingSession({ profileId: "profile-1", sessionId: "sess-settled" });
    assert.equal(store2.sessions.size, 0, "settled session must not eagerly load into RAM");
    assert.equal(store2.sessionIdentities.size, 1, "settled session identity must be registered");

    // Partial tail falls back immediately to _load + _repairPartialTail
    store2.registerExistingSession({ profileId: "profile-1", sessionId: "sess-partial" });
    assert.equal(store2.sessions.size, 1, "partial tail session must eagerly load and repair");
    assert.equal(
      fs.readFileSync(partialLog).at(-1),
      0x0a,
      "partial crash tail must be truncated to trailing LF",
    );

    // Missing manifest falls back immediately to _load + manifest creation
    store2.registerExistingSession({ profileId: "profile-1", sessionId: "sess-no-manifest" });
    assert.equal(fs.existsSync(missingManifest), true, "missing manifest must be recreated");
    assert.equal(store2.sessionIdentities.size, 3);

    // Lazy reads and usage aggregation still verify and return full settled session data
    const events = store2.listEvents("profile-1", "sess-settled");
    assert.equal(events.length, 1);
    assert.equal(events[0].content.text, "hello settled");
    const summary = store2.summarizeUsageActivity("30d", new Set(["profile-1"]));
    assert.equal(summary.messages.user, 3);
    store2.close();
  } finally {
    cleanup();
  }
});

test("NativeMcpStore.openAsync validates presets asynchronously and honors close generation fencing", async () => {
  const { paths, cleanup } = makeTempRoot("shog-cold-mcp-");
  try {
    fs.mkdirSync(paths.defaultWorkspaceDir, { recursive: true, mode: 0o700 });
    const preset = DESKTOP_PRESETS[0];
    const fileSystem = {
      ...fs,
      statSync(value) {
        return value === preset.command ? { isFile: () => true } : fs.statSync(value);
      },
      realpathSync(value) {
        return value === preset.command ? "/vendor/FantasticalMCP" : fs.realpathSync(value);
      },
      accessSync(value, mode) {
        if (value !== preset.command) fs.accessSync(value, mode);
      },
    };
    const seed = new NativeMcpStore({
      paths,
      fs: fileSystem,
      validateDesktopPreset: () => {},
    }).open();
    seed.add({
      expectedRevision: 1,
      server: {
        id: "desktop-async-test",
        name: "Desktop Async",
        enabled: true,
        source: { kind: "custom" },
        transport: {
          kind: "stdio-command",
          command: preset.command,
          args: [...preset.args],
          cwd: paths.defaultWorkspaceDir,
        },
        auth: { kind: "none" },
        secretRef: null,
        setup: { requiredFields: [], configuredFields: [] },
        status: "ready",
        lastCheck: null,
        disabledProfileIds: [],
      },
    });
    seed.close();

    // Verify openAsync runs async validator and succeeds
    let asyncCalls = 0;
    const store1 = new NativeMcpStore({
      paths,
      fs: fileSystem,
      validateDesktopPresetAsync: async () => {
        asyncCalls += 1;
        await new Promise((r) => setTimeout(r, 15));
      },
    });
    await store1.openAsync();
    assert.equal(asyncCalls, 1);
    assert.equal(store1.get("desktop-async-test")?.status, "ready");
    store1.close();

    // Verify close() during in-flight openAsync prevents late publication
    let releaseValidator;
    const store2 = new NativeMcpStore({
      paths,
      fs: fileSystem,
      validateDesktopPresetAsync: () =>
        new Promise((resolve) => {
          releaseValidator = resolve;
        }),
    });
    const opening = store2.openAsync();
    await new Promise((r) => setTimeout(r, 5));
    store2.close();
    releaseValidator();
    await opening;
    assert.equal(store2.opened, false, "late openAsync must not publish after close()");
  } finally {
    cleanup();
  }
});

test("NativeCronStore cached CronExpression preserves exact timezone and DST semantics across alternating zones", () => {
  const cases = [
    [
      { kind: "cron", expr: "30 2 * * *", tz: "America/New_York" },
      Date.UTC(2026, 2, 8, 5, 0, 0),
      Date.UTC(2026, 2, 8, 7, 30, 0),
    ],
    [
      { kind: "cron", expr: "30 2 * * *", tz: "Asia/Shanghai" },
      Date.UTC(2026, 2, 8, 5, 0, 0),
      Date.UTC(2026, 2, 8, 18, 30, 0),
    ],
    [
      { kind: "cron", expr: "30 1 * * *", tz: "America/New_York" },
      Date.UTC(2026, 10, 1, 4, 0, 0),
      Date.UTC(2026, 10, 1, 5, 30, 0),
    ],
    [
      { kind: "cron", expr: "30 2 * * *", tz: "America/New_York" },
      Date.UTC(2026, 2, 9, 5, 0, 0),
      Date.UTC(2026, 2, 9, 6, 30, 0),
    ],
  ];
  for (let round = 0; round < 3; round += 1) {
    for (const [schedule, afterMs, expected] of cases) {
      assert.equal(computeNextOccurrence(schedule, afterMs), expected);
    }
  }
  assert.equal(validTimezone("Asia/Shanghai"), true);
  assert.equal(validTimezone("America/New_York"), true);
  assert.equal(validTimezone("Invalid/Timezone_XYZ"), false);
  assert.equal(validTimezone("Invalid/Timezone_XYZ"), false);
  assert.throws(() => validateOccurrence({}), { code: "PROACTIVE_STORE_CORRUPT" });
});

test("federationMcpRegistrar and externalPluginAdapterRegistrar skip disabled external backends cleanly", async () => {
  const { paths, cleanup } = makeTempRoot("shog-cold-fed-");
  try {
    fs.mkdirSync(paths.stateDir, { recursive: true, mode: 0o700 });
    const calls = [];
    const execFile = (cmd, args, _opts, cb) => {
      calls.push([cmd, args]);
      cb(null, "{}", "");
    };
    const mcpRegistrar = createFederationMcpRegistrar({
      paths,
      packaged: true,
      executablePath: "/Applications/Shoggoth.app/Contents/MacOS/Shoggoth",
      bootstrapPath: "/Applications/Shoggoth.app/Contents/Resources/app.asar/app/bootstrap.js",
      execFile,
      isOpenClawEnabled: () => false,
      isHermesEnabled: () => false,
    });
    const mcpOutcome = await mcpRegistrar.reconcile();
    assert.equal(mcpOutcome.openclaw, false);
    assert.deepEqual(mcpOutcome.hermes, []);
    assert.equal(
      calls.length,
      0,
      "disabled external backends must not spawn openclaw/hermes MCP CLI",
    );

    const adapterRegistrar = createExternalPluginAdapterRegistrar({
      paths,
      resourcesRoot: path.join(__dirname, "../resources/external-plugin-adapters"),
      packaged: true,
      execFile,
      isOpenClawEnabled: () => false,
      isHermesEnabled: () => false,
    });
    const adapterOutcome = await adapterRegistrar.reconcile();
    assert.equal(adapterOutcome.openclaw, false);
    assert.deepEqual(adapterOutcome.hermes, []);
    assert.equal(
      calls.length,
      0,
      "disabled external backends must not spawn openclaw/hermes adapter CLI",
    );
  } finally {
    cleanup();
  }
});

test("createAgentService overlaps non-crypto startup with slow cryptoBroker.open and cleans up on rejection", async () => {
  const { paths, cleanup } = makeTempRoot("shog-cold-svc-");
  try {
    const runtimePool = { get() {}, async stopAll() {} };
    const plainBroker = {
      open() {},
      close() {},
      loadOrCreateForService() {
        return Promise.reject(new Error("unused"));
      },
      async encrypt(buf) {
        return Buffer.from(buf);
      },
      async decrypt(buf) {
        return Buffer.from(buf);
      },
    };
    // 1. Seed initial state.snapshot.json so restart enters overlap path
    const first = createAgentService({ paths, cryptoBroker: plainBroker, runtimePool });
    await first.start();
    await first.stop({ notify: false });
    assert.equal(fs.existsSync(paths.stateSnapshotPath), true);

    // 2. Restart with delayed cryptoBroker.open (120ms): overlap succeeds cleanly
    const slowBroker = {
      ...plainBroker,
      async open() {
        await new Promise((r) => setTimeout(r, 120));
      },
    };
    const second = createAgentService({ paths, cryptoBroker: slowBroker, runtimePool });
    await second.start();
    assert.equal(second.chatSessionStore.listSessions().length >= 1, true);
    await second.stop({ notify: false });
    assert.equal(fs.existsSync(paths.lockPath), false);
    assert.equal(fs.existsSync(paths.socketPath), false);

    // 3. Restart where cryptoBroker.open rejects after overlap begins: clean rollback
    const failingBroker = {
      ...plainBroker,
      async open() {
        await new Promise((r) => setTimeout(r, 30));
        throw Object.assign(new Error("crypto init failed"), { code: "MCP_CRYPTO_UNAVAILABLE" });
      },
    };
    const third = createAgentService({ paths, cryptoBroker: failingBroker, runtimePool });
    await assert.rejects(() => third.start(), { code: "MCP_CRYPTO_UNAVAILABLE" });
    assert.equal(
      fs.existsSync(paths.lockPath),
      false,
      "failed overlap start must release instance lock",
    );
    assert.equal(
      fs.existsSync(paths.socketPath),
      false,
      "failed overlap start must not leave stale socket",
    );
  } finally {
    cleanup();
  }
});
