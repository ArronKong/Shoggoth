"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { trustedRenderer } = require("./desktop-model-operation-recovery-ipc");
const { validateCanonicalOwnedDirectory } = require("./agent-service/runtime-storage-inspector");
const { readPrivateFile } = require("./agent-service/private-file");

// Desktop disk accounting, including Chromium data outside the Service.
// Only numbers cross IPC. No requested paths or filenames from du are exposed.
async function inspectDesktopStorage(paths) {
  const { userDataRoot, stateDir, trustedRoot } = paths;
  validateCanonicalOwnedDirectory(userDataRoot, { trustedRoot });
  if (stateDir !== path.join(userDataRoot, "shoggoth-core")) throw new Error("unexpected root");
  const { stdout } = await promisify(execFile)("/usr/bin/du", ["-kx", "-d", "3", userDataRoot], {
    timeout: 30_000,
    maxBuffer: 2 * 1024 * 1024,
    env: { LC_ALL: "C", PATH: "/usr/bin:/bin" },
  });
  const sizes = new Map();
  for (const line of stdout.split("\n")) {
    const m = /^(\d+)\t(.+)$/u.exec(line);
    if (m && Number.isSafeInteger(Number(m[1]) * 1024)) sizes.set(m[2], Number(m[1]) * 1024);
  }
  const total = sizes.get(userDataRoot);
  if (total === undefined) throw new Error("incomplete usage");
  const size = (name) => sizes.get(path.join(stateDir, name)) || 0;
  const background = size("workspaces/.background");
  const groups = {
    workspaces: size("workspaces") - background,
    background,
    integration: size("runtime-integration"),
    agents: size("agents"),
    programs: size("runtime-bin"),
    accounts: size("runtime-accounts"),
  };
  const other = total - Object.values(groups).reduce((sum, n) => sum + n, 0);
  if (other < 0 || groups.workspaces < 0) throw new Error("inconsistent usage");
  let lastCheck = null;
  try {
    const dir = path.join(stateDir, ".storage-optimization-v1");
    validateCanonicalOwnedDirectory(dir, { trustedRoot });
    const status = JSON.parse(readPrivateFile(path.join(dir, "status.json"), { maxBytes: 1024 }));
    if (
      Number.isSafeInteger(status.checkedAt) &&
      status.checkedAt > 0 &&
      status.checkedAt <= Date.now()
    ) {
      lastCheck = { at: status.checkedAt, pending: status.pending === true };
    }
  } catch {
    /* An older Service or the first run may have no result. */
  }
  return { total, groups: { ...groups, other }, lastCheck };
}

function registerDesktopStorageIpc({ ipcMain, getMainWindow, getUiOrigin, getPaths, shell }) {
  const trusted = (event) =>
    trustedRenderer(event, getMainWindow, getUiOrigin) &&
    /^#\/settings(?:\?|$)/u.test(new URL(event.senderFrame.url).hash);
  let scanning;
  ipcMain.handle("shoggoth:storage:read", async (event, ...args) => {
    if (!trusted(event) || args.length) return null;
    try {
      scanning ??= inspectDesktopStorage(getPaths()).finally(() => {
        scanning = null;
      });
      const result = await scanning;
      return trusted(event) ? result : null;
    } catch {
      return null;
    }
  });
  ipcMain.handle("shoggoth:storage:open", async (event, kind, ...args) => {
    if (!trusted(event) || args.length || !["workspaces", "background"].includes(kind))
      return false;
    try {
      const { stateDir, trustedRoot } = getPaths();
      const dir = path.join(stateDir, "workspaces", kind === "background" ? ".background" : "");
      validateCanonicalOwnedDirectory(dir, { trustedRoot });
      return (await shell.openPath(dir)) === "";
    } catch {
      return false;
    }
  });
  return {
    dispose() {
      ipcMain.removeHandler("shoggoth:storage:read");
      ipcMain.removeHandler("shoggoth:storage:open");
    },
  };
}

module.exports = { inspectDesktopStorage, registerDesktopStorageIpc };
