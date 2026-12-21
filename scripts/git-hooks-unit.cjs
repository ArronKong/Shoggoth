"use strict";

const assert = require("node:assert/strict");
const { execFileSync, spawnSync } = require("node:child_process");
const { generateKeyPairSync } = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { HOOKS_PATH, setupGitHooks } = require("./setup-git-hooks.cjs");

const repoRoot = path.resolve(__dirname, "..");
const hookSource = path.join(repoRoot, "scripts", "hooks", "pre-commit");
const scannerSource = path.join(repoRoot, "scripts", "check-release-private-keys.cjs");
const gitleaksConfigSource = path.join(repoRoot, ".gitleaks.toml");

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-git-hooks-test-"));
try {
  // 1. Pre-commit hook file is executable.
  const hookStat = fs.statSync(hookSource);
  assert.equal((hookStat.mode & 0o111) !== 0, true, "scripts/hooks/pre-commit must be executable");

  // 2. setup-git-hooks exits cleanly (status 0) when .git is absent.
  const noGitDir = path.join(scratch, "no-git");
  fs.mkdirSync(noGitDir);
  const noGitResult = spawnSync(process.execPath, [path.join(__dirname, "setup-git-hooks.cjs")], {
    cwd: noGitDir,
    encoding: "utf8",
  });
  assert.equal(noGitResult.status, 0, `expected status 0 outside git repo, got ${noGitResult.status}: ${noGitResult.stderr}`);
  assert.match(noGitResult.stdout, /skipping core\.hooksPath/u);

  // 3. setup-git-hooks configures core.hooksPath=scripts/hooks inside a Git repo.
  const gitRepo = path.join(scratch, "git-repo");
  fs.mkdirSync(gitRepo);
  const git = (args) => execFileSync("git", args, { cwd: gitRepo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git(["init"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);

  const configResult = setupGitHooks(gitRepo);
  assert.equal(configResult.configured, true);
  assert.equal(git(["config", "--get", "core.hooksPath"]).trim(), HOOKS_PATH);

  // Prepare minimal repo structure for testing scripts/hooks/pre-commit in isolation.
  fs.mkdirSync(path.join(gitRepo, "scripts", "hooks"), { recursive: true });
  fs.mkdirSync(path.join(gitRepo, "app", "manage-ui"), { recursive: true });
  fs.mkdirSync(path.join(gitRepo, "app", "page-kit"), { recursive: true });
  fs.copyFileSync(hookSource, path.join(gitRepo, "scripts", "hooks", "pre-commit"));
  fs.chmodSync(path.join(gitRepo, "scripts", "hooks", "pre-commit"), 0o755);
  fs.copyFileSync(scannerSource, path.join(gitRepo, "scripts", "check-release-private-keys.cjs"));
  fs.copyFileSync(gitleaksConfigSource, path.join(gitRepo, ".gitleaks.toml"));
  fs.writeFileSync(path.join(gitRepo, "app", "manage-ui", "tsconfig.json"), "{}\n");
  fs.writeFileSync(path.join(gitRepo, "app", "page-kit", "tsconfig.json"), "{}\n");

  const runHook = (extraEnv = {}) => spawnSync(path.join(gitRepo, "scripts", "hooks", "pre-commit"), [], {
    cwd: gitRepo,
    encoding: "utf8",
    env: { ...process.env, ...extraEnv },
  });

  // 4. Missing app/manage-ui/node_modules/.bin/tsc fails closed with remediation.
  const missingTsc = runHook();
  assert.equal(missingTsc.status, 1, "missing tsc must exit 1");
  assert.match(missingTsc.stderr, /npm --prefix app\/manage-ui ci/u);

  // Install a fake tsc binary to test subsequent hook stages deterministically.
  const fakeBinDir = path.join(gitRepo, "app", "manage-ui", "node_modules", ".bin");
  fs.mkdirSync(fakeBinDir, { recursive: true });
  const fakeTsc = path.join(fakeBinDir, "tsc");
  const tscLog = path.join(scratch, "tsc-invocations.log");
  fs.writeFileSync(fakeTsc, `#!/bin/sh
echo "$@" >> "${tscLog}"
if [ -n "$FAKE_TSC_FAIL_PROJECT" ]; then
  case "$*" in
    *"$FAKE_TSC_FAIL_PROJECT"*) echo "fake tsc error in $FAKE_TSC_FAIL_PROJECT" >&2; exit 1 ;;
  esac
fi
exit 0
`);
  fs.chmodSync(fakeTsc, 0o755);

  // Build a controlled PATH without gitleaks first.
  const noGitleaksPath = [path.dirname(process.execPath), "/usr/bin", "/bin"].join(path.delimiter);

  // 5. TypeScript error in app/manage-ui fails closed.
  const failManageUi = runHook({ PATH: noGitleaksPath, FAKE_TSC_FAIL_PROJECT: "app/manage-ui/tsconfig.json" });
  assert.equal(failManageUi.status, 1, "tsc failure in app/manage-ui must exit 1");

  // 6. TypeScript error in app/page-kit fails closed.
  const failPageKit = runHook({ PATH: noGitleaksPath, FAKE_TSC_FAIL_PROJECT: "app/page-kit/tsconfig.json" });
  assert.equal(failPageKit.status, 1, "tsc failure in app/page-kit must exit 1");

  // 7. Clean staged file passes and prints gitleaks notice when gitleaks is absent.
  fs.writeFileSync(path.join(gitRepo, "readme.txt"), "safe content\n");
  git(["add", "readme.txt"]);
  fs.writeFileSync(tscLog, "");
  const cleanPass = runHook({ PATH: noGitleaksPath });
  assert.equal(cleanPass.status, 0, `expected status 0 for clean staged change, got ${cleanPass.status}: ${cleanPass.stderr}`);
  assert.match(cleanPass.stdout, /gitleaks is not installed/u);
  const invocations = fs.readFileSync(tscLog, "utf8");
  assert.match(invocations, /--noEmit --project .*app\/manage-ui\/tsconfig\.json/u);
  assert.match(invocations, /--noEmit --project .*app\/page-kit\/tsconfig\.json/u);

  // 8. Staged PEM private key fails closed.
  const { privateKey } = generateKeyPairSync("ed25519");
  fs.writeFileSync(path.join(gitRepo, "secret.txt"), privateKey.export({ format: "pem", type: "pkcs8" }));
  git(["add", "secret.txt"]);
  const blockedKey = runHook({ PATH: noGitleaksPath });
  assert.equal(blockedKey.status, 1, "staged PEM key must exit 1");
  assert.match(blockedKey.stderr, /PRIVATE_KEY_MATERIAL_FOUND/u);
  git(["reset", "HEAD", "--", "secret.txt"]);
  fs.rmSync(path.join(gitRepo, "secret.txt"));

  // 9. When gitleaks is on PATH, hook invokes gitleaks protect --staged and fails closed on non-zero exit.
  const fakeToolsDir = path.join(scratch, "fake-tools");
  fs.mkdirSync(fakeToolsDir);
  const gitleaksLog = path.join(scratch, "gitleaks-args.log");
  const fakeGitleaks = path.join(fakeToolsDir, "gitleaks");
  fs.writeFileSync(fakeGitleaks, `#!/bin/sh
echo "$@" > "${gitleaksLog}"
exit "\${FAKE_GITLEAKS_EXIT:-0}"
`);
  fs.chmodSync(fakeGitleaks, 0o755);
  const withGitleaksPath = [fakeToolsDir, noGitleaksPath].join(path.delimiter);

  const gitleaksPass = runHook({ PATH: withGitleaksPath, FAKE_GITLEAKS_EXIT: "0" });
  assert.equal(gitleaksPass.status, 0, `expected status 0 when gitleaks passes, got ${gitleaksPass.status}: ${gitleaksPass.stderr}`);
  const glArgs = fs.readFileSync(gitleaksLog, "utf8").trim();
  assert.match(glArgs, /^protect --staged --config .*\.gitleaks\.toml --redact --no-banner$/u);

  const gitleaksFail = runHook({ PATH: withGitleaksPath, FAKE_GITLEAKS_EXIT: "1" });
  assert.equal(gitleaksFail.status, 1, "gitleaks non-zero exit must fail closed");
  assert.match(gitleaksFail.stderr, /gitleaks detected a potential secret/u);

  console.log("Git hooks setup and pre-commit hardening unit tests: PASS");
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
