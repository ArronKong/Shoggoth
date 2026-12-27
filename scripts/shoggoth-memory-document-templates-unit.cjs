"use strict";

const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { createAgentService } = require("../app/agent-service/server");
const { resolveServicePaths } = require("../app/agent-service/paths");
const { DEFAULT_AGENT_PROFILE_ID: profileId } = require("../app/agent-service/product-store");
const { USER } = require("../app/agent-service/data/agent-document-templates.json");
const { EMPTY_DOCUMENTS, defaultsFor, memoryFactText } = require("../app/agent-service/shoggoth-memory/document-templates.cjs");
const { ProfileLedger } = require("../app/agent-service/shoggoth-memory/profile-ledger.cjs");

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sm-template-"));
  fs.chmodSync(root, 0o700);
  const paths = resolveServicePaths({ trustedRoot: root, stateRoot: path.join(root, "s"),
    profileRoot: path.join(root, "p"), cacheRoot: path.join(root, "c") });
  const file = kind => path.join(paths.agentsDir, profileId, "memory-workspace", kind + ".md");
  const read = kind => fs.readFileSync(file(kind), "utf8");
  let service;
  const close = async () => { if (service) await service.stop({ notify: false }); service = null; };
  t.after(async () => { await close(); fs.rmSync(root, { recursive: true, force: true }); });
  const start = async (locale, { legacy = false, shared = false, before } = {}) => {
    await close();
    service = createAgentService({ paths, systemLocale: locale, sharedUserProfile: shared, prewarmMcpAuth: false,
      builtinCliProfiles: false, memoryCoreConfig: { memory: { search: { provider: "none" } } },
      safeStorage: { isEncryptionAvailable: () => true, encryptString: s => Buffer.from(s), decryptString: b => b.toString() },
      runtimeManager: { async acquire() { assert.fail("startup must stay offline"); }, async stop() {}, async stopAll() {} } });
    const engine = service.memoryEngine;
    if (legacy) {
      // Produce the old signed seed and owner through the real transaction.
      const init = engine.initialization, files = init._files.bind(init);
      init._files = m => ({ ...files(m), ...EMPTY_DOCUMENTS });
      engine.store.upgradeDocumentTemplates = () => {};
    }
    before?.(engine);
    await service.start();
    return engine;
  };
  return { start, close, file, read };
}

const unexpectedFact = /Leave unknowns blank|preferred name or form|Keep durable facts|慢慢了解用户|用户偏好的称呼|用户在意什么/u;
test("mask only the form while preserving edited lines, ordinary lists and original line numbers", () => {
  for (const pattern of Object.values(USER)) {
    const list = [pattern[0], "", pattern[4], pattern[5], pattern[6], pattern[7]].join("\r\n");
    assert.equal(memoryFactText("USER.md", list), list);
    const lines = [...pattern];
    lines[4] += ": Dana";
    lines.splice(1, 0, "First inserted note");
    lines.splice(7, 0, "Second inserted note");
    lines.push(pattern[7]);
    const output = memoryFactText("USER.md", lines.join("\r\n")).split("\n");
    assert.equal(output.length, lines.length);
    assert.deepEqual(output.map(s => s.trim()), lines.map((s, i) => [1, 5, 7, lines.length - 1].includes(i) ? s : ""));
  }
  const memory = "# Memory\r\nInserted note\r\n" + defaultsFor("en")["MEMORY.md"].split("\n")[2] + "\r\n";
  assert.equal(memoryFactText("MEMORY.md", memory).trim(), "Inserted note");
});
for (const locale of ["zh-CN", "en"]) test("fresh " + locale + " instructions are visible but never indexed as facts", async t => {
  const f = fixture(t), engine = await f.start(locale);
  const user = USER[locale].join("\n");
  assert.equal(f.read("USER"), user);
  assert.equal(f.read("MEMORY"), defaultsFor("en")["MEMORY.md"]);
  assert.deepEqual(engine.store.list(profileId), []);
  const bootstrap = engine.bootstrap({ profileId, mainSession: true, maxSensitivity: "private" });
  assert.equal(bootstrap.user[0].text, user);
  assert.deepEqual(bootstrap.user[0].items, []);
  assert.deepEqual(bootstrap.memory[0].items, []);
  const index = engine.host(profileId).searchIndex;
  await index.sync({ force: true });
  const rows = () => index.db.prepare("SELECT text FROM memory_index_chunks WHERE path IN ('USER.md','MEMORY.md')").all();
  assert.deepEqual(rows(), []);
  const replacement = locale === "zh-CN" ? ["- 姓名", "- 姓名：莉莉"] : ["- Name", "- Name: Lily"];
  const modified = user.replace(...replacement).replace("\n", "\n\n").replaceAll("\n", "\r\n");
  await engine.writeDocument({ profileId, kind: "USER", content: modified,
    expectedRevision: engine.readCanonical(profileId, "USER").revision });
  const visible = engine.store.list(profileId, { status: "active" });
  assert.equal(visible.length, 1);
  assert.match(visible[0].content, /莉莉|Lily/u);
  assert.doesNotMatch(visible[0].content, unexpectedFact);
  const saved = await engine.propose({ profileId, scope: "agent", type: "semantic", classification: "explicit",
    content: "Telescope calibration requires violet light.", sourceRefs: ["user-edit:fixture"] });
  await index.sync({ force: true });
  assert.match(JSON.stringify(rows()), /violet light/u);
  assert.doesNotMatch(JSON.stringify(rows()), unexpectedFact);
  const search = await engine.searchMemory({ profileId, query: "telescope calibration violet", minScore: 0,
    maxSensitivity: "private", record: false });
  assert.ok(search.items.some(item => item.id === saved.id));
  await engine.delete({ profileId, id: saved.id, reason: "forgotten", operationId: "forget-test" });
  assert.doesNotMatch(f.read("MEMORY"), /violet light/u);
  const bytes = f.read("MEMORY");
  await f.start(locale === "en" ? "zh-CN" : "en");
  assert.equal(f.read("USER"), modified);
  assert.equal(f.read("MEMORY"), bytes);
});

