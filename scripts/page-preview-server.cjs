"use strict";

const crypto = require("node:crypto");
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { WebSocket, WebSocketServer } = require("ws");
const { ShoggothPageStore } = require("../app/agent-service/page-store");
const { projectNativeHistory } = require("../app/core/native-chat-ui-projection");
const { UI_CONTENT_SECURITY_POLICY } = require("../app/ui-content-security");
const { createPageApiHandler } = require("../app/page-api-handler");

const DIST_DIR = path.resolve(
  process.env.SHOGGOTH_PAGE_PREVIEW_DIST || path.join(__dirname, "../app/manage-ui/dist"),
);
const PORT = Number(process.env.SHOGGOTH_PAGE_PREVIEW_PORT || 18899);
const PREVIEW_PAGE_ID = process.env.SHOGGOTH_PAGE_PREVIEW_ID || "shoggoth-runtime-report";
const BACKEND_ID = "shoggoth";
const AGENT_ID = "shoggoth-page-preview";
const SESSION_KEY = `agent:${AGENT_ID}:main`;
const STARTED_AT = Date.now();
const AGENT = { id: AGENT_ID, name: "小助手", backendId: BACKEND_ID, runtime: "codex" };
const BACKEND = {
  id: BACKEND_ID,
  name: "Shoggoth",
  connectionMode: "builtin-service",
  disconnectable: false,
  surfaces: { chat: true, agents: true },
};
const SESSION = {
  key: SESSION_KEY,
  kind: "direct",
  sessionId: "main",
  backendId: BACKEND_ID,
  agentId: AGENT_ID,
  agentName: AGENT.name,
  label: "Runtime 周报预览",
  updatedAt: STARTED_AT,
  status: "ready",
};
const CHAT_URL = `/#/chat?${new URLSearchParams({ session: SESSION_KEY, backend: BACKEND_ID })}`;
let theme = "light";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

function sendJson(res, status, data) {
  const buf = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": buf.length,
    "Cache-Control": "no-store",
  });
  res.end(buf);
}

async function readPreviewJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024)
      throw Object.assign(new Error("Preview request is too large"), { statusCode: 413 });
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}

const store = new ShoggothPageStore();
const pageApi = createPageApiHandler({ store });
const chatSockets = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

function previewTurn(page, prompt, runId, timestamp, replyText) {
  const message = (role, content, sequence, offset) => {
    const id = `${runId}:${sequence}`;
    return {
      id,
      role,
      content,
      timestamp: timestamp + offset,
      shoggoth: {
        nativeUiVersion: 1,
        runId,
        displayId: `native-run:${runId}`,
        source: "chat",
        sourceEventId: id,
        transcriptSeq: sequence,
        contextExcluded: false,
      },
    };
  };
  const introduction =
    page.id === "shoggoth-runtime-report"
      ? "我把 4 个 Runtime 整理成了一份可交互的周报。展开卡片后，可以在图表里切换首字延迟和每日成本。预览使用示例数据。"
      : page.assistantIntro;
  const content = [
    { type: "text", text: replyText ?? introduction },
    {
      type: "page_artifact",
      schemaVersion: 1,
      pageId: page.id,
      revision: page.revision,
      sourceEventId: `${runId}:2`,
      segmentId: `${runId}:page`,
      title: page.title,
      summary: page.summary,
      width: page.width,
      lang: page.lang,
    },
  ];
  return projectNativeHistory([
    message("user", [{ type: "text", text: prompt }], 1, 0),
    message("assistant", content, 2, 1_000),
  ]);
}

