#!/usr/bin/env node
"use strict";
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
  createManagedPluginHostRuntimeManager,
  createManagedHostRuntimeAuthority,
  snapshotRuntimeTree,
  hashFile,
  resolveInterpreterConstraint,
  validatePin,
} = require("../app/managed-plugin-host-runtime");
const { _test: hermesInputs } = require("../app/managed-hermes-product-inputs");
const openclawPins = require("../app/managed-openclaw-runtime-pins.json");
const hermesPins = require("../app/managed-hermes-runtime-pins.json");

const sha = bytes => crypto.createHash("sha256").update(bytes).digest("hex");
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "sg-dual-arch-"));
const results = [];

function write(file, bytes, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, bytes, { mode });
}

async function check(name, fn) {
  await fn();
  results.push(name);
}

async function rejects(code, fn) {
  await assert.rejects(fn, err => {
    assert.equal(err?.code, code, `expected ${code}, got ${err?.code} (${err?.message})`);
    return true;
  });
}

function makeFakeNode(dir, name, { version, architecture, platform = "darwin" }) {
  const file = path.join(dir, name);
  const script = `#!/usr/bin/env node
"use strict";
const args = process.argv.slice(2);
if (args[0] === "-p") {
  process.stdout.write(JSON.stringify({ version: ${JSON.stringify(version)}, architecture: ${JSON.stringify(architecture)}, platform: ${JSON.stringify(platform)} }));
  process.exit(0);
}
const { spawnSync } = require("node:child_process");
const r = spawnSync(process.execPath, args, { stdio: "inherit" });
process.exit(r.status === null ? 1 : r.status);
`;
  write(file, script, 0o700);
  return file;
}

function makeFakePython(dir, name, { version, architecture, platform = "darwin" }) {
  const file = path.join(dir, name);
  const script = `#!/usr/bin/env node
"use strict";
const path = require("node:path");
const args = process.argv.slice(2);
if (args.includes("-c")) {
  const ownRoot = path.resolve(__dirname, "../..");
  process.stdout.write(JSON.stringify({
    version: ${JSON.stringify(version)},
    architecture: ${JSON.stringify(architecture)},
    platform: ${JSON.stringify(platform)},
    prefix: ownRoot,
    basePrefix: ownRoot,
    paths: [ownRoot],
    uvicorn: true,
  }));
  process.exit(0);
}
process.stdout.write("hermes-patched-ok");
`;
  write(file, script, 0o700);
  return file;
}