test("recover a legacy staging directory, upgrade once, then honor an intentional reset", async t => {
  const f = fixture(t);
  await assert.rejects(f.start("zh-CN", { legacy: true, before(engine) {
    engine.initialization.fault = phase => { if (phase === "after-staged") throw new Error("interrupt seed"); };
  } }), /interrupt seed/u);
  const upgraded = await f.start("en");
  assert.equal(f.read("USER"), USER["zh-CN"].join("\n"));
  assert.equal(f.read("MEMORY"), defaultsFor("en")["MEMORY.md"]);
  assert.deepEqual(upgraded.store.list(profileId), []);
  await f.close();
  fs.writeFileSync(f.file("USER"), "# User\n\n");
  fs.writeFileSync(f.file("MEMORY"), "# Memory\n\n");
  await f.start("en", { before(engine) {
    engine.store.writeDocument = () => assert.fail("completed migrations must not write");
    engine.getDocumentLocale = () => assert.fail("completed migrations must not select a new language");
  } });
  assert.equal(f.read("USER"), "# User\n\n");
  assert.equal(f.read("MEMORY"), "# Memory\n\n");
});

test("upgrading only untouched documents preserves exact custom bytes and owner evidence", async t => {
  const f = fixture(t), owner = (await f.start("en", { legacy: true })).initialization.assertOwned(profileId);
  await f.close();
  const custom = "# User\n\n- I prefer mint tea.  \n";
  fs.writeFileSync(f.file("USER"), custom);
  const engine = await f.start("zh-CN");
  assert.deepEqual(engine.initialization.assertOwned(profileId), owner);
  assert.equal(f.read("USER"), custom);
  assert.equal(f.read("MEMORY"), defaultsFor("en")["MEMORY.md"]);
  assert.equal(engine.store.list(profileId, { status: "active" }).length, 1);
});

test("an interrupted upgrade preserves a later edit and finishes only remaining stock documents", async t => {
  const f = fixture(t);
  await f.start("zh-CN", { legacy: true });
  await assert.rejects(f.start("en", { before(engine) {
    const write = engine.store.writeDocument.bind(engine.store);
    engine.store.writeDocument = async (...args) => {
      await write(...args);
      throw new Error("interrupt template rollout");
    };
  } }), /interrupt template rollout/u);
  await f.close();
  assert.equal(f.read("USER"), USER["zh-CN"].join("\n"));
  assert.equal(f.read("MEMORY"), "# Memory\n\n");
  fs.writeFileSync(f.file("USER"), "my edits");
  await f.start("en");
  assert.equal(f.read("USER"), "my edits");
  assert.equal(f.read("MEMORY"), defaultsFor("en")["MEMORY.md"]);
});

