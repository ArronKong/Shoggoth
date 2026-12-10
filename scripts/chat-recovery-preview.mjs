#!/usr/bin/env node
// Serve the built management app with local example sessions for the chat UI.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { WebSocketServer } from "ws";

const root = path.resolve(import.meta.dirname, "..");
const ui = path.join(root, "app/manage-ui");
const require = createRequire(import.meta.url);
const requireUi = createRequire(path.join(ui, "package.json"));
const { preview } = await import(
  pathToFileURL(
    path.join(path.dirname(requireUi.resolve("vite/package.json")), "dist/node/index.js"),
  )
);
const { runtime, productContext } = require("../app/agent-service/chat-error-messages.json");
const errors = { ...runtime, ...productContext };
const backend = "shoggoth",
  agentId = "shoggoth-preview",
  bindingId = "fixture-binding";
const assistant = { id: agentId, name: "小助手", backendId: backend, runtime: "deepseek-harness" };
const provider = "volcengine";
const models = [
  {
    id: "deepseek-v4.1-flash",
    name: "deepseek-v4.1-flash",
    isDefault: true,
    inputTokenLimit: 128_000,
  },
  { id: "preview-long-context", name: "大窗口预览模型", inputTokenLimit: 512_000 },
].map((model) => ({
  ...model,
  provider,
  backendId: backend,
  bindingId,
  runtime: assistant.runtime,
  thinkingOptions: ["low", "high", "max"],
  thinkingDefault: "max",
}));
const caps = {
  attachments: { image: true, pdf: true, file: true },
  slash: true,
  permissions: {
    scope: "session",
    apply: "next-turn",
    defaultMode: "auto-review",
    options: [{ id: "auto-review", label: "帮我批准" }],
  },
};
const descriptor = {
  id: backend,
  name: "Shoggoth",
  connectionMode: "builtin-service",
  disconnectable: false,
  surfaces: {
    chat: true,
    agents: true,
    models: true,
    agentHarness: true,
    runtimeBindings: true,
    sessionRuntimeSwitch: true,
    durableChatStop: true,
    runtimeUsage: true,
    cron: { kind: "native" },
    kanban: { kind: "native" },
  },
  agentLifecycle: { create: true, update: true, archive: true, restore: true, readStates: true },
};
const attachment = {
  id: "588878f0-4bef-4397-a5c5-d836c30d2532",
  name: "会议归档.pdf",
  size: 1024,
  mimeType: "application/pdf",
};
const now = Date.now();
const sampleAnswer = "首版预览安排在周五下午四点，评审意见会统一记在会议纪要里。";
const cases = [
  {
    id: "summary",
    label: "点击压缩并接续",
    code: "PRODUCT_COMPACTION_TIMEOUT",
    canCompact: true,
    maintenanceTimeout: true,
    prompt: "接着刚才的话题，首版预览安排在哪天？",
  },
  {
    id: "timeout-action",
    label: "摘要超时需调整",
    code: "PRODUCT_COMPACTION_TIMEOUT",
    maintenanceTimeout: true,
    prompt: "请沿用之前的完整讨论，核对首版预览日期。",
  },
  {
    id: "summary-too-large",
    label: "压缩后仍超出容量",
    code: "CONTEXT_COMPACTION_REQUIRED",
    afterCompact: true,
    maintenanceTimeout: true,
    requiredInputTokens: 175_000,
    prompt: "请结合我们之前的完整讨论，核对本次交付计划。",
  },
  {
    id: "native-compact-failed",
    label: "原生压缩未能完成",
    code: "RUNTIME_COMPACTION_TIMEOUT",
    afterCompact: true,
    maintenanceTimeout: true,
    prompt: "接着这段长对话，确认首版预览的评审时间。",
    failureDetail: "原生压缩超时，原消息尚未发送。",
  },
  {
    id: "input",
    label: "本条输入超过模型容量",
    code: "CONTEXT_INPUT_TOO_LARGE",
    requiredInputTokens: 175_000,
    prompt: "请一次处理这份很长的资料。",
    attachments: [attachment],
    reply: "已收到调整后的示例消息。这次可以继续处理。",
  },
  {
    id: "input-transport",
    label: "本轮输入超过传输上限",
    code: "CONTEXT_INPUT_TRANSPORT_TOO_LARGE",
    prompt: "请一次处理这份很大的资料。",
    attachments: [attachment],
    reply: "已收到调整后的资料。这次可以继续处理。",
  },
  {
    id: "access",
    label: "借阅权限已撤回",
    code: "CONTEXT_BORROWED_MEMORY_REVOKED",
    prompt: "用另一位助理分享的纪要，核对首版预览时间。",
    reply: "已收到你这次提供的内容。我会按补充的资料继续核对。",
  },
  {
    id: "output",
    label: "输出超限需核对",
    code: "RUNTIME_OUTPUT_LIMIT_EXCEEDED",
    prompt: "请读取这份归档中的记录。",
    reply: "已收到缩小后的范围。示例中只核对这次指定的部分。",
  },
  {
    id: "auto-summary",
    label: "摘要超时 · 自动压缩接续",
    automatic: true,
    maintenanceTimeout: true,
    prompt: "请继续核对首版预览的交付时间。",
  },
  {
    id: "renewal",
    label: "换新线程续接",
    automatic: true,
    renewal: true,
    prompt: "请接着刚才的讨论确认首版预览时间。",
  },
  {
    id: "compacting",
    label: "正在整理并压缩上下文",
    prompt: "接着刚才的话题，核对首版预览的时间。",
  },
];

