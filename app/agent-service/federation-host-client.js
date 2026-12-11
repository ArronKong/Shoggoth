"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const { FEDERATION_RUN_ERROR_CODES } = require("../federation-run-error");
const {
  FEDERATION_MAX_FRAME_BYTES,
  FEDERATION_PROTOCOL_VERSION,
  isPublicExternalInspirationError,
  validateFederationParams,
  validateFederationResult,
} = require("../federation-host-protocol");
const { canonicalExternalMethod } = require("../external-inspiration-protocol");
const {
  assertPrivateDirectory,
  lstatIfExists,
  rejectSymlink,
  serviceError,
  validatePrivateFileStat,
} = require("./security");

const DEFAULT_TIMEOUT_MS = 5_000;
const PUBLIC_HOST_CODES = new Set([
  ...Object.keys(require("../core/apple-device-contract").APPLE_DEVICE_PUBLIC_MESSAGES),
  ...FEDERATION_RUN_ERROR_CODES,
  "APP_HOST_UNAVAILABLE",
  "BACKEND_UNAVAILABLE",
  "AGENT_NOT_FOUND",
  "AGENT_CONFIRMED_MISSING",
  "AGENT_OPERATION_FAILED",
  "AGENT_RUN_TIMEOUT",
  "FEDERATION_OPERATION_CONFLICT",
  "MCP_CONNECTION_HOST_UNAVAILABLE",
  "MCP_CONNECTION_OWNER_UNCONFIRMED",
  "MODEL_PROJECTION_OWNER_UNCONFIRMED",
  "MCP_CONNECTION_ACK_UNKNOWN",
  "MCP_CONNECTION_ACK_CAPACITY",
  "FEDERATION_RESPONSE_INVALID",
  "FEDERATION_TASK_NOT_FOUND",
  "FEDERATION_TASK_STATE_CONFLICT",
  "FEDERATION_COMMIT_UNCERTAIN",
  "APP_MANAGE_RESOURCE_CHANGED",
  "APP_MANAGE_OUTCOME_UNKNOWN",
  "APP_MANAGE_CAPACITY",
  "APP_MANAGE_OPERATION_UNSUPPORTED",
  "APP_STATE_CURSOR_INVALID",
  "APP_STATE_CURSOR_EXPIRED",
  "APP_STATE_RESPONSE_TOO_LARGE",
]);

