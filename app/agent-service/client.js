"use strict";

const fs = require("node:fs");
const net = require("node:net");
const { performance } = require("node:perf_hooks");
const { randomUUID } = require("node:crypto");
const {
  assertPrivateDirectory,
  lstatIfExists,
  rejectSymlink,
  serviceError,
  validatePrivateFileStat,
} = require("./security");

const { executionTimeoutMs, isExecutionTimeoutMs } = require("../execution-timeout");
const { INSPIRATION_HISTORY_MAX_RESPONSE_BYTES } = require("./service-protocol-version");
const { BROWSER_PREVIEW_MAX_RESPONSE_BYTES } = require("./browser-use-protocol");
const { attachMcpArgumentValidation } = require("./mcp-argument-error");
const DEFAULT_TIMEOUT_MS = 2000;
const PROACTIVE_VERIFY_TIMEOUT_MS = 120_000;
const CLIENT_MAX_RESPONSE_BYTES = 64 * 1024;
const tokenCache = new Map();

function statIdentity(stat) {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}:${stat.mode}:${stat.uid}`;
}

function readClientToken(paths) {
  const dirStat = assertPrivateDirectory(paths.runtimeDir);
  const preStat = rejectSymlink(paths.tokenPath);
  if (preStat) {
    validatePrivateFileStat(preStat, paths.tokenPath);
    const cached = tokenCache.get(paths.tokenPath);
    const dirId = statIdentity(dirStat);
    const fileId = statIdentity(preStat);
    if (cached && cached.dirId === dirId && cached.fileId === fileId) {
      return cached.token;
    }
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(paths.tokenPath, flags);
    const opened = validatePrivateFileStat(fs.fstatSync(fd), paths.tokenPath);
    const token = fs.readFileSync(fd, "utf8").trim();
    const current = rejectSymlink(paths.tokenPath);
    if (!current || opened.dev !== current.dev || opened.ino !== current.ino) {
      tokenCache.delete(paths.tokenPath);
      throw serviceError("UNSAFE_TOKEN_CHANGED", "token 路径在读取期间被替换");
    }
    tokenCache.set(paths.tokenPath, { dirId: statIdentity(dirStat), fileId: statIdentity(current), token });
    if (tokenCache.size > 16) tokenCache.delete(tokenCache.keys().next().value);
    return token;
  } catch (error) {
    tokenCache.delete(paths.tokenPath);
    if (error.code === "ELOOP") throw serviceError("UNSAFE_SYMLINK", "拒绝 token symlink");
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function validateSocketStat(stat, target) {
  if (!stat?.isSocket()) throw serviceError("SERVICE_UNAVAILABLE", "Service socket 不可用");
  if (typeof process.getuid === "function" && stat.uid !== process.getuid()) {
    throw serviceError("UNSAFE_OWNER", `socket 不属于当前用户: ${target}`);
  }
  if ((stat.mode & 0o077) !== 0) throw serviceError("UNSAFE_PERMISSIONS", "Service socket 权限过宽");
  return stat;
}

function requestService(paths, request, options = {}) {
  if (options.signal?.aborted) {
    return Promise.reject(serviceError("REQUEST_ABORTED", "Service 请求已取消"));
  }
  try {
    assertPrivateDirectory(paths.runtimeDir);
  } catch (error) {
    return Promise.reject(error);
  }
  let socketStat;
  try {
    socketStat = validateSocketStat(rejectSymlink(paths.socketPath), paths.socketPath);
  } catch (error) {
    return Promise.reject(error);
  }
  // Auth reads may start the bundled CLI and let Codex refresh native tokens.
  // Keep ordinary control requests fast while allowing this bounded cold path.
  const authRead = ["auth.read", "runtime.account.auth.read", "profile.models.list"].includes(request.method);
  const pageCompile = typeof request.method === "string" && request.method.startsWith("page.");
  // Explicit legacy migration may wait for one macOS Keychain authorization.
  const migration = request.method === "service.mcpAuth.migrateKeychain";
  // Restricted runtime verification starts a native host and inspects several
  // metadata endpoints before replying; it does not submit a model turn.
  const runtimeVerification = request.method === "proactive.runtime.verify";
  const permissionRequest = request.method === "computer.permissions.request";
  const browserReopen = request.method === "browser.reopen_headed";
  const browserControl = ["browser.close", "browser.takeover", "browser.resume", "computer.session.close"].includes(request.method);
  const browserPreview = request.method === "browser.preview";
  const timeoutMs = executionTimeoutMs(options.timeoutMs, migration ? 65_000 : runtimeVerification ? PROACTIVE_VERIFY_TIMEOUT_MS
    : browserReopen ? 60_000 : permissionRequest ? 30_000 : (authRead || browserControl) ? 20_000
    : (pageCompile || browserPreview) ? 15_000 : DEFAULT_TIMEOUT_MS);
  if (!isExecutionTimeoutMs(timeoutMs)) return Promise.reject(serviceError("REQUEST_TIMEOUT_INVALID", "Invalid request timeout"));
  const maxResponseBytes = request.method === "inspiration.executions"
    ? INSPIRATION_HISTORY_MAX_RESPONSE_BYTES
    : request.method === "browser.preview" ? BROWSER_PREVIEW_MAX_RESPONSE_BYTES : CLIENT_MAX_RESPONSE_BYTES;
  const payload = {
    ...request,
    id: request.id || randomUUID(),
  };

  return new Promise((resolve, reject) => {
    const started = performance.now();
    let phase = "connect";
    const socket = net.createConnection(paths.socketPath);
    let settled = false;
    const chunks = [];
    let bufferedBytes = 0;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      socket.destroy();
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => finish(serviceError("REQUEST_ABORTED", "Service 请求已取消"));
    const timer = setTimeout(() => {
      const error = serviceError("REQUEST_TIMEOUT", `Service 请求在 ${timeoutMs}ms 内未响应`);
      error.serviceRequestDiagnostic = Object.freeze({ phase, timeoutMs,
        elapsedMs: Math.max(0, Math.round(performance.now() - started)), responseBytes: bufferedBytes });
      finish(error);
    }, timeoutMs === null ? 30_000 : timeoutMs);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    if (options.signal?.aborted) { onAbort(); return; }

    socket.on("connect", () => {
      const current = lstatIfExists(paths.socketPath);
      if (!current || current.dev !== socketStat.dev || current.ino !== socketStat.ino) {
        finish(serviceError("UNSAFE_SOCKET_CHANGED", "Service socket 在连接期间被替换"));
        return;
      }
      phase = "response";
      if (timeoutMs === null) clearTimeout(timer);
      socket.write(`${JSON.stringify(payload)}\n`);
    });
    socket.on("data", (chunk) => {
      chunks.push(chunk);
      bufferedBytes += chunk.length;
      if (bufferedBytes > maxResponseBytes) {
        finish(serviceError("RESPONSE_TOO_LARGE", "Service 响应超过上限"));
      }
    });
    socket.on("error", (error) => finish(error));
    socket.on("end", () => {
      if (settled) return;
      const buffered = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bufferedBytes);
      const newline = buffered.indexOf(0x0a);
      if (newline < 0) {
        finish(serviceError("INCOMPLETE_RESPONSE", "Service 在完整 JSONL 响应前断开"));
        return;
      }
      const trailing = buffered.subarray(newline + 1);
      if (trailing.includes(0x0a)) {
        finish(serviceError("MULTIPLE_RESPONSE_FRAMES", "Service 在单连接返回了多个响应帧"));
        return;
      }
      if (trailing.length > 0) {
        finish(serviceError("RESPONSE_TRAILING_DATA", "Service 响应含 JSONL 帧外数据"));
        return;
      }
      let response;
      try {
        response = JSON.parse(buffered.subarray(0, newline).toString("utf8"));
      } catch {
        finish(serviceError("MALFORMED_RESPONSE", "Service 返回了无效 JSON"));
        return;
      }
      if (response?.id !== payload.id) {
        // The server cannot echo an ID when it has not parsed a complete frame.
        // Keep this narrow transport-error exception separate from RPC replies:
        // a mismatched success/error with any actual ID must still be rejected.
        const frameErrors = {
          FRAME_TIMEOUT: "Service 请求帧接收超时，未获得请求结果",
          FRAME_TOO_LARGE: "Service 请求帧超过上限",
          INCOMPLETE_FRAME: "Service 请求帧未完整接收",
          MALFORMED_JSON: "Service 未能解析请求帧",
          MULTIPLE_REQUESTS: "Service 拒绝单连接中的多个请求帧",
        };
        const code = response?.id === null && response?.ok === false
          && typeof response.error?.code === "string" && Object.hasOwn(frameErrors, response.error.code) ? response.error.code : null;
        finish(serviceError(code || "RESPONSE_ID_MISMATCH", code ? frameErrors[code] : "Service 响应 id 不匹配"));
        return;
      }
      if (!response.ok) {
        const error = serviceError(response.error?.code || "SERVICE_ERROR", response.error?.message || "Service 请求失败");
        if (response.error?.systemIssue === "STORAGE_FULL") error.systemIssue = "STORAGE_FULL";
        if (["chat.send", "chat.send.accept"].includes(payload.method)) {
          if (response.error?.admissionAccepted === false) error.admissionAccepted = false;
          if (response.error?.receiptUncertain === true) error.receiptUncertain = true;
        }
        if (payload.method === "mcp.tool.call" && payload.params?.name === "mcp_server_call") {
          attachMcpArgumentValidation(error, response.error?.argumentValidation);
        }
        finish(error);
        return;
      }
      finish(null, response.result);
    });
    socket.on("close", () => {
      if (!settled) finish(serviceError("SERVICE_DISCONNECTED", "Service 未以完整响应结束连接"));
    });
  });
}

module.exports = { DEFAULT_TIMEOUT_MS, PROACTIVE_VERIFY_TIMEOUT_MS, readClientToken, requestService };
