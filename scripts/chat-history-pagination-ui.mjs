#!/usr/bin/env node
// Production ChatPage -> broker -> proxy -> real backend paging adapters.
// Physical Gateway/Hermes/Service reads use disposable in-memory transcripts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { WebSocket, WebSocketServer } from "ws";
import { viteArtworkFixturePlugin } from "./fixtures/vite-artwork-esbuild.cjs";
const root = path.resolve(import.meta.dirname, ".."),
  require = createRequire(import.meta.url);
const { build } = createRequire(path.join(root, "app/manage-ui/package.json"))("esbuild");
const { startProxyGateway } = require("../app/core/proxy-gateway");
const { attachChatBroker } = require("../app/core/chat-broker");
const { generateIdentity } = require("../app/core/device-auth");
const { createHistoryBackends, transcript } = require("./fixtures/chat-history-backends.cjs");
const fixture = createHistoryBackends(),
  temp = fs.mkdtempSync(path.join(os.tmpdir(), "history-ui-"));
const navigationPreview = process.argv.includes("--preview-message-navigator");
const serve = process.argv.includes("--serve");
const previewPort = serve
  ? Number(process.argv.find((argument) => argument.startsWith("--port="))?.slice(7) ?? 0)
  : 0;
const hello = {
  type: "hello-ok",
  protocol: 4,
  server: { version: "2026.9.9" },
  features: { methods: [], events: [], capabilities: [] },
  auth: { role: "operator", scopes: ["operator.read", "operator.write"] },
  policy: { maxPayload: 16 * 1024 * 1024, maxBufferedBytes: 32 * 1024 * 1024 },
};
const listen = (server, port = 0) =>
  new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));
const close = (server) => new Promise((resolve) => server.close(resolve));
const json = (response, value, status = 200) => {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(value));
};
let archiveRetryKey = null;
let archiveRetryAttempts = 0;
let shortArchiveKey = null;
let archiveRequests = 0;
let serviceReady = true;
let unavailableHistoryReads = 0;
let releaseNativeHistory = null;
fixture.registry.setInspirationOwner({
  async getExternalInspirationSessionRoute({ sessionKey }) {
    if (!serviceReady && sessionKey === fixture.cases[0].key) {
      unavailableHistoryReads++;
      throw Object.assign(new Error("Service not ready"), { code: "SERVICE_UNAVAILABLE" });
    }
    return null;
  },
});
const upstreamHttp = createServer(),
  upstream = new WebSocketServer({ server: upstreamHttp }),
  forwarded = [];
