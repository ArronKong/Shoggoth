"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { test } = require("node:test");
const { ConditionWatchStore, WATCH_DB } = require("../app/agent-service/condition-watch-store");
const { digest, normalizeDefinition } = require("../app/agent-service/condition-watch-protocol");

const repo = path.resolve(__dirname, "..");
const now = Date.UTC(2026, 11, 12, 10);
const sourceTarget = {
  kind: "chat",
  profileId: "fixture-profile",
  sessionKey: "fixture-chat",
  sessionId: "fixture-session",
  messageId: "fixture-message",
};
const count = 24;
const historyPerWatch = 1000;

// Pin the pre-follow-up code by default, or an explicit previous v6 revision.
function committedStore(root, head = "ea9608e22ca63a0db3fd7edf4a210fd1439f010b") {
  const loaded = new Set();
  const codeRoot = path.join(root, "baseline");
  function materialize(file) {
    if (loaded.has(file)) return;
    loaded.add(file);
    const buffer = execFileSync("git", ["show", `${head}:${file}`], { cwd: repo });
    const output = path.join(codeRoot, file);
    fs.mkdirSync(path.dirname(output), { recursive: true, mode: 0o700 });
    fs.writeFileSync(output, buffer, { mode: 0o600 });
    for (const [, dependency] of buffer
      .toString("utf8")
      .matchAll(/require\(["'](\.[^"']+)["']\)/g)) {
      const filename = path.posix.normalize(path.posix.join(path.posix.dirname(file), dependency));
      materialize(path.posix.extname(filename) ? filename : filename + ".js");
    }
  }
  const entry = "app/agent-service/condition-watch-store.js";
  materialize(entry);
  fs.symlinkSync(path.join(repo, "node_modules"), path.join(codeRoot, "node_modules"), "dir");
  return { head, ...require(path.join(codeRoot, entry)) };
}

test("D1/D2/D8 previous v6 rejects new authority without modifying the original and can open a paused export", async (t) => {
  const { exportCompatibleWatches } = require("../app/agent-service/follow-up-compatibility");
  const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/follow-up-cross-compat-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { ConditionWatchStore: Previous } = committedStore(
    root,
    "01bb82489b005b5053e379884de40d8f5db89723",
  );
  const group = {
    kind: "group",
    ownerScope: "one",
    groupId: "group",
    memberId: "member",
    profileId: "profile",
    messageId: "confirmation",
    sourceMessageIds: ["request"],
  };
  for (const feature of ["branch", "comparison", "group-plan", "group-price"]) {
    const source = path.join(root, feature),
      destination = source + "-paused";
    const branch = feature === "branch" || feature === "group-plan";
    const previous = storeFor(Previous, source, root).open();
    let watches;
    try {
      assert.equal(version(previous), 6);
      watches = seedOldStore(previous, false);
    } finally {
      previous.close();
    }
    const current = storeFor(ConditionWatchStore, source, root).open();
    const id = (branch ? "follow-" : "watch-") + digest("new-feature");
    try {
      if (branch) {
        const inGroup = feature === "group-plan";
        const bound = (i) => ({
          watchId: watches[i].id,
          epoch: 1,
          name: watches[i].definition.name,
          ...(inGroup && { proof: digest(i) }),
        });
        current.followUps.create(
          {
            id,
            target: inGroup ? group : sourceTarget,
            state: "waiting",
            nextDueAt: now + 60_000,
            definition: { source: { kind: "sequence" } },
            followUp: {
              kind: "sequence",
              name: "branch",
              deadlineAt: now + 60_000,
              timeZone: "UTC",
              maxWakes: 5,
            },
            sequence: {
              fromAt: now,
              afterEventSeq: 0,
              reportDue: false,
              wakes: 0,
              edits: [],
              ...(inGroup && { proof: digest(group) }),
              steps: [
                {
                  kind: "event",
                  ...bound(0),
                  completedAt: null,
                  orWatch: bound(1),
                  orNext: bound(2),
                },
                { kind: "event", ...bound(3), completedAt: null },
              ],
            },
          },
          "test-branch",
        );
      } else if (feature === "group-price") {
        current.create(id, normalizeDefinition(require("./fixtures/follow-up-watch.cjs").rule), {
          ...group,
          groupProof: digest(group),
        });
      } else {
        current.create(
          id,
          normalizeDefinition({
            name: "PR",
            source: {
              kind: "github_pr",
              owner: "foo",
              repo: "bar",
              number: 1,
              requiredChecks: ["build"],
              comparePath: "docs/spec.md",
            },
            predicate: { op: "review_ready" },
          }),
          sourceTarget,
        );
      }
    } finally {
      current.close();
    }
    const before = fingerprint(source);
    assert.throws(
      () => storeFor(Previous, source, root).open(),
      (error) => ["WATCH_UNAVAILABLE", "WATCH_INVALID"].includes(error.code),
    );
    assert.equal(fingerprint(source), before);
    assert.deepEqual(await exportCompatibleWatches({ source, destination, trustedRoot: root }), {
      kept: count,
      excluded: Number(!branch),
      followUps: Number(branch),
    });
    assert.equal(fingerprint(source), before);
    const copy = storeFor(Previous, destination, root).open();
    try {
      assert.equal(rows(copy, "watches"), count);
      assert.equal(rows(copy, "follow_ups"), 0);
      for (const watch of watches) assert.equal(copy.get(watch.id).state, "paused");
    } finally {
      copy.close();
    }
    const restored = storeFor(ConditionWatchStore, source, root).open();
    try {
      assert.equal((branch ? restored.followUps : restored).get(id).id, id);
    } finally {
      restored.close();
    }
  }
});

