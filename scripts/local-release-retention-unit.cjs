"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { retain } = require("./local-release-retention.cjs");

const sha = (value) => crypto.createHash("sha256").update(value).digest("hex");

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-local-retention-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const artifacts = path.join(root, ".artifacts");
  const installedAsar = path.join(root, "installed.asar");
  const signChecks = [];
  fs.mkdirSync(artifacts);
  function put(file, value) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
    return file;
  }
  function release(name, version, options = {}) {
    const { previous = "0.8.440", installed = true, internal = true, suffix = "" } = options;
    const dir = path.join(artifacts, name);
    const bundle = "mac-arm64/Shoggoth.app";
    const asarName = bundle + "/Contents/Resources/app.asar";
    const zipName = `Shoggoth-${version}-arm64-mac.zip`;
    const asar = put(path.join(dir, "package", asarName), `asar ${version}${suffix}`);
    const zip = put(path.join(dir, "package", zipName), `zip ${version}${suffix}`);
    const blockmap = put(zip + ".blockmap", "blockmap");
    const receipt = {
      version,
      architecture: "arm64",
      release: { distribution: internal ? "internal" : "official", signingMode: "developer-id" },
      packageSmoke: { passed: true, naturalExit: 0 },
      files: [
        { file: zipName, sha256: sha(fs.readFileSync(zip)) },
        { file: asarName, sha256: sha(fs.readFileSync(asar)) },
      ],
    };
    const packageReceipt = put(path.join(dir, "package/package-receipt.json"), receipt);
    const log = put(path.join(dir, "evidence/smoke.log"), "retained");
    const backupApp = path.join(dir, "rollback", `Shoggoth-${previous}.app`);
    const backupFile = path.join(dir, "rollback/pre-upgrade/shoggoth-core/product.snapshot.json");
    const backupReceipt = path.join(dir, "rollback/pre-upgrade/receipt.json");
    const backupConfig = path.join(dir, "rollback/pre-upgrade/config.json");
    const unrelatedBackup = path.join(dir, "rollback/pre-upgrade/untracked-data.json");
    if (installed) {
      put(path.join(backupApp, "Contents/Resources/app.asar"), "previous app");
      put(backupFile, "previous data");
      put(backupConfig, "previous config");
      put(unrelatedBackup, "unknown legacy file");
      put(backupReceipt, {
        verified: true,
        fileCount: 1,
        manifestDigest: sha("previous data"),
        extras: [{ name: "config.json", verified: true }],
      });
      put(path.join(dir, "evidence/install-receipt.json"), {
        version,
        sha256: sha(fs.readFileSync(asar)),
        installed: "/Applications/Shoggoth.app",
        history: { identical: true },
        checkedAt: previous < "0.8.441" ? "2026-12-19T00:00:00Z" : "2026-12-20T00:00:00Z",
        service: {
          version,
          healthy: true,
          pendingCommandsLocked: false,
          mcpCredentialsLocked: false,
        },
        rollback: { app: backupApp, stateBackup: backupReceipt, verified: true },
      });
    }
    return {
      dir,
      asar,
      zip,
      blockmap,
      packageReceipt,
      log,
      backupApp,
      backupFile,
      backupReceipt,
      backupConfig,
      unrelatedBackup,
    };
  }

  return {
    root,
    installedAsar,
    signChecks,
    release,
    put,
    run: (current, options = {}) =>
      retain({
        artifacts,
        release: current.dir,
        installedAsar,
        verifySignature: (app) => signChecks.push(app),
        isIdle: () => true,
        readSnapshot: (directory) => ({
          digest: sha(fs.readFileSync(path.join(directory, "product.snapshot.json"))),
          fileCount: 1,
        }),
        ...options,
      }),
  };
}

const exists = fs.existsSync;

test("verified new package rotates older packages and preserves the fallback until installation succeeds", (t) => {
  const f = fixture(t);
  const older = f.release("older", "0.8.441");
  const current = f.release("current", "0.8.442", { previous: "0.8.441" });
  const official = f.release("official", "0.8.439", { internal: false });
  const concurrent = f.release("concurrent", "0.8.442", {
    suffix: "in progress",
    installed: false,
  });
  const ahead = f.release("ahead", "0.8.443", { installed: false });

  assert.equal(
    f.run(current, { dryRun: true }).filter((row) => row.status === "would-remove").length,
    3,
  );
  assert.ok(exists(older.zip));
  assert.ok(!exists(path.join(current.dir, "evidence/local-retention.jsonl")));

  f.run(current);
  assert.ok(!exists(older.asar) && !exists(older.zip) && !exists(older.blockmap));
  assert.ok(
    [
      older.backupFile,
      older.backupApp,
      older.packageReceipt,
      older.log,
      official.zip,
      concurrent.zip,
      ahead.zip,
    ].every(exists),
  );

  fs.copyFileSync(current.asar, f.installedAsar);
  assert.equal(
    f.run(current, { installed: true }).filter((row) => row.status === "removed").length,
    3,
  );
  assert.ok(!exists(older.backupApp) && !exists(older.backupFile) && !exists(older.backupConfig));
  assert.ok(
    [
      older.backupReceipt,
      older.unrelatedBackup,
      current.backupFile,
      current.backupApp,
      current.zip,
    ].every(exists),
  );
  assert.deepEqual(f.run(current, { installed: true }), []);
});

test("bad ZIP, changed installed bytes and an incomplete new rollback preserve old artifacts", (t) => {
  const f = fixture(t),
    older = f.release("older", "0.8.441");
  const current = f.release("current", "0.8.442", { previous: "0.8.441" });
  fs.writeFileSync(current.zip, "different");
  assert.throws(() => f.run(current), /ZIP changed/);
  fs.writeFileSync(current.zip, "zip 0.8.442");
  fs.writeFileSync(f.installedAsar, "different");
  assert.throws(() => f.run(current, { installed: true }), /no longer matches/);
  fs.copyFileSync(current.asar, f.installedAsar);
  fs.writeFileSync(current.backupFile, "different backup data");
  assert.throws(() => f.run(current, { installed: true }), /snapshot no longer matches/);
  fs.rmSync(path.dirname(current.backupFile), { recursive: true });
  assert.throws(() => f.run(current, { installed: true }), /complete retained rollback/);
  assert.ok([older.asar, older.zip, older.backupApp, older.backupFile].every(exists));
});

test("open rollback groups, modified ZIPs and redirected paths are preserved", (t) => {
  const f = fixture(t);
  const older = f.release("older", "0.8.441");
  const current = f.release("current", "0.8.442", { previous: "0.8.441" });
  fs.copyFileSync(current.asar, f.installedAsar);
  fs.writeFileSync(older.zip, "manually replaced");
  const outside = f.put(path.join(f.root, "outside.asar"), "different owner path");
  fs.unlinkSync(older.asar);
  fs.symlinkSync(outside, older.asar);
  const rows = f.run(current, {
    installed: true,
    isIdle: (file) => file !== path.dirname(older.backupFile),
  });
  assert.equal(rows.filter((row) => row.status === "kept").length, 3);
  assert.ok(
    [outside, older.asar, older.zip, older.blockmap, older.backupApp, older.backupFile].every(
      exists,
    ),
  );
});
