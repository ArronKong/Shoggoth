"use strict";

const { AsyncLocalStorage } = require("node:async_hooks");
const { spawn } = require("node:child_process");
const path = require("node:path");
const {
  Client,
  StreamableHTTPClientTransport,
  SSEClientTransport,
  UnsupportedProtocolVersionError,
  ProtocolErrorCode,
  SdkHttpError,
  SdkError,
  SdkErrorCode,
} = require("@modelcontextprotocol/client");
const {
  endpointOf,
  boundedHttpResponse,
  validatedHeaders,
  validatedQueryCredentials,
} = require("./mcp-transport-utils");
const {
  createMcpRemoteArgumentRejection,
  isMcpRemoteArgumentRejection,
} = require("./mcp-argument-error");
const { serviceError, ensurePrivateDirectoryTree } = require("./security");
const { CONNECTOR_PUBLIC_MESSAGES } = require("../core/connector-errors");
const {
  officialSkillBridgeEnvironment,
  validateOfficialSkillBridgeCredentials,
} = require("./official-skill-mcp-launch");
const { OFFICIAL_SKILL_PUBLIC_MESSAGES } = require("../core/official-skill-connector-dto");
const {
  ticketmasterBridgeEnvironment,
  validateTicketmasterBridgeCredentials,
} = require("./ticketmaster-mcp-launch");
const {
  flightawareBridgeEnvironment,
  validateFlightawareBridgeCredentials,
} = require("./flightaware-mcp-launch");
const { GoogleWorkspaceCliClient, isGoogleWorkspaceCommand } = require("./google-workspace-cli");
const { isGeminiNotebookOAuth } = require("./gemini-notebook-oauth");

const PROTOCOL_VERSION = "2024-11-05";
// This revision is supported by the bundled SDK's explicit negotiation mode.
// Keep legacy servers on their existing handshake unless the peer rejects it.
const MODERN_PROTOCOL_VERSION = "2026-07-28";
const START_TIMEOUT_MS = 90_000;
// Only time spent waiting for a tool reply counts. Approvals happen outside
// these transports. A progressing call has no total wall-clock deadline.
const CALL_TIMEOUT_MS = 120_000;
const CONSECUTIVE_TIMEOUT_THRESHOLD = 3;
const callFailures = new WeakMap();
function callFailure(error, kind = "request") {
  callFailures.set(error, kind);
  return error;
}
function idleTimeout(sent) {
  return callFailure(
    sent
      ? clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用超时，结果未知，未自动重发")
      : clientError("MCP_SERVER_TIMEOUT", "MCP Server 调用超时"),
    "timeout",
  );
}
const MAX_STDOUT_BYTES = 1024 * 1024;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_TOOLS = 256;
const MAX_STARTUP_PREAMBLE_LINES = 64;
const MAX_STARTUP_PREAMBLE_BYTES = 16 * 1024;
const MAX_STDERR_BYTES = 8 * 1024;
const STDERR_FLUSH_WAIT_MS = 50;
const DOCKER_DAEMON_UNAVAILABLE_PATTERN =
  /(?:cannot connect to the docker daemon|is the docker daemon running|docker daemon is not running|failed to connect to the docker api|error during connect:.*(?:docker\.sock|dockerdesktoplinuxengine|docker_engine))/iu;
const DOCKER_IMAGE_UNAVAILABLE_PATTERN =
  /(?:pull access denied|manifest (?:for .+ not found|unknown)|repository does not exist or may require 'docker login')/iu;
const OFFICIAL_SESSION_UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

class BoundedUtf8RingBuffer {
  constructor(maxBytes = MAX_STDERR_BYTES) {
    this.maxBytes = maxBytes;
    this.chunks = [];
    this.bytes = 0;
    this.truncated = false;
  }
  push(chunk) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    if (!buf.length) return;
    if (buf.length >= this.maxBytes) {
      this.chunks = [Buffer.from(buf.subarray(buf.length - this.maxBytes))];
      this.bytes = this.maxBytes;
      this.truncated = true;
      return;
    }
    this.chunks.push(buf);
    this.bytes += buf.length;
    while (this.bytes > this.maxBytes && this.chunks.length > 0) {
      const overflow = this.bytes - this.maxBytes;
      const head = this.chunks[0];
      if (head.length <= overflow) {
        this.chunks.shift();
        this.bytes -= head.length;
      } else {
        this.chunks[0] = head.subarray(overflow);
        this.bytes -= overflow;
      }
      this.truncated = true;
    }
  }
  toString() {
    if (!this.chunks.length) return "";
    let combined =
      this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.bytes);
    if (this.truncated) {
      let start = 0;
      while (start < combined.length && (combined[start] & 0xc0) === 0x80) start += 1;
      if (start > 0) combined = combined.subarray(start);
    }
    return combined.toString("utf8");
  }
}

function clientError(code, message) {
  return serviceError(code, message);
}
function isInvalidParamsReply(message, requestId) {
  return (
    (typeof requestId === "number" || typeof requestId === "string") &&
    message?.id === requestId &&
    message.jsonrpc === "2.0" &&
    !Object.hasOwn(message, "method") &&
    !Object.hasOwn(message, "result") &&
    message.error?.code === ProtocolErrorCode.InvalidParams &&
    typeof message.error.message === "string"
  );
}
function safeEnvironment(source = process.env) {
  const result = {};
  for (const key of [
    "HOME",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "NO_PROXY",
    "PATH",
    "SSL_CERT_DIR",
    "SSL_CERT_FILE",
    "TMPDIR",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "HTTP_PROXY",
    "HTTPS_PROXY",
  ]) {
    if (typeof source[key] === "string" && !source[key].includes("\0")) result[key] = source[key];
  }
  return result;
}
function withChromeBrowserProfile(spec, paths) {
  const transport = spec.transport;
  if (
    transport?.kind !== "stdio-package" ||
    transport.registryType !== "npm" ||
    transport.identifier !== "chrome-devtools-mcp"
  )
    return transport;
  const args = transport.packageArgs || [];
  // An explicit profile, connection, temporary mode or Chrome configuration
  // belongs to the user. Only supply the managed connector's default profile.
  if (
    args.some((arg) =>
      /^(?:--(?:isolated|user-data-dir|userDataDir|auto-connect|autoConnect|browser-url|browserUrl|ws-endpoint|wsEndpoint|config|channel|executable-path|executablePath|chrome-arg|chromeArg|ignore-default-chrome-arg|ignoreDefaultChromeArg)(?:=|$)|-[uew])/u.test(
        arg,
      ),
    )
  )
    return transport;
  if (
    !paths?.userDataRoot ||
    !path.isAbsolute(paths.userDataRoot) ||
    !paths.trustedRoot ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(spec.id)
  ) {
    throw clientError("MCP_SERVER_PATH_INVALID", "MCP 浏览器资料目录无效");
  }
  // Browser credentials are durable local data, outside disposable caches and
  // the authority backup/restore payload (which resets connector authorization).
  const profile = path.join(paths.userDataRoot, "mcp-browser-profiles", spec.id);
  ensurePrivateDirectoryTree(profile, paths.trustedRoot);
  return {
    ...transport,
    packageArgs: [
      ...args,
      `--user-data-dir=${profile}`,
      "--isolated=false",
      "--chrome-arg=--restore-last-session",
    ],
  };
}
function boundedJson(value) {
  let text;
  try {
    text = JSON.stringify(value);
  } catch {
    throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 返回了无效 JSON");
  }
  if (typeof text !== "string")
    throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 返回了无效 JSON");
  if (Buffer.byteLength(text, "utf8") > MAX_RESPONSE_BYTES) {
    throw clientError("MCP_SERVER_RESPONSE_TOO_LARGE", "MCP Server 响应超过容量上限");
  }
  return JSON.parse(text);
}