function storeFor(Constructor, stateDir, root) {
  return new Constructor({ paths: { stateDir, trustedRoot: root }, now: () => now });
}

function seedOldStore(store, withHistory = true) {
  const watches = [];
  for (let index = 0; index < count; index++) {
    const url = `https://compat.example.test/item/${index}`;
    const definition = normalizeDefinition({
      name: "Legacy watch " + index,
      source: { kind: "public_json", url, path: ["available"] },
      predicate: { op: "equals", value: true },
      intervalMs: 60_000,
    });
    const id = "watch-" + digest(url);
    const row = store.operation("fixture-op-" + index, id, definition, () =>
      store.create(id, definition, sourceTarget),
    );
    watches.push({ id, definition });
    if (index === 0) {
      const tested = store.saveTest(id, row.revision, row.epoch, {
        ok: true,
        expiresAt: now + 60_000,
        version: row.version,
        epoch: row.epoch,
        binding: { url },
      });
      assert.equal(store.setEnabled(tested, true).state, "enabled");
    }
  }
  if (!withHistory) return watches;
  store.db.exec(`
    WITH RECURSIVE slots(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM slots WHERE n < ${historyPerWatch})
    INSERT INTO checks(id,watch_id,epoch,slot_at,created_at,state,data)
    SELECT watches.id || ':' || slots.n, watches.id, 1, ${now} - slots.n, ${now} - slots.n, 'silent',
      json_object('id',watches.id || ':' || slots.n,'watchId',watches.id,'outcome','silent','createdAt',${now} - slots.n)
    FROM watches CROSS JOIN slots
  `);
  const watchId = watches[0].id;
  const pending = { id: "fixture-pending-hit", watchId, state: "pending", nextAt: now };
  store.db
    .prepare("INSERT INTO events(id,watch_id,created_at,state,next_at,data) VALUES(?,?,?,?,?,?)")
    .run(pending.id, watchId, now, pending.state, pending.nextAt, JSON.stringify(pending));
  store.db
    .prepare("INSERT INTO composio_receipts VALUES(?,?,?)")
    .run(watchId, "fixture-event-key", now);
  store.db
    .prepare("INSERT INTO review_attempts VALUES(?,?,?,?,?,?)")
    .run("fixture-review", watchId, sourceTarget.profileId, now, 10, 5);
  store.db
    .prepare("INSERT INTO watch_setups VALUES(?,?,?,?)")
    .run("fixture-preview", "fixture-destination", now, JSON.stringify({ state: "pending" }));
  return watches;
}

function fingerprint(stateDir) {
  return createHash("sha256")
    .update(fs.readFileSync(path.join(stateDir, WATCH_DB)))
    .digest("hex");
}

function version(store) {
  return store.db.prepare("PRAGMA user_version").get().user_version;
}

function rows(store, table) {
  return store.db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count;
}

