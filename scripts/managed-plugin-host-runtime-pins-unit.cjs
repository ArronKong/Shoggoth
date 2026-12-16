"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");

const {
  createManagedPluginHostRuntimeManager,
  createManagedHostRuntimeAuthority,
  snapshotRuntimeTree,
  hashFile,
  nodeEngineSupported,
  pythonEngineSupported,
  patchedTreeDigest,
  defaultInputPins,
  resolvePinFromCatalog,
  validatePin,
} = require("../app/managed-plugin-host-runtime");
const {
  resolveManagedHermesProductInputs,
  _test: hermesTest,
} = require("../app/managed-hermes-product-inputs");
const {
  resolveManagedOpenClawProductInputs,
} = require("../app/managed-openclaw-product-inputs");

const REPO = path.resolve(__dirname, "..");
const PATCHES_ROOT = path.join(REPO, "resources", "external-plugin-host-patches");
const HEX = /^[a-f0-9]{64}$/;
const sha = value => crypto.createHash("sha256").update(value).digest("hex");

function writeFile(file, content, mode = 0o600) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode });
}

function loosenAndRemove(dir) {
  if (!fs.existsSync(dir)) return;
  const loosen = target => {
    const stat = fs.lstatSync(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return;
    fs.chmodSync(target, 0o700);
    for (const name of fs.readdirSync(target)) {
      const child = path.join(target, name);
      if (fs.lstatSync(child).isDirectory() && !fs.lstatSync(child).isSymbolicLink()) loosen(child);
    }
  };
  loosen(dir);
  fs.rmSync(dir, { recursive: true, force: true });
}

test("unified runtime pin catalog is single source of truth with darwin-arm64 and darwin-x64 coverage", () => {
  assert.equal(fs.existsSync(path.join(REPO, "app", "managed-plugin-host-runtime-pins.json")), true);
  assert.equal(fs.existsSync(path.join(REPO, "app", "managed-openclaw-runtime-pins.json")), false);
  assert.equal(fs.existsSync(path.join(REPO, "app", "managed-hermes-runtime-pins.json")), false);

  const catalog = defaultInputPins();
  assert.equal(catalog.version, 2);
  assert.deepEqual(Object.keys(catalog.catalog).sort(), ["hermes", "openclaw"]);

  for (const backendId of ["openclaw", "hermes"]) {
    const hostCatalog = catalog.catalog[backendId];
    assert.equal(typeof hostCatalog.defaultHostVersion, "string");
    assert.ok(hostCatalog.defaultHostVersion.length > 0);
    for (const architecture of ["arm64", "x64"]) {
      const targetKey = `darwin-${architecture}`;
      assert.ok(hostCatalog.targets[targetKey], `missing ${backendId} target ${targetKey}`);
      const pin = resolvePinFromCatalog(catalog, {
        backendId,
        architecture,
        platform: "darwin",
        hostVersion: hostCatalog.defaultHostVersion,
      });
      validatePin(pin, backendId, { architecture, platform: "darwin", hostVersion: hostCatalog.defaultHostVersion });
      assert.equal(pin.inputTreeSha256, undefined, "static machine-local inputTreeSha256 must not be pinned");
      assert.equal(pin.dependencyTreeSha256, undefined, "static machine-local dependencyTreeSha256 must not be pinned");
      assert.equal(pin.outputTreeSha256, undefined, "static machine-local outputTreeSha256 must not be pinned");

      assert.ok(pin.interpreter.allowlist.length >= 1);
      for (const entry of pin.interpreter.allowlist) {
        assert.match(entry.sha256, HEX);
        if (backendId === "openclaw") {
          assert.equal(nodeEngineSupported(entry.version), true, `unsupported OpenClaw Node version ${entry.version}`);
        } else {
          assert.equal(pythonEngineSupported(entry.version), true, `unsupported Hermes Python version ${entry.version}`);
        }
      }
    }
  }
});

test("every referenced patch payload in resources/external-plugin-host-patches matches catalog digests", () => {
  const catalog = defaultInputPins();
  let checkedPins = 0;

  for (const [backendId, hostCatalog] of Object.entries(catalog.catalog)) {
    for (const [targetKey, versions] of Object.entries(hostCatalog.targets)) {
      const [platform, architecture] = targetKey.split("-");
      for (const [hostVersion, pin] of Object.entries(versions)) {
        checkedPins += 1;
        validatePin(pin, backendId, { platform, architecture, hostVersion });

        const payloadRoot = path.join(PATCHES_ROOT, pin.payloadRelative);
        assert.equal(fs.existsSync(payloadRoot), true, `missing payload directory ${pin.payloadRelative}`);
        assert.equal(snapshotRuntimeTree(payloadRoot).sha256, pin.payloadTreeSha256,
          `payloadTreeSha256 mismatch for ${backendId}/${targetKey}/${hostVersion}`);

        const manifestPath = path.join(payloadRoot, pin.manifestFile);
        assert.equal(hashFile(manifestPath), pin.payloadManifestSha256,
          `payloadManifestSha256 mismatch for ${backendId}/${targetKey}/${hostVersion}`);

        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        assert.equal(manifest.version, 1);
        if (backendId === "openclaw") {
          assert.equal(manifest.package, "openclaw");
          assert.equal(manifest.packageVersion, pin.hostVersion);
        } else {
          assert.equal(manifest.host, "hermes");
          assert.equal(manifest.sourceCommit, pin.hostVersion);
          assert.ok(pin.selectionPayloadRelative);
          const selManifest = path.join(PATCHES_ROOT, pin.selectionPayloadRelative, "manifest.json");
          assert.equal(hashFile(selManifest), pin.selectionPayloadManifestSha256,
            `selectionPayloadManifestSha256 mismatch for ${backendId}/${targetKey}/${hostVersion}`);
        }

        for (const notice of pin.licenseFiles) {
          const noticePath = path.join(payloadRoot, notice.path);
          assert.equal(hashFile(noticePath), notice.sha256,
            `license file ${notice.path} digest mismatch in ${pin.payloadRelative}`);
        }
      }
    }
  }
  assert.ok(checkedPins >= 4, "expected at least 4 catalog entries across openclaw/hermes and arm64/x64");
});

test("darwin-arm64 and darwin-x64 pass inspectSource, prepareCandidate, and activateCandidate with layered verification and dynamic attestation", async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-multiarch-catalog-")));
  fs.chmodSync(root, 0o700);
  try {
    for (const backendId of ["openclaw", "hermes"]) {
      for (const architecture of ["arm64", "x64"]) {
        const base = path.join(root, `${backendId}-${architecture}`);
        const source = path.join(base, "source");
        const resources = path.join(base, "resources");
        const stateDir = path.join(base, "state");
        const dataRoot = path.join(base, "data");
        fs.mkdirSync(source, { recursive: true, mode: 0o700 });
        fs.mkdirSync(dataRoot, { recursive: true, mode: 0o700 });

        const hostVersion = backendId === "openclaw" ? "2026.9.9" : "c7c2df1a536d62b45fda8907bb1898981721794d";
        const payloadRelative = `${backendId}/fixture-${architecture}`;
        const payload = path.join(resources, payloadRelative);
        const license = "Apache-2.0 synthetic fixture license\n";
        writeFile(path.join(source, "LICENSE"), license);
        writeFile(path.join(payload, "LICENSE"), license);

        const identityFile = backendId === "openclaw" ? "package.json" : "pyproject.toml";
        const entryRelative = backendId === "openclaw" ? "openclaw.mjs" : "hermes_cli/main.py";
        const dependencyPath = backendId === "openclaw" ? "node_modules" : "venv";
        writeFile(
          path.join(source, identityFile),
          backendId === "openclaw"
            ? JSON.stringify({ name: "openclaw", version: hostVersion, engines: { node: ">=24.16.0 <25 || >=26.1.0" } })
            : '[project]\nname = "hermes"\nrequires-python = ">=3.11,<3.14"\n',
        );
        const entryOriginal = "const MODE = 'original';\n";
        const entryPatched = "const MODE = 'patched';\n";
        writeFile(path.join(source, entryRelative), entryOriginal);
        writeFile(path.join(source, dependencyPath, "pkg.txt"), `dep-${architecture}-v1\n`);

        let interpreterPath;
        if (backendId === "openclaw") {
          interpreterPath = path.join(base, "bin", `node-${architecture}`);
          writeFile(
            interpreterPath,
            `#!/bin/sh\necho '{"version":"24.21.0","architecture":"${architecture}","platform":"darwin"}'\n`,
            0o700,
          );
        } else {
          writeFile(path.join(source, "venv", "pyvenv.cfg"), "include-system-site-packages = false\n");
          writeFile(path.join(source, "hermes_cli", "web_dist", "index.html"), "<!doctype html>ok");
          const realPython = path.join(source, "python", "bin", "python3.11");
          writeFile(
            realPython,
            `#!/bin/sh\nROOT="$(cd "$(dirname "$0")/../.." && pwd)"\necho "{\\"version\\":\\"3.11.15\\",\\"architecture\\":\\"${architecture}\\",\\"platform\\":\\"darwin\\",\\"prefix\\":\\"$ROOT/venv\\",\\"basePrefix\\":\\"$ROOT/python\\",\\"paths\\":[\\"$ROOT\\"],\\"uvicorn\\":true}"\n`,
            0o700,
          );
          interpreterPath = path.join(source, "venv", "bin", "python");
          fs.mkdirSync(path.dirname(interpreterPath), { recursive: true, mode: 0o700 });
          fs.symlinkSync("../../python/bin/python3.11", interpreterPath);
        }

        const manifestFile = "manifest.json";
        const manifest = backendId === "openclaw"
          ? {
              version: 1,
              package: "openclaw",
              packageVersion: hostVersion,
              files: [{
                path: entryRelative,
                beforeSha256: sha(entryOriginal),
                afterSha256: sha(entryPatched),
                edits: [{ before: "'original'", after: "'patched'" }],
              }],
              newFiles: [],
              dependencies: [],
            }
          : {
              version: 1,
              host: "hermes",
              sourceCommit: hostVersion,
              files: [{
                path: entryRelative,
                originalSha256: sha(entryOriginal),
                patchedSha256: sha(entryPatched),
              }],
            };
        if (backendId === "hermes") writeFile(path.join(payload, "patched", entryRelative), entryPatched);
        writeFile(path.join(payload, manifestFile), JSON.stringify(manifest));

        const interpreterSha = hashFile(fs.realpathSync(interpreterPath));
        const pin = {
          version: 2,
          backendId,
          platform: "darwin",
          architecture,
          hostVersion,
          payloadTreeSha256: snapshotRuntimeTree(payload).sha256,
          payloadManifestSha256: hashFile(path.join(payload, manifestFile)),
          identityFile,
          identityFileSha256: hashFile(path.join(source, identityFile)),
          dependencyPath,
          entryRelative,
          payloadRelative,
          manifestFile,
          licenseFiles: [{ path: "LICENSE", sha256: sha(license) }],
          interpreter: {
            platform: "darwin",
            architecture,
            allowlist: [{ version: backendId === "openclaw" ? "24.21.0" : "3.11.15", sha256: interpreterSha }],
          },
        };
        const inputPins = {
          version: 2,
          catalog: {
            [backendId]: {
              defaultHostVersion: hostVersion,
              targets: { [`darwin-${architecture}`]: { [hostVersion]: pin } },
            },
          },
        };

        let spawnedIdentity = null;
        const bind = ctx => ({ backendId: ctx.backendId, operationId: ctx.operationId, dataRoot });
        const controller = {
          async inspectWriter(ctx) {
            return {
              backendId: ctx.backendId,
              dataRoot,
              ownership: spawnedIdentity ? "managed" : "absent",
              identity: spawnedIdentity,
            };
          },
          async acquireDrain(ctx) {
            const leaseNonce = crypto.randomBytes(32).toString("hex");
            return {
              async assertValid() { return { ...bind(ctx), leaseNonce, expiresAt: Date.now() + 30000 }; },
              async release() {},
            };
          },
          async assertIdle(ctx) { return { ...bind(ctx), complete: true, running: 0, queued: 0 }; },
          async stopWriter() { spawnedIdentity = null; },
          async claimExclusiveDataFence(ctx) {
            return {
              async assertValid() { return { ...bind(ctx), exclusive: true, fenceNonce: ctx.nonce }; },
              async release() {},
            };
          },
          async startPaused(ctx) {
            spawnedIdentity = { pid: process.pid, startIdentity: "synthetic-start", nonce: ctx.nonce };
            return spawnedIdentity;
          },
          async waitHealthy(ctx) {
            return {
              ...bind(ctx),
              identity: spawnedIdentity,
              runtimeTreeSha256: ctx.candidate.runtimeTreeSha256,
              selectionSupported: true,
              adapterGeneration: "fixture-v1",
              paused: true,
            };
          },
          async resume(ctx) {
            return {
              ...bind(ctx),
              identity: spawnedIdentity,
              runtimeTreeSha256: ctx.candidate.runtimeTreeSha256,
              selectionSupported: true,
              adapterGeneration: "fixture-v1",
              paused: false,
            };
          },
          async failClosed() { spawnedIdentity = null; },
          async abortAndWait(ctx) { spawnedIdentity = null; return { ...bind(ctx), complete: true }; },
        };

        const manager = createManagedPluginHostRuntimeManager({
          stateDir,
          resourcesRoot: resources,
          inputPins,
          platform: "darwin",
          activationAuthority: createManagedHostRuntimeAuthority(controller),
        });
        const args = { backendId, sourceRoot: source, interpreterPath, architecture, platform: "darwin", hostVersion };

        const inspected = await manager.inspectSource(args);
        assert.equal(inspected.sourceVerified, true);
        assert.equal(inspected.architecture, architecture);
        assert.equal(inspected.platform, "darwin");

        const candidate = await manager.prepareCandidate(args);
        assert.equal(candidate.architecture, architecture);
        assert.equal(candidate.runtimeTreeSha256, inspected.outputTreeSha256);
        assert.equal(fs.lstatSync(candidate.runtimeRoot).mode & 0o222, 0);

        const activated = await manager.activateCandidate({
          backendId,
          candidateId: candidate.candidateId,
          operationId: `activate-${backendId}-${architecture}`,
        });
        assert.equal(activated.healthVerified, true);
        assert.equal(manager.getActive(backendId).candidateId, candidate.candidateId);

        // Benign dependency update seals a new immutable candidate dynamically.
        writeFile(path.join(source, dependencyPath, "pkg.txt"), `dep-${architecture}-v2\n`);
        const updated = await manager.prepareCandidate(args);
        assert.notEqual(updated.candidateId, candidate.candidateId);
        assert.notEqual(updated.dependencyTreeSha256, candidate.dependencyTreeSha256);

        // Modified host source file fails closed.
        writeFile(path.join(source, entryRelative), "tampered\n");
        await assert.rejects(() => manager.prepareCandidate(args), e => e.code === "RUNTIME_PATCH_SOURCE_MISMATCH");
        writeFile(path.join(source, entryRelative), entryOriginal);

        // Unallowlisted interpreter binary fails closed.
        const rogueInterpreter = path.join(base, "bin", `rogue-${architecture}`);
        writeFile(rogueInterpreter, "#!/bin/sh\necho rogue\n", 0o700);
        await assert.rejects(
          () => manager.inspectSource({ ...args, interpreterPath: rogueInterpreter }),
          e => e.code === "RUNTIME_INTERPRETER_HASH_MISMATCH",
        );

        // Escaping symlink fails closed.
        const escapeLink = path.join(source, "escape-link");
        fs.symlinkSync(process.execPath, escapeLink);
        await assert.rejects(() => manager.inspectSource(args), e => e.code === "RUNTIME_LINK_ESCAPE");
        fs.unlinkSync(escapeLink);
      }
    }
  } finally {
    loosenAndRemove(root);
  }
});