function buildLayeredFixture(name, backendId, { arch = "arm64", nodeVersion = "24.21.0", pyVersion = "3.12.16", platform = "darwin" } = {}) {
  const base = path.join(root, name);
  const source = path.join(base, "source");
  const resources = path.join(base, "resources");
  const state = path.join(base, "state");
  const binDir = path.join(base, "bin");
  fs.mkdirSync(source, { recursive: true, mode: 0o700 });
  const payloadRelative = `${backendId}/fixture-v2`;
  const payload = path.join(resources, payloadRelative);
  const license = "Synthetic dual-arch fixture license.\n";
  write(path.join(source, "LICENSE"), license);
  write(path.join(payload, "LICENSE"), license);

  const identityFile = backendId === "openclaw" ? "package.json" : "pyproject.toml";
  const entryRelative = backendId === "openclaw" ? "openclaw.mjs" : "hermes_cli/main.py";
  const dependencyPath = backendId === "openclaw" ? "node_modules" : "venv";
  const hostVersion = backendId === "openclaw" ? "2026.9.9" : "c7c2df1a536d62b45fda8907bb1898981721794d";

  write(
    path.join(source, identityFile),
    backendId === "openclaw"
      ? JSON.stringify({ name: "openclaw", version: hostVersion, engines: { node: ">=24.16.0 <25 || >=26.1.0" } })
      : '[project]\nversion = "0.21.4"\nrequires-python = ">=3.11,<3.14"\n'
  );
  const originalEntry = backendId === "openclaw"
    ? "process.stdout.write('original');\n"
    : "print('original')\n";
  const patchedEntry = backendId === "openclaw"
    ? "process.stdout.write('patched');\n"
    : "print('patched')\n";
  write(path.join(source, entryRelative), originalEntry);
  write(path.join(source, dependencyPath, "dep.txt"), `dep-${arch}\n`);
  if (backendId === "openclaw") {
    write(path.join(source, dependencyPath, ".bin", ".keep"), "bin\n");
    fs.symlinkSync("../dep.txt", path.join(source, dependencyPath, ".bin", "dep"));
  } else {
    write(path.join(source, "venv", "pyvenv.cfg"), "include-system-site-packages = false\n");
    write(path.join(source, "hermes_cli", "web_dist", "index.html"), "<!doctype html>ok");
  }

  const manifestFile = "manifest.json";
  const manifest = backendId === "openclaw"
    ? {
        version: 1,
        package: "openclaw",
        packageVersion: hostVersion,
        files: [{ path: entryRelative, beforeSha256: sha(originalEntry), afterSha256: sha(patchedEntry), edits: [{ before: "'original'", after: "'patched'" }] }],
        newFiles: [],
        dependencies: [],
      }
    : {
        version: 1,
        host: "hermes",
        sourceCommit: hostVersion,
        files: [{ path: entryRelative, originalSha256: sha(originalEntry), patchedSha256: sha(patchedEntry) }],
      };
  if (backendId === "hermes") write(path.join(payload, "patched", entryRelative), patchedEntry);
  write(path.join(payload, manifestFile), JSON.stringify(manifest));

  const interpreterPath = backendId === "openclaw"
    ? makeFakeNode(binDir, `node-${arch}`, { version: nodeVersion, architecture: arch, platform })
    : makeFakePython(path.join(source, "venv/bin"), "python", { version: pyVersion, architecture: arch, platform, sourceRoot: source });

  const pin = {
    version: 2,
    verificationMode: "layered",
    backendId,
    hostVersion,
    supportedTargets: ["darwin/arm64", "darwin/x64"],
    supportedHostVersions: [hostVersion],
    requiredPaths: backendId === "openclaw"
      ? ["openclaw.mjs", "package.json", "node_modules"]
      : ["hermes_cli/main.py", "pyproject.toml", "venv/pyvenv.cfg", "hermes_cli/web_dist/index.html"],
    payloadTreeSha256: snapshotRuntimeTree(payload).sha256,
    payloadManifestSha256: hashFile(path.join(payload, manifestFile)),
    identityFile,
    identityFileSha256: hashFile(path.join(source, identityFile)),
    dependencyPath,
    entryRelative,
    payloadRelative,
    manifestFile,
    licenseFiles: [{ path: "LICENSE", sha256: sha(license) }],
    interpreters: backendId === "openclaw"
      ? {
          "darwin/arm64": { platform: "darwin", architecture: "arm64", version: "24.21.0", allowCompatibleVersion: true },
          "darwin/x64": { platform: "darwin", architecture: "x64", version: "24.21.0", allowCompatibleVersion: true },
        }
      : {
          "darwin/arm64": { platform: "darwin", architecture: "arm64", version: "3.12.16", allowedMinorVersions: ["3.11", "3.12", "3.13"], allowCompatibleVersion: true },
          "darwin/x64": { platform: "darwin", architecture: "x64", version: "3.12.16", allowedMinorVersions: ["3.11", "3.12", "3.13"], allowCompatibleVersion: true },
        },
  };
  const inputPins = { version: 1, hosts: { [backendId]: pin } };
  const args = { backendId, sourceRoot: source, interpreterPath, architecture: arch, platform };
  const options = { stateDir: state, resourcesRoot: resources, inputPins };
  return { base, source, resources, state, binDir, payload, pin, inputPins, args, options };
}