upstream.on("connection", (socket) => {
  socket.send(
    JSON.stringify({ type: "event", event: "connect.challenge", payload: { nonce: "fixture" } }),
  );
  socket.on("message", (data) => {
    const frame = JSON.parse(data),
      method = frame.method;
    forwarded.push(frame);
    const payload =
      method === "connect"
        ? hello
        : method === "agents.list"
          ? { agents: [{ id: fixture.cases[0].agentId, name: "OpenClaw" }] }
          : method === "sessions.list"
            ? {
                sessions: [
                  { key: fixture.cases[0].key, label: "OpenClaw", updatedAt: 1800000000000 },
                ],
                hasMore: false,
              }
            : method === "models.list"
              ? { models: [] }
              : {};
    socket.send(JSON.stringify({ type: "res", id: frame.id, ok: true, payload }));
  });
});
await listen(upstreamHttp);
const proxy = await startProxyGateway({
  port: 0,
  getUpstreamUrl: () => `ws://127.0.0.1:${upstreamHttp.address().port}`,
  registry: fixture.registry,
});
const server = createServer(async (request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");
  if (url.pathname === "/fixture/control") {
    const key = url.searchParams.get("key"),
      action = url.searchParams.get("action");
    if (!fixture.histories.has(key)) return json(response, { error: "unknown fixture" }, 400);
    if (action === "fail") fixture.controls.fail.add(key);
    if (action === "retry") fixture.controls.fail.delete(key);
    if (action === "service-ready") serviceReady = true;
    if (action === "append") fixture.append(key);
    if (action === "navigation-threshold") {
      fixture.histories.set(fixture.cases[0].key, transcript("navshort", 12));
      fixture.histories.set(fixture.cases[1].key, transcript("navready", 14));
    }
    if (action === "slow") fixture.controls.delay = 160;
    if (action === "fast") fixture.controls.delay = 20;
    if (action === "hold-native-history" && !releaseNativeHistory) {
      fixture.controls.historyGate = new Promise((resolve) => {
        releaseNativeHistory = resolve;
      });
    }
    if (action === "release-native-history") {
      releaseNativeHistory?.();
      releaseNativeHistory = null;
      fixture.controls.historyGate = null;
    }
    if (action === "fail-archive-once") {
      archiveRetryKey = key;
      archiveRetryAttempts = 0;
    }
    if (action === "short-archive") shortArchiveKey = key;
    return json(response, { ok: true });
  }
  if (url.pathname === "/fixture/stats")
    return json(response, {
      requests: fixture.controls.requests,
      watches: fixture.controls.watches,
      created: fixture.controls.created,
      archiveRequests,
      unavailableHistoryReads,
    });
  if (url.pathname.startsWith("/__api/")) {
    const p = url.pathname;
    const key = url.searchParams.get("key");
    if (p === "/__api/chat/search") {
      const query = url.searchParams.get("q");
      const results = fixture.cases.flatMap(({ key, agentId, name, backendId }) =>
        fixture.histories
          .get(key)
          .filter((message) =>
            message.content.some(
              (part) => part.type === "text" && part.text.startsWith(`${query} `),
            ),
          )
          .map((message) => ({
            key,
            agentId,
            agentName: name,
            backendId,
            sessionId: key,
            messageId: message.id,
            role: message.role,
            ts: message.timestamp,
            snippet: message.content[0].text.slice(0, 160),
          })),
      );
      return json(response, {
        search: {
          query,
          results,
          offset: 0,
          hasMore: false,
          truncated: false,
          searchedAgents: fixture.cases.length,
          unsupportedAgents: 0,
          failedAgents: 0,
        },
      });
    }
    if (p === "/__api/sessions/archive") {
      archiveRequests++;
      if (key === archiveRetryKey) {
        const attempt = ++archiveRetryAttempts;
        await new Promise((resolve) => setTimeout(resolve, 450));
        if (attempt === 1) return json(response, { error: "Fixture archive unavailable" }, 503);
      }
      const segments =
        key !== shortArchiveKey && fixture.controls.created.some((row) => row.key === key)
          ? []
          : [{ sealedAt: 1700000000000, fromReset: true, messages: transcript("archive", 123) }];
      return json(response, { archive: { supported: true, segments } });
    }
    const backend = url.searchParams.get("backend");
    const value = p.includes("cache-scope")
      ? backend === "shoggoth"
        ? fixture.registry.getChatCacheScope(backend, url.searchParams.get("sessionKey"))
        : { backendId: backend, cacheScope: "isolated-history" }
      : p.includes("runtime-models")
        ? {
            selection: {
              bindingId: "fixture-binding",
              runtime: "codex",
              model: null,
              canSwitch: false,
              candidates: [],
            },
            capabilities: { attachments: {}, slash: false, steer: false },
            models: [],
            runtimes: [],
          }
        : p === "/__api/status"
          ? {
              backends: ["openclaw", "hermes", "shoggoth"].map((id) => ({
                id,
                connected: true,
                info: {
                  readyAgentIds: fixture.cases
                    .filter((row) => row.backendId === id)
                    .map((row) => row.agentId),
                },
              })),
            }
          : p === "/__api/backends"
            ? { backends: [] }
            : ["/__api/connectors/mcp/requests", "/__api/connectors/mcp/watch-connect"].includes(p)
              ? { items: [] }
              : p.includes("/groups")
                ? { groups: [] }
                : {};
    return json(response, value, value == null ? 404 : 200);
  }
  const filename = url.pathname === "/" ? "index.html" : url.pathname.slice(1);
  if (!["index.html", "fixture.js", "fixture.css"].includes(filename)) {
    response.writeHead(404);
    response.end();
    return;
  }
  response.setHeader(
    "content-type",
    filename.endsWith(".js")
      ? "text/javascript"
      : filename.endsWith(".css")
        ? "text/css"
        : "text/html",
  );
  response.end(fs.readFileSync(path.join(temp, filename)));
});
const identity = generateIdentity();
const broker = attachChatBroker(server, {
  getUpstreamUrl: () => proxy.url,
  authResolver: {
    resolveConnectAuth: () => ({
      ...identity,
      token: "isolated-token",
      scopes: ["operator.read", "operator.write"],
    }),
    storeDeviceToken() {},
    clearDeviceToken() {},
  },
});

