#!/usr/bin/env node

import assert from "node:assert/strict";
import fs from "node:fs";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const script = fileURLToPath(import.meta.url);
const samplesPerCase = 20;
const cases = [
  { name: "empty", count: 0 },
  { name: "idle", count: 1 },
  { name: "queued-list", count: 100 },
];

async function launch(root) {
  const home = fs.realpathSync(fs.mkdtempSync("/private/tmp/follow-up-perf-"));
  const env = { HOME: home, TMPDIR: home, PATH: process.env.PATH, NO_PROXY: "localhost,127.0.0.1" };
  const preview = spawn(
    process.execPath,
    [path.join(root, "scripts", "chat-agent-capsule-ui.mjs"), "--serve", "--follow-ups"],
    { env, stdio: ["ignore", "pipe", "inherit"] },
  );
  const serverClosed = once(preview, "exit");
  const lines = createInterface({ input: preview.stdout });
  let electron, electronClosed;
  try {
    const url = await Promise.race([
      (async () => {
        for await (const line of lines) if (line.startsWith("PREVIEW ")) return line.slice(8);
      })(),
      serverClosed.then(([status]) => {
        throw Error("Fixture exited before listening: " + status);
      }),
      new Promise((_, reject) =>
        setTimeout(() => reject(Error("Fixture startup timed out")), 30_000).unref(),
      ),
    ]);
    assert.match(url, /^http:\/\/127\.0\.0\.1:/);
    electron = spawn(require("electron"), [script, "--electron-fixture", home, url], {
      env,
      stdio: "inherit",
    });
    electronClosed = once(electron, "exit");
    const timeout = setTimeout(() => electron.kill("SIGTERM"), 150_000);
    try {
      assert.deepEqual(await electronClosed, [0, null]);
    } finally {
      clearTimeout(timeout);
    }
  } finally {
    lines.close();
    if (electron && electron.exitCode === null && electron.signalCode === null) {
      electron.kill("SIGKILL");
      await electronClosed;
    }
    if (preview.exitCode === null && preview.signalCode === null) preview.kill("SIGTERM");
    await serverClosed;
    fs.rmSync(home, { recursive: true, force: true });
  }
}

// Serialized into a fresh renderer document for every sample. The page itself
// is the project's ChatPage and uses the capsule's synthetic chat and Cron data.
async function measurePanel(immersive, count) {
  const endTime = performance.now() + 10_000;
  while (!window.followUpFixture?.header()?.querySelector(".chat-header__tools")) {
    if (window.fixtureError || performance.now() > endTime)
      throw Error(window.fixtureError || "Chat header not ready");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const { clickPanel, header, i18n, wait, sessions, check } = window.followUpFixture;
  await wait(
    () => window.requests.some((url) => url.startsWith("/__api/status")),
    "mock connection status",
  );
  const now = Date.now();
  const reminders = Array.from({ length: count }, (_, index) => {
    const { agentId, key } = sessions[0];
    return {
      agentId,
      id: "follow-" + (index + 1).toString(16).padStart(64, "0"),
      revision: 1,
      sessionKey: key,
      name: "Queued follow-up " + (index + 1),
      state: "waiting",
      reason: null,
      createdAt: now - 60_000,
      updatedAt: now - 30_000,
      deadlineAt: now + 60_000,
      lastVerifiedAt: now - 30_000,
      nextCheckAt: now + 30_000,
      timeZone: "Asia/Shanghai",
      onReply: "notify",
      ifNoReply: "remind",
      tracking: { group: "active", actions: ["pause", "cancel", "reschedule"] },
    };
  });
  const pageSizes = [];
  const backgroundReads = [];
  window.followUpFetch = async (url) => {
    if (url.pathname === "/__api/follow-ups/capabilities") {
      backgroundReads.push(url.pathname);
      return Response.json({ supported: false, sources: [] });
    }
    check(url.pathname === "/__api/follow-ups", "Only list and capability reads are expected");
    const { searchParams } = url;
    const cursor = searchParams.get("cursor");
    const limit = Number(searchParams.get("limit") ?? Math.max(1, count));
    const start = cursor ? reminders.findIndex((item) => item.id === cursor) + 1 : 0;
    check(!cursor || start > 0, "Pagination cursor must name a previously served row");
    check(Number.isSafeInteger(limit) && limit > 0, "Pagination limit must be positive");
    const items = reminders.slice(start, start + limit);
    pageSizes.push(items.length);
    return Response.json({
      supported: true,
      items,
      nextCursor: start + items.length < count ? items.at(-1)?.id : null,
    });
  };
  const tabs = () => document.querySelector('button[role="tab"][value="follow-ups"]');
  const cronReady = () => {
    const panel = document.querySelector(
      '[role="tabpanel"]:not([hidden])[aria-label="' + i18n.t("chat.agentPanelCron") + '"]',
    );
    return (
      tabs() &&
      ["每天早上的灵感整理", "周末阅读回顾"].every((name) => panel?.textContent.includes(name))
    );
  };
  const listReady = () => {
    const panel = document.querySelector(
      '[role="tabpanel"]:not([hidden])[aria-label="' + i18n.t("chat.followUp.tab") + '"]',
    );
    if (!panel || pageSizes.length === 0) return false;
    const rows = panel.querySelectorAll("button[data-follow-up-id]:not([disabled])");
    return count
      ? rows.length === count
      : rows.length === 0 && panel.textContent.includes(i18n.t("chat.followUp.empty"));
  };
  const button = () =>
    immersive
      ? document.querySelector(
          'button[title="' + i18n.t("chat.panelCron") + '"]:not(.chat-headbtn)',
        )
      : header().querySelectorAll(".chat-header__tools > button:not([hidden])")[1];
  await wait(button, "task panel button");
  // Give the already-mounted chat a render turn. A hidden window need not
  // deliver animation-frame callbacks, so bound this untimed wait.
  await new Promise((resolve) => {
    const fallback = setTimeout(resolve, 50);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        clearTimeout(fallback);
        resolve();
      }),
    );
  });
  check(
    !tabs() && pageSizes.length === 0,
    "The first measured panel open must start closed and uncached",
  );

  function timeClick(clicked, ready, label) {
    return new Promise((resolve, reject) => {
      const observer = new MutationObserver(done);
      const alarm = setTimeout(() => {
        observer.disconnect();
        reject(Error("Timed out: " + label + "; " + document.body.innerText.slice(0, 1400)));
      }, 4_000);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      });
      const startedAt = performance.now();
      function done() {
        if (!ready()) return;
        observer.disconnect();
        clearTimeout(alarm);
        resolve(performance.now() - startedAt);
      }
      clicked();
      done();
    });
  }
  const panelMs = await timeClick(
    () => (immersive ? button().click() : clickPanel("cron")),
    cronReady,
    "Cron rows usable",
  );
  check(pageSizes.length === 0, "Opening Cron must not prefetch follow-ups");
  const followUpsMs = await timeClick(() => tabs().click(), listReady, "follow-up list usable");
  check(
    pageSizes.reduce((sum, size) => sum + size, 0) === count,
    "The renderer must receive the complete task list",
  );
  return { panelMs, followUpsMs, pageSizes, backgroundReads };
}