function syntheticAuthority(baseDir) {
  const dataRoot = path.join(baseDir, "data");
  fs.mkdirSync(dataRoot, { recursive: true, mode: 0o700 });
  let currentIdentity = null;
  let drained = false;
  let fenceHeld = false;
  const bind = context => ({ backendId: context.backendId, operationId: context.operationId, dataRoot });
  const proof = (context, paused) => ({
    ...bind(context),
    identity: currentIdentity,
    runtimeTreeSha256: context.candidate.runtimeTreeSha256,
    selectionSupported: true,
    adapterGeneration: "synthetic-dual-arch-v2",
    paused,
  });
  return createManagedHostRuntimeAuthority({
    async inspectWriter(context) {
      return { backendId: context.backendId, dataRoot, ownership: currentIdentity ? "managed" : "absent", identity: currentIdentity };
    },
    async acquireDrain(context) {
      drained = true;
      const leaseNonce = crypto.randomBytes(32).toString("hex");
      return {
        async assertValid() { assert.equal(drained, true); return { ...bind(context), leaseNonce, expiresAt: Date.now() + 30000 }; },
        async release() { drained = false; },
      };
    },
    async assertIdle(context) { return { ...bind(context), complete: true, running: 0, queued: 0 }; },
    async stopWriter() { currentIdentity = null; fenceHeld = false; },
    async claimExclusiveDataFence(context) {
      fenceHeld = true;
      return {
        async assertValid() { assert.equal(fenceHeld, true); return { ...bind(context), exclusive: true, fenceNonce: context.nonce }; },
        async release() { if (!currentIdentity) fenceHeld = false; },
      };
    },
    async startPaused(context) {
      assert.equal(drained, true);
      assert.equal(fenceHeld, true);
      currentIdentity = { pid: process.pid, startIdentity: "synthetic-start-identity", nonce: context.nonce };
      return currentIdentity;
    },
    async waitHealthy(context) { return proof(context, true); },
    async resume(context) { return proof(context, false); },
    async failClosed() { currentIdentity = null; fenceHeld = false; },
    async abortAndWait(context) { currentIdentity = null; fenceHeld = false; return { ...bind(context), complete: true }; },
  });
}

