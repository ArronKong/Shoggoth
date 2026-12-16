"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { buildInstaller } = require("./macos-dmg-installer.cjs");
const { assertDmgBackgrounds } = require("./macos-dmg-layout.cjs");

test("DMG performs a signed local installation with no task admission check", {
  skip: process.platform !== "darwin",
}, async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth installer test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cmd, args, options = {}) =>
    execFileSync(cmd, args, {
      cwd: path.resolve(__dirname, ".."),
      timeout: 120_000,
      encoding: "utf8",
      ...options,
    }).trim();
  const installer = path.join(root, "fixture");
  const arch = process.arch === "arm64" ? "arm64" : "x86_64";
  run("/usr/bin/xcrun", [
    "swiftc",
    "-parse-as-library",
    "-target",
    `${arch}-apple-macos13.0`,
    "-module-cache-path",
    path.join(root, "modules"),
    "build/dmg/Installation.swift",
    "scripts/fixtures/dmg-install-transaction.swift",
    "-o",
    installer,
  ]);
  const stub = path.join(root, "stub");
  run("/usr/bin/xcrun", ["clang", "-x", "c", "-", "-o", stub], {
    input: "int main(void){return 0;}",
  });
  const bundle = (app, version, id = "ai.shoggoth.fixture", large = false) => {
    const contents = path.join(app, "Contents");
    fs.mkdirSync(path.join(contents, "MacOS"), { recursive: true });
    fs.copyFileSync(stub, path.join(contents, "MacOS/Shoggoth"));
    const info = path.join(contents, "Info.plist");
    fs.writeFileSync(
      info,
      JSON.stringify({
        CFBundleIdentifier: id,
        CFBundleVersion: version,
        CFBundlePackageType: "APPL",
        CFBundleShortVersionString: version,
        CFBundleExecutable: "Shoggoth",
      }),
    );
    run("/usr/bin/plutil", ["-convert", "xml1", info]);
    if (large) {
      fs.mkdirSync(path.join(contents, "Resources", "nested"), { recursive: true });
      fs.writeFileSync(
        path.join(contents, "Resources", "nested", "payload"),
        Buffer.alloc(2_000_000),
      );
    }
    run("/usr/bin/codesign", ["-s", "-", "--force", app]);
  };
  const existing = "0.8.9",
    incoming = "0.8.10";
  const wrapper = path.join(root, "Install Shoggoth.app");
  await t.test(
    "the signed wrapper contains the unchanged signed payload and new Finder artwork",
    () => {
      const app = path.join(root, "Test.app");
      bundle(app, incoming, "ai.shoggoth.desktop");
      const { payload, installer } = buildInstaller({
        scratch: root,
        app,
        version: incoming,
        arch,
        signing: { mode: "adhoc", identity: "-" },
      });
      assertDmgBackgrounds(root);
      run("/usr/bin/codesign", ["--verify", "--strict", "--deep", installer]);
      assert.equal(installer, wrapper);
      for (const rel of ["Contents/MacOS/Shoggoth", "Contents/_CodeSignature/CodeResources"]) {
        assert.deepEqual(
          fs.readFileSync(path.join(payload, rel)),
          fs.readFileSync(path.join(app, rel)),
        );
      }
    },
  );
  await t.test(
    "Finder hint and action follow the primary language even with Chinese as a secondary choice",
    () => {
      const guide = path.join(root, "Double-click to install.localized");
      const shortcut = path.join(guide, "Shoggoth.app");
      assert.equal(fs.readlinkSync(shortcut), "../Install Shoggoth.app");
      assert.equal(fs.realpathSync(shortcut), fs.realpathSync(wrapper));
      assert.ok(fs.existsSync(path.join(guide, "Icon\r")));
      // Resolve the signed wrapper's metadata using the macOS bundle loader.
      // Only the fixture runs, with process-local language preferences.
      const probe = path.join(root, "Probe.app", "Contents");
      fs.mkdirSync(path.join(probe, "MacOS"), { recursive: true });
      fs.copyFileSync(path.join(wrapper, "Contents/Info.plist"), path.join(probe, "Info.plist"));
      fs.cpSync(path.join(wrapper, "Contents/Resources"), path.join(probe, "Resources"), {
        recursive: true,
      });
      const executable = path.join(probe, "MacOS", "Installer");
      fs.copyFileSync(installer, executable);
      const english = "Double-click to install|Install Shoggoth";
      for (const [preferences, label] of [
        ['("zh-Hans-CN", "en")', "双击下方图标安装或更新|安装 Shoggoth"],
        ['("zh-Hant-TW")', "按兩下圖示安裝或更新|安裝 Shoggoth"],
        ['("zh-HK", "en")', "按兩下圖示安裝或更新|安裝 Shoggoth"],
        ['("en-US", "zh-Hans")', english],
        ['("ja-JP", "zh-Hans", "en")', english],
        ['("fr-FR", "zh-Hant")', english],
        ['("fa-IR", "zh-Hans")', english],
        ['("de-DE")', english],
      ]) {
        assert.equal(
          run(executable, ["--finder-label", guide, "-AppleLanguages", preferences]),
          label,
          preferences,
        );
      }
    },
  );
  for (const [scenario, old, events, expected] of [
    ["fresh", null, "staging,verifying,replacing,opening,open", incoming],
    [
      "upgrade",
      existing,
      "staging,verifying,quitting,quit,disable,bootout,replacing,opening,open",
      incoming,
    ],
    [
      "delayed",
      existing,
      "staging,verifying,quitting,quit,disable,replacing,opening,open",
      incoming,
    ],
    ["no-space", existing, "capacity,error-space", existing],
    ["no-space-fresh", null, "capacity,error-space", null],
    ["same", incoming, "opening,open", incoming],
    ["downgrade", "0.9.0", "error-newer", "0.9.0"],
    ["invalid-payload", existing, "staging,verifying,error-invalid", existing],
    ["other-app", existing, "error-invalid", existing],
    ["another-job", existing, "staging,verifying,quitting,error-service", existing],
    ["quit-refused", existing, "staging,verifying,quitting,quit,error-quit", existing],
    ["refused", existing, "staging,verifying,quitting,quit,error-service", existing],
    [
      "launch-failed",
      existing,
      "staging,verifying,quitting,quit,disable,bootout,replacing,opening,open,enable,bootstrap,error-launch",
      existing,
    ],
  ])
    await t.test(scenario, () => {
      const dir = path.join(root, scenario),
        app = path.join(dir, "Applications/Shoggoth.app");
      const payload = path.join(dir, "Payload.app");
      fs.mkdirSync(path.dirname(app), { recursive: true });
      if (old) bundle(app, old, scenario === "other-app" ? "ai.shoggoth.unrelated" : undefined);
      const original = old && fs.statSync(app).ino;
      bundle(payload, incoming, undefined, scenario.startsWith("no-space"));
      if (scenario === "invalid-payload")
        fs.appendFileSync(path.join(payload, "Contents/Info.plist"), " ");
      assert.equal(run(installer, [dir, scenario, incoming]), events);
      if (expected === null) return assert.equal(fs.existsSync(app), false);
      assert.equal(
        run("/usr/libexec/PlistBuddy", [
          "-c",
          "Print :CFBundleShortVersionString",
          path.join(app, "Contents/Info.plist"),
        ]),
        expected,
      );
      if (old && expected === old) assert.equal(fs.statSync(app).ino, original);
      run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
    });
});
