#!/usr/bin/env node
import { viteArtworkFixturePlugin } from "./fixtures/vite-artwork-esbuild.cjs";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const { build } = createRequire(path.join(root, "app/manage-ui/package.json"))("esbuild");
const temp = fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-web-link-icons-"));
let serving = false;
try {
  await build({
    plugins: [viteArtworkFixturePlugin(root)],
    entryPoints: [path.join(root, "scripts/fixtures/chat-web-link-icons.tsx")],
    bundle: true,
    format: "esm",
    define: { "process.env.NODE_ENV": '"production"' },
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".png": "dataurl", ".webp": "dataurl" },
    external: ["/fonts/*"],
    outfile: path.join(temp, "fixture.js"),
    nodePaths: [path.join(root, "app/manage-ui/node_modules")],
    logLevel: "silent",
  });
  fs.writeFileSync(
    path.join(temp, "index.html"),
    '<!doctype html><meta charset="utf-8"><title>聊天网页链接图标</title><link rel="stylesheet" href="fixture.css"><style>html,body,#root{margin:0;width:100%;height:100%}</style><div id="root"></div><script type="module" src="fixture.js"></script>',
  );
  if (process.argv.includes("--serve")) {
    const server = http.createServer((req, res) => {
      const file = {
        "/": "index.html",
        "/fixture.js": "fixture.js",
        "/fixture.css": "fixture.css",
      }[req.url];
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
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    serving = true;
    console.log(`PREVIEW http://127.0.0.1:${server.address().port}`);
    const close = () => {
      server.close();
      fs.rmSync(temp, { recursive: true, force: true });
      process.exit();
    };
    process.on("SIGTERM", close);
    process.on("SIGINT", close);
  } else {
    const main = path.join(temp, "main.cjs");
    fs.writeFileSync(
      main,
      `const {app,BrowserWindow,protocol}=require("electron");
app.setPath("userData",${JSON.stringify(path.join(temp, "profile"))});
app.whenReady().then(async()=>{
const requests=[];
for(const scheme of ["http","https"])protocol.handle(scheme,request=>{
  requests.push({url:request.url,referrer:request.referrer});
  const url=new URL(request.url);
  if(url.hostname==="qr.fixture" && url.pathname==="/transfer/qrcode") return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><rect width="220" height="220" fill="white"/><path d="M20 20h50v50H20zm130 0h50v50h-50zM20 150h50v50H20zm80-50h20v20h-20zm40 40h20v60h-20zm40 0h20v20h-20z" fill="black"/></svg>',{headers:{"Content-Type":"image/svg+xml"}});
  if(url.pathname!=="/favicon.ico"||url.hostname==="missing-icon.invalid")return new Response("",{status:404});
  return new Response('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" rx="5" fill="#d33"/><circle cx="16" cy="16" r="9" fill="none" stroke="white" stroke-width="4"/></svg>',{headers:{"Content-Type":"image/svg+xml"}});
});
const w=new BrowserWindow({show:false,width:${Number(process.env.CHAT_WEB_LINK_WIDTH || 1000)},height:900,webPreferences:{backgroundThrottling:false}});let passed=false;
try{await w.loadFile(${JSON.stringify(path.join(temp, "index.html"))});
console.log(JSON.stringify(await w.webContents.executeJavaScript('window.runFixture()')));
if(requests.some(r=>(new URL(r.url).pathname!=="/favicon.ico" && !(new URL(r.url).hostname==="qr.fixture" && ["/transfer/qrcode","/no-image"].includes(new URL(r.url).pathname)))||r.referrer))throw Error("image request leaked a path or referrer");
console.log(JSON.stringify({requests,externalRequests:0}));
if(${JSON.stringify(process.env.CHAT_WEB_LINK_SCREENSHOT || "")})require('node:fs').writeFileSync(${JSON.stringify(process.env.CHAT_WEB_LINK_SCREENSHOT || "")},(await w.webContents.capturePage()).toPNG());
passed=true;}catch(e){console.error(e);}finally{w.destroy();app.exit(passed?0:1);}});`,
    );
    const result = spawnSync(path.join(root, "node_modules/.bin/electron"), [main], {
      encoding: "utf8",
      timeout: 60_000,
      env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
    });
    process.stdout.write(result.stdout || "");
    if (result.status !== 0) process.stderr.write(result.stderr || String(result.error));
    assert.equal(result.status, 0, "web-link icon UI fixture failed");
    assert.match(result.stdout, /"passed":true/);
  }
} finally {
  if (!serving) fs.rmSync(temp, { recursive: true, force: true });
}
