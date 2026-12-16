import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { viteArtworkFixturePlugin } from "./fixtures/vite-artwork-esbuild.cjs";

const root = path.resolve(import.meta.dirname, "..");
const uiRoot = path.join(root, "app/manage-ui");
const require = createRequire(path.join(uiRoot, "package.json"));
const { build } = require("esbuild");
const outputArg = process.argv.find((arg) => arg.startsWith("--output="));
const output = outputArg ? path.resolve(outputArg.slice("--output=".length)) : null;
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-agent-reconnect-ui-"));
const contentTypes = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
};
let server;
const waitForBackdrop = () =>
  new Promise((resolve) => {
    const deadline = Date.now() + 1600;
    const poll = () => {
      if (
        [...document.querySelectorAll("video")].some((video) => video.readyState >= 2) ||
        Date.now() >= deadline
      ) {
        setTimeout(resolve, 400);
      } else requestAnimationFrame(poll);
    };
    poll();
  });
try {
  await build({
    entryPoints: [path.join(root, "scripts/fixtures/chat-agent-reconnect.tsx")],
    outfile: path.join(temp, "fixture.js"),
    bundle: true,
    format: "esm",
    jsx: "automatic",
    plugins: [viteArtworkFixturePlugin(root)],
    alias: {
      react: path.dirname(require.resolve("react/package.json")),
      "react-dom": path.dirname(require.resolve("react-dom/package.json")),
    },
    nodePaths: [path.join(uiRoot, "node_modules")],
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".png": "dataurl" },
    logLevel: "silent",
  });
  fs.writeFileSync(
    path.join(temp, "index.html"),
    `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<title>聊天 Agent 重连隔离验收</title><link rel="stylesheet" href="/fixture.css">
<style>html,body,#root{margin:0;height:100%;min-height:0}#root{display:flex}#root>.chat-shell{width:100%}</style>
<div id="root"></div><script type="module" src="/fixture.js"></script></html>`,
  );
  const extensions = {
    "/": "index.html",
    "/fixture.js": "fixture.js",
    "/fixture.css": "fixture.css",
  };
  const avatarAssets = new Map([
    ["/avatar/hermes-coder", "shoggoth_codex.jpg"],
    ["/avatar/hermes-writer", "shoggoth_claude.jpg"],
    ["/avatar/hermes-research", "shoggoth_deepseek.jpg"],
    ["/avatar/hermes-default", "Shoggoth.jpg"],
  ]);
  server = createServer((request, response) => {
    const { pathname } = new URL(request.url, "http://127.0.0.1");
    const publicAsset =
      /^\/(?:fonts\/[\w-]+\/[\w.-]+\.(?:woff2|ttf|otf)|immersive\/[a-z]+\.mp4|glass-bg\.mp4|logo\.png)$/.test(
        pathname,
      );
    const avatar = avatarAssets.get(pathname);
    const file = extensions[pathname]
      ? path.join(temp, extensions[pathname])
      : avatar
        ? path.join(root, "app/assets/agent-avatars/builtin", avatar)
        : publicAsset
          ? path.join(uiRoot, "public", pathname)
          : null;
    if (!file || !fs.existsSync(file)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "Content-Type": contentTypes[path.extname(file)] });
    fs.createReadStream(file).pipe(response);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  if (output) fs.mkdirSync(output, { recursive: true });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const mainFile = path.join(temp, "main.cjs");
  fs.writeFileSync(
    mainFile,
    `
const { app, BrowserWindow, session } = require("electron");
const fs = require("node:fs");
const path = require("node:path");
const output = ${JSON.stringify(output)};
const origin = ${JSON.stringify(origin)};
app.setPath("userData", ${JSON.stringify(path.join(temp, "profile"))});
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    callback({ cancel: url.origin !== origin && !["data:", "blob:"].includes(url.protocol) });
  });
  const win = new BrowserWindow({
    show: false, width: 1400, height: 920, webPreferences: { backgroundThrottling: false },
  });
  const run = expression => win.webContents.executeJavaScript(expression);
  let passed = false;
  let stage = "";
  try {
    const results = [];
    for (const layout of ["standard", "immersive"]) {
      stage = layout + " startup";
      await win.loadURL(origin + "/?layout=" + layout + "#/chat");
      for (const state of ["offline", "connecting", "failed", "recovered"]) {
        stage = layout + " " + state;
        const result = await run("window.fixtureStep(" + JSON.stringify(state) + ")");
        results.push(result);
        if (output) {
          if (layout === "immersive") await run(${JSON.stringify(`(${waitForBackdrop})()`)});
          await run("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
          fs.writeFileSync(path.join(output, layout + "-" + state + ".png"), (await win.webContents.capturePage()).toPNG());
        }
      }
    }
    if (output) fs.writeFileSync(path.join(output, "results.json"), JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
    passed = true;
  } catch (error) {
    console.error(stage, error);
    console.error(await run("document.body.innerText.slice(0,2000)"));
  } finally {
    win.destroy();
    app.exit(passed ? 0 : 1);
  }
});`,
  );
  const child = spawn(require("electron"), [mainFile], { stdio: "inherit" });
  const timer = setTimeout(() => child.kill("SIGTERM"), 60000);
  try {
    const exit = await new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", resolve);
    });
    assert.equal(exit, 0, "Agent reconnect UI regression failed");
  } finally {
    clearTimeout(timer);
  }
} finally {
  server?.close();
  fs.rmSync(temp, { recursive: true, force: true });
}