test("shared user template keeps its language over saves and reopens without generating facts", async t => {
  const f = fixture(t), engine = await f.start("zh-CN", { shared: true });
  const user = USER["zh-CN"].join("\n");
  const before = engine.readCanonical(profileId, "USER");
  assert.equal(before.content, user);
  assert.equal(engine.cognition.records.length, 0);
  const edited = user.replace("- 备注", "- 备注：周末我习惯在家看书。").replace("\n", "\n\n").replaceAll("\n", "\r\n");
  await engine.writeDocument({ profileId, kind: "USER", content: edited, expectedRevision: before.revision });
  assert.equal(engine.cognition.records.length, 1);
  const saved = engine.readCanonical(profileId, "USER").content;
  assert.ok(saved.startsWith(user + "\n"));
  const next = await f.start("en");
  assert.equal(next.readCanonical(profileId, "USER").content, saved);
  assert.equal(next.cognition.records.length, 1);
  assert.match(next.cognition.records[0].content, /周末我习惯在家看书/u);
  assert.doesNotMatch(next.cognition.records[0].content, unexpectedFact);
});

async function legacySharedUser(f) {
  const engine = await f.start("zh-CN", { shared: true, legacy: true });
  const ledger = engine.cognition;
  ledger.commit([], { actor: "host", reason: "fixture", templateLocale: null });
  ledger.db.exec("UPDATE profile_owner SET metadata=json_remove(metadata,'$.templateLocale')");
  await f.close();
  return ledger.file;
}

test("old empty shared user ledger upgrades exactly once and leaves local placeholders alone", async t => {
  const f = fixture(t);
  await legacySharedUser(f);
  const upgraded = await f.start("en");
  assert.equal(upgraded.readCanonical(profileId, "USER").content, USER["zh-CN"].join("\n"));
  assert.equal(f.read("USER"), "# User\n\n");
  await upgraded.writeDocument({ profileId, kind: "USER", content: "# User\n\n",
    expectedRevision: upgraded.readCanonical(profileId, "USER").revision });
  const next = await f.start("zh-CN");
  assert.equal(next.readCanonical(profileId, "USER").content, "# User\n\n");
  assert.deepEqual(next.cognition.records, []);
});

function interruptReplacement(target, content, renamed) {
  fs.writeFileSync(target + ".tmp", content, { mode: 0o600 });
  fs.linkSync(target, target + ".backup-12345-0123456789abcdef");
  if (renamed) fs.renameSync(target + ".tmp", target);
  throw new Error("interrupted replacement");
}

for (const [phase, renamed] of [["before rename", false], ["after rename", true], ["foreign backup", true], ["external edit", false]]) {
  test("first profile conversion retires USER.md safely: " + phase, async t => {
    const f = fixture(t), target = f.file("USER"), backup = target + ".backup-12345-0123456789abcdef";
    const fact = "我喜欢浅色背景。";
    const old = await f.start("zh-CN");
    await old.propose({ profileId, scope: "user", content: fact, classification: "explicit", sourceRefs: ["user-edit:test"] });
    const original = f.read("USER");
    const save = ProfileLedger.prototype.backup;
    const fault = t.mock.method(ProfileLedger.prototype, "backup", function(id, body) {
      save.call(this, id, body);
      // The second backup check runs after the shared document is durable.
      if (this.fenced && id === profileId) interruptReplacement(target, "# User\n\n", renamed);
    });
    await assert.rejects(f.start("en", { shared: true }), /interrupted replacement/u);
    fault.mock.restore();
    await f.close();
    assert.equal(fs.readFileSync(backup, "utf8"), original);
    if (phase === "foreign backup" || phase === "external edit") {
      const edited = renamed ? backup : target;
      fs.writeFileSync(edited, "independent edit");
      await assert.rejects(f.start("en", { shared: true }), { code: "MEMORY_REVISION_CONFLICT" });
      assert.equal(fs.readFileSync(edited, "utf8"), "independent edit");
      return;
    }
    const engine = await f.start("en", { shared: true });
    assert.equal(fs.existsSync(backup), false);
    assert.equal(fs.existsSync(target + ".tmp"), false);
    assert.equal(f.read("USER"), "# User\n\n");
    assert.equal(engine.cognition.owner().pending, null);
    assert.equal(engine.cognition.revision, 1);
    assert.deepEqual(engine.cognition.records.map(r => r.content), [fact]);
    assert.equal(engine.cognition.summary().pending, 1);
  });
}

