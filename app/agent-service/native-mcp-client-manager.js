"use strict";

const { spawn } = require("node:child_process");
const path = require("node:path");
const { Client, StreamableHTTPClientTransport, SSEClientTransport, UnsupportedProtocolVersionError,
  ProtocolError, ProtocolErrorCode, SdkError, SdkErrorCode, SdkHttpError } = require("@modelcontextprotocol/client");
const { endpointOf, boundedHttpResponse, validatedHeaders, validatedQueryCredentials } = require("./mcp-transport-utils");
const { createMcpRemoteArgumentRejection, isMcpRemoteArgumentRejection } = require("./mcp-argument-error");
const { serviceError, ensurePrivateDirectoryTree } = require("./security");
const { CONNECTOR_PUBLIC_MESSAGES } = require("../core/connector-errors");
const { officialSkillBridgeEnvironment, validateOfficialSkillBridgeCredentials } = require("./official-skill-mcp-launch");
const { OFFICIAL_SKILL_PUBLIC_MESSAGES } = require("../core/official-skill-connector-dto");
const { ticketmasterBridgeEnvironment, validateTicketmasterBridgeCredentials } = require("./ticketmaster-mcp-launch");
const { flightawareBridgeEnvironment, validateFlightawareBridgeCredentials } = require("./flightaware-mcp-launch");
const { GoogleWorkspaceCliClient, isGoogleWorkspaceCommand } = require("./google-workspace-cli");
const { isGeminiNotebookOAuth } = require("./gemini-notebook-oauth");
const PROTOCOL_VERSION = "2024-11-05";
// This revision is supported by the bundled SDK's explicit negotiation mode.
// Keep legacy servers on their existing handshake unless the peer rejects it.
const MODERN_PROTOCOL_VERSION = "2026-07-28";
const START_TIMEOUT_MS = 90_000;
const CALL_TIMEOUT_MS = 120_000;
// Bounded idle window aligned with CALL_TIMEOUT_MS; valid progress notifications
// renew this idle window up to MAX_CALL_TOTAL_TIMEOUT_MS.
const MCP_PROGRESS_IDLE_TIMEOUT_MS = CALL_TIMEOUT_MS;
const MAX_CALL_TOTAL_TIMEOUT_MS = 10 * 60_000;
const CONSECUTIVE_TIMEOUT_THRESHOLD = 3;
const MAX_STDOUT_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TOOLS = 256;
const OFFICIAL_SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const errorDisposition = new WeakMap();
function markError(error, disposition) {
  if (error && typeof error === "object") errorDisposition.set(error, disposition);
  return error;
}
function errorKind(error) {
  return error && typeof error === "object" ? errorDisposition.get(error) ?? null : null;
}
function isValidProgressParams(params) {
  if (!params || typeof params !== "object" || Array.isArray(params)) return false;
  const token = params.progressToken;
  if (typeof token !== "string" && typeof token !== "number") return false;
  if (typeof token === "number" && !Number.isFinite(token)) return false;
  if (typeof params.progress !== "number" || !Number.isFinite(params.progress)) return false;
  if (params.total !== undefined && (typeof params.total !== "number" || !Number.isFinite(params.total))) return false;
  return true;
}

function clientError(code, message) { return serviceError(code, message); }
function isInvalidParamsReply(message, requestId) {
  return (typeof requestId === "number" || typeof requestId === "string") && message?.id === requestId
    && message.jsonrpc === "2.0" && !Object.hasOwn(message, "method") && !Object.hasOwn(message, "result")
    && message.error?.code === ProtocolErrorCode.InvalidParams && typeof message.error.message === "string";
}
function safeEnvironment(source = process.env) {
  const result = {};
  for (const key of [
    "HOME", "LANG", "LC_ALL", "LC_CTYPE", "NO_PROXY", "PATH", "SSL_CERT_DIR",
    "SSL_CERT_FILE", "TMPDIR", "http_proxy", "https_proxy", "no_proxy",
    "HTTP_PROXY", "HTTPS_PROXY",
  ]) {
    if (typeof source[key] === "string" && !source[key].includes("\0")) result[key] = source[key];
  }
  return result;
}
function withChromeBrowserProfile(spec, paths) {
  const transport = spec.transport;
  if (transport?.kind !== "stdio-package" || transport.registryType !== "npm"
    || transport.identifier !== "chrome-devtools-mcp") return transport;
  const args = transport.packageArgs || [];
  // An explicit profile, connection, temporary mode or Chrome configuration
  // belongs to the user. Only supply the managed connector's default profile.
  if (args.some(arg => /^(?:--(?:isolated|user-data-dir|userDataDir|auto-connect|autoConnect|browser-url|browserUrl|ws-endpoint|wsEndpoint|config|channel|executable-path|executablePath|chrome-arg|chromeArg|ignore-default-chrome-arg|ignoreDefaultChromeArg)(?:=|$)|-[uew])/u.test(arg))) return transport;
  if (!paths?.userDataRoot || !path.isAbsolute(paths.userDataRoot) || !paths.trustedRoot
    || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(spec.id)) {
    throw clientError("MCP_SERVER_PATH_INVALID", "MCP 浏览器资料目录无效");
  }
  // Browser credentials are durable local data, outside disposable caches and
  // the authority backup/restore payload (which resets connector authorization).
  const profile = path.join(paths.userDataRoot, "mcp-browser-profiles", spec.id);
  ensurePrivateDirectoryTree(profile, paths.trustedRoot);
  return { ...transport, packageArgs: [...args, `--user-data-dir=${profile}`,
    "--isolated=false", "--chrome-arg=--restore-last-session"] };
}
function boundedJson(value) {
  let text;
  try { text = JSON.stringify(value); } catch {
    throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 返回了无效 JSON");
  }
  if (typeof text !== "string") throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 返回了无效 JSON");
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    throw markError(clientError("MCP_SERVER_RESPONSE_TOO_LARGE", "MCP Server 响应超过容量上限"), "call-scoped");
  }
  return JSON.parse(text);
}