test("committed v5 source rejects the original v6, opens a paused compatible copy, and the original reopens as v6", async (t) => {
  const { exportCompatibleWatches } = require("../app/agent-service/follow-up-compatibility");
  const root = fs.realpathSync(fs.mkdtempSync("/private/tmp/follow-up-compat-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const { ConditionWatchStore: OldStore, head } = committedStore(root);
  const source = path.join(root, "original"),
    destination = path.join(root, "rollback-copy");
  const legacy = storeFor(OldStore, source, root).open();
  let watches;
  try {
    assert.equal(version(legacy), 5);
    watches = seedOldStore(legacy);
    assert.equal(rows(legacy, "checks"), count * historyPerWatch);
  } finally {
    legacy.close();
  }

  const started = performance.now();
  const current = storeFor(ConditionWatchStore, source, root).open();
  const migrationMs = performance.now() - started;
  const followId = "follow-" + digest("fixture follow-up");
  const excludedId = "watch-" + digest("fixture investigation");
  const definition = normalizeDefinition({
    name: "New workspace follow-up",
    source: { kind: "workspace_file", mode: "diagnose", path: "build.log" },
    predicate: { op: "stable_version" },
  });
  try {
    assert.equal(version(current), 6);
    assert.equal(rows(current, "checks"), count * historyPerWatch);
    assert.deepEqual(current.get(watches[0].id).definition, watches[0].definition);
    current.create(excludedId, definition, sourceTarget);
    const initial = current.followUps.create(
      {
        id: followId,
        target: sourceTarget,
        state: "waiting",
        nextDueAt: now + 60_000,
        definition: { source: { kind: "composio_trigger" } },
        followUp: { name: "Fixture mail", deadlineAt: now + 60_000 },
        binding: { scope: digest("mailbox"), triggerId: "fixture-trigger" },
        source: { messageId: "abc" },
      },
      "fixture-follow-up",
    );
    const actionId = "fixture-send-action";
    const awaiting = current.followUps.patch(initial, {
      state: "awaiting_user",
      draft: {
        version: 1,
        sealed: "fixture-sealed",
        digest: digest("fixture-body"),
        updatedAt: now,
      },
      action: { id: actionId, state: "preview" },
    });
    const submitting = current.followUps.patch(
      awaiting,
      { state: "executing", action: { id: actionId, state: "submitting" } },
      "fixture-approval",
    );
    current.followUps.patch(submitting, {
      state: "needs_attention",
      reason: "SEND_UNCERTAIN",
      nextDueAt: null,
      action: { id: actionId, state: "uncertain", proof: "fixture-proof" },
    });
    await assert.rejects(exportCompatibleWatches({ source, destination, trustedRoot: root }), {
      code: "WRITER_LEASE_HELD",
    });
    assert.equal(fs.existsSync(destination), false);
  } finally {
    current.close();
  }
  t.diagnostic(
    JSON.stringify({
      baseline: head.slice(0, 12),
      historicalChecks: count * historyPerWatch,
      ordinaryWatches: count,
      migrationMs: Math.round(migrationMs * 100) / 100,
    }),
  );

  const originalHash = fingerprint(source);
  assert.throws(() => storeFor(OldStore, source, root).open(), { code: "WATCH_UNAVAILABLE" });
  assert.equal(fingerprint(source), originalHash);
  assert.equal(fs.existsSync(destination), false);
  const exported = await exportCompatibleWatches({ source, destination, trustedRoot: root });
  assert.deepEqual(exported, { kept: count, excluded: 1, followUps: 1 });
  assert.equal(fingerprint(source), originalHash);
  const copyHash = fingerprint(destination);
  await assert.rejects(exportCompatibleWatches({ source, destination, trustedRoot: root }), {
    code: "WATCH_INVALID",
  });
  assert.equal(fingerprint(destination), copyHash);

  const copy = storeFor(OldStore, destination, root).open();
  try {
    assert.equal(version(copy), 5);
    assert.equal(rows(copy, "watches"), count);
    assert.equal(copy.get(excludedId), null);
    for (const { id, definition: legacyDefinition } of watches) {
      const saved = copy.get(id);
      assert.deepEqual(saved.definition, legacyDefinition);
      assert.equal(saved.state, "paused");
      assert.equal(saved.nextDueAt, null);
    }
    for (const table of [
      "checks",
      "events",
      "operations",
      "watch_setups",
      "composio_receipts",
      "review_attempts",
    ])
      assert.equal(rows(copy, table), 0, table);
    assert.equal(
      copy.db
        .prepare("SELECT count(*) AS count FROM sqlite_schema WHERE name LIKE 'follow_up%'")
        .get().count,
      0,
    );
  } finally {
    copy.close();
  }

  const restored = storeFor(ConditionWatchStore, source, root).open();
  try {
    assert.equal(version(restored), 6);
    assert.equal(rows(restored, "checks"), count * historyPerWatch);
    assert.equal(rows(restored, "operations"), count);
    for (const table of ["events", "watch_setups", "composio_receipts", "review_attempts"])
      assert.equal(rows(restored, table), 1, table);
    assert.equal(restored.get(watches[0].id).state, "enabled");
    assert.equal(restored.get(excludedId).definition.source.kind, "workspace_file");
    const uncertain = restored.followUps.get(followId);
    assert.equal(uncertain.reason, "SEND_UNCERTAIN");
    assert.equal(uncertain.action.state, "uncertain");
  } finally {
    restored.close();
  }
});