function attachPreviewChat(page, history) {
  const session =
    page.id === "shoggoth-runtime-report" ? SESSION : { ...SESSION, label: page.title };
  const gatewayReady = {
    protocol: 4,
    server: { version: "preview" },
    features: { methods: [], events: [], capabilities: [] },
    auth: { role: "operator", scopes: ["operator.read", "operator.write"] },
    policy: { maxPayload: 64 * 1024, maxBufferedBytes: 64 * 1024 },
  };
  chatSockets.on("connection", (socket) => {
    const send = (frame) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
    };
    const event = (name, payload) => send({ type: "event", event: name, payload });
    socket.on("error", () => socket.terminate());
    event("gateway.ready", gatewayReady);
    socket.on("message", (bytes) => {
      let request;
      try {
        request = JSON.parse(bytes.toString());
      } catch {
        return;
      }
      if (request?.type !== "req" || typeof request.id !== "string") return;
      const { method, params } = request;
      const reply = (payload) => send({ type: "res", id: request.id, ok: true, payload });
      const correctSession = params?.sessionKey === SESSION_KEY;
      if (method === "agents.list") return reply({ agents: [AGENT] });
      if (method === "sessions.list") return reply({ sessions: [session], hasMore: false });
      if (method === "models.list") return reply({ models: [] });
      if (method === "chat.history")
        return reply({
          messages: correctSession ? history : [],
          hasMore: false,
          nextCursor: null,
          sourceId: `preview:${STARTED_AT}`,
        });
      if (method === "chat.send" && correctSession && typeof params.message === "string") {
        const operation = params.idempotencyKey;
        const runId =
          typeof operation === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,90}$/.test(operation)
            ? operation
            : crypto.randomUUID();
        if (history.some((row) => row.shoggoth.runId === runId)) {
          return reply({ status: "completed", admissionAccepted: true, runId });
        }
        const [user, assistant] = previewTurn(
          page,
          params.message.slice(0, 4_000),
          runId,
          Date.now(),
        );
        history.push(user, assistant);
        if (history.length > 40) history.splice(0, history.length - 40);
        reply({ status: "started", admissionAccepted: true, runId });
        const payload = { sessionKey: SESSION_KEY, runId };
        event("chat", { ...payload, state: "accepted" });
        event("chat", {
          ...payload,
          state: "delta",
          replyPhase: "final_answer",
          message: assistant,
        });
        setTimeout(
          () => event("chat", { ...payload, state: "final", message: assistant }),
          700,
        ).unref();
        return;
      }
      reply({});
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;

  if (pathname.startsWith("/__api/pages")) {
    const segs = pathname
      .replace(/^\/__api\//, "")
      .split("/")
      .filter(Boolean);
    return pageApi.handle(req, res, segs, sendJson);
  }

  if (pathname === "/__api/status") {
    return sendJson(res, 200, {
      backends: [{ id: BACKEND_ID, connected: true, info: { readyAgentIds: [AGENT_ID] } }],
    });
  }
  if (pathname === "/__api/shoggoth/status") {
    return sendJson(res, 200, {
      ok: true,
      service: {
        running: true,
        healthy: true,
        version: "preview",
        domainAvailability: { chat: true },
      },
      background: { supported: false },
    });
  }
  if (pathname === "/__api/config") {
    if (req.method === "PUT") {
      try {
        const { theme: requestedTheme } = await readPreviewJson(req);
        if (["light", "dark", "system"].includes(requestedTheme)) theme = requestedTheme;
      } catch (error) {
        return sendJson(res, error.statusCode || 400, { error: "Invalid preview settings" });
      }
    }
    return sendJson(res, 200, {
      ok: true,
      config: { setupCompletedAt: STARTED_AT, theme, locale: "zh-CN", disabledBackends: [] },
    });
  }
  if (pathname === "/__api/backends") return sendJson(res, 200, { backends: [BACKEND] });
  if (pathname === "/__api/agents") return sendJson(res, 200, { agents: [AGENT] });
  if (pathname === "/__api/chat/cache-scope") {
    return sendJson(res, 200, { backendId: BACKEND_ID, cacheScope: `preview:${STARTED_AT}` });
  }
  if (pathname === "/__api/chat/secrets/prepare" && req.method === "POST") {
    try {
      const { text } = await readPreviewJson(req);
      return sendJson(res, 200, { text, version: 1, references: [] });
    } catch (error) {
      return sendJson(res, error.statusCode || 400, { error: "Invalid preview message" });
    }
  }
  if (pathname.startsWith("/__api/")) {
    return sendJson(res, 200, { ok: true, items: [], approvals: [] });
  }

  // Serve built manage-ui SPA static assets
  const rel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
  let target = path.resolve(DIST_DIR, rel);
  if (!target.startsWith(DIST_DIR) || !fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    target = path.join(DIST_DIR, "index.html");
  }
  const ext = path.extname(target).toLowerCase();
  const content = fs.readFileSync(target);
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": content.length,
    "Cache-Control": ext === ".html" ? "no-store" : "public, max-age=300",
  };
  if (ext === ".html") {
    headers["Content-Security-Policy"] = UI_CONTENT_SECURITY_POLICY;
  }
  res.writeHead(200, headers);
  res.end(content);
});

server.on("upgrade", (req, socket, head) => {
  const origin = `http://127.0.0.1:${server.address().port}`;
  if (req.url !== "/__chatws" || req.headers.origin !== origin) return socket.destroy();
  chatSockets.handleUpgrade(req, socket, head, (ws) => chatSockets.emit("connection", ws, req));
});

async function start() {
  if (!fs.existsSync(path.join(DIST_DIR, "index.html"))) {
    throw new Error("Run npm run build:manage before opening the preview.");
  }
  let page = await store.getPage(PREVIEW_PAGE_ID);
  if (!page?.compiledJs)
    throw new Error(`The built-in preview page ${PREVIEW_PAGE_ID} could not be compiled.`);
  const history = previewTurn(page, page.agentPrompt, "page-preview-seed", STARTED_AT - 35_000);
  if (process.env.SHOGGOTH_PAGE_PREVIEW_HISTORY === "1" && page.id === "shoggoth-runtime-report") {
    const original = page.source;
    const updates = [
      ["把漏掉的 24 个定时回合补进周报。", 298, 138],
      ["再加上刚同步的 16 个直聊回合。", 314, 138],
      ["把最后 28 个定时回合也算进去。", 314, 166],
    ];
    for (const [prompt, chats, scheduled] of updates) {
      const total = chats + scheduled;
      const source = original
        .replaceAll("412", String(total))
        .replace("直聊 298 · 定时 114", `直聊 ${chats} · 定时 ${scheduled}`);
      const saved = await store.savePage({ id: page.id, source, note: prompt });
      if (!saved.ok) throw new Error(JSON.stringify(saved.diagnostics));
      page = saved.page;
      history.push(
        ...previewTurn(
          page,
          prompt,
          `page-preview-v${page.revision}`,
          STARTED_AT - (5 - page.revision) * 8_000,
          `已更新示例周报。现在共 ${total} 个回合，其中直聊 ${chats} 个，定时 ${scheduled} 个。`,
        ),
      );
    }
  }
  attachPreviewChat(page, history);
  server.listen(PORT, "127.0.0.1", () => {
    console.log(
      `Shoggoth Page Chat Preview listening at http://127.0.0.1:${server.address().port}${CHAT_URL}`,
    );
  });
}

function stop() {
  for (const socket of chatSockets.clients) socket.terminate();
  chatSockets.close();
  server.close();
  void store.close();
}

process.once("SIGINT", stop);
process.once("SIGTERM", stop);
void start().catch(async (error) => {
  console.error(error);
  await store.close();
  process.exitCode = 1;
});