test("first profile conversion preserves a USER.md edit between validation and replacement", async t => {
  const f = fixture(t), target = f.file("USER");
  await f.start("en");
  fs.writeFileSync(target, "# User\n\nI prefer drawings.\n");
  const open = fs.openSync, edit = "# User\n\nI prefer short notes instead.\n";
  const fault = t.mock.method(fs, "openSync", function(file, ...args) {
    if (file === target + ".tmp") fs.writeFileSync(target, edit);
    return open.call(this, file, ...args);
  });
  await assert.rejects(f.start("en", { shared: true }), { code: "PRIVATE_FILE_COMPARE_FAILED" });
  fault.mock.restore();
  assert.equal(f.read("USER"), edit);
  await assert.rejects(f.start("en", { shared: true }), { code: "MEMORY_REVISION_CONFLICT" });
  assert.equal(f.read("USER"), edit);
});

for (const [kind, renamed, foreign] of [["USER", false], ["MEMORY", true], ["USER", true, true]]) {
  test("recover pending " + kind + " " + (renamed ? "after" : "before") + " rename" + (foreign ? " with unrelated backup" : ""), async t => {
    const f = fixture(t), target = f.file(kind);
    await f.start("zh-CN", { legacy: true });
    await assert.rejects(f.start("en", { before(engine) {
      const write = engine.store.writeDocument.bind(engine.store);
      engine.store.writeDocument = async (...args) => {
        if (args[1] !== kind + ".md") return write(...args);
        interruptReplacement(target, args[2], renamed);
      };
    } }), /interrupted replacement/u);
    await f.close();
    const backup = target + ".backup-12345-0123456789abcdef";
    if (foreign) {
      fs.writeFileSync(backup, "unrelated text");
      await assert.rejects(f.start("en"), { code: "MEMORY_RECOVERY_CONFLICT" });
      assert.equal(fs.readFileSync(backup, "utf8"), "unrelated text");
      assert.equal(f.read(kind), defaultsFor("zh-CN")[kind + ".md"]);
      return;
    }
    await f.start("en");
    assert.equal(fs.existsSync(backup), false);
    assert.equal(fs.existsSync(target + ".tmp"), false);
    assert.equal(fs.lstatSync(target).nlink, 1);
    assert.equal(f.read("USER"), defaultsFor("zh-CN")["USER.md"]);
    assert.equal(f.read("MEMORY"), defaultsFor("en")["MEMORY.md"]);
  });
}

test("pending shared upgrade recovers only its exact post-rename backup", async t => {
  const f = fixture(t), target = await legacySharedUser(f);
  const finish = ProfileLedger.prototype.finish;
  const interrupted = t.mock.method(ProfileLedger.prototype, "finish", function(plan) {
    if (plan.reason === "document-template") interruptReplacement(this.file, plan.body, true);
    return finish.call(this, plan);
  });
  await assert.rejects(f.start("en"), /interrupted replacement/u);
  interrupted.mock.restore();
  const engine = await f.start("en");
  assert.equal(engine.readCanonical(profileId, "USER").content, USER["zh-CN"].join("\n"));
  assert.equal(fs.existsSync(target + ".backup-12345-0123456789abcdef"), false);
  assert.equal(engine.cognition.owner().pending, null);
});

test("shared upgrade preserves an edit made after the last digest check", async t => {
  const f = fixture(t), target = await legacySharedUser(f);
  const open = fs.openSync, changed = "# User\n\n- Preserve this new note.\n";
  let edited = false;
  t.mock.method(fs, "openSync", function(file, ...args) {
    if (file === target + ".tmp" && !edited) {
      edited = true;
      fs.writeFileSync(target, changed);
    }
    return open.call(this, file, ...args);
  });
  await assert.rejects(f.start("en"), { code: "PRIVATE_FILE_COMPARE_FAILED" });
  assert.equal(edited, true);
  assert.equal(fs.readFileSync(target, "utf8"), changed);
  const engine = await f.start("en");
  assert.equal(engine.cognition.owner().pending, null);
  assert.equal(engine.cognition.records.length, 1);
  assert.equal(engine.cognition.records[0].content, "Preserve this new note.");
  assert.doesNotMatch(engine.readCanonical(profileId, "USER").content, unexpectedFact);
});
