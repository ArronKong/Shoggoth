"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { StorageOptimization } = require("../app/agent-service/storage-optimization");
const { optimizeStorage } = require("../app/agent-service/storage-optimization-pass");
const { ContextSnapshotStore } = require("../app/agent-service/context-snapshot-store");
const { openCodeWorkspaceShardId } = require("../app/agent-service/opencode-runtime-paths");
const { registerDesktopStorageIpc } = require("../app/desktop-storage-ipc");

const mac = { skip: process.platform !== "darwin" };
const bytes = "The quick brown fox. 旧版上下文与新版共享。\n".repeat(3000);
function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-storage-test-")));
  const paths = resolveServicePaths({
    homeDir: root,
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
  });
  const store = new ContextSnapshotStore({ paths });
  store.open();
  t.after(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  function snapshot(n) {
    const s = store.create({
      schemaVersion: 1,
      runId: "run-" + n,
      profileId: "profile-1",
      createdAt: n,
      revisions: { tools: 1 },
      blocks: [],
      developerInstructions: "rules",
      dynamicContext: bytes,
    });
    const file = path.join(paths.agentsDir, s.profileId, "context-snapshots", s.id + ".json");
    return { s, file, original: fs.readFileSync(file) };
  }
  function deps(profile, account = "account", content = bytes) {
    const shard = path.join(
      paths.runtimeIntegrationDir,
      "opencode",
      account,
      profile,
      openCodeWorkspaceShardId({ controlInstance: true }),
    );
    const dir = path.join(shard, "config", "opencode", "node_modules", "@opencode-ai", "plugin");
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = path.join(dir, "index.js");
    fs.writeFileSync(file, content, { mode: 0o644 });
    return { dir, file, shard };
  }
  return { paths, store, snapshot, deps };
}

test("compiler freezes staged bytes without publishing a snapshot for provisional admission", (t) => {
  const f = require("./fixtures/shoggoth-context-fixture.cjs").contextFixture();
  t.after(() => f.cleanup());
  let persist;
  const snapshot = f.compiler.compile({
    profile: f.profile,
    run: f.run,
    transcriptSessionId: f.transcriptSessionId,
    stageSnapshotWrite: (write) => {
      persist = write;
    },
  });
  assert.equal(f.snapshots.get(f.profile.id, snapshot.id), null);
  const before = snapshot.dynamicContext;
  snapshot.dynamicContext = "changed";
  assert.equal(persist(), snapshot.id);
  assert.equal(f.snapshots.get(f.profile.id, snapshot.id).dynamicContext, before);
  assert.equal(persist(), snapshot.id);
});

test(
  "old JSON survives an interrupted pass, restart, downgrade writes and re-upgrade",
  mac,
  (t) => {
    const { paths, snapshot, store } = fixture(t);
    const entries = [snapshot(1), snapshot(2), snapshot(3)];
    let calls = 0;
    const first = optimizeStorage({
      ...paths,
      beforeReplace() {
        if (++calls === 2) throw new Error("interrupted");
      },
    });
    assert.equal(first.compressed, 1);
    assert.equal(first.deferred, 1);
    const batch = path.join(paths.stateDir, ".storage-optimization-v1", "batch-" + "a".repeat(32));
    fs.mkdirSync(batch, { mode: 0o700 });
    fs.writeFileSync(path.join(batch, "incomplete"), "", { mode: 0o600 });
    fs.writeFileSync(path.join(batch, ".items"), '["incomplete"]', { mode: 0o600 });
    const second = optimizeStorage(paths);
    assert.equal(second.compressed, 2);
    assert.equal(fs.existsSync(batch), false);
    for (const { s, file, original } of entries) {
      assert.deepEqual(fs.readFileSync(file), original);
      assert.deepEqual(JSON.parse(original), store.get(s.profileId, s.id));
      assert.equal(fs.statSync(file).mode & 0o777, 0o600);
      assert.ok(fs.statSync(file).blocks * 512 < original.length);
    }
    assert.equal(optimizeStorage(paths).compressed, 0);
    const next = snapshot(4);
    assert.equal(optimizeStorage(paths).compressed, 1);
    assert.deepEqual(fs.readFileSync(next.file), next.original);
  },
);

test("a read crossing an atomic replacement reopens the file and validates the expected hash", (t) => {
  const { snapshot, store } = fixture(t);
  const { s, file, original } = snapshot(1);
  const swap = (content) => {
    const temp = path.join(path.dirname(file), "replacement");
    fs.writeFileSync(temp, content, { mode: 0o600 });
    store.fs = {
      ...fs,
      openSync(...args) {
        if (fs.existsSync(temp)) fs.renameSync(temp, file);
        return fs.openSync(...args);
      },
    };
  };
  swap(original);
  assert.equal(store.get(s.profileId, s.id).id, s.id);
  swap(original.toString().replace("rules", "different"));
  assert.throws(() => store.get(s.profileId, s.id), { code: "CONTEXT_SNAPSHOT_CORRUPT" });
});

