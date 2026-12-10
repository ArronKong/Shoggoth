"use strict";

// Run on a fresh public-source export before pushing, and on the assembled App
// from electron-builder's afterPack hook before any signing or publication.
const { execFileSync } = require("node:child_process");
const { createPrivateKey } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");

const PRIVATE_KEY_BLOCK = /-----BEGIN ((?:(?:ENCRYPTED|RSA|EC|DSA|OPENSSH) )?PRIVATE KEY)-----([\s\S]{0,131072}?)-----END \1-----/gu;
const PRIVATE_KEY_FILE = /(?:^|\/)(?:\.env(?:\.[^/]*)?|\.npmrc|\.netrc|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]+\.(?:p8|p12|pfx|key|kdbx|keychain-db))$/iu;
// Elsewhere (the pre-package scan of resources/, a public export) an npm config
// that only sets these keys holds no credential. Any other line, including
// tokens, passwords, registries and scoped `//host/:_authToken` settings, keeps
// the file blocked by name.
const HARMLESS_NPMRC_KEYS = new Set(["audit", "cache", "fund"]);

function isHarmlessNpmrc(name, bytes) {
  if (!/(?:^|\/)\.npmrc$/iu.test(name)) return false;
  return bytes.toString("utf8").split(/\r?\n/u).every((line) => {
    const setting = line.trim();
    if (!setting || setting.startsWith("#") || setting.startsWith(";")) return true;
    const key = /^([a-z][a-z0-9-]*)\s*=/u.exec(setting)?.[1];
    return Boolean(key) && HARMLESS_NPMRC_KEYS.has(key);
  });
}

function allowedNpmrc(name, bytes) {
  if (name.startsWith("Contents/")) return false;
  return isHarmlessNpmrc(name, bytes);
}

function hasPrivateJwk(value, depth = 0) {
  if (!value || typeof value !== "object" || depth > 32) return false;
  if (typeof value.kty === "string" && typeof value.d === "string") return true;
  return Object.values(value).some((part) => hasPrivateJwk(part, depth + 1));
}

function isPrivateKeyBlock(block, body) {
  const normalized = block.replace(/\\r\\n|\\n/gu, "\n");
  try {
    createPrivateKey(normalized);
    return true;
  } catch { /* Encrypted keys and deliberately invalid test fixtures need a second check. */ }
  const encoded = body.replace(/\\r\\n|\\n/gu, "\n")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9+/=]{16,}$/u.test(line))
    .join("");
  return encoded.length >= 64;
}

function inspectFile(name, bytes, findings) {
  const normalizedName = name.split(path.sep).join("/");
  if (PRIVATE_KEY_FILE.test(normalizedName) && !allowedNpmrc(normalizedName, bytes)) {
    findings.push({ path: name, reason: "credential file name" });
  }
  const text = bytes.toString("latin1");
  for (const match of text.matchAll(PRIVATE_KEY_BLOCK)) {
    if (isPrivateKeyBlock(match[0], match[2])) {
      findings.push({ path: name, reason: "private key block" });
      break;
    }
  }
  if (/\.(?:json|jwk)$/iu.test(name)) {
    try {
      if (hasPrivateJwk(JSON.parse(bytes.toString("utf8")))) {
        findings.push({ path: name, reason: "private JWK" });
      }
    } catch { /* Non-JSON files with these suffixes remain covered by the other checks. */ }
  }
  if (/\.der$/iu.test(name)) {
    for (const type of ["pkcs8", "pkcs1", "sec1"]) {
      try {
        createPrivateKey({ key: bytes, format: "der", type });
        findings.push({ path: name, reason: "DER private key" });
        break;
      } catch { /* Public certificates and unrelated DER data are allowed. */ }
    }
  }
}

function scanAsar(archive, relative, findings) {
  const asar = require("@electron/asar");
  let count = 0;
  for (const rawName of asar.listPackage(archive)) {
    const name = rawName.replace(/^\//u, "");
    const stat = asar.statFile(archive, name);
    if (stat.files) continue;
    if (stat.link) {
      if (PRIVATE_KEY_FILE.test(name)) findings.push({ path: `${relative}:${name}`, reason: "credential symlink name" });
      continue;
    }
    inspectFile(`${relative}:${name}`, asar.extractFile(archive, name), findings);
    count += 1;
  }
  return count;
}

function formatFindingsError(findings) {
  const summary = findings.slice(0, 20).map(({ path: file, reason }) => `${file} (${reason})`).join("; ");
  return new Error(`PRIVATE_KEY_MATERIAL_FOUND: ${findings.length} finding(s): ${summary}`);
}

function scanStaged(repoRoot = process.cwd()) {
  const cwd = path.resolve(repoRoot);
  const rawPaths = execFileSync(
    "git",
    ["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"],
    { cwd, maxBuffer: 16 * 1024 * 1024 }
  );
  const stagedPaths = rawPaths.toString("utf8").split("\0").filter(Boolean);
  const findings = [];
  for (const relative of stagedPaths) {
    const blob = execFileSync(
      "git",
      ["show", `:${relative}`],
      { cwd, maxBuffer: 64 * 1024 * 1024 }
    );
    inspectFile(relative, blob, findings);
  }
  if (findings.length) {
    throw formatFindingsError(findings);
  }
  return { fileCount: stagedPaths.length };
}

function scanDirectory(root) {
  const absoluteRoot = path.resolve(root);
  if (!fs.statSync(absoluteRoot).isDirectory() || fs.lstatSync(absoluteRoot).isSymbolicLink()) {
    throw new Error("Private-key check requires a real directory");
  }
  const findings = [];
  let fileCount = 0;
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) {
        const relative = path.relative(absoluteRoot, target);
        if (PRIVATE_KEY_FILE.test(relative.split(path.sep).join("/"))) {
          findings.push({ path: relative, reason: "credential symlink name" });
        }
        continue;
      }
      if (entry.isDirectory()) {
        visit(target);
      } else if (entry.isFile()) {
        const relative = path.relative(absoluteRoot, target);
        if (entry.name === "app.asar") {
          fileCount += scanAsar(target, relative, findings);
        } else {
          inspectFile(relative, fs.readFileSync(target), findings);
          fileCount += 1;
        }
      } else {
        throw new Error(`Private-key check cannot read non-regular file: ${target}`);
      }
    }
  };
  visit(absoluteRoot);
  if (findings.length) {
    throw formatFindingsError(findings);
  }
  return { fileCount };
}

if (require.main === module) {
  if (process.argv.length !== 3) {
    console.error("Usage: node scripts/check-release-private-keys.cjs <public-source-export-or-App> | --staged");
    process.exitCode = 2;
  } else {
    try {
      if (process.argv[2] === "--staged") {
        const { fileCount } = scanStaged();
        console.log(`Private-key check passed (staged): ${fileCount} files`);
      } else {
        const { fileCount } = scanDirectory(process.argv[2]);
        console.log(`Private-key check passed: ${fileCount} files`);
      }
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  }
}

module.exports = { scanDirectory, scanStaged };
