// OpenCode's supported chat.headers hook binds the native session identity.
// Only that owned process's tagged model fetch is transformed; the original
// fetch retains its destination, authentication, cancellation and response.
import { setTimeout as sleep } from "node:timers/promises";

const HEADER = "x-shoggoth-local-model-session";
const MAX_BYTES = 64 * 1024 * 1024;
const RETRY_DELAYS = [200, 600];
const TRANSIENT = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EAGAIN", "EBUSY",
  "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT",
  "ConnectionClosed", "SocketClosed", "SECRET_MODEL_GATEWAY_BUSY", "SECRET_MODEL_PROJECTION_STALE",
  "SECRET_MODEL_CONNECTION_FAILED", "SECRET_MODEL_RESPONSE_INTERRUPTED"]);
const SUPPORTED = new Set(["@ai-sdk/openai", "@ai-sdk/openai-compatible", "@ai-sdk/anthropic", "@ai-sdk/google"]);
const UNAVAILABLE = "SECRET_MODEL_PROJECTION_UNAVAILABLE";
const fail = reason => { throw Object.assign(new Error(reason ? `${UNAVAILABLE}:${reason}` : UNAVAILABLE), { code: UNAVAILABLE }); };

function blocked(reason, retries) {
  // A rejected fetch or 5xx would let the SDK replay the native turn. Keep
  // the stable error identity, but report the local cause separately.
  return new Response(JSON.stringify({ error: { type: "invalid_request_error", code: UNAVAILABLE,
    message: UNAVAILABLE, projection: { reason, retries } } }),
  { status: 400, headers: { "content-type": "application/json" } });
}

async function projectOnce(original, endpoint, request, signal, retry) {
  // Allow the local media processor its own 120s deadline.
  const timeout = AbortSignal.timeout(150_000);
  const localSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response;
  try {
    response = await original(`${endpoint}/project`, { method: "POST", redirect: "error",
      headers: { "content-type": "application/json", connection: "close",
        ...(retry ? { "x-shoggoth-projection-retry": retry } : {}) },
      signal: localSignal, body: request });
    if (!response.ok) {
      // The gateway uses 503 for permanent rejections too. Only a specific,
      // transient cause can authorize another attempt.
      const reason = response.headers.get("x-shoggoth-projection-error");
      await response.body?.cancel().catch(() => {});
      return { reason: /^[A-Za-z][A-Za-z0-9_]{0,63}$/u.test(reason || "") ? reason : "SECRET_MODEL_PROJECTION_FAILED" };
    }
    const chunks = []; let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > MAX_BYTES) return { reason: "SECRET_MODEL_RESPONSE_TOO_LARGE" };
      chunks.push(chunk);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    try {
      const value = JSON.parse(body);
      if (value && typeof value === "object" && !Array.isArray(value)) return { body };
    } catch { /* Never include parser messages containing request fragments. */ }
    return { reason: "SECRET_MODEL_RESPONSE_INVALID" };
  } catch (error) {
    if (timeout.aborted || error?.name === "TimeoutError") return { reason: "ETIMEDOUT" };
    if (signal?.aborted || error?.name === "AbortError") return { reason: "SECRET_MODEL_CANCELED" };
    const code = error?.cause?.code ?? error?.code;
    if (TRANSIENT.has(code)) return { reason: code };
    if (["EACCES", "EPERM", "ENOSPC", "EIO", "EROFS", "EDQUOT"].includes(code)) return { reason: code };
    if (code || !(error instanceof TypeError)) return { reason: "SECRET_MODEL_PROJECTION_FAILED" };
    return { reason: response ? "SECRET_MODEL_RESPONSE_INTERRUPTED" : "SECRET_MODEL_CONNECTION_FAILED" };
  }
}

function installModelProjection(endpoint, original = globalThis.fetch) {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/[a-f0-9]{64}$/u.test(endpoint)) fail();
  const wrapped = async (input, init) => {
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    const sessionId = headers.get(HEADER);
    if (sessionId === null) return original(input, init);
    headers.delete(HEADER);
    const signal = init?.signal || (input instanceof Request ? input.signal : undefined);
    let body, request, retries = 0;
    try {
      if (!/^ses_[A-Za-z0-9_-]{8,128}$/u.test(sessionId)) return blocked("SECRET_MODEL_IDENTITY_UNAVAILABLE", 0);
      const raw = init?.body ?? (input instanceof Request ? await input.clone().text() : null);
      if (typeof raw !== "string") return blocked("SECRET_MODEL_INPUT_INVALID", 0);
      if (Buffer.byteLength(raw) > MAX_BYTES) return blocked("SECRET_MODEL_INPUT_TOO_LARGE", 0);
      request = JSON.stringify({ sessionId, payload: JSON.parse(raw) });
      if (Buffer.byteLength(request) > MAX_BYTES) return blocked("SECRET_MODEL_INPUT_TOO_LARGE", 0);
    } catch { return blocked("SECRET_MODEL_INPUT_INVALID", 0); }

    // Only repeat the loopback transformation of this immutable snapshot.
    // Neither the real model fetch nor any tool invocation is in this loop.
    let retry;
    while (!signal?.aborted) {
      const result = await projectOnce(original, endpoint, request, signal, retry);
      if (signal?.aborted) break;
      if (result.body) { body = result.body; break; }
      if (!TRANSIENT.has(result.reason) || retries === RETRY_DELAYS.length) return blocked(result.reason, retries);
      try { await sleep(RETRY_DELAYS[retries], undefined, { signal }); }
      catch { break; }
      retry = `${++retries}:${result.reason}`;
    }
    if (!body) return blocked("SECRET_MODEL_CANCELED", retries);
    headers.delete("content-length");
    // A Request may already own a body stream. Reconstruct it with the safe
    // body; do not consume or mutate the original native history.
    if (input instanceof Request) return original(new Request(input, { ...init, headers, body }), undefined);
    return original(input, { ...init, headers, body });
  };
  Object.assign(wrapped, original);
  globalThis.fetch = wrapped;
  return {
    "chat.headers": async (input, output) => {
      if (!SUPPORTED.has(input?.model?.api?.npm)) fail("SECRET_MODEL_RUNTIME_UNSUPPORTED");
      if (!/^ses_[A-Za-z0-9_-]{8,128}$/u.test(input.sessionID)) fail("SECRET_MODEL_IDENTITY_UNAVAILABLE");
      output.headers[HEADER] = input.sessionID;
    },
  };
}

export default async function secretProjection() {
  const endpoint = process.env.SHOGGOTH_OPENCODE_SECRET_PROJECTION;
  const hooks = installModelProjection(endpoint);
  const response = await fetch(`${endpoint}/ready`, { method: "POST", redirect: "error",
    headers: { "content-type": "application/json" }, body: '{"protocol":1}' });
  if (!response.ok || (await response.json()).ready !== true) fail();
  return hooks;
}
