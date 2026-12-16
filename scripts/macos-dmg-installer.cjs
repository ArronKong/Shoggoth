"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { guideName } = require("./macos-dmg-layout.cjs");
const { UPGRADE_REQUIREMENT } = require("./macos-release-signing.cjs");

const root = path.resolve(__dirname, "..");
const sources = path.join(root, "build", "dmg");
const installerName = "Install Shoggoth.app";
const installerId = "ai.shoggoth.installer";
const run = (cmd, args) => execFileSync(cmd, args, { timeout: 240_000, stdio: "inherit" });

function buildInstaller({ scratch, app, version, arch, signing }) {
  const installer = path.join(scratch, installerName);
  const contents = path.join(installer, "Contents");
  const resources = path.join(contents, "Resources");
  const executable = path.join(contents, "MacOS", "Installer");
  const payload = path.join(contents, "Helpers", "Shoggoth.app");
  for (const dir of [resources, path.dirname(payload), path.dirname(executable)])
    fs.mkdirSync(dir, { recursive: true });
  assert.match(version, /^\d+\.\d+\.\d+$/u);
  assert.ok(["arm64", "x86_64"].includes(arch));
  assert.ok(["developer-id", "adhoc"].includes(signing.mode));
  const requirement =
    signing.mode === "adhoc"
      ? 'identifier "ai.shoggoth.desktop" and !(anchor apple generic)'
      : UPGRADE_REQUIREMENT;
  const target = path.join(scratch, "Target.swift");
  // No environment, argument or URL can redirect a shipped installer.
  fs.writeFileSync(
    target,
    `import Foundation
let installDestination = URL(fileURLWithPath: "/Applications/Shoggoth.app")
let appIdentifier = "ai.shoggoth.desktop"
let agentLabel = "com.shoggoth.agent-service"
let appRequirement = ${JSON.stringify(requirement)}
`,
  );
  const cache = path.join(scratch, "modules");
  run("/usr/bin/xcrun", [
    "swiftc",
    "-O",
    "-parse-as-library",
    "-target",
    `${arch}-apple-macos13.0`,
    "-module-cache-path",
    cache,
    path.join(sources, "Installation.swift"),
    path.join(sources, "InstallerApp.swift"),
    target,
    "-o",
    executable,
  ]);
  const guide = path.join(scratch, guideName);
  const englishFallbacks = JSON.parse(
    execFileSync(
      "/usr/bin/xcrun",
      [
        "swift",
        "-module-cache-path",
        cache,
        path.join(sources, "InstallerBackground.swift"),
        path.join(root, "app/manage-ui/src/assets/onboarding/shoggoth-wordmark.svg"),
        scratch,
        guide,
      ],
      { encoding: "utf8", timeout: 120_000 },
    ),
  );
  fs.symlinkSync(path.relative(guide, installer), path.join(guide, "Shoggoth.app"));
  fs.rmSync(cache, { recursive: true, force: true });
  const info = path.join(contents, "Info.plist");
  fs.writeFileSync(
    info,
    JSON.stringify({
      CFBundleIdentifier: installerId,
      CFBundlePackageType: "APPL",
      CFBundleExecutable: "Installer",
      CFBundleVersion: version,
      CFBundleShortVersionString: version,
      LSMinimumSystemVersion: "13.0",
      CFBundleName: "Install Shoggoth",
      CFBundleDisplayName: "Install Shoggoth",
      CFBundleIconFile: "icon.icns",
      CFBundleDevelopmentRegion: "en",
      NSHighResolutionCapable: true,
      CFBundleLocalizations: englishFallbacks,
    }),
  );
  run("/usr/bin/plutil", ["-convert", "xml1", info]);
  // Localize the action separately from the single-line hint above the icon.
  for (const [locale, name] of [
    ["en", "Install Shoggoth"],
    ["zh-Hans", "安装 Shoggoth"],
    ["zh-Hant", "安裝 Shoggoth"],
  ]) {
    const dir = path.join(resources, `${locale}.lproj`);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, "InfoPlist.strings"), `"CFBundleDisplayName" = "${name}";\n`);
  }
  fs.copyFileSync(path.join(root, "build", "icon.icns"), path.join(resources, "icon.icns"));

  // The payload travels inside the signed wrapper even when Gatekeeper
  // translocates it. Sign only the outer bundle. Do not re-sign the payload.
  execFileSync("/bin/cp", ["-cRp", app, payload], { timeout: 15 * 60_000, stdio: "inherit" });
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", payload]);
  run("/usr/bin/codesign", ["--verify", "--strict", "-R=" + requirement, payload]);
  run("/usr/bin/codesign", [
    "--sign",
    signing.identity,
    "--options",
    "runtime",
    signing.timestamp ? "--timestamp" : "--timestamp=none",
    ...(signing.keychainPath ? ["--keychain", signing.keychainPath] : []),
    installer,
  ]);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", installer]);
  if (signing.mode === "developer-id") {
    run("/usr/bin/codesign", [
      "--verify",
      "--strict",
      "-R=" + requirement.replace("ai.shoggoth.desktop", installerId),
      installer,
    ]);
  }
  return { installer, payload };
}

module.exports = { buildInstaller };