class StdioMcpClient {
  constructor(spec, options = {}) {
    this.spec = spec;
    this.connectorSpec = options.connectorSpec || null;
    this.secretValues = options.secretValues || null;
    this.logger = options.logger || console;
    this.spawn = options.spawn || spawn;
    this.env = options.env || process.env;
    this.secretEnv = options.secretEnv || {};
    this.trustedEnv = options.trustedEnv || {};
    this.trustedOfficialBridge = options.trustedOfficialBridge === true;
    this.trustedTicketmasterBridge = options.trustedTicketmasterBridge === true;
    this.trustedFlightawareBridge = options.trustedFlightawareBridge === true;
    this.timeoutMs = options.readinessTimeoutMs || START_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.child = null;
    this.exitPromise = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.ready = null;
    this.closed = false;
    this.initialized = false;
    this.startupPreamble = [];
    this.startupPreambleLines = 0;
    this.startupPreambleBytes = 0;
    this.stderrBuffer = new BoundedUtf8RingBuffer(options.maxStderrBytes || MAX_STDERR_BYTES);
    this.stderrEnded = false;
    this.exitHandled = false;
  }
  _scrub(value) {
    const envelopes = [];
    if (this.secretValues) envelopes.push(this.secretValues);
    if (this.secretEnv && Object.keys(this.secretEnv).length)
      envelopes.push({ env: this.secretEnv });
    return scrub(value, this.connectorSpec || this.spec, ...envelopes);
  }
  scrubbedStderr() {
    return this._scrub(this.stderrBuffer.toString());
  }
  scrubbedStartupPreamble() {
    return this._scrub(this.startupPreamble.join("\n"));
  }
  _diagnostics() {
    const stderr = this.scrubbedStderr();
    const startupPreamble = this.scrubbedStartupPreamble();
    if (!stderr && !startupPreamble) return null;
    return { stderr, startupPreamble };
  }
  _error(code, message, diagnostics = null) {
    const error = clientError(code, message);
    if (diagnostics && (diagnostics.stderr || diagnostics.startupPreamble))
      error.diagnostics = diagnostics;
    return error;
  }
  _classifyStartupFailure(defaultCode, defaultMessage) {
    if (!this.initialized) {
      const stderr = this.scrubbedStderr();
      if (DOCKER_DAEMON_UNAVAILABLE_PATTERN.test(stderr)) {
        return {
          code: "MCP_DOCKER_DAEMON_UNAVAILABLE",
          message: CONNECTOR_PUBLIC_MESSAGES.MCP_DOCKER_DAEMON_UNAVAILABLE,
        };
      }
      if (DOCKER_IMAGE_UNAVAILABLE_PATTERN.test(stderr)) {
        return {
          code: "MCP_PACKAGE_IMAGE_UNAVAILABLE",
          message: CONNECTOR_PUBLIC_MESSAGES.MCP_PACKAGE_IMAGE_UNAVAILABLE,
        };
      }
    }
    return { code: defaultCode, message: defaultMessage };
  }
  _logDiagnostics(code, { exitCode = null, signal = null, reason = null } = {}) {
    if (this.closed) return;
    const diagnostics = this._diagnostics();
    const stderr = diagnostics?.stderr?.trim() || "";
    const preamble = diagnostics?.startupPreamble?.trim() || "";
    if (!stderr && !preamble) return;
    const meta = [code];
    if (reason) meta.push(`reason=${reason}`);
    if (exitCode !== null && exitCode !== undefined) meta.push(`exitCode=${exitCode}`);
    if (signal) meta.push(`signal=${signal}`);
    const parts = [`[mcp-stdio] ${meta.join(" ")}`];
    if (stderr) parts.push(`stderr=${stderr}`);
    if (preamble) parts.push(`preamble=${preamble}`);
    this.logger?.warn?.(parts.join(" | "));
  }
  _handleExit(exitCode, signal) {
    if (this.exitHandled || this.closed) return;
    this.exitHandled = true;
    const classified = this._classifyStartupFailure("MCP_SERVER_EXITED", "MCP Server 已退出");
    this._logDiagnostics(classified.code, { exitCode, signal });
    this._failAll(classified.code, classified.message, this._diagnostics());
  }
  start() {
    if (this.ready) return this.ready;
    this.ready = this._start();
    return this.ready;
  }
  async _start() {
    if (this.closed) throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭");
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
      throw clientError("MCP_SERVER_START_FAILED", "MCP Server 无法启动");
    }
    this.exitPromise = new Promise((resolve) => {
      this.child.once("exit", resolve);
      this.child.once("error", resolve);
    });
    this.child.stdin?.on("error", () => {});
    this.child.stdout.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this._consume(chunk));
    if (this.child.stderr) {
      this.child.stderr.on("data", (chunk) => this.stderrBuffer.push(chunk));
      this.child.stderr.once("end", () => {
        this.stderrEnded = true;
      });
    } else {
      this.stderrEnded = true;
    }
    this.child.on("error", () => {
      this._logDiagnostics("MCP_SERVER_START_FAILED", { reason: "spawn-error" });
      this._failAll("MCP_SERVER_START_FAILED", "MCP Server 启动失败", this._diagnostics());
    });
    this.child.on("exit", (exitCode, signal) => {
      if (this.closed) return;
      if (this.stderrEnded) {
        this._handleExit(exitCode, signal);
        return;
      }
      let settled = false;
      const finishExit = () => {
        if (settled) return;
        settled = true;
        clearTimeout(flushTimer);
        this.child?.stderr?.removeListener("end", finishExit);
        this.child?.removeListener("close", finishExit);
        this._handleExit(exitCode, signal);
      };
      const flushTimer = setTimeout(finishExit, STDERR_FLUSH_WAIT_MS);
      flushTimer.unref?.();
      this.child.stderr?.once("end", finishExit);
      this.child.once("close", finishExit);
    });
    const initialized = await this.request(
      "initialize",
      {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "shoggoth-extension-host", version: "1" },
      },
      this.timeoutMs,
      true,
    );
    if (
      !initialized ||
      typeof initialized !== "object" ||
      Array.isArray(initialized) ||
      typeof initialized.protocolVersion !== "string"
    ) {
      throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 初始化响应无效");
    }
    this.initialized = true;
    this.supportsResourceRead = !!initialized.capabilities?.resources;
    this.supportsResourceWatch = initialized.capabilities?.resources?.subscribe === true;
    this.notify("notifications/initialized", {});
    return this;
  }
  _consume(chunk) {
    if (this.closed) return;
    this.buffer += chunk;
    if (Buffer.byteLength(this.buffer, "utf8") > MAX_STDOUT_BYTES) {
      this._logDiagnostics("MCP_SERVER_RESPONSE_TOO_LARGE", { reason: "stdout-limit" });
      this._failAll(
        "MCP_SERVER_RESPONSE_TOO_LARGE",
        "MCP Server 输出超过容量上限",
        this._diagnostics(),
      );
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
      let validJsonRpc = true;
      try {
        message = JSON.parse(line);
      } catch {
        validJsonRpc = false;
      }
      if (
        validJsonRpc &&
        (!message ||
          typeof message !== "object" ||
          Array.isArray(message) ||
          message.jsonrpc !== "2.0")
      ) {
        validJsonRpc = false;
      }
      if (!validJsonRpc) {
        if (!this.initialized) {
          const lineBytes = Buffer.byteLength(line, "utf8");
          if (
            this.startupPreambleLines + 1 <= MAX_STARTUP_PREAMBLE_LINES &&
            this.startupPreambleBytes + lineBytes <= MAX_STARTUP_PREAMBLE_BYTES
          ) {
            this.startupPreambleLines += 1;
            this.startupPreambleBytes += lineBytes;
            this.startupPreamble.push(line);
            continue;
          }
        }
        this._logDiagnostics("MCP_SERVER_RESPONSE_INVALID", {
          reason: this.initialized ? "invalid-jsonrpc" : "preamble-limit-exceeded",
        });
        this._failAll(
          "MCP_SERVER_RESPONSE_INVALID",
          "MCP Server 输出不是 JSON-RPC",
          this._diagnostics(),
        );
        void this.close();
        return;
      }
      if (Object.hasOwn(message, "id") && Object.hasOwn(message, "method")) {
        this._write({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Client method not supported" },
        });
        continue;
      }
      if (!Object.hasOwn(message, "id")) {
        if (message.method === "notifications/progress") {
          const { progressToken, progress, total } = message.params ?? {};
          const request = this.pending.get(String(progressToken));
          if (
            request?.method === "tools/call" &&
            request.id === progressToken &&
            Number.isFinite(progress) &&
            progress > request.lastProgress &&
            (total === undefined || (Number.isFinite(total) && total >= progress))
          ) {
            request.lastProgress = progress;
            request.renew();
          }
        }
        if (message.method === "notifications/resources/updated")
          this.onResourceUpdate?.(message.params?.uri);
        continue;
      }
      const pending = this.pending.get(String(message.id));
      if (!pending) continue;
      this.pending.delete(String(message.id));
      // A reply belongs to one request. A broken frame or a dead process
      // still fails the transport through _failAll, above.
      const rejectReply = (error) =>
        pending.reject(pending.method === "tools/call" ? callFailure(error) : error);
      if (message.error) {
        if (pending.method === "tools/call" && isInvalidParamsReply(message, pending.id)) {
          rejectReply(createMcpRemoteArgumentRejection());
          continue;
        }
        // Only our validated bridge can report this private runtime condition.
        // A peer-controlled message never upgrades another MCP server's error.
        const trustedBusinessError =
          this.trustedOfficialBridge &&
          pending.method === "tools/call" &&
          message.error.code === -32000;
        const officialCode =
          trustedBusinessError &&
          typeof message.error.message === "string" &&
          Object.hasOwn(OFFICIAL_SKILL_PUBLIC_MESSAGES, message.error.message)
            ? message.error.message
            : null;
        if (
          trustedBusinessError &&
          message.error.message === "OFFICIAL_SKILL_OPERATION_UNCERTAIN"
        ) {
          rejectReply(
            clientError(
              "MCP_SERVER_RESULT_UNKNOWN",
              "MCP 调用结果未知，请先在服务商应用核实，未自动重发",
            ),
          );
        } else if (officialCode && pending.officialAccountCall) {
          // The account controller consumes official DTO codes. Business-tool
          // aliases such as MCP_AUTH_REQUIRED would erase the provider's cause.
          rejectReply(clientError(officialCode, OFFICIAL_SKILL_PUBLIC_MESSAGES[officialCode]));
        } else if (
          trustedBusinessError &&
          message.error.message === "OFFICIAL_SKILL_AUTH_REQUIRED"
        ) {
          rejectReply(
            clientError("MCP_AUTH_REQUIRED", "请先在 Shopify 连接器中连接个人 Shop 账号"),
          );
        } else if (
          trustedBusinessError &&
          message.error.message === "OFFICIAL_SKILL_DOORDASH_AUTH_REQUIRED"
        ) {
          rejectReply(clientError("MCP_AUTH_REQUIRED", "请先在 DoorDash 连接器中授权个人账号"));
        } else if (
          trustedBusinessError &&
          message.error.message === "OFFICIAL_SKILL_APPROVAL_REQUIRED"
        ) {
          rejectReply(
            clientError(
              "MCP_CONNECTOR_NOT_READY",
              "DoorDash 尚未允许此账号使用当前功能，请在连接器中核对使用资格或功能权限",
            ),
          );
        } else if (
          trustedBusinessError &&
          message.error.message === "OFFICIAL_SKILL_PURCHASE_REVIEW_REQUIRED"
        ) {
          rejectReply(
            clientError(
              "MCP_SERVER_REQUEST_INVALID",
              "订单需要重新预览并确认，或在官方结账页面完成",
            ),
          );
        } else if (
          trustedBusinessError &&
          message.error.message === "OFFICIAL_SKILL_SESSION_REQUIRED"
        ) {
          rejectReply(
            clientError(
              "OFFICIAL_SKILL_SESSION_REQUIRED",
              "支付需要有效的当前会话，请从助理会话重新发起",
            ),
          );
        } else if (officialCode) {
          rejectReply(clientError(officialCode, OFFICIAL_SKILL_PUBLIC_MESSAGES[officialCode]));
        } else if (
          this.trustedTicketmasterBridge &&
          pending.method === "tools/list" &&
          message.error.code === -32001 &&
          [
            "MCP_AUTH_REQUIRED",
            "TICKETMASTER_PYTHON_REQUIRED",
            "TICKETMASTER_RATE_LIMITED",
            "MCP_SERVER_CONNECTION_FAILED",
            "MCP_SERVER_RESPONSE_INVALID",
            "MCP_SERVER_RESPONSE_TOO_LARGE",
            "MCP_SERVER_TIMEOUT",
          ].includes(message.error.message)
        ) {
          rejectReply(clientError(message.error.message, message.error.message));
        } else if (
          this.trustedFlightawareBridge &&
          pending.method === "tools/list" &&
          message.error.code === -32001 &&
          [
            "MCP_AUTH_REQUIRED",
            "FLIGHTAWARE_PYTHON_REQUIRED",
            "FLIGHTAWARE_RATE_LIMITED",
            "FLIGHTAWARE_PLAN_REQUIRED",
            "MCP_SERVER_CONNECTION_FAILED",
            "MCP_SERVER_RESPONSE_INVALID",
            "MCP_SERVER_RESPONSE_TOO_LARGE",
            "MCP_SERVER_TIMEOUT",
          ].includes(message.error.message)
        ) {
          rejectReply(clientError(message.error.message, message.error.message));
        } else rejectReply(clientError("MCP_SERVER_CALL_FAILED", "MCP Server 调用失败"));
      } else {
        try {
          const result = boundedJson(message.result);
          if (
            pending.method === "initialize" &&
            result &&
            typeof result === "object" &&
            !Array.isArray(result) &&
            typeof result.protocolVersion === "string"
          ) {
            this.initialized = true;
          }
          pending.resolve(result);
        } catch (error) {
          rejectReply(error);
        }
      }
    }
  }
  _write(message) {
    if (this.closed || !this.child?.stdin?.writable) {
      throw clientError("MCP_SERVER_EXITED", "MCP Server 已退出");
    }
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }
  request(method, params, timeoutMs = CALL_TIMEOUT_MS, duringStart = false, signal = null) {
    if (signal?.aborted)
      return Promise.reject(
        callFailure(clientError("MCP_SERVER_CALL_FAILED", "MCP 调用已取消，未派发")),
      );
    if (this.closed) return Promise.reject(clientError("MCP_SERVER_EXITED", "MCP Server 已退出"));
    if (!duringStart && !this.ready)
      return Promise.reject(clientError("MCP_SERVER_START_FAILED", "MCP Server 尚未启动"));
    const id = this.nextId++;
    const tool = method === "tools/call";
    if (tool) params = { ...params, _meta: { ...params._meta, progressToken: id } };
    return new Promise((resolve, reject) => {
      let timer = null;
      const finish = (error, result) => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        if (error) reject(error);
        else resolve(result);
      };
      const onAbort = () => {
        if (!this.pending.delete(String(id))) return;
        try {
          this.notify("notifications/cancelled", { requestId: id });
        } catch {}
        finish(
          callFailure(
            clientError(
              "MCP_SERVER_RESULT_UNKNOWN",
              "MCP 调用已取消，需核实已派发操作的结果，未自动重发",
            ),
          ),
        );
      };
      const onTimeout = () => {
        if (!this.pending.delete(String(id))) return;
        if (tool) {
          try {
            this.notify("notifications/cancelled", { requestId: id, reason: "Request timed out" });
          } catch {}
          finish(idleTimeout(true));
          return;
        }
        const diagnostics = this._diagnostics();
        if (!this.initialized)
          this._logDiagnostics("MCP_SERVER_TIMEOUT", { reason: "startup-timeout" });
        finish(this._error("MCP_SERVER_TIMEOUT", "MCP Server 调用超时", diagnostics));
        void this.close();
      };
      const renew = () => {
        clearTimeout(timer);
        timer = setTimeout(onTimeout, timeoutMs);
        timer.unref?.();
      };
      if (timeoutMs !== null) renew();
      this.pending.set(String(id), {
        id,
        method,
        lastProgress: -1,
        renew,
        officialAccountCall:
          method === "tools/call" &&
          ["account_start", "account_status", "account_bind", "account_logout"].includes(
            params?.name,
          ),
        resolve: (result) => finish(null, result),
        reject: (error) => finish(error),
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        this._write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.pending.delete(String(id));
        finish(error);
      }
    });
  }
  notify(method, params) {
    this._write({ jsonrpc: "2.0", method, params });
  }
  _failAll(code, message, diagnostics = null) {
    this.onResourceClose?.();
    for (const pending of this.pending.values()) {
      pending.reject(this._error(code, message, diagnostics));
    }
    this.pending.clear();
  }
  async listTools() {
    await this.start();
    const tools = [];
    const cursors = new Set();
    let cursor = null;
    do {
      const result = await this.request(
        "tools/list",
        cursor === null ? {} : { cursor },
        this.timeoutMs,
      );
      if (
        !result ||
        typeof result !== "object" ||
        Array.isArray(result) ||
        !Array.isArray(result.tools) ||
        tools.length + result.tools.length > MAX_TOOLS ||
        (result.nextCursor !== undefined &&
          result.nextCursor !== null &&
          (typeof result.nextCursor !== "string" ||
            !result.nextCursor ||
            Buffer.byteLength(result.nextCursor, "utf8") > 1024 ||
            cursors.has(result.nextCursor)))
      ) {
        throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP Server 工具清单无效");
      }
      tools.push(...result.tools);
      cursor = result.nextCursor ?? null;
      if (cursor !== null) cursors.add(cursor);
    } while (cursor !== null);
    return boundedJson(tools);
  }
  async callTool(
    name,
    args,
    { assertCurrent, signal, officialSessionId, officialAccountAction } = {},
  ) {
    await this.start();
    assertCurrent?.();
    const params = { name, arguments: args };
    // This option comes from the owning execution scope, never tool arguments.
    // Keep it private to the validated official bridge; other peers do not get it.
    if (
      this.trustedOfficialBridge &&
      typeof officialSessionId === "string" &&
      OFFICIAL_SESSION_UUID.test(officialSessionId)
    ) {
      params._meta = { "shoggoth/official-session-id": officialSessionId };
    }
    if (this.trustedOfficialBridge && officialAccountAction === true) {
      params._meta = { ...params._meta, "shoggoth/official-account-action": true };
    }
    try {
      return boundedJson(
        await this.request("tools/call", params, this.callTimeoutMs, false, signal),
      );
    } catch (error) {
      if (["MCP_SERVER_TIMEOUT", "MCP_SERVER_EXITED"].includes(error?.code))
        throw clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用结果未知，未自动重发");
      throw error;
    }
  }
  async close() {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this._failAll("MCP_SERVER_EXITED", "MCP Server 已关闭");
    this.closePromise = (async () => {
      if (!this.child || this.child.exitCode !== null) return;
      const kill = (signal) => {
        if (process.platform !== "win32" && Number.isSafeInteger(this.child.pid)) {
          try {
            process.kill(-this.child.pid, signal);
            return;
          } catch {}
        }
        try {
          this.child.kill(signal);
        } catch {}
      };
      kill("SIGTERM");
      let timer;
      try {
        await Promise.race([
          this.exitPromise,
          new Promise((resolve) => {
            timer = setTimeout(() => {
              kill("SIGKILL");
              resolve();
            }, 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
      // Reap descendants even if the group leader exited first.
      if (process.platform !== "win32" && Number.isSafeInteger(this.child.pid)) {
        try {
          process.kill(-this.child.pid, "SIGKILL");
        } catch {}
      }
      if (this.child.exitCode === null && this.exitPromise) {
        let reapTimer;
        try {
          await Promise.race([
            this.exitPromise,
            new Promise((_, reject) => {
              reapTimer = setTimeout(
                () => reject(clientError("MCP_SERVER_STOP_UNCONFIRMED", "MCP 子进程退出尚未确认")),
                3000,
              );
            }),
          ]);
        } finally {
          clearTimeout(reapTimer);
        }
      }
    })();
    try {
      return await this.closePromise;
    } catch (error) {
      this.closePromise = null;
      throw error;
    }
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
    if (
      value instanceof UnsupportedProtocolVersionError &&
      Array.isArray(value.supported) &&
      value.supported.every((version) => typeof version === "string") &&
      value.supported.includes(MODERN_PROTOCOL_VERSION)
    )
      return true;
  }
  return false;
}
function sensitiveStrings(spec, ...envelopes) {
  const classification = require("./credential-classification").classificationFor(spec);
  const { mcpEnvelopeSensitiveValues } = require("./encrypted-secret-store");
  return [
    ...new Set(
      envelopes
        .filter(Boolean)
        .flatMap((envelope) =>
          mcpEnvelopeSensitiveValues(Buffer.from(JSON.stringify(envelope)), classification),
        ),
    ),
  ].sort((left, right) => right.length - left.length);
}
function scrub(value, spec, ...envelopes) {
  const strings = sensitiveStrings(spec, ...envelopes);
  // Replace in one pass so a short secret cannot rewrite a redaction marker
  // produced while masking another value.
  const pattern = strings.length
    ? new RegExp(
        strings.map((text) => text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|"),
        "gu",
      )
    : null;
  const visit = (item) => {
    if (typeof item === "string") return pattern ? item.replace(pattern, "[REDACTED]") : item;
    if (Array.isArray(item)) return item.map(visit);
    if (item && typeof item === "object")
      return Object.fromEntries(
        Object.entries(item).map(([key, entry]) => [visit(key), visit(entry)]),
      );
    return item;
  };
  return visit(value);
}
async function isEastmoneyApiKeyRejection(response, endpoint) {
  // The official MCP reports an unknown key as a challenge-free 403. Match
  // only its exact endpoint and observed JSON signature; never publish its body.
  if (
    endpoint.href !== "https://mxapi.eastmoney.com/mxds/mcp" ||
    (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() !==
      "application/json"
  )
    return false;
  try {
    return (await boundedHttpResponse(response).json())?.error === "密钥不存在，请联系业务人员处理";
  } catch {
    return false;
  }
}
async function isGeminiNotebookApiDisabled(response) {
  if (!(response.headers.get("content-type") || "").toLowerCase().startsWith("application/json"))
    return false;
  try {
    const { result } = await boundedHttpResponse(response.clone()).json();
    return (
      result?.isError === true &&
      Array.isArray(result.content) &&
      result.content.some(
        (part) =>
          part?.type === "text" &&
          /^Gemini Notebook API has not been used in project \d+ before or it is disabled\b/u.test(
            part.text,
          ),
      )
    );
  } catch {
    return false;
  }
}
class RemoteMcpClient {
  constructor(spec, options = {}) {
    this.spec = spec;
    this.endpoint = endpointOf(spec.transport.url);
    this.protocol = spec.transport.protocol;
    this.fetch = options.fetch || require("./mcp-http-fetch").getMcpFetch();
    this.headers = validatedHeaders(options.headers || {});
    this.query = validatedQueryCredentials(spec.transport, options.query);
    this.oauth = options.oauth;
    this.timeoutMs = options.readinessTimeoutMs || START_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.client = null;
    this.transport = null;
    this.ready = null;
    this.closed = false;
    // The SDK assigns the wire ID inside callTool. Bind its outgoing POST to
    // the caller, then use the ID for replies (including the shared SSE stream).
    this.callContext = new AsyncLocalStorage();
    this.inFlightCalls = new Map();
  }
  start() {
    if (this.closed) return Promise.reject(clientError("MCP_SERVER_EXITED", "MCP 连接已关闭"));
    if (!this.ready) this.ready = this._start();
    return this.ready;
  }
  async _fetch(input, init = {}, retried = false) {
    const target = endpointOf(input instanceof URL ? input.href : input.url || input);
    const sse = this.currentProtocol === "sse";
    if (
      target.origin !== this.endpoint.origin ||
      ((!sse || Object.keys(this.query).length) && target.href !== this.endpoint.href)
    )
      throw clientError("MCP_SERVER_URL_INVALID", "MCP HTTP 请求越过连接端点");
    const method = String(init.method || "GET").toUpperCase();
    let message;
    if (method === "POST") {
      if (typeof init.body !== "string" || Buffer.byteLength(init.body) > MAX_RESPONSE_BYTES)
        throw clientError("MCP_SERVER_REQUEST_INVALID", "MCP 请求无效或过大");
      try {
        message = JSON.parse(init.body);
      } catch {
        throw clientError("MCP_SERVER_REQUEST_INVALID", "MCP 请求不是 JSON");
      }
      if (Array.isArray(message))
        throw clientError("MCP_SERVER_REQUEST_INVALID", "MCP 批量派发未开放");
    }
    const business = message?.method === "tools/call";
    const call = business ? this.callContext.getStore() : null;
    const checkingAccount = call?.checkAccount === true;
    const headers = new Headers(init.headers);
    for (const [key, value] of Object.entries(this.headers)) headers.set(key, value);
    if (["oauth-dcr", "oauth-client"].includes(this.spec.auth?.kind)) {
      if (!this.oauth) throw clientError("MCP_AUTH_REQUIRED", "MCP 连接需要登录");
      for (const [key, value] of Object.entries(await this.oauth.authorization(this.spec.id)))
        headers.set(key, value);
    }
    if (business) {
      // Authorization can finish after the SDK has canceled or timed out.
      if (
        !call ||
        call.settled ||
        call.signal?.aborted ||
        this.closed ||
        call.sent ||
        message.id == null ||
        this.inFlightCalls.has(message.id) ||
        message.params?.name !== call.name ||
        JSON.stringify(message.params?.arguments || {}) !== call.args
      )
        throw clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用没有可重放的派发凭证");
      call.assertCurrent?.();
      call.requestId = message.id;
      this.inFlightCalls.set(message.id, call);
      call.sent = true;
    }
    let response;
    try {
      for (const [key, value] of Object.entries(this.query)) target.searchParams.set(key, value);
      response = await this.fetch(target, { ...init, headers, redirect: "manual" });
    } catch {
      throw clientError(
        business ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_CONNECTION_FAILED",
        business ? "MCP 调用结果未知，未自动重发" : "MCP 连接失败",
      );
    }
    if (method === "POST" && !this.firstPostObserved) {
      this.firstPostObserved = true;
      this.firstPostStatus = response.status;
    }
    if (response.status >= 300 && response.status < 400) {
      void response.body?.cancel().catch(() => {});
      throw clientError(
        business ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_URL_INVALID",
        "MCP HTTP 重定向已拒绝",
      );
    }
    if (
      checkingAccount &&
      response.status === 403 &&
      (await isGeminiNotebookApiDisabled(response))
    ) {
      void response.body?.cancel().catch(() => {});
      throw clientError(
        "MCP_GEMINI_NOTEBOOK_API_DISABLED",
        CONNECTOR_PUBLIC_MESSAGES.MCP_GEMINI_NOTEBOOK_API_DISABLED,
      );
    }
    // A gateway may refuse the client or network without offering authorization.
    // Do not turn that refusal into an inferred OAuth connection or discard its
    // credentials. An already dispatched business call still must not be replayed.
    if (response.status === 403 && !response.headers.get("www-authenticate")?.trim()) {
      let code =
        business && !checkingAccount ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_ACCESS_DENIED";
      if (
        !business &&
        this.spec.auth?.kind === "headers" &&
        headers.get("em_api_key") &&
        (await isEastmoneyApiKeyRejection(response, this.endpoint))
      )
        code = "MCP_API_KEY_INVALID";
      void response.body?.cancel().catch(() => {});
      throw clientError(code, CONNECTOR_PUBLIC_MESSAGES[code]);
    }
    if (response.status === 401 || response.status === 403) {
      await this.oauth?.noteUnauthorized?.(this.spec.id, response);
      void response.body?.cancel().catch(() => {});
      if (
        response.status === 401 &&
        !retried &&
        this.oauth &&
        ["oauth-dcr", "oauth-client"].includes(this.spec.auth?.kind)
      ) {
        try {
          await this.oauth.authorization(this.spec.id, { forceRefresh: true });
          // Only read-only negotiation/listing can be replayed. A tools/call is never sent twice.
          if (
            !business &&
            (!message || ["initialize", "server/discover", "tools/list"].includes(message.method))
          )
            return this._fetch(input, init, true);
        } catch (error) {
          // An interrupted refresh during a readiness check is not a sign-out.
          // Already dispatched business calls still have an unknown outcome.
          if (
            (!business || checkingAccount) &&
            Object.hasOwn(CONNECTOR_PUBLIC_MESSAGES, error?.code)
          ) {
            throw clientError(error.code, CONNECTOR_PUBLIC_MESSAGES[error.code]);
          }
        }
      }
      if (checkingAccount && response.status === 403)
        throw clientError(
          "MCP_SERVER_ACCESS_DENIED",
          CONNECTOR_PUBLIC_MESSAGES.MCP_SERVER_ACCESS_DENIED,
        );
      throw business && !checkingAccount
        ? clientError("MCP_SERVER_RESULT_UNKNOWN", "MCP 调用结果未知，未自动重发")
        : clientError("MCP_AUTH_REQUIRED", "MCP 连接需要重新登录或更新凭据");
    }
    if (call && !call.settled && response.status === 400) {
      call.jsonBadRequest =
        (response.headers.get("content-type") || "").split(";")[0].trim().toLowerCase() ===
        "application/json";
    }
    return boundedHttpResponse(response);
  }
  async _connect(protocol, negotiationMode = "legacy") {
    if (this.closed) throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭");
    this.currentProtocol = protocol;
    this.client = new Client(
      { name: "shoggoth-mcp-connectors", version: "1" },
      {
        capabilities: {},
        inputRequired: { autoFulfill: false },
        versionNegotiation: { mode: negotiationMode },
      },
    );
    if (this.onResourceUpdate) {
      this.client.setNotificationHandler("notifications/resources/updated", (msg) =>
        this.onResourceUpdate(msg.params.uri),
      );
      this.client.onclose = () => this.onResourceClose?.();
    }
    const config = {
      fetch: this._fetch.bind(this),
      onInsufficientScope: "throw",
      reconnectionOptions: { maxRetries: 0 },
    };
    const transport =
      protocol === "sse"
        ? new SSEClientTransport(this.endpoint, config)
        : new StreamableHTTPClientTransport(this.endpoint, config);
    this.transport = transport;
    // Connect preserves the transport's existing message observer. An SDK
    // exception with the same numeric code is insufficient evidence of a reply.
    transport.onmessage = (message) => {
      if (this.transport !== transport || !message || !Object.hasOwn(message, "id")) return;
      const call = this.inFlightCalls.get(message.id);
      if (
        !call ||
        call.responseObserved ||
        Object.hasOwn(message, "method") ||
        (!Object.hasOwn(message, "error") && !Object.hasOwn(message, "result"))
      )
        return;
      call.responseObserved = true;
      call.rejectedArguments = isInvalidParamsReply(message, call.requestId);
    };
    await this.client.connect(transport, { timeout: this.timeoutMs });
    this.supportsResourceRead = !!this.client.getServerCapabilities()?.resources;
    this.supportsResourceWatch = this.client.getServerCapabilities()?.resources?.subscribe === true;
    if (this.closed) {
      await this.client.close();
      throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭");
    }
  }
  async _start() {
    try {
      await this._connect(this.protocol);
    } catch (error) {
      await this.client?.close().catch(() => {});
      if (supportsModernHandshake(error)) {
        // Only continue a rejected handshake, once. Never retry a business call
        // or guess a newer revision when the peer did not explicitly offer it.
        try {
          await this._connect(this.protocol, { pin: MODERN_PROTOCOL_VERSION });
        } catch (modernError) {
          await this.client?.close().catch(() => {});
          throw (
            innerError(modernError) ||
            clientError("MCP_SERVER_CONNECTION_FAILED", "MCP 远程连接失败")
          );
        }
      } else if (
        !Object.keys(this.query).length &&
        this.protocol === "streamable-http" &&
        [400, 404, 405].includes(this.firstPostStatus) &&
        !innerError(error)
      ) {
        try {
          await this._connect("sse");
        } catch (fallbackError) {
          await this.client?.close().catch(() => {});
          throw (
            innerError(fallbackError) ||
            clientError("MCP_SERVER_CONNECTION_FAILED", "MCP 远程连接失败")
          );
        }
      } else
        throw innerError(error) || clientError("MCP_SERVER_CONNECTION_FAILED", "MCP 远程连接失败");
    }
    return this;
  }
  async listTools() {
    await this.start();
    const tools = [];
    const seen = new Set();
    let cursor;
    do {
      let result;
      try {
        result = await this.client.listTools(cursor ? { cursor } : {}, { timeout: this.timeoutMs });
      } catch (error) {
        throw innerError(error) || clientError("MCP_SERVER_CALL_FAILED", "MCP 工具清单读取失败");
      }
      if (
        !Array.isArray(result?.tools) ||
        tools.length + result.tools.length > MAX_TOOLS ||
        (result.nextCursor !== undefined &&
          result.nextCursor !== null &&
          (typeof result.nextCursor !== "string" ||
            !result.nextCursor ||
            result.nextCursor.length > 1024 ||
            seen.has(result.nextCursor)))
      )
        throw clientError("MCP_SERVER_RESPONSE_INVALID", "MCP 工具清单无效");
      tools.push(...result.tools);
      cursor = result.nextCursor;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return boundedJson(tools);
  }
  async callTool(name, args, { assertCurrent, signal, checkAccount = false } = {}) {
    await this.start();
    if (this.closed) throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭");
    if (signal?.aborted)
      throw callFailure(clientError("MCP_SERVER_CALL_FAILED", "MCP 调用已取消，未派发"));
    assertCurrent?.();
    const call = {
      name,
      args: JSON.stringify(args || {}),
      assertCurrent,
      signal,
      sent: false,
      checkAccount,
    };
    return this.callContext.run(call, async () => {
      try {
        return boundedJson(
          await this.client.callTool(
            { name, arguments: args },
            {
              signal,
              timeout: this.callTimeoutMs,
              resetTimeoutOnProgress: true,
              onprogress: () => {},
            },
          ),
        );
      } catch (error) {
        // Legacy HTTP transports put non-2xx bodies on the typed HTTP error.
        // A bare HTTP 400 or a JSON error for another request stays uncertain.
        let rejected = call.rejectedArguments;
        if (
          !call.responseObserved &&
          call.jsonBadRequest &&
          error instanceof SdkHttpError &&
          error.status === 400 &&
          typeof error.data?.text === "string" &&
          Buffer.byteLength(error.data.text) <= MAX_RESPONSE_BYTES
        ) {
          try {
            rejected = isInvalidParamsReply(JSON.parse(error.data.text), call.requestId);
          } catch {}
        }
        if (rejected) throw createMcpRemoteArgumentRejection();
        if (signal?.aborted)
          throw callFailure(
            call.sent
              ? clientError(
                  "MCP_SERVER_RESULT_UNKNOWN",
                  "MCP 调用已取消，需核实已派发操作的结果，未自动重发",
                )
              : clientError("MCP_SERVER_CALL_FAILED", "MCP 调用已取消，未派发"),
          );
        if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout)
          throw idleTimeout(call.sent);
        throw (
          innerError(error) ||
          clientError(
            call.sent ? "MCP_SERVER_RESULT_UNKNOWN" : "MCP_SERVER_CALL_FAILED",
            call.sent ? "MCP 调用结果未知，未自动重发" : "MCP 调用失败",
          )
        );
      } finally {
        call.settled = true;
        if (call.sent) this.inFlightCalls.delete(call.requestId);
      }
    });
  }
  async close() {
    this.closed = true;
    this.callContext.disable();
    await this.client?.close().catch(() => {});
  }
}
class NativeMcpClientManager {
  constructor(options = {}) {
    if (!options.store || typeof options.store.get !== "function")
      throw new TypeError("NativeMcpClientManager 需要 NativeMcpStore");
    this.store = options.store;
    this.spawn = options.spawn || spawn;
    this.env = options.env || process.env;
    this.secrets = options.secrets || null;
    this.packageLauncher = options.packageLauncher || null;
    this.oauth = options.oauth || null;
    this.fetch = options.fetch || require("./mcp-http-fetch").getMcpFetch();
    this.googleDesktopClient = options.googleDesktopClient;
    this.readinessTimeoutMs = options.readinessTimeoutMs || START_TIMEOUT_MS;
    this.callTimeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
    this.logger = options.logger || console;
    this.clients = new Map();
    this.closed = false;
    this.drainingClients = new Set();
    this.orderedCalls = new Map();
  }
  open() {
    if (this.clients.size || this.drainingClients.size || this.orderedCalls.size)
      throw clientError("MCP_SERVER_STOP_UNCONFIRMED", "MCP 子进程退出尚未确认");
    this.closed = false;
    return this;
  }
  setOAuth(oauth) {
    this.oauth = oauth;
  }
  _signature(spec) {
    return JSON.stringify([
      spec.transport || [spec.command, spec.args, spec.cwd],
      spec.auth,
      spec.secretRef,
      spec.enabled,
      spec.updatedAt,
    ]);
  }
  async _create(spec) {
    if (typeof this.store.prepareLaunch === "function") this.store.prepareLaunch(spec);
    let secret = {};
    if (this.secrets && spec.secretRef) {
      secret = await this.secrets.get(spec.secretRef);
      if (!secret) throw clientError("MCP_CREDENTIALS_LOCKED", "MCP 加密凭据缺失，请重新填写");
    }
    validateOfficialSkillBridgeCredentials(spec.transport, secret, { paths: this.store.paths });
    validateTicketmasterBridgeCredentials(spec.transport, secret);
    validateFlightawareBridgeCredentials(spec.transport, secret);
    validatedQueryCredentials(spec.transport, secret.query);
    let client;
    if (spec.transport?.kind === "remote")
      client = new RemoteMcpClient(spec, {
        fetch: this.fetch,
        headers: secret.headers,
        query: secret.query,
        oauth: this.oauth,
        readinessTimeoutMs: this.readinessTimeoutMs,
        callTimeoutMs: this.callTimeoutMs,
      });
    else if (isGoogleWorkspaceCommand(spec.transport?.command, spec.transport?.args)) {
      if (spec.secretRef || spec.auth?.kind !== "none")
        throw clientError("MCP_SECRET_INVALID", "Google Workspace uses the signed-in CLI account");
      client = new GoogleWorkspaceCliClient(spec.transport, {
        env: safeEnvironment(this.env),
        spawn: this.spawn,
        assertClient: this.googleDesktopClient
          ? async () => {
              if ((await this.googleDesktopClient.status()).workspaceNeedsSetup)
                throw clientError("MCP_AUTH_REQUIRED", "请使用当前的 Google OAuth 客户端重新授权");
            }
          : undefined,
      });
    } else {
      let launch = spec.transport?.kind === "stdio-command" ? spec.transport : spec;
      if (spec.transport?.kind === "stdio-package") {
        if (!this.packageLauncher)
          throw clientError("MCP_PACKAGE_RUNTIME_MISSING", "MCP 包运行时不可用");
        launch = await this.packageLauncher.prepare(
          withChromeBrowserProfile(spec, this.store.paths),
          { runtimeEnv: safeEnvironment(this.env), env: secret.env || {} },
        );
      }
      const env = secret.env || {};
      if (
        Object.entries(env).some(
          ([key, value]) =>
            !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) ||
            typeof value !== "string" ||
            value.includes("\0") ||
            value.length > 16384,
        )
      )
        throw clientError("MCP_SECRET_INVALID", "MCP 环境变量无效");
      const values = sensitiveStrings(spec, secret);
      if ((launch.args || []).some((arg) => values.some((value) => arg.includes(value))))
        throw clientError("MCP_SECRET_INVALID", "MCP 密钥不能出现在进程参数中");
      const officialEnv = officialSkillBridgeEnvironment(launch.command, launch.args, {
        paths: this.store.paths,
      });
      const ticketmasterEnv = ticketmasterBridgeEnvironment(launch.command, launch.args);
      const flightawareEnv = flightawareBridgeEnvironment(launch.command, launch.args);
      client = new StdioMcpClient(
        { ...launch, args: launch.args || [] },
        {
          spawn: this.spawn,
          env: this.env,
          secretEnv: env,
          trustedEnv: { ...officialEnv, ...ticketmasterEnv, ...flightawareEnv },
          connectorSpec: spec,
          secretValues: secret,
          logger: this.logger,
          trustedOfficialBridge: officialEnv.ELECTRON_RUN_AS_NODE === "1",
          trustedTicketmasterBridge: ticketmasterEnv.ELECTRON_RUN_AS_NODE === "1",
          trustedFlightawareBridge: flightawareEnv.ELECTRON_RUN_AS_NODE === "1",
          readinessTimeoutMs: this.readinessTimeoutMs,
          callTimeoutMs: this.callTimeoutMs,
        },
      );
    }
    client.secretValues = secret;
    return client;
  }
  async _clientFor(id) {
    if (this.closed) throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
    const spec = this.store.getPrivate?.(id) ?? this.store.get(id);
    if (!spec || !spec.enabled)
      throw clientError("MCP_SERVER_NOT_FOUND", "MCP Server 不存在或未启用");
    const signature = this._signature(spec);
    const existing = this.clients.get(id);
    if (existing?.closing) {
      await existing.closing;
      return this._clientFor(id);
    }
    if (existing?.signature === signature) return existing.promise;
    if (existing) {
      await this.closeServer(id);
      return this._clientFor(id);
    }
    const record = { id, signature, users: 0, timeouts: 0 };
    record.promise = this._create(spec).then((client) => {
      record.client = client;
      return client;
    });
    this.clients.set(id, record);
    try {
      return await record.promise;
    } catch (error) {
      if (this.clients.get(id) === record) this.clients.delete(id);
      throw error;
    }
  }
  async _readiness(client, { checkAccount = false } = {}) {
    const check = async () => {
      const tools = await client.listTools();
      // Google's public tool catalog does not verify access to the user's notebooks.
      if (checkAccount && isGeminiNotebookOAuth(client.spec)) {
        const result = await client.callTool(
          "list_notebooks",
          { pageSize: 1 },
          { signal: AbortSignal.timeout(this.readinessTimeoutMs), checkAccount: true },
        );
        if (result.isError)
          throw clientError("MCP_SERVER_PROBE_FAILED", "Google 未能读取笔记本列表");
      }
      return tools;
    };
    let timer;
    try {
      return await Promise.race([
        check(),
        new Promise((_, reject) => {
          timer = setTimeout(
            () => reject(clientError("MCP_SERVER_TIMEOUT", "MCP 就绪检查超时")),
            this.readinessTimeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  async _currentSecrets(spec) {
    const current =
      (spec?.id && (this.store.getPrivate?.(spec.id) ?? this.store.get(spec.id))) || spec;
    return this.secrets && current?.secretRef ? this.secrets.get(current.secretRef) : null;
  }
  async probe(spec) {
    const client = await this._create(spec);
    try {
      const result = await this._readiness(client);
      return scrub(result, spec, client.secretValues, await this._currentSecrets(spec));
    } finally {
      await client.close();
    }
  }
  async _use(id, action, { localResult = false, onResultSecrets = null } = {}) {
    const client = await this._clientFor(id);
    const record = this.clients.get(id);
    if (this.closed) throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
    if (!record || record.client !== client || record.closing)
      throw clientError("MCP_SERVER_EXITED", "MCP 连接已关闭");
    record.users++;
    try {
      const initialSpec = this.store.getPrivate?.(id) ?? this.store.get(id);
      const initialSecrets = onResultSecrets ? await this._currentSecrets(initialSpec) : null;
      const result = await action(client);
      record.timeouts = 0;
      const spec = this.store.getPrivate?.(id) ?? this.store.get(id);
      // The endpoint has returned a definitive result. A concurrent credential
      // rotation/read failure must not erase that execution fact. The caller
      // can withhold only its model copy until matching becomes available.
      let currentSecrets;
      try {
        currentSecrets = await this._currentSecrets(spec);
      } catch (error) {
        if (!localResult) throw error;
        onResultSecrets?.(null);
        return result;
      }
      if (onResultSecrets) {
        const { mcpEnvelopeSensitiveValues } = require("./encrypted-secret-store");
        const classification = require("./credential-classification").classificationFor(
          initialSpec,
        );
        onResultSecrets(
          [client.secretValues, initialSecrets, currentSecrets]
            .filter(Boolean)
            .flatMap((envelope) =>
              mcpEnvelopeSensitiveValues(Buffer.from(JSON.stringify(envelope)), classification),
            ),
        );
      }
      if (localResult) return result;
      return scrub(result, spec, client.secretValues, currentSecrets);
    } catch (error) {
      const kind = callFailures.get(error);
      if (kind === "timeout") {
        if (++record.timeouts >= CONSECUTIVE_TIMEOUT_THRESHOLD) record.retire = true;
        throw error;
      }
      if (kind === "request" || isMcpRemoteArgumentRejection(error)) {
        record.timeouts = 0;
        throw error;
      }
      // Google CLI calls use independent child processes. A declined or invalid
      // call must not interrupt an unrelated action waiting for user approval.
      if (client instanceof GoogleWorkspaceCliClient && error.code !== "MCP_SERVER_PATH_INVALID")
        throw error;
      if (client instanceof RemoteMcpClient && !record.closing) {
        // Stop admitting calls on a broken transport. Outstanding calls still
        // own their responses and must not be closed by the first failure.
        if (this.clients.get(id) === record) this.clients.delete(id);
        this.drainingClients.add(record);
      } else if (this.clients.get(id) === record) await this.closeServer(id);
      throw error;
    } finally {
      // Even a repeatedly silent connector may have another conversation
      // making progress. Do not kill a sibling or retry the uncertain call.
      if (--record.users === 0 && (record.retire || this.drainingClients.has(record))) {
        await this._closeRecord(record).catch(() => {});
      }
    }
  }
  async listTools(id, options) {
    return this._use(id, (client) => this._readiness(client, options));
  }
  async callTool(id, name, args, options) {
    const invoke = () =>
      this._use(id, (client) => client.callTool(name, args, options), {
        localResult: options?.localResult === true,
        onResultSecrets: options?.onResultSecrets,
      });
    if (this.closed) throw clientError("MCP_REGISTRY_CLOSED", "MCP 客户端管理器已关闭");
    if (!options?.orderKey) return invoke();

    // Keep dependent operations ordered across reconnects. Canceling a waiter
    // must neither dispatch it nor let the next waiter overtake the active call.
    const key = JSON.stringify([id, options.orderKey]);
    const { signal } = options;
    const canceled = () => clientError("MCP_SERVER_CALL_FAILED", "MCP 调用已取消，未派发");
    if (signal?.aborted) throw canceled();
    const previous = this.orderedCalls.get(key);
    const queue = previous || new Set();
    if (previous) {
      await new Promise((resolve, reject) => {
        const resume = () => {
          signal?.removeEventListener("abort", abort);
          resolve();
        };
        const abort = () => {
          queue.delete(resume);
          reject(canceled());
        };
        queue.add(resume);
        signal?.addEventListener("abort", abort, { once: true });
      });
    } else this.orderedCalls.set(key, queue);
    try {
      if (signal?.aborted) throw canceled();
      return await invoke();
    } finally {
      const next = queue.values().next().value;
      if (next) {
        queue.delete(next);
        next();
      } else this.orderedCalls.delete(key);
    }
  }
  // Resource notifications require a retained MCP session. Keep this session independent
  // of normal tool calls, whose errors or idle closure can recycle the tool client.
  async resourceChannel(
    id,
    uri,
    { signal, onUpdate, onClose, ready, readOnce = false, assertCurrent } = {},
  ) {
    const spec = this.store.getPrivate(id);
    if (this.closed || !spec?.enabled) throw clientError("MCP_SERVER_NOT_FOUND");
    const client = await this._create(spec);
    const invoke = (method, params) =>
      client instanceof StdioMcpClient
        ? client.request("resources/" + method, params, client.timeoutMs, false, signal)
        : client.client[
            { list: "listResources", read: "readResource", subscribe: "subscribeResource" }[method]
          ](params, { signal, timeout: client.timeoutMs });
    let updated = false,
      disconnected = false,
      subscribed = false,
      resolved = null;
    const wake = () => {
      updated = true;
      resolved?.();
    };
    const close = () => {
      wake();
      if (!subscribed) void client.close().catch(() => {});
    };
    signal?.addEventListener("abort", close, { once: true });
    client.onResourceUpdate = (changed) => {
      if (uri && changed === uri) wake();
    };
    client.onResourceClose = () => {
      disconnected = true;
      onClose?.();
      wake();
    };
    try {
      signal?.throwIfAborted();
      await client.start();
      assertCurrent?.();
      if (readOnce && !client.supportsResourceRead && !uri) return [];
      if (readOnce ? !client.supportsResourceRead : !client.supportsResourceWatch)
        throw clientError("WATCH_CONNECTOR_EVENT");
      const uris = [],
        visited = new Set();
      let cursor;
      do {
        const page = await invoke("list", cursor ? { cursor } : {});
        if (!Array.isArray(page?.resources) || uris.length + page.resources.length > 1024)
          throw clientError("MCP_SERVER_RESPONSE_INVALID");
        for (const row of page.resources)
          if (typeof row.uri === "string" && row.uri.length <= 1024) uris.push(row.uri);
        cursor = page.nextCursor;
        if (cursor && (typeof cursor !== "string" || cursor.length > 1024 || visited.has(cursor)))
          throw clientError("MCP_SERVER_RESPONSE_INVALID");
        visited.add(cursor);
      } while (cursor);
      if (readOnce) {
        if (!uri) {
          const sanitized = scrub(
            uris,
            spec,
            client.secretValues,
            await this._currentSecrets(spec),
          );
          assertCurrent?.();
          return uris.filter((resource, index) => sanitized[index] === resource);
        }
        if (!uris.includes(uri)) throw clientError("PAGE_SOURCE_ACCESS_DENIED");
        assertCurrent?.();
        const result = await invoke("read", { uri });
        const parts = result?.contents;
        if (
          parts?.length !== 1 ||
          parts[0]?.uri !== uri ||
          typeof parts[0].text !== "string" ||
          Buffer.byteLength(parts[0].text) > 40 * 1024
        )
          throw clientError("MCP_SERVER_RESPONSE_INVALID");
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
        if (!updated)
          await new Promise((resolve) => {
            resolved = resolve;
          });
        resolved = null;
        if (signal.aborted || client.closed || disconnected) break;
        updated = false;
        const result = await invoke("read", { uri });
        const contents = result?.contents?.filter(
          (item) => item.uri === uri && typeof item.text === "string",
        );
        if (!contents?.length) continue;
        const text = contents
          .map((item) => item.text)
          .join("\n")
          .slice(0, 65536);
        let data;
        try {
          data = JSON.parse(text);
        } catch {}
        if (!data || typeof data !== "object" || Array.isArray(data)) data = { text };
        await onUpdate(scrub(data, spec, client.secretValues, await this._currentSecrets(spec)));
      }
    } finally {
      signal?.removeEventListener("abort", close);
      if (subscribed && !disconnected && client instanceof RemoteMcpClient) {
        await client.client.unsubscribeResource({ uri }, { timeout: 1000 }).catch(() => {});
      }
      await client.close();
      resolved?.();
    }
  }
  _closeRecord(entry) {
    const { id } = entry;
    // Publish the transition before awaiting shutdown. A failed stop keeps
    // the old record, so we never launch a duplicate process.
    entry.closing ??= entry.promise
      .then((client) => client.close())
      .then(() => {
        if (this.clients.get(id) === entry) this.clients.delete(id);
        this.drainingClients.delete(entry);
      });
    return entry.closing;
  }
  async closeServer(id) {
    const entries = [...this.drainingClients].filter((entry) => entry.id === id);
    const active = this.clients.get(id);
    if (active) entries.push(active);
    await Promise.all(entries.map((entry) => this._closeRecord(entry)));
  }
  async close() {
    this.closed = true;
    const entries = [...this.clients.values(), ...this.drainingClients];
    const results = await Promise.allSettled(entries.map((entry) => this._closeRecord(entry)));
    const failed = results.find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  }
}
module.exports = { NativeMcpClientManager, StdioMcpClient, RemoteMcpClient, safeEnvironment };
