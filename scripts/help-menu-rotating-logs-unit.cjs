"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const test = require("node:test");

const { resolveServicePaths } = require("../app/agent-service/paths");
const {
  appendRotatingLog,
  createRotatingLineWriter,
  redactLogText,
  resolveSafeLogPath,
  sanitizeLogId,
} = require("../app/core/rotating-log");
const { buildHelpMenuTemplate, DOCUMENTATION_URL, REPORT_ISSUE_URL } = require("../app/help-menu");
const { CHANNELS, registerDesktopTelemetryIpc } = require("../app/desktop-telemetry-ipc");
const { StdioMcpClient } = require("../app/agent-service/native-mcp-client-manager");
const { installServiceProcessFailureHandler } = require("../app/agent-service/process-failure-handler");
const { BackendRegistry } = require("../app/core/backend-registry");

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-logs-test-"));
}

test("resolveServicePaths defines canonical logsDir under userDataRoot", () => {
  const tmp = makeTempDir();
  try {
    const paths = resolveServicePaths({ userDataRoot: tmp });
    assert.equal(paths.logsDir, path.join(tmp, "logs"));
    assert.ok(Object.isFrozen(paths));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("redactLogText strips API keys, bearer tokens, auth headers, and secret env values", () => {
  const secretVal = "super-secret-env-value-98765";
  const fakeOpenAiKey = `sk-proj-${"A".repeat(20)}`;
  const fakeGithubToken = `ghp_${"B".repeat(20)}`;
  const fakeAnthropicKey = `sk-ant-api03-${"C".repeat(20)}`;
  const input = [
    "Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.abc.def",
    `x-api-key: ${fakeAnthropicKey}`,
    `OPENAI_API_KEY=${fakeOpenAiKey}`,
    `GITHUB_TOKEN=${fakeGithubToken}`,
    `custom=${secretVal}`,
    "api_key=my_raw_secret_key_value",
  ].join("\n");

  const output = redactLogText(input, [secretVal]);
  assert.doesNotMatch(output, /eyJhbGciOi/);
  assert.doesNotMatch(output, /sk-ant-api03/);
  assert.doesNotMatch(output, /sk-proj-AAAAA/);
  assert.doesNotMatch(output, /ghp_BBBBB/);
  assert.doesNotMatch(output, /super-secret-env-value-98765/);
  assert.doesNotMatch(output, /my_raw_secret_key_value/);
  assert.match(output, /\[REDACTED\]/);
});

test("resolveSafeLogPath rejects traversal, separators, NUL bytes, and invalid characters", () => {
  const logsDir = "/tmp/shoggoth-safe-logs";
  assert.equal(resolveSafeLogPath(logsDir, "ui.log"), path.join(logsDir, "ui.log"));
  assert.equal(resolveSafeLogPath(logsDir, "mcp-my_server.1.log"), path.join(logsDir, "mcp-my_server.1.log"));

  for (const bad of [
    "",
    ".",
    "..",
    "../secret.txt",
    "sub/ui.log",
    "sub\\ui.log",
    "ui.log\0.txt",
    "a..b.log",
    "bad space.log",
    "bad$char.log",
    null,
    undefined,
    123,
  ]) {
    assert.equal(resolveSafeLogPath(logsDir, bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test("appendRotatingLog caps file size and maintains 1 rotated backup (.log.1)", () => {
  const tmp = makeTempDir();
  const logsDir = path.join(tmp, "logs");
  try {
    const chunk = "x".repeat(80);
    for (let i = 0; i < 6; i++) {
      assert.equal(appendRotatingLog(logsDir, "ui.log", `${i}:${chunk}`, { maxBytes: 256 }), true);
    }
    const currentPath = path.join(logsDir, "ui.log");
    const backupPath = path.join(logsDir, "ui.log.1");
    assert.ok(fs.existsSync(currentPath), "ui.log must exist");
    assert.ok(fs.existsSync(backupPath), "ui.log.1 backup must exist after rotation");
    assert.ok(fs.statSync(currentPath).size <= 256, "ui.log must stay within maxBytes");
    assert.ok(fs.statSync(backupPath).size <= 256, "ui.log.1 must stay within maxBytes");
    // Ensure no .2 backup is created.
    assert.equal(fs.existsSync(path.join(logsDir, "ui.log.2")), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("StdioMcpClient captures redacted stderr to mcp-<serverId>.log", async () => {
  const tmp = makeTempDir();
  const logsDir = path.join(tmp, "logs");
  try {
    const fakeChild = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      pid: 99999,
      kill() {},
    });
    const client = new StdioMcpClient(
      { id: "figma-local", command: "node", args: [] },
      {
        spawn: () => fakeChild,
        logsDir,
        serverId: "figma-local",
        secretEnv: { FIGMA_SECRET: "figma-top-secret-9999" },
        readinessTimeoutMs: 200,
      },
    );
    const startPromise = client.start();
    fakeChild.stderr.write("Starting server with Authorization: Bearer token_abc123456789\n");
    fakeChild.stderr.write("Env leaked figma-top-secret-9999 on crash\n");
    fakeChild.stderr.end();
    fakeChild.emit("exit", 1, null);
    await assert.rejects(startPromise);

    const logFile = path.join(logsDir, `mcp-${sanitizeLogId("figma-local")}.log`);
    assert.ok(fs.existsSync(logFile), "mcp-figma-local.log must be written");
    const content = fs.readFileSync(logFile, "utf8");
    assert.match(content, /Starting server with Authorization: Bearer \[REDACTED\]/);
    assert.match(content, /Env leaked \[REDACTED\] on crash/);
    assert.match(content, /\[exit\] code=1/);
    assert.doesNotMatch(content, /token_abc123456789/);
    assert.doesNotMatch(content, /figma-top-secret-9999/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("desktop-telemetry-ipc openLogsFolder validates paths and recordUiCrash writes ui.log", async () => {
  const tmp = makeTempDir();
  const logsDir = path.join(tmp, "logs");
  const ipcMain = new EventEmitter();
  const handlers = new Map();
  ipcMain.handle = (channel, handler) => handlers.set(channel, handler);
  ipcMain.removeHandler = (channel) => handlers.delete(channel);
  const powerMonitor = new EventEmitter();
  powerMonitor.getSystemIdleState = () => "active";
  const webContents = { mainFrame: { url: "http://127.0.0.1:18888/#/chat" }, isDestroyed: () => false };
  const w = Object.assign(new EventEmitter(), {
    webContents,
    isDestroyed: () => false,
    isVisible: () => true,
    isFocused: () => true,
    isMinimized: () => false,
  });
  const shellCalls = [];
  const shell = {
    openPath: async (p) => { shellCalls.push(["openPath", p]); return ""; },
    showItemInFolder: (p) => { shellCalls.push(["showItemInFolder", p]); },
  };
  const { dispose } = registerDesktopTelemetryIpc({
    ipcMain,
    getMainWindow: () => w,
    getUiOrigin: () => "http://127.0.0.1:18888",
    powerMonitor,
    telemetry: { recordActivity() {}, recordSignal() {}, getSettings() { return {}; }, setPreference() { return {}; } },
    shell,
    getLogsDir: () => logsDir,
  });

  try {
    const trusted = { sender: webContents, senderFrame: webContents.mainFrame };
    const openLogs = handlers.get(CHANNELS.openLogsFolder);
    const recordCrash = handlers.get(CHANNELS.recordUiCrash);

    // Invalid filenames fail closed without invoking shell
    for (const invalid of ["../etc/passwd", "foo/bar.log", "a\\b.log", "bad space.log"]) {
      assert.equal(await openLogs(trusted, invalid), "failed");
    }
    assert.equal(shellCalls.length, 0);

    // Opening logs folder with no argument opens logsDir
    assert.equal(await openLogs(trusted), "opened");
    assert.deepEqual(shellCalls.at(-1), ["openPath", logsDir]);

    // Recording a UI crash writes redacted crash entry to ui.log
    const recorded = await recordCrash(trusted, {
      route: "#/chat",
      message: "TypeError: failed with Bearer secret_token_1234567890",
      stack: "at ChatView (ChatView.tsx:10:2)",
    });
    assert.equal(recorded, true);
    const uiLogPath = path.join(logsDir, "ui.log");
    const uiLog = fs.readFileSync(uiLogPath, "utf8");
    assert.match(uiLog, /\[ui-crash\] route=#\/chat/);
    assert.doesNotMatch(uiLog, /secret_token_1234567890/);
    assert.match(uiLog, /Bearer \[REDACTED\]/);

    // Revealing existing ui.log uses showItemInFolder
    assert.equal(await openLogs(trusted, "ui.log"), "opened");
    assert.deepEqual(shellCalls.at(-1), ["showItemInFolder", uiLogPath]);
  } finally {
    dispose();
    assert.equal(handlers.size, 0);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Help menu template includes Documentation, Report an Issue, Open Logs Folder, and Troubleshooting -> Toggle Developer Tools", () => {
  const openedUrls = [];
  let openedLogs = 0;
  let savedDiag = 0;
  const strings = {
    "menu.help": "Help",
    "menu.help.documentation": "Documentation",
    "menu.help.reportIssue": "Report an Issue",
    "menu.help.openLogsFolder": "Open Logs Folder",
    "menu.help.saveDiagnosticReport": "Save Diagnostic Report…",
    "menu.help.troubleshooting": "Troubleshooting",
    "menu.help.toggleDevTools": "Toggle Developer Tools",
  };
  const menu = buildHelpMenuTemplate({
    T: (k) => strings[k] || k,
    openExternal: (url) => openedUrls.push(url),
    openLogsFolder: () => { openedLogs++; },
    saveDiagnosticReport: () => { savedDiag++; },
  });

  assert.equal(menu.role, "help");
  assert.equal(menu.label, "Help");
  const docs = menu.submenu.find((item) => item.label === "Documentation");
  const issue = menu.submenu.find((item) => item.label === "Report an Issue");
  const logs = menu.submenu.find((item) => item.label === "Open Logs Folder");
  const diag = menu.submenu.find((item) => item.label === "Save Diagnostic Report…");
  const troubleshooting = menu.submenu.find((item) => item.label === "Troubleshooting");
  assert.ok(docs && issue && logs && diag && troubleshooting);
  const devTools = troubleshooting.submenu.find((item) => item.role === "toggleDevTools");
  assert.ok(devTools, "Toggle Developer Tools must be in Troubleshooting submenu");

  docs.click();
  issue.click();
  logs.click();
  diag.click();
  assert.deepEqual(openedUrls, [DOCUMENTATION_URL, REPORT_ISSUE_URL]);
  assert.equal(openedLogs, 1);
  assert.equal(savedDiag, 1);
});

test("process-failure-handler writes redacted crash to agent-service.log and BackendRegistry writes backend-<id>.log", async () => {
  const tmp = makeTempDir();
  const logsDir = path.join(tmp, "logs");
  try {
    const emitter = new EventEmitter();
    let exitCode = null;
    const detach = installServiceProcessFailureHandler({
      emitter,
      paths: { logsDir },
      record: () => {},
      exit: (code) => { exitCode = code; },
    });
    emitter.emit("uncaughtException", new Error("Boom with sk-ant-api03-1234567890abcdef"), "uncaughtException");
    detach();
    assert.equal(exitCode, 1);
    const svcLog = fs.readFileSync(path.join(logsDir, "agent-service.log"), "utf8");
    assert.match(svcLog, /\[uncaughtException\]/);
    assert.doesNotMatch(svcLog, /sk-ant-api03-1234567890abcdef/);

    const registry = new BackendRegistry({ logsDir });
    registry.backends.set("openclaw", {
      id: "openclaw",
      name: "OpenClaw",
      async getStatus() { throw new Error("Connect failed Bearer abcdef1234567890"); },
    });
    const statuses = await registry.getStatus();
    assert.equal(statuses[0].connected, false);
    const backendLog = fs.readFileSync(path.join(logsDir, "backend-openclaw.log"), "utf8");
    assert.match(backendLog, /\[status-error\]/);
    assert.doesNotMatch(backendLog, /abcdef1234567890/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("createRotatingLineWriter buffers partial chunks and flushes cleanly", () => {
  const tmp = makeTempDir();
  const logsDir = path.join(tmp, "logs");
  try {
    const writer = createRotatingLineWriter(logsDir, "mcp-chunk.log");
    writer.push("first ");
    writer.push("line\nsecond line");
    writer.flush();
    const content = fs.readFileSync(path.join(logsDir, "mcp-chunk.log"), "utf8");
    assert.match(content, /first line/);
    assert.match(content, /second line/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