const sessions = cases.map((scene, index) => {
  const key = `agent:${agentId}:${scene.id === "summary" ? "main" : scene.id}`;
  const active = scene.id === "compacting";
  const id = `preview-${scene.id}`;
  const updatedAt = now - index * 30_000;
  return {
    scene,
    revision: 1,
    lastSeq: 4,
    running: active ? id : null,
    recovery: null,
    stage: "compacting",
    timer: null,
    row: {
      key,
      kind: "direct",
      label: scene.label,
      sessionId: key.split(":").at(-1),
      backendId: backend,
      agentId,
      agentName: assistant.name,
      updatedAt,
      runtime: assistant.runtime,
      model: models[0].id,
      modelProvider: provider,
      thinkingLevel: "max",
      permissionMode: "auto-review",
    },
    messages: [
      message(scene, "user", scene.prompt, 1, updatedAt - 8_000),
      ...(scene.id === "output"
        ? [
            {
              ...message(scene, "assistant", "", 2, updatedAt - 6_000),
              content: [
                {
                  type: "toolCall",
                  toolName: "read_file",
                  toolCallId: "read-archive",
                  arguments: { path: "会议归档.md" },
                },
              ],
            },
            {
              ...message(scene, "toolResult", "", 3, updatedAt - 3_000),
              content: [
                {
                  type: "toolResult",
                  toolCallId: "read-archive",
                  name: "read_file",
                  content: "已读取示例归档的目录。现有记录还无法确认完整回复。",
                  is_error: false,
                },
              ],
            },
          ]
        : []),
      ...(scene.maintenanceTimeout ? [maintenanceFailure(scene, 2, updatedAt - 3_000)] : []),
      ...(scene.id === "summary-too-large"
        ? [contextMarker(scene, `${id}-context`, 3, updatedAt - 1_000)]
        : []),
      ...(scene.code
        ? [
            failure(
              scene,
              scene.code,
              scene.afterCompact ? `${id}-resumed` : id,
              4,
              updatedAt,
              scene.afterCompact ? id : null,
            ),
          ]
        : []),
    ],
  };
});

function message(
  scene,
  role,
  text,
  seq,
  timestamp,
  runId = `preview-${scene.id}`,
  attachments = scene.attachments,
) {
  const id = `${runId}:${seq}`;
  return {
    id,
    role,
    timestamp,
    content: [{ type: "text", text }],
    shoggoth: {
      nativeUiVersion: 1,
      runId,
      displayId: `native-run:${runId}`,
      source: "chat",
      sourceEventId: id,
      contextExcluded: false,
      transcriptSeq: seq,
      ...(role === "user" && attachments?.length ? { attachments } : {}),
    },
  };
}

function failure(scene, code, runId, seq, timestamp, originalRunId = null) {
  const row = message(
    scene,
    "system",
    scene.failureDetail || errors[code] || code,
    seq,
    timestamp,
    runId,
  );
  if (scene.requiredInputTokens) row.shoggoth.requiredInputTokens = scene.requiredInputTokens;
  if (originalRunId) row.shoggoth.contextRecoverySourceRunId = originalRunId;
  else if (scene.canCompact) row.shoggoth.canCompactAndContinue = true;
  return { ...row, errorCode: code };
}