async function proxyChecks() {
  const client = new WebSocket(proxy.url),
    pending = new Map();
  client.on("message", (raw) => {
    const frame = JSON.parse(raw);
    if (frame.type === "res") pending.get(frame.id)?.(frame);
  });
  await new Promise((resolve) => client.once("open", resolve));
  let sequence = 0;
  const rpc = (method, params) =>
    new Promise((resolve, reject) => {
      const id = `probe-${++sequence}`,
        timer = setTimeout(() => reject(Error(`timeout ${method}`)), 4000);
      pending.set(id, (frame) => {
        clearTimeout(timer);
        pending.delete(id);
        resolve(frame);
      });
      client.send(JSON.stringify({ type: "req", id, method, params }));
    });
  try {
    const before = fixture.controls.requests.length;
    const denied = await rpc("chat.history", { page: true, sessionKey: fixture.cases[0].key });
    assert.equal(denied.error.code, "UNAUTHORIZED");
    assert.equal(fixture.controls.requests.length, before);
    assert.equal((await rpc("connect", {})).ok, true);
    for (const item of fixture.cases) {
      const first = await rpc("chat.history", { page: true, sessionKey: item.key, limit: 100 });
      assert.equal(first.ok, true, JSON.stringify(first.error));
      assert.equal(first.payload.hasMore, true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      const watches = fixture.controls.watches.filter((key) => key === item.key).length;
      const older = await rpc("chat.history", {
        page: true,
        sessionKey: item.key,
        limit: 100,
        cursor: first.payload.nextCursor,
      });
      assert.equal(older.ok, true, JSON.stringify(older.error));
      assert.equal(
        fixture.controls.watches.filter((key) => key === item.key).length,
        watches,
        "older pages must not replace live watchers",
      );
      const crossed = await rpc("chat.history", {
        page: true,
        sessionKey: fixture.cases.find((row) => row.key !== item.key).key,
        cursor: first.payload.nextCursor,
      });
      assert.equal(crossed.ok, false);
    }
    assert.equal(
      (
        await rpc("chat.history", {
          page: true,
          sessionKey: fixture.cases[0].key,
          sessionId: "foreign",
        })
      ).error.code,
      "INVALID_PARAMS",
    );
    assert.equal(
      forwarded.some((frame) => frame.method === "chat.history" || frame.method === "sessions.get"),
      false,
      "product cursors never reach the raw upstream passthrough",
    );
    console.log(
      "PASS authenticated product history proxy: four readers, cursor isolation, watcher continuity",
    );
  } finally {
    client.terminate();
  }
}

function useMessageNavigationExamples() {
  const turns = [
    ["先回顾这次发布的改动范围。", "本轮重点核对聊天页和后台服务的行为，再确认安装包。"],
    ["把安装和升级分别列成一组。", "安装走干净环境，升级从上一版本保留的会话和配置开始。"],
    ["先确认要构建哪些平台版本。", "分别准备 Apple 芯片与 Intel 两套 macOS 包。"],
    ["把版本号核对到每份产物。", "会核对安装包文件名、App 信息和更新清单。"],
    ["保留上一版的回退资料。", "把旧包和对应校验值放在一起，方便复查。"],
    ["看一下这两套包的签名信息。", "分别检查签名身份和完整性，再记录验证结果。"],
    ["启动检查需要看哪些页面？", "先看窗口、聊天页和设置页，再检查后台 Service 状态。"],
    ["升级后抽查几个旧会话。", "挑几个有历史和附件的旧会话，看内容能否正常恢复。"],
    ["空会话也单独开一次。", "会检查空态、输入框和切换会话后的显示。"],
    ["下载前先核对产物的架构。", "两套包的架构、文件名和对应下载项要一一对上。"],
    ["把验证时间补进记录。", "每条记录会带上执行时间和对应的版本。"],
    ["接着检查下载和安装。", "先下载两套包，再分别检查解包和签名。"],
    ["先列一下这次发布要检查的项目。", "先核对源码版本，再检查两套安装包的签名、下载和启动。"],
    ["把 Intel 和 arm64 的产物分开核对。", "分别记录两套产物的架构、签名结果和文件校验值。"],
    ["构建在哪一步失败的？", "检查记录停在打包步骤。我已标出失败阶段和对应日志位置。"],
    ["再核对一次下载链接。"],
    ["再核对一次下载链接。", "两个下载项都指向同一版本，各自的安装包架构也对应。"],
    ["先跑一遍安装后的启动检查。", "从干净目录启动，检查窗口和后台 Service 是否正常就绪。"],
    ["[file: 启动日志.txt]", "日志里记录了窗口加载完成和本地 Service 就绪的时间。"],
    [
      "把验证结果汇总成一段简短说明。",
      "两套安装包已分别检查签名、架构和启动，也补齐了下载校验结果。",
    ],
    ["复验结果放到发布说明的最后一段。", "可以接在下载说明下方，方便读者查看对应的验证范围。"],
  ];
  const earlierTurns = Array.from({ length: 30 }, (_, index) => [
    `记一下第 ${index + 1} 项安装检查。`,
  ]);
  const examples = [...earlierTurns, ...turns];
  for (const [caseIndex, count, name] of [
    [1, 50, "50 条用户消息"],
    [2, 51, "发布排查 · 51 条"],
    [3, 9, "9 条用户消息"],
  ]) {
    const example = fixture.cases[caseIndex];
    example.name = name;
    fixture.histories.set(
      example.key,
      examples.slice(-count).flatMap((turn, index) =>
        turn.map((text, part) => ({
          id: `navigation-${index}-${part}`,
          role: part === 0 ? "user" : "assistant",
          content: [{ type: "text", text }],
          timestamp: Date.UTC(2026, 10, 18, 1, 6 + index * 5, part),
        })),
      ),
    );
  }
}

try {
  await proxyChecks();
  if (navigationPreview) useMessageNavigationExamples();
  await build({
    entryPoints: [path.join(root, "scripts/fixtures/chat-history-pagination.tsx")],
    bundle: true,
    format: "esm",
    define: {
      "process.env.NODE_ENV": '"production"',
      __HISTORY_CASES__: JSON.stringify(fixture.cases),
      __HISTORY_NAVIGATION_PREVIEW__: JSON.stringify(navigationPreview),
    },
    alias: {
      react: path.join(root, "app/manage-ui/node_modules/react"),
      "react-dom": path.join(root, "app/manage-ui/node_modules/react-dom"),
    },
    loader: { ".woff2": "dataurl", ".svg": "dataurl", ".webp": "dataurl", ".png": "dataurl" },
    outfile: path.join(temp, "fixture.js"),
    nodePaths: [path.join(root, "app/manage-ui/node_modules")],
    logLevel: "silent",
    plugins: [viteArtworkFixturePlugin(root)],
  });
  fs.writeFileSync(
    path.join(temp, "index.html"),
    '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/fixture.css"><style>html,body,#root{margin:0;width:100%;height:100%}#root{display:flex;flex-direction:column}.history-fixture-toolbar{display:flex;gap:12px;padding:8px 20px;align-items:center;background:#eee;flex-shrink:0;font:13px system-ui}.history-fixture-toolbar button{padding:5px 10px}</style><div id="root"></div><script type="module" src="/fixture.js"></script>',
  );
  await listen(server, previewPort);
  const url = `http://127.0.0.1:${server.address().port}/#/chat`;
  console.log(`ISOLATED_HISTORY_URL=${url}`);
  if (serve) {
    await new Promise((resolve) => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
  } else {
    serviceReady = false;
    const output = process.env.CHAT_HISTORY_PREVIEW_DIR
      ? path.resolve(process.env.CHAT_HISTORY_PREVIEW_DIR)
      : null;
    if (output) fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(
      path.join(temp, "electron.cjs"),
      `const {app,BrowserWindow}=require("electron");const fs=require("node:fs");
app.setPath("userData",${JSON.stringify(path.join(temp, "profile"))});
app.whenReady().then(async()=>{const w=new BrowserWindow({show:false,width:1360,height:950,webPreferences:{backgroundThrottling:false}});let ok=false;
w.webContents.on('console-message', (_event, ...details) => console.error('Renderer:', ...details));
try{await w.loadURL(${JSON.stringify(url)});const cold=await w.webContents.executeJavaScript("window.runColdHistoryFixture()");
const fresh=await w.webContents.executeJavaScript("window.runNewSessionHistoryFixture()");
const result=await w.webContents.executeJavaScript("window.runHistoryFixture()");
if(${!!output})fs.writeFileSync(${JSON.stringify(output ? path.join(output, "history-final.png") : "")},(await w.webContents.capturePage()).toPNG());
const navigation=await w.webContents.executeJavaScript("window.runMessageNavigationFixture()");
const search=await w.webContents.executeJavaScript("window.runSearchJumpFixture()");
console.log(JSON.stringify({cold,search,fresh,...result,navigation}));ok=true;}catch(error){console.error(error.stack||error);}finally{w.destroy();app.exit(ok?0:1);}});`,
    );
    const child = spawn(
      path.join(root, "node_modules/.bin/electron"),
      [path.join(temp, "electron.cjs")],
      {
        env: { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: "true" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const timer = setTimeout(() => child.kill(), 120000);
    child.stdout.on("data", (data) => process.stdout.write(data));
    child.stderr.on("data", (data) => process.stderr.write(data));
    const status = await new Promise((resolve) => child.once("exit", resolve));
    clearTimeout(timer);
    assert.equal(status, 0, "production history UI acceptance failed");
  }
} finally {
  releaseNativeHistory?.();
  for (const client of broker.clients) client.terminate();
  await close(broker);
  await close(server);
  await proxy.close();
  for (const client of upstream.clients) client.terminate();
  await close(upstream);
  await close(upstreamHttp);
  fs.rmSync(temp, { recursive: true, force: true });
}
