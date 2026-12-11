#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { viteArtworkFixturePlugin } from "./fixtures/vite-artwork-esbuild.cjs";

const root = path.resolve(import.meta.dirname, "..");
const requireFromUi = createRequire(path.join(root, "app/manage-ui/package.json"));
const { build } = requireFromUi("esbuild");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-chat-actions-"));
let serving = false;
try {
  await build({
    entryPoints: [path.join(root, "scripts/fixtures/chat-message-actions.tsx")],
    bundle: true,
    format: "esm",
    alias: {
      react: path.dirname(requireFromUi.resolve("react/package.json")),
      "react-dom": path.dirname(requireFromUi.resolve("react-dom/package.json")),
    },
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".png": "dataurl" },
    outfile: path.join(temp, "fixture.js"),
    nodePaths: [path.join(root, "app/manage-ui/node_modules")],
    logLevel: "silent",
    plugins: [
      viteArtworkFixturePlugin(root),
      ...(process.env.CHAT_ACTIONS_SOURCE_PATH
        ? [
            {
              name: "baseline",
              setup(builder) {
                builder.onLoad({ filter: /\/ChatPage\.tsx$/ }, ({ path: file }) => ({
                  contents: fs.readFileSync(process.env.CHAT_ACTIONS_SOURCE_PATH, "utf8"),
                  loader: "tsx",
                  resolveDir: path.dirname(file),
                }));
              },
            },
          ]
        : []),
    ],
  });
  fs.writeFileSync(
    path.join(temp, "index.html"),
    `<!doctype html><meta charset="utf-8"><title>消息置顶和删除检查</title>
<link rel="stylesheet" href="fixture.css"><style>html,body,#root{margin:0;width:100%;height:100%}#root{display:flex;flex-direction:column}#fixture-controls{position:fixed;right:12px;top:12px;z-index:2000;background:white;padding:8px;max-width:280px;font-size:12px}</style>
<div id="root"></div><details id="fixture-controls"><summary>隔离验证</summary><button id="run-fixture">运行消息操作回归</button><p id="fixture-result"></p></details><script type="module" src="fixture.js"></script>`,
  );
  if (process.argv.includes("--serve")) {
    const server = http.createServer((req, res) => {
      const pathname = new URL(req.url, "http://fixture").pathname;
      const file = {
        "/": "index.html",
        "/fixture.js": "fixture.js",
        "/fixture.css": "fixture.css",
      }[pathname];
      if (!file) {
        res.writeHead(404);
        res.end();
        return;
      }
      res.setHeader(
        "Content-Type",
        file.endsWith("js") ? "text/javascript" : file.endsWith("css") ? "text/css" : "text/html",
      );
      res.end(fs.readFileSync(path.join(temp, file)));
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    serving = true;
    console.log(`PREVIEW http://127.0.0.1:${server.address().port}/#/chat`);
    const close = () => {
      server.close();
      server.closeAllConnections();
      fs.rmSync(temp, { recursive: true, force: true });
      process.exit();
    };
    process.on("SIGTERM", close);
    process.on("SIGINT", close);
  } else {
    const main = path.join(temp, "main.cjs");
    fs.writeFileSync(
      main,
      `const {app,BrowserWindow}=require("electron");
app.setPath("userData",${JSON.stringify(path.join(temp, "profile"))});
app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1280,height:900,webPreferences:{backgroundThrottling:false}});let passed=false;
w.webContents.on('console-message',(_event,level,message)=>{if(level>=2)console.error(message)});
try{await w.loadFile(${JSON.stringify(path.join(temp, "index.html"))});console.log(JSON.stringify(await w.webContents.executeJavaScript('window.runFixture()')));passed=true;}catch(e){console.error(e);}finally{w.destroy();app.exit(passed?0:1);}});`,
    );
    const result = spawnSync(path.join(root, "node_modules/.bin/electron"), [main], {
      encoding: "utf8",
      timeout: 45_000,
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
    });
    process.stdout.write(result.stdout || "");
    if (result.status !== 0) process.stderr.write(result.stderr || String(result.error));
    assert.equal(result.status, 0, "chat message-actions UI fixture failed");
    assert.match(result.stdout, /"passed":true/);
  }
} finally {
  if (!serving) fs.rmSync(temp, { recursive: true, force: true });
}
