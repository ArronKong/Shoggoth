"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const asar = require("@electron/asar");
const { scanDirectory, scanStaged } = require("./check-release-private-keys.cjs");

(async () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-private-key-check-"));
  try {
    const source = path.join(scratch, "source");
    fs.mkdirSync(source);
    const begin = `-----BEGIN ${"PRIVATE KEY"}-----`;
    const end = `-----END ${"PRIVATE KEY"}-----`;
    fs.writeFileSync(path.join(source, "parser.js"), `const marker = ${JSON.stringify(begin)};\n`);
    fs.writeFileSync(path.join(source, "fixture.js"),
      `const fake = ${JSON.stringify(`${begin}\nfixture-private-material\n${end}`)};\n`);
    assert.equal(scanDirectory(source).fileCount, 2, "format parsers and synthetic fixtures are allowed");

    const { privateKey } = generateKeyPairSync("ed25519");
    const pem = privateKey.export({ format: "pem", type: "pkcs8" });
    const leaked = path.join(source, "notes.txt");
    fs.writeFileSync(leaked, pem);
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*notes\.txt.*private key block/u);
    fs.rmSync(leaked);

    const env = path.join(source, ".env");
    fs.writeFileSync(env, "PLACEHOLDER=true\n");
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*\.env.*credential file name/u);
    fs.rmSync(env);

    // A local npm cache setting is harmless before packaging.
    const npmrc = path.join(source, ".npmrc");
    fs.writeFileSync(npmrc, "cache=.npm-cache\nfund=false\naudit=false\n");
    assert.equal(scanDirectory(source).fileCount, 3, "an npm config without credential settings is allowed");
    for (const setting of [
      "//registry.npmjs.org/:_authToken=${NPM_TOKEN}", "_auth=cGxhY2Vob2xkZXI=", "_password=cGxhY2Vob2xkZXI=", // gitleaks:allow -- placeholder npm credentials that the scanner fixture must reject
      "registry=https://user:pass@registry.example/", "email=user@example.com", "[section]",
    ]) {
      fs.writeFileSync(npmrc, `cache=.npm-cache\n${setting}\n`);
      assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*\.npmrc.*credential file name/u, setting);
    }
    fs.writeFileSync(npmrc, `cache=.npm-cache\n${pem}`);
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*\.npmrc.*private key block/u,
      "key material inside an npm config is still reported");
    fs.rmSync(npmrc);
    fs.symlinkSync("missing-npm-config", npmrc);
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*\.npmrc.*credential symlink name/u);
    fs.rmSync(npmrc);

    const linkedKey = path.join(source, "id_ed25519");
    fs.symlinkSync("missing-local-key", linkedKey);
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*id_ed25519.*credential symlink name/u);
    fs.rmSync(linkedKey);

    const jwk = path.join(source, "private.jwk");
    fs.writeFileSync(jwk, JSON.stringify(privateKey.export({ format: "jwk" })));
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*private\.jwk.*private JWK/u);
    fs.rmSync(jwk);

    const der = path.join(source, "private.der");
    fs.writeFileSync(der, privateKey.export({ format: "der", type: "pkcs8" }));
    assert.throws(() => scanDirectory(source), /PRIVATE_KEY_MATERIAL_FOUND.*private\.der.*DER private key/u);
    fs.rmSync(der);

    const app = path.join(scratch, "Shoggoth.app", "Contents", "Resources");
    fs.mkdirSync(app, { recursive: true });
    const template = path.join(app, "bundled-plugins", "packages", "fixture", ".npmrc");
    fs.mkdirSync(path.dirname(template), { recursive: true });
    const safeTemplate = "cache=.npm-cache\nfund=false\naudit=false\n";
    fs.writeFileSync(template, safeTemplate);
    const archive = path.join(app, "app.asar");
    await asar.createPackage(source, archive);
    assert.throws(() => scanDirectory(path.join(scratch, "Shoggoth.app")),
      /PRIVATE_KEY_MATERIAL_FOUND.*fixture\/\.npmrc.*credential file name/u,
      "the App cannot ship npm configuration from a removed or hidden package");
    fs.rmSync(template);
    assert.equal(scanDirectory(path.join(scratch, "Shoggoth.app")).fileCount, 2);
    fs.writeFileSync(leaked, pem);
    const blockedApp = path.join(scratch, "Blocked.app", "Contents", "Resources");
    fs.mkdirSync(blockedApp, { recursive: true });
    await asar.createPackage(source, path.join(blockedApp, "app.asar"));
    assert.throws(() => scanDirectory(path.join(scratch, "Blocked.app")),
      /PRIVATE_KEY_MATERIAL_FOUND.*app\.asar:notes\.txt.*private key block/u);

    // --staged mode inspects only Git index blobs, ignoring unstaged working-tree edits.
    const repo = path.join(scratch, "staged-repo");
    fs.mkdirSync(repo);
    const git = (args) => execFileSync("git", args, { cwd: repo, stdio: ["ignore", "pipe", "pipe"] });
    git(["init"]);
    git(["config", "user.name", "Test"]);
    git(["config", "user.email", "test@example.com"]);

    fs.writeFileSync(path.join(repo, "clean.txt"), "hello world\n");
    git(["add", "clean.txt"]);
    // Unstaged private key in working tree must not cause a false positive when clean content is staged.
    fs.writeFileSync(path.join(repo, "clean.txt"), pem);
    fs.writeFileSync(path.join(repo, ".env"), "UNSTAGED_SECRET=1\n");
    assert.equal(scanStaged(repo).fileCount, 1, "unstaged working-tree secrets are ignored in --staged mode");

    // Staged PEM key must be rejected even if the working tree was later overwritten with clean text.
    fs.writeFileSync(path.join(repo, "staged-key.txt"), pem);
    git(["add", "staged-key.txt"]);
    fs.writeFileSync(path.join(repo, "staged-key.txt"), "cleaned in working tree only\n");
    assert.throws(() => scanStaged(repo),
      /PRIVATE_KEY_MATERIAL_FOUND.*staged-key\.txt.*private key block/u,
      "staged PEM key in index is caught even when working tree is clean");
    git(["reset", "HEAD", "--", "staged-key.txt"]);

    // Staged .env file must be rejected.
    git(["add", ".env"]);
    assert.throws(() => scanStaged(repo),
      /PRIVATE_KEY_MATERIAL_FOUND.*\.env.*credential file name/u,
      "staged .env file is rejected");
    git(["reset", "HEAD", "--", ".env"]);

    // CLI --staged invocation passes when only clean files are staged.
    const cliOut = execFileSync(process.execPath, [path.join(__dirname, "check-release-private-keys.cjs"), "--staged"], {
      cwd: repo,
      encoding: "utf8",
    });
    assert.match(cliOut, /Private-key check passed \(staged\): 1 files/u);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  console.log("Release private-key source and App gate: PASS");
})().catch((error) => { console.error(error); process.exitCode = 1; });