test("migration ignores corrupt snapshots and preserves unrelated staging files", mac, (t) => {
  const { paths, snapshot } = fixture(t);
  const { file } = snapshot(1);
  fs.writeFileSync(file, bytes);
  const stage = path.join(paths.stateDir, ".storage-optimization-v1", "batch-" + "b".repeat(32));
  fs.mkdirSync(stage, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(stage, "unknown"), "keep", { mode: 0o600 });
  const valid = snapshot(2);
  const result = optimizeStorage(paths);
  assert.equal(result.deferred, 2);
  assert.equal(result.compressed, 1);
  assert.equal(fs.readFileSync(path.join(stage, "unknown"), "utf8"), "keep");
  assert.equal(fs.readFileSync(file, "utf8"), bytes);
  assert.deepEqual(fs.readFileSync(valid.file), valid.original);
});

test(
  "backup and restore retain the original JSON without carrying migration scratch or receipts",
  mac,
  (t) => {
    const { paths, snapshot, store } = fixture(t);
    const {
      createAuthorityBackup,
      verifyAuthorityBackup,
      restoreAuthorityBackup,
    } = require("../app/agent-service/authority-backup");
    const { s, original } = snapshot(1);
    store.close();
    assert.equal(optimizeStorage(paths).compressed, 1);
    const input = { paths, backupId: "upgraded-storage" };
    createAuthorityBackup(input);
    const { manifest } = verifyAuthorityBackup(input);
    assert.ok(!manifest.entries.some((e) => e.path.startsWith(".storage-optimization-v1")));
    const destinationStateDir = path.join(paths.trustedRoot, "restored");
    restoreAuthorityBackup({ ...input, destinationStateDir });
    assert.deepEqual(
      fs.readFileSync(
        path.join(destinationStateDir, "agents", s.profileId, "context-snapshots", s.id + ".json"),
      ),
      original,
    );
  },
);

test(
  "empty output, file replacement, hardlinks and directory symlinks cannot replace the original",
  mac,
  (t) => {
    const { paths, snapshot } = fixture(t);
    const { file, original } = snapshot(1);
    const hard = snapshot(2);
    fs.linkSync(hard.file, path.join(paths.trustedRoot, "hold"));
    fs.symlinkSync(path.dirname(file), path.join(paths.agentsDir, "alias"));
    fs.symlinkSync(hard.file, path.join(path.dirname(file), "ctx-" + "a".repeat(64) + ".json"));
    const bad = optimizeStorage({
      ...paths,
      runTool(tool, args) {
        assert.equal(args.length, 3);
        fs.writeFileSync(path.join(args.at(-1), path.basename(file)), "", { mode: 0o600 });
      },
    });
    assert.equal(bad.deferred, 1);
    assert.deepEqual(fs.readFileSync(file), original);
    const changed = optimizeStorage({
      ...paths,
      beforeReplace(target) {
        fs.writeFileSync(target, "updated");
      },
    });
    assert.equal(changed.deferred, 1);
    assert.equal(fs.readFileSync(file, "utf8"), "updated");
    assert.deepEqual(fs.readFileSync(hard.file), hard.original);
  },
);

test(
  "OpenCode shares only identical dependencies, not configs, active instances or other accounts",
  mac,
  (t) => {
    const { paths, deps } = fixture(t);
    const a = deps("a"),
      b = deps("b"),
      live = deps("c"),
      other = deps("d", "other"),
      different = deps("e", "account", "x".repeat(Buffer.byteLength(bytes)));
    const config = path.join(b.shard, "config", "opencode", "opencode.jsonc");
    fs.writeFileSync(config, bytes, { mode: 0o600 });
    fs.symlinkSync(config, path.join(b.dir, "link.js"));
    fs.symlinkSync(a.dir, path.join(b.dir, "subdir"));
    const ino = (f) => fs.statSync(f).ino;
    const protectedFiles = [live.file, other.file, different.file, config];
    const original = protectedFiles.map(ino);
    const input = { ...paths, excluded: [live.shard] };
    assert.equal(optimizeStorage(input).cloned, 1);
    assert.deepEqual(protectedFiles.map(ino), original);
    assert.notEqual(ino(a.file), ino(b.file));
    assert.equal(optimizeStorage(input).cloned, 0);
    assert.equal(optimizeStorage(paths).cloned, 1);
    fs.writeFileSync(b.file, "new version");
    assert.equal(fs.readFileSync(a.file, "utf8"), bytes);
    assert.equal(fs.readFileSync(live.file, "utf8"), bytes);
    assert.equal(optimizeStorage(paths).cloned, 0);
    fs.writeFileSync(b.file, bytes);
    assert.equal(optimizeStorage(paths).cloned, 1);
    const variant = deps("f", "account", "x".repeat(Buffer.byteLength(bytes)));
    assert.equal(optimizeStorage(paths).cloned, 1);
    assert.deepEqual(fs.readFileSync(variant.file), fs.readFileSync(different.file));
  },
);

