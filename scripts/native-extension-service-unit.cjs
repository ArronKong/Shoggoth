"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { HookProcessHost } = require("../app/agent-service/hook-process-host");
const { NativeExtensionService } = require("../app/agent-service/native-extension-service");
const { validExtensionManifest } = require("../app/core/native-extension-manifest.mjs");

const manifest = (
  version = "1.0.0",
  source = "module.exports = args => ({ echo: args.text })",
) => ({
  schemaVersion: 1,
  id: "echo",
  name: "Echo",
  version,
  description: "Echo a message",
  tools: [
    {
      name: "echo",
      description: "Echo text",
      source,
      inputSchema: {
        type: "object",
        properties: { text: { type: "string", description: "Text" } },
        required: ["text"],
        additionalProperties: false,
      },
    },
  ],
});
const A = "agent-one",
  B = "agent-two";
const args = { text: "你好" };

function fixture(t, real = false) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-ext-"));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
  });
  const profiles = [A, B].map((id) => ({
    id,
    name: id,
    createdAt: 1,
    enabled: true,
    backendId: "shoggoth",
  }));
  profiles.push(
    { id: "disabled", name: "Inactive", enabled: false, backendId: "shoggoth" },
    { id: "other", name: "Foreign", enabled: true, backendId: "other" },
  );
  let calls = 0;
  const host = real
    ? new HookProcessHost({ store: { paths }, cacheDir: paths.hookEphemeralDir })
    : {
        verified: true,
        available(language) {
          return this.verified && language === "javascript";
        },
        async run(definition, event, options) {
          calls++;
          assert.equal(options.workspace, null);
          assert.equal(fs.statSync(options.sourceFile).mode & 0o777, 0o600);
          assert.equal(fs.readFileSync(options.sourceFile, "utf8"), definition.handler.source);
          assert.deepEqual(event, args);
          return { echo: event.text };
        },
      };
  const create = () =>
    new NativeExtensionService({
      paths,
      processHost: host,
      profiles: () => profiles,
      assertSecretSafe: (value) => {
        if (value.includes("private-canary")) throw Error("Secret");
      },
    });
  const service = create();
  t.after(async () => {
    await host.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const op = (name, params) => service.handle("nativeExtension." + name, params);
  const install = (expectedRevision, m = manifest()) =>
    op("install", { manifest: m, expectedRevision });
  const assign = (expectedRevision, ...profileIds) =>
    op("assign", { id: "echo", expectedRevision, profileIds });
  const trial = (expectedRevision, input = args) =>
    op("test", { id: "echo", toolName: "echo", expectedRevision, arguments: input });
  const capture = (id, profileId = A) => service.captureRun({ id, profileId });
  const invoke = (runId, options) =>
    service.callTool("ext.echo", "echo", args, {
      runId,
      profileId: A,
      assertCurrent() {},
      ...options,
    });
  return {
    root,
    paths,
    profiles,
    service,
    host,
    calls: () => calls,
    create,
    op,
    install,
    assign,
    trial,
    capture,
    invoke,
  };
}

test("tool views round-trip in the catalog without becoming agent instructions or executing samples", async (t) => {
  const f = fixture(t);
  const original = await f.install(0);
  const next = manifest("1.0.1");
  next.tools[0].view = {
    title: "回声",
    action: "显示文本",
    inputLabel: "输入",
    sample: "列一\t列二\r\n甲\t乙\n🍎\t丙",
  };
  const updated = await f.install(1, next);
  assert.deepEqual(updated.items[0].manifest, next);
  assert.deepEqual(await f.create().handle("nativeExtension.list", {}), updated);
  await f.assign(2, A);
  f.capture("run");
  assert.equal(Object.hasOwn(f.service.listTools("ext.echo", A, "run")[0], "view"), false);
  assert.equal(f.calls(), 0);
  assert.deepEqual(
    (await f.op("rollback", { id: "echo", expectedRevision: 3 })).items,
    original.items,
  );
});

test("tool views require exactly one text field, bounded plain labels and a multiline sample", async (t) => {
  const f = fixture(t);
  const m = manifest();
  const tool = m.tools[0];
  const schema = tool.inputSchema;
  const valid = { title: "Echo", action: "Show", inputLabel: "Text", sample: "hello" };
  const withView = (view, inputSchema = schema) => ({
    ...m,
    tools: [{ ...tool, inputSchema, view }],
  });
  assert.equal(validExtensionManifest(m), true);
  assert.equal(
    validExtensionManifest(
      withView({ ...valid, title: "x".repeat(80), sample: "🍎".repeat(2048) }),
    ),
    true,
  );
  for (const key of Object.keys(valid)) {
    const partial = { ...valid };
    delete partial[key];
    assert.equal(validExtensionManifest(withView(partial)), false);
    for (const value of [
      1,
      null,
      "  ",
      "x\u202ey",
      "x\u200ey",
      "x\ud800",
      "x".repeat(key === "sample" ? 4097 : 81),
    ]) {
      assert.equal(validExtensionManifest(withView({ ...valid, [key]: value })), false);
    }
  }
  for (const view of [
    null,
    undefined,
    [],
    { ...valid, html: "extra" },
    { ...valid, title: "a\nb" },
    { ...valid, inputLabel: "a\u2028b" },
    { ...valid, action: "a\tb" },
    { ...valid, sample: "a\u000bb" },
    { ...valid, sample: "a\u0085b" },
  ]) {
    assert.equal(validExtensionManifest(withView(view)), false);
  }
  for (const properties of [
    {},
    { text: { type: "number", description: "Number" } },
    { ...schema.properties, another: schema.properties.text },
  ]) {
    const inputSchema = { ...schema, properties, required: [] };
    assert.equal(validExtensionManifest({ ...m, tools: [{ ...tool, inputSchema }] }), true);
    assert.equal(validExtensionManifest(withView(valid, inputSchema)), false);
  }
  const oversized = withView({ ...valid, sample: "字".repeat(4096) });
  oversized.tools[0].source += " ".repeat(4096);
  assert.equal(validExtensionManifest(oversized), false);
  await assert.rejects(f.install(0, withView({ ...valid, script: "extra" })), {
    code: "EXTENSION_INVALID",
  });
  await assert.rejects(f.install(0, withView({ ...valid, sample: "private-canary" })), {
    code: "EXTENSION_SECRET_FORBIDDEN",
  });
  assert.equal((await f.op("list", {})).revision, 0);
});

test("authority restore keeps both versions disabled and leaves original grants untouched", async (t) => {
  const {
    createAuthorityBackup,
    restoreAuthorityBackup,
  } = require("../app/agent-service/authority-backup");
  const f = fixture(t);
  await f.install(0);
  await f.install(1, manifest("1.1.0"));
  const original = await f.assign(2, A, B);
  const backupId = "extension-test",
    destinationStateDir = path.join(f.root, "restored");
  createAuthorityBackup({ paths: f.paths, backupId });
  restoreAuthorityBackup({ paths: f.paths, backupId, destinationStateDir });
  const restored = new NativeExtensionService({
    paths: { ...f.paths, stateDir: destinationStateDir },
    profiles: () => f.profiles,
    processHost: f.host,
    assertSecretSafe() {},
  });
  const view = await restored.handle("nativeExtension.list", {});
  assert.deepEqual(view.items[0], { ...original.items[0], profileIds: [] });
  assert.equal(view.revision, original.revision + 1);
  assert.deepEqual(await f.op("list", {}), original);
  assert.equal(f.calls(), 0);
});

test("1,000 scoped interactions across 50 re-opened catalogs release all run state", async (t) => {
  const f = fixture(t);
  await f.install(0);
  await f.assign(1, A);
  for (let round = 0; round < 50; round++) {
    const service = f.create();
    for (let i = 0; i < 20; i++) {
      const profileId = i % 2 ? B : A;
      const id = "turn-" + (round * 20 + i);
      service.captureRun({ id, profileId });
      assert.equal(service.available(profileId, id).length, profileId === A ? 1 : 0);
      assert.equal(service.available(profileId === A ? B : A, id).length, 0);
      service.releaseRun(id);
    }
    assert.equal(service.runs.size, 0);
    assert.equal(service.active.size, 0);
  }
});

test("private catalog persists across restarts, snapshots stay scoped and re-grants cannot revive a run", async (t) => {
  const f = fixture(t);
  const initial = await f.op("list", {});
  assert.deepEqual(
    initial.agents.map((p) => p.id),
    [A, B],
  );
  assert.equal(fs.existsSync(f.service.file), false);
  const installed = await f.install(0);
  assert.deepEqual(installed.items[0].profileIds, []);
  assert.equal(f.calls(), 0);
  assert.equal(fs.statSync(f.service.file).mode & 0o777, 0o600);
  assert.deepEqual(await f.trial(1), { output: { echo: args.text } });
  assert.equal(f.calls(), 1);
  assert.deepEqual(fs.readdirSync(f.service.cache), []);
  await assert.rejects(f.assign(0, A), { code: "EXTENSION_REVISION_CONFLICT" });
  await assert.rejects(f.assign(1, "other"), { code: "EXTENSION_PROFILE_INVALID" });
  await assert.rejects(f.assign(1, "disabled"), { code: "EXTENSION_PROFILE_INVALID" });
  f.capture("before");
  const enabled = await f.assign(1, A);
  assert.deepEqual(await f.create().handle("nativeExtension.list", {}), enabled);
  f.capture("before");
  assert.deepEqual(f.service.available(A, "before"), []);
  f.capture("a");
  f.capture("b", B);
  assert.deepEqual(f.service.available(A, "a"), [
    { id: "ext.echo", name: "Echo", enabled: true, status: "ready", lastCheck: { toolCount: 1 } },
  ]);
  assert.deepEqual(f.service.available(B, "a"), []);
  assert.deepEqual(f.service.available(B, "b"), []);
  assert.equal(f.service.listTools("ext.echo", A, "a")[0].source, undefined);
  assert.deepEqual(await f.invoke("a"), {
    content: [{ type: "text", text: JSON.stringify({ echo: args.text }) }],
  });
  await f.assign(2, A, B);
  assert.equal(f.service.available(A, "a").length, 1);
  assert.deepEqual(f.service.available(B, "b"), []);
  await f.assign(3, B);
  await f.assign(4, A, B);
  await assert.rejects(f.invoke("a"), { code: "EXTENSION_REVOKED" });
  f.capture("new");
  f.service.releaseRun("new");
  await assert.rejects(f.invoke("new"), { code: "EXTENSION_REVOKED" });
  f.capture("reused");
  f.profiles[0].createdAt++;
  assert.deepEqual(f.service.available(A, "reused"), []);
  f.service.revokeProfile(B);
  assert.deepEqual((await f.op("list", {})).items[0].profileIds, []);
});

test("versions compare numerically, upgrades and rollbacks reset grants, remove erases both versions", async (t) => {
  const f = fixture(t);
  const original = await f.install(0, manifest("1.9.0"));
  await f.assign(1, A);
  f.capture("v1");
  await assert.rejects(f.install(2, manifest("1.9.0")), { code: "EXTENSION_VERSION_CONFLICT" });
  await assert.rejects(f.install(2, manifest("1.8.9")), { code: "EXTENSION_VERSION_CONFLICT" });
  const upgraded = await f.install(2, manifest("1.10.0"));
  assert.equal(upgraded.items[0].previousVersion, "1.9.0");
  assert.deepEqual(upgraded.items[0].profileIds, []);
  await f.assign(3, A);
  f.capture("v2");
  const rolled = await f.op("rollback", { id: "echo", expectedRevision: 4 });
  assert.deepEqual(rolled.items, original.items);
  await assert.rejects(f.op("rollback", { id: "echo", expectedRevision: 5 }), {
    code: "EXTENSION_ROLLBACK_UNAVAILABLE",
  });
  await f.assign(5, A);
  for (const id of ["v1", "v2"]) await assert.rejects(f.invoke(id), { code: "EXTENSION_REVOKED" });
  await f.install(6, manifest("2.0.0"));
  await f.op("remove", { id: "echo", expectedRevision: 7 });
  assert.deepEqual((await f.op("list", {})).items, []);
  assert.doesNotMatch(fs.readFileSync(f.service.file, "utf8"), /module\.exports/);
});

test("reject secret material, invalid arguments and unverified hosts before dispatch", async (t) => {
  const f = fixture(t);
  await assert.rejects(f.install(0, manifest("1.0.0", "module.exports = () => 'private-canary'")), {
    code: "EXTENSION_SECRET_FORBIDDEN",
  });
  await f.install(0);
  await assert.rejects(f.trial(1, { text: "private-canary" }), {
    code: "EXTENSION_SECRET_FORBIDDEN",
  });
  for (const input of [{}, { text: 1 }, { text: "ok", extra: true }])
    await assert.rejects(f.trial(1, input));
  f.host.verified = false;
  await assert.rejects(f.trial(1), { code: "EXTENSION_SANDBOX_UNAVAILABLE" });
  await assert.rejects(f.assign(1, A), { code: "EXTENSION_SANDBOX_UNAVAILABLE" });
  assert.equal(f.calls(), 0);
  f.host.verified = true;
  f.host.run = async () => ({ text: "private-canary" });
  await assert.rejects(f.trial(1), { code: "EXTENSION_SECRET_FORBIDDEN" });
  assert.deepEqual(fs.readdirSync(f.service.cache), []);
});

test("revoking a grant aborts active workers and discards late replies", async (t) => {
  const f = fixture(t);
  await f.install(0);
  await f.assign(1, A);
  f.capture("active");
  let signal;
  f.host.run = async (_, __, options) =>
    new Promise((resolve) => {
      signal = options.signal;
      signal.addEventListener("abort", () => resolve("late"));
    });
  const call = f.invoke("active");
  await f.assign(2);
  assert.equal(signal.aborted, true);
  await assert.rejects(call, { code: "EXTENSION_REVOKED" });
  assert.deepEqual(fs.readdirSync(f.service.cache), []);
});

test("corruption fails closed without blocking ordinary chat", async (t) => {
  const f = fixture(t);
  await f.install(0);
  await f.assign(1, A);
  f.capture("old");
  const file = f.service.file;
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("module.exports", "changed"));
  assert.doesNotThrow(() => f.capture("new"));
  assert.deepEqual(f.service.available(A, "old"), []);
  assert.deepEqual(f.service.available(A, "new"), []);
  await assert.rejects(f.op("list", {}), { code: "EXTENSION_STORE_UNAVAILABLE" });
  assert.equal(f.calls(), 0);
});