class StdioMcpClient {
  constructor(spec, options = {}) {
    this.spec = spec;
    this.spawn = options.spawn || spawn;
    this.env = options.env || process.env;
    this.secretEnv = options.secretEnv || {};
    this.trustedEnv = options.trustedEnv || {};
    this.trustedOfficialBridge = options.trustedOfficialBridge === true;
    this.trustedTicketmasterBridge = options.trustedTicketmasterBridge === true;
    this.trustedFlightawareBridge = options.trustedFlightawareBridge === true;
    this.timeoutMs = options.readinessTimeoutMs || START_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs || CALL_TIMEOUT_MS;
    this.maxCallTotalTimeoutMs = options.maxCallTotalTimeoutMs || MAX_CALL_TOTAL_TIMEOUT_MS;
    this.consecutiveTimeouts = 0;
    this.child = null;
    this.exitPromise = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.ready = null;
    this.closed = false;
  }
  start() {
    if (this.closed) return Promise.reject(markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal"));
    if (this.ready) return this.ready;
    this.ready = this._start();
    return this.ready;
  }
  async _start() {
    if (this.closed) throw markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal");
    try {
      this.child = this.spawn(this.spec.command, [...this.spec.args], {
        cwd: this.spec.cwd,
        env: { ...safeEnvironment(this.env), ...this.secretEnv, ...this.trustedEnv },
        detached: process.platform !== "win32",
        shell: false,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch {
      throw markError(clientError("MCP_SERVER_START_FAILED", "MCP Server 无法启动"), "transport-fatal");
    }
    this.exitPromise = new Promise(resolve => { this.child.once("exit", resolve); this.child.once("error", resolve); });
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this._consume(chunk));
    this.child.stderr?.resume();
    this.child.on("error", () => this._failAll("MCP_SERVER_START_FAILED", "MCP Server 启动失败", "transport-fatal"));
    this.child.on("exit", () => this._failAll("MCP_SERVER_EXITED", "MCP Server 已退出", "transport-fatal"));
    let initialized;
    try {
      initialized = await this.request("initialize", {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "shoggoth-extension-host", version: "1" },
      }, this.timeoutMs, true);
      if (!initialized || typeof initialized !== "object" || Array.isArray(initialized)
        || typeof initialized.protocolVersion !== "string") {
        throw markError(clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 初始化响应无效"), "transport-fatal");
      }
      this.supportsResourceRead = !!initialized.capabilities?.resources;
      this.supportsResourceWatch = initialized.capabilities?.resources?.subscribe === true;
      this.notify("notifications/initialized", {});
      return this;
    } catch (error) {
      await this.close().catch(() => {});
      throw markError(error, "transport-fatal");
    }
  }
  _handleProgress(params) {
    if (!isValidProgressParams(params)) return;
    const pending = this.pending.get(String(params.progressToken));
    if (!pending || pending.progressToken !== params.progressToken || !pending.resetIdleTimer) return;
    pending.resetIdleTimer();
  }
  _consume(chunk) {
    if (this.closed) return;
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > MAX_STDOUT_BYTES) {
      this._failAll("MCP_SERVER_RESPONSE_TOO_LARGE", "MCP Server 输出超过容量上限", "transport-fatal");
      void this.close();
      return;
    }
    while (true) {
      const newline = this.buffer.indexOf("\n");
      if (newline < 0) return;
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); } catch {
        this._failAll("MCP_SERVER_RESPONSE_INVALID", "MCP Server 输出不是 JSON-RPC", "transport-fatal");
        void this.close();
        return;
      }
      if (!message || typeof message !== "object" || Array.isArray(message) || message.jsonrpc !== "2.0") {
        this._failAll("MCP_SERVER_RESPONSE_INVALID", "MCP Server 输出不是 JSON-RPC 消息", "transport-fatal"); void this.close(); return;
      }
      if (Object.hasOwn(message, "id") && Object.hasOwn(message, "method")) {
        this._write({ jsonrpc: "2.0", id: message.id,
          error: { code: -32601, message: "Client method not supported" } });
        continue;
      }
      if (!Object.hasOwn(message, "id")) {
        if (message.method === "notifications/resources/updated") this.onResourceUpdate?.(message.params?.uri);
        else if (message.method === "notifications/progress") this._handleProgress(message.params);
        continue;
      }
      const pending = this.pending.get(String(message.id));
      if (!pending) continue;
      this.pending.delete(String(message.id));
      clearTimeout(pending.timer);
      this.consecutiveTimeouts = 0;
      if (message.error) {
        if (pending.method === "tools/call" && isInvalidParamsReply(message, pending.id)) {
          pending.reject(markError(createMcpRemoteArgumentRejection(), "call-scoped"));
          continue;
        }
        // Only our validated bridge can report this private runtime condition.
        // A peer-controlled message never upgrades another MCP server's error.
        const trustedBusinessError = this.trustedOfficialBridge && pending.method === "tools/call" && message.error.code === -32000;
        const officialCode = trustedBusinessError && typeof message.error.message === "string"
          && Object.hasOwn(OFFICIAL_SKILL_PUBLIC_MESSAGES, message.error.message) ? message.error.message : null;
        if (trustedBusinessError && message.error.message === "OFFICIAL_SKILL_OPERATION_UNCERTAIN") {
          pending.reject(markError(clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用结果未知，请先在服务商应用核实，未自动重发"), "call-scoped"));
        } else if (officialCode && pending.officialAccountCall) {
          // The account controller consumes official DTO codes. Business-tool
          // aliases such as MCP_AUTH_REQUIRED would erase the provider's cause.
          pending.reject(markError(clientError(officialCode, OFFICIAL_SKILL_PUBLIC_MESSAGES[officialCode]), "call-scoped"));
        } else if (trustedBusinessError && message.error.message === "OFFICIAL_SKILL_AUTH_REQUIRED") {
          pending.reject(markError(clientError("MCP_AUTH_REQUIRED", "请先在 Shopify 连接器中连接个人 Shop 账号"), "call-scoped"));
        } else if (trustedBusinessError && message.error.message === "OFFICIAL_SKILL_DOORDASH_AUTH_REQUIRED") {
          pending.reject(markError(clientError("MCP_AUTH_REQUIRED", "请先在 DoorDash 连接器中授权个人账号"), "call-scoped"));
        } else if (trustedBusinessError && message.error.message === "OFFICIAL_SKILL_APPROVAL_REQUIRED") {
          pending.reject(markError(clientError("MCP_CONNECTOR_NOT_READY", "DoorDash 尚未允许此账号使用当前功能，请在连接器中核对使用资格或功能权限"), "call-scoped"));
        } else if (trustedBusinessError && message.error.message === "OFFICIAL_SKILL_PURCHASE_REVIEW_REQUIRED") {
          pending.reject(markError(clientError("MCP_SERVER_REQUEST_INVALID", "订单需要重新预览并确认，或在官方结账页面完成"), "call-scoped"));
        } else if (trustedBusinessError && message.error.message === "OFFICIAL_SKILL_SESSION_REQUIRED") {
          pending.reject(markError(clientError("OFFICIAL_SKILL_SESSION_REQUIRED", "支付需要有效的当前会话，请从助理会话重新发起"), "call-scoped"));
        } else if (officialCode) {
          pending.reject(markError(clientError(officialCode, OFFICIAL_SKILL_PUBLIC_MESSAGES[officialCode]), "call-scoped"));
        } else if (this.trustedTicketmasterBridge && pending.method === "tools/list" && message.error.code === -32001
          && ["MCP_AUTH_REQUIRED", "TICKETMASTER_PYTHON_REQUIRED", "TICKETMASTER_RATE_LIMITED", "MCP_SERVER_CONNECTION_FAILED", "MCP_SERVER_RESPONSE_INVALID", "MCP_SERVER_RESPONSE_TOO_LARGE", "MCP_SERVER_TIMEOUT"].includes(message.error.message)) {
          pending.reject(markError(clientError(message.error.message, message.error.message), "call-scoped"));
        } else if (this.trustedFlightawareBridge && pending.method === "tools/list" && message.error.code === -32001
          && ["MCP_AUTH_REQUIRED", "FLIGHTAWARE_PYTHON_REQUIRED", "FLIGHTAWARE_RATE_LIMITED", "FLIGHTAWARE_PLAN_REQUIRED", "MCP_SERVER_CONNECTION_FAILED", "MCP_SERVER_RESPONSE_INVALID", "MCP_SERVER_RESPONSE_TOO_LARGE", "MCP_SERVER_TIMEOUT"].includes(message.error.message)) {
          pending.reject(markError(clientError(message.error.message, message.error.message), "call-scoped"));
        } else pending.reject(markError(clientError("MCP_SERVER_CALL_FAILED", "MCP Server 调用失败"), "call-scoped"));
      }
      else { try { pending.resolve(boundedJson(message.result)); } catch (error) { pending.reject(error); } }
    }
  }
  _write(message) {
    if (this.closed || !this.child?.stdin?.writable) {
      throw markError(clientError("MCP_SERVER_EXITED", "MCP Server 已退出"), "transport-fatal");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  request(method, params, timeoutMs = CALL_TIMEOUT_MS, duringStart = false, signal = null,
    { resetTimeoutOnProgress = false, maxTotalTimeoutMs = null } = {}) {
    if (signal?.aborted) return Promise.reject(markError(clientError("MCP_SERVER_CALL_FAILED", "MCP 调用已取消，未派发"), "call-cancellation"));
    if (this.closed) return Promise.reject(markError(clientError("MCP_SERVER_EXITED", "MCP Server 已退出"), "transport-fatal"));
    if (!duringStart && !this.ready) return Promise.reject(markError(clientError("MCP_SERVER_START_FAILED", "MCP Server 尚未启动"), "transport-fatal"));
    const id = this.nextId++;
    const progressToken = resetTimeoutOnProgress ? id : null;
    const wireParams = resetTimeoutOnProgress
      ? { ...(params || {}), _meta: { ...(params?._meta || {}), progressToken } }
      : params;
    return new Promise((resolve, reject) => {
      let timer = null;
      const totalDeadline = timeoutMs !== null && maxTotalTimeoutMs !== null ? Date.now() + maxTotalTimeoutMs : null;
      const finish = (error, result) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error); else resolve(result);
      };
      const onAbort = () => {
        if (!this.pending.delete(String(id))) return;
        try { this.notify("notifications/cancelled", { requestId: id }); } catch {}
        finish(markError(clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用已取消，需核实已派发操作的结果，未自动重发"), "call-cancellation"));
      };
      const onTimeout = () => {
        if (!this.pending.delete(String(id))) return;
        try { this.notify("notifications/cancelled", { requestId: id, reason: "Request timed out" }); } catch {}
        finish(markError(clientError("MCP_SERVER_TIMEOUT", "MCP Server 调用超时"), "call-timeout"));
      };
      const entry = {
        id,
        method,
        progressToken,
        officialAccountCall: method === "tools/call" && ["account_start", "account_status", "account_bind", "account_logout"].includes(params?.name),
        resolve: result => finish(null, result),
        reject: error => finish(error),
        timer: null,
        resetIdleTimer: null,
      };
      const scheduleTimer = () => {
        if (timeoutMs === null) return;
        let delay = timeoutMs;
        if (totalDeadline !== null) {
          const remaining = totalDeadline - Date.now();
          if (remaining <= 0) { onTimeout(); return; }
          delay = Math.min(delay, remaining);
        }
        clearTimeout(timer);
        timer = setTimeout(onTimeout, delay);
        timer?.unref?.();
        entry.timer = timer;
      };
      if (resetTimeoutOnProgress) entry.resetIdleTimer = scheduleTimer;
      this.pending.set(String(id), entry);
      scheduleTimer();
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      try { this._write({ jsonrpc: "2.0", id, method, params: wireParams }); } catch (error) {
        this.pending.delete(String(id));
        finish(error);
      }
    });
  }
  notify(method, params) { this._write({ jsonrpc: "2.0", method, params }); }
  _failAll(code, message, disposition = "transport-fatal") {
    this.onResourceClose?.();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(markError(clientError(code, message), disposition));
    }
    this.pending.clear();
  }
  async listTools() {
    await this.start();
    const tools = [];
    const cursors = new Set();
    let cursor = null;
    do {
      const result = await this.request("tools/list", cursor === null ? {} : { cursor }, this.timeoutMs);
      if (!result || typeof result !== "object" || Array.isArray(result)
        || !Array.isArray(result.tools) || tools.length + result.tools.length > MAX_TOOLS
        || (result.nextCursor !== undefined && result.nextCursor !== null
          && (typeof result.nextCursor !== "string" || !result.nextCursor
            || Buffer.byteLength(result.nextCursor, "utf8") > 1024
            || cursors.has(result.nextCursor)))) {
        throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 工具清单无效");
      }
      tools.push(...result.tools);
      cursor = result.nextCursor ?? null;
      if (cursor !== null) cursors.add(cursor);
    } while (cursor !== null);
    return boundedJson(tools);
  }
  async callTool(name, args, { assertCurrent, signal, officialSessionId, officialAccountAction } = {}) {
    await this.start();
    assertCurrent?.();
    const params = { name, arguments: args };
    // This option comes from the owning execution scope, never tool arguments.
    // Keep it private to the validated official bridge; other peers do not get it.
    if (this.trustedOfficialBridge && typeof officialSessionId === "string" && OFFICIAL_SESSION_UUID.test(officialSessionId)) {
      params._meta = { "shoggoth/official-session-id": officialSessionId };
    }
    if (this.trustedOfficialBridge && officialAccountAction === true) {
      params._meta = { ...params._meta, "shoggoth/official-account-action": true };
    }
    try {
      const result = boundedJson(await this.request("tools/call", params, this.callTimeoutMs, false, signal, {
        resetTimeoutOnProgress: true,
        maxTotalTimeoutMs: this.maxCallTotalTimeoutMs,
      }));
      this.consecutiveTimeouts = 0;
      return result;
    } catch (error) {
      if (error?.code === "MCP_SERVER_TIMEOUT") {
        throw markError(clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用结果未知，未自动重发"), "call-timeout");
      }
      if (error?.code === "MCP_SERVER_EXITED") {
        throw markError(clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用结果未知，未自动重发"), "transport-fatal");
      }
      throw error;
    }
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this._failAll("MCP_SERVER_EXITED", "MCP Server 已关闭");
    this.closePromise = (async () => {
      if (!this.child || this.child.exitCode !== null) return;
      const kill = signal => {
        if (process.platform !== "win32" && Number.isSafeInteger(this.child.pid)) {
          try { process.kill(-this.child.pid, signal); return; } catch {}
        }
        try { this.child.kill(signal); } catch {}
      };
      kill("SIGTERM");
      let timer;
      try { await Promise.race([this.exitPromise, new Promise(resolve => { timer = setTimeout(() => { kill("SIGKILL"); resolve(); }, 1000); })]); }
      finally { clearTimeout(timer); }
      // Reap descendants even if the group leader exited first.
      if (process.platform !== "win32" && Number.isSafeInteger(this.child.pid)) {
        try { process.kill(-this.child.pid, "SIGKILL"); } catch {}
      }
      if (this.child.exitCode === null && this.exitPromise) {
        let reapTimer;
        try { await Promise.race([this.exitPromise, new Promise((_, reject) => { reapTimer = setTimeout(() => reject(clientError("MCP_SERVER_STOP_UNCONFIRMED", "MCP 子进程退出尚未确认")), 3000); })]); }
        finally { clearTimeout(reapTimer); }
      }
    })();
    try { return await this.closePromise; } catch(error) { this.closePromise=null; throw error; }
  }
}

function innerError(error) {
  for (let value = error, n = 0; value && n < 8; value = value.cause, n += 1) {
    if (typeof value.code === "string" && value.code.startsWith("MCP_")) return value;
  }
  return null;
}
function supportsModernHandshake(error) {
  for (let value = error, n = 0; value && n < 8; value = value.cause, n += 1) {
    if (value instanceof UnsupportedProtocolVersionError && Array.isArray(value.supported)
      && value.supported.every(version => typeof version === "string")
      && value.supported.includes(MODERN_PROTOCOL_VERSION)) return true;
  }
  return false;
}
function sensitiveStrings(spec, ...envelopes) {
  const classification = require("./credential-classification").classificationFor(spec);
  const { mcpEnvelopeSensitiveValues } = require("./encrypted-secret-store");
  return [...new Set(envelopes.filter(Boolean).flatMap(envelope =>
    mcpEnvelopeSensitiveValues(Buffer.from(JSON.stringify(envelope)), classification)))]
    .sort((left, right) => right.length - left.length);
}
function scrub(value, spec, ...envelopes) {
  const strings = sensitiveStrings(spec, ...envelopes);
  // Replace in one pass so a short secret cannot rewrite a redaction marker
  // produced while masking another value.
  const pattern = strings.length ? new RegExp(strings.map(text => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"), "gu") : null;
  const visit = item => {
    if (typeof item === "string") return pattern ? item.replace(pattern, "[REDACTED]") : item;
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, entry]) => [visit(key), visit(entry)]));
    return item;
  };
  return visit(value);
}
async function isEastmoneyApiKeyRejection(response, endpoint) {
  // The official MCP reports an unknown key as a challenge-free 403. Match
  // only its exact endpoint and observed JSON signature; never publish its body.
  if (endpoint.href !== "https://mxapi.eastmoney.com/mxds/mcp"
    || (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() !== "application/json") return false;
  try { return (await boundedHttpResponse(response).json())?.error === "密钥不存在，请联系业务人员处理"; }
  catch { return false; }
}
async function isGeminiNotebookApiDisabled(response) {
  if (!(response.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) return false;
  try {
    const { result } = await boundedHttpResponse(response.clone()).json();
    return result?.isError === true && Array.isArray(result.content) && result.content.some(part =>
      part?.type === "text" && /^Gemini Notebook API has not been used in project \d+ before or it is disabled\b/u.test(part.text));
  } catch { return false; }
}
class RemoteMcpClient {
  constructor(spec, options = {}) {
    this.spec = spec; this.endpoint = endpointOf(spec.transport.url); this.protocol = spec.transport.protocol;
    this.fetch = options.fetch || require("./mcp-http-fetch").getMcpFetch(); this.headers = validatedHeaders(options.headers || {});
    this.query = validatedQueryCredentials(spec.transport, options.query);
    this.oauth = options.oauth; this.timeoutMs = options.readinessTimeoutMs || START_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs || MCP_PROGRESS_IDLE_TIMEOUT_MS;
    this.maxCallTotalTimeoutMs = options.maxCallTotalTimeoutMs || MAX_CALL_TOTAL_TIMEOUT_MS;
    this.consecutiveTimeouts = 0;
    this.client = null; this.transport = null; this.ready = null; this.closed = false; this.closePromise = null;
    this.closeController = new AbortController(); this.activeCall = null;
    this.queue = Promise.resolve();
  }
  start() {
    if (this.closed) return Promise.reject(markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal"));
    if (!this.ready) this.ready = this._start();
    return this.ready.then(client => {
      if (this.closed) throw markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal");
      return client;
    });
  }
  async _fetch(input, init = {}, retried = false) {
    const target = endpointOf(input instanceof URL ? input.href : input.url || input);
    const sse = this.currentProtocol === "sse";
    if (target.origin !== this.endpoint.origin || ((!sse || Object.keys(this.query).length) && target.href !== this.endpoint.href)) throw clientError("MCP_SERVER_URL_INVALID", "MCP HTTP 请求越过连接端点");
    const method = String(init.method || "GET").toUpperCase();
    let message;
    if (method === "POST") {
      if (typeof init.body !== "string" || Buffer.byteLength(init.body) > MAX_RESPONSE_BYTES) throw clientError("MCP_SERVER_REQUEST_INVALID", "MCP 请求无效或过大");
      try { message = JSON.parse(init.body); } catch { throw clientError("MCP_SERVER_REQUEST_INVALID", "MCP 请求不是 JSON"); }
      if (Array.isArray(message)) throw clientError("MCP_SERVER_REQUEST_INVALID", "MCP 批量派发未开放");
    }
    const business = message?.method === "tools/call";
    const call = business ? this.activeCall : null;
    const checkingAccount = call?.checkAccount === true;
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(this.headers)) headers.set(key, value);
    if (["oauth-dcr", "oauth-client"].includes(this.spec.auth?.kind)) {
      if (!this.oauth) throw clientError("MCP_AUTH_REQUIRED", "MCP 连接需要登录");
      for (const [key, value] of Object.entries(await this.oauth.authorization(this.spec.id))) headers.set(key, value);
    }
    if (business) {
      if (!call || this.activeCall !== call || call.sent || message.params?.name !== call.name || JSON.stringify(message.params?.arguments || {}) !== call.args) throw clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用没有可重放的派发凭证");
      call.assertCurrent?.();
      call.requestId = message.id;
      call.sent = true;
    }
    let response;
    try {
      for (const [key, value] of Object.entries(this.query)) target.searchParams.set(key, value);
      response = await this.fetch(target, { ...init, headers, redirect: "manual" });
    } catch { throw clientError(business ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_CONNECTION_FAILED", business ? "MCP 调用结果未知，未自动重发" : "MCP 连接失败"); }
    if (method === "POST" && !this.firstPostObserved) { this.firstPostObserved = true; this.firstPostStatus = response.status; }
    if (response.status >= 300 && response.status < 400) { void response.body?.cancel().catch(() => {}); throw clientError(business ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_URL_INVALID", "MCP HTTP 重定向已拒绝"); }
    if (checkingAccount && response.status === 403 && await isGeminiNotebookApiDisabled(response)) {
      void response.body?.cancel().catch(() => {});
      throw clientError("MCP_GEMINI_NOTEBOOK_API_DISABLED", CONNECTOR_PUBLIC_MESSAGES.MCP_GEMINI_NOTEBOOK_API_DISABLED);
    }
    // A gateway may refuse the client or network without offering authorization.
    // Do not turn that refusal into an inferred OAuth connection or discard its
    // credentials. An already dispatched business call still must not be replayed.
    if (response.status === 403 && !response.headers.get("www-authenticate")?.trim()) {
      let code = business && !checkingAccount ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_ACCESS_DENIED";
      if (!business && this.spec.auth?.kind === "headers" && headers.get("em_api_key")
        && await isEastmoneyApiKeyRejection(response, this.endpoint)) code = "MCP_API_KEY_INVALID";
      void response.body?.cancel().catch(() => {});
      throw clientError(code, CONNECTOR_PUBLIC_MESSAGES[code]);
    }
    if (response.status === 401 || response.status === 403) {
      await this.oauth?.noteUnauthorized?.(this.spec.id, response);
      void response.body?.cancel().catch(() => {});
      if (response.status === 401 && this.oauth && ["oauth-dcr", "oauth-client"].includes(this.spec.auth?.kind)) {
        try {
          await this.oauth.authorization(this.spec.id, { forceRefresh: true });
          // Only read-only negotiation/listing can be replayed. A tools/call is never sent twice.
          if (!business && !retried && (!message || ["initialize", "server/discover", "tools/list"].includes(message.method))) return this._fetch(input, init, true);
        } catch {}
      }
      if (checkingAccount && response.status === 403) throw clientError("MCP_SERVER_ACCESS_DENIED", CONNECTOR_PUBLIC_MESSAGES.MCP_SERVER_ACCESS_DENIED);
      throw business && !checkingAccount
        ? clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用结果未知，未自动重发")
        : clientError("MCP_AUTH_REQUIRED", "MCP 连接需要重新登录或更新凭据");
    }
    if (call && this.activeCall === call && response.status === 400) {
      call.jsonBadRequest = (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() === "application/json";
    }
    return boundedHttpResponse(response);
  }
  async _connect(protocol, negotiationMode = "legacy") {
    if (this.closed) throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭");
    this.currentProtocol = protocol;
    this.client = new Client({ name: "shoggoth-mcp-connectors", version: "1" }, { capabilities: {}, inputRequired: { autoFulfill: false }, versionNegotiation: { mode: negotiationMode } });
    if (this.onResourceUpdate) {
      this.client.setNotificationHandler("notifications/resources/updated", msg => this.onResourceUpdate(msg.params.uri));
      this.client.onclose = () => this.onResourceClose?.();
    }
    const config = { fetch: this._fetch.bind(this), onInsufficientScope: "throw", reconnectionOptions: { maxRetries: 0 } };
    const transport = protocol === "sse" ? new SSEClientTransport(this.endpoint, config) : new StreamableHTTPClientTransport(this.endpoint, config);
    this.transport = transport;
    // Connect preserves the transport's existing message observer. An SDK
    // exception with the same numeric code is insufficient evidence of a reply.
    transport.onmessage = message => {
      const call = this.activeCall;
      if (this.transport !== transport || !call?.sent || call.responseObserved || message.id !== call.requestId
        || Object.hasOwn(message, "method") || (!Object.hasOwn(message, "error") && !Object.hasOwn(message, "result"))) return;
      call.responseObserved = true;
      call.rejectedArguments = isInvalidParamsReply(message, call.requestId);
    };
    await this.client.connect(transport, { timeout: this.timeoutMs });
    this.supportsResourceRead = !!this.client.getServerCapabilities()?.resources;
    this.supportsResourceWatch = this.client.getServerCapabilities()?.resources?.subscribe === true;
    if (this.closed) { await this.client.close(); throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"); }
  }
  async _start() {
    try { await this._connect(this.protocol); }
    catch (error) {
      await this.client?.close().catch(() => {});
      if (supportsModernHandshake(error)) {
        // Only continue a rejected handshake, once. Never retry a business call
        // or guess a newer revision when the peer did not explicitly offer it.
        try { await this._connect(this.protocol, { pin: MODERN_PROTOCOL_VERSION }); }
        catch (modernError) { await this.client?.close().catch(() => {}); throw innerError(modernError) || clientError("MCP_SERVER_CONNECTION_FAILED", "MCP 远程连接失败"); }
      } else if (!Object.keys(this.query).length && this.protocol === "streamable-http" && [400, 404, 405].includes(this.firstPostStatus) && !innerError(error)) {
        try { await this._connect("sse"); } catch (fallbackError) { await this.client?.close().catch(() => {}); throw innerError(fallbackError) || clientError("MCP_SERVER_CONNECTION_FAILED", "MCP 远程连接失败"); }
      } else throw innerError(error) || clientError("MCP_SERVER_CONNECTION_FAILED", "MCP 远程连接失败");
    }
    return this;
  }
  async listTools() {
    await this.start();
    if (this.closed || !this.client) throw markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal");
    const tools = []; const seen = new Set(); let cursor;
    do {
      let result;
      try { result = await this.client.listTools(cursor ? { cursor } : {}, { timeout: this.timeoutMs }); }
      catch (error) { throw innerError(error) || markError(clientError("MCP_SERVER_CALL_FAILED", "MCP 工具清单读取失败"), "transport-fatal"); }
      if (!Array.isArray(result?.tools) || tools.length + result.tools.length > MAX_TOOLS || (result.nextCursor !== undefined && result.nextCursor !== null && (typeof result.nextCursor !== "string" || !result.nextCursor || result.nextCursor.length > 1024 || seen.has(result.nextCursor)))) throw markError(clientError("MCP_SERVER_RESPONSE_INVALID", "MCP 工具清单无效"), "transport-fatal");
      tools.push(...result.tools); cursor = result.nextCursor; if (cursor) seen.add(cursor);
    } while (cursor);
    return boundedJson(tools);
  }
  callTool(name, args, { assertCurrent, signal, checkAccount = false } = {}) {
    if (this.closed) return Promise.reject(markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal"));
    const run = async () => {
      if (this.closed) throw markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal");
      await this.start();
      if (this.closed || !this.client) throw markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal");
      assertCurrent?.();
      if (this.closed || !this.client) throw markError(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"), "transport-fatal");
      if (signal?.aborted) throw markError(clientError("MCP_SERVER_CALL_FAILED", "MCP 调用已取消，未派发"), "call-cancellation");
      const sdkClient = this.client;
      const call = this.activeCall = { name, args: JSON.stringify(args || {}), assertCurrent, sent: false, checkAccount };
      const totalController = new AbortController();
      let totalTimedOut = false;
      const totalTimer = setTimeout(() => {
        totalTimedOut = true;
        totalController.abort(new SdkError(SdkErrorCode.RequestTimeout, "Maximum total timeout exceeded"));
      }, this.maxCallTotalTimeoutMs);
      totalTimer?.unref?.();
      const signals = [this.closeController.signal, totalController.signal];
      if (signal) signals.push(signal);
      const callSignal = AbortSignal.any(signals);
      try {
        const result = boundedJson(await sdkClient.callTool({ name, arguments: args }, {
          signal: callSignal,
          timeout: this.callTimeoutMs,
          maxTotalTimeout: this.maxCallTotalTimeoutMs,
          resetTimeoutOnProgress: true,
          onprogress: () => {},
        }));
        this.consecutiveTimeouts = 0;
        return result;
      } catch (error) {
        // Legacy HTTP transports put non-2xx bodies on the typed HTTP error.
        // A bare HTTP 400 or a JSON error for another request stays uncertain.
        let rejected = call.rejectedArguments;
        if (!call.responseObserved && call.jsonBadRequest && error instanceof SdkHttpError && error.status === 400
          && typeof error.data?.text === "string" && Buffer.byteLength(error.data.text) <= MAX_RESPONSE_BYTES) {
          try { rejected = isInvalidParamsReply(JSON.parse(error.data.text), call.requestId); } catch {}
        }
        if (rejected) {
          this.consecutiveTimeouts = 0;
          throw markError(createMcpRemoteArgumentRejection(), "call-scoped");
        }
        const isTimeout = totalTimedOut || (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout);
        if (isTimeout) {
          throw markError(clientError(call.sent ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_TIMEOUT",
            call.sent ? "MCP 调用结果未知，未自动重发" : "MCP Server 调用超时"), "call-timeout");
        }
        if (this.closed) {
          throw markError(clientError(call.sent ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_EXITED",
            call.sent ? "MCP 调用结果未知，未自动重发" : "MCP 连接已关闭"), "transport-fatal");
        }
        if (signal?.aborted) {
          throw markError(clientError(call.sent ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_CALL_FAILED",
            call.sent ? "MCP 调用已取消，需核实已派发操作的结果，未自动重发" : "MCP 调用已取消，未派发"), "call-cancellation");
        }
        const inner = innerError(error);
        if (inner) throw inner;
        if (call.responseObserved && error instanceof ProtocolError) {
          this.consecutiveTimeouts = 0;
          throw markError(clientError(call.sent ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_CALL_FAILED",
            call.sent ? "MCP 调用结果未知，未自动重发" : "MCP 调用失败"), "call-scoped");
        }
        throw markError(clientError(call.sent ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_CALL_FAILED",
          call.sent ? "MCP 调用结果未知，未自动重发" : "MCP 调用失败"), "transport-fatal");
      } finally {
        clearTimeout(totalTimer);
        if (this.activeCall === call) this.activeCall = null;
      }
    };
    const result = this.queue.then(run, run); this.queue = result.catch(() => {}); return result;
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.closeController.abort();
    const sdkClient = this.client;
    this.client = null;
    this.transport = null;
    this.closePromise = (async () => {
      await sdkClient?.close().catch(() => {});
    })();
    return this.closePromise;
  }
}
class NativeMcpClientManager {
  constructor(options = {}) {
    if (!options.store || typeof options.store.get !== "function") throw new TypeError("NativeMcpClientManager 需要 NativeMcpStore");
    this.store = options.store; this.spawn = options.spawn || spawn; this.env = options.env || process.env;
    this.secrets = options.secrets || null; this.packageLauncher = options.packageLauncher || null;
    this.oauth = options.oauth || null; this.fetch = options.fetch || require("./mcp-http-fetch").getMcpFetch();
    this.googleDesktopClient = options.googleDesktopClient;
    this.readinessTimeoutMs = options.readinessTimeoutMs || START_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs || CALL_TIMEOUT_MS;
    this.maxCallTotalTimeoutMs = options.maxCallTotalTimeoutMs || MAX_CALL_TOTAL_TIMEOUT_MS;
    this.consecutiveTimeoutThreshold = options.consecutiveTimeoutThreshold || CONSECUTIVE_TIMEOUT_THRESHOLD;
    this.clients = new Map(); this.transitions = new Map(); this.closed = false;
  }
  _serialize(id, task) {
    const previous = this.transitions.get(id) || Promise.resolve();
    const run = previous.catch(() => {}).then(task);
    const tracked = run.catch(() => {}).finally(() => {
      if (this.transitions.get(id) === tracked) this.transitions.delete(id);
    });
    this.transitions.set(id, tracked);
    return run;
  }
  open() { if(this.clients.size) throw clientError("MCP_SERVER_STOP_UNCONFIRMED", "MCP 子进程退出尚未确认"); this.closed=false; return this; }
  setOAuth(oauth) { this.oauth = oauth; }
  _signature(spec) { return JSON.stringify([spec.transport || [spec.command, spec.args, spec.cwd], spec.auth, spec.secretRef, spec.enabled, spec.updatedAt]); }
  async _create(spec) {
    if (typeof this.store.prepareLaunch === "function") this.store.prepareLaunch(spec);
    let secret = {};
    if (this.secrets && spec.secretRef) { secret = await this.secrets.get(spec.secretRef); if (!secret) throw clientError("MCP_CREDENTIALS_LOCKED", "MCP 加密凭据缺失，请重新填写"); }
    validateOfficialSkillBridgeCredentials(spec.transport, secret, { paths: this.store.paths });
    validateTicketmasterBridgeCredentials(spec.transport, secret);
    validateFlightawareBridgeCredentials(spec.transport, secret);
    validatedQueryCredentials(spec.transport, secret.query);
    let client;
    if (spec.transport?.kind === "remote") client = new RemoteMcpClient(spec, { fetch: this.fetch, headers: secret.headers, query: secret.query, oauth: this.oauth, readinessTimeoutMs: this.readinessTimeoutMs, callTimeoutMs: this.callTimeoutMs, maxCallTotalTimeoutMs: this.maxCallTotalTimeoutMs });
    else if (isGoogleWorkspaceCommand(spec.transport?.command, spec.transport?.args)) {
      if (spec.secretRef || spec.auth?.kind !== "none") throw clientError("MCP_SECRET_INVALID", "Google Workspace uses the signed-in CLI account");
      client = new GoogleWorkspaceCliClient(spec.transport, { env: safeEnvironment(this.env), spawn: this.spawn,
        assertClient: this.googleDesktopClient ? async () => {
          if ((await this.googleDesktopClient.status()).workspaceNeedsSetup) throw clientError("MCP_AUTH_REQUIRED", "请使用当前的 Google OAuth 客户端重新授权");
        } : undefined });
    }
    else {
      let launch = spec.transport?.kind === "stdio-command" ? spec.transport : spec;
      if (spec.transport?.kind === "stdio-package") {
        if (!this.packageLauncher) throw clientError("MCP_PACKAGE_RUNTIME_MISSING", "MCP 包运行时不可用");
        launch = await this.packageLauncher.prepare(withChromeBrowserProfile(spec, this.store.paths), { env: { ...safeEnvironment(this.env), ...(secret.env || {}) } });
      }
      const env = secret.env || {};
      if (Object.entries(env).some(([key, value]) => !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) || typeof value !== "string" || value.includes("\0") || value.length > 16384)) throw clientError("MCP_SECRET_INVALID", "MCP 环境变量无效");
      const values = sensitiveStrings(spec, secret);
      if ((launch.args || []).some(arg => values.some(value => arg.includes(value)))) throw clientError("MCP_SECRET_INVALID", "MCP 密钥不能出现在进程参数中");
      const officialEnv = officialSkillBridgeEnvironment(launch.command, launch.args, { paths: this.store.paths });
      const ticketmasterEnv = ticketmasterBridgeEnvironment(launch.command, launch.args);
      const flightawareEnv = flightawareBridgeEnvironment(launch.command, launch.args);
      client = new StdioMcpClient({ ...launch, args: launch.args || [] }, { spawn: this.spawn, env: this.env, secretEnv: env, trustedEnv: { ...officialEnv, ...ticketmasterEnv, ...flightawareEnv },
        trustedOfficialBridge: officialEnv.ELECTRON_RUN_AS_NODE === "1", trustedTicketmasterBridge: ticketmasterEnv.ELECTRON_RUN_AS_NODE === "1", trustedFlightawareBridge: flightawareEnv.ELECTRON_RUN_AS_NODE === "1", readinessTimeoutMs: this.readinessTimeoutMs, callTimeoutMs: this.callTimeoutMs, maxCallTotalTimeoutMs: this.maxCallTotalTimeoutMs });
    }
    client.secretValues = secret; return client;
  }
  async _clientFor(id) {
    if (this.closed) throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
    const spec = this.store.getPrivate?.(id) ?? this.store.get(id);
    if (!spec || !spec.enabled) throw clientError("MCP_SERVER_NOT_FOUND", "MCP Server 不存在或未启用");
    const signature = this._signature(spec);
    const existing = this.clients.get(id);
    if (!this.transitions.has(id) && existing?.signature === signature && !existing.client.closed) {
      return existing.client;
    }
    return this._serialize(id, async () => {
      for (let attempt = 0; attempt < 5; attempt += 1) {
        if (this.closed) throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
        const currentSpec = this.store.getPrivate?.(id) ?? this.store.get(id);
        if (!currentSpec || !currentSpec.enabled) {
          const stale = this.clients.get(id);
          if (stale) {
            this.clients.delete(id);
            await stale.client.close();
          }
          throw clientError("MCP_SERVER_NOT_FOUND", "MCP Server 不存在或未启用");
        }
        const currentSig = this._signature(currentSpec);
        const currentEntry = this.clients.get(id);
        if (currentEntry?.signature === currentSig && !currentEntry.client.closed) {
          return currentEntry.client;
        }
        if (currentEntry) {
          this.clients.delete(id);
          try { await currentEntry.client.close(); }
          catch (stopError) { this.clients.set(id, currentEntry); throw stopError; }
          if (this.closed) throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
          const postCloseSpec = this.store.getPrivate?.(id) ?? this.store.get(id);
          if (!postCloseSpec || !postCloseSpec.enabled) throw clientError("MCP_SERVER_NOT_FOUND", "MCP Server 不存在或未启用");
          if (this._signature(postCloseSpec) !== currentSig) continue;
        }
        const client = await this._create(currentSpec);
        if (this.closed) {
          await client.close().catch(() => {});
          throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
        }
        const latestSpec = this.store.getPrivate?.(id) ?? this.store.get(id);
        if (!latestSpec || !latestSpec.enabled) {
          await client.close().catch(() => {});
          throw clientError("MCP_SERVER_NOT_FOUND", "MCP Server 不存在或未启用");
        }
        if (this._signature(latestSpec) !== currentSig) {
          await client.close().catch(() => {});
          continue;
        }
        this.clients.set(id, { signature: currentSig, client });
        return client;
      }
      throw clientError("MCP_SERVER_START_FAILED", "MCP Server 配置频繁变更，无法建立稳定连接");
    });
  }
  async _recycleClient(id, client) {
    return this._serialize(id, async () => {
      const record = this.clients.get(id);
      try {
        await client.close();
        if (record?.client === client && this.clients.get(id) === record) {
          this.clients.delete(id);
        }
      } catch (stopError) {
        if (record?.client === client) this.clients.set(id, record);
        throw stopError;
      }
    });
  }
  _shouldCloseClient(client, error, isReadiness = false) {
    if (isMcpRemoteArgumentRejection(error)) return false;
    // Google CLI calls use independent child processes. A declined or invalid
    // call must not interrupt an unrelated action waiting for user approval.
    if (client instanceof GoogleWorkspaceCliClient && error?.code !== "MCP_SERVER_PATH_INVALID") return false;
    if (isReadiness) return true;
    if (client.closed) return true;
    const disposition = errorKind(error);
    if (disposition === "call-scoped" || disposition === "call-cancellation") return false;
    if (disposition === "call-timeout") {
      client.consecutiveTimeouts = (client.consecutiveTimeouts || 0) + 1;
      return client.consecutiveTimeouts >= this.consecutiveTimeoutThreshold;
    }
    if (disposition === "transport-fatal") return true;
    // Fallback for untagged errors (e.g. caller scope revocation or mock clients).
    if (error?.code === "MCP_SERVER_CALL_FAILED" || error?.code === "MCP_SERVER_RESPONSE_TOO_LARGE"
      || error?.code === "HOOK_TOOL_REVOKED" || error?.code === "MCP_CONNECTOR_ACCESS_DENIED") {
      return false;
    }
    return true;
  }
  async _readiness(client, { checkAccount = false } = {}) {
    const check = async () => {
      const tools = await client.listTools();
      // Google's public tool catalog does not verify access to the user's notebooks.
      if (checkAccount && isGeminiNotebookOAuth(client.spec)) {
        const result = await client.callTool("list_notebooks", { pageSize: 1 }, { signal: AbortSignal.timeout(this.readinessTimeoutMs), checkAccount: true });
        if (result.isError) throw clientError("MCP_SERVER_PROBE_FAILED", "Google 未能读取笔记本列表");
      }
      return tools;
    };
    let timer;
    try { return await Promise.race([check(), new Promise((_, reject) => { timer = setTimeout(() => reject(clientError("MCP_SERVER_TIMEOUT", "MCP 就绪检查超时")), this.readinessTimeoutMs); })]); }
    finally { clearTimeout(timer); }
  }
  async _currentSecrets(spec) {
    const current = (spec?.id && (this.store.getPrivate?.(spec.id) ?? this.store.get(spec.id))) || spec;
    return this.secrets && current?.secretRef ? this.secrets.get(current.secretRef) : null;
  }
  async probe(spec) {
    const client = await this._create(spec);
    try { const result = await this._readiness(client); return scrub(result, spec, client.secretValues, await this._currentSecrets(spec)); }
    finally { await client.close(); }
  }
  async _use(id, action, { localResult = false, onResultSecrets = null, isReadiness = false } = {}) {
    const client = await this._clientFor(id);
    const initialSpec = this.store.getPrivate?.(id) ?? this.store.get(id);
    const initialSecrets = onResultSecrets ? await this._currentSecrets(initialSpec) : null;
    try {
      const result = await action(client);
      if (typeof client.consecutiveTimeouts === "number") client.consecutiveTimeouts = 0;
      const spec = this.store.getPrivate?.(id) ?? this.store.get(id);
      // The endpoint has returned a definitive result. A concurrent credential
      // rotation/read failure must not erase that execution fact. The caller
      // can withhold only its model copy until matching becomes available.
      let currentSecrets;
      try { currentSecrets = await this._currentSecrets(spec); }
      catch (error) { if (!localResult) throw error; onResultSecrets?.(null); return result; }
      if (onResultSecrets) {
        const { mcpEnvelopeSensitiveValues } = require("./encrypted-secret-store");
        const classification = require("./credential-classification").classificationFor(initialSpec);
        onResultSecrets([client.secretValues, initialSecrets, currentSecrets].filter(Boolean)
          .flatMap(envelope => mcpEnvelopeSensitiveValues(Buffer.from(JSON.stringify(envelope)), classification)));
      }
      if (localResult) return result;
      return scrub(result, spec, client.secretValues, currentSecrets);
    }
    catch (error) {
      if (!this._shouldCloseClient(client, error, isReadiness)) throw error;
      await this._recycleClient(id, client);
      throw error;
    }
  }
  async listTools(id, options) { return this._use(id, client => this._readiness(client, options), { isReadiness: true }); }
  async callTool(id, name, args, options) { return this._use(id, client => client.callTool(name, args, options),
    { localResult: options?.localResult === true, onResultSecrets: options?.onResultSecrets }); }
  // Resource notifications require a retained MCP session. Keep this session independent
  // of normal tool calls, whose errors or idle closure can recycle the tool client.
  async resourceChannel(id, uri, { signal, onUpdate, onClose, ready, readOnce = false, assertCurrent } = {}) {
    const spec = this.store.getPrivate(id);
    if (this.closed || !spec?.enabled) throw clientError("MCP_SERVER_NOT_FOUND");
    const client = await this._create(spec);
    const invoke = (method, params) => client instanceof StdioMcpClient
      ? client.request("resources/" + method, params, client.timeoutMs, false, signal)
      : client.client[({ list: "listResources", read: "readResource", subscribe: "subscribeResource" })[method]](params, { signal, timeout: client.timeoutMs });
    let updated = false, disconnected = false, subscribed = false, resolved = null;
    const wake = () => { updated = true; resolved?.(); };
    const close = () => {
      wake();
      if (!subscribed) void client.close().catch(() => {});
    };
    signal?.addEventListener("abort", close, { once: true });
    client.onResourceUpdate = changed => { if (uri && changed === uri) wake(); };
    client.onResourceClose = () => { disconnected = true; onClose?.(); wake(); };
    try {
      signal?.throwIfAborted();
      await client.start();
      assertCurrent?.();
      if (readOnce && !client.supportsResourceRead && !uri) return [];
      if (readOnce ? !client.supportsResourceRead : !client.supportsResourceWatch) throw clientError("WATCH_CONNECTOR_EVENT");
      const uris = [], visited = new Set();
      let cursor;
      do {
        const page = await invoke("list", cursor ? { cursor } : {});
        if (!Array.isArray(page?.resources) || uris.length + page.resources.length > 1024) throw clientError("MCP_SERVER_RESPONSE_INVALID");
        for (const row of page.resources) if (typeof row.uri === "string" && row.uri.length <= 1024) uris.push(row.uri);
        cursor = page.nextCursor;
        if (cursor && (typeof cursor !== "string" || cursor.length > 1024 || visited.has(cursor))) throw clientError("MCP_SERVER_RESPONSE_INVALID");
        visited.add(cursor);
      } while (cursor);
      if (readOnce) {
        if (!uri) {
          const sanitized = scrub(uris, spec, client.secretValues, await this._currentSecrets(spec));
          assertCurrent?.();
          return uris.filter((resource, index) => sanitized[index] === resource);
        }
        if (!uris.includes(uri)) throw clientError("PAGE_SOURCE_ACCESS_DENIED");
        assertCurrent?.();
        const result = await invoke("read", { uri });
        const parts = result?.contents;
        if (parts?.length !== 1 || parts[0]?.uri !== uri || typeof parts[0].text !== "string"
          || Buffer.byteLength(parts[0].text) > 40 * 1024) throw clientError("MCP_SERVER_RESPONSE_INVALID");
        const data = JSON.parse(parts[0].text);
        const safe = scrub(data, spec, client.secretValues, await this._currentSecrets(spec));
        assertCurrent?.();
        return safe;
      }
      if (!uri || !onUpdate) return uri ? uris.includes(uri) : uris;
      if (!uris.includes(uri)) throw clientError("WATCH_CONNECTOR_EVENT");
      await invoke("subscribe", { uri });
      subscribed = true;
      ready?.();
      // A resource update is an invalidation. Coalesce invalidations during an active
      // read and fetch only the owner's listed URI, never an arbitrary notification URI.
      while (!signal.aborted && !client.closed && !disconnected) {
        if (!updated) await new Promise(resolve => { resolved = resolve; });
        resolved = null; if (signal.aborted || client.closed || disconnected) break;
        updated = false;
        const result = await invoke("read", { uri });
        const contents = result?.contents?.filter(item => item.uri === uri && typeof item.text === "string");
        if (!contents?.length) continue;
        const text = contents.map(item => item.text).join("\n").slice(0, 65536);
        let data;
        try { data = JSON.parse(text); } catch {}
        if (!data || typeof data !== "object" || Array.isArray(data)) data = { text };
        await onUpdate(scrub(data, spec, client.secretValues, await this._currentSecrets(spec)));
      }
    } finally {
      signal?.removeEventListener("abort", close);
      if (subscribed && !disconnected && client instanceof RemoteMcpClient) {
        await client.client.unsubscribeResource({ uri }, { timeout: 1000 }).catch(() => {});
      }
      await client.close(); resolved?.();
    }
  }
  async closeServer(id) {
    return this._serialize(id, async () => {
      const entry = this.clients.get(id);
      if (!entry) return;
      await entry.client.close();
      if (this.clients.get(id) === entry) this.clients.delete(id);
    });
  }
  async close() {
    this.closed = true;
    const failures = [];
    while (this.transitions.size > 0 || this.clients.size > 0) {
      const inFlight = [...this.transitions.values()];
      if (inFlight.length > 0) {
        await Promise.allSettled(inFlight);
      }
      const ids = [...this.clients.keys()];
      if (ids.length === 0) {
        if (this.transitions.size === 0) break;
        continue;
      }
      const results = await Promise.allSettled(ids.map(id => this.closeServer(id)));
      for (const result of results) {
        if (result.status === "rejected") failures.push(result.reason);
      }
      if (failures.length > 0 && this.transitions.size === 0) break;
    }
    if (failures.length > 0) throw failures[0];
  }
}
module.exports = {
  NativeMcpClientManager, StdioMcpClient, RemoteMcpClient, safeEnvironment,
  CALL_TIMEOUT_MS, MCP_PROGRESS_IDLE_TIMEOUT_MS, MAX_CALL_TOTAL_TIMEOUT_MS, CONSECUTIVE_TIMEOUT_THRESHOLD,
};
