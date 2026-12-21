"use strict";
const assert = require("node:assert/strict"),
  test = require("node:test");
const fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const { fixture, A } = require("./fixtures/memory-repair-fixture.cjs");
const { createAgentService } = require("../app/agent-service/server");
const classify = require("../app/agent-service/shoggoth-memory/profile-classification.cjs");
const { UserCognition } = require("../app/agent-service/shoggoth-memory/user-cognition.cjs");
const startMs = Date.parse("2026-12-01T08:00:00Z");
const fact = "做产品插图时，我喜欢浅色背景。";
const save = (m, profileId, content) =>
  m.propose({
    profileId,
    classification: "explicit",
    content,
    scope: "user",
    sourceRefs: ["user-edit:" + crypto.randomUUID()],
  });
async function legacy(t) {
  let next;
  const stop = async () => {
    if (next) {
      await next.stop({ notify: false });
      next = null;
    }
  };
  t.after(stop);
  const f = await fixture(t, { startMs }),
    { B, owner, service } = f;
  const paths = owner.paths;
  await save(owner, A, fact);
  await save(owner, B, fact);
  await save(owner, B, "只告诉你，我喜欢蓝色。");
  await save(owner, A, "内部周会固定上午。");
  await save(owner, B, "内部周会固定下午。");
  const removed = await save(owner, A, "我喜欢午夜跑步。");
  await owner.delete({ profileId: A, id: removed.id });
  const files = [A, B].map((id) => path.join(owner.store.workspace(id), "USER.md"));
  const original = files.map((file) => fs.readFileSync(file, "utf8"));
  await service.stop({ notify: false });
  const boot = async (version, optedIn = false) => {
    await stop();
    next = createAgentService({
      paths,
      version,
      prewarmMcpAuth: false,
      sharedUserProfile: optedIn,
      memorySharingFeatureReady: true,
      memoryCoreConfig: { memory: { search: { provider: "none" } } },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (text) => Buffer.from(text),
        decryptString: (bytes) => bytes.toString(),
      },
      runtimeManager: {
        async acquire() {
          assert.fail("no startup inference");
        },
        async stop() {},
        // The stub owns teardown too, including the separate catalog process.
        async stopAll() {
          await next.runtimePool.stopAll();
        },
      },
    });
    await next.start();
    return next.memoryEngine;
  };
  return { boot, stop, files, original, B, paths };
}
test("same old data on restart, app replacement and version jump, missing index, receipts and rollback of an old file", async (t) => {
  const reports = [];
  for (const [from, to] of [
    ["1.3.0", "1.4.0"],
    ["1.3.0-manual", "1.4.0"],
    ["1.0.0", "1.4.0"],
  ]) {
    const { boot, stop, files, B } = await legacy(t);
    const previous = await boot(from);
    assert.equal(previous.cognition, null);
    const m = await boot(to, true),
      c = m.cognition;
    assert.equal(c.summary().active, 3);
    assert.equal(c.summary().conflicts, 2);
    assert.equal(c.summary().pending, 3);
    assert.equal(c.migration.duplicates, 1);
    assert.equal(c.summary().excluded, 1);
    for (const file of files) assert.equal(fs.readFileSync(file, "utf8"), "# User\n\n");
    const rows = c.records
      .map((r) => [r.content, r.time.recorded, r.origins.length, r.conflicts.length])
      .sort();
    reports.push([rows, c.summary()]);
    const old = c.records.find((r) => r.content === fact);
    const backup = c.text;
    assert.equal(old.origins.length, 2);
    assert.doesNotMatch(backup, /午夜|只告诉你/);
    m.reviewBudget = () => 64000;
    const job = classify.prepare(m, A, "scheduled", true);
    job.complete([{ ref: "h1", facets: [{ facet: "04", span: [0, fact.length] }] }]);
    assert.equal(c.summary().pending, 2);
    c.db.exec("DROP TABLE profile_facet_index");
    const again = await boot(to);
    assert.equal(again.cognition.user, c.user);
    assert.equal(again.cognition.revision, c.revision);
    assert.equal(again.cognition.summary().pending, 2);
    assert.equal(
      again.cognition.db.prepare("SELECT count(*) n FROM profile_facet_index").get().n,
      1,
    );
    const action = (actor, params) =>
      again.cognition.manage({
        actor: { backendId: "shoggoth", agentId: actor },
        profileId: actor,
        expectedRevision: again.cognition.revision,
        operationId: crypto.randomUUID(),
        ...params,
      });
    const edited = action(B, {
      action: "update",
      id: old.id,
      content: "做产品插图时，我喜欢深色背景。",
    });
    const changed = edited.items.find((r) => r.entryId === old.entryId);
    action(A, { action: "delete", id: changed.id });
    const committed = again.cognition.revision;
    await stop();
    fs.writeFileSync(c.file, backup);
    const restored = await boot(from);
    assert.equal(restored.cognition.revision, committed);
    assert.equal(restored.cognition.summary().active, 2);
    assert.equal(restored.cognition.metrics.recoveredFiles, 1);
    assert.doesNotMatch(restored.cognition.text, /插图|午夜/);
    assert.match(restored.cognition.text, /内部周会/);
    assert.equal(
      restored.cognition.db.prepare("SELECT count(*) n FROM profile_facet_index").get().n,
      0,
    );
    assert.equal(
      restored.cognition.db.prepare("SELECT count(*) n FROM profile_receipts").get().n,
      committed,
    );
    await stop();
  }
  assert.deepEqual(reports[1], reports[0]);
  assert.deepEqual(reports[2], reports[0]);
});
test("crash after intent, file replacement, transaction and before publication rolls forward exactly once", async (t) => {
  const { boot, B } = await legacy(t);
  let m = await boot("1.4.0", true);
  for (const point of ["finish", "syncIndex", "checkpoint", "load"]) {
    const c = m.cognition,
      revision = c.revision;
    const content = "我喜欢" + point + "图案的风筝。";
    c[point] = () => {
      throw Error("power loss at " + point);
    };
    await assert.rejects(save(m, B, content), /power loss/);
    assert.throws(() => c.document());
    m = await boot("1.4.0");
    assert.equal(m.cognition.user, c.user);
    assert.equal(m.cognition.revision, revision + 1, point);
    assert.equal(m.cognition.owner().pending, null);
    assert.equal(m.cognition.records.filter((r) => r.content === content).length, 1);
    assert.equal(
      m.cognition.db.prepare("SELECT count(*) n FROM profile_receipts").get().n,
      revision + 1,
    );
  }
});
test("preflight backup failure leaves originals unchanged, roll back of metadata or unsupported formats never opens an empty profile", async (t) => {
  const { boot, stop, files, original } = await legacy(t);
  const originalBackup = UserCognition.prototype.backup;
  try {
    UserCognition.prototype.backup = () => {
      throw Object.assign(Error("backup denied"), { code: "EACCES" });
    };
    await assert.rejects(boot("1.4.0", true));
  } finally {
    UserCognition.prototype.backup = originalBackup;
  }
  assert.deepEqual(
    files.map((file) => fs.readFileSync(file, "utf8")),
    original,
  );
  const m = await boot("1.4.0", true),
    c = m.cognition;
  c.db.exec("UPDATE profile_owner SET format=9000");
  await stop();
  const before = fs.readFileSync(c.file, "utf8");
  await assert.rejects(boot("1.4.0"));
  assert.equal(fs.readFileSync(c.file, "utf8"), before);
});
test("an unavailable derived index never rolls back withdrawals, recovery revalidates the current version", async (t) => {
  const f = await fixture(t, { startMs, sharedUserProfile: true });
  const m = f.owner,
    c = m.cognition;
  const first = await f.saveUser(fact);
  const original = c.rebuild;
  c.rebuild = () => {
    throw Error("unavailable derived index");
  };
  await m.delete({ profileId: f.B, id: first.id });
  assert.equal(c.summary().indexLag, 1);
  assert.equal(c.summary().pending, 0);
  assert.doesNotMatch(c.text, /插图/);
  assert.equal(c.choose({ profileId: A, query: "做产品插图", mainSession: true }).length, 0);
  m.reviewBudget = () => 64000;
  assert.equal(classify.prepare(m, A, "scheduled", true).complete, undefined);
  c.rebuild = original;
  assert.equal(classify.prepare(m, A, "scheduled", true).complete, undefined);
  assert.equal(c.indexLag, false);
  assert.equal(c.db.prepare("SELECT count(*) n FROM profile_queue").get().n, 0);
});
