#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync, spawnSync } = require("node:child_process");

const VERSION = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/u;
const SHA = /^[a-f0-9]{64}$/u;
const ARCH = { arm64: "mac-arm64", x64: "mac" };
const INSTALLED = "/Applications/Shoggoth.app";
const ASAR = "Contents/Resources/app.asar";

function entry(file, type) {
  let st;
  try {
    st = fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
  assert.ok(
    st.uid === process.getuid() &&
      (type === "directory" ? st.isDirectory() : st.isFile()) &&
      fs.realpathSync(file) === file,
    `Unsafe ${type}: ${file}`,
  );
  return st;
}

function read(file) {
  if (!entry(file, "file")) return null;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    assert.ok(
      info.isFile() && info.uid === process.getuid() && info.size <= 1024 * 1024,
      `Invalid receipt: ${file}`,
    );
    return JSON.parse(fs.readFileSync(fd, "utf8"));
  } finally {
    fs.closeSync(fd);
  }
}

function sha256(file) {
  assert.ok(entry(file, "file"), `Missing artifact: ${file}`);
  const hash = crypto.createHash("sha256");
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  try {
    let bytes;
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    while ((bytes = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0)
      hash.update(chunk.subarray(0, bytes));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest("hex");
}

function compareVersion(left, right) {
  const a = left.split(".").map(Number),
    b = right.split(".").map(Number);
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

function packageRecord(release) {
  const pkg = path.join(release, "package");
  const receipt = read(path.join(pkg, "package-receipt.json"));
  if (
    !receipt ||
    !VERSION.test(receipt.version) ||
    !Object.hasOwn(ARCH, receipt.architecture) ||
    receipt.release?.distribution !== "internal" ||
    receipt.release?.signingMode !== "developer-id" ||
    receipt.packageSmoke?.passed !== true ||
    receipt.packageSmoke.naturalExit !== 0 ||
    !Array.isArray(receipt.files)
  )
    return null;
  const name = `Shoggoth-${receipt.version}${receipt.architecture === "arm64" ? "-arm64" : ""}-mac.zip`;
  const bundle = `${ARCH[receipt.architecture]}/Shoggoth.app`;
  const zipHash = receipt.files.find((item) => item.file === name)?.sha256;
  const bundleHash = receipt.files.find((item) => item.file === `${bundle}/${ASAR}`)?.sha256;
  if (!SHA.test(zipHash) || !SHA.test(bundleHash)) return null;
  return {
    version: receipt.version,
    architecture: receipt.architecture,
    zip: path.join(pkg, name),
    zipHash,
    app: path.join(pkg, bundle),
    bundleHash,
  };
}

function rollbackRecord(release, pkg) {
  const receipt = read(path.join(release, "evidence/install-receipt.json"));
  const root = path.join(release, "rollback");
  const snapshot = path.join(root, "pre-upgrade");
  const backupReceipt = path.join(snapshot, "receipt.json");
  if (
    receipt?.version !== pkg.version ||
    receipt.sha256 !== pkg.bundleHash ||
    receipt.installed !== INSTALLED ||
    receipt.history?.identical !== true ||
    receipt.service?.healthy !== true ||
    receipt.service.version !== pkg.version ||
    receipt.service.pendingCommandsLocked !== false ||
    receipt.service.mcpCredentialsLocked !== false ||
    !Number.isFinite(Date.parse(receipt.checkedAt)) ||
    receipt.rollback?.verified !== true ||
    receipt.rollback.stateBackup !== backupReceipt
  )
    return null;
  const app = receipt.rollback.app;
  if (
    typeof app !== "string" ||
    path.dirname(app) !== root ||
    !/^Shoggoth-\d+\.\d+\.\d+\.app$/u.test(path.basename(app))
  )
    return null;
  const backup = read(backupReceipt);
  if (
    backup?.verified !== true ||
    !SHA.test(backup.manifestDigest) ||
    !Number.isSafeInteger(backup.fileCount) ||
    backup.fileCount < 1
  )
    return null;
  return {
    app,
    data: path.join(snapshot, "shoggoth-core"),
    digest: backup.manifestDigest,
    fileCount: backup.fileCount,
    time: Date.parse(receipt.checkedAt),
    extras: ["config.json", "com.shoggoth.agent-service.plist"]
      .filter(
        (name) =>
          Array.isArray(backup.extras) &&
          backup.extras.some((row) => row.name === name && row.verified === true),
      )
      .map((name) => path.join(snapshot, name)),
  };
}

function idle(file, type) {
  const args = type === "directory" ? ["+D", file] : ["--", file];
  const result = spawnSync("/usr/sbin/lsof", ["-nP", "-Fp", ...args], {
    encoding: "utf8",
    timeout: 45_000,
  });
  return result.status === 1 && !result.stdout && !result.stderr;
}

function codesign(app) {
  execFileSync("/usr/bin/codesign", ["--verify", "--deep", "--strict", app], {
    stdio: "pipe",
    timeout: 60_000,
  });
}

function identity(info) {
  return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs];
}

function retain({
  artifacts,
  release,
  installed,
  dryRun,
  verifySignature = codesign,
  isIdle = idle,
  installedAsar = path.join(INSTALLED, ASAR),
  readSnapshot = (directory) => require("./runtime-upgrade-backup.cjs").manifestTree(directory),
}) {
  assert.ok(entry(artifacts, "directory"), "Missing artifact root");
  assert.ok(
    path.dirname(release) === artifacts && entry(release, "directory"),
    "Release must be a real, direct child of the repository's .artifacts",
  );
  const evidence = path.join(release, "evidence");
  assert.ok(entry(evidence, "directory"), "Missing evidence directory");
  const lock = path.join(artifacts, ".local-release-retention.lock");
  if (!dryRun) fs.mkdirSync(lock, { mode: 0o700 });
  try {
    const active = packageRecord(release);
    assert.ok(active, "A verified, internally signed package receipt is required");
    assert.equal(sha256(active.zip), active.zipHash, "Current ZIP changed after verification");
    assert.equal(
      sha256(path.join(active.app, ASAR)),
      active.bundleHash,
      "Current App changed after verification",
    );
    verifySignature(active.app);

    const rollback = installed ? rollbackRecord(release, active) : null;
    if (installed) {
      assert.ok(
        rollback &&
          entry(rollback.app, "directory") &&
          entry(rollback.data, "directory") &&
          fs.readdirSync(rollback.data).length > 0,
        "Verified install and complete retained rollback are required",
      );
      // The live App may be installed by an administrator. Its bytes still have
      // to match the receipt, while cleanup is confined to owned artifacts.
      assert.equal(
        crypto.createHash("sha256").update(fs.readFileSync(installedAsar)).digest("hex"),
        active.bundleHash,
        "Installed App no longer matches the acceptance receipt",
      );
      verifySignature(rollback.app);
      const verified = readSnapshot(rollback.data);
      assert.ok(
        verified.digest === rollback.digest && verified.fileCount === rollback.fileCount,
        "Retained data snapshot no longer matches its manifest",
      );
    }

    const results = [];
    const journal = path.join(evidence, "local-retention.jsonl");
    const record = function record(file, status, reason) {
      const row = {
        time: new Date().toISOString(),
        path: path.relative(artifacts, file),
        status,
        ...(reason && { reason }),
      };
      if (!dryRun)
        fs.appendFileSync(journal, JSON.stringify(row) + "\n", {
          flag:
            fs.constants.O_CREAT |
            fs.constants.O_APPEND |
            fs.constants.O_WRONLY |
            fs.constants.O_NOFOLLOW,
          mode: 0o600,
        });
      results.push(row);
      return row;
    };
    const retire = function retire(file, type, verify) {
      const initial = entry(file, type);
      if (!initial) return;
      if (verify && !verify()) return record(file, "kept", "content differs from receipt");
      if (!isIdle(file, type)) return record(file, "kept", "open or could not check");
      const current = entry(file, type);
      if (
        !current ||
        identity(current).some((value, index) => value !== identity(initial)[index])
      ) {
        return record(file, "kept", "changed during check");
      }
      if (!dryRun) {
        record(file, "removing");
        fs.rmSync(file, { recursive: type === "directory" });
        assert.ok(!fs.existsSync(file), `Removal incomplete: ${file}`);
      }
      record(file, dryRun ? "would-remove" : "removed");
    };
    if (!dryRun) entry(journal, "file");
    for (const dirent of fs.readdirSync(artifacts, { withFileTypes: true })) {
      if (!dirent.isDirectory()) continue;
      const older = path.join(artifacts, dirent.name);
      if (older === release) continue;
      let candidate, olderRollback;
      try {
        if (!entry(older, "directory")) continue;
        candidate = packageRecord(older);
        if (!candidate || compareVersion(candidate.version, active.version) >= 0) continue;
        if (rollback) olderRollback = rollbackRecord(older, candidate);
      } catch (error) {
        record(older, "kept", error.message);
        continue;
      }
      const attempt = (file, type, verify) => {
        try {
          return retire(file, type, verify);
        } catch (error) {
          return record(file, "kept", error.message);
        }
      };
      attempt(
        candidate.app,
        "directory",
        () => sha256(path.join(candidate.app, ASAR)) === candidate.bundleHash,
      );
      if (
        attempt(candidate.zip, "file", () => sha256(candidate.zip) === candidate.zipHash)
          ?.status !== "kept"
      ) {
        attempt(candidate.zip + ".blockmap", "file");
      }
      if (olderRollback && olderRollback.time < rollback.time) {
        const payloads = [
          [olderRollback.app, "directory"],
          [olderRollback.data, "directory"],
          ...olderRollback.extras.map((file) => [file, "file"]),
        ];
        let available;
        try {
          available = payloads.every(([file, type]) => !entry(file, type) || isIdle(file, type));
        } catch (error) {
          record(olderRollback.app, "kept", error.message);
          continue;
        }
        if (!available) {
          record(olderRollback.app, "kept", "rollback group is open or could not be checked");
          continue;
        }
        for (const [file, type] of payloads) attempt(file, type);
      }
    }
    return results;
  } finally {
    if (!dryRun) fs.rmdirSync(lock);
  }
}

if (require.main === module) {
  try {
    const [candidate, ...flags] = process.argv.slice(2);
    assert.ok(
      candidate &&
        !candidate.startsWith("--") &&
        flags.every((x) => x === "--installed" || x === "--dry-run") &&
        new Set(flags).size === flags.length,
      "Usage: npm run local:finish -- .artifacts/RELEASE [--installed] [--dry-run]",
    );
    const artifacts = path.join(fs.realpathSync(path.join(__dirname, "..")), ".artifacts");
    const result = retain({
      artifacts,
      release: path.resolve(candidate),
      installed: flags.includes("--installed"),
      dryRun: flags.includes("--dry-run"),
    });
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { retain };
