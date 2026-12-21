"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { releaseDistribution } = require("./release-distribution.cjs");

const TEAM_ID = "MK3JHXWR7H";
const DEVELOPER_IDENTITY = "Developer ID Application: Arron Kong (" + TEAM_ID + ")";
// The same requirement as the installed Developer ID build. A renewed
// certificate for this team keeps the existing Keychain access requirement.
const UPGRADE_REQUIREMENT = [
  'identifier "ai.shoggoth.desktop"',
  "anchor apple generic",
  "certificate 1[field.1.2.840.113635.100.6.2.6]",
  "certificate leaf[field.1.2.840.113635.100.6.1.13]",
  "certificate leaf[subject.OU] = " + TEAM_ID,
].join(" and ");

function macSigningPolicy(env = process.env) {
  const mode = env.SHOGGOTH_CODESIGN_MODE ?? "developer-id";
  const distribution = releaseDistribution(mode, env.SHOGGOTH_RELEASE_DISTRIBUTION ?? "internal");
  if (env.SHOGGOTH_ISOLATED_PREVIEW === "1") {
    if (
      mode !== "adhoc" ||
      distribution !== "internal" ||
      env.SHOGGOTH_CODESIGN_IDENTITY ||
      env.SHOGGOTH_CODESIGN_KEYCHAIN
    ) {
      throw new Error(
        "An isolated preview requires internal ad-hoc signing without a configured identity",
      );
    }
  } else if (mode !== "developer-id") {
    throw new Error("Shoggoth upgrade packages require " + DEVELOPER_IDENTITY);
  }
  return { mode, distribution };
}

function resolveMacSigning(env = process.env, run = execFileSync) {
  const policy = macSigningPolicy(env);
  if (policy.mode === "adhoc") return { ...policy, identity: "-", timestamp: false };

  const keychainPath = env.SHOGGOTH_CODESIGN_KEYCHAIN || undefined;
  if (keychainPath && (!path.isAbsolute(keychainPath) || keychainPath.includes("\0"))) {
    throw new Error("SHOGGOTH_CODESIGN_KEYCHAIN must be an absolute keychain path");
  }
  if (policy.distribution === "official" && !keychainPath) {
    throw new Error("Official signing requires SHOGGOTH_CODESIGN_KEYCHAIN");
  }
  const args = ["find-identity", "-v", "-p", "codesigning"];
  if (keychainPath) args.push(keychainPath);
  const listing = run("/usr/bin/security", args, { encoding: "utf8", timeout: 30_000 });
  const requested = env.SHOGGOTH_CODESIGN_IDENTITY;
  const matching = new Set();
  for (const [, fingerprint, name] of listing.matchAll(
    /^\s*\d+\)\s+([a-f0-9]{40})\s+"([^"\r\n]+)"[ \t]*$/gimu,
  )) {
    if (
      name === DEVELOPER_IDENTITY &&
      (requested === undefined ||
        requested === name ||
        requested.toUpperCase() === fingerprint.toUpperCase())
    ) {
      matching.add(fingerprint.toUpperCase());
    }
  }
  if (matching.size !== 1) {
    throw new Error(
      "Expected one valid signing identity for " +
        DEVELOPER_IDENTITY +
        "; check the keychain or select its certificate fingerprint with SHOGGOTH_CODESIGN_IDENTITY",
    );
  }
  const [identity] = matching;
  return { ...policy, identity, keychainPath, timestamp: policy.distribution === "official" };
}

function verifyMacAppSigning(
  appPath,
  { mode = "developer-id", distribution } = {},
  run = execFileSync,
) {
  const marker = JSON.parse(
    fs.readFileSync(path.join(appPath, "Contents", "Resources", "shoggoth-release.json"), "utf8"),
  );
  if (
    !["developer-id", "adhoc"].includes(mode) ||
    marker?.schemaVersion !== 1 ||
    marker.signingMode !== mode ||
    !["internal", "official"].includes(marker.distribution) ||
    (distribution !== undefined && marker.distribution !== distribution) ||
    marker.updateChannel !== (marker.distribution === "official" ? "stable" : null) ||
    (marker.distribution === "official" && mode !== "developer-id")
  ) {
    throw new Error(
      "The App release marker does not match the expected macOS signing mode and distribution",
    );
  }
  const options = { stdio: "pipe", timeout: 180_000 };
  if (mode === "developer-id") {
    try {
      // Check the requirement on the outer App only. Nested vendor binaries
      // have their own identities and are covered by deep, strict verification.
      run(
        "/usr/bin/codesign",
        ["--verify", "--strict", "-R=" + UPGRADE_REQUIREMENT, appPath],
        options,
      );
    } catch (cause) {
      throw new Error(
        "The App signature must satisfy the Shoggoth Developer ID upgrade requirement (" +
          TEAM_ID +
          ")",
        { cause },
      );
    }
  }
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath], options);
  return marker;
}

module.exports = { macSigningPolicy, resolveMacSigning, verifyMacAppSigning, UPGRADE_REQUIREMENT };
module.exports.default = function checkMacSigningBeforePack(context) {
  if (context.electronPlatformName === "darwin") resolveMacSigning();
};

if (require.main === module) {
  try {
    const [command, appPath, ...extra] = process.argv.slice(2);
    if (command === "preflight" && appPath === undefined) {
      const { mode } = resolveMacSigning();
      console.log(
        "macOS signing preflight: " +
          (mode === "developer-id" ? DEVELOPER_IDENTITY : "isolated ad-hoc preview"),
      );
    } else if (command === "verify" && appPath && extra.length === 0) {
      verifyMacAppSigning(path.resolve(appPath));
      console.log("Verified macOS upgrade signature: " + DEVELOPER_IDENTITY);
    } else {
      throw new Error(
        "Usage: node scripts/macos-release-signing.cjs preflight | verify <App path>",
      );
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