test("product input discovery supports both arm64 and x64 for OpenClaw and Hermes", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-discovery-")));
  fs.chmodSync(root, 0o700);
  try {
    // Hermes discovery
    const hermesSource = path.join(root, ".hermes", "hermes-agent");
    for (const dir of [".git", "venv/bin", ".hermes-runtime/python", "hermes_cli/web_dist"]) {
      fs.mkdirSync(path.join(hermesSource, dir), { recursive: true, mode: 0o700 });
    }
    writeFile(path.join(hermesSource, "venv/bin/python"), "#!/bin/sh\n", 0o700);
    writeFile(path.join(hermesSource, "hermes_cli/main.py"), "# entry\n");
    writeFile(path.join(hermesSource, "hermes_cli/web_dist/index.html"), "<!doctype html>");

    for (const architecture of ["arm64", "x64"]) {
      const resolved = resolveManagedHermesProductInputs({
        homeDir: root,
        architecture,
        runtimePath: "",
        hermesBin: "hermes",
      });
      assert.equal(resolved.sourceRoot, hermesSource);
      assert.equal(resolved.architecture, architecture);
    }
    assert.throws(
      () => resolveManagedHermesProductInputs({ homeDir: root, architecture: "ia32", runtimePath: "" }),
      e => e.code === "MANAGED_HERMES_LOCAL_RUNTIME_UNAVAILABLE",
    );

    // OpenClaw discovery
    const openclawRoot = path.join(root, "openclaw");
    const entry = path.join(openclawRoot, "openclaw.mjs");
    const launcher = path.join(root, "bin", "openclaw");
    writeFile(entry, "console.log('ok');\n", 0o700);
    writeFile(launcher, `#!/bin/sh\nexec '${process.execPath}' '${entry}' "$@"\n`, 0o700);
    const nodeVersion = resolvePinFromCatalog(defaultInputPins(), { backendId: "openclaw", architecture: "x64" }).interpreter.allowlist[0].version;
    const nodeBin = path.join(root, ".local", "share", "node", `v${nodeVersion}`, "bin", "node");
    fs.mkdirSync(path.dirname(nodeBin), { recursive: true, mode: 0o700 });
    fs.symlinkSync(process.execPath, nodeBin);

    for (const architecture of ["arm64", "x64"]) {
      const resolved = resolveManagedOpenClawProductInputs({
        openclawBin: launcher,
        homeDir: root,
        runtimePath: "",
        architecture,
      });
      assert.equal(resolved.sourceRoot, openclawRoot);
      assert.equal(resolved.architecture, architecture);
    }
  } finally {
    loosenAndRemove(root);
  }
});