test("reserve the rollback frame at install and refuse an over-limit package atomically", async (t) => {
  const f = fixture(t);
  const large = (id) => ({ ...manifest("1.0.0", "module.exports=()=>1;" + " ".repeat(15500)), id });
  await f.install(0, large("echo"));
  await f.install(1, manifest("2.0.0"));
  await f.install(2, large("second"));
  const before = await f.install(3, large("third"));
  await assert.rejects(f.install(4, large("fourth")), { code: "EXTENSION_CAPACITY" });
  assert.deepEqual(await f.op("list", {}), before);
  const after = await f.op("rollback", { id: "echo", expectedRevision: 4 });
  assert.equal(after.items[0].manifest.version, "1.0.0");
  await f.assign(5, A, B);
  assert.equal(f.calls(), 0);
});

test("catalog views cannot mutate checked data and soft links cannot replace the registry", async (t) => {
  const f = fixture(t);
  await f.install(0);
  await f.assign(1, A);
  f.capture("a");
  const result = await f.op("list", {});
  result.items[0].manifest.tools[0].source = "changed";
  const tools = f.service.listTools("ext.echo", A, "a");
  tools[0].inputSchema.required.pop();
  assert.deepEqual((await f.op("list", {})).items[0].manifest, manifest());
  const target = path.join(f.root, "private.json");
  fs.renameSync(f.service.file, target);
  fs.symlinkSync(target, f.service.file);
  assert.deepEqual(f.service.available(A, "a"), []);
  await assert.rejects(f.invoke("a"), { code: "EXTENSION_STORE_UNAVAILABLE" });
  await assert.rejects(f.create().handle("nativeExtension.list", {}), {
    code: "EXTENSION_STORE_UNAVAILABLE",
  });
});