(async () => {
  try {
    await check("production OpenClaw and Hermes pins are valid v2 dual-arch layered contracts without single-machine full-tree locks", async () => {
      assert.equal(openclawPins.hosts.openclaw.version, 2);
      assert.equal(hermesPins.hosts.hermes.version, 2);
      for (const [id, pins] of [["openclaw", openclawPins], ["hermes", hermesPins]]) {
        const pin = validatePin(pins.hosts[id], id);
        assert.equal(pin.verificationMode, "layered");
        assert.deepEqual(pin.supportedTargets, ["darwin/arm64", "darwin/x64"]);
        assert.equal(pin.inputTreeSha256, undefined);
        assert.equal(pin.outputTreeSha256, undefined);
        assert.equal(pin.dependencyTreeSha256, undefined);
        assert.match(pin.payloadTreeSha256, /^[a-f0-9]{64}$/u);
        assert.match(pin.payloadManifestSha256, /^[a-f0-9]{64}$/u);
        assert.match(pin.identityFileSha256, /^[a-f0-9]{64}$/u);
        assert.ok(pin.licenseFiles.length >= 1);
        const arm = resolveInterpreterConstraint(pin, { architecture: "arm64", platform: "darwin" });
        const x64 = resolveInterpreterConstraint(pin, { architecture: "x64", platform: "darwin" });
        assert.equal(arm.architecture, "arm64");
        assert.equal(x64.architecture, "x64");
      }
      assert.equal(hermesPins.provenance.inputNormalization.sourceDependencyTreeSha256, undefined);
      assert.equal(hermesPins.provenance.inputNormalization.sourcePythonTreeSha256, undefined);
      assert.equal(hermesPins.provenance.inputNormalization.webDistTreeSha256, undefined);
      assert.match(hermesPins.provenance.inputNormalization.selectionPayloadManifestSha256, /^[a-f0-9]{64}$/u);
    });

    await check("OpenClaw layered contract succeeds on both darwin/arm64 and darwin/x64 with dynamic sealing and dependency freedom", async () => {
      for (const [arch, nodeVersion] of [["arm64", "24.21.0"], ["x64", "26.1.0"]]) {
        const f = buildLayeredFixture(`openclaw-${arch}`, "openclaw", { arch, nodeVersion });
        const authority = syntheticAuthority(f.base);
        const manager = createManagedPluginHostRuntimeManager({ ...f.options, activationAuthority: authority });
        const inspected = await manager.inspectSource(f.args);
        assert.equal(inspected.sourceVerified, true);
        assert.equal(inspected.interpreter.architecture, arch);
        assert.equal(inspected.interpreter.version, nodeVersion);

        const beforeSourceDigest = snapshotRuntimeTree(f.source).sha256;
        const candidate1 = await manager.prepareCandidate(f.args);
        assert.equal(fs.lstatSync(candidate1.runtimeRoot).mode & 0o222, 0);
        assert.equal(snapshotRuntimeTree(f.source).sha256, beforeSourceDigest);
        assert.equal(execFileSync(candidate1.launch.executable, candidate1.launch.args, { encoding: "utf8" }), "patched");
        assert.equal(execFileSync(f.args.interpreterPath, [path.join(f.source, "openclaw.mjs")], { encoding: "utf8" }), "original");

        // Upstream dependency difference is allowed in layered mode and produces a new sealed runtimeTreeSha256/candidateId
        write(path.join(f.source, "node_modules", "extra-upstream-pkg", "index.js"), `module.exports = "${arch}";\n`);
        const candidate2 = await manager.prepareCandidate(f.args);
        assert.notEqual(candidate2.runtimeTreeSha256, candidate1.runtimeTreeSha256);
        assert.notEqual(candidate2.candidateId, candidate1.candidateId);
        assert.equal(fs.lstatSync(candidate2.runtimeRoot).mode & 0o222, 0);

        const activated = await manager.activateCandidate({ backendId: "openclaw", candidateId: candidate2.candidateId, operationId: `op-${arch}` });
        assert.equal(activated.healthVerified, true);
        assert.equal(activated.candidate.candidateId, candidate2.candidateId);
        assert.equal(activated.candidate.runtimeTreeSha256, candidate2.runtimeTreeSha256);
        assert.equal(activated.active.candidateId, candidate2.candidateId);
      }
    });

    await check("OpenClaw layered contract rejects Layer-1 tampering and Layer-2 containment/interpreter violations", async () => {
      const f = buildLayeredFixture("openclaw-tamper", "openclaw", { arch: "x64", nodeVersion: "24.21.0" });
      const manager = createManagedPluginHostRuntimeManager(f.options);

      // Tampered payload
      const payloadLicense = fs.readFileSync(path.join(f.payload, "LICENSE"));
      write(path.join(f.payload, "LICENSE"), "tampered\n");
      await rejects("RUNTIME_PAYLOAD_TREE_MISMATCH", () => manager.inspectSource(f.args));
      write(path.join(f.payload, "LICENSE"), payloadLicense);

      // Tampered identityFile (host version mismatch)
      const pkg = fs.readFileSync(path.join(f.source, "package.json"));
      write(path.join(f.source, "package.json"), JSON.stringify({ name: "openclaw", version: "2026.10.0" }));
      await rejects("RUNTIME_SOURCE_IDENTITY_MISMATCH", () => manager.inspectSource(f.args));
      write(path.join(f.source, "package.json"), pkg);

      // Tampered patch anchor
      const entry = fs.readFileSync(path.join(f.source, "openclaw.mjs"));
      write(path.join(f.source, "openclaw.mjs"), "process.stdout.write('drifted');\n");
      await rejects("RUNTIME_PATCH_SOURCE_MISMATCH", () => manager.inspectSource(f.args));
      write(path.join(f.source, "openclaw.mjs"), entry);

      // Tampered host license
      const lic = fs.readFileSync(path.join(f.source, "LICENSE"));
      write(path.join(f.source, "LICENSE"), "tampered-host-license\n");
      await rejects("RUNTIME_LICENSE_MISMATCH", () => manager.inspectSource(f.args));
      write(path.join(f.source, "LICENSE"), lic);

      // Escaping symlink & broken symlink & world-writable file
      fs.symlinkSync("/etc/hosts", path.join(f.source, "node_modules", "escape"));
      await rejects("RUNTIME_LINK_ESCAPE", () => manager.inspectSource(f.args));
      fs.unlinkSync(path.join(f.source, "node_modules", "escape"));

      fs.symlinkSync("does-not-exist", path.join(f.source, "node_modules", "broken"));
      await rejects("RUNTIME_LINK_BROKEN", () => manager.inspectSource(f.args));
      fs.unlinkSync(path.join(f.source, "node_modules", "broken"));

      const ww = path.join(f.source, "node_modules", "world-writable.txt");
      write(ww, "bad", 0o666);
      fs.chmodSync(ww, 0o666);
      await rejects("RUNTIME_WORLD_WRITABLE_INPUT", () => manager.inspectSource(f.args));
      fs.unlinkSync(ww);

      // Incompatible Node version / architecture / platform
      const oldNode = makeFakeNode(f.binDir, "node-22", { version: "22.14.0", architecture: "x64" });
      await rejects("RUNTIME_NODE_ENGINE_UNSUPPORTED", () => manager.inspectSource({ ...f.args, interpreterPath: oldNode }));

      const wrongArchNode = makeFakeNode(f.binDir, "node-arm64", { version: "24.21.0", architecture: "arm64" });
      await rejects("RUNTIME_INTERPRETER_PLATFORM_MISMATCH", () => manager.inspectSource({ ...f.args, interpreterPath: wrongArchNode }));

      const wrongPlatNode = makeFakeNode(f.binDir, "node-win", { version: "24.21.0", architecture: "x64", platform: "win32" });
      await rejects("RUNTIME_INTERPRETER_PLATFORM_MISMATCH", () => manager.inspectSource({ ...f.args, interpreterPath: wrongPlatNode }));

      await rejects("RUNTIME_ARCHITECTURE_UNSUPPORTED", () => manager.inspectSource({ ...f.args, architecture: "ia32" }));
    });

    await check("Hermes layered contract succeeds on both darwin/arm64 and darwin/x64 with Python 3.11-3.13 and rejects unsupported versions", async () => {
      for (const [arch, pyVersion] of [["arm64", "3.12.16"], ["x64", "3.11.9"]]) {
        const f = buildLayeredFixture(`hermes-${arch}`, "hermes", { arch, pyVersion });
        const authority = syntheticAuthority(f.base);
        const manager = createManagedPluginHostRuntimeManager({ ...f.options, activationAuthority: authority });
        const inspected = await manager.inspectSource(f.args);
        assert.equal(inspected.sourceVerified, true);
        assert.equal(inspected.interpreter.architecture, arch);
        assert.equal(inspected.interpreter.version, pyVersion);

        const candidate = await manager.prepareCandidate(f.args);
        assert.equal(fs.lstatSync(candidate.runtimeRoot).mode & 0o222, 0);
        const activated = await manager.activateCandidate({ backendId: "hermes", candidateId: candidate.candidateId, operationId: `hermes-${arch}` });
        assert.equal(activated.healthVerified, true);
        assert.equal(activated.candidate.candidateId, candidate.candidateId);
        assert.equal(activated.active.candidateId, candidate.candidateId);
      }

      const fBad = buildLayeredFixture("hermes-bad-py", "hermes", { arch: "x64", pyVersion: "3.10.14" });
      const manager = createManagedPluginHostRuntimeManager(fBad.options);
      await rejects("RUNTIME_INTERPRETER_VERSION_UNSUPPORTED", () => manager.inspectSource(fBad.args));
    });

    await check("Hermes generic editable finder normalization and Mach-O rpath/dylib audit reject external escapes without hardcoded filenames", async () => {
      assert.equal(hermesInputs.supportedArchitecture("arm64"), true);
      assert.equal(hermesInputs.supportedArchitecture("x64"), true);
      assert.equal(hermesInputs.supportedArchitecture("ia32"), false);
      assert.equal(hermesInputs.pythonMinorFor("3.11.9"), "3.11");
      assert.equal(hermesInputs.pythonMinorFor("3.12.16"), "3.12");
      assert.equal(hermesInputs.pythonMinorFor("3.13.2"), "3.13");
      assert.throws(() => hermesInputs.pythonMinorFor("3.10.14"), { code: "RUNTIME_INTERPRETER_VERSION_UNSUPPORTED" });

      // Generic editable finder normalization (arbitrary version, not hardcoded 0_21_4)
      const normRoot = path.join(root, "hermes-editable");
      const srcRoot = path.join(root, "hermes-orig-source");
      const site = path.join(normRoot, "venv/lib/python3.11/site-packages");
      fs.mkdirSync(srcRoot, { recursive: true, mode: 0o700 });
      write(path.join(site, "__editable___hermes_agent_0_99_1_finder.py"), `from pathlib import Path\nMAPPING: dict[str, str] = {'hermes_cli': '${srcRoot}/hermes_cli'}\n`);
      write(path.join(site, "__editable__.hermes_agent-0.99.1.pth"), `${srcRoot}\n`);
      const records = hermesInputs.normalizeEditableFinders(normRoot, srcRoot, "3.11", () => {});
      assert.equal(records.length, 2);
      const rewritten = fs.readFileSync(path.join(site, "__editable___hermes_agent_0_99_1_finder.py"), "utf8");
      assert.ok(rewritten.includes("_ROOT = Path(__file__).resolve().parents[4]"));
      assert.ok(!rewritten.includes(srcRoot));
      const rewrittenPth = fs.readFileSync(path.join(site, "__editable__.hermes_agent-0.99.1.pth"), "utf8");
      assert.ok(!rewrittenPth.includes(srcRoot));
      assert.ok(rewrittenPth.includes("../../../.."));

      // Mach-O audit: unused foreign rpath is stripped generically; active foreign rpath or external dylib is rejected
      const machRoot = path.join(root, "hermes-mach");
      const binPy = path.join(machRoot, "venv/bin/python");
      const dylib = path.join(machRoot, "venv/lib/libcustom.dylib");
      write(binPy, "fake-bin", 0o700);
      write(dylib, Buffer.from("cffaedfe00000000", "hex"), 0o600);

      const stripped = [];
      let foreignPresent = true;
      const rows = hermesInputs.auditNative(machRoot, binPy, () => {}, {
        parseMachFn: () => ({
          deps: ["/usr/lib/libSystem.B.dylib", "@loader_path/libcustom.dylib"],
          rpaths: foreignPresent ? ["/Users/runner/work/foreign"] : [],
        }),
        stripForeignRpathFn: (file, rpath) => {
          stripped.push({ file, rpath });
          foreignPresent = false;
        },
      });
      assert.equal(stripped.length, 1);
      assert.equal(stripped[0].rpath, "/Users/runner/work/foreign");
      assert.equal(rows.normalizedRpaths.length, 1);

      // Foreign rpath when not stripped => must reject with HERMES_NATIVE_RPATH_ESCAPE
      assert.throws(
        () => hermesInputs.auditNative(machRoot, binPy, () => {}, {
          parseMachFn: () => ({
            deps: ["@rpath/libmissing.dylib"],
            rpaths: ["/opt/homebrew/opt/foo/lib"],
          }),
        }),
        { code: "HERMES_NATIVE_RPATH_ESCAPE" }
      );

      // External non-system dylib dependency => must reject with HERMES_NATIVE_DEPENDENCY_ESCAPE
      assert.throws(
        () => hermesInputs.auditNative(machRoot, binPy, () => {}, {
          parseMachFn: () => ({
            deps: ["/opt/homebrew/lib/libssl.3.dylib"],
            rpaths: [],
          }),
        }),
        { code: "HERMES_NATIVE_DEPENDENCY_ESCAPE" }
      );
    });

    process.stdout.write(JSON.stringify({ status: "PASS", groups: results.length, cases: results }) + "\n");
  } finally {
    const unlock = dir => {
      try { fs.chmodSync(dir, 0o700); } catch {}
      try {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) unlock(full);
          else if (!entry.isSymbolicLink()) try { fs.chmodSync(full, 0o600); } catch {}
        }
      } catch {}
    };
    unlock(root);
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(err => {
  process.stderr.write((err && err.stack ? err.stack : String(err)) + "\n");
  process.exitCode = 1;
});
