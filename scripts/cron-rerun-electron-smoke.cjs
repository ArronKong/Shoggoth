#!/usr/bin/env electron
"use strict";

// Run the production renderer and REST routes against disposable Cron backends.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { app, BrowserWindow } = require("electron");
const { AgentBackend } = require("../app/core/agent-backend");
const { BackendRegistry } = require("../app/core/backend-registry");
const { startStaticServer } = require("../app/static-server");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-cron-rerun-"));
app.setPath("userData", path.join(root, "electron"));
app.setPath("sessionData", path.join(root, "session"));
app.disableHardwareAcceleration();

const now = Date.now();
const scheduledAt = Math.max(new Date(now).setHours(0, 0, 0, 0), now - 90 * 60_000);
const makeJob = ({ id, name, backendId = "shoggoth", enabled = true, lastStatus = "error" }) => ({
  id,
  name,
  backendId,
  enabled,
  schedule: { kind: "at", at: new Date(scheduledAt).toISOString() },
  agentId: backendId === "hermes" ? "hermes-fixture" : "fixture-gemini",
  lastRunAt: scheduledAt,
  lastStatus,
  ...(lastStatus === "error" ? { lastError: "RUNTIME_AUTH_REQUIRED" } : {}),
});
const failed = makeJob({ id: "shoggoth:failed", name: "邮件摘要" });
const delivered = makeJob({ id: "shoggoth:delivered", name: "日报摘要", lastStatus: "ok" });
const paused = makeJob({
  id: "hermes-fixture:paused",
  name: "暂停的定时任务",
  backendId: "hermes",
  enabled: false,
});
paused.state = "paused";

class FixtureBackend extends AgentBackend {
  constructor(id, name, kind, jobs) {
    super();
    this.backendId = id;
    this.backendName = name;
    this.kind = kind;
    this.jobs = jobs;
    this.triggers = [];
  }

  get id() {
    return this.backendId;
  }
  get name() {
    return this.backendName;
  }
  getBackendDescriptor() {
    return {
      id: this.id,
      name: this.name,
      disconnectable: true,
      connectionMode: this.kind === "hermes" ? "managed-service" : "builtin-service",
      agentLifecycle: {},
      surfaces: { agents: true, cron: { kind: this.kind } },
    };
  }
  async getStatus() {
    return { id: this.id, name: this.name, connected: true, info: {} };
  }
  getAgents() {
    return [
      {
        id: this.jobs[0].agentId,
        name: this.id === "shoggoth" ? "Gemini" : "Hermes",
        backendId: this.id,
      },
    ];
  }
  async ownsResourceId(kind, id) {
    return kind === "cron" && this.jobs.some((job) => job.id === id);
  }
  async getCronJobs() {
    return this.jobs;
  }
  async getRecentCronRuns(options) {
    const { runs } = await super.getRecentCronRuns(options);
    return {
      runs: runs.map((run) =>
        run.jobId === delivered.id
          ? { ...run, completionStatus: "failed", deliveryStatus: "not-delivered" }
          : run,
      ),
    };
  }
  async getCronLatestDelivery(id) {
    const job = this.jobs.find((item) => item.id === id);
    return {
      startedAt: job.lastRunAt,
      status: job.lastStatus,
      durationMs: 2700,
      error: job.lastError,
      source: "none",
    };
  }
  async runCronJob(id, mode) {
    this.triggers.push({ id, mode });
    await this.gate;
    if (this.fail) throw new Error("定时任务暂时无法启动");
    return { runId: `manual-${this.triggers.length}`, runStarted: true };
  }
}