function summarize(values) {
  const sorted = values.toSorted((a, b) => a - b);
  function percentile(fraction) {
    return Math.round(sorted[Math.ceil(sorted.length * fraction) - 1] * 100) / 100;
  }
  return { p50: percentile(0.5), p95: percentile(0.95) };
}

async function within(promise, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Timed out: " + label)), 14_000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function measure(home, fixture) {
  const { app, BrowserWindow } = require("electron");
  app.setPath("userData", path.join(home, "electron"));
  app.setPath("sessionData", path.join(home, "session"));
  app.commandLine.appendSwitch("disable-http-cache");
  await app.whenReady();
  const win = new BrowserWindow({
    show: false,
    width: 1180,
    height: 820,
    webPreferences: { backgroundThrottling: false },
  });
  try {
    const origin = new URL(fixture).origin;
    win.webContents.session.webRequest.onBeforeRequest((req, done) =>
      done({ cancel: new URL(req.url).origin !== origin }),
    );
    await within(win.loadURL(fixture), "warm the chat renderer");
    win.webContents.debugger.attach("1.3");
    await within(
      win.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true }),
      "enable renderer focus emulation",
    );
    for (const immersive of [false, true]) {
      const metrics = Object.fromEntries(cases.map(({ name }) => [name, []]));
      for (let sample = 0; sample <= samplesPerCase; sample++) {
        // Rotate the order to reduce bias from competing processes or warm-up.
        for (let offset = 0; offset < cases.length; offset++) {
          const { name, count } = cases[(sample + offset) % cases.length];
          const url = new URL(fixture);
          if (immersive) url.searchParams.set("immersive", "");
          url.searchParams.set("perf", immersive + "-" + sample + "-" + count);
          await within(win.loadURL(url.href), "load chat fixture " + url.href);
          const result = await within(
            win.webContents.executeJavaScript(
              "(" + measurePanel.toString() + ")(" + immersive + "," + count + ")",
              true,
            ),
            "measure chat fixture " + url.href,
          );
          if (sample) metrics[name].push(result);
        }
      }
      for (const { name, count } of cases) {
        const values = metrics[name];
        console.log(
          JSON.stringify({
            layout: immersive ? "immersive" : "standard",
            scenario: name,
            simulatedRows: count,
            samples: values.length,
            firstCronClickToUsableMs: summarize(values.map((row) => row.panelMs)),
            firstFollowUpClickToUsableMs: summarize(values.map((row) => row.followUpsMs)),
            measurements: values,
            fixture:
              "Electron ChatPage, synthetic API and gateway data, no actual Service, renderer DOM readiness in a warm Electron process",
          }),
        );
      }
    }
  } finally {
    win.destroy();
  }
}

if (process.versions.electron) {
  const flag = process.argv.indexOf("--electron-fixture");
  const target = process.argv[flag + 1];
  assert.ok(flag > 0 && target.startsWith("/private/tmp/follow-up-perf-"));
  const { app } = require("electron");
  measure(target, process.argv[flag + 2]).then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
} else {
  const flag = process.argv.indexOf("--root");
  assert.ok(flag < 0 || process.argv[flag + 1], "--root requires a checkout path");
  const root = fs.realpathSync(
    flag < 0 ? path.join(import.meta.dirname, "..") : process.argv[flag + 1],
  );
  console.log(JSON.stringify({ root, samplesPerCase, cases }));
  await launch(root);
}