function maintenanceFailure(scene, seq, timestamp) {
  const code = "PRODUCT_COMPACTION_TIMEOUT";
  const row = message(
    scene,
    "system",
    errors[code],
    seq,
    timestamp,
    `preview-${scene.id}-maintenance`,
  );
  row.shoggoth.source = "compaction";
  return { ...row, errorCode: code };
}

function contextMarker(scene, id, seq, timestamp) {
  const row = message(
    scene,
    "assistant",
    scene.renewal ? "Context renewed" : "Context compacted",
    seq,
    timestamp,
    id,
  );
  row.notice = scene.renewal ? "contextRenewed" : "contextCompacted";
  row.shoggoth.contextExcluded = true;
  return row;
}

function sessionFor(key) {
  return sessions.find((item) => item.row.key === key);
}
function sessionRows() {
  return sessions.map((item) => ({
    ...item.row,
    hasActiveRun: Boolean(item.running),
    status: item.running ? "starting" : "ready",
  }));
}
function selectionFor(item) {
  return {
    sessionKey: item.row.key,
    revision: item.revision,
    bindingId,
    runtime: assistant.runtime,
    model: item.row.model,
    canSwitch: true,
    candidates: [],
    contextUsage: null,
  };
}
const ready = {
  protocol: 4,
  server: { version: "preview" },
  features: { methods: [], events: [], capabilities: [] },
  auth: { role: "operator", scopes: ["operator.read", "operator.write"] },
  policy: { maxPayload: 1_048_576, maxBufferedBytes: 1_048_576 },
};
const sockets = new WebSocketServer({ noServer: true, maxPayload: ready.policy.maxPayload });
function publishChat(item, payload) {
  const event = JSON.stringify({
    type: "event",
    event: "chat",
    payload: { sessionKey: item.row.key, ...payload },
  });
  for (const socket of sockets.clients) if (socket.readyState === 1) socket.send(event);
}
function recoveryStatus(item) {
  return {
    state: "status",
    statusKind: "starting",
    stage: item.stage,
    runId: item.running,
    nativeRunId: item.running,
  };
}
function startRecovery(item, runId, originalRunId = null) {
  item.recovery = { runId, status: "running" };
  item.running = runId;
  item.stage = "compacting";
  if (originalRunId)
    item.messages = item.messages.filter(
      (row) => !(row.shoggoth.runId === originalRunId && row.errorCode),
    );
  publishChat(item, recoveryStatus(item));
  item.timer = setTimeout(() => {
    item.messages.push(contextMarker(item.scene, `${runId}-context`, ++item.lastSeq, Date.now()));
    item.stage = "waiting";
    publishChat(item, recoveryStatus(item));
    item.timer = setTimeout(() => {
      item.running = null;
      item.recovery.status = "completed";
      const final = message(
        item.scene,
        "assistant",
        sampleAnswer,
        ++item.lastSeq,
        Date.now(),
        runId,
      );
      item.messages.push(final);
      publishChat(item, { state: "final", runId, nativeRunId: runId, message: final });
    }, 1100);
  }, 4200);
}