function readHostToken(paths) {
  assertPrivateDirectory(paths.runtimeDir);
  let fd;
  try {
    fd = fs.openSync(
      paths.federationTokenPath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
    );
    const opened = validatePrivateFileStat(fs.fstatSync(fd), paths.federationTokenPath);
    if (!Number.isSafeInteger(opened.size) || opened.size < 20 || opened.size > 256) {
      throw serviceError("APP_HOST_UNAVAILABLE", "app_host_unavailable");
    }
    const token = fs.readFileSync(fd, "utf8").trim();
    const current = rejectSymlink(paths.federationTokenPath);
    if (
      !current ||
      opened.dev !== current.dev ||
      opened.ino !== current.ino ||
      !/^[A-Za-z0-9_-]{40,64}$/u.test(token)
    ) {
      throw serviceError("APP_HOST_UNAVAILABLE", "app_host_unavailable");
    }
    return token;
  } catch {
    throw serviceError("APP_HOST_UNAVAILABLE", "app_host_unavailable");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

function socketIdentity(paths) {
  let stat;
  try {
    assertPrivateDirectory(paths.runtimeDir);
    stat = rejectSymlink(paths.federationSocketPath);
  } catch {
    throw serviceError("APP_HOST_UNAVAILABLE", "app_host_unavailable");
  }
  if (
    !stat?.isSocket() ||
    (typeof process.getuid === "function" && stat.uid !== process.getuid()) ||
    (stat.mode & 0o077) !== 0
  ) {
    throw serviceError("APP_HOST_UNAVAILABLE", "app_host_unavailable");
  }
  return stat;
}

class FederationHostClient {
  constructor(options = {}) {
    if (
      !options.paths?.runtimeDir ||
      !options.paths?.federationSocketPath ||
      !options.paths?.federationTokenPath
    )
      throw new TypeError("FederationHostClient 需要 paths");
    this.paths = options.paths;
    this._customTimeout = options.timeoutMs !== undefined;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 30_000) {
      throw new TypeError("FederationHostClient timeout 无效");
    }
  }

  request(method, params, options = {}) {
    if (!validateFederationParams(method, params)) {
      return Promise.reject(serviceError("APP_HOST_INVALID_REQUEST", "app_host_invalid_request"));
    }
    const signal = ["apple.device.invoke", "agent.run"].includes(method) ? options.signal : null;
    if (signal?.aborted)
      return Promise.reject(
        serviceError(
          method === "agent.run" ? "AGENT_OPERATION_FAILED" : "APPLE_DEVICE_CANCELED",
          "操作已取消",
        ),
      );
    let token;
    let before;
    try {
      token = readHostToken(this.paths);
      before = socketIdentity(this.paths);
    } catch (error) {
      return Promise.reject(error);
    }
    const id = crypto.randomUUID();
    // 灵感与群聊的外部执行方法同形，按规范名统一超时与「变更」语义。
    const externalMethod = canonicalExternalMethod(method);
    const external = externalMethod !== null;
    const appleWrite = method === "apple.device.invoke" && params.operationId !== null;
    const externalMutation =
      appleWrite ||
      method === "app.manage" ||
      method === "mcp.connection.ack" ||
      (external && externalMethod !== "inspiration.external.get");
    const timeoutMs =
      method === "apple.device.invoke"
        ? params.operation === "requestAccess"
          ? null
          : 35_000
        : method === "group.external.metadata"
          ? Math.min(this.timeoutMs, 2000)
          : method === "agent.run"
            ? params.timeoutMs == null || params.timeoutMs === 0
              ? null
              : params.timeoutMs + 2_000
            : ["federation.run", "federation.message"].includes(method)
              ? 260_000
              : !this._customTimeout &&
                  (externalMethod === "inspiration.external.prepare" ||
                    method === "group.external.models")
                ? 30_000
                : !this._customTimeout &&
                    ["app.state.read", "app.manage", "mcp.connection.ack"].includes(method)
                  ? 30_000
                  : // A directory read includes backend readiness and then live profile
                    // defaults. Their separate bounded probes can exceed the 5s IPC default.
                    !this._customTimeout &&
                      [
                        "agent.list",
                        "agent.get",
                        "mcp.connection.owner",
                        "model.projection.owner",
                      ].includes(method)
                    ? 15_000
                    : !this._customTimeout &&
                        ["inspiration.external.respond", "inspiration.external.cancel"].includes(
                          externalMethod,
                        )
                      ? 15_000
                      : this.timeoutMs;
    const payload = `${JSON.stringify({
      id,
      token,
      version: FEDERATION_PROTOCOL_VERSION,
      method,
      params,
    })}\n`;
    token = null;
    if (Buffer.byteLength(payload, "utf8") > FEDERATION_MAX_FRAME_BYTES) {
      return Promise.reject(serviceError("APP_HOST_INVALID_REQUEST", "app_host_invalid_request"));
    }
    return new Promise((resolve, reject) => {
      const socket = net.createConnection(this.paths.federationSocketPath);
      let settled = false;
      let sent = false;
      let buffered = Buffer.alloc(0);
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        socket.destroy();
        if (error) reject(error);
        else resolve(value);
      };
      const onAbort = () =>
        finish(
          serviceError(
            method === "agent.run"
              ? sent
                ? "FEDERATION_COMMIT_UNCERTAIN"
                : "AGENT_OPERATION_FAILED"
              : appleWrite && sent
                ? "APPLE_DEVICE_WRITE_UNCERTAIN"
                : "APPLE_DEVICE_CANCELED",
            "操作已取消，请核对已派发操作的结果",
          ),
        );
      const timer = setTimeout(
        () =>
          finish(
            serviceError(
              method.includes("create") ||
                method.includes("update") ||
                method.includes("delete") ||
                method.includes("write") ||
                method === "agent.run" ||
                ["federation.run", "federation.message", "federation.task.cancel"].includes(
                  method,
                ) ||
                externalMutation
                ? "FEDERATION_COMMIT_UNCERTAIN"
                : "APP_HOST_UNAVAILABLE",
              "app_host_timeout",
            ),
          ),
        timeoutMs === null ? 30_000 : timeoutMs,
      );
      socket.on("connect", () => {
        const current = lstatIfExists(this.paths.federationSocketPath);
        if (!current || current.dev !== before.dev || current.ino !== before.ino) {
          finish(serviceError("APP_HOST_UNAVAILABLE", "app_host_changed"));
          return;
        }
        if (timeoutMs === null) clearTimeout(timer);
        sent = true;
        socket.write(payload);
      });
      socket.on("data", (chunk) => {
        buffered = Buffer.concat([buffered, chunk]);
        if (buffered.length > FEDERATION_MAX_FRAME_BYTES) {
          finish(
            serviceError(
              method === "app.manage" && sent
                ? "FEDERATION_COMMIT_UNCERTAIN"
                : "FEDERATION_RESPONSE_INVALID",
              "federation_response_invalid",
            ),
          );
        }
      });
      const unavailable = () =>
        serviceError(
          externalMutation && sent ? "FEDERATION_COMMIT_UNCERTAIN" : "APP_HOST_UNAVAILABLE",
          "app_host_unavailable",
        );
      socket.on("error", () => finish(unavailable()));
      socket.on("end", () => {
        if (settled) return;
        const newline = buffered.indexOf(0x0a);
        if (newline < 0 || newline !== buffered.length - 1) {
          finish(
            externalMutation && sent && buffered.length === 0
              ? unavailable()
              : serviceError(
                  method === "app.manage" && sent
                    ? "FEDERATION_COMMIT_UNCERTAIN"
                    : "FEDERATION_RESPONSE_INVALID",
                  "federation_response_invalid",
                ),
          );
          return;
        }
        let response;
        try {
          response = JSON.parse(buffered.subarray(0, newline).toString("utf8"));
        } catch {
          finish(
            serviceError(
              method === "app.manage" && sent
                ? "FEDERATION_COMMIT_UNCERTAIN"
                : "FEDERATION_RESPONSE_INVALID",
              "federation_response_invalid",
            ),
          );
          return;
        }
        if (!response || response.id !== id || typeof response.ok !== "boolean") {
          finish(
            serviceError(
              method === "app.manage" && sent
                ? "FEDERATION_COMMIT_UNCERTAIN"
                : "FEDERATION_RESPONSE_INVALID",
              "federation_response_invalid",
            ),
          );
          return;
        }
        if (response.ok !== true) {
          const code =
            PUBLIC_HOST_CODES.has(response.error?.code) ||
            ((external || method.startsWith("group.")) &&
              isPublicExternalInspirationError(response.error?.code))
              ? response.error.code
              : "AGENT_OPERATION_FAILED";
          finish(serviceError(code, code));
          return;
        }
        if (!validateFederationResult(method, response.result, params)) {
          finish(
            serviceError(
              method === "app.manage" && sent
                ? "FEDERATION_COMMIT_UNCERTAIN"
                : "FEDERATION_RESPONSE_INVALID",
              "federation_response_invalid",
            ),
          );
          return;
        }
        finish(null, structuredClone(response.result));
      });
      socket.on("close", () => {
        if (!settled) finish(unavailable());
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }
}

module.exports = { DEFAULT_TIMEOUT_MS, FederationHostClient };
