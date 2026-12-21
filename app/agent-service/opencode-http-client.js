"use strict";

const { serviceError } = require("./security");
const { JsonlFrameBuffer } = require("./jsonl-frame-buffer");
const {
  MESSAGE_BYTES,
  LARGE_RESULT_BYTES,
  MEDIA_BYTES,
  fitsToolResult,
} = require("./runtime-capacity");

const EVENT_CONNECT_TIMEOUT_MS = 1_000;
const error = (code, message) => serviceError(code, message);
const responseTooLarge = () =>
  error("OPENCODE_HTTP_RESPONSE_TOO_LARGE", "OpenCode response exceeds limit");

async function readEvents(body, onEvent) {
  // This feed supplies retry/idle hints only. A large notification from a
  // different session must not disconnect it. The authenticated history
  // requests remain authoritative for text, tools and terminal state.
  const frame = new JsonlFrameBuffer(MESSAGE_BYTES, responseTooLarge);
  let lineBytes = 0,
    lastByte,
    dropping = false;
  for await (const chunk of body) {
    let start = 0;
    while (start < chunk.length) {
      const newline = chunk.indexOf(10, start);
      const end = newline < 0 ? chunk.length : newline;
      lineBytes += end - start;
      if (end > start) lastByte = chunk[end - 1];
      const boundary = newline >= 0 && (lineBytes === 0 || (lineBytes === 1 && lastByte === 13));
      if (newline >= 0) lineBytes = 0;
      const next = newline < 0 ? end : end + 1;
      if (!boundary) {
        if (!dropping && frame.length + next - start > MESSAGE_BYTES) {
          dropping = true;
          frame.clear();
        }
        if (!dropping) frame.append(chunk.subarray(start, next));
        start = next;
        continue;
      }
      start = next;
      if (dropping) {
        dropping = false;
        continue;
      }
      const data = frame
        .take()
        .toString("utf8")
        .split(/\r?\n/u)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /u, ""))
        .join("\n");
      if (!data) continue;
      let event;
      try {
        event = JSON.parse(data);
      } catch {
        continue;
      }
      onEvent(event);
    }
  }
}

// Only a single native message can borrow the media budget. Count bytes
// from actual file parts, never tool arguments, model text or arbitrary URLs.
function historyMedia(message) {
  if (!Array.isArray(message?.parts)) return [];
  return message.parts.flatMap((part) => {
    if (part?.type === "file") return [part];
    if (part?.type === "tool" && Array.isArray(part.state?.attachments))
      return part.state.attachments;
    return [];
  });
}

class OpenCodeHttpClient {
  constructor(options = {}) {
    if (
      typeof options.url !== "string" ||
      !/^http:\/\/127\.0\.0\.1:\d+$/u.test(options.url) ||
      typeof options.password !== "string" ||
      options.password.length < 32 ||
      (typeof options.fetch !== "function" && options.fetch !== undefined)
    ) {
      throw error("OPENCODE_HTTP_OPTIONS_INVALID", "OpenCode HTTP client options are invalid");
    }
    this.url = options.url;
    this.password = options.password;
    this.fetch = options.fetch || globalThis.fetch;
    this.timeoutMs = options.timeoutMs || 15_000;
  }

