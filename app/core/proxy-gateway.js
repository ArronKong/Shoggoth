"use strict";

const { createChatStreamHooks } = require("./chat-stream-hooks");

// Federating gateway proxy (v2 — multi-backend registry).
//
// The Control UI normally connects straight to the OpenClaw gateway. Here it
// connects to THIS local WebSocket instead, and every frame is relayed to/from
// the real gateway untouched — so the connect / device-auth handshake passes
// through transparently and OpenClaw behaves exactly as before.
//
// On top of that pure passthrough we do ONE thing: rewrite the `agents.list`
// response to add foreign agents from all registered backends so they appear
// in the official contact list. A `chat.send` addressed to such an agent is
// routed to the owning backend so it doesn't error against the real gateway.

const http = require("node:http");
const { encodeNativeChatFrames, isNativeTransfer } = require("./native-chat-ui-frames");
const { randomUUID } = require("node:crypto");
const { WebSocketServer, WebSocket } = require("ws");
const { normalizeFederationInputProvenance } = require("../federation-chat-provenance");
const { normalizeInteractiveRequestV1 } = require("./shoggoth-interaction-contract");
const { createEndpointGenerationGuard } = require("./upstream-endpoint-generation");
const { storageIssueCode } = require("../system-issue");

function safeParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isPlainRecord(value) {
  return (
    value !== null &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

const SAFE_BACKEND_ERROR_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const SAFE_INTERACTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;

const { isAllowedBrowserOrigin } = require("./chat-broker");
const WS_CLOSE_GRACE_MS = 100;

function extractExplicitLoopbackPort(origin) {
  if (typeof origin !== "string" || !origin || origin === "null") return null;
  try {
    const url = new URL(origin);
    if (!isAllowedBrowserOrigin(url.origin) || !url.port) return null;
    const port = Number(url.port);
    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
  } catch {
    return null;
  }
}

function normalizeAllowedPorts(allowedPorts) {
  if (allowedPorts === undefined || allowedPorts === null) return null;
  const list =
    Array.isArray(allowedPorts) || allowedPorts instanceof Set ? [...allowedPorts] : [allowedPorts];
  const ports = new Set();
  for (const entry of list) {
    const port = Number(entry);
    if (Number.isInteger(port) && port > 0 && port <= 65535) ports.add(port);
  }
  return ports;
}

// A loopback WebSocket is reachable from ANY page — the same-origin policy does
// not gate WS handshakes. Since this proxy answers foreign-backend RPCs locally
// (chat.send to a Hermes agent runs tools), a cross-site page must not get in.
// Browsers always send Origin; native clients (the broker, the smokes) don't and
// stay allowed. "null" (sandboxed iframe / file://) is a known bypass → refused.
// When allowedPorts is configured, browser origins must also match an expected port.
function isAllowedInboundOrigin(origin, allowedPorts) {
  if (origin === undefined) return true; // native client, not a browser
  if (!isAllowedBrowserOrigin(origin)) return false;
  const ports = normalizeAllowedPorts(allowedPorts);
  if (!ports) return true;
  const url = new URL(origin);
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  return ports.has(port);
}

// Foreign-owned RPCs that this proxy short-circuits and serves locally. They
// never reach the real gateway, so the gateway's device-auth never sees them —
// we must enforce the handshake ourselves or they'd be callable by anyone who
// can open the socket.
const FOREIGN_ROUTED_METHODS = new Set([
  "chat.history",
  "chat.send",
  "chat.operation.get",
  "chat.operation.reconcile",
  "chat.steer",
  "chat.abort",
  "chat.respond",
  "sessions.patch",
  "sessions.delete",
  "sessions.create",
  "sessions.compact",
]);

// OpenClaw 启动型 RPC 的版本锁定清单。新增 gateway 启动入口时必须同时更新
// proxy-chat-smoke；只读/配置 RPC 不得被模型切换 drain 误伤。
const OPENCLAW_START_RPC_METHODS = Object.freeze([
  "chat.send",
  "agent",
  "cron.run",
  "workboard.cards.dispatch",
]);
const OPENCLAW_START_RPC_METHOD_SET = new Set(OPENCLAW_START_RPC_METHODS);
const MAX_CLIENT_HISTORY_WATCHES = 64;
const MAX_CLIENT_TERMINAL_DELIVERIES = 256;
const MAX_SOCKET_FRAMES = 256;
const MAX_SOCKET_BYTES = 16 * 1024 * 1024;
const MAX_SESSION_PREVIEW_FRAMES = 64;
const MAX_SESSION_PREVIEW_BYTES = 2 * 1024 * 1024;

// Deltas share a socket with other sessions, approvals and terminal replies.
// Reserve space for those reliable frames and keep native fragments atomic.
function createClientFrameSender() {
  const clients = new WeakMap();
  function signalGaps(socket, backlog) {
    if (backlog.signaling || backlog.detached || !backlog.gaps.size) return;
    backlog.signaling = true;
    try {
      for (const key of backlog.gaps) {
        if (backlog.frames >= MAX_SOCKET_FRAMES / 2 || backlog.bytes >= MAX_SOCKET_BYTES / 2) break;
        if (backlog.previews.get(key).frames) continue;
        backlog.gaps.delete(key);
        send(
          socket,
          JSON.stringify({ type: "event", event: "session.message", payload: { sessionKey: key } }),
          null,
          () => backlog.previews.delete(key),
        );
      }
    } finally {
      backlog.signaling = false;
    }
  }

  function send(socket, frame, previewSessionKey, onFlushed) {
    if (socket.readyState !== WebSocket.OPEN) return;
    let backlog = clients.get(socket);
    if (!backlog) {
      backlog = {
        frames: 0,
        bytes: 0,
        detached: false,
        previews: new Map(),
        gaps: new Set(),
        signaling: false,
      };
      clients.set(socket, backlog);
    }
    if (backlog.detached) return;
    const frames = Array.isArray(frame) ? frame : [frame];
    if (!frames.length) return;
    const bytes = frames.reduce((total, part) => total + Buffer.byteLength(part), 0);
    let preview;
    if (previewSessionKey) {
      preview = backlog.previews.get(previewSessionKey);
      if (!preview) {
        if (backlog.previews.size >= MAX_SOCKET_FRAMES) return;
        preview = { frames: 0, bytes: 0, gap: false };
        backlog.previews.set(previewSessionKey, preview);
      }
      if (preview.gap) return;
      if (
        preview.frames + frames.length > MAX_SESSION_PREVIEW_FRAMES ||
        preview.bytes + bytes > MAX_SESSION_PREVIEW_BYTES ||
        backlog.frames + frames.length > (MAX_SOCKET_FRAMES * 3) / 4 ||
        backlog.bytes + bytes > (MAX_SOCKET_BYTES * 3) / 4
      ) {
        preview.gap = true;
        backlog.gaps.add(previewSessionKey);
        signalGaps(socket, backlog);
        return;
      }
    }
    // One bounded, locally encoded terminal/history transfer may exceed the
    // regular queue. Keep the original preview, control and slow-client limits
    // independent so a final reply does not suppress an approval behind it.
    const large =
      !previewSessionKey &&
      isNativeTransfer(frames) &&
      (frames.length > MAX_SOCKET_FRAMES || bytes > MAX_SOCKET_BYTES);
    if (
      large
        ? backlog.largeTransfer
        : backlog.frames + frames.length > MAX_SOCKET_FRAMES ||
          (backlog.frames && backlog.bytes + bytes > MAX_SOCKET_BYTES)
    ) {
      backlog.detached = true;
      socket.close(1013, "Slow subscriber; reconnect for history");
      return;
    }
    if (large) backlog.largeTransfer = true;
    else {
      backlog.frames += frames.length;
      backlog.bytes += bytes;
    }
    if (preview) {
      preview.frames += frames.length;
      preview.bytes += bytes;
    }
    // ws flushes in order. Release the budget when the last fragment is written.
    const flushed = (error) => {
      if (error) {
        backlog.detached = true;
        socket.terminate();
        return;
      }
      if (large) backlog.largeTransfer = false;
      else {
        backlog.frames -= frames.length;
        backlog.bytes -= bytes;
      }
      if (preview) {
        preview.frames -= frames.length;
        preview.bytes -= bytes;
        if (!preview.frames && !preview.gap) backlog.previews.delete(previewSessionKey);
      }
      onFlushed?.();
      signalGaps(socket, backlog);
    };
    try {
      for (let i = 0; i < frames.length - 1; i++) socket.send(frames[i]);
      socket.send(frames[frames.length - 1], flushed);
    } catch {
      backlog.detached = true;
      socket.terminate();
    }
  }
  return send;
}
const MAX_FEDERATION_PROMPTS = 128;

// Session keys look like "agent:<id>" or "agent:<id>:<name>". Return <id>.
function agentIdFromSessionKey(sessionKey) {
  if (typeof sessionKey !== "string") {
    return null;
  }
  const match = /^agent:([^:]+)/.exec(sessionKey);
  return match ? match[1] : null;
}

// Every agent id that may determine a routed frame's backend. sessions.create
// prefers an owned explicit id but falls back to an owned parent; auth/static
// namespace gates must therefore inspect BOTH candidates before routing.
function targetAgentIdsOf(frame) {
  if (frame?.method === "sessions.create") {
    const candidates = [
      typeof frame.params?.agentId === "string" ? frame.params.agentId : null,
      agentIdFromSessionKey(frame.params?.parentSessionKey),
    ];
    return [...new Set(candidates.filter(Boolean))];
  }
  const agentId = agentIdFromSessionKey(frame?.params?.sessionKey ?? frame?.params?.key);
  return agentId ? [agentId] : [];
}

// The UI sends backend-neutral model identity fields. OpenClaw's public RPCs
// still expect one qualified `provider/model` string and reject unknown fields,
// so adapt only at the upstream boundary after foreign routing has had a chance
// to consume the structured hints locally. Fresh chats also persist the owning
// backend's initial permission mode instead of only displaying it in the UI.
function adaptModelHintsForOpenClaw(frame, raw, defaultPermissionMode) {
  if (
    !frame ||
    (frame.method !== "sessions.patch" && frame.method !== "sessions.create") ||
    !frame.params ||
    typeof frame.params !== "object"
  ) {
    return raw;
  }
  const hasProviderHint = Object.prototype.hasOwnProperty.call(frame.params, "modelProvider");
  const hasAcpHint = Object.prototype.hasOwnProperty.call(frame.params, "acpProviderRef");
  const initializePermission =
    frame.method === "sessions.create" &&
    !frame.params.key &&
    frame.params.fork !== true &&
    typeof defaultPermissionMode === "string" &&
    defaultPermissionMode.length > 0 &&
    !Object.prototype.hasOwnProperty.call(frame.params, "permissionMode");
  if (!hasProviderHint && !hasAcpHint && !initializePermission) return raw;
  const params = { ...frame.params };
  // Persist the same initial mode the composer displays. Patches and explicit
  // creation choices retain their original values. Reusing a key or forking
  // preserves the upstream selection; reading a session never writes.
  if (initializePermission) params.permissionMode = defaultPermissionMode;
  const provider = String(params.modelProvider ?? "").trim();
  delete params.modelProvider;
  delete params.acpProviderRef;
  if (provider && typeof params.model === "string" && params.model) {
    params.model = `${provider}/${params.model}`;
  }
  return JSON.stringify({ ...frame, params });
}

// Session-MUTATING RPCs (FOREIGN_ROUTED_METHODS minus read-only chat.history).
// The gateway never validates the agentId inside a session key — it just
// persists whatever it is handed, growing agents/<id>/sessions/sessions.json
// for agents it doesn't have. Anything in here is dropped instead of forwarded
// when its target agent is known-foreign; see the guard before sendToUpstream.
const SESSION_WRITE_METHODS = new Set(
  [...FOREIGN_ROUTED_METHODS].filter((method) => method !== "chat.history"),
);

// Append foreign agents to an `agents.list` response payload, skipping any id
// the real gateway already returned. `isForeignNamespace(id)` (optional) drops
// upstream rows whose id belongs to a foreign backend's static namespace —
// those are orphans (e.g. a leaked `hermes-default` agent store on the OpenClaw
// gateway), never legitimate gateway agents; keeping them would resurrect the
// exact bug this guards against.
function injectIntoAgentsList(resFrame, agents, isForeignNamespace) {
  if (!resFrame.ok || !resFrame.payload || typeof resFrame.payload !== "object") {
    return resFrame;
  }
  const payload = resFrame.payload;
  const rawExisting = Array.isArray(payload.agents) ? payload.agents : [];
  const existing =
    typeof isForeignNamespace === "function"
      ? rawExisting.filter((entry) => !(entry && entry.id && isForeignNamespace(entry.id)))
      : rawExisting;
  const orphansDropped = existing.length !== rawExisting.length;
  const have = new Set(existing.map((entry) => entry && entry.id));
  const additions = agents
    .filter((agent) => agent && agent.id && !have.has(agent.id))
    .map((agent) => {
      const row = { id: agent.id, name: agent.name, identity: { name: agent.name } };
      if (agent.backendId) row.backendId = agent.backendId;
      // GatewayAgentModel = { primary?, fallbacks? }. `primary` shows the agent's
      // active model; `fallbacks` carries the full per-profile model list so the
      // skin can filter the chat-model dropdown to just that agent's choices.
      if (agent.model || (agent.fallbacks && agent.fallbacks.length)) {
        row.model = {};
        if (agent.model) row.model.primary = agent.model;
        if (Array.isArray(agent.fallbacks) && agent.fallbacks.length) {
          row.model.fallbacks = agent.fallbacks;
        }
      }
      return row;
    });
  // 无新增且没滤掉孤儿 → 原样返回；只要滤掉过孤儿就必须重建 payload。
  if (additions.length === 0 && !orphansDropped) {
    return resFrame;
  }
  return { ...resFrame, payload: { ...payload, agents: [...existing, ...additions] } };
}

// Append foreign ModelChoice entries to a `models.list` response, skipping any
// id the real gateway already returned. Lets the chat composer's model dropdown
// resolve + display Hermes models instead of falling back to OpenClaw defaults.
//
// User config (OpenClaw `~/.openclaw/openclaw.json` providers) is authoritative:
// if upstream returns `{ provider: "xiaomi", id: "mimo-v2.5-pro" }`, we must NOT
// let a Hermes profile re-inject the same model as the slash-qualified id
// `xiaomi/mimo-v2.5-pro` (e.g. nous/openrouter-style profiles do this), which
// would otherwise show up as a duplicate row under the Xiaomi group in the
// agent-page Primary-model dropdown. So the "have" set blocks both forms.
function injectIntoModelsList(resFrame, choices) {
  if (!resFrame.ok || !resFrame.payload || typeof resFrame.payload !== "object") {
    return resFrame;
  }
  const payload = resFrame.payload;
  const existing = Array.isArray(payload.models) ? payload.models : [];
  const have = new Set();
  for (const entry of existing) {
    if (!entry || !entry.id) continue;
    have.add(entry.id);
    if (entry.provider) {
      have.add(`${entry.provider}/${entry.id}`);
    }
  }
  // Tag injections so the skin can distinguish "truly Hermes-only" ids from
  // OpenClaw-native ids that happen to share a name with a Hermes profile's
  // model. Without this the chat-page filter
  // (chat-agent-list.js → filterChatModelOptionsForActiveAgent) over-hides
  // legitimate OpenClaw rows on OpenClaw-native agents.
  const additions = choices
    .filter((c) => c && c.id && !have.has(c.id))
    .map((c) => ({ ...c, hermesInjected: true }));
  if (additions.length === 0) {
    return resFrame;
  }
  return { ...resFrame, payload: { ...payload, models: [...existing, ...additions] } };
}

// Append foreign GatewaySessionRow entries to a `sessions.list` response,
// skipping any key the real gateway already returned. `isForeignNamespace(id)`
// (optional) drops upstream sessions whose agent id belongs to a foreign
// backend's namespace — orphan session stores the gateway persisted for an id
// it doesn't really own (the `agent:hermes-default:<uuid>` rows in
// ~/.openclaw/agents/hermes-default/). Without this filter such an orphan makes
// the hermes-default row appear in the UI roster BEFORE Hermes is ready, which
// caches a degraded (image-only, no-slash) capability set for the whole session.
function injectIntoSessionsList(resFrame, rows, isForeignNamespace) {
  if (!resFrame.ok || !resFrame.payload || typeof resFrame.payload !== "object") {
    return resFrame;
  }
  const payload = resFrame.payload;
  const rawExisting = Array.isArray(payload.sessions) ? payload.sessions : [];
  const existing =
    typeof isForeignNamespace === "function"
      ? rawExisting.filter(
          (row) => !(row && row.key && isForeignNamespace(agentIdFromSessionKey(row.key))),
        )
      : rawExisting;
  const orphansDropped = existing.length !== rawExisting.length;
  const have = new Set(existing.map((row) => row && row.key));
  const additions = rows.filter((row) => row && row.key && !have.has(row.key));
  if (additions.length === 0 && !orphansDropped) {
    return resFrame;
  }
  const sessions = [...existing, ...additions];
  return {
    ...resFrame,
    payload: { ...payload, sessions, count: sessions.length },
  };
}

// `degradedBackends` means this Agent/session list is not authoritative for
// those backend partitions. Preserve any marker already present on a locally
// synthesized OpenClaw-down response and union registry-reported starting rows.
function markIncompleteListBackends(resFrame, backendIds) {
  if (!resFrame.ok || !resFrame.payload || typeof resFrame.payload !== "object") return resFrame;
  const ids = new Set(
    Array.isArray(resFrame.payload.degradedBackends) ? resFrame.payload.degradedBackends : [],
  );
  for (const id of Array.isArray(backendIds) ? backendIds : []) {
    if (typeof id === "string" && id) ids.add(id);
  }
  if (ids.size === 0) return resFrame;
  return {
    ...resFrame,
    payload: { ...resFrame.payload, degradedBackends: [...ids] },
  };
}

function readRegistrySessionSnapshot(registry, filter) {
  if (!registry) return { rows: [], incompleteBackends: [] };
  if (typeof registry.aggregateSessionSnapshot === "function") {
    return registry.aggregateSessionSnapshot(filter);
  }
  // Compatibility for small embedders/tests that provide the older rows-only
  // registry surface. Such a source cannot report incompleteness, but its rows
  // must continue to be injected.
  const rows =
    typeof registry.aggregateSessions === "function" ? registry.aggregateSessions(filter) : [];
  return { rows: Array.isArray(rows) ? rows : [], incompleteBackends: [] };
}

// 每个浏览器连接独立跟踪三类 list 请求；降级本地答复、上游答复和连接关闭
// 都通过同一 helper 释放，避免请求 id 集合随连接寿命无限增长。
function createProxyListRequestTracker() {
  const agents = new Set();
  const models = new Map();
  const sessions = new Map();
  return {
    // 只记录需要在响应阶段注入/改写的 list 请求。
    track(frame) {
      if (!frame?.id) return;
      if (frame.method === "agents.list") agents.add(frame.id);
      else if (frame.method === "models.list") {
        const agentId =
          typeof frame.params?.agentId === "string" ? frame.params.agentId : undefined;
        models.set(frame.id, { agentId });
      } else if (frame.method === "sessions.list") {
        const agentId =
          typeof frame.params?.agentId === "string" ? frame.params.agentId : undefined;
        sessions.set(frame.id, { agentId });
      }
    },
    // 降级模式已在本地答复时按 id 同时清掉所有潜在记录。
    forget(id) {
      agents.delete(id);
      models.delete(id);
      sessions.delete(id);
    },
    // 上游响应路径“取出即删除”，返回是否确实命中过记录。
    takeAgents(id) {
      return agents.delete(id);
    },
    takeModels(id) {
      if (!models.has(id)) return { tracked: false };
      const meta = models.get(id);
      models.delete(id);
      return { tracked: true, agentId: meta?.agentId };
    },
    takeSessions(id) {
      if (!sessions.has(id)) return { tracked: false };
      const meta = sessions.get(id);
      sessions.delete(id);
      return { tracked: true, agentId: meta?.agentId };
    },
    // 浏览器 socket close 时一次性释放全部连接级状态。
    clear() {
      agents.clear();
      models.clear();
      sessions.clear();
    },
    // 专项回归只读诊断，不泄露实际请求内容。
    sizes() {
      return { agents: agents.size, models: models.size, sessions: sessions.size };
    },
  };
}

/**
 * @param {object} opts
 * @param {number} opts.port            local port the Control UI connects to
 * @param {() => string} opts.getUpstreamUrl  trusted App getter, rechecked before every upstream send
 * @param {() => (string|number|null)} [opts.getUpstreamGeneration] trusted credential/owner generation
 * @param {number} [opts.upstreamRetryMs]  degraded-mode upstream retry interval (default 4000; tests shrink it)
 * @param {number} [opts.upstreamHandshakeTimeoutMs] degraded recovery handshake deadline (default 8000)
 * @param {string} [opts.origin]        Origin header to present upstream (mirrors the UI page origin)
 * @param {import('./backend-registry').BackendRegistry} [opts.registry]  multi-backend registry for routing
 * @param {{enter:(backendId:string,kind:string)=>Function}} [opts.workAdmissionGate] 新工作入口闸门
 * @param {() => Array<{id:string,name:string}>} [opts.getInjectAgents]  fallback when no registry is provided
 * @returns {Promise<{url:string, port:number, invalidateOpenClawUpstream:() => void, close:() => Promise<void>}>}
 */
function startProxyGateway({
  port = 18790,
  getUpstreamUrl,
  getUpstreamGeneration,
  origin,
  allowedOriginPorts,
  registry,
  workAdmissionGate,
  observeChatSend,
  getInjectAgents,
  upstreamRetryMs = 4000,
  upstreamHandshakeTimeoutMs = 8000,
}) {
  const resolvedAllowedPorts =
    allowedOriginPorts !== undefined
      ? normalizeAllowedPorts(allowedOriginPorts)
      : normalizeAllowedPorts(extractExplicitLoopbackPort(origin));
  const server = http.createServer();
  const wss = new WebSocketServer({
    server,
    verifyClient: (info) => isAllowedInboundOrigin(info.origin, resolvedAllowedPorts),
  });
  const clients = new Set();
  const authenticatedClients = new WeakSet();
  const terminalDeliveries = new WeakMap();
  const federationPrompts = new Map();
  const connectionShutdowns = new Set();
  const connectionRetirements = new Set();
  const endpointGuard = createEndpointGenerationGuard({
    getUrl: () => getUpstreamUrl?.() || "",
    getGeneration: getUpstreamGeneration,
  });
  let closing = false;
  let closePromise = null;
  const sendFrame = createClientFrameSender();

  const broadcast = (raw) => {
    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) {
        sendFrame(ws, raw);
      }
    }
  };

  const broadcastAuthenticated = (raw) => {
    for (const ws of clients) {
      if (authenticatedClients.has(ws) && ws.readyState === WebSocket.OPEN) {
        sendFrame(ws, raw);
      }
    }
  };

  const federationPromptKey = (backendId, sessionKey, runId, requestId) =>
    `${backendId}\0${sessionKey}\0${runId}\0${requestId}`;
  const rememberFederationPrompt = (record) => {
    const key = federationPromptKey(
      record.backendId,
      record.sessionKey,
      record.runId,
      record.requestId,
    );
    federationPrompts.delete(key);
    federationPrompts.set(key, record);
    if (federationPrompts.size > MAX_FEDERATION_PROMPTS) {
      federationPrompts.delete(federationPrompts.keys().next().value);
    }
  };
  const forgetFederationPrompt = (backendId, sessionKey, runId, requestId) => {
    federationPrompts.delete(federationPromptKey(backendId, sessionKey, runId, requestId));
  };
  const forgetFederationRunPrompts = (backendId, sessionKey, runId) => {
    const forgotten = [];
    for (const [key, record] of federationPrompts) {
      if (
        record.backendId === backendId &&
        record.sessionKey === sessionKey &&
        record.runId === runId
      ) {
        federationPrompts.delete(key);
        forgotten.push(record);
      }
    }
    return forgotten;
  };

  // Foreign send observers broadcast completion so passive subscribers (for
  // example Notifier) are not blind. Service watchers and idempotent retries may
  // discover the same terminal concurrently, so each authenticated socket keeps
  // a bounded ledger keyed by durable Run id, falling back to idempotencyKey.
  const nativeUiClients = new WeakSet();
  const sendNativeAware = (ws, raw, previewSessionKey) => {
    const candidate = typeof raw === "string" && raw.includes('"nativeUiVersion":1');
    const frames = candidate ? encodeNativeChatFrames(raw, nativeUiClients.has(ws)) : [raw];
    sendFrame(ws, frames, previewSessionKey);
  };
  const deliverTerminal = (ws, raw, terminalKey) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    if (
      typeof terminalKey !== "string" ||
      terminalKey.length === 0 ||
      Buffer.byteLength(terminalKey, "utf8") > 512
    ) {
      sendNativeAware(ws, raw);
      return;
    }
    let ledger = terminalDeliveries.get(ws);
    if (!ledger) {
      ledger = new Map();
      terminalDeliveries.set(ws, ledger);
    }
    if (ledger.has(terminalKey)) {
      ledger.delete(terminalKey);
      ledger.set(terminalKey, true);
      return;
    }
    ledger.set(terminalKey, true);
    if (ledger.size > MAX_CLIENT_TERMINAL_DELIVERIES) {
      const oldestKey = ledger.keys().next().value;
      ledger.delete(oldestKey);
    }
    sendNativeAware(ws, raw);
  };

  const broadcastTerminal = (raw, terminalKey) => {
    for (const ws of clients) {
      if (authenticatedClients.has(ws)) deliverTerminal(ws, raw, terminalKey);
    }
  };

  // The agent ids the gateway itself claims, read off each agents.list response
  // BEFORE foreign rows are injected. Shared across connections: one socket
  // learning the roster protects every socket. Re-filled (not merged) so agents
  // added or removed upstream are picked up on the next list.
  const upstreamAgentIds = new Set();
  const rememberUpstreamAgents = (resFrame) => {
    if (!resFrame.ok || !Array.isArray(resFrame.payload?.agents)) return;
    upstreamAgentIds.clear();
    for (const agent of resFrame.payload.agents) {
      if (agent?.id) upstreamAgentIds.add(agent.id);
    }
  };

  // Every agent id a backend has ever claimed — sticky on purpose. owns() goes
  // false the moment a backend drops, which is exactly when we still need to
  // know the id was never the gateway's to write. Never pruned: an id that was
  // foreign once must not become forwardable just because its backend died.
  const foreignAgentIds = new Set();
  const rememberForeignAgents = (ids) => {
    for (const id of ids) {
      if (id) foreignAgentIds.add(id);
    }
  };

  // Hermes 等本地 backend 可能在 UI 首轮 agents.list 之后才 ready。
  // registry 发出 ready 后，这里广播一个本地事件；新版 UI 收到后会重拉 agents/sessions。
  const onBackendReady = (event) => {
    if (!event || !Array.isArray(event.agentIds) || event.agentIds.length === 0) {
      return;
    }
    rememberForeignAgents(event.agentIds);
    broadcast(
      JSON.stringify({
        type: "event",
        event: "agents.changed",
        payload: event,
      }),
    );
  };
  const federationActivityAgentIds = (event, sessionKey) => {
    if (
      !Array.isArray(event?.agentIds) ||
      event.agentIds.length === 0 ||
      event.agentIds.length > 256
    )
      return null;
    const agentIds = event.agentIds.filter(
      (agentId) =>
        typeof agentId === "string" &&
        agentId.length > 0 &&
        agentId.isWellFormed() &&
        !agentId.includes("\0") &&
        Buffer.byteLength(agentId, "utf8") <= 256,
    );
    const targetAgentId = agentIdFromSessionKey(sessionKey);
    const targetBackend = targetAgentId === null ? null : registry?.route(targetAgentId);
    if (
      targetAgentId === null ||
      !agentIds.includes(targetAgentId) ||
      targetBackend?.id !== event.backendId
    )
      return null;
    return agentIds;
  };
  const onBackendSessionActivity = (event) => {
    const activity = event?.activity;
    if (!activity) return;
    if (activity.kind === "sessions.changed" || activity.kind === "session.message") {
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 2 ||
        typeof activity.sessionKey !== "string" ||
        federationActivityAgentIds(event, activity.sessionKey) === null
      )
        return;
      broadcastAuthenticated(
        JSON.stringify({
          type: "event",
          event: activity.kind,
          payload: { sessionKey: activity.sessionKey, backendId: event.backendId },
        }),
      );
      return;
    }
    if (activity.kind === "background.tasks.changed") {
      // Only "which conversation" is pushed; cards and reports are re-read
      // through /__api and chat.history.
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 2 ||
        typeof activity.sessionKey !== "string" ||
        federationActivityAgentIds(event, activity.sessionKey) === null
      )
        return;
      broadcastAuthenticated(
        JSON.stringify({
          type: "event",
          event: "background.tasks.changed",
          payload: { sessionKey: activity.sessionKey, backendId: event.backendId },
        }),
      );
      return;
    }
    if (activity.kind === "background.tasks.approvals.changed") {
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 1 ||
        registry.getBackend(event.backendId)?.getBackendDescriptor?.().surfaces?.agentHarness !==
          true
      )
        return;
      broadcastAuthenticated(
        JSON.stringify({
          type: "event",
          event: "background.tasks.approvals.changed",
          payload: { backendId: event.backendId },
        }),
      );
      return;
    }
    if (activity.kind === "skills.changed") {
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 5 ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(activity.agentId) ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(activity.noticeId) ||
        ![
          "create",
          "patch",
          "pin",
          "unpin",
          "archive",
          "restore",
          "adopt",
          "revert",
          "edit",
          "withdraw",
          "pending_review",
          "failed",
          "outcome_unknown",
        ].includes(activity.change) ||
        typeof activity.attention !== "boolean" ||
        registry.getBackend(event.backendId)?.getBackendDescriptor?.().surfaces?.agentHarness !==
          true
      )
        return;
      broadcastAuthenticated(
        JSON.stringify({
          type: "event",
          event: "skills.changed",
          payload: {
            backendId: event.backendId,
            agentId: activity.agentId,
            noticeId: activity.noticeId,
            change: activity.change,
            attention: activity.attention,
          },
        }),
      );
      return;
    }
    if (activity.kind === "group.changed") {
      // 群聊只推「哪个群变了」，内容由页面按 seq 经 /__api 增量拉取。
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 2 ||
        typeof activity.groupId !== "string" ||
        activity.groupId.length === 0 ||
        !activity.groupId.isWellFormed() ||
        Buffer.byteLength(activity.groupId, "utf8") > 128
      )
        return;
      broadcastAuthenticated(
        JSON.stringify({
          type: "event",
          event: "group.changed",
          payload: { groupId: activity.groupId },
        }),
      );
      return;
    }
    if (activity.kind === "federation.chat.interaction.reset") {
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 1 ||
        typeof event.backendId !== "string" ||
        registry?.getBackend(event.backendId)?.id !== event.backendId
      )
        return;
      const expired = [];
      for (const [key, record] of federationPrompts) {
        if (record.backendId !== event.backendId) continue;
        federationPrompts.delete(key);
        expired.push(record);
      }
      for (const record of expired) {
        broadcastAuthenticated(
          JSON.stringify({
            type: "event",
            event: record.watchId ? "watch.interaction" : "chat",
            payload: {
              runId: record.runId,
              sessionKey: record.sessionKey,
              state: "promptExpire",
              requestId: record.requestId,
            },
          }),
        );
      }
      return;
    }
    if (activity.kind === "federation.chat.interaction.clear") {
      if (
        !isPlainRecord(activity) ||
        Object.keys(activity).length !== 3 ||
        typeof activity.runId !== "string" ||
        activity.runId.length === 0 ||
        !activity.runId.isWellFormed() ||
        activity.runId.includes("\0") ||
        Buffer.byteLength(activity.runId, "utf8") > 128 ||
        typeof activity.sessionKey !== "string" ||
        activity.sessionKey.length === 0 ||
        !activity.sessionKey.isWellFormed() ||
        activity.sessionKey.includes("\0") ||
        Buffer.byteLength(activity.sessionKey, "utf8") > 512 ||
        federationActivityAgentIds(event, activity.sessionKey) === null
      )
        return;
      const forgotten = forgetFederationRunPrompts(
        event.backendId,
        activity.sessionKey,
        activity.runId,
      );
      for (const record of forgotten) {
        broadcastAuthenticated(
          JSON.stringify({
            type: "event",
            event: record.watchId ? "watch.interaction" : "chat",
            payload: {
              runId: record.runId,
              sessionKey: record.sessionKey,
              state: "promptExpire",
              requestId: record.requestId,
            },
          }),
        );
      }
      return;
    }
    if (activity.kind === "federation.chat.interaction") {
      const interaction = activity.interaction;
      if (
        activity.watchId !== undefined &&
        (typeof activity.watchId !== "string" || !/^watch-[a-f0-9]{64}$/u.test(activity.watchId))
      )
        return;
      // A watch can wait for consent while a separate user turn is streaming.
      // Keep the existing prompt contract but never mark that turn as waiting.
      const promptEvent = activity.watchId ? "watch.interaction" : "chat";
      if (
        typeof activity.runId !== "string" ||
        activity.runId.length === 0 ||
        !activity.runId.isWellFormed() ||
        activity.runId.includes("\0") ||
        Buffer.byteLength(activity.runId, "utf8") > 128 ||
        typeof activity.sessionKey !== "string" ||
        activity.sessionKey.length === 0 ||
        !activity.sessionKey.isWellFormed() ||
        activity.sessionKey.includes("\0") ||
        Buffer.byteLength(activity.sessionKey, "utf8") > 512 ||
        !isPlainRecord(interaction) ||
        Object.keys(interaction).length !== 4 ||
        !["phase", "eventType", "requestId", "payload"].every((key) =>
          Object.prototype.hasOwnProperty.call(interaction, key),
        ) ||
        !["requested", "resolved"].includes(interaction.phase) ||
        !["approval", "prompt"].includes(interaction.eventType) ||
        typeof interaction.requestId !== "string" ||
        !SAFE_INTERACTION_ID.test(interaction.requestId) ||
        (interaction.phase === "requested" &&
          (!isPlainRecord(interaction.payload) ||
            interaction.payload.requestId !== interaction.requestId)) ||
        (interaction.phase === "resolved" && interaction.payload !== null)
      )
        return;
      const agentIds = federationActivityAgentIds(event, activity.sessionKey);
      if (agentIds === null) return;
      if (interaction.phase === "requested") {
        let prompt;
        try {
          prompt = normalizeInteractiveRequestV1({
            runId: activity.runId,
            eventType: interaction.eventType,
            payload: interaction.payload,
            expiresAt: interaction.payload.expiresAt ?? null,
          });
        } catch {
          return;
        }
        rememberForeignAgents(agentIds);
        const rosterRaw = JSON.stringify({
          type: "event",
          event: "agents.changed",
          payload: {
            backendId: event.backendId,
            name: typeof event.name === "string" ? event.name : undefined,
            agentIds,
          },
        });
        const promptRaw = JSON.stringify({
          type: "event",
          event: promptEvent,
          payload: {
            runId: activity.runId,
            sessionKey: activity.sessionKey,
            state: "prompt",
            prompt,
          },
        });
        rememberFederationPrompt({
          backendId: event.backendId,
          sessionKey: activity.sessionKey,
          watchId: activity.watchId,
          runId: activity.runId,
          requestId: interaction.requestId,
          rosterRaw,
          promptRaw,
        });
        broadcastAuthenticated(rosterRaw);
        broadcastAuthenticated(promptRaw);
      } else {
        forgetFederationPrompt(
          event.backendId,
          activity.sessionKey,
          activity.runId,
          interaction.requestId,
        );
        broadcastAuthenticated(
          JSON.stringify({
            type: "event",
            event: promptEvent,
            payload: {
              runId: activity.runId,
              sessionKey: activity.sessionKey,
              state: "promptExpire",
              requestId: interaction.requestId,
            },
          }),
        );
      }
      return;
    }
    if (
      activity.kind !== "federation.chat.terminal" ||
      typeof activity.runId !== "string" ||
      activity.runId.length === 0 ||
      !activity.runId.isWellFormed() ||
      activity.runId.includes("\0") ||
      Buffer.byteLength(activity.runId, "utf8") > 256 ||
      typeof activity.sessionKey !== "string" ||
      activity.sessionKey.length === 0 ||
      !activity.sessionKey.isWellFormed() ||
      activity.sessionKey.includes("\0") ||
      Buffer.byteLength(activity.sessionKey, "utf8") > 512 ||
      !["completed", "failed", "canceled", "interrupted", "skipped"].includes(activity.status) ||
      (activity.result !== null &&
        (typeof activity.result !== "string" ||
          !activity.result.isWellFormed() ||
          activity.result.includes("\0") ||
          Buffer.byteLength(activity.result, "utf8") > 32 * 1024)) ||
      (activity.errorCode !== null &&
        (typeof activity.errorCode !== "string" ||
          !/^[A-Z][A-Z0-9_]{0,63}$/u.test(activity.errorCode))) ||
      !Number.isSafeInteger(activity.finishedAt) ||
      activity.finishedAt < 0
    )
      return;
    if (federationActivityAgentIds(event, activity.sessionKey) === null) return;
    forgetFederationRunPrompts(event.backendId, activity.sessionKey, activity.runId);
    const payload = {
      runId: activity.runId,
      sessionKey: activity.sessionKey,
      state:
        activity.status === "completed"
          ? "final"
          : ["canceled", "interrupted"].includes(activity.status)
            ? "aborted"
            : "error",
    };
    if (payload.state === "final" && activity.outputDisposition === "silent") {
      payload.outputDisposition = "silent";
    } else if (payload.state === "final") {
      payload.message = {
        role: "assistant",
        content: [{ type: "text", text: activity.result || "" }],
        timestamp: activity.finishedAt,
        ...(["cron", "inspiration"].includes(activity.notificationCategory)
          ? { shoggoth: { source: activity.notificationCategory } }
          : {}),
      };
    } else {
      payload.errorMessage = activity.errorCode || "AGENT_OPERATION_FAILED";
    }
    broadcastTerminal(
      JSON.stringify({ type: "event", event: "chat", payload }),
      `${activity.sessionKey}\0${activity.runId}`,
    );
  };
  if (registry && typeof registry.on === "function") {
    registry.on("backend.ready", onBackendReady);
    registry.on("backend.sessionActivity", onBackendSessionActivity);
  }

  wss.on("connection", (client) => {
    if (closing) {
      try {
        client.terminate();
      } catch {
        /* already closed */
      }
      return;
    }
    clients.add(client);
    // No early-close when the gateway is unconfigured/unreachable — the proxy
    // degrades instead (enterDegraded below) so foreign backends keep chatting.

    const injectAgents = (frame, incompleteBackends = []) => {
      const snapshot = registry?.aggregateAgentSnapshot?.() ?? {
        agents: registry?.aggregateAgents() ?? getInjectAgents?.() ?? [],
        incompleteBackends: [],
      };
      rememberForeignAgents(snapshot.agents.map((agent) => agent?.id));
      // Foreign injection must not turn a malformed upstream roster into an
      // authoritative empty upstream partition.
      if (frame.ok && !Array.isArray(frame.payload?.agents))
        incompleteBackends = [...incompleteBackends, "openclaw"];
      return injectIntoAgentsList(
        markIncompleteListBackends(frame, [...incompleteBackends, ...snapshot.incompleteBackends]),
        snapshot.agents,
        claims,
      );
    };
    const owns = (agentId) => {
      if (!agentId) return false;
      // No registry → ownership is unknowable; don't claim it (mirrors the
      // injectAgents fallback above). `registry?.route(id) !== null` would be
      // `undefined !== null` === true here, wrongly owning every agent.
      return registry ? registry.route(agentId) !== null : false;
    };
    // 静态命名空间归属（不随就绪翻转）：一个外籍后端「声称」拥有这个 id 的地盘。
    // owns() 会在启动竞态窗口对自家 agent 误判 false（profileById 未填），claims()
    // 不会 —— 用它防 session-write 漏给上游网关建孤儿、滤上游同名孤儿行。
    const claims = (agentId) => (registry && agentId ? registry.claimsAgentId(agentId) : false);
    // Req ids whose responses we must rewrite (res frames carry no method).
    const listRequestTracker = createProxyListRequestTracker();
    // Coalesce upstream `session.message` events per sessionKey. The UI calls
    // chat.history on every session.message that matches host.sessionKey, and
    // upstream can emit them in rapid bursts (cron progress, background updates),
    // which lands as a chat.history loop that blocks send/reply. One reload per
    // sessionKey per 800ms is plenty for the visible state. Leading edge fires
    // immediately; the last frame of a burst is held and flushed when the window
    // closes (a pure leading-edge throttle silently drops the FINAL message of a
    // burst, leaving the UI on stale history with nothing left to trigger it).
    const SESSION_MESSAGE_COALESCE_MS = 800;
    const lastSessionMessageAt = new Map(); // sessionKey -> ts
    const pendingSessionMessage = new Map(); // sessionKey -> { raw, timer }
    const hostControlRequests = new Map();
    const steeringRequests = new Map(); // browser request id -> new admission run id
    const steeringRuns = new Map(); // admission-only empty finals must not end the live reply

    const sentUpstreamRequests = new Map(); // actual sends only; never replayed across owners

    // Device-auth gate for locally-served foreign RPCs. The proxy holds no
    // identity: it learns the handshake settled by watching `connect` succeed
    // (upstream hello-ok, or the local degraded answer when the gateway is down).
    let authed = false;
    const connectReqIds = new Set();

    // Upstream may be absent (no URL / constructor throw) or die later (gateway
    // restart). Either way the CLIENT connection survives: degraded mode answers
    // the device-auth handshake locally and serves list frames from the foreign
    // backends, so one backend's outage never takes down the others (the chat-
    // plane mirror of the registry's fail-soft aggregation). OpenClaw-bound
    // requests get a clean UPSTREAM_DOWN error instead of hanging. A degraded
    // connection retries the gateway every `upstreamRetryMs` and restores full
    // passthrough in place: the fresh gateway opens its own connect.challenge,
    // which we relay so the BROKER re-signs it (proxy holds no identity), and
    // its hello-ok flips us back. `agents.changed` tells the UI to re-pull lists
    // on both the way down and the way back up.
    let upstream = null;
    let upstreamBinding = null;
    let upstreamReady = false;
    let upstreamDown = false;
    let reconnecting = false; // degraded + a fresh upstream handshake in flight
    let reconnectTimer = null;
    let reconnectHandshakeTimer = null;
    const backlog = [];
    let cleaned = false;

    const sendToClient = (data, previewSessionKey) => {
      if (client.readyState === WebSocket.OPEN) {
        sendNativeAware(client, data, previewSessionKey);
      }
    };

    const replayFederationPrompts = () => {
      if (!authenticatedClients.has(client) || client.readyState !== WebSocket.OPEN) return;
      const rosterFrames = new Set();
      for (const record of federationPrompts.values()) rosterFrames.add(record.rosterRaw);
      for (const raw of rosterFrames) sendToClient(raw);
      for (const record of federationPrompts.values()) sendToClient(record.promptRaw);
    };

    // Active-run observation is scoped to one browser client. Re-reading the
    // same history replaces that client's watcher only; another browser keeps
    // its own stream. This never calls chat.abort — AbortController cancels the
    // local polling subscription, not the underlying WorkRun.
    const sessionWatchers = new Map();
    const sessionWatcherTasks = new Map();
    const sessionSendObservers = new Map();
    // Prompt cards are transient run state, not ordinary chat history. Keep the
    // latest live card per session so a same-browser session switch/history
    // reload can restore it without cancelling or duplicating the active send
    // observer.
    const livePromptsBySession = new Map();
    const historyWatchGenerations = new Map();
    let historyWatchSequence = 0;
    let clientWatchersClosed = false;

    const createChatHooks = ({
      sessionKey,
      runId,
      broadcastFinal,
      promptOwner,
      onFinal,
      onProgress,
    }) => {
      const chatEvent = (state, payload, terminalRunId = null) => {
        const rawEvent = JSON.stringify({
          type: "event",
          event: "chat",
          payload: { runId, sessionKey, state, ...payload },
        });
        if (state === "final" || state === "aborted") {
          if (livePromptsBySession.get(sessionKey)?.owner === promptOwner) {
            livePromptsBySession.delete(sessionKey);
          }
          const terminalKey = terminalRunId === null ? null : `${sessionKey}\0${terminalRunId}`;
          if (broadcastFinal) broadcastTerminal(rawEvent, terminalKey);
          else deliverTerminal(client, rawEvent, terminalKey);
          if (state === "final" && !payload.message?.errorCode && !payload.message?.errorMessage) {
            onFinal?.(payload.message);
          }
          return;
        }
        sendToClient(rawEvent, state === "delta" || state === "thinking" ? sessionKey : null);
        if (state === "interim") onProgress?.({ event: "chat", payload: { state, ...payload } });
      };
      return {
        ...createChatStreamHooks(chatEvent, runId, onProgress),
        tool: (data) => {
          sendToClient(
            JSON.stringify({ type: "event", event: "session.tool", payload: { sessionKey, data } }),
            data?.phase === "update" ? sessionKey : null,
          );
          onProgress?.({ event: "session.tool", payload: { data } });
        },
        prompt: (data) => {
          livePromptsBySession.set(sessionKey, { runId, prompt: data, owner: promptOwner });
          chatEvent("prompt", { prompt: data });
        },
        promptExpire: (data) => {
          const live = livePromptsBySession.get(sessionKey);
          if (
            live?.owner === promptOwner &&
            (!data?.requestId || live.prompt?.requestId === data.requestId)
          ) {
            livePromptsBySession.delete(sessionKey);
          }
          chatEvent("promptExpire", { requestId: data?.requestId });
        },
      };
    };

    const queueSessionWatcher = (backend, sessionKey, generation, history) => {
      const priorTask = sessionWatcherTasks.get(sessionKey) || Promise.resolve();
      const task = priorTask
        .catch(() => {})
        .then(async () => {
          if (
            clientWatchersClosed ||
            historyWatchGenerations.get(sessionKey) !== generation ||
            typeof backend?.watchSession !== "function"
          )
            return;
          const sends = [...(sessionSendObservers.get(sessionKey) || [])];
          // A history refresh may arrive while this SAME browser still owns the
          // live chat.send observer (for example session.message revalidation or
          // a manual refresh). It is a read, not a handoff: cancelling the send
          // observer here strands prompt/tool/delta events until another history
          // load happens. Let the live observer finish, then attach recovery.
          await Promise.allSettled(sends.map((send) => send.promise));
          if (clientWatchersClosed || historyWatchGenerations.get(sessionKey) !== generation)
            return;
          const previous = sessionWatchers.get(sessionKey);
          if (previous) {
            previous.controller.abort();
            await previous.promise.catch(() => {});
          }
          if (
            clientWatchersClosed ||
            historyWatchGenerations.get(sessionKey) !== generation ||
            typeof backend?.watchSession !== "function"
          )
            return;

          const controller = new AbortController();
          const promptOwner = {};
          const hooks = createChatHooks({
            sessionKey,
            runId: undefined,
            broadcastFinal: false,
            promptOwner,
          });
          const entry = { controller, promise: null };
          entry.promise = Promise.resolve()
            .then(() =>
              backend.watchSession(sessionKey, hooks, { signal: controller.signal, history }),
            )
            .catch(() => {
              if (!controller.signal.aborted && !clientWatchersClosed) {
                hooks.status({ kind: "needs_verification", text: "needs_verification" });
              }
            })
            .finally(() => {
              if (livePromptsBySession.get(sessionKey)?.owner === promptOwner) {
                livePromptsBySession.delete(sessionKey);
              }
              if (sessionWatchers.get(sessionKey) === entry) sessionWatchers.delete(sessionKey);
              if (historyWatchGenerations.get(sessionKey) === generation) {
                historyWatchGenerations.delete(sessionKey);
              }
            });
          sessionWatchers.set(sessionKey, entry);
        });
      sessionWatcherTasks.set(sessionKey, task);
      task.finally(() => {
        if (sessionWatcherTasks.get(sessionKey) === task) sessionWatcherTasks.delete(sessionKey);
      });
    };

    const startSendObserver = (
      backend,
      sessionKey,
      message,
      runId,
      hooks,
      promptOwner,
      attachments,
      inputProvenance,
      expectedModel,
      onFinal,
    ) => {
      // A new send takes over this client's session stream. Invalidate queued
      // history watchers and locally cancel/await any previous send observer;
      // neither operation calls backend.abortChat or changes the WorkRun.
      const nextGeneration = ++historyWatchSequence;
      livePromptsBySession.delete(sessionKey);
      historyWatchGenerations.set(sessionKey, nextGeneration);
      const previousSends = [...(sessionSendObservers.get(sessionKey) || [])];
      // Snapshot only work that existed before this send. A chat.history that
      // arrives after chat.send must be allowed to wait for this observer; if
      // we looked the task up later both sides could await each other.
      const previousWatcherTask = sessionWatcherTasks.get(sessionKey);
      const previousWatcher = sessionWatchers.get(sessionKey);
      const controller = new AbortController();
      const entry = { controller, promise: null };
      const entries = sessionSendObservers.get(sessionKey) || new Set();
      entries.add(entry);
      sessionSendObservers.set(sessionKey, entries);
      entry.promise = Promise.resolve()
        .then(async () => {
          for (const previous of previousSends) previous.controller.abort();
          await Promise.allSettled(previousSends.map((previous) => previous.promise));
          if (previousWatcherTask) await previousWatcherTask.catch(() => {});
          if (previousWatcher) {
            previousWatcher.controller.abort();
            await previousWatcher.promise.catch(() => {});
          }
          if (historyWatchGenerations.get(sessionKey) === nextGeneration) {
            historyWatchGenerations.delete(sessionKey);
          }
          if (controller.signal.aborted || clientWatchersClosed) return;
          await backend.sendMessage(sessionKey, message, runId, hooks, {
            attachments,
            inputProvenance,
            ...(expectedModel !== undefined ? { expectedModel } : {}),
            signal: controller.signal,
            onAccepted: hooks.accepted,
          });
        })
        .catch((error) => {
          if (!controller.signal.aborted && !clientWatchersClosed) {
            hooks.error(error && error.message ? error.message : String(error), {
              code: error?.code,
              ...(error?.admissionAccepted === false ? { admissionAccepted: false } : {}),
              ...(error?.receiptUncertain === true ? { receiptUncertain: true } : {}),
            });
          }
        })
        .finally(() => {
          onFinal?.(); // Release a live observer even on a cancelled send with no final.
          if (livePromptsBySession.get(sessionKey)?.owner === promptOwner) {
            livePromptsBySession.delete(sessionKey);
          }
          entries.delete(entry);
          if (entries.size === 0 && sessionSendObservers.get(sessionKey) === entries) {
            sessionSendObservers.delete(sessionKey);
          }
          if (historyWatchGenerations.get(sessionKey) === nextGeneration) {
            historyWatchGenerations.delete(sessionKey);
          }
          // The terminal belongs to the submitted operation. Some runtimes can
          // then wake the same session themselves (background command results,
          // queued notifications). Keep those observations on a separate stream
          // with no inherited runId, even if an error did not trigger a history read.
          let observeAfterSend = false;
          try {
            observeAfterSend =
              backend.getChatCapabilities?.(agentIdFromSessionKey(sessionKey))?.observeAfterSend ===
              true;
          } catch {
            /* capability failure cannot reopen the settled send */
          }
          if (
            !clientWatchersClosed &&
            !controller.signal.aborted &&
            entries.size === 0 &&
            !sessionSendObservers.has(sessionKey) &&
            !historyWatchGenerations.has(sessionKey) &&
            historyWatchGenerations.size < MAX_CLIENT_HISTORY_WATCHES &&
            typeof backend.watchSession === "function" &&
            observeAfterSend
          ) {
            const generation = ++historyWatchSequence;
            historyWatchGenerations.set(sessionKey, generation);
            queueSessionWatcher(backend, sessionKey, generation);
          }
        });
      return entry.promise;
    };

    const stopClientWatchers = () => {
      if (clientWatchersClosed) return;
      clientWatchersClosed = true;
      for (const watcher of sessionWatchers.values()) watcher.controller.abort();
      for (const sends of sessionSendObservers.values()) {
        for (const send of sends) send.controller.abort();
      }
      historyWatchGenerations.clear();
      livePromptsBySession.clear();
    };

    // Degraded-mode answers. Foreign-owned RPCs never reach here (the client
    // message handler serves them locally and returns); this covers only the
    // frames that would otherwise need the gateway.
    // A foreign RPC arrived before the device-auth handshake settled.
    const denyUnauthed = (id) => {
      sendToClient(
        JSON.stringify({
          type: "res",
          id,
          ok: false,
          error: { code: "UNAUTHORIZED", message: "未完成 device-auth 握手" },
        }),
      );
    };

    const answerDegraded = (raw) => {
      const frame = safeParse(raw);
      if (!frame || frame.type !== "req") return; // non-req frames have no reply path
      // 这次请求不会再收到上游响应，必须在本地答复前释放 list 跟踪记录。
      listRequestTracker.forget(frame.id);
      // 上游 URL 空 = OpenClaw 被禁用/未配置（只连 Hermes 的正常形态，或用户在设置页
      // 主动「断开连接」）；配了 URL 但连不上，才是真正的「不可达」。下面的缺席上报与
      // 兜底错误文案都按它分叉。
      const upstreamConfigured = !!(getUpstreamUrl?.() || "").trim();
      if (frame.method === "connect") {
        // Stand in for the gateway's hello-ok so the broker's handshake settles.
        // We can't verify the signature (no identity here), so this trusts the
        // socket — acceptable only because inbound Origin is already loopback-gated
        // and a local process that can sign could read the identity off disk anyway.
        authed = true;
        authenticatedClients.add(client);
        connectReqIds.delete(frame.id);
        sendToClient(
          JSON.stringify({ type: "res", id: frame.id, ok: true, payload: { degraded: true } }),
        );
        replayFederationPrompts();
        return;
      }
      if (frame.method === "agents.list") {
        sendToClient(
          JSON.stringify(
            injectAgents(
              { type: "res", id: frame.id, ok: true, payload: { agents: [] } },
              upstreamConfigured ? ["openclaw"] : [],
            ),
          ),
        );
        return;
      }
      if (frame.method === "models.list") {
        const agentIdParam =
          typeof frame.params?.agentId === "string" ? frame.params.agentId : undefined;
        let choices = [];
        if (!agentIdParam) choices = registry?.aggregateModels() ?? [];
        else {
          const backend = registry?.route(agentIdParam);
          if (backend?.getModelChoices) {
            try {
              choices = backend.getModelChoices() ?? [];
            } catch {
              choices = [];
            }
          }
        }
        sendToClient(
          JSON.stringify(
            injectIntoModelsList(
              { type: "res", id: frame.id, ok: true, payload: { models: [] } },
              choices,
            ),
          ),
        );
        return;
      }
      if (frame.method === "sessions.list") {
        const agentIdParam =
          typeof frame.params?.agentId === "string" ? frame.params.agentId : undefined;
        let snapshot = { rows: [], incompleteBackends: [] };
        if (!agentIdParam) snapshot = readRegistrySessionSnapshot(registry);
        else if (registry?.route(agentIdParam))
          snapshot = readRegistrySessionSnapshot(registry, { agentId: agentIdParam });
        // 这份列表是本地合成的：上游不可达时 OpenClaw 的会话行**整段缺席**。据实报出缺席
        // 名单，UI 才能保留那些行的上一份快照——否则网关一重启 agent 整组蒸发，连
        // localStorage 缓存都被这份残缺列表覆盖（重开 app 也看不到）。主动断开时
        // upstreamConfigured 为假：那是明确意图，不报缺席，列表照旧塌掉。
        const payload = { sessions: [] };
        if (upstreamConfigured) payload.degradedBackends = ["openclaw"];
        const marked = markIncompleteListBackends(
          { type: "res", id: frame.id, ok: true, payload },
          snapshot.incompleteBackends,
        );
        sendToClient(JSON.stringify(injectIntoSessionsList(marked, snapshot.rows)));
        return;
      }
      // 兜底：目标既不属于任何活跃后端、又需要上游。未配置上游时绝不点 OpenClaw 的名，
      // 给中性「后端未就绪」；配了 URL 但连不上，才是真正的「OpenClaw gateway 不可达」。
      sendToClient(
        JSON.stringify({
          type: "res",
          id: frame.id,
          ok: false,
          error: upstreamConfigured
            ? { code: "UPSTREAM_DOWN", message: "OpenClaw gateway 不可达（其它后端仍可用）" }
            : { code: "BACKEND_NOT_READY", message: "目标后端尚未就绪，请稍后重试" },
        }),
      );
    };

    // Topology changed (gateway went away / came back) — the UI re-pulls its
    // lists on this event, so degraded entry/exit reflects without a reload.
    const notifyAgentsChanged = () => {
      sendToClient(
        JSON.stringify({
          type: "event",
          event: "agents.changed",
          payload: { backendId: "openclaw" },
        }),
      );
    };

    const rejectUnsent = (raw) => {
      const frame = safeParse(raw.toString());
      if (frame?.type !== "req") return;
      listRequestTracker.forget(frame.id);
      connectReqIds.delete(frame.id);
      sendToClient(
        JSON.stringify({
          type: "res",
          id: frame.id,
          ok: false,
          error: {
            code: "UPSTREAM_CHANGED",
            message: "后台连接已切换，消息未发送，请在后台就绪后重试",
            admissionAccepted: false,
          },
        }),
      );
    };

    const enterDegraded = (retiring = false) => {
      const wasDown = upstreamDown;
      upstreamDown = true;
      for (const control of hostControlRequests.values()) {
        clearTimeout(control.timer);
        control.reject(
          Object.assign(new Error("后台查询连接已中断"), { code: "UPSTREAM_NEEDS_VERIFICATION" }),
        );
      }
      hostControlRequests.clear();
      steeringRequests.clear();
      steeringRuns.clear();
      for (const id of sentUpstreamRequests.keys()) {
        listRequestTracker.forget(id);
        sendToClient(
          JSON.stringify({
            type: "res",
            id,
            ok: false,
            error: {
              code: "UPSTREAM_NEEDS_VERIFICATION",
              message: "后台连接中断，原操作需要核实，不能自动重发",
              receiptUncertain: true,
            },
          }),
        );
      }
      sentUpstreamRequests.clear();
      // The gateway normally OPENS the handshake; without one the broker sits on
      // its connect timeout and kills the browser socket. Synthesize the challenge
      // ourselves — an already-authed broker re-answers it, which is harmlessly
      // idempotent (its `connect` gets an ok from answerDegraded).
      if (!wasDown || retiring)
        sendToClient(
          JSON.stringify({
            type: "event",
            event: "connect.challenge",
            payload: { nonce: `degraded-${Date.now().toString(36)}`, degraded: true },
          }),
        );
      while (backlog.length) {
        const queued = backlog.shift();
        if (retiring && safeParse(queued.data.toString())?.method !== "connect")
          rejectUnsent(queued.data);
        else answerDegraded(queued.data);
      }
      if (!wasDown || retiring) notifyAgentsChanged();
    };

    // Retire only OpenClaw state. Native/federated watchers, authenticated UI
    // sockets and their active runs remain attached to the same connection.
    const retireUpstream = () => {
      if (cleaned || closing) return;
      const retired = upstream;
      if (upstreamBinding && !endpointGuard.isCurrent(upstreamBinding)) upstreamAgentIds.clear();
      upstream = null;
      upstreamBinding = null;
      upstreamReady = false;
      reconnecting = false;
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearReconnectHandshakeDeadline();
      for (const held of pendingSessionMessage.values()) clearTimeout(held.timer);
      pendingSessionMessage.clear();
      lastSessionMessageAt.clear();
      enterDegraded(true);
      listRequestTracker.clear();
      connectReqIds.clear();
      try {
        retired?.terminate();
      } catch {
        /* already closed */
      }
      scheduleUpstreamRetry();
    };
    connectionRetirements.add(retireUpstream);

    const currentUpstream = () => {
      if (!upstream || !endpointGuard.isCurrent(upstreamBinding)) {
        if (upstream) retireUpstream();
        return false;
      }
      return true;
    };

    const forwardUpstream = (data, frame) => {
      if (!currentUpstream()) {
        rejectUnsent(data);
        return false;
      }
      if (frame?.type === "req" && frame.method !== "connect") {
        if (sentUpstreamRequests.size >= 1024 && !sentUpstreamRequests.has(frame.id)) {
          sendToClient(
            JSON.stringify({
              type: "res",
              id: frame.id,
              ok: false,
              error: {
                code: "UPSTREAM_BUSY",
                message: "后台待确认请求过多，请稍后重试",
                admissionAccepted: false,
              },
            }),
          );
          return false;
        }
        sentUpstreamRequests.set(frame.id, {
          method: frame.method,
          ...(frame.method === "chat.send"
            ? {
                sessionKey: frame.params?.sessionKey,
                runId: frame.params?.idempotencyKey,
              }
            : {}),
        });
      }
      try {
        upstream.send(data);
        return true;
      } catch {
        retireUpstream();
        return false;
      }
    };

    const sendToUpstream = (data) => {
      const frame = safeParse(data.toString());
      if (upstream && !endpointGuard.isCurrent(upstreamBinding)) {
        retireUpstream();
        rejectUnsent(data);
        return false;
      }
      let leaveAdmission = null;
      if (
        frame?.type === "req" &&
        OPENCLAW_START_RPC_METHOD_SET.has(frame.method) &&
        workAdmissionGate
      ) {
        try {
          leaveAdmission = workAdmissionGate.enter("openclaw", frame.method);
        } catch (error) {
          if (error?.code === "gateway_draining") {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: { code: "GATEWAY_DRAINING", message: error.message },
              }),
            );
            return false;
          }
          sendToClient(
            JSON.stringify({
              type: "res",
              id: frame.id,
              ok: false,
              error: { code: "ADMISSION_ERROR", message: "工作入口检查失败" },
            }),
          );
          return false;
        }
      }
      try {
        if (upstreamDown) {
          // During a recovery handshake the broker's re-signed `connect` must reach
          // the FRESH gateway, not the local degraded answerer.
          if (reconnecting && upstream && upstream.readyState === WebSocket.OPEN) {
            if (frame && frame.type === "req" && frame.method === "connect") {
              return forwardUpstream(data, frame);
            }
          }
          answerDegraded(data);
          return false;
        } else if (upstreamReady && upstream && upstream.readyState === WebSocket.OPEN) {
          return forwardUpstream(data, frame);
        } else {
          backlog.push({ data, binding: upstreamBinding });
          return true;
        }
      } finally {
        // admission 只覆盖一次转发动作，完整任务生命周期由 runtime tasks.list 判断。
        leaveAdmission?.();
      }
    };

    // Recovery queries use this browser's authenticated Host.
    // A second backend socket may have a different receipt owner.
    const requestHostControl = (method, params, expectedSocket = upstream) => {
      if (
        !currentUpstream() ||
        !authed ||
        upstreamDown ||
        !upstreamReady ||
        upstream?.readyState !== WebSocket.OPEN ||
        upstream !== expectedSocket ||
        hostControlRequests.size >= 128 ||
        !["chat.history", "agent.wait"].includes(method)
      ) {
        return Promise.reject(
          Object.assign(new Error("后台查询宿主暂不可用"), { code: "UPSTREAM_NEEDS_VERIFICATION" }),
        );
      }
      const id = `host-control-${randomUUID()}`;
      return new Promise((resolve, reject) => {
        const entry = { resolve, reject, socket: upstream, timer: null };
        entry.timer = setTimeout(() => {
          hostControlRequests.delete(id);
          reject(
            Object.assign(new Error("后台查询超时，原结果仍待核实"), {
              code: "UPSTREAM_NEEDS_VERIFICATION",
            }),
          );
        }, 10_000);
        hostControlRequests.set(id, entry);
        try {
          if (!currentUpstream()) return;
          upstream.send(JSON.stringify({ type: "req", id, method, params }));
        } catch (error) {
          clearTimeout(entry.timer);
          hostControlRequests.delete(id);
          reject(error);
        }
      });
    };
    const chatOperationOwner = (agentId) => {
      const routed = registry?.route(agentId);
      if (routed) return routed;
      // OpenClaw is the passthrough owner and intentionally injects no agents
      // through ownsAgentId(). Preserve foreign namespace/disabled gates.
      return agentId && !claims(agentId) ? registry?.getBackend?.("openclaw") : null;
    };

    // 清除当前恢复握手 deadline；成功、失败、close 三条路径共用。
    const clearReconnectHandshakeDeadline = () => {
      if (!reconnectHandshakeTimer) return;
      clearTimeout(reconnectHandshakeTimer);
      reconnectHandshakeTimer = null;
    };

    const onUpstreamGone = () => {
      clearReconnectHandshakeDeadline();
      upstream = null;
      upstreamBinding = null;
      upstreamReady = false;
      reconnecting = false;
      if (closing || cleaned) return;
      enterDegraded();
      scheduleUpstreamRetry();
    };

    const scheduleUpstreamRetry = () => {
      if (closing || cleaned || reconnectTimer || client.readyState !== WebSocket.OPEN) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        if (closing || cleaned || client.readyState !== WebSocket.OPEN || !upstreamDown) return;
        const sock = connectUpstream();
        if (!sock) {
          scheduleUpstreamRetry();
          return;
        }
        upstream = sock;
        reconnecting = true;
        clearReconnectHandshakeDeadline();
        reconnectHandshakeTimer = setTimeout(
          () => {
            if (sock !== upstream || !reconnecting) return;
            // 上游 TCP 已连通但始终不发 challenge/hello-ok：主动放弃并重试，
            // 不能让 reconnecting 永久占住这个浏览器连接。
            reconnectHandshakeTimer = null;
            upstream = null;
            upstreamReady = false;
            reconnecting = false;
            try {
              sock.terminate();
            } catch {
              /* 已关闭 */
            }
            scheduleUpstreamRetry();
          },
          Math.max(10, Number(upstreamHandshakeTimeoutMs) || 8000),
        );
        if (typeof reconnectHandshakeTimer.unref === "function") reconnectHandshakeTimer.unref();
      }, upstreamRetryMs);
    };

    // Build an upstream socket with the full handler set. Stale sockets (replaced
    // by a retry) are ignored via the `sock !== upstream` guard.
    const connectUpstream = () => {
      if (closing || cleaned) return null;
      const binding = endpointGuard.capture();
      if (!binding) return null;
      const url = binding.url;
      let sock;
      try {
        sock = new WebSocket(url, origin ? { headers: { Origin: origin } } : undefined);
      } catch {
        return null;
      }
      upstreamBinding = binding;
      sock.on("open", () => {
        if (sock !== upstream) return;
        if (!currentUpstream()) return;
        upstreamReady = true;
        while (backlog.length) {
          // 排队后才开始 drain 的启动请求必须在真正转发时重新过 gate，不能绕过关闭窗口。
          const queued = backlog.shift();
          if (queued.binding !== binding || !endpointGuard.isCurrent(binding))
            rejectUnsent(queued.data);
          else sendToUpstream(queued.data);
        }
      });
      sock.on("message", (data) => {
        if (sock !== upstream || !currentUpstream()) return;
        let raw = data.toString();
        const challenge = safeParse(raw);
        if (challenge?.type === "event" && challenge.event === "connect.challenge") {
          // The broker validates this App-owned source binding before choosing
          // a credential namespace. Never trust a value supplied by the Host.
          raw = JSON.stringify({
            ...challenge,
            payload: {
              ...challenge.payload,
              degraded: false,
              gatewayBinding: binding.digest,
            },
          });
        }
        if (reconnecting) {
          const frame = safeParse(raw);
          if (frame && frame.type === "res" && connectReqIds.has(frame.id)) {
            connectReqIds.delete(frame.id);
            if (frame.ok) {
              // Handshake settled — back to full passthrough. The relayed
              // hello-ok is idempotent for an already-ready broker.
              reconnecting = false;
              upstreamDown = false;
              clearReconnectHandshakeDeadline();
              sendToClient(raw);
              notifyAgentsChanged();
            } else {
              reconnecting = false;
              clearReconnectHandshakeDeadline();
              try {
                sock.close();
              } catch {
                /* ignore */
              }
            }
            return;
          }
          // Relay the fresh gateway's challenge (and any interim frames) so the
          // broker can re-sign; everything else stays degraded meanwhile.
          sendToClient(raw);
          return;
        }
        handleUpstreamMessage(raw);
      });
      sock.on("close", () => {
        if (sock === upstream) onUpstreamGone();
      });
      sock.on("error", () => {
        if (sock === upstream) onUpstreamGone();
      });
      return sock;
    };

    upstream = connectUpstream();
    if (!upstream) onUpstreamGone();
    else {
      // A cold Gateway can accept TCP before it can issue a challenge. Without
      // an initial deadline the broker's auth timer closes the browser every
      // eight seconds, also interrupting healthy native histories. Retire only
      // that upstream and complete the ordinary local degraded handshake.
      const initialSocket = upstream;
      reconnectHandshakeTimer = setTimeout(
        () => {
          if (initialSocket === upstream && !authed && !upstreamDown) retireUpstream();
        },
        Math.max(10, Math.min(1500, Number(upstreamHandshakeTimeoutMs) || 8000)),
      );
      reconnectHandshakeTimer.unref?.();
    }

    // External inspiration Sessions retain their upstream keys and OpenClaw
    // ownership stays unchanged. Resolve their durable binding before the
    // ordinary owns()/passthrough routing, including replies and cancellation.
    const interceptExternalInspirationChat = async (frame) => {
      if (
        !["chat.history", "chat.send", "chat.respond", "chat.abort"].includes(frame.method) ||
        registry?.hasExternalInspirationSessionBridge?.() !== true
      )
        return false;
      const sessionKey = frame.params?.sessionKey;
      const agentId = agentIdFromSessionKey(sessionKey);
      if (!agentId) return false;
      const owner = registry.route(agentId);
      const backendId =
        owner?.id === "hermes" ? "hermes" : owner === null && !claims(agentId) ? "openclaw" : null;
      if (!backendId) return false;
      if (!authed) {
        denyUnauthed(frame.id);
        return true;
      }
      try {
        const backend = await registry.getExternalInspirationSessionRoute({
          backendId,
          agentId,
          sessionKey,
        });
        if (!backend) return false;
        if (clientWatchersClosed) return true;
        if (frame.method === "chat.history") {
          if (
            !historyWatchGenerations.has(sessionKey) &&
            historyWatchGenerations.size >= MAX_CLIENT_HISTORY_WATCHES
          ) {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: { code: "BACKEND_BUSY", message: "活动会话恢复请求过多，请稍后重试" },
              }),
            );
            return true;
          }
          const watchGeneration = ++historyWatchSequence;
          historyWatchGenerations.set(sessionKey, watchGeneration);
          try {
            const actualBackend = registry.getBackend(backendId);
            const payload =
              backendId === "hermes" && typeof actualBackend?.getHistory === "function"
                ? await actualBackend.getHistory(sessionKey)
                : backendId === "openclaw" && typeof actualBackend?.request === "function"
                  ? await actualBackend.request("chat.history", frame.params, 15_000)
                  : await Promise.reject(new Error("External Session history unavailable"));
            const displayed =
              typeof backend.projectHistory === "function"
                ? await backend.projectHistory(payload)
                : payload;
            sendToClient(
              JSON.stringify({ type: "res", id: frame.id, ok: true, payload: displayed }),
            );
            const livePrompt = livePromptsBySession.get(sessionKey);
            if (livePrompt)
              sendToClient(
                JSON.stringify({
                  type: "event",
                  event: "chat",
                  payload: {
                    runId: livePrompt.runId,
                    sessionKey,
                    state: "prompt",
                    prompt: livePrompt.prompt,
                  },
                }),
              );
            queueSessionWatcher(backend, sessionKey, watchGeneration, displayed);
          } catch (error) {
            if (historyWatchGenerations.get(sessionKey) === watchGeneration)
              historyWatchGenerations.delete(sessionKey);
            throw error;
          }
        } else if (frame.method === "chat.send") {
          const attachments = frame.params?.attachments;
          if (
            attachments !== undefined &&
            (!Array.isArray(attachments) || attachments.length > 0)
          ) {
            const error = new Error("灵感会话暂不支持附件");
            error.code = "INSPIRATION_UNSUPPORTED";
            throw error;
          }
          let leaveAdmission = workAdmissionGate?.enter(backendId, "chat.send");
          const release = () => {
            const leave = leaveAdmission;
            leaveAdmission = null;
            leave?.();
          };
          const runId = frame.params?.idempotencyKey ?? frame.params?.runId;
          const promptOwner = {};
          const hooks = createChatHooks({ sessionKey, runId, broadcastFinal: true, promptOwner });
          sendToClient(
            JSON.stringify({ type: "res", id: frame.id, ok: true, payload: { status: "started" } }),
          );
          const observerBackend = {
            sendMessage: (key, message, clientRunId, observerHooks, opts) =>
              backend.sendMessage(key, message, clientRunId, observerHooks, {
                ...opts,
                onAccepted: release,
              }),
          };
          startSendObserver(
            observerBackend,
            sessionKey,
            String(frame.params?.message ?? ""),
            runId,
            hooks,
            promptOwner,
            undefined,
            normalizeFederationInputProvenance(frame.params?.systemInputProvenance),
          ).finally(release);
        } else {
          let payload;
          if (frame.method === "chat.abort")
            payload = await backend.abortChat(sessionKey, frame.params?.runId);
          else {
            payload = await backend.respondChatPrompt(sessionKey, frame.params || {});
            if (
              livePromptsBySession.get(sessionKey)?.prompt?.requestId === frame.params?.requestId
            ) {
              livePromptsBySession.delete(sessionKey);
            }
          }
          sendToClient(
            JSON.stringify({ type: "res", id: frame.id, ok: true, payload: payload || {} }),
          );
        }
      } catch (error) {
        // A failed binding lookup cannot safely become a second raw chat.send.
        sendToClient(
          JSON.stringify({
            type: "res",
            id: frame.id,
            ok: false,
            error: {
              code:
                error?.code === "gateway_draining"
                  ? "GATEWAY_DRAINING"
                  : [
                        "SERVICE_UNAVAILABLE",
                        "REQUEST_TIMEOUT",
                        "SERVICE_DISCONNECTED",
                        "FRAME_TIMEOUT",
                      ].includes(error?.code)
                    ? error.code
                    : typeof error?.code === "string" && /^INSPIRATION_[A-Z_]+$/.test(error.code)
                      ? error.code
                      : "INSPIRATION_UNAVAILABLE",
              message:
                error?.code === "gateway_draining"
                  ? error.message
                  : "暂时无法确认会话归属；消息未发送，请等待后台服务恢复后重试",
            },
          }),
        );
      }
      return true;
    };

    // UI -> gateway
    client.on("message", async (data) => {
      let raw = data.toString();
      const frame = safeParse(raw);
      if (frame && frame.type === "req") {
        // Product pagination is consumed here, including the default backend.
        // Never forward its opaque cursor or `page` selector to a gateway.
        if (frame.method === "chat.history" && frame.params?.page === true) {
          if (!authed) {
            denyUnauthed(frame.id);
            return;
          }
          const sourceKey = frame.params.sessionKey;
          const taskId = frame.params.backgroundTaskId;
          const taskView = Object.hasOwn(frame.params, "backgroundTaskId");
          const firstPage = frame.params.cursor == null;
          let sessionKey;
          let watchGeneration;
          try {
            if (
              !isPlainRecord(frame.params) ||
              Object.keys(frame.params).some(
                (key) =>
                  !["sessionKey", "page", "cursor", "limit", "backgroundTaskId"].includes(key),
              ) ||
              typeof sourceKey !== "string" ||
              !/^agent:[^:]+:.+$/u.test(sourceKey) ||
              (taskView && (typeof taskId !== "string" || !/^bgt-[a-f0-9]{48}$/u.test(taskId)))
            ) {
              throw Object.assign(new Error("历史分页参数无效"), { code: "INVALID_PARAMS" });
            }
            // A background observer emits to this viewer under a display-only key.
            sessionKey = taskView ? `background-task:${sourceKey}:${taskId}` : sourceKey;
            if (
              typeof registry?.[taskView ? "getBackgroundTaskChatPage" : "getChatHistoryPage"] !==
              "function"
            ) {
              throw Object.assign(new Error("历史分页暂不可用"), { code: "BACKEND_NOT_READY" });
            }
            if (firstPage) {
              if (
                !historyWatchGenerations.has(sessionKey) &&
                historyWatchGenerations.size >= MAX_CLIENT_HISTORY_WATCHES
              ) {
                throw Object.assign(new Error("活动会话恢复请求过多，请稍后重试"), {
                  code: "BACKEND_BUSY",
                });
              }
              watchGeneration = ++historyWatchSequence;
              historyWatchGenerations.set(sessionKey, watchGeneration);
            }
            const options = { cursor: frame.params.cursor, limit: frame.params.limit };
            const { payload, observer } = taskView
              ? await registry.getBackgroundTaskChatPage(sourceKey, taskId, options)
              : await registry.getChatHistoryPage(sourceKey, options);
            if (clientWatchersClosed) return;
            sendToClient(JSON.stringify({ type: "res", id: frame.id, ok: true, payload }));
            if (firstPage && historyWatchGenerations.get(sessionKey) === watchGeneration) {
              const prompts =
                typeof observer?.getPendingChatPrompts === "function"
                  ? observer.getPendingChatPrompts(sessionKey)
                  : [livePromptsBySession.get(sessionKey)].filter(Boolean);
              for (const livePrompt of prompts)
                sendToClient(
                  JSON.stringify({
                    type: "event",
                    event: "chat",
                    payload: {
                      runId: livePrompt.runId,
                      sessionKey,
                      state: "prompt",
                      prompt: livePrompt.prompt,
                    },
                  }),
                );
              if (typeof observer?.watchSession === "function")
                queueSessionWatcher(observer, sessionKey, watchGeneration, payload);
              else if (historyWatchGenerations.get(sessionKey) === watchGeneration)
                historyWatchGenerations.delete(sessionKey);
            }
          } catch (error) {
            if (firstPage && historyWatchGenerations.get(sessionKey) === watchGeneration)
              historyWatchGenerations.delete(sessionKey);
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: {
                  code: SAFE_BACKEND_ERROR_CODE.test(error?.code || "")
                    ? error.code
                    : "BACKEND_ERROR",
                  message: error?.message || "历史加载失败，请重试",
                },
              }),
            );
          }
          return;
        }
        // Foreign RPCs are answered locally, bypassing the gateway's auth. Refuse
        // them until `connect` has succeeded, else anyone able to open this socket
        // could drive a Hermes agent (tools included) with no credentials at all.
        if (frame.method === "chat.ui.capabilities") {
          if (!authed) {
            denyUnauthed(frame.id);
            return;
          }
          if (
            !isPlainRecord(frame.params) ||
            Object.keys(frame.params).length !== 1 ||
            frame.params.nativeUiArtifactsV1 !== true
          ) {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: { code: "INVALID_PARAMS", message: "显示能力参数无效" },
              }),
            );
            return;
          }
          nativeUiClients.add(client);
          sendToClient(
            JSON.stringify({
              type: "res",
              id: frame.id,
              ok: true,
              payload: { nativeUiArtifactsV1: true },
            }),
          );
          return;
        }
        if (!authed && FOREIGN_ROUTED_METHODS.has(frame.method)) {
          // Use static namespace ownership, not live readiness: during startup
          // ownsAgentId() is intentionally false, but an unauthenticated caller
          // must not learn or drive that backend through a weaker path.
          if (targetAgentIdsOf(frame).some((agentId) => claims(agentId))) {
            denyUnauthed(frame.id);
            return; // never forward a foreign frame upstream
          }
        }
        if (frame.params && Object.hasOwn(frame.params, "pluginSelection")) {
          if (!authed) {
            denyUnauthed(frame.id);
            return;
          }
          sendToClient(
            JSON.stringify({
              type: "res",
              id: frame.id,
              ok: false,
              error: {
                code: "PLUGIN_PLATFORM_RETIRED",
                message: "旧插件选择已停用，请重新选择连接器账号后发送",
              },
            }),
          );
          return;
        }
        if (
          frame.params &&
          ["connectorSelection", "capabilitySelection", "selection_dispatch"].some((key) =>
            Object.hasOwn(frame.params, key),
          )
        ) {
          if (!authed) {
            denyUnauthed(frame.id);
            return;
          }
          sendToClient(
            JSON.stringify({
              type: "res",
              id: frame.id,
              ok: false,
              error: {
                code: "OPEN_CONNECTOR_RETIRED",
                message: "旧连接器账号选择已退役，原执行结果仍须核对；不能自动重新发送",
                receiptUncertain: true,
              },
            }),
          );
          return;
        }
        if (frame.method === "chat.send" && !authed) {
          denyUnauthed(frame.id);
          return;
        }
        if (
          frame.method === "chat.send" &&
          require("./chat-privacy.json").enabled &&
          registry?.chatSecretRequest
        ) {
          try {
            const prepared = await registry.chatSecretRequest("prepare", {
              sessionKey: frame.params?.sessionKey,
              operationId: frame.params?.idempotencyKey ?? frame.params?.runId,
              text: String(frame.params?.message ?? ""),
            });
            frame.params = { ...frame.params, message: prepared.text };
            raw = JSON.stringify(frame);
          } catch (error) {
            const messages = require("./chat-secret-contract").SECRET_MESSAGES;
            const code = Object.hasOwn(messages, error?.code)
              ? error.code
              : "SECRET_PROCESSING_UNAVAILABLE";
            const systemIssue = storageIssueCode(error);
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: {
                  code,
                  message: messages[code],
                  admissionAccepted: false,
                  ...(systemIssue ? { systemIssue } : {}),
                },
              }),
            );
            return;
          }
        }
        if (
          registry?.hasExternalInspirationSessionBridge?.() === true &&
          (await interceptExternalInspirationChat(frame))
        )
          return;
        if (authed && frame.method === "chat.send" && registry?.stageUserCognitionTurn) {
          try {
            await registry.stageUserCognitionTurn(frame.params);
          } catch {
            /* Optional memory is unavailable. Never replay the chat. */
          }
        }
        if (frame.method === "connect") {
          connectReqIds.add(frame.id);
        } else if (
          frame.method === "agents.list" ||
          frame.method === "models.list" ||
          frame.method === "sessions.list"
        ) {
          listRequestTracker.track(frame);
        } else if (
          frame.method === "sessions.messages.subscribe" ||
          frame.method === "sessions.messages.unsubscribe"
        ) {
          // Foreign backends already use watchChat via chat.history. Do not send
          // their keys to the upstream gateway's session subscription service.
          const key = frame.params?.key;
          if (claims(agentIdFromSessionKey(key))) {
            if (!authed) {
              denyUnauthed(frame.id);
              return;
            }
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: true,
                payload: { subscribed: false, key },
              }),
            );
            return;
          }
        } else if (frame.method === "chat.operation.reconcile") {
          if (!authed) {
            denyUnauthed(frame.id);
            return;
          }
          const sessionKey = frame.params?.sessionKey;
          try {
            const backend = registry?.route(agentIdFromSessionKey(sessionKey));
            if (typeof backend?.reconcileChatOperation !== "function") {
              throw Object.assign(new Error("Native recovery unavailable"), {
                code: "BACKEND_NOT_READY",
              });
            }
            const payload = await backend.reconcileChatOperation(
              sessionKey,
              frame.params?.idempotencyKey,
              frame.params?.createdAt,
            );
            sendToClient(JSON.stringify({ type: "res", id: frame.id, ok: true, payload }));
          } catch {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: { code: "BACKEND_NOT_READY", message: "暂时无法恢复原发送，请稍后核对" },
              }),
            );
          }
          return;
        } else if (frame.method === "chat.operation.get") {
          const sessionKey = frame.params?.sessionKey;
          const agentId = agentIdFromSessionKey(sessionKey);
          const operationBackend = chatOperationOwner(agentId);
          if (
            frame.params?.operationKind === "chat" &&
            (operationBackend?.id === "openclaw" ||
              (!operationBackend && agentId && !claims(agentId)))
          ) {
            if (!authed) {
              denyUnauthed(frame.id);
              return;
            }
            const socket = upstream;
            try {
              const payload = await require("./openclaw-chat-operation").getOpenClawChatOperation(
                sessionKey,
                frame.params?.idempotencyKey,
                { requestHost: (method, params) => requestHostControl(method, params, socket) },
              );
              if (upstream !== socket || !currentUpstream())
                throw new Error("original observation connection changed");
              sendToClient(JSON.stringify({ type: "res", id: frame.id, ok: true, payload }));
            } catch {
              sendToClient(
                JSON.stringify({
                  type: "res",
                  id: frame.id,
                  ok: false,
                  error: {
                    code: "UPSTREAM_NEEDS_VERIFICATION",
                    message: "暂时无法核验原消息，请稍后查询，不能自动重发",
                  },
                }),
              );
            }
            return;
          }
          if (operationBackend?.id === "openclaw") {
            if (!authed) {
              denyUnauthed(frame.id);
              return;
            }
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: {
                  code: "OPEN_CONNECTOR_RETIRED",
                  message: "旧账号选择回执已退役；原结果仍待核实，不能自动重发",
                },
              }),
            );
            return;
          }
          if (owns(agentId)) {
            const backend = registry?.route(agentId);
            Promise.resolve()
              .then(() => {
                if (typeof backend?.getChatOperation !== "function") {
                  throw Object.assign(new Error("Chat operation lookup unavailable"), {
                    code: "BACKEND_NOT_READY",
                  });
                }
                return backend.getChatOperation(sessionKey, frame.params?.idempotencyKey);
              })
              .then((payload) =>
                sendToClient(JSON.stringify({ type: "res", id: frame.id, ok: true, payload })),
              )
              .catch((error) =>
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: {
                      code:
                        typeof error?.code === "string" && SAFE_BACKEND_ERROR_CODE.test(error.code)
                          ? error.code
                          : "BACKEND_ERROR",
                      message: "无法核验原发送，请稍后重试",
                    },
                  }),
                ),
              );
            return;
          }
        } else if (frame.method === "chat.history") {
          const sessionKey = frame.params?.sessionKey;
          const agentId = agentIdFromSessionKey(sessionKey);
          const backend = owns(agentId) ? registry?.route(agentId) : null;
          if (backend?.getHistory) {
            const previewOnly =
              frame.params?.previewOnly === true ||
              (Number.isSafeInteger(frame.params?.maxChars) &&
                frame.params.maxChars > 0 &&
                frame.params.maxChars <= 1024);
            let watchGeneration = null;
            if (!previewOnly) {
              if (
                !historyWatchGenerations.has(sessionKey) &&
                historyWatchGenerations.size >= MAX_CLIENT_HISTORY_WATCHES
              ) {
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: { code: "BACKEND_BUSY", message: "活动会话恢复请求过多，请稍后重试" },
                  }),
                );
                return;
              }
              watchGeneration = ++historyWatchSequence;
              historyWatchGenerations.set(sessionKey, watchGeneration);
            }
            const historyOptions = {
              cursor: frame.params?.cursor,
              limit: frame.params?.limit,
              ...(Number.isSafeInteger(frame.params?.maxChars) && frame.params.maxChars > 0
                ? { maxChars: frame.params.maxChars }
                : {}),
            };
            // getHistory is async — historical sessions hit the backend
            // for messages on first access. Don't forward upstream either way.
            Promise.resolve()
              .then(() => backend.getHistory(sessionKey, historyOptions))
              .then((payload) => {
                sendToClient(JSON.stringify({ type: "res", id: frame.id, ok: true, payload }));
                if (previewOnly) return;
                // An authoritative in-process queue can contain several pending
                // Hermes requests. The connection-local cache holds only one.
                const prompts =
                  typeof backend.getPendingChatPrompts === "function"
                    ? backend.getPendingChatPrompts(sessionKey)
                    : [livePromptsBySession.get(sessionKey)].filter(Boolean);
                for (const livePrompt of prompts) {
                  sendToClient(
                    JSON.stringify({
                      type: "event",
                      event: "chat",
                      payload: {
                        runId: livePrompt.runId,
                        sessionKey,
                        state: "prompt",
                        prompt: livePrompt.prompt,
                      },
                    }),
                  );
                }
                // The successful history frame is queued first. Observer
                // discovery/stream errors are isolated to later chat events.
                if (typeof backend.watchSession === "function") {
                  queueSessionWatcher(backend, sessionKey, watchGeneration, payload);
                } else if (historyWatchGenerations.get(sessionKey) === watchGeneration) {
                  historyWatchGenerations.delete(sessionKey);
                }
              })
              .catch((err) => {
                if (!previewOnly && historyWatchGenerations.get(sessionKey) === watchGeneration) {
                  historyWatchGenerations.delete(sessionKey);
                }
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: { code: "BACKEND_ERROR", message: err?.message || String(err) },
                  }),
                );
              });
            return;
          }
        } else if (frame.method === "chat.send") {
          const sessionKey = frame.params?.sessionKey;
          const agentId = agentIdFromSessionKey(sessionKey);
          if (owns(agentId)) {
            const backend = registry?.route(agentId);
            const message = String(frame.params?.message ?? "");
            // Image attachments ride chat.send verbatim (base64 wire shape);
            // the backend converts/refuses — never silently dropped here.
            const attachments = Array.isArray(frame.params?.attachments)
              ? frame.params.attachments
              : undefined;
            // requestChatSend passes the client-generated UUID as
            // `idempotencyKey` (controllers/chat.ts:429), not `runId`. We need
            // it to echo on emitted `chat` events so the UI matches them to
            // its active chatRunId.
            const idempotencyKey = frame.params?.idempotencyKey ?? frame.params?.runId;
            const inputProvenance = normalizeFederationInputProvenance(
              frame.params?.systemInputProvenance,
            );
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: true,
                payload: { status: "started" },
              }),
            );
            if (backend?.sendMessage) {
              const promptOwner = {};
              // Only a new chat.send can opt into the local observer. History
              // watchers, deltas and other clients' replay frames never do.
              let observer;
              try {
                observer = observeChatSend?.(backend.id, sessionKey, idempotencyKey);
              } catch {}
              const onProgress =
                observer &&
                ((event) => {
                  try {
                    observer?.progress(event);
                  } catch {
                    /* Speech cannot interrupt Chat delivery. */
                  }
                });
              const onFinal =
                observer &&
                ((answer) => {
                  const complete = observer;
                  observer = undefined;
                  try {
                    complete?.finish(answer);
                  } catch {
                    /* An observer cannot fail the chat. */
                  }
                });
              const hooks = createChatHooks({
                sessionKey,
                runId: idempotencyKey,
                broadcastFinal: true,
                promptOwner,
                onProgress,
                onFinal,
              });
              startSendObserver(
                backend,
                sessionKey,
                message,
                idempotencyKey,
                hooks,
                promptOwner,
                attachments,
                inputProvenance,
                frame.params?.expectedModel,
                onFinal,
              );
            }
            return; // do NOT forward
          }
        } else if (
          frame.method === "chat.steer" ||
          frame.method === "chat.abort" ||
          frame.method === "chat.respond" ||
          frame.method === "sessions.patch" ||
          frame.method === "sessions.delete" ||
          frame.method === "sessions.compact"
        ) {
          // Session ops on a foreign (e.g. Hermes) session must NOT reach the
          // OpenClaw gateway — it doesn't own these keys, so forwarding either
          // errors confusingly or pollutes its session store. Route to the
          // owning backend (rename/delete/abort are real Hermes APIs now);
          // anything the backend can't do comes back as a clean error frame.
          const key = frame.params?.sessionKey ?? frame.params?.key;
          const agentId = agentIdFromSessionKey(key);
          const owner = owns(agentId) ? registry?.route(agentId) : null;
          if (frame.method === "chat.steer" && frame.params?.expectedRunId !== undefined) {
            const expected = frame.params.expectedRunId;
            if (
              typeof expected !== "string" ||
              !expected.length ||
              expected.length > 128 ||
              owner?.getBackendDescriptor?.()?.surfaces?.agentHarness !== true
            ) {
              sendToClient(
                JSON.stringify({
                  type: "res",
                  id: frame.id,
                  ok: false,
                  error: {
                    code: "WORK_RUN_CONTROL_MISMATCH",
                    message: "无法确认这次插话对应的回合",
                  },
                }),
              );
              return;
            }
          }
          let durableChatStop = false;
          if (frame.method === "chat.abort") {
            try {
              durableChatStop = owner?.getBackendDescriptor?.()?.surfaces?.durableChatStop === true;
            } catch {
              /* Adapters without a descriptor retain their existing stop contract. */
            }
          }
          if (
            frame.method === "chat.abort" &&
            (Object.hasOwn(frame.params || {}, "idempotencyKey") ||
              Object.hasOwn(frame.params || {}, "observeOnly") ||
              Object.hasOwn(frame.params || {}, "expectedBackendId")) &&
            (!durableChatStop ||
              (Object.hasOwn(frame.params, "expectedBackendId") &&
                frame.params.expectedBackendId !== owner?.id) ||
              (Object.hasOwn(frame.params, "observeOnly") && frame.params.observeOnly !== true))
          ) {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: { code: "WORK_RUN_CONTROL_MISMATCH", message: "原停止请求不属于当前后端" },
              }),
            );
            return;
          }
          if (frame.method === "chat.steer" && !owns(agentId) && !claims(agentId)) {
            const owner = registry?.getBackend?.("openclaw");
            if (
              !authed ||
              !currentUpstream() ||
              upstreamDown ||
              !upstreamReady ||
              owner?.getChatCapabilities?.(agentId)?.steer !== true
            ) {
              sendToClient(
                JSON.stringify({
                  type: "res",
                  id: frame.id,
                  ok: false,
                  error: {
                    code: "STEERING_UNAVAILABLE",
                    message: "OpenClaw 当前连接不支持引导消息",
                  },
                }),
              );
              return;
            }
            let message = String(frame.params?.message ?? "").trim();
            if (!message || steeringRuns.size >= 128) {
              sendToClient(
                JSON.stringify({
                  type: "res",
                  id: frame.id,
                  ok: false,
                  error: { code: "INVALID_PARAMS", message: "引导消息无效或仍有未确认的引导请求" },
                }),
              );
              return;
            }
            const operationId = randomUUID();
            if (require("./chat-privacy.json").enabled && registry?.chatSecretRequest) {
              try {
                message = (
                  await registry.chatSecretRequest("prepare", {
                    sessionKey: key,
                    operationId,
                    text: message,
                  })
                ).text;
              } catch (error) {
                const code = Object.hasOwn(
                  require("./chat-secret-contract").SECRET_MESSAGES,
                  error?.code || "",
                )
                  ? error.code
                  : "SECRET_PROCESSING_UNAVAILABLE";
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: {
                      code,
                      message: require("./chat-secret-contract").SECRET_MESSAGES[code],
                      admissionAccepted: false,
                    },
                  }),
                );
                return;
              }
              if (!currentUpstream() || upstreamDown || !upstreamReady) {
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: {
                      code: "STEERING_UNAVAILABLE",
                      message: "连接已变化，引导消息尚未发送",
                      admissionAccepted: false,
                    },
                  }),
                );
                return;
              }
            }
            steeringRequests.set(frame.id, operationId);
            steeringRuns.set(operationId, key);
            const translated = {
              ...frame,
              method: "chat.send",
              params: {
                sessionKey: key,
                message,
                idempotencyKey: operationId,
                queueMode: "steer",
              },
            };
            if (!sendToUpstream(JSON.stringify(translated))) {
              steeringRequests.delete(frame.id);
              steeringRuns.delete(operationId);
            }
            return;
          }
          if (owner) {
            const backend = owner;
            const run = async () => {
              if (frame.method === "chat.steer") {
                if (!backend?.steerChat) throw new Error("该后端不支持追加当前回合");
                return (
                  (await backend.steerChat(
                    key,
                    String(frame.params?.message ?? ""),
                    frame.params?.expectedRunId,
                  )) ?? {}
                );
              }
              if (frame.method === "chat.abort") {
                if (durableChatStop) {
                  return (
                    (await backend.abortChat(key, frame.params?.runId, {
                      idempotencyKey: frame.params?.idempotencyKey,
                      observeOnly: frame.params?.observeOnly === true,
                    })) ?? {}
                  );
                }
                await backend?.abortChat?.(key, frame.params?.runId);
                return {};
              }
              if (frame.method === "chat.respond") {
                // Answer a blocking agent prompt (approval/clarify/sudo/secret)
                // surfaced by the `chat` state:"prompt" event.
                if (!backend?.respondChatPrompt) throw new Error("该后端不支持回应 agent 请求");
                const hasAnswers = Object.prototype.hasOwnProperty.call(
                  frame.params || {},
                  "answers",
                );
                if (hasAnswers && !isPlainRecord(frame.params.answers)) {
                  throw new Error("answers 必须是普通对象");
                }
                const result =
                  (await backend.respondChatPrompt(key, {
                    kind: frame.params?.kind,
                    requestId: frame.params?.requestId,
                    choice: frame.params?.choice,
                    all: frame.params?.all,
                    value: frame.params?.value,
                    action: frame.params?.action,
                    ...(hasAnswers ? { answers: frame.params.answers } : {}),
                  })) ?? {};
                const livePrompt = livePromptsBySession.get(key);
                if (
                  !frame.params?.requestId ||
                  livePrompt?.prompt?.requestId === frame.params.requestId
                ) {
                  livePromptsBySession.delete(key);
                }
                return result;
              }
              if (frame.method === "sessions.delete") {
                if (!backend?.deleteSession) throw new Error("该后端不支持删除会话");
                await backend.deleteSession(key);
                return {};
              }
              if (frame.method === "sessions.compact") {
                // /compact on a foreign session → the backend's own compressor
                // (Hermes session.compress). Echo the gateway's {result:{…}}
                // envelope; tokenLine/headline are display hints.
                if (!backend?.compactSession) throw new Error("该后端不支持压缩会话");
                const r = await backend.compactSession(key);
                return { result: { headline: r?.headline, tokenLine: r?.tokenLine } };
              }
              // sessions.patch on a foreign session: {label} → rename,
              // {model} → switch model, {thinkingLevel} → reasoning effort,
              // {fastMode} → fast toggle, {permissionMode} → next-turn permission mode.
              // Anything else → refuse.
              const patchKeys = Object.keys(frame.params || {}).filter((k) => k !== "key");
              if (patchKeys.length === 1 && patchKeys[0] === "label") {
                if (!backend?.renameSession) throw new Error("该后端不支持重命名会话");
                await backend.renameSession(key, frame.params.label);
                return {};
              }
              if (patchKeys.length === 1 && patchKeys[0] === "thinkingLevel") {
                if (!backend?.setSessionThinking) throw new Error("该后端不支持设置思考档");
                const r = await backend.setSessionThinking(key, {
                  level: frame.params.thinkingLevel,
                });
                return { entry: { thinkingLevel: r?.level }, scope: r?.scope };
              }
              if (patchKeys.length === 1 && patchKeys[0] === "fastMode") {
                if (!backend?.setSessionFast) throw new Error("该后端不支持快速模式");
                const r = await backend.setSessionFast(key, {
                  fast: frame.params.fastMode === true,
                });
                return { entry: {}, scope: r?.scope };
              }
              if (patchKeys.length === 1 && patchKeys[0] === "permissionMode") {
                if (!backend?.setSessionPermission) throw new Error("该后端不支持设置权限模式");
                const r = await backend.setSessionPermission(key, {
                  mode: frame.params.permissionMode,
                });
                return { entry: { permissionMode: r?.mode }, scope: r?.scope };
              }
              const modelPatchKeys = new Set(["model", "modelProvider", "acpProviderRef"]);
              if (patchKeys.includes("model") && patchKeys.every((k) => modelPatchKeys.has(k))) {
                // Model switching used to be sent as a `/model …` chat message
                // for Hermes, which needs a live session — so an agent whose
                // model config was broken could never be fixed from the UI (its
                // sends died before the command landed). It is a session
                // property like any other now, and rides the same patch the
                // gateway's own sessions use.
                if (!backend?.setSessionModel) throw new Error("该后端不支持切换会话模型");
                // `model` is always the raw id. Never infer provider from `/`:
                // valid model ids use that character too, and an absent provider
                // deliberately means "inherit the session/profile provider".
                const model = String(frame.params.model ?? "").trim();
                const provider = String(frame.params.modelProvider ?? "").trim();
                const acpProviderRef = String(frame.params.acpProviderRef ?? "").trim();
                const res = await backend.setSessionModel(key, {
                  model,
                  provider,
                  ...(acpProviderRef ? { acpProviderRef } : {}),
                });
                // Echo the gateway's patch shape so the chat UI's shared
                // response handler needs no per-backend branch.
                return {
                  resolved: { model: res?.model ?? model, modelProvider: provider || undefined },
                  entry: {},
                  scope: res?.scope,
                  warning: res?.warning,
                };
              }
              throw new Error(`该后端的会话不支持设置 ${patchKeys.join("/") || "(空)"}`);
            };
            run()
              .then((payload) =>
                sendToClient(JSON.stringify({ type: "res", id: frame.id, ok: true, payload })),
              )
              .catch((err) =>
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: { code: "BACKEND_ERROR", message: err?.message || String(err) },
                  }),
                ),
              );
            return; // do NOT forward
          }
        } else if (frame.method === "sessions.create") {
          // UI's "+ New chat" sends sessions.create with {agentId, parentSessionKey,...}.
          // For Hermes agents, upstream OpenClaw rejects with "unknown parent
          // session" since it doesn't know hermes-* sessions. Mint locally.
          const explicitAgentId = frame.params?.agentId;
          const parentAgentId = agentIdFromSessionKey(frame.params?.parentSessionKey);
          if (
            typeof explicitAgentId === "string" &&
            parentAgentId &&
            explicitAgentId !== parentAgentId &&
            (claims(explicitAgentId) || claims(parentAgentId))
          ) {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: {
                  code: "BACKEND_ROUTE_CONFLICT",
                  message: "agentId 与 parentSessionKey 属于不同后端",
                },
              }),
            );
            return;
          }
          const targetAgentId =
            typeof explicitAgentId === "string"
              ? owns(explicitAgentId)
                ? explicitAgentId
                : null
              : owns(parentAgentId)
                ? parentAgentId
                : null;
          const createBackend = targetAgentId ? registry?.route(targetAgentId) : null;
          if (createBackend?.createSession) {
            // Shoggoth creates a durable Service session asynchronously; Hermes
            // may persist through another transport. Normalize both contracts
            // and forward backend-neutral model hints before publishing the key.
            Promise.resolve()
              .then(() =>
                createBackend.createSession(targetAgentId, {
                  model: frame.params?.model,
                  provider: frame.params?.modelProvider,
                  acpProviderRef: frame.params?.acpProviderRef,
                  workspace: frame.params?.workspace,
                  parentSessionKey: frame.params?.parentSessionKey,
                }),
              )
              .then((newKey) => {
                if (typeof newKey !== "string" || !newKey) {
                  throw new Error("后端未返回有效的新会话 key");
                }
                // Native create publishes its durable child row before returning.
                // Its mode may differ from the parent's derived display default.
                const permissionMode = createBackend
                  .getSessionRows?.()
                  ?.find((row) => row.key === newKey)?.permissionMode;
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: true,
                    payload: {
                      key: newKey,
                      ...(typeof permissionMode === "string" && permissionMode
                        ? { permissionMode }
                        : {}),
                    },
                  }),
                );
              })
              .catch((err) =>
                sendToClient(
                  JSON.stringify({
                    type: "res",
                    id: frame.id,
                    ok: false,
                    error: { code: "BACKEND_ERROR", message: err?.message || String(err) },
                  }),
                ),
              );
            return; // do NOT forward
          }
        }

        // Last gate before the wire: every RPC in a statically foreign namespace
        // stays local even while its backend is starting. Writes would otherwise
        // mint OpenClaw orphan stores; reads/respond/compact would still cross a
        // backend boundary and expose a misleading upstream result.
        if (FOREIGN_ROUTED_METHODS.has(frame.method)) {
          const targetId = targetAgentIdsOf(frame).find((agentId) => claims(agentId));
          if (targetId) {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: {
                  code: "BACKEND_NOT_READY",
                  message: `目标后端尚未就绪，已拦下对「${targetId}」的操作（稍后重试）`,
                },
              }),
            );
            return;
          }
        }

        // Compatibility guard for dynamic-only foreign ids whose backend does
        // not expose a static claimsAgentId namespace.
        if (SESSION_WRITE_METHODS.has(frame.method)) {
          const targetId = targetAgentIdsOf(frame).find(
            (agentId) => foreignAgentIds.has(agentId) && !upstreamAgentIds.has(agentId),
          );
          // 非命名空间归属的兜底（保留旧语义）：gateway roster 还没追上的新建
          // upstream agent 可转发，upstream 认领了同名则让步，归属可无重启迁移。
          if (targetId) {
            sendToClient(
              JSON.stringify({
                type: "res",
                id: frame.id,
                ok: false,
                error: {
                  code: "UNKNOWN_AGENT",
                  message: `网关不认识 agent「${targetId}」，已拦下该操作（对应后端当前不可用）`,
                },
              }),
            );
            return; // do NOT forward
          }
        }
      }
      const defaultPermissionMode =
        frame?.method === "sessions.create"
          ? registry
              ?.getBackend?.("openclaw")
              ?.getChatCapabilities?.(
                frame.params?.agentId || agentIdFromSessionKey(frame.params?.parentSessionKey),
              )?.permissions?.defaultMode
          : undefined;
      sendToUpstream(adaptModelHintsForOpenClaw(frame, raw, defaultPermissionMode));
    });

    // gateway -> UI (rewrite agents.list + sessions.list responses; rest verbatim).
    // Bound per-socket inside connectUpstream so a rebuilt upstream keeps the
    // same injection behavior.
    function handleUpstreamMessage(raw) {
      const frame = safeParse(raw);
      const originalRequest = frame?.type === "res" ? sentUpstreamRequests.get(frame.id) : null;
      if (frame?.type === "res") sentUpstreamRequests.delete(frame.id);
      // The renderer may already have timed out its RPC promise. Publish a
      // correlated observation as well, so a late ACK can resume verification.
      if (
        originalRequest?.method === "chat.send" &&
        originalRequest.sessionKey &&
        originalRequest.runId &&
        !steeringRequests.has(frame.id) &&
        frame.ok &&
        frame.payload?.runId === originalRequest.runId &&
        ["started", "accepted", "queued"].includes(frame.payload.status)
      ) {
        sendToClient(raw);
        sendToClient(
          JSON.stringify({
            type: "event",
            event: "chat.operation.accepted",
            payload: {
              sessionKey: originalRequest.sessionKey,
              runId: originalRequest.runId,
            },
          }),
        );
        return;
      }
      if (frame?.type === "res" && steeringRequests.has(frame.id)) {
        const operationId = steeringRequests.get(frame.id);
        steeringRequests.delete(frame.id);
        if (!frame.ok) steeringRuns.delete(operationId);
        sendToClient(JSON.stringify(frame));
        return;
      }
      if (
        frame?.type === "event" &&
        frame.event === "chat" &&
        steeringRuns.get(frame.payload?.runId) === frame.payload?.sessionKey &&
        ["final", "error", "aborted"].includes(frame.payload?.state)
      ) {
        steeringRuns.delete(frame.payload.runId);
        // OpenClaw sends an empty final for the admitted steering request while
        // the original run keeps streaming. A real follow-up answer still flows.
        if (
          frame.payload.state === "final" &&
          (!frame.payload.message ||
            (Array.isArray(frame.payload.message.content) &&
              frame.payload.message.content.length === 0))
        )
          return;
      }
      if (frame?.type === "res" && hostControlRequests.has(frame.id)) {
        const control = hostControlRequests.get(frame.id);
        hostControlRequests.delete(frame.id);
        clearTimeout(control.timer);
        if (control.socket !== upstream || !frame.ok) {
          control.reject(
            Object.assign(new Error("后台查询未获得明确结果"), {
              code: "UPSTREAM_NEEDS_VERIFICATION",
            }),
          );
        } else control.resolve(frame.payload);
        return;
      }
      let replayPromptsAfterSend = false;
      if (frame && frame.type === "res" && connectReqIds.has(frame.id)) {
        // The gateway accepted the handshake → foreign RPCs may be served locally.
        // A live gateway can still reject the initial auth (notably a fresh
        // OpenClaw token-mode install with only an ephemeral runtime token).
        // Never relay that failure to ChatBroker: it would close the one browser
        // socket and hide every healthy native backend. Drop only this upstream,
        // synthesize a fresh local challenge, and keep the client in degraded mode.
        connectReqIds.delete(frame.id);
        clearReconnectHandshakeDeadline();
        if (frame.ok) {
          authed = true;
          authenticatedClients.add(client);
          replayPromptsAfterSend = true;
        } else {
          const rejectedUpstream = upstream;
          upstream = null;
          upstreamReady = false;
          enterDegraded();
          scheduleUpstreamRetry();
          try {
            rejectedUpstream?.close();
          } catch {
            /* already closed */
          }
          return;
        }
      }
      if (frame && frame.type === "res" && listRequestTracker.takeAgents(frame.id)) {
        rememberUpstreamAgents(frame);
        // claims 过滤：上游返回的 hermes-* agent（孤儿泄漏）从 roster 里滤掉，
        // 只保留 Hermes 就绪后注入的那份。
        sendToClient(JSON.stringify(injectAgents(frame)));
        return;
      }
      const modelsMeta =
        frame?.type === "res" ? listRequestTracker.takeModels(frame.id) : { tracked: false };
      if (frame && frame.type === "res" && modelsMeta.tracked) {
        let choices = [];
        if (!modelsMeta.agentId) choices = registry?.aggregateModels() ?? [];
        else {
          const backend = registry?.route(modelsMeta.agentId);
          if (backend?.getModelChoices) {
            try {
              choices = backend.getModelChoices() ?? [];
            } catch {
              choices = [];
            }
          }
        }
        sendToClient(JSON.stringify(injectIntoModelsList(frame, choices)));
        return;
      }
      const sessionsMeta =
        frame?.type === "res" ? listRequestTracker.takeSessions(frame.id) : { tracked: false };
      if (frame && frame.type === "res" && sessionsMeta.tracked) {
        // Conditional injection:
        //   - no agentId: global list → inject all foreign rows.
        //   - agentId belongs to a foreign backend: inject only THAT backend's rows.
        //   - agentId is an OpenClaw agent: inject nothing — don't pollute the
        //     scoped response (the UI hard-replaces sessionsResult with it).
        let snapshot = { rows: [], incompleteBackends: [] };
        if (!sessionsMeta.agentId) {
          snapshot = readRegistrySessionSnapshot(registry);
        } else if (registry?.route(sessionsMeta.agentId)) {
          snapshot = readRegistrySessionSnapshot(registry, { agentId: sessionsMeta.agentId });
        }
        // claims 过滤：上游返回的 agent:hermes-*:… 孤儿 session 从列表里滤掉，
        // 免得 hermes-default 行在 Hermes 就绪前提前进 roster、缓存降级能力。
        const marked = markIncompleteListBackends(frame, snapshot.incompleteBackends);
        sendToClient(JSON.stringify(injectIntoSessionsList(marked, snapshot.rows, claims)));
        return;
      }
      if (frame && frame.type === "event" && frame.event === "session.message") {
        const sk = frame.payload?.sessionKey;
        if (typeof sk === "string" && sk) {
          const now = Date.now();
          const lastAt = lastSessionMessageAt.get(sk) ?? 0;
          const waited = now - lastAt;
          const held = pendingSessionMessage.get(sk);
          if (held?.timer) clearTimeout(held.timer);
          if (waited < SESSION_MESSAGE_COALESCE_MS) {
            // Inside the window: hold the LATEST frame and flush it when the
            // window closes. Dropping it would strand the UI on stale history —
            // nothing else re-triggers a reload once the burst ends.
            const heldBinding = upstreamBinding;
            const timer = setTimeout(() => {
              const queued = pendingSessionMessage.get(sk);
              pendingSessionMessage.delete(sk);
              if (heldBinding !== upstreamBinding || !currentUpstream()) return;
              if (!queued) return;
              lastSessionMessageAt.set(sk, Date.now());
              sendToClient(queued.raw);
            }, SESSION_MESSAGE_COALESCE_MS - waited);
            if (typeof timer.unref === "function") timer.unref();
            pendingSessionMessage.set(sk, { raw, timer });
            return;
          }
          // Leading edge: emit now and supersede anything queued.
          pendingSessionMessage.delete(sk);
          lastSessionMessageAt.set(sk, now);
        }
      }
      const preview =
        frame?.type === "event" &&
        ((frame.event === "chat" && ["delta", "thinking"].includes(frame.payload?.state)) ||
          (frame.event === "session.tool" && frame.payload?.data?.phase === "update"));
      sendToClient(raw, preview ? frame.payload.sessionKey : null);
      if (replayPromptsAfterSend) replayFederationPrompts();
    }

    const releaseConnection = (forceUpstream = false) => {
      if (cleaned) {
        if (forceUpstream) {
          try {
            upstream?.terminate();
          } catch {
            /* already closed */
          }
        }
        return;
      }
      cleaned = true;
      clients.delete(client);
      stopClientWatchers();
      for (const control of hostControlRequests.values()) {
        clearTimeout(control.timer);
        control.reject(
          Object.assign(new Error("后台查询连接已关闭"), { code: "UPSTREAM_NEEDS_VERIFICATION" }),
        );
      }
      hostControlRequests.clear();
      steeringRequests.clear();
      steeringRuns.clear();
      sentUpstreamRequests.clear();
      backlog.length = 0;
      connectionRetirements.delete(retireUpstream);
      connectionShutdowns.delete(shutdownConnection);
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      clearReconnectHandshakeDeadline();
      listRequestTracker.clear();
      connectReqIds.clear();
      for (const held of pendingSessionMessage.values()) clearTimeout(held.timer);
      pendingSessionMessage.clear();
      lastSessionMessageAt.clear();
      try {
        if (forceUpstream) upstream?.terminate();
        else upstream?.close();
      } catch {
        /* already closing */
      }
    };
    const shutdownConnection = (force = false) => {
      releaseConnection(force);
      try {
        if (force) client.terminate();
        else client.close(1001, "server shutdown");
      } catch {
        /* already closing */
      }
    };
    connectionShutdowns.add(shutdownConnection);
    client.on("close", () => {
      // The downstream has already gone away, so there is no value in waiting
      // for an upstream close handshake.  A peer that ignores the close frame
      // would otherwise be removed from connectionShutdowns while still
      // holding its socket (and the process) open.
      releaseConnection(true);
    });
    client.on("error", () => {
      shutdownConnection(true);
    });
  });

  // Trusted App lifecycle only: no request envelope may select or resurrect an
  // upstream. New connections may be negotiated, but no prior request is replayed.
  const invalidateOpenClawUpstream = () => {
    if (closing) return;
    endpointGuard.invalidate();
    upstreamAgentIds.clear();
    for (const retire of [...connectionRetirements]) retire();
  };

  const close = () => {
    if (closePromise) return closePromise;
    closing = true;
    if (registry && typeof registry.off === "function") {
      registry.off("backend.ready", onBackendReady);
      registry.off("backend.sessionActivity", onBackendSessionActivity);
    }
    federationPrompts.clear();
    const activeShutdowns = [...connectionShutdowns];
    for (const shutdown of activeShutdowns) shutdown(false);
    closePromise = (async () => {
      await new Promise((resolveClose) => {
        const forceTimer = setTimeout(() => {
          for (const shutdown of activeShutdowns) shutdown(true);
        }, WS_CLOSE_GRACE_MS);
        wss.close(() => {
          clearTimeout(forceTimer);
          resolveClose();
        });
      });
      await new Promise((resolveClose) => {
        if (!server.listening) {
          resolveClose();
          return;
        }
        server.close(() => resolveClose());
      });
    })();
    return closePromise;
  };

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const actualPort = server.address().port;
      resolve({
        url: `ws://127.0.0.1:${actualPort}`,
        port: actualPort,
        invalidateOpenClawUpstream,
        close,
      });
    });
  });
}

module.exports = {
  startProxyGateway,
  isAllowedInboundOrigin,
  createClientFrameSender,
  OPENCLAW_START_RPC_METHODS,
  injectIntoAgentsList,
  injectIntoSessionsList,
  injectIntoModelsList,
  agentIdFromSessionKey,
  createProxyListRequestTracker,
};
