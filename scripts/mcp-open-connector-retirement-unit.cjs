#!/usr/bin/env node
"use strict";
const test = require("node:test"),
  assert = require("node:assert/strict"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto"),
  os = require("node:os");
const { resolveServicePaths } = require("../app/agent-service/paths");
const {
  markOpenConnectorRetired,
  assertRetiredOpenConnectorStopped,
} = require("../app/agent-service/open-connector-retirement");
const {
  createAuthorityBackup,
  verifyAuthorityBackup,
  restoreAuthorityBackup,
} = require("../app/agent-service/authority-backup");
const digest = (b) => crypto.createHash("sha256").update(b).digest("hex");
function setup(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "shoggoth-oc-retirement-"));
  fs.chmodSync(root, 0o700);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const paths = resolveServicePaths({
    trustedRoot: root,
    stateRoot: path.join(root, "state"),
    cacheRoot: path.join(root, "cache"),
    profileRoot: path.join(root, "profiles"),
  });
  fs.mkdirSync(paths.connectorsDir, { recursive: true, mode: 0o700 });
  return { root, paths };
}
function write(target, bytes) {
  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
  fs.writeFileSync(target, bytes, { mode: 0o600 });
}
test("retirement hashes opaque former data without parsing or changing bytes and is byte-idempotent", (t) => {
  const { paths } = setup(t),
    contents = {
      "access-v1.json": Buffer.from("not JSON: old account data"),
      "runtime/connect.sqlite": Buffer.from([0, 255, 12, 9]),
      "external-selection-v1.sqlite": Buffer.from("not SQLite"),
      "runtime-version.json": Buffer.from("opaque version"),
      "runtime/deep/file": Buffer.from("opaque nested state"),
    };
  for (const [name, bytes] of Object.entries(contents))
    write(path.join(paths.connectorsDir, name), bytes);
  const originalReceipt = path.join(paths.connectorsDir, "legacy-platform-retired-v1.json");
  write(originalReceipt, "old plugin receipt bytes");
  const first = markOpenConnectorRetired(paths, { now: () => 123 });
  assert.equal(first.files.length, Object.keys(contents).length);
  for (const [name, bytes] of Object.entries(contents)) {
    assert.deepEqual(fs.readFileSync(path.join(paths.connectorsDir, name)), bytes);
    assert.equal(first.files.find((f) => f.path === name).sha256, digest(bytes));
  }
  assert.equal(fs.readFileSync(originalReceipt, "utf8"), "old plugin receipt bytes");
  const receiptPath = path.join(paths.connectorsDir, "open-connector-retired-v1.json"),
    raw = fs.readFileSync(receiptPath);
  assert.deepEqual(markOpenConnectorRetired(paths, { now: () => 999 }), first);
  assert.deepEqual(fs.readFileSync(receiptPath), raw);
});
test("malformed receipts fail closed without rewriting original data or receipt", (t) => {
  const { paths } = setup(t),
    target = path.join(paths.connectorsDir, "access-v1.json"),
    receipt = path.join(paths.connectorsDir, "open-connector-retired-v1.json");
  write(target, "opaque");
  for (const files of [
    [{ path: "../escape", bytes: 1, sha256: "a".repeat(64) }],
    [{ path: "access-v1.json", bytes: -1, sha256: "a".repeat(64) }],
    [{ path: "access-v1.json", bytes: 1, sha256: "bad" }],
    [
      { path: "access-v1.json", bytes: 1, sha256: "a".repeat(64) },
      { path: "access-v1.json", bytes: 1, sha256: "a".repeat(64) },
    ],
  ]) {
    const raw = JSON.stringify({
      schemaVersion: 1,
      state: "retired",
      createdAt: 1,
      legacyDataPreserved: true,
      credentialEntriesPreserved: true,
      files,
    });
    write(receipt, raw);
    assert.throws(() => markOpenConnectorRetired(paths), {
      code: "MCP_RETIREMENT_RECEIPT_INVALID",
    });
    assert.equal(fs.readFileSync(receipt, "utf8"), raw);
    assert.equal(fs.readFileSync(target, "utf8"), "opaque");
  }
});
test("symlinks and hardlinks are refused without reading or altering their target", (t) => {
  const { root, paths } = setup(t),
    outside = path.join(root, "outside"),
    target = path.join(paths.connectorsDir, "access-v1.json");
  write(outside, "sensitive victim");
  fs.symlinkSync(outside, target);
  assert.throws(() => markOpenConnectorRetired(paths), { code: "MCP_RETIREMENT_DATA_UNSAFE" });
  fs.unlinkSync(target);
  fs.linkSync(outside, target);
  assert.throws(() => markOpenConnectorRetired(paths), { code: "MCP_RETIREMENT_DATA_UNSAFE" });
  assert.equal(fs.readFileSync(outside, "utf8"), "sensitive victim");
  assert.equal(
    fs.existsSync(path.join(paths.connectorsDir, "open-connector-retired-v1.json")),
    false,
  );
});
test("file change during hashing cannot create a successful retirement receipt", (t) => {
  const { paths } = setup(t),
    target = path.join(paths.connectorsDir, "access-v1.json");
  write(target, "opaque");
  const open = fs.openSync,
    read = fs.readSync;
  let targetFd,
    changed = false;
  fs.openSync = function (name, ...args) {
    const fd = open.call(fs, name, ...args);
    if (name === target) targetFd = fd;
    return fd;
  };
  fs.readSync = function (fd, ...args) {
    const count = read.call(fs, fd, ...args);
    if (fd === targetFd && !changed) {
      changed = true;
      fs.appendFileSync(target, "changed");
    }
    return count;
  };
  try {
    assert.throws(() => markOpenConnectorRetired(paths), { code: "MCP_RETIREMENT_DATA_UNSAFE" });
  } finally {
    fs.openSync = open;
    fs.readSync = read;
  }
  assert.equal(changed, true);
  assert.equal(
    fs.existsSync(path.join(paths.connectorsDir, "open-connector-retired-v1.json")),
    false,
  );
});
test("a live or malformed old writer prevents retirement and backup without killing it", (t) => {
  const { paths } = setup(t),
    lease = path.join(paths.connectorsDir, "runtime-child.json");
  write(lease, JSON.stringify({ schemaVersion: 1, pid: process.pid, nonce: "a".repeat(64) }));
  assert.throws(() => assertRetiredOpenConnectorStopped(paths), {
    code: "CONNECTOR_WRITER_UNCONFIRMED",
  });
  assert.throws(() => markOpenConnectorRetired(paths), { code: "CONNECTOR_WRITER_UNCONFIRMED" });
  assert.throws(() => createAuthorityBackup({ paths, backupId: "live-child" }), {
    code: "CONNECTOR_WRITER_UNCONFIRMED",
  });
  assert.equal(process.kill(process.pid, 0), true);
  write(lease, "{malformed");
  assert.throws(() => assertRetiredOpenConnectorStopped(paths), {
    code: "CONNECTOR_WRITER_UNCONFIRMED",
  });
});
test("new authority backup excludes old execution data and retains both retirement receipts", (t) => {
  const { paths } = setup(t);
  write(path.join(paths.connectorsDir, "access-v1.json"), "opaque access");
  write(path.join(paths.connectorsDir, "runtime/connect.sqlite"), "opaque database");
  write(path.join(paths.connectorsDir, "external-selection-v1.sqlite"), "opaque selections");
  write(path.join(paths.connectorsDir, "legacy-platform-retired-v1.json"), "old plugin receipt");
  markOpenConnectorRetired(paths);
  createAuthorityBackup({ paths, backupId: "new-backup" });
  const verified = verifyAuthorityBackup({ paths, backupId: "new-backup" }),
    names = verified.manifest.entries.map((e) => e.path);
  assert.ok(names.includes("connectors/legacy-platform-retired-v1.json"));
  assert.ok(names.includes("connectors/open-connector-retired-v1.json"));
  assert.equal(
    names.some((n) => /access-v1|connect\.sqlite|external-selection/u.test(n)),
    false,
  );
  assert.equal(
    fs.readFileSync(path.join(paths.connectorsDir, "access-v1.json"), "utf8"),
    "opaque access",
  );
});
test("a pre-retirement backup restores former account/db files as identical opaque bytes without execution", (t) => {
  const { root, paths } = setup(t);
  const made = createAuthorityBackup({ paths, backupId: "old-backup" }),
    manifest = made.manifest,
    payload = path.join(made.backupPath, "payload");
  const opaque = {
    "connectors/access-v1.json": Buffer.from("invalid JSON intentional"),
    "connectors/runtime/connect.sqlite": Buffer.from([0, 127, 255]),
    "connectors/external-selection-v1.sqlite": Buffer.from("invalid SQLite intentional"),
  };
  let entries = manifest.entries.filter((e) => e.path !== "connectors");
  entries.push(
    { path: "connectors", type: "directory", mode: 0o700 },
    { path: "connectors/runtime", type: "directory", mode: 0o700 },
  );
  for (const [name, bytes] of Object.entries(opaque)) {
    write(path.join(payload, name), bytes);
    entries.push({
      path: name,
      type: "file",
      mode: 0o600,
      size: bytes.length,
      sha256: digest(bytes),
    });
  }
  entries.sort((a, b) => a.path.localeCompare(b.path));
  manifest.entries = entries;
  manifest.rootDigest = digest(JSON.stringify(entries));
  fs.writeFileSync(
    path.join(made.backupPath, "manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
  );
  verifyAuthorityBackup({ paths, backupId: "old-backup" });
  const destination = path.join(root, "restored");
  const restored = restoreAuthorityBackup({
    paths,
    backupId: "old-backup",
    destinationStateDir: destination,
  });
  assert.deepEqual(restored.connectorRestore, {
    platformRetired: true,
    legacyDataPreserved: true,
    effectiveGrantsRestored: false,
  });
  for (const [name, bytes] of Object.entries(opaque))
    assert.deepEqual(fs.readFileSync(path.join(destination, name)), bytes);
  assert.equal(fs.existsSync(path.join(destination, "connectors/runtime-child.json")), false);
});