  #authorization() {
    return `Basic ${Buffer.from(`opencode:${this.password}`).toString("base64")}`;
  }

  async observeEvents(onEvent, signal) {
    const connection = new AbortController();
    const timer = setTimeout(() => connection.abort(), EVENT_CONNECT_TIMEOUT_MS);
    timer.unref?.();
    try {
      const response = await this.fetch(new URL("/event", this.url), {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.any([signal, connection.signal]),
        headers: { Authorization: this.#authorization(), Accept: "text/event-stream" },
      });
      if (
        !response.ok ||
        !response.body ||
        !/^text\/event-stream(?:\s*;|$)/iu.test(response.headers.get("content-type") ?? "")
      ) {
        connection.abort();
        return false;
      }
      void readEvents(response.body, onEvent).catch(() => {});
      return true;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  async request(method, route, body, options = {}) {
    if (
      !new Set(["GET", "POST", "PUT", "PATCH", "DELETE"]).has(method) ||
      typeof route !== "string" ||
      !route.startsWith("/") ||
      route.startsWith("//") ||
      route.includes("\0") ||
      route.includes("#")
    ) {
      throw error("OPENCODE_HTTP_ROUTE_INVALID", "OpenCode HTTP route is invalid");
    }
    const target = new URL(route, this.url);
    if (target.origin !== this.url)
      throw error("OPENCODE_HTTP_ROUTE_INVALID", "OpenCode route escaped loopback");
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, options.timeoutMs || this.timeoutMs);
    timer.unref?.();
    const signal = options.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    let response;
    try {
      response = await this.fetch(target, {
        method,
        redirect: "error",
        signal,
        headers: {
          Authorization: this.#authorization(),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.status === 204) return { status: 204, data: null };
      if (options.poll && method === "GET" && response.status >= 500) {
        throw error("RUNTIME_CONNECTION_LOST", "OpenCode polling endpoint unavailable");
      }
      const read = response.ok && method === "GET";
      const isCatalog = read && ["/provider", "/config/providers"].includes(target.pathname);
      const history = read && /^\/session\/[^/]+\/message$/u.test(target.pathname);
      const single = read && /^\/session\/[^/]+\/message\/[^/]+$/u.test(target.pathname);
      const media = single || (history && target.searchParams.get("limit") === "1");
      const byteLimit = media
        ? MEDIA_BYTES
        : history || isCatalog
          ? LARGE_RESULT_BYTES
          : MESSAGE_BYTES;
      const reader = response.body?.getReader();
      const buffer = new JsonlFrameBuffer(byteLimit, () => {
        controller.abort();
        return isCatalog
          ? error(
              "RUNTIME_MODEL_CATALOG_TOO_LARGE",
              "OpenCode provider catalog exceeds its size limit",
            )
          : responseTooLarge();
      });
      try {
        if (reader)
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            buffer.append(value);
          }
      } finally {
        reader?.releaseLock();
      }
      const size = buffer.length;
      let data;
      try {
        data = JSON.parse(buffer.take().toString("utf8"));
      } catch {
        if (size > LARGE_RESULT_BYTES) throw responseTooLarge();
        throw error("OPENCODE_HTTP_PROTOCOL_INVALID", "OpenCode returned invalid JSON");
      }
      if (size > LARGE_RESULT_BYTES) {
        const message = single ? data : Array.isArray(data) && data.length === 1 ? data[0] : null;
        if (!fitsToolResult(size, historyMedia(message))) throw responseTooLarge();
      }
      if (!response.ok && !options.accept?.includes(response.status)) {
        throw error(
          response.status === 401
            ? "RUNTIME_AUTH_REQUIRED"
            : response.status === 404
              ? "OPENCODE_NOT_FOUND"
              : response.status >= 500
                ? "RUNTIME_CONNECTION_LOST"
                : "OPENCODE_HTTP_REJECTED",
          `OpenCode request failed (${response.status})`,
        );
      }
      const cursor = history && response.headers?.get("x-next-cursor");
      if (cursor && (cursor.length > 4096 || !cursor.isWellFormed())) {
        throw error("OPENCODE_HTTP_PROTOCOL_INVALID", "OpenCode history cursor is invalid");
      }
      return { status: response.status, data, ...(history ? { historyBytes: size, cursor } : {}) };
    } catch (cause) {
      if (options.poll && method === "GET" && timedOut && !options.signal?.aborted) {
        throw error("OPENCODE_POLL_TIMEOUT", "OpenCode status read timed out");
      }
      if (
        cause?.code?.startsWith?.("OPENCODE_") ||
        cause?.code === "RUNTIME_MODEL_CATALOG_TOO_LARGE" ||
        cause?.code === "RUNTIME_AUTH_REQUIRED" ||
        cause?.code === "RUNTIME_CONNECTION_LOST"
      )
        throw cause;
      throw error("RUNTIME_CONNECTION_LOST", "OpenCode HTTP connection failed");
    } finally {
      clearTimeout(timer);
      try {
        await response?.body?.cancel?.();
      } catch {}
    }
  }
}

module.exports = { OpenCodeHttpClient };
