"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const HOOKS_PATH = "scripts/hooks";

function setupGitHooks(targetDir = process.cwd()) {
  const repoRoot = path.resolve(targetDir);
  if (!fs.existsSync(path.join(repoRoot, ".git"))) {
    console.log(`[setup-git-hooks] No .git metadata found in ${repoRoot}; skipping core.hooksPath setup.`);
    return { configured: false, reason: "no-git-dir" };
  }

  let insideWorkTree = "";
  try {
    insideWorkTree = execFileSync("git", ["rev-parse", "--is-inside-work-tree"], {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch (error) {
    if (error && error.code === "ENOENT") {
      console.log("[setup-git-hooks] git is not available on PATH; skipping core.hooksPath setup.");
      return { configured: false, reason: "no-git-binary" };
    }
    throw error;
  }

  if (insideWorkTree !== "true") {
    console.log(`[setup-git-hooks] ${repoRoot} is not a Git worktree; skipping core.hooksPath setup.`);
    return { configured: false, reason: "not-work-tree" };
  }

  execFileSync("git", ["config", "core.hooksPath", HOOKS_PATH], {
    cwd: repoRoot,
    stdio: "inherit",
  });
  console.log(`[setup-git-hooks] Configured git core.hooksPath=${HOOKS_PATH}`);
  return { configured: true, hooksPath: HOOKS_PATH };
}

if (require.main === module) {
  try {
    setupGitHooks(process.argv[2] || process.cwd());
  } catch (error) {
    console.error(`[setup-git-hooks] Failed to configure git hooks: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { HOOKS_PATH, setupGitHooks };