sockets.on("connection", (socket) => {
  const send = (frame) => {
    if (socket.readyState === 1) socket.send(JSON.stringify(frame));
  };
  const event = (event, payload) => send({ type: "event", event, payload });
  socket.on("error", () => socket.terminate());
  event("gateway.ready", ready);
  socket.on("message", (data) => {
    let request;
    try {
      request = JSON.parse(data.toString());
    } catch {
      return;
    }
    if (request?.type !== "req" || typeof request.id !== "string") return;
    const { method, params = {} } = request;
    const reply = (payload) => send({ type: "res", id: request.id, ok: true, payload });
    const item = sessionFor(params.sessionKey ?? params.key);
    const key = item?.row.key;
    if (method === "sessions.list") return reply({ sessions: sessionRows(), hasMore: false });
    if (method === "agents.list") return reply({ agents: [assistant] });
    if (method === "models.list") return reply({ models });
    if (method === "chat.history") {
      reply({
        messages: item?.messages ?? [],
        hasMore: false,
        nextCursor: null,
        sourceId: `preview:${key}`,
      });
      if (item?.running) event("chat", { sessionKey: key, ...recoveryStatus(item) });
      else if (item?.scene.automatic && !item.recovery)
        startRecovery(item, `preview-${item.scene.id}`);
      return;
    }
    if (method === "chat.abort" && item) {
      const runId = item.running ?? item.recovery?.runId ?? `preview-${item.scene.id}`;
      if (item.running && params.observeOnly)
        return reply({ stateAuthority: "native-service", status: "active", runId });
      if (params.observeOnly)
        return reply({
          stateAuthority: "native-service",
          status: "terminal",
          runId,
          runStatus: item.recovery?.status ?? "completed",
        });
      clearTimeout(item.timer);
      item.running = null;
      if (item.recovery) item.recovery.status = "canceled";
      reply({ stateAuthority: "native-service", status: "terminal", runId, runStatus: "canceled" });
      event("chat", { state: "aborted", sessionKey: key, runId, nativeRunId: runId });
      return;
    }
    if (method === "chat.send" && item && typeof params.message === "string") {
      const runId = params.idempotencyKey || request.id;
      const saved = item.messages.find((row) => row.shoggoth.runId === runId);
      if (saved) return reply({ status: "completed", runId, admissionAccepted: true });
      const attachments =
        Array.isArray(params.attachments) &&
        params.attachments.some((part) => part?.nativeRef?.id === attachment.id)
          ? [attachment]
          : [];
      item.messages.push({
        ...message(
          item.scene,
          "user",
          params.message,
          ++item.lastSeq,
          Date.now(),
          runId,
          attachments,
        ),
        idempotencyKey: runId,
      });
      if (item.scene.automatic) {
        reply({ status: "started", runId, admissionAccepted: true });
        event("chat", { state: "accepted", sessionKey: key, runId });
        startRecovery(item, runId);
        return;
      }
      const final = message(
        item.scene,
        "assistant",
        item.scene.reply ?? sampleAnswer,
        ++item.lastSeq,
        Date.now(),
        runId,
      );
      final.model = item.row.model;
      item.messages.push(final);
      reply({ status: "started", runId, admissionAccepted: true });
      event("chat", { state: "accepted", sessionKey: key, runId, nativeRunId: runId });
      event("chat", { state: "final", sessionKey: key, runId, nativeRunId: runId, message: final });
      return;
    }
    if (method === "chat.operation.get" && item) {
      const operation = params.idempotencyKey ?? params.operationId;
      const runId = item.running ?? operation;
      const found = item.running || item.messages.some((row) => row.shoggoth.runId === runId);
      return reply(
        found
          ? {
              status: "found",
              stateAuthority: "native-service",
              admissionAccepted: true,
              run: { id: runId, status: item.running ? "starting" : "completed" },
            }
          : { status: "not_found" },
      );
    }
    reply({});
  });
});

const staticFiles = path.join(ui, "dist");
if (!fs.existsSync(path.join(staticFiles, "index.html")))
  throw Error("Run npm run build:manage before opening the chat preview.");
const copy = process.argv.includes("--serve-current-build")
  ? null
  : fs.mkdtempSync(path.join(os.tmpdir(), "shoggoth-chat-preview-"));
const pinnedBuild = copy ? path.join(copy, "dist") : staticFiles;
if (copy) {
  fs.cpSync(staticFiles, pinnedBuild, { recursive: true, mode: fs.constants.COPYFILE_FICLONE });
  const index = path.join(pinnedBuild, "index.html");
  fs.writeFileSync(
    index,
    fs
      .readFileSync(index, "utf8")
      .replace("<title>管理 · Shoggoth</title>", "<title>聊天预览 · Shoggoth</title>"),
  );
}

