"use strict";

const { serviceError } = require("./security");

const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_PROVIDER_CATALOG_BYTES = 32 * 1024 * 1024;
const EVENT_CONNECT_TIMEOUT_MS = 1_000;
const error = (code, message) => serviceError(code, message);

async function readEvents(body, onEvent) {
  let buffer = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    buffer += chunk;
    let start = 0;
    for (const boundary of buffer.matchAll(/\r?\n\r?\n/gu)) {
      const frame = buffer.slice(start, boundary.index);
      start = boundary.index + boundary[0].length;
      if (frame.length > MAX_RESPONSE_BYTES) continue;
      const data = frame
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
    buffer = buffer.slice(start);
    if (buffer.length > MAX_RESPONSE_BYTES) return;
  }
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
    const timer = setTimeout(() => controller.abort(), options.timeoutMs || this.timeoutMs);
    timer.unref?.();
    if (options.signal) {
      if (options.signal.aborted) controller.abort();
      else
        options.signal.addEventListener("abort", () => controller.abort(), {
          once: true,
          signal: controller.signal,
        });
    }
    let response;
    try {
      response = await this.fetch(target, {
        method,
        redirect: "error",
        signal: controller.signal,
        headers: {
          Authorization: this.#authorization(),
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (response.status === 204) return { status: 204, data: null };
      // The native catalog includes models from hundreds of providers. Its
      // metadata has a separate budget from session messages and tool output.
      const isCatalog =
        response.ok &&
        method === "GET" &&
        ["/provider", "/config/providers"].includes(target.pathname);
      const byteLimit = isCatalog ? MAX_PROVIDER_CATALOG_BYTES : MAX_RESPONSE_BYTES;
      const reader = response.body?.getReader();
      const chunks = [];
      let size = 0;
      try {
        if (reader)
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > byteLimit) {
              controller.abort();
              if (isCatalog)
                throw error(
                  "RUNTIME_MODEL_CATALOG_TOO_LARGE",
                  "OpenCode provider catalog exceeds its size limit",
                );
              throw error("OPENCODE_HTTP_RESPONSE_TOO_LARGE", "OpenCode response exceeds limit");
            }
            chunks.push(value);
          }
      } finally {
        reader?.releaseLock();
      }
      let data;
      try {
        data = JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
      } catch {
        throw error("OPENCODE_HTTP_PROTOCOL_INVALID", "OpenCode returned invalid JSON");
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
      return { status: response.status, data };
    } catch (cause) {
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