async function run() {
  assert.ok(
    fs.existsSync(path.resolve(__dirname, "../app/manage-ui/dist/index.html")),
    "Build the UI first",
  );
  const registry = new BackendRegistry();
  const native = new FixtureBackend("shoggoth", "Shoggoth", "native", [failed, delivered]);
  const hermes = new FixtureBackend("hermes", "Hermes", "hermes", [paused]);
  registry.register(native);
  registry.register(hermes);
  const config = {
    locale: "zh-CN",
    theme: "light",
    setupCompletedAt: 1,
    gatewayUrl: "",
    token: "",
  };
  const server = await startStaticServer(0, {
    registry,
    configStore: { read: () => config },
    homeDir: path.join(root, "home"),
    userDataRoot: path.join(root, "assets"),
  });
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 820,
    webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false },
  });
  const js = (code) => win.webContents.executeJavaScript(code);
  const dialog =
    'document.querySelector(\'[role="dialog"][data-modal-variant="report"]:not([inert])\')';
  const button = `${dialog}?.querySelector('button[aria-label="重新运行"]')`;
  const toastVisible = (message) =>
    `Array.from(document.querySelectorAll('[class*="toastTitle"]')).some(node => node.textContent === ${JSON.stringify(message)})`;

  async function until(check, label) {
    const deadline = Date.now() + 6000;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 35));
    }
    throw new Error(`Timed out waiting for ${label}`);
  }

  async function openReport(selector, name) {
    const entry = `Array.from(document.querySelectorAll(${JSON.stringify(selector)})).find(node => node.textContent.includes(${JSON.stringify(name)}))`;
    await until(() => js(`Boolean(${entry})`), name);
    await js(`${entry}.click()`);
    await until(
      () => js(`${dialog}?.querySelector('h2')?.textContent === ${JSON.stringify(name)}`),
      `${name} report`,
    );
  }

  async function closeReport() {
    await js(`${dialog}.querySelector('button[aria-label="关闭"]').click()`);
    await until(
      () => js(`!document.querySelector('[role="dialog"][data-modal-variant="report"]')`),
      "report to close",
    );
  }

  async function capture(name) {
    if (!process.env.CRON_RERUN_SCREENSHOTS) return;
    const output = path.resolve(process.env.CRON_RERUN_SCREENSHOTS);
    fs.mkdirSync(output, { recursive: true });
    await js("document.fonts.ready.then(() => new Promise(resolve => setTimeout(resolve, 260)))");
    fs.writeFileSync(
      path.join(output, `${name}.png`),
      (await win.webContents.capturePage()).toPNG(),
    );
  }

  try {
    for (const [index, [page, selector]] of [
      ["dashboard", ".dash-run"],
      ["cron", ".cal-ev"],
    ].entries()) {
      await win.loadURL(`${server.url}/?fixture=${page}#/${page}`);
      await openReport(selector, failed.name);
      assert.equal(await js(`${dialog}.dataset.tone`), "error");
      assert.equal(await js(`Boolean(${button}?.querySelector('svg'))`), true);
      await capture(`${page}-failed`);

      let finish;
      native.gate = new Promise((resolve) => {
        finish = resolve;
      });
      await js(`(() => { const run = ${button}; run.click(); run.click(); })()`);
      await until(() => native.triggers.length > index, `${page} retry request`);
      assert.equal(
        await js(`${button}.disabled && ${button}.getAttribute('aria-busy') === 'true'`),
        true,
      );
      if (page === "cron") await capture("cron-submitting");
      finish();
      await until(
        () => js(`${toastVisible("已发起重新运行")} && !${button}.disabled`),
        `${page} retry acknowledgement`,
      );
      assert.deepEqual(
        native.triggers,
        Array.from({ length: index + 1 }, () => ({ id: failed.id, mode: "force" })),
      );
      assert.equal(await js(`${dialog}.dataset.tone`), "error", "The historical report stays open");
      await closeReport();
      await openReport(selector, delivered.name);
      assert.equal(
        await js(`Boolean(${button})`),
        false,
        "Successful execution with a delivery failure has no rerun action",
      );
      await closeReport();
    }

    await openReport(".cal-ev", paused.name);
    await js(`${button}.click()`);
    await until(() => js(toastVisible("任务已暂停，启用后即可重新运行。")), "paused job feedback");
    assert.deepEqual(hermes.triggers, [], "A rerun must not resume a paused Hermes schedule");
    await closeReport();

    native.fail = true;
    await openReport(".cal-ev", failed.name);
    await js(`${button}.click()`);
    await until(
      () => js(`${toastVisible("定时任务暂时无法启动")} && !${button}.disabled`),
      "request failure and recovery",
    );
    assert.equal(
      native.triggers.length,
      3,
      "An unsuccessful request is never retried automatically",
    );
    console.log(
      "PASS Dashboard and Cron rerun, duplicate click, success visibility, paused job, and request failure",
    );
  } finally {
    win.destroy();
    await server.close();
  }
}

const watchdog = setTimeout(() => {
  console.error("Cron rerun Electron smoke timed out");
  app.exit(1);
}, 45_000);
app
  .whenReady()
  .then(run)
  .then(
    () => 0,
    (error) => {
      console.error(error);
      return 1;
    },
  )
  .then((code) => {
    clearTimeout(watchdog);
    fs.rmSync(root, { recursive: true, force: true });
    app.exit(code);
  });