test(
  "packaged maintenance defers work, excludes busy hosts and drains before releasing the writer",
  mac,
  async (t) => {
    const { paths, snapshot, deps } = fixture(t);
    snapshot(1);
    const a = deps("a"),
      b = deps("b");
    const done = Promise.withResolvers(),
      host = Promise.withResolvers();
    const service = new StorageOptimization(paths, { delayMs: 5, onResult: done.resolve });
    await service.useRuntime(b.shard, host.promise);
    const deadline = setTimeout(() => done.reject(new Error("optimizer timeout")), 15_000);
    try {
      service.start();
      const result = await done.promise;
      assert.equal(result.compressed, 1);
      assert.equal(result.cloned, 0);
      host.resolve();
      await host.promise;
      service.run();
      await service.stop();
      assert.equal(service.running, null);
      assert.equal(fs.readFileSync(a.file, "utf8"), bytes);
    } finally {
      clearTimeout(deadline);
      await service.stop();
    }
  },
);

test(
  "a packaged Service starts migration by itself even after an early quit on the first launch",
  mac,
  async (t) => {
    const { createAgentService } = require("../app/agent-service/server");
    const { paths, snapshot, store } = fixture(t);
    const { s, file, original } = snapshot(1);
    const before = fs.statSync(file).blocks;
    store.close();
    const resourcesPath = path.join(paths.trustedRoot, "Resources");
    const catalog = path.join(resourcesPath, "bundled-plugins");
    fs.mkdirSync(catalog, { recursive: true });
    fs.writeFileSync(
      path.join(catalog, "catalog.json"),
      JSON.stringify({
        version: 4,
        packages: [],
        batchDigest: require("node:crypto").createHash("sha256").update("[]").digest("hex"),
      }),
    );
    const status = path.join(paths.stateDir, ".storage-optimization-v1", "status.json");
    for (const earlyExit of [true, false]) {
      const service = createAgentService({
        paths,
        packaged: true,
        resourcesPath,
        version: "isolated-upgrade",
      });
      try {
        await service.start();
        assert.ok(fs.existsSync(paths.lockPath));
        assert.equal(fs.statSync(file).blocks, before, "no processing on the startup path");
        assert.equal(fs.existsSync(status), false);
        if (earlyExit) continue;
        const deadline = Date.now() + 30_000;
        while (!fs.existsSync(status) && Date.now() < deadline)
          await new Promise((r) => setTimeout(r, 100));
        assert.equal(JSON.parse(fs.readFileSync(status)).pending, false);
        assert.ok(fs.statSync(file).blocks < before);
      } finally {
        await service.stop({ notify: false });
        assert.equal(fs.existsSync(paths.lockPath), false);
      }
    }
    store.open();
    assert.deepEqual(fs.readFileSync(file), original);
    assert.deepEqual(store.get(s.profileId, s.id), s);
  },
);

test(
  "only desktop settings can request aggregate usage and the two fixed workspace directories",
  mac,
  async (t) => {
    const {
      paths: { trustedRoot },
    } = fixture(t);
    const paths = resolveServicePaths({ trustedRoot, userDataRoot: path.join(trustedRoot, "app") });
    const workspace = path.join(paths.stateDir, "workspaces");
    const background = path.join(workspace, ".background");
    fs.mkdirSync(background, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(background, "private-project-name"), bytes);
    fs.writeFileSync(path.join(workspace, "local"), bytes);
    const origin = "http://127.0.0.1:17007/";
    const frame = { url: origin + "#/settings" };
    const win = { webContents: { mainFrame: frame } };
    const event = { senderFrame: frame, sender: win.webContents };
    const handlers = new Map(),
      opened = [];
    registerDesktopStorageIpc({
      ipcMain: { handle: (k, v) => handlers.set(k, v) },
      getMainWindow: () => win,
      getUiOrigin: () => origin,
      getPaths: () => paths,
      shell: {
        openPath: async (dir) => {
          opened.push(dir);
          return "";
        },
      },
    });
    const read = handlers.get("shoggoth:storage:read"),
      open = handlers.get("shoggoth:storage:open");
    const before = await read(event);
    assert.equal(before.lastCheck, null);
    assert.ok(before.groups.workspaces > 0 && before.groups.background > 0);
    assert.equal(
      Object.values(before.groups).reduce((sum, n) => sum + n, 0),
      before.total,
    );
    assert.doesNotMatch(JSON.stringify(before), /private-project-name/);
    optimizeStorage(paths);
    assert.equal((await read(event)).lastCheck.pending, false);
    assert.equal(await read(event, "/"), null);
    assert.equal(await open(event, "background"), true);
    assert.equal(await open(event, "workspaces"), true);
    assert.equal(await open(event, "../agents"), false);
    assert.equal(await read({ ...event, senderFrame: { ...frame } }), null);
    fs.renameSync(background, background + "-kept");
    fs.symlinkSync(trustedRoot, background);
    assert.equal(await open(event, "background"), false);
    frame.url = origin + "#/chat";
    assert.equal(await open(event, "workspaces"), false);
    assert.equal(await read(event), null);
    assert.deepEqual(opened, [background, workspace]);
  },
);
