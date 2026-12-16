"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const asar = require("@electron/asar");
const crypto = require("node:crypto");
const {
  checkInstalledDependencies,
  checkPackagedDependencies,
  checkPackagingInputs,
  productionPackages,
} = require("./release-package-checks.cjs");

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
};

(async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-release-checks-"));
  try {
    const backgrounds = require("./package-immersive-backgrounds.cjs");
    const ui = "app/manage-ui/dist";
    const projectDir = path.join(scratch, "videos");
    const output = path.join(projectDir, ui);
    fs.mkdirSync(path.join(output, "immersive"), { recursive: true });
    fs.writeFileSync(path.join(output, "glass-bg.mp4"), "base");
    for (const phase of [
      "offline",
      "starting",
      "idle",
      "waiting",
      "thinking",
      "tool",
      "responding",
      "error",
    ]) {
      fs.writeFileSync(
        path.join(output, "immersive", `${phase}.mp4`),
        phase === "thinking" ? "real" : "base",
      );
    }
    const files = [{ filter: ["app/**/*"] }];
    const packager = {
      projectDir,
      config: { files },
      info: {
        tempDirManager: {
          createTempDir: () => fs.mkdtempSync(path.join(scratch, "video-stage-")),
        },
      },
    };
    await backgrounds.default({ packager });
    await backgrounds.default({ packager });
    assert.equal(files.length, 2, "two architectures sharing a config must reuse one alias tree");
    assert.ok(files[0].filter.includes(`!${ui}/immersive/idle.mp4`));
    assert.ok(
      !files[0].filter.includes(`!${ui}/immersive/thinking.mp4`),
      "preserve a distinct same-size clip",
    );
    assert.ok(
      fs.lstatSync(path.join(output, "immersive/idle.mp4")).isFile(),
      "Vite output stays unchanged",
    );
    const videoStage = path.join(scratch, "video-archive");
    fs.cpSync(files[1].from, path.join(videoStage, files[1].to), {
      recursive: true,
      verbatimSymlinks: true,
    });
    fs.copyFileSync(
      path.join(output, "immersive/thinking.mp4"),
      path.join(videoStage, ui, "immersive/thinking.mp4"),
    );
    const videoArchive = path.join(scratch, "videos.asar");
    await asar.createPackage(videoStage, videoArchive);
    backgrounds.verifyPackagedBackgrounds(videoArchive);
    assert.equal(asar.extractFile(videoArchive, `${ui}/immersive/idle.mp4`).toString(), "base");
    assert.equal(asar.extractFile(videoArchive, `${ui}/immersive/thinking.mp4`).toString(), "real");

    const repo = path.join(scratch, "repo");
    writeJson(path.join(repo, "package-lock.json"), {
      packages: {
        "": { name: "fixture" },
        "node_modules/a": { version: "1.0.0" },
        "node_modules/b": { version: "2.0.0" },
        "node_modules/a/node_modules/c": { version: "1.0.0" },
        "node_modules/c": { version: "2.0.0", dev: true },
        "node_modules/tool": { version: "1.0.0", devOptional: true },
        "node_modules/native-darwin-arm64": {
          version: "1.0.0",
          optional: true,
          os: ["darwin"],
          cpu: ["arm64"],
        },
        "node_modules/native-linux-x64": {
          version: "1.0.0",
          optional: true,
          os: ["linux"],
          cpu: ["x64"],
        },
      },
    });
    assert.deepEqual(
      productionPackages(repo, { arch: "arm64" }).map((pkg) => pkg.key),
      [
        "node_modules/a",
        "node_modules/b",
        "node_modules/a/node_modules/c",
        "node_modules/native-darwin-arm64",
      ],
      "dev packages and other platforms' optional packages are not shipped",
    );

    // Preflight: the install behind electron-builder.
    assert.match(
      checkInstalledDependencies(repo, { arch: "arm64" })[0],
      /node_modules is missing/u,
    );
    const realModules = path.join(scratch, "real-node_modules");
    fs.mkdirSync(realModules);
    fs.symlinkSync(realModules, path.join(repo, "node_modules"));
    assert.match(
      checkInstalledDependencies(repo, { arch: "arm64" })[0],
      /symlink/u,
      "a symlinked node_modules must stop the build before electron-builder drops dependencies",
    );
    fs.unlinkSync(path.join(repo, "node_modules"));
    writeJson(path.join(repo, "node_modules/a/package.json"), { version: "1.0.0" });
    writeJson(path.join(repo, "node_modules/a/node_modules/c/package.json"), { version: "1.0.0" });
    assert.deepEqual(
      checkInstalledDependencies(repo, { arch: "arm64" }),
      ["node_modules/b is not installed; run `npm ci --ignore-scripts`"],
      "missing production packages are reported; a missing optional package is not",
    );
    writeJson(path.join(repo, "node_modules/b/package.json"), { version: "2.0.1" });
    assert.match(
      checkInstalledDependencies(repo, { arch: "arm64" })[0],
      /is 2\.0\.1 but the lockfile requires 2\.0\.0/u,
    );
    writeJson(path.join(repo, "node_modules/b/package.json"), { version: "2.0.0" });
    assert.deepEqual(checkInstalledDependencies(repo, { arch: "arm64" }), []);

    // afterPack: what the assembled App actually carries. Builder hoists the
    // nested c@1.0.0 to the top level of a production-only tree.
    const staging = path.join(scratch, "asar-staging");
    writeJson(path.join(staging, "node_modules/a/package.json"), { version: "1.0.0" });
    writeJson(path.join(staging, "node_modules/c/package.json"), { version: "1.0.0" });
    const resources = path.join(scratch, "Shoggoth.app", "Contents", "Resources");
    writeJson(
      path.join(resources, "app.asar.unpacked/node_modules/native-darwin-arm64/package.json"),
      { version: "1.0.0" },
    );
    await asar.createPackage(staging, path.join(resources, "app.asar"));
    const appPath = path.join(scratch, "Shoggoth.app");
    assert.deepEqual(
      checkPackagedDependencies(appPath, { repo, arch: "arm64" }),
      ["b@2.0.0 (node_modules/b) is missing from the App"],
      "a dropped transitive dependency fails the build",
    );
    // A separate App: @electron/asar caches each archive's header by path.
    writeJson(path.join(staging, "node_modules/b/package.json"), { version: "2.0.0" });
    const completeResources = path.join(scratch, "Complete.app", "Contents", "Resources");
    fs.cpSync(
      path.join(resources, "app.asar.unpacked"),
      path.join(completeResources, "app.asar.unpacked"),
      { recursive: true },
    );
    await asar.createPackage(staging, path.join(completeResources, "app.asar"));
    assert.deepEqual(
      checkPackagedDependencies(path.join(scratch, "Complete.app"), { repo, arch: "arm64" }),
      [],
    );

    const sdk = "@anthropic-ai/claude-agent-sdk";
    const sdkVersion = "0.3.329";
    const sdkRepo = path.join(scratch, "sdk-repo");
    const cliPackages = [`${sdk}-darwin-arm64`, `${sdk}-darwin-x64`];
    const lockedPackages = {
      "": { dependencies: { [sdk]: sdkVersion, consumer: "1.0.0" } },
      [`node_modules/${sdk}`]: {
        version: sdkVersion,
        peerDependencies: { "@anthropic-ai/sdk": "1.0.0" },
        optionalDependencies: Object.fromEntries(cliPackages.map((name) => [name, sdkVersion])),
      },
      "node_modules/@anthropic-ai/sdk": {
        version: "1.0.0",
        peer: true,
        dependencies: { shared: "1.0.0", "peer-leaf": "1.0.0" },
      },
      "node_modules/consumer": { version: "1.0.0", dependencies: { shared: "1.0.0" } },
      "node_modules/shared": { version: "1.0.0" },
      "node_modules/peer-leaf": { version: "1.0.0" },
    };
    for (const [index, arch] of ["arm64", "x64"].entries()) {
      lockedPackages[`node_modules/${cliPackages[index]}`] = {
        version: sdkVersion,
        optional: true,
        os: ["darwin"],
        cpu: [arch],
      };
    }
    writeJson(path.join(sdkRepo, "package-lock.json"), { packages: lockedPackages });
    const sdkStaging = path.join(scratch, "sdk-staging");
    writeJson(path.join(sdkStaging, "node_modules", sdk, "package.json"), { version: sdkVersion });
    writeJson(path.join(sdkStaging, "node_modules/consumer/package.json"), { version: "1.0.0" });
    const missingSharedApp = path.join(scratch, "MissingShared.app");
    const missingSharedResources = path.join(missingSharedApp, "Contents/Resources");
    await asar.createPackage(sdkStaging, path.join(missingSharedResources, "app.asar"));
    assert.deepEqual(
      checkPackagedDependencies(missingSharedApp, { repo: sdkRepo, arch: "arm64" }),
      ["shared@1.0.0 (node_modules/shared) is missing from the App"],
    );
    const sdkApp = path.join(scratch, "ClaudeSdk.app");
    const sdkResources = path.join(sdkApp, "Contents/Resources");
    writeJson(path.join(sdkStaging, "node_modules/shared/package.json"), { version: "1.0.0" });
    await asar.createPackage(sdkStaging, path.join(sdkResources, "app.asar"));
    for (const arch of ["arm64", "x64"]) {
      assert.deepEqual(checkPackagedDependencies(sdkApp, { repo: sdkRepo, arch }), []);
    }
    const leakedCli = cliPackages[1];
    const unpacked = path.join(sdkResources, "app.asar.unpacked/node_modules");
    writeJson(path.join(unpacked, leakedCli, "package.json"), { version: sdkVersion });
    writeJson(path.join(unpacked, "peer-leaf/package.json"), { version: "1.0.0" });
    assert.deepEqual(checkPackagedDependencies(sdkApp, { repo: sdkRepo, arch: "arm64" }), [
      `${leakedCli}@${sdkVersion} must be excluded from the App`,
      "peer-leaf@1.0.0 must be excluded from the App",
    ]);

    // The former sidecar gate now proves retired resources cannot re-enter a build.
    const inputs = path.join(scratch, "inputs");
    fs.mkdirSync(path.join(inputs, "schemas"), { recursive: true });
    fs.mkdirSync(path.join(inputs, "resources"), { recursive: true });
    fs.cpSync(
      path.join(__dirname, "../resources/external-plugin-adapters"),
      path.join(inputs, "resources/external-plugin-adapters"),
      { recursive: true },
    );
    assert.deepEqual(checkPackagingInputs(inputs), []);
    const staleContracts = [
      "hermes/mcp-tools.json",
      "openclaw/mcp-tools.json",
      "hermes/__init__.py",
      "openclaw/index.mjs",
    ];
    for (const relative of staleContracts) {
      const target = path.join(inputs, "resources/external-plugin-adapters", relative);
      const original = fs.readFileSync(target, "utf8");
      const stale = original.replace(
        /(serviceProtocolVersion(?:\\?"\s*:\s*|!==))\d+/u,
        (_, prefix) => `${prefix}999`,
      );
      assert.notEqual(stale, original, `fixture must change ${relative}`);
      fs.writeFileSync(target, stale);
      assert.ok(checkPackagingInputs(inputs).includes(`${relative}: MCP connector contract stale`));
      fs.writeFileSync(target, original);
    }
    for (const retired of [
      "open-connector",
      "open-connector-runtime",
      "shoggoth-skills/shoggoth-plugin-authoring",
    ]) {
      const target = path.join(inputs, "resources", retired);
      fs.mkdirSync(target, { recursive: true });
      assert.match(checkPackagingInputs(inputs).join("\n"), /retired platform resource shipped/u);
      fs.rmSync(target, { recursive: true });
    }
    fs.writeFileSync(path.join(inputs, "resources/.env"), "PLACEHOLDER=true\n");
    assert.match(checkPackagingInputs(inputs).join("\n"), /PRIVATE_KEY_MATERIAL_FOUND/u);
    fs.rmSync(path.join(inputs, "resources/.env"));
    const { checkPackagedConnector } = require("./connector-package-checks.cjs");
    const retiredApp = path.join(scratch, "Retired.app"),
      retiredResources = path.join(retiredApp, "Contents/Resources");
    fs.mkdirSync(path.join(retiredResources, "open-connector"), { recursive: true });
    await assert.rejects(checkPackagedConnector(retiredApp), /retired platform resource shipped/u);
    fs.rmSync(path.join(retiredResources, "open-connector"), { recursive: true });
    fs.mkdirSync(path.join(retiredResources, "legal"), { recursive: true });
    fs.writeFileSync(
      path.join(retiredResources, "legal/release-sbom.cdx.json"),
      JSON.stringify({ components: [{ name: "@oomol-lab/open-connector" }] }),
    );
    await assert.rejects(checkPackagedConnector(retiredApp), /retired OpenConnector dependency/u);
    fs.writeFileSync(
      path.join(retiredResources, "legal/release-sbom.cdx.json"),
      JSON.stringify({ components: [] }),
    );
    assert.deepEqual(await checkPackagedConnector(retiredApp), {
      retired: true,
      resourcesAbsent: true,
    });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log("Release package checks unit: PASS");
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