function json(res, value) {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(value));
}
async function readJson(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > 256 * 1024) throw Error("Preview request exceeds the local limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks));
}
const portArg = process.argv.find((arg) => arg.startsWith("--port="));
const port = portArg ? Number(portArg.slice("--port=".length)) : 0;
let server;
try {
  server = await preview({
    configFile: false,
    root: ui,
    build: { outDir: pinnedBuild },
    preview: { host: "127.0.0.1", port, strictPort: true },
    plugins: [
      {
        name: "isolated-shoggoth-chat-preview",
        configurePreviewServer(previewServer) {
          const origin = () => `http://127.0.0.1:${previewServer.httpServer.address().port}`;
          previewServer.httpServer.on("upgrade", (req, socket, head) => {
            if (req.url !== "/__chatws" || req.headers.origin !== origin()) return socket.destroy();
            sockets.handleUpgrade(req, socket, head, (ws) => sockets.emit("connection", ws));
          });
          previewServer.middlewares.use(async (req, res, next) => {
            try {
              const local = origin();
              if (
                req.headers.host !== new URL(local).host ||
                (req.headers.origin && req.headers.origin !== local)
              ) {
                res.writeHead(403).end();
                return;
              }
              res.setHeader("Cache-Control", "no-store");
              res.setHeader(
                "Content-Security-Policy",
                `default-src 'self'; connect-src 'self' ${local.replace("http:", "ws:")}; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'`,
              );
              const { pathname, searchParams } = new URL(req.url, local);
              if (pathname === `/avatar/${agentId}`) {
                res.setHeader("Content-Type", "image/jpeg");
                res.end(
                  fs.readFileSync(path.join(root, "app/assets/agent-avatars/builtin/Shoggoth.jpg")),
                );
                return;
              }
              if (!pathname.startsWith("/__api/")) return next();
              if (pathname === `/__api/agents/${agentId}/runtime-models`) {
                const item = sessionFor(searchParams.get("sessionKey"));
                if (!item)
                  return json(res, { selection: null, models, capabilities: caps, runtimes: [] });
                if (req.method === "PUT") {
                  const { model } = await readJson(req);
                  if (models.some((row) => row.id === model)) {
                    item.row.model = model;
                    item.revision++;
                  }
                  return json(res, selectionFor(item));
                }
                return json(res, {
                  selection: selectionFor(item),
                  models,
                  capabilities: caps,
                  runtimes: [
                    {
                      runtime: assistant.runtime,
                      bindingId,
                      name: "DeepSeek Harness",
                      available: true,
                      capabilities: caps,
                    },
                  ],
                });
              }
              if (pathname === `/__api/agents/${agentId}/context` && req.method === "POST") {
                const item = sessionFor(searchParams.get("sessionKey"));
                const { runId } = await readJson(req);
                if (!item?.scene.canCompact || runId !== `preview-${item.scene.id}`) {
                  res.statusCode = 409;
                  return json(res, {
                    code: "PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE",
                    error: errors.PRODUCT_CONTEXT_RECOVERY_UNAVAILABLE,
                  });
                }
                if (!item.recovery) startRecovery(item, `${runId}-resumed`, runId);
                return json(res, item.recovery);
              }
              if (pathname === "/__api/chat/secrets/prepare" && req.method === "POST") {
                const { text } = await readJson(req);
                return json(res, { text, references: [], version: 1 });
              }
              const data = {
                "/__api/config": {
                  config: {
                    locale: "zh-CN",
                    theme: "light",
                    setupCompletedAt: now,
                    disabledBackends: [],
                  },
                },
                "/__api/backends": { backends: [descriptor] },
                "/__api/status": {
                  backends: [{ id: backend, connected: true, info: { readyAgentIds: [agentId] } }],
                },
                "/__api/shoggoth/status": {
                  service: { healthy: true, domainAvailability: { chat: true } },
                  background: { supported: false },
                },
                "/__api/agents": { agents: [assistant] },
                [`/__api/agents/${agentId}`]: { agent: assistant },
                "/__api/models": { models },
                "/__api/chat/capabilities": caps,
                "/__api/chat/cache-scope": { backendId: backend, cacheScope: `preview-${now}` },
                "/__api/chat/slash": { supported: true, commands: [] },
                "/__api/group-chats": { enabled: false, groups: [], internalSessions: [] },
                "/__api/background-tasks/approvals": { approvals: [] },
                "/__api/connectors/mcp/approvals": { items: [], generation: 0 },
                "/__api/connectors/mcp/requests": { items: [] },
                "/__api/plugins": {
                  page: {
                    supported: false,
                    items: [],
                    catalogRevision: "a".repeat(64),
                    nextCursor: null,
                  },
                },
                "/__api/plugins/selection-readiness": { version: 1, supported: false },
                "/__api/chat-read-state": {
                  state: { installationId: "chat-recovery-preview", read: {}, replies: {} },
                },
              };
              json(res, data[pathname] ?? {});
            } catch {
              if (!res.headersSent) res.writeHead(400);
              res.end();
            }
          });
        },
      },
    ],
  });
  const origin = `http://127.0.0.1:${server.httpServer.address().port}/`;
  const links = Object.fromEntries(
    sessions.map(({ scene, row }) => [
      scene.id,
      `${origin}#/chat?${new URLSearchParams({ session: row.key, backend })}`,
    ]),
  );
  console.log(JSON.stringify({ origin, links }));
  await new Promise((resolve) => {
    process.once("SIGINT", resolve);
    process.once("SIGTERM", resolve);
  });
} finally {
  for (const item of sessions) clearTimeout(item.timer);
  for (const socket of sockets.clients) socket.terminate();
  sockets.close();
  await server?.close();
  if (copy) fs.rmSync(copy, { recursive: true, force: true });
}
