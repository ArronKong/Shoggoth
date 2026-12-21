"use strict";
(async () => {
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");

  const {
    buildCodesignArgs,
    buildNestedCodesignArgs,
    electronHelperBundles,
    isMachOFile,
    listNativeNodeModules,
    nestedHostOptionalDependencyPaths,
    writeReleaseMarker,
    shouldSignMachO,
    inspectCodeSignature,
  } = require("./adhoc-sign.cjs");

  const {
    macSigningPolicy,
    resolveMacSigning,
    verifyMacAppSigning,
  } = require("./macos-release-signing.cjs");

  const expectedFingerprint = "A".repeat(40);
  const otherFingerprint = "B".repeat(40);
  const oldFingerprint = "C".repeat(40);
  const expectedName = "Developer ID Application: Arron Kong (MK3JHXWR7H)";
  const identityListing = [
    "  1) " + expectedFingerprint + ' "' + expectedName + '"',
    "  2) " + otherFingerprint + ' "Developer ID Application: Another Team (AB12345678)"',
    "  3) " + oldFingerprint + ' "Shoggoth Internal Signing"',
    "     3 valid identities found",
  ].join("\n");
  const keychain = "/tmp/release.keychain-db";
  const listIdentities = (file, args) => {
    assert.equal(file, "/usr/bin/security");
    assert.deepEqual(args, ["find-identity", "-v", "-p", "codesigning"]);
    return identityListing;
  };
  assert.deepEqual(resolveMacSigning({}, listIdentities), {
    mode: "developer-id",
    distribution: "internal",
    identity: expectedFingerprint,
    keychainPath: undefined,
    timestamp: false,
  });
  assert.deepEqual(
    resolveMacSigning(
      {
        SHOGGOTH_CODESIGN_IDENTITY: expectedFingerprint.toLowerCase(),
        SHOGGOTH_RELEASE_DISTRIBUTION: "official",
        SHOGGOTH_CODESIGN_KEYCHAIN: keychain,
      },
      (file, args) => {
        assert.equal(file, "/usr/bin/security");
        assert.deepEqual(args, ["find-identity", "-v", "-p", "codesigning", keychain]);
        return identityListing;
      },
    ),
    {
      mode: "developer-id",
      distribution: "official",
      identity: expectedFingerprint,
      keychainPath: keychain,
      timestamp: true,
    },
  );
  assert.throws(
    () => resolveMacSigning({}, () => "     0 valid identities found"),
    /Expected one valid signing identity/u,
  );
  assert.throws(
    () => resolveMacSigning({ SHOGGOTH_CODESIGN_IDENTITY: otherFingerprint }, listIdentities),
    /Expected one valid signing identity/u,
  );
  assert.throws(
    () => resolveMacSigning({ SHOGGOTH_CODESIGN_IDENTITY: oldFingerprint }, listIdentities),
    /Expected one valid signing identity/u,
  );
  assert.throws(
    () =>
      resolveMacSigning(
        {},
        () => identityListing + "\n  4) " + "D".repeat(40) + ' "' + expectedName + '"',
      ),
    /Expected one valid signing identity/u,
  );
  assert.throws(
    () => macSigningPolicy({ SHOGGOTH_CODESIGN_MODE: "local" }),
    /upgrade packages require/u,
  );
  assert.throws(
    () => macSigningPolicy({ SHOGGOTH_CODESIGN_MODE: "adhoc" }),
    /upgrade packages require/u,
  );
  const isolatedPreview = { SHOGGOTH_ISOLATED_PREVIEW: "1", SHOGGOTH_CODESIGN_MODE: "adhoc" };
  assert.deepEqual(
    resolveMacSigning(isolatedPreview, () => assert.fail("an isolated preview uses no keychain")),
    {
      mode: "adhoc",
      distribution: "internal",
      identity: "-",
      timestamp: false,
    },
  );
  assert.throws(
    () => macSigningPolicy({ ...isolatedPreview, SHOGGOTH_RELEASE_DISTRIBUTION: "official" }),
    TypeError,
  );

  assert.equal(typeof buildCodesignArgs, "function", "签名脚本必须导出可测试的参数构造器");

  assert.deepEqual(
    buildCodesignArgs({
      appPath: "/tmp/Shoggoth.app",
      entitlementsPath: "/repo/build/entitlements.mac.plist",
      identity: "-",
    }),
    [
      "--force",
      "--deep",
      "--options",
      "runtime",
      "--timestamp=none",
      "--entitlements",
      "/repo/build/entitlements.mac.plist",
      "--sign",
      "-",
      "/tmp/Shoggoth.app",
    ],
  );

  assert.deepEqual(
    buildCodesignArgs({
      appPath: "/tmp/Shoggoth.app",
      entitlementsPath: "/repo/build/entitlements.mac.plist",
      identity: "Developer ID Application: Shoggoth (TEAMID)",
      keychainPath: "/tmp/release.keychain-db",
      timestamp: true,
    }),
    [
      "--force",
      "--deep",
      "--options",
      "runtime",
      "--timestamp",
      "--entitlements",
      "/repo/build/entitlements.mac.plist",
      "--keychain",
      "/tmp/release.keychain-db",
      "--sign",
      "Developer ID Application: Shoggoth (TEAMID)",
      "/tmp/Shoggoth.app",
    ],
  );

  assert.deepEqual(
    buildNestedCodesignArgs({
      targetPath: "/tmp/addon.node",
      identity: "Developer ID Application: Shoggoth (TEAMID)",
      keychainPath: "/tmp/release.keychain-db",
      timestamp: true,
    }),
    [
      "--force",
      "--options",
      "runtime",
      "--timestamp",
      "--keychain",
      "/tmp/release.keychain-db",
      "--sign",
      "Developer ID Application: Shoggoth (TEAMID)",
      "/tmp/addon.node",
    ],
  );

  const electronRoot = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-sign-electron-"));
  try {
    const appPath = path.join(electronRoot, "Shoggoth.app");
    const frameworks = path.join(appPath, "Contents", "Frameworks");
    const renderer = path.join(frameworks, "Shoggoth Helper (Renderer).app");
    const gpu = path.join(frameworks, "Shoggoth Helper (GPU).app");
    fs.mkdirSync(gpu, { recursive: true });
    assert.throws(() => electronHelperBundles(appPath), /Renderer Helper bundle missing/);
    fs.mkdirSync(renderer);
    fs.mkdirSync(path.join(frameworks, "Vendor Helper (Renderer).app"));
    assert.deepEqual(electronHelperBundles(appPath), [gpu, renderer]);
    assert.deepEqual(
      buildNestedCodesignArgs({
        targetPath: renderer,
        identity: "Developer ID Application: Shoggoth (TEAMID)",
        entitlementsPath: "/repo/build/entitlements.mac.plist",
        keychainPath: "/tmp/release.keychain-db",
        timestamp: true,
      }),
      [
        "--force",
        "--options",
        "runtime",
        "--timestamp",
        "--entitlements",
        "/repo/build/entitlements.mac.plist",
        "--keychain",
        "/tmp/release.keychain-db",
        "--sign",
        "Developer ID Application: Shoggoth (TEAMID)",
        renderer,
      ],
    );
  } finally {
    fs.rmSync(electronRoot, { recursive: true, force: true });
  }

  const nativeRoot = path.join(__dirname, ".adhoc-sign-native-fixture");
  try {
    fs.mkdirSync(path.join(nativeRoot, "nested"), { recursive: true });
    fs.writeFileSync(path.join(nativeRoot, "nested", "runtime.node"), "fixture");
    fs.writeFileSync(path.join(nativeRoot, "nested", "ignore.dylib"), "fixture");
    assert.deepEqual(listNativeNodeModules(nativeRoot), [
      path.join(nativeRoot, "nested", "runtime.node"),
    ]);
  } finally {
    fs.rmSync(nativeRoot, { recursive: true, force: true });
  }

  assert.deepEqual(nestedHostOptionalDependencyPaths("/tmp/Shoggoth.app"), [
    "/tmp/Shoggoth.app/Contents/Resources/app.asar.unpacked/node_modules/@trycua/cua-driver/node_modules",
    "/tmp/Shoggoth.app/Contents/Resources/app.asar.unpacked/node_modules/@ubjs/node/node_modules",
  ]);

  const releaseFixture = path.join(__dirname, ".adhoc-sign-release-fixture", "Shoggoth.app");
  try {
    fs.mkdirSync(path.join(releaseFixture, "Contents", "Resources"), { recursive: true });
    const markerPath = writeReleaseMarker(releaseFixture, {
      mode: "developer-id",
      version: "0.8.125",
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(markerPath, "utf8")), {
      schemaVersion: 1,
      distribution: "official",
      signingMode: "developer-id",
      updateChannel: "stable",
      version: "0.8.125",
    });
    const telemetryToken = "phc_SyntheticProjectNotForProduction";
    writeReleaseMarker(releaseFixture, {
      mode: "developer-id",
      version: "0.8.125",
      telemetryToken,
    });
    assert.deepEqual(JSON.parse(fs.readFileSync(markerPath)).productTelemetry, {
      projectToken: telemetryToken,
    });
    writeReleaseMarker(releaseFixture, { mode: "adhoc", version: "0.8.125", telemetryToken });
    assert.deepEqual(JSON.parse(fs.readFileSync(markerPath, "utf8")), {
      schemaVersion: 1,
      distribution: "internal",
      signingMode: "adhoc",
      updateChannel: null,
      version: "0.8.125",
    });
    writeReleaseMarker(releaseFixture, {
      mode: "developer-id",
      distribution: "internal",
      version: "0.8.127",
    });
    const internalSigned = JSON.parse(fs.readFileSync(markerPath, "utf8"));
    assert.deepEqual(internalSigned, {
      schemaVersion: 1,
      distribution: "internal",
      signingMode: "developer-id",
      updateChannel: null,
      version: "0.8.127",
    });
    const { supportStatus } = require("../app/desktop-app-update");
    assert.deepEqual(
      supportStatus({
        platform: "darwin",
        isPackaged: true,
        resourcesPath: path.dirname(markerPath),
        existsSync: () => true,
      }),
      { supported: false, reason: "internal-build" },
    );
    const commands = [];
    const verify = (file, args) => commands.push([file, args]);
    assert.deepEqual(verifyMacAppSigning(releaseFixture, {}, verify), internalSigned);
    const [[identityTool, identityArgs], [integrityTool, integrityArgs]] = commands;
    assert.equal(identityTool, "/usr/bin/codesign");
    assert.deepEqual(identityArgs.slice(0, 2), ["--verify", "--strict"]);
    assert.match(
      identityArgs[2],
      /^-R=identifier "ai\.shoggoth\.desktop" and anchor apple generic/u,
    );
    assert.match(identityArgs[2], /certificate leaf\[field\.1\.2\.840\.113635\.100\.6\.1\.13\]/u);
    assert.match(identityArgs[2], /certificate leaf\[subject\.OU\] = MK3JHXWR7H$/u);
    assert.equal(identityArgs[3], releaseFixture);
    assert.equal(integrityTool, "/usr/bin/codesign");
    assert.deepEqual(integrityArgs, ["--verify", "--deep", "--strict", releaseFixture]);
    assert.throws(
      () =>
        verifyMacAppSigning(releaseFixture, {}, () => {
          throw new Error("wrong signer");
        }),
      /Developer ID upgrade requirement/u,
    );
    writeReleaseMarker(releaseFixture, { mode: "local", version: "0.8.127" });
    assert.throws(
      () =>
        verifyMacAppSigning(releaseFixture, {}, () =>
          assert.fail("a local marker must be rejected"),
        ),
      /release marker/u,
    );
    assert.throws(
      () =>
        writeReleaseMarker(releaseFixture, {
          mode: "adhoc",
          distribution: "official",
          version: "0.8.127",
        }),
      TypeError,
    );
  } finally {
    fs.rmSync(path.dirname(releaseFixture), { recursive: true, force: true });
  }

  const machoFixture = path.join(__dirname, ".adhoc-sign-macho-fixture");
  try {
    fs.writeFileSync(machoFixture, Buffer.from("cffaedfe", "hex"));
    assert.equal(isMachOFile(machoFixture), true);
  } finally {
    fs.rmSync(machoFixture, { force: true });
  }
  assert.equal(shouldSignMachO({ mode: "adhoc", valid: false, teamId: null }), true);
  assert.equal(shouldSignMachO({ mode: "adhoc", valid: true, teamId: null }), false);
  assert.equal(shouldSignMachO({ mode: "developer-id", valid: true, teamId: "2DC432GLL2" }), false);
  assert.equal(shouldSignMachO({ mode: "developer-id", valid: true, teamId: "YCK386LBJ7" }), false);
  assert.equal(shouldSignMachO({ mode: "developer-id", valid: true, teamId: "OTHERTEAM" }), true);

  for (const teamId of ["2DC432GLL2", "YCK386LBJ7"]) {
    const signature = inspectCodeSignature("/tmp/vendor", {
      spawnSync(_command, args) {
        return args[0] === "-d"
          ? { status: 0, stderr: `TeamIdentifier=${teamId}\n` }
          : { status: 1, stderr: "signature verification unavailable" };
      },
    });
    assert.deepEqual(signature, { valid: false, teamId });
    for (const mode of ["adhoc", "local", "developer-id"]) {
      assert.throws(() => shouldSignMachO({ mode, ...signature }), /refusing to replace/);
    }
  }

  assert.deepEqual(
    buildCodesignArgs({
      appPath: "/tmp/Shoggoth.app",
      entitlementsPath: "/repo/build/entitlements.mac.plist",
      identity: "DDB8A6FEE24F4BD865BAB191D92C44062F213137",
      keychainPath: "/Users/test/Library/Keychains/shoggoth-local-signing.keychain-db",
    }),
    [
      "--force",
      "--deep",
      "--options",
      "runtime",
      "--timestamp=none",
      "--entitlements",
      "/repo/build/entitlements.mac.plist",
      "--keychain",
      "/Users/test/Library/Keychains/shoggoth-local-signing.keychain-db",
      "--sign",
      "DDB8A6FEE24F4BD865BAB191D92C44062F213137",
      "/tmp/Shoggoth.app",
    ],
  );

  assert.throws(
    () =>
      buildCodesignArgs({
        appPath: "/tmp/Shoggoth.app",
        entitlementsPath: "/repo/build/entitlements.mac.plist",
        identity: "Stable",
        keychainPath: "relative-signing.keychain-db",
      }),
    /absolute path/i,
  );

  assert.throws(
    () =>
      buildCodesignArgs({
        appPath: "/tmp/Shoggoth.app",
        entitlementsPath: "/repo/build/entitlements.mac.plist",
        identity: "Stable",
        keychainPath: "/tmp/signing\0.keychain-db",
      }),
    /NUL/i,
  );

  const builderConfig = fs.readFileSync(path.join(__dirname, "..", "electron-builder.yml"), "utf8");
  assert.equal(
    builderConfig.match(/^  identity:\s*null\s*$/gmu)?.length,
    1,
    "electron-builder 必须禁用自动证书发现，签名只允许由 afterPack 完成",
  );

  const hookSource = fs.readFileSync(path.join(__dirname, "adhoc-sign.cjs"), "utf8");
  const codesignCalls = [...hookSource.matchAll(/execFileSync\(\s*"codesign"/gu)];
  assert.ok(codesignCalls.length > 0, "adhoc-sign.cjs must invoke codesign");
  const firstCodesign = codesignCalls[0].index;
  const lastCodesign = codesignCalls.at(-1).index;
  const packageScripts = require("../package.json").scripts;
  for (const script of ["dist", "dist:arm64"]) {
    assert.match(packageScripts[script], /^node scripts\/macos-release-signing\.cjs preflight &&/u);
  }
  assert.match(builderConfig, /^beforePack: scripts\/macos-release-signing\.cjs$/mu);
  assert.match(builderConfig, /^afterPack: scripts\/adhoc-sign\.cjs$/mu);
  assert.ok(hookSource.indexOf("resolveMacSigning()") < firstCodesign);
  assert.ok(lastCodesign < hookSource.indexOf("verifyMacAppSigning(appPath"));

  for (const check of [
    "checkPackagedDependencies(",
    "checkPackagedConnector(",
    "verifyPackagedPageCompiler(",
  ]) {
    assert.ok(
      hookSource.indexOf(check) > 0 && hookSource.indexOf(check) < firstCodesign,
      `${check} must reject an incomplete App before any signing command`,
    );
  }

  const blockedApp = path.join(__dirname, ".adhoc-sign-blocked-fixture", "Shoggoth.app");
  try {
    fs.mkdirSync(path.join(blockedApp, "Contents", "Resources"), { recursive: true });
    fs.writeFileSync(path.join(blockedApp, "Contents", "Resources", "signing.p12"), "fixture");
    await assert.rejects(
      () =>
        require("./adhoc-sign.cjs").default({
          electronPlatformName: "darwin",
          appOutDir: path.dirname(blockedApp),
          packager: { appInfo: { productFilename: "Shoggoth" } },
        }),
      /PRIVATE_KEY_MATERIAL_FOUND/u,
      "packaged App must be blocked before any signing command",
    );
  } finally {
    fs.rmSync(path.dirname(blockedApp), { recursive: true, force: true });
  }

  const mediaAppRoot = fs.mkdtempSync(
    path.join(require("node:os").tmpdir(), "shoggoth-media-manifest-unit-"),
  );
  try {
    const appPath = path.join(mediaAppRoot, "Shoggoth.app"),
      directory = path.join(appPath, "Contents", "Resources", "local-media");
    fs.mkdirSync(directory, { recursive: true });
    const binary = path.join(directory, "shoggoth-secret-media"),
      manifestPath = path.join(directory, "manifest.json");
    const digest = (value) =>
      require("node:crypto").createHash("sha256").update(value).digest("hex");
    const original = {
      version: 1,
      minimumMacOS: "13.0",
      architectures: ["arm64", "x86_64"],
      sourceSha256: "a".repeat(64),
      builderSha256: "b".repeat(64),
      sha256: digest("before-sign"),
    };
    fs.writeFileSync(binary, "before-sign");
    fs.writeFileSync(manifestPath, JSON.stringify(original));
    const { packagedLocalMediaManifest } = require("./adhoc-sign.cjs");
    assert.equal(packagedLocalMediaManifest(appPath), binary);
    fs.writeFileSync(binary, "after-sign-native-bytes");
    assert.throws(
      () => packagedLocalMediaManifest(appPath),
      /Local media native helper identity mismatch/u,
    );
    assert.equal(packagedLocalMediaManifest(appPath, true), binary);
    const sealed = JSON.parse(fs.readFileSync(manifestPath));
    assert.deepEqual(sealed, { ...original, sha256: digest("after-sign-native-bytes") });
    assert.equal(packagedLocalMediaManifest(appPath), binary);
    fs.writeFileSync(manifestPath, JSON.stringify({ ...sealed, sourceSha256: "invalid" }));
    assert.throws(() => packagedLocalMediaManifest(appPath, true), /identity mismatch/u);
  } finally {
    fs.rmSync(mediaAppRoot, { recursive: true, force: true });
  }

  console.log(
    "Ad-hoc/local/Developer ID signing unit: PASS (including vendor verification failure)",
  );
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
