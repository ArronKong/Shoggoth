#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { viteArtworkFixturePlugin } from "./fixtures/vite-artwork-esbuild.cjs";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const require = createRequire(path.join(root, "package.json"));
const { startStaticServer } = require("./app/static-server");
const requireFromUi = createRequire(path.join(uiRoot, "package.json"));
const { build } = requireFromUi("esbuild");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-agent-capsule-"));
const avatarPreview = process.argv.includes("--avatar-preview");
const taskReceipts = process.argv.includes("--task-receipts");
const followUps = taskReceipts || process.argv.includes("--follow-ups");
let serving = false;
let server;
let assetServer;
try {
  const bundle = await build({
    entryPoints: [path.join(root, "scripts/fixtures/chat-agent-capsule.tsx")],
    bundle: true,
    write: false,
    format: "esm",
    external: ["/fonts/*"],
    define: { "process.env.NODE_ENV": '"production"' },
    alias: {
      react: path.dirname(requireFromUi.resolve("react/package.json")),
      "react-dom": path.dirname(requireFromUi.resolve("react-dom/package.json")),
    },
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".png": "dataurl" },
    outfile: path.join(temp, "fixture.js"),
    nodePaths: [path.join(uiRoot, "node_modules")],
    logLevel: "silent",
    plugins: [viteArtworkFixturePlugin(root)],
  });
  const title = avatarPreview ? "更换头像 · Shoggoth 预览" : "Agent 胶囊交互 · 隔离预览";
  fs.writeFileSync(
    path.join(temp, "index.html"),
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title><link rel="stylesheet" href="fixture.css"><style>html,body,#root{margin:0;width:100%;height:100%}#root{display:flex;flex-direction:column}</style><div id="root"></div><script type="module" src="fixture.js"></script>`,
  );
  const userDataRoot = path.join(temp, "app-data");
  const avatarDir = path.join(userDataRoot, "agent-avatars");
  fs.mkdirSync(avatarDir, { recursive: true });
  const defaultAvatar = require("./app/assets/agent-avatars/builtin/manifest.json").entries[0].file;
  fs.copyFileSync(
    path.join(root, "app/assets/agent-avatars/builtin", defaultAvatar),
    path.join(avatarDir, "capsule-shrimp.jpg"),
  );
  assetServer = await startStaticServer(0, { homeDir: path.join(temp, "home"), userDataRoot });
  server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://fixture").pathname;
    if (pathname.startsWith("/fonts/")) {
      const fonts = path.join(uiRoot, "public/fonts");
      const font = path.resolve(fonts, pathname.slice("/fonts/".length));
      if (!font.startsWith(fonts + path.sep) || !fs.existsSync(font)) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.end(fs.readFileSync(font));
      return;
    }
    if (pathname.startsWith("/avatar/")) {
      const upstream = http.request(
        {
          hostname: "127.0.0.1",
          port: assetServer.port,
          path: req.url,
          method: req.method,
          headers: req.headers,
        },
        (incoming) => {
          res.writeHead(incoming.statusCode, incoming.headers);
          incoming.pipe(res);
        },
      );
      upstream.on("error", () => res.destroy());
      req.pipe(upstream);
      return;
    }
    const file = { "/": "index.html", "/fixture.js": "fixture.js", "/fixture.css": "fixture.css" }[
      pathname
    ];
    if (!file) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.setHeader(
      "Content-Type",
      file.endsWith("js") ? "text/javascript" : file.endsWith("css") ? "text/css" : "text/html",
    );
    res.end(
      bundle.outputFiles.find((output) => path.basename(output.path) === file)?.contents ??
        fs.readFileSync(path.join(temp, file)),
    );
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const url = `http://127.0.0.1:${server.address().port}/${avatarPreview ? "?avatar-preview" : taskReceipts ? "?follow-ups&task-receipts" : followUps ? "?follow-ups" : ""}#/chat`;
  if (process.argv.includes("--serve") || avatarPreview) {
    serving = true;
    console.log(`PREVIEW ${url}`);
    const close = async () => {
      server.close();
      server.closeAllConnections();
      await assetServer.close();
      fs.rmSync(temp, { recursive: true, force: true });
      process.exit();
    };
    process.on("SIGTERM", close);
    process.on("SIGINT", close);
  } else {
    const reviewDir = process.env.CHAT_CAPSULE_REVIEW_DIR || path.join(temp, "review");
    fs.mkdirSync(reviewDir, { recursive: true });
    const main = path.join(temp, "main.cjs");
    fs.writeFileSync(
      main,
      `const { app, BrowserWindow } = require("electron");
const fs = require("node:fs");
app.setPath("userData", ${JSON.stringify(path.join(temp, "profile"))});
if (${followUps}) app.commandLine.appendSwitch("disable-http-cache");
app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false, width: 1360, height: 950, webPreferences: { backgroundThrottling: false } });
  window.webContents.on("console-message", (_event, ...details) => console.error("Renderer:", ...details));
  let passed = false;
  try {
    await window.loadURL(${JSON.stringify(url)});
    // The offscreen window needs document focus for Chromium to apply :focus styles.
    window.webContents.debugger.attach("1.3");
    await window.webContents.debugger.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
    if (${taskReceipts}) {
      for (const immersive of [false, true]) {
        window.setSize(immersive ? 820 : 1140, 720);
        if (immersive) await window.loadURL(${JSON.stringify(url.replace("#", "&immersive&lang=en#"))});
        const expected = immersive ? ["A scheduled task was saved", "A schedule and a follow-up were saved"] :
          ["定时任务已保存", "定时任务和跟进均有保存记录"];
        let matched = false;
        for (let attempt = 0; attempt < 100; attempt++) {
          const body = await window.webContents.executeJavaScript("document.body.innerText", true);
          if (expected.every(text => body.includes(text)) && !body.includes("_SAVED_REPLY_INTERRUPTED")) { matched = true; break; }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        if (!matched) throw Error("Saved receipt missing from the live chat timeline");
        await new Promise(resolve => setTimeout(resolve, 400));
        fs.writeFileSync(${JSON.stringify(reviewDir)} + (immersive ? "/task-receipts-en.png" : "/task-receipts.png"), (await window.webContents.capturePage()).toPNG());
        console.log(JSON.stringify({ passed: true, immersive }));
      }
      passed = true;
      return;
    }
    if (${followUps}) {
      const { runFollowUps } = await import(${JSON.stringify(new URL("./follow-up-ui-regression.mjs", import.meta.url).href)});
      await runFollowUps(window, ${JSON.stringify(reviewDir)}, ${JSON.stringify(url)});
      passed = true;
      return;
    }
    console.log(JSON.stringify(await window.webContents.executeJavaScript("window.runCapsuleFixture()", true)));
    // Establish real keyboard modality before testing :focus-visible. Programmatic
    // focus alone retains the preceding pointer modality in Chromium.
    window.webContents.focus();
    window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Tab" });
    window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Tab" });
    console.log(JSON.stringify(await window.webContents.executeJavaScript("window.runCapsuleMotionFixture()", true)));
    await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    console.log(JSON.stringify(await window.webContents.executeJavaScript("window.runCapsuleMotionFixture(true)", true)));
    await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    window.webContents.debugger.detach();
    console.log(JSON.stringify(await window.webContents.executeJavaScript("window.runAvatarPickerFixture()", true)));
    const shots = [
      ["profile", "light", 1380, 900], ["artifacts", "light", 1360, 950], ["cron", "light", 1360, 950],
      ["inspiration", "light", 1360, 950], ["profile", "dark", 1360, 950], ["profile", "light", 600, 800],
      ["inspiration", "light", 600, 800], ["profile", "light", 390, 844], ["inspiration", "light", 390, 844],
      ["avatar-picker", "light", 1380, 1240], ["avatar-picker", "light", 1100, 800],
      ["avatar-picker", "light", 600, 800], ["avatar-picker", "dark", 390, 844],
    ];
    for (const [view, theme, width, height] of shots) {
      window.setSize(width, height);
      await window.webContents.executeJavaScript("window.prepareCapsuleShot(" + JSON.stringify(view) + "," + JSON.stringify(theme) + ")", true);
      if (view === "profile" && width <= 600) {
        console.log(JSON.stringify(await window.webContents.executeJavaScript("window.runCapsuleMotionFixture()", true)));
        await window.webContents.executeJavaScript("window.prepareCapsuleShot(" + JSON.stringify(view) + "," + JSON.stringify(theme) + ")", true);
      }
      let geometry;
      // Watch several frames so a height/visibility feedback loop cannot pass
      // just because the screenshot happened to land on its smaller frame.
      for (let sample = 0; sample < 4; sample++) {
        geometry = await window.webContents.executeJavaScript(
        "(() => { const header = document.querySelector('.chat-header'); const region = document.getElementById('chat-agent-panel'); const composer = document.querySelector('.chat-botdock'); const bounds = header.closest('.chat-conv').getBoundingClientRect(); const rect = header.getBoundingClientRect(); const css = getComputedStyle(header); return { topGap: rect.top - bounds.top, bottomGap: bounds.bottom - rect.bottom, expectedTop: parseFloat(css.marginTop), expectedBottom: parseFloat(css.marginBottom), assets: Array.from(header.querySelectorAll('.chat-header__row button > img')).map(img => ({width: img.getBoundingClientRect().width, height: img.getBoundingClientRect().height, loaded: img.complete && img.naturalWidth > 0})), width: header.offsetWidth, headerHeight: header.offsetHeight, regionHeight: region.offsetHeight, overflow: header.scrollWidth > header.clientWidth + 1, overlapsComposer: header.getBoundingClientRect().bottom > composer.getBoundingClientRect().top - 8, controls: Array.from(header.querySelectorAll('.chat-header__tools > button:not([hidden])')).map(button => ({title: button.title, disabled: button.disabled})) }; })()", true);
        if (geometry.overflow) throw Error("Capsule overflow at " + width + "px " + JSON.stringify(geometry));
        if (Math.abs(geometry.topGap - geometry.expectedTop) > 1 || Math.abs(geometry.bottomGap - geometry.expectedBottom) > 1) throw Error("Panel must fill the available conversation at " + width + "px " + JSON.stringify(geometry));
        if (geometry.assets.some(asset => !asset.loaded || ![16.565, 15, 24, 40].some(size => Math.abs(asset.width - size) < .1))) throw Error("Header icon geometry changed: " + JSON.stringify(geometry.assets));
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      const shot = await window.webContents.capturePage();
      fs.writeFileSync(${JSON.stringify(reviewDir)} + "/" + view + "-" + theme + "-" + width + ".png", shot.toPNG());
      console.log(JSON.stringify({ view, theme, viewport: [width, height], ...geometry }));
    }
    await window.loadURL(${JSON.stringify(url)});
    console.log(JSON.stringify(await window.webContents.executeJavaScript("window.runCreateAvatarFixture()", true)));
    passed = true;
  } catch (error) {
    console.error(error);
    console.error(await window.webContents.executeJavaScript("JSON.stringify({ text: document.body.innerText.slice(0, 2500), error: window.fixtureError, requests: window.requests?.slice(-8) })").catch(String));
  } finally { window.destroy(); app.exit(passed ? 0 : 1); }
});`,
    );
    const child = require("electron");
    const result = await new Promise((resolve) => {
      // Keep the loopback server responsive while Electron executes the fixture.
      const childProcess = spawn(child, [main], {
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
      });
      let stdout = "",
        stderr = "";
      childProcess.stdout.on("data", (value) => {
        stdout += value;
      });
      childProcess.stderr.on("data", (value) => {
        stderr += value;
      });
      const timeout = setTimeout(() => childProcess.kill("SIGTERM"), followUps ? 120_000 : 60_000);
      childProcess.on("error", (error) => {
        clearTimeout(timeout);
        resolve({ status: null, stdout, stderr: String(error) });
      });
      childProcess.on("close", (status, signal) => {
        clearTimeout(timeout);
        resolve({ status, signal, stdout, stderr });
      });
    });
    server.close();
    server.closeAllConnections();
    process.stdout.write(result.stdout);
    if (result.status !== 0) process.stderr.write(result.stderr);
    assert.equal(result.status, 0, "Agent capsule UI fixture must exit naturally with success");
    assert.match(result.stdout, /"passed":true/);
    if (followUps) {
      assert.match(
        result.stdout,
        /"passed":true,"immersive":false/,
        "Standard follow-up regression must finish",
      );
      assert.match(
        result.stdout,
        /"passed":true,"immersive":true/,
        "Immersive follow-up regression must finish",
      );
    }
  }
} finally {
  if (!serving) {
    server?.close();
    server?.closeAllConnections();
    await assetServer?.close();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}