test("caller cancellation, host timeouts and invalid output fail without retaining inputs or output", async (t) => {
  const f = fixture(t);
  await f.install(0);
  await f.assign(1, A);
  f.capture("a");
  await assert.rejects(f.invoke("a", { signal: AbortSignal.abort() }), {
    code: "EXTENSION_CANCELED",
  });
  assert.equal(f.calls(), 0);
  f.host.run = async () => {
    throw Object.assign(new Error("worker timeout"), { code: "HOOK_TIMEOUT" });
  };
  await assert.rejects(f.trial(2), { code: "EXTENSION_TIMEOUT" });
  f.host.run = async () => "x".repeat(8193);
  await assert.rejects(f.trial(2), { code: "EXTENSION_EXECUTION_FAILED" });
  assert.deepEqual(fs.readdirSync(f.service.cache), []);
  assert.doesNotMatch(fs.readFileSync(f.service.file, "utf8"), /你好|worker timeout|x{128}/);
});

test("macOS process host executes the pinned source, with no workspace or ambient file access", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const f = fixture(t, true);
  assert.equal(await f.host.verify(), true, f.host.lastProbeError);
  const canary = path.join(f.root, "private");
  fs.writeFileSync(canary, "secret", { mode: 0o600 });
  const code =
    "module.exports = args => { try { return require('node:fs').readFileSync(" +
    JSON.stringify(canary) +
    ", 'utf8') } catch (error) { return { text: args.text, denied: ['EPERM','EACCES'].includes(error.code) } } }";
  await f.install(0, manifest("1.0.0", code));
  const expected = { text: args.text, denied: true };
  assert.deepEqual(await f.trial(1), { output: expected });
  await f.assign(1, A);
  f.capture("actual");
  assert.deepEqual(JSON.parse((await f.invoke("actual")).content[0].text), expected);
  const run = f.host.run.bind(f.host);
  f.host.run = (definition, event, options) => {
    fs.writeFileSync(options.sourceFile, "module.exports=()=>true");
    return run(definition, event, options);
  };
  await assert.rejects(f.trial(2), { code: "EXTENSION_EXECUTION_FAILED" });
  assert.deepEqual(fs.readdirSync(f.service.cache), []);
  assert.equal(f.host.children.size, 0);
});