test("general Mach-O rpath sanitization strips arbitrary foreign build-machine rpaths, ad-hoc signs, and enforces zero escapes", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sg-macho-sanitize-")));
  fs.chmodSync(root, 0o700);
  try {
    const executable = path.join(root, "python", "bin", "python3.11");
    const dylibA = path.join(root, "venv", "lib", "python3.11", "site-packages", "pkgA", "libfoo.dylib");
    const dylibB = path.join(root, "venv", "lib", "python3.11", "site-packages", "pkgB", "libbar.dylib");
    const internalDep = path.join(root, "venv", "lib", "python3.11", "site-packages", "pkgA", "libhelper.dylib");

    // Write valid 64-bit Mach-O magic header (0xcffaedfe) for synthetic Mach-O files.
    const machoHeader = Buffer.from("cffaedfe00000000", "hex");
    writeFile(executable, machoHeader, 0o700);
    writeFile(dylibA, machoHeader, 0o600);
    writeFile(dylibB, machoHeader, 0o600);
    writeFile(internalDep, machoHeader, 0o600);

    const state = new Map([
      [executable, { deps: ["/usr/lib/libSystem.B.dylib"], rpaths: ["@executable_path/../lib"] }],
      [dylibA, {
        deps: ["/usr/lib/libSystem.B.dylib", "@rpath/libhelper.dylib"],
        rpaths: ["@loader_path", "/Users/runner/work/arbitrary-ci/build/deps/lib", "/opt/buildbot/x64/lib"],
      }],
      [dylibB, {
        deps: ["/usr/lib/libSystem.B.dylib"],
        rpaths: ["/Users/builder/wheelhouse/darwin-x64/lib"],
      }],
      [internalDep, { deps: ["/usr/lib/libSystem.B.dylib"], rpaths: [] }],
    ]);

    const deleted = [];
    const signed = [];
    const tools = {
      parseMach: file => ({ deps: [...state.get(file).deps], rpaths: [...state.get(file).rpaths] }),
      deleteRpath: (file, rpath) => {
        deleted.push({ file, rpath });
        state.get(file).rpaths = state.get(file).rpaths.filter(item => item !== rpath);
        fs.appendFileSync(file, Buffer.from([1]));
      },
      codesign: file => {
        signed.push(file);
        fs.appendFileSync(file, Buffer.from([2]));
      },
    };

    const sanitized = hermesTest.sanitizeNativeRpaths(root, executable, () => {}, tools);
    assert.equal(sanitized.length, 2);
    assert.deepEqual(
      deleted.map(item => item.rpath).sort(),
      [
        "/Users/builder/wheelhouse/darwin-x64/lib",
        "/Users/runner/work/arbitrary-ci/build/deps/lib",
        "/opt/buildbot/x64/lib",
      ],
    );
    assert.deepEqual(signed.sort(), [dylibA, dylibB].sort());
    // Internal @loader_path rpath is preserved.
    assert.deepEqual(state.get(dylibA).rpaths, ["@loader_path"]);

    // auditNative passes with zero escapes after sanitization.
    const audited = hermesTest.auditNative(root, executable, () => {}, tools);
    assert.equal(audited.length, 4);

    // Escaping native dylib dependency still fails closed.
    state.get(dylibB).deps.push("/opt/homebrew/opt/openssl/lib/libssl.3.dylib");
    assert.throws(
      () => hermesTest.auditNative(root, executable, () => {}, tools),
      e => e.code === "HERMES_NATIVE_DEPENDENCY_ESCAPE",
    );

    // Unstripped foreign rpath still fails closed.
    state.get(dylibB).deps.pop();
    state.get(dylibB).rpaths.push("/Users/foreign/escape/lib");
    assert.throws(
      () => hermesTest.auditNative(root, executable, () => {}, tools),
      e => e.code === "HERMES_NATIVE_RPATH_ESCAPE",
    );
  } finally {
    loosenAndRemove(root);
  }
});
