"use strict";

// Destinations and payload were explicitly authorized by the user for this
// integration: protected content, or the original request if local masking fails,
// plus provider authentication, to the original endpoints below. Grok's local
// Imagine alias is resolved only from a first-party sign-in verified within that
// same runtime session. This component never reads credential files, chooses
// an endpoint from a request, or follows redirects.
const http = require("node:http");
const { createModelSecretTransport } = require("./model-secret-transport");
const crypto = require("node:crypto");
const { once } = require("node:events");
const { pipeline } = require("node:stream/promises");
const { Transform } = require("node:stream");
const { StringDecoder } = require("node:string_decoder");
const { serviceError } = require("./security");
const { classifyProviderLimit, providerRetryAfterMs } = require("./runtime-provider-errors");
const { processOrOriginal } = require("../core/chat-secret-fallback");
const { projectionFailureCode } = require("./model-projection-failure");
const TARGETS = Object.freeze({
  chatgpt: "https://chatgpt.com/backend-api/codex/",
  "openai-api-key": "https://api.openai.com/v1/",
  "grok-cli": "https://cli-chat-proxy.grok.com/v1/",
  "grok-api-key": "https://api.x.ai/v1/",
});
// Codex 0.170 sends `session-id`/`thread-id` (hyphenated); ChatGPT derives
// prompt-cache affinity from `session-id`. `x-codex-turn-state` is the per-turn
// sticky-routing token Codex echoes back; `session_id` stays for older clients.
const HEADERS = new Set([
  "authorization",
  "chatgpt-account-id",
  "openai-organization",
  "openai-project",
  "openai-beta",
  "accept",
  "user-agent",
  "originator",
  "version",
  "session_id",
  "session-id",
  "thread-id",
  "x-codex-window-id",
  "x-codex-turn-state",
  "x-codex-routing-hint",
  "x-codex-beta-features",
  "x-openai-client-user-agent",
  "x-client-request-id",
]);
const TURN_STATE_HEADER = "x-codex-turn-state";
const TURN_STATE = /^[\x21-\x7e]{1,1024}$/u;
const IMAGE_TURN_HEADER = "x-codex-image-turn-id";
const IMAGE_REQUEST_ID_HEADER = "x-codex-imagegen-request-id";
const GROK_HEADERS = new Set([
  "authorization",
  "accept",
  "user-agent",
  "x-grok-client-mode",
  "x-xai-token-auth",
  "x-authenticateresponse",
  "x-grok-client-version",
  "x-grok-client-identifier",
  "x-grok-conv-group-id",
  "x-grok-conv-id",
  "x-grok-req-id",
  "x-grok-model-override",
  "x-grok-session-id",
  "x-grok-agent-id",
  "x-grok-turn-idx",
  "traceparent",
  "x-compactions-remaining",
  "x-compaction-at",
  "x-grok-doom-loop-check",
  "x-grok-exact-repetition-check",
]);
const MAX_BODY = 64 * 1024 * 1024;
const MAX_SEARCH_RESPONSE = 4 * 1024 * 1024;
const VIDEO_REQUEST_ID = /^(?!generations$)[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const MAX_VIDEO_RECEIPTS = 256;
const RESPONSE_PRELUDE = new Set(["response.created", "response.in_progress", "response.queued"]);
const RESPONSE_TERMINAL = new Set([
  "response.completed",
  "response.failed",
  "response.incomplete",
  "error",
]);
const PROJECTION_UNAVAILABLE = "SECRET_MODEL_PROJECTION_UNAVAILABLE";
const fail = (code) => {
  throw serviceError(code, "模型请求的本地凭据处理未完成，内容未发送");
};

function writeError(res, status, code, message, retryHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    ...retryHeaders,
  });
  res.end(JSON.stringify({ error: { code, message } }));
}

function grokLoginExpiry(authorization) {
  const parts =
    typeof authorization === "string" && /^Bearer [\w-]+\.([\w-]+)\.[\w-]+$/u.exec(authorization);
  if (!parts) return 0;
  try {
    const { iss, exp } = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return ["https://auth.x.ai", "https://auth.x.ai/"].includes(iss) && Number.isSafeInteger(exp)
      ? exp
      : 0;
  } catch {
    return 0;
  }
}

function sameScope(left, right) {
  return left && right && left.profileId === right.profileId && left.sessionId === right.sessionId;
}

async function readJson(stream, limit, errorCode) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > limit) fail(errorCode);
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  try {
    return { body, value: JSON.parse(body.toString("utf8")) };
  } catch {
    fail(errorCode);
  }
}

async function providerErrorText(body) {
  const chunks = [];
  let bytes = 0;
  try {
    for await (const chunk of body) {
      bytes += chunk.length;
      if (bytes > 8192) return "";
      chunks.push(chunk);
    }
  } catch {
    return "";
  }
  return Buffer.concat(chunks).toString("utf8");
}

class ModelSecretGateway {
  constructor({
    projection,
    provenance = null,
    disclosures = null,
    request,
    env = process.env,
    onDiagnostic = () => {},
    getSearchResultWindow = () => undefined,
  }) {
    this.getSearchResultWindow = getSearchResultWindow;
    // Explicit null selects transport only. Missing or broken protection
    // dependencies must never implicitly switch an enabled session to it.
    this.projection = projection;
    this.provenance = projection === null ? null : provenance;
    this.request = request;
    this.env = env;
    this.transport = null;
    this.disclosures = disclosures;
    this.onDiagnostic = onDiagnostic;
    this.routes = new Map();
    this.inflight = new Set();
    this.closed = false;
    this.server = null;
    this.starting = null;
  }
  reset() {
    if (this.server?.listening || this.inflight.size || this.transport)
      fail("SECRET_MODEL_GATEWAY_BUSY");
    this.closed = false;
    this.starting = null;
    this.server = null;
  }
  async open() {
    if (this.closed) fail("SECRET_MODEL_GATEWAY_CLOSED");
    if (!this.starting)
      this.starting = new Promise((resolve, reject) => {
        this.server = http.createServer({ maxHeaderSize: 32 * 1024 }, (req, res) => {
          void this.handle(req, res).catch((error) => {
            if (res.destroyed || res.writableEnded) return;
            if (res.headersSent) {
              res.destroy();
              return;
            }
            // Projection clients keep their local RPC failure status. A model
            // client's 5xx retry budget is reserved for upstream failures.
            const route = this.routes.get(req.url?.split("/", 2)[1]);
            const localProjection =
              route?.target === null || /\/(?:project|ready)$/u.test(req.url || "");
            const decided = ["SECRET_DISCLOSURE_CANCELED", "SECRET_DISCLOSURE_EXPIRED"].includes(
              error?.code,
            );
            if (this.projection === null) {
              // A rejected transport or external session lease isn't a failed
              // masking attempt. Never return the request or the local URL.
              writeError(
                res,
                localProjection ? 503 : 400,
                "model_route_unavailable",
                "The local model route is unavailable.",
              );
              return;
            }
            if (localProjection)
              res.setHeader("x-shoggoth-projection-error", projectionFailureCode(error));
            writeError(
              res,
              localProjection && !decided ? 503 : 400,
              decided ? error.code : PROJECTION_UNAVAILABLE,
              decided
                ? "This model request was canceled or its confirmation expired."
                : "Local credential processing did not complete.",
            );
          });
        });
        this.server.requestTimeout = 120_000;
        this.server.headersTimeout = 15_000;
        this.server.on("clientError", (_error, socket) => socket.destroy());
        this.server.on("upgrade", (_req, socket) => socket.destroy());
        this.server.once("error", reject);
        this.server.listen(0, "127.0.0.1", () => {
          this.server.removeListener("error", reject);
          this.server.on("error", () => {
            this.closed = true;
            for (const c of this.inflight) c.abort();
          });
          resolve();
        });
      });
    await this.starting;
  }
  async bindLocal({
    scope,
    projectUserContext,
    assertCurrent = () => {},
    validateRequest = async () => {},
  }) {
    return this.bind({
      scope,
      providerKind: "local-projection",
      projectUserContext,
      assertCurrent,
      validateRequest,
    });
  }
  async bindLocalSessions({ resolveScope, assertCurrent = () => {} }) {
    if (typeof resolveScope !== "function") fail("SECRET_MODEL_ROUTE_UNSUPPORTED");
    return this.bind({ providerKind: "local-projection", resolveScope, assertCurrent });
  }
  async bindGrokSession({ providerKind, resolveScope, assertCurrent = () => {} }) {
    if (!["grok-cli", "grok-api-key"].includes(providerKind) || typeof resolveScope !== "function")
      fail("SECRET_MODEL_ROUTE_UNSUPPORTED");
    return this.bind({ providerKind, resolveScope, assertCurrent });
  }
  async bindGrokMediaSession({ resolveScope, credentialFingerprint, assertCurrent }) {
    const localKey = `xai-${crypto.randomBytes(32).toString("hex")}`;
    const grokMedia = { alias: `Bearer ${localKey}`, credentialFingerprint, current: null };
    const cli = await this.bind({
      providerKind: "grok-cli",
      resolveScope,
      assertCurrent,
      grokMedia,
    });
    try {
      const api = await this.bind({
        providerKind: "grok-api-key",
        resolveScope,
        assertCurrent,
        grokMedia,
      });
      return { routes: [cli, api], localKey };
    } catch (error) {
      cli.close();
      throw error;
    }
  }
  async bind({
    scope,
    providerKind,
    projectUserContext,
    resolveScope = null,
    assertCurrent = () => {},
    validateRequest = async () => {},
    grokMedia = null,
  }) {
    if (
      (!TARGETS[providerKind] && providerKind !== "local-projection") ||
      (resolveScope && !["local-projection", "grok-cli", "grok-api-key"].includes(providerKind)) ||
      (!resolveScope && (!scope?.profileId || !scope?.sessionId))
    )
      fail("SECRET_MODEL_ROUTE_UNSUPPORTED");
    assertCurrent();
    await this.open();
    assertCurrent();
    if (this.routes.size >= 4096) fail("SECRET_MODEL_ROUTE_CAPACITY");
    const token = crypto.randomBytes(32).toString("hex"),
      route = {
        scope: scope
          ? Object.freeze({ profileId: scope.profileId, sessionId: scope.sessionId })
          : null,
        resolveScope,
        target: TARGETS[providerKind] || null,
        grok: providerKind.startsWith("grok-"),
        assertCurrent,
        validateRequest,
        projectUserContext,
        active: true,
        requests: new Set(),
        ready: false,
        grokMedia,
        videoJobs: providerKind === "grok-api-key" ? new Map() : null,
      };
    this.routes.set(token, route);
    return Object.freeze({
      baseUrl: `http://127.0.0.1:${this.server.address().port}/${token}`,
      ready: () => route.active && route.ready,
      close: () => {
        route.active = false;
        this.routes.delete(token);
        if (grokMedia) grokMedia.current = null;
        for (const controller of route.requests) controller.abort();
      },
    });
  }

  observeGrokLogin(media, scope, authorization) {
    const current = media.current;
    const expires = grokLoginExpiry(authorization);
    if (expires <= Date.now() / 1000) {
      media.current = null;
      return null;
    }
    if (
      current?.authorization === authorization &&
      sameScope(current.scope, scope) &&
      current.fingerprint === media.credentialFingerprint()
    )
      return current;
    const fingerprint = media.credentialFingerprint(authorization);
    if (!fingerprint) {
      media.current = null;
      return null;
    }
    const login = { authorization, scope, fingerprint, expires, accepted: false };
    media.current = login;
    return login;
  }

  async handle(req, res) {
    if (
      this.closed ||
      !["POST", "GET"].includes(req.method) ||
      req.headers.origin ||
      req.headers["sec-fetch-site"] ||
      req.headers.host !== `127.0.0.1:${this.server.address().port}` ||
      (req.headers["content-encoding"] && req.headers["content-encoding"] !== "identity") ||
      (req.method === "POST" &&
        !/^application\/json(?:\s*;|$)/iu.test(req.headers["content-type"] || ""))
    )
      fail("SECRET_MODEL_REQUEST_INVALID");
    const match =
      /^\/([a-f0-9]{64})\/(responses(?:\/(?:compact|input_tokens))?|images\/(?:generations|edits)|videos\/([^/?#]+)|alpha\/search|project|ready|models|api-key|billing(?:\?format=credits)?)$/u.exec(
        req.url || "",
      );
    const route = match && this.routes.get(match[1]);
    // The Grok ACP billing extension uses the same base URL as inference.
    const billing = match?.[2].startsWith("billing");
    const accountRead = billing || (match && ["models", "api-key"].includes(match[2]));
    const search = match?.[2] === "alpha/search";
    const image = match?.[2].startsWith("images/");
    const video = !!match?.[3];
    const videoStart = match?.[2] === "videos/generations";
    const videoPoll = video && !videoStart;
    if (
      !route ||
      ["project", "ready"].includes(match[2]) !== (route.target === null) ||
      (match[2] === "ready" && !route.resolveScope) ||
      (search && route.target !== TARGETS.chatgpt) ||
      (image && route.target === TARGETS["grok-cli"]) ||
      (video && !route.videoJobs) ||
      (videoPoll && !VIDEO_REQUEST_ID.test(match[3])) ||
      (billing && route.target !== TARGETS["grok-cli"]) ||
      (accountRead && !route.grok) ||
      req.method !== (accountRead || videoPoll ? "GET" : "POST")
    )
      fail("SECRET_MODEL_ROUTE_INVALID");
    const grokMedia = route.grokMedia;
    const grokMediaAlias = grokMedia && req.headers.authorization === grokMedia.alias;
    if (grokMediaAlias && !image && !video) {
      writeError(
        res,
        401,
        "GROK_IMAGE_AUTH_UNAVAILABLE",
        "The local Grok Imagine credential only authorizes media requests.",
      );
      return;
    }
    const controller = new AbortController();
    route.requests.add(controller);
    this.inflight.add(controller);
    const assertCurrent = () => {
      if (this.closed || !route.active || controller.signal.aborted) fail("SECRET_MODEL_CANCELED");
      route.assertCurrent();
    };
    const aborted = () => controller.abort();
    req.on("aborted", aborted);
    res.on("close", aborted);
    let started,
      bytes = 0,
      sse = false,
      disclosed = false,
      reason = "local_rejection",
      retryHeaders = {};
    try {
      assertCurrent();
      await route.validateRequest();
      assertCurrent();
      if (
        req.method === "GET" &&
        (req.headers["transfer-encoding"] || Number(req.headers["content-length"] || 0) !== 0)
      )
        fail("SECRET_MODEL_REQUEST_INVALID");
      if (accountRead) {
        const headers = {};
        for (const [name, value] of Object.entries(req.headers))
          if (GROK_HEADERS.has(name) && typeof value === "string") headers[name] = value;
        const { statusCode, body: upstream } = await this.dispatch(
          new URL(match[2], route.target),
          { method: "GET", headers, signal: controller.signal },
          undefined,
          15_000,
        );
        assertCurrent();
        if (statusCode < 200 || statusCode >= 300) {
          upstream.destroy();
          fail("SECRET_MODEL_UPSTREAM_UNAVAILABLE");
        }
        const { body } = await readJson(upstream, 1024 * 1024, "SECRET_MODEL_RESPONSE_INVALID");
        assertCurrent();
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(body);
        return;
      }
      let input = videoPoll
        ? null
        : (await readJson(req, MAX_BODY, "SECRET_MODEL_INPUT_INVALID")).value;
      if (match[2] === "ready") {
        if (JSON.stringify(input) !== '{"protocol":1}') fail("SECRET_MODEL_INPUT_INVALID");
        assertCurrent();
        route.ready = true;
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end('{"ready":true}');
        return;
      }
      let requestScope = route.scope,
        nativeSessionId = null;
      if (route.resolveScope && route.target === null) {
        if (
          !input ||
          Object.keys(input).sort().join(",") !== "payload,sessionId" ||
          typeof input.sessionId !== "string"
        )
          fail("SECRET_MODEL_INPUT_INVALID");
        nativeSessionId = input.sessionId;
        requestScope = route.resolveScope(nativeSessionId);
        if (!requestScope?.profileId || !requestScope?.sessionId)
          fail("SECRET_MODEL_IDENTITY_UNAVAILABLE");
        requestScope = { ...requestScope };
        input = input.payload;
        // A recovered transport failure is otherwise invisible to the service.
        // Never log the raw header, native session ID or request content.
        const retry = /^([12]):([a-zA-Z0-9_]{1,64})$/u.exec(
          req.headers["x-shoggoth-projection-retry"] || "",
        );
        if (retry) {
          const reason = projectionFailureCode({ code: retry[2] });
          try {
            this.onDiagnostic({
              reason: `projection_retry_${reason}`,
              attempt: Number(retry[1]),
              elapsedMs: 0,
            });
          } catch {}
        }
      } else if (route.resolveScope) {
        requestScope = route.resolveScope();
        if (!requestScope?.profileId || !requestScope?.sessionId)
          fail("SECRET_MODEL_IDENTITY_UNAVAILABLE");
        requestScope = { ...requestScope };
      }
      if (videoPoll && !sameScope(route.videoJobs.get(match[3]), requestScope)) {
        writeError(
          res,
          404,
          "GROK_VIDEO_JOB_UNKNOWN",
          "No video with this request ID was submitted by this session.",
        );
        return;
      }
      if (!videoPoll && (!input || typeof input !== "object" || Array.isArray(input)))
        fail("SECRET_MODEL_INPUT_INVALID");
      if (
        this.projection !== null &&
        !videoPoll &&
        (input.previous_response_id || input.conversation)
      )
        fail("SECRET_MODEL_REMOTE_CONTEXT_UNVERIFIED");
      if (image && (typeof input.prompt !== "string" || !input.prompt.trim()))
        fail("SECRET_MODEL_INPUT_INVALID");
      const assertScopeCurrent = () => {
        assertCurrent();
        if (route.resolveScope) {
          const current = route.resolveScope(nativeSessionId);
          if (
            current?.profileId !== requestScope.profileId ||
            current?.sessionId !== requestScope.sessionId
          )
            fail("SECRET_MODEL_IDENTITY_UNAVAILABLE");
        }
      };
      let projected, data;
      if (!videoPoll) {
        let verifyProjection;
        const project = async () =>
          this.projection.project(requestScope, input, {
            signal: controller.signal,
            assertCurrent: assertScopeCurrent,
            onVerified: (verify) => {
              verifyProjection = verify;
            },
            ...(match[2] === "images/edits" || videoStart
              ? { imageReferenceField: route.grok ? "url" : "image_url" }
              : {}),
            grokVideo: videoStart,
            ...(this.provenance
              ? { isTrustedOpaque: await this.provenance.verifier(requestScope) }
              : {}),
          });
        // Keep both ownership fences in transport-only mode. It performs no
        // credential lookups, media processing, provenance checks or retries.
        for (let attempt = 0; ; attempt++) {
          projected =
            this.projection === null
              ? input
              : search
                ? await project()
                : await processOrOriginal(project, input, {
                    signal: controller.signal,
                    assertCurrent: assertScopeCurrent,
                    onFallback: () => {
                      disclosed = true;
                    },
                  });
          assertScopeCurrent();
          await route.validateRequest();
          assertScopeCurrent();
          try {
            verifyProjection?.();
            break;
          } catch (error) {
            if (attempt || error.code !== "SECRET_MODEL_PROJECTION_STALE") throw error;
          } finally {
            verifyProjection = undefined;
          }
        }
        // External memory injection and tool budgets are independent of
        // masking. No asynchronous work after the final owner check.
        if (route.target === null && route.projectUserContext && !disclosed)
          projected = route.projectUserContext(projected);
        const windowTokens = image || video ? undefined : this.getSearchResultWindow(requestScope);
        const modelInput =
          windowTokens === undefined
            ? projected
            : require("./search-result-budget").projectSearchResults(projected, windowTokens);
        data = Buffer.from(JSON.stringify(modelInput));
        if ((image || video) && data.length > MAX_BODY) fail("SECRET_MODEL_INPUT_INVALID");
      }
      // This endpoint only returns a projection to its bound local Runtime.
      // Provider authentication and HTTP routing remain inside that Runtime.
      if (route.target === null) {
        res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
        res.end(data);
        return;
      }
      const headers = videoPoll
        ? {}
        : { "content-type": "application/json", "content-length": String(data.length) };
      for (const [name, value] of Object.entries(req.headers))
        if ((route.grok ? GROK_HEADERS : HEADERS).has(name) && typeof value === "string")
          headers[name] = value;
      const login =
        grokMedia && route.target === TARGETS["grok-cli"] && match[2] === "responses"
          ? this.observeGrokLogin(grokMedia, requestScope, headers.authorization)
          : null;
      const credential = grokMediaAlias ? grokMedia.current : null;
      if (grokMediaAlias) {
        if (
          !credential?.accepted ||
          credential.expires <= Date.now() / 1000 ||
          !sameScope(credential.scope, requestScope) ||
          credential.fingerprint !== grokMedia.credentialFingerprint()
        ) {
          writeError(
            res,
            401,
            video ? "GROK_VIDEO_AUTH_UNAVAILABLE" : "GROK_IMAGE_AUTH_UNAVAILABLE",
            "Grok Imagine needs an active xAI sign-in for this session.",
          );
          return;
        }
        headers.authorization = credential.authorization;
      }
      const imageTurnId = req.headers[IMAGE_TURN_HEADER];
      if (image && !route.grok && typeof imageTurnId === "string" && TURN_STATE.test(imageTurnId))
        headers[IMAGE_TURN_HEADER] = imageTurnId;
      started = performance.now();
      reason = "upstream_unavailable";
      const {
        statusCode,
        headers: responseHeaders,
        body: upstream,
      } = await this.dispatch(
        new URL(match[2], route.target),
        { method: req.method, headers, signal: controller.signal },
        data,
        search ? 60_000 : 300_000,
      );
      reason = "local_rejection";
      assertCurrent();
      if (login && grokMedia.current === login) {
        if (statusCode >= 200 && statusCode < 300) login.accepted = true;
        else if (statusCode === 401 || statusCode === 403) grokMedia.current = null;
      }
      if (
        credential &&
        grokMedia.current === credential &&
        (statusCode === 401 || statusCode === 403)
      )
        grokMedia.current = null;
      const imageRequestId = responseHeaders[IMAGE_REQUEST_ID_HEADER];
      const imageHeaders =
        image &&
        !route.grok &&
        typeof imageRequestId === "string" &&
        TURN_STATE.test(imageRequestId)
          ? { [IMAGE_REQUEST_ID_HEADER]: imageRequestId }
          : {};
      if (statusCode < 200 || statusCode >= 300) {
        if (!route.grok && !disclosed && (statusCode === 429 || statusCode >= 500)) {
          const retryAfter = providerRetryAfterMs(responseHeaders["retry-after"]);
          if (retryAfter !== null)
            retryHeaders = { "Retry-After": String(Math.ceil(retryAfter / 1_000)) };
        }
        if (!route.grok && statusCode === 429) {
          const exhausted =
            classifyProviderLimit(await providerErrorText(upstream)) === "RUNTIME_QUOTA_EXHAUSTED";
          assertCurrent();
          writeError(
            res,
            429,
            exhausted ? "insufficient_quota" : "rate_limit_exceeded",
            exhausted ? "Model quota exhausted." : "Model rate limit reached.",
            { ...imageHeaders, ...(exhausted ? {} : retryHeaders) },
          );
          return;
        }
        if (video && statusCode === 400) {
          const detail = await providerErrorText(upstream);
          assertScopeCurrent();
          if (detail.toLowerCase().includes("must provide output.upload_url")) {
            // The native CLI recognizes this phrase and displays its own ZDR
            // storage instructions. Do not reflect signed URLs or upstream diagnostics.
            writeError(
              res,
              400,
              "zdr_output_storage_required",
              "Zero Data Retention teams must provide output.upload_url for video generation.",
            );
            return;
          }
        }
        upstream.destroy();
        if ([401, 403, 429].includes(statusCode)) {
          writeError(
            res,
            statusCode,
            statusCode === 429 ? "rate_limit_exceeded" : "authentication_error",
            statusCode === 429 ? "Model rate limit reached." : "Model authentication was rejected.",
            imageHeaders,
          );
          return;
        }
        if ((image || video) && statusCode >= 400 && statusCode < 500) {
          if (video)
            writeError(
              res,
              statusCode,
              "video_request_rejected",
              "The xAI video service rejected the request.",
            );
          else
            writeError(
              res,
              statusCode,
              "image_request_rejected",
              "Image service rejected the request.",
              imageHeaders,
            );
          return;
        }
        if (this.projection === null && statusCode >= 400 && statusCode < 500) {
          writeError(
            res,
            statusCode,
            "model_request_rejected",
            "The model provider rejected the request.",
          );
          return;
        }
        if (statusCode >= 500) reason = "upstream_unavailable";
        fail("SECRET_MODEL_UPSTREAM_UNAVAILABLE");
      }
      if (search || image || video) {
        const { body, value: result } = await readJson(
          upstream,
          image ? MAX_BODY : MAX_SEARCH_RESPONSE,
          "SECRET_MODEL_RESPONSE_INVALID",
        );
        assertScopeCurrent();
        if (
          (image && !Array.isArray(result?.data)) ||
          (search &&
            (typeof result?.output !== "string" ||
              (result.results != null && !Array.isArray(result.results)))) ||
          (videoPoll && typeof result?.status !== "string")
        )
          fail("SECRET_MODEL_RESPONSE_INVALID");
        if (videoStart) {
          if (typeof result?.request_id !== "string" || !VIDEO_REQUEST_ID.test(result.request_id))
            fail("SECRET_MODEL_RESPONSE_INVALID");
          route.videoJobs.set(result.request_id, requestScope);
          if (route.videoJobs.size > MAX_VIDEO_RECEIPTS)
            route.videoJobs.delete(route.videoJobs.keys().next().value);
        }
        res.writeHead(video ? statusCode : 200, {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
          ...imageHeaders,
        });
        res.end(body);
        return;
      }
      // No Location, Set-Cookie, auth material or provider diagnostics are
      // reflected. Successful model streams keep their protocol bytes and the
      // opaque Codex turn-state token, so later requests of the turn keep cache locality.
      // The fixed Responses endpoint can omit Content-Type on a valid SSE
      // response. In that case its request's stream flag is authoritative.
      const responseType =
        responseHeaders["content-type"] ||
        (projected.stream === true ? "text/event-stream" : "application/json");
      sse = /text\/event-stream/iu.test(responseType);
      const turnState = responseHeaders[TURN_STATE_HEADER];
      const turnStateHeader =
        !route.grok && typeof turnState === "string" && TURN_STATE.test(turnState)
          ? { [TURN_STATE_HEADER]: turnState }
          : {};
      const writeHeaders = () =>
        res.writeHead(statusCode, {
          "Content-Type": responseType,
          "Cache-Control": "no-store",
          ...turnStateHeader,
        });
      const receipt = this.receiptStream(this.provenance && !disclosed ? requestScope : null, sse, {
        holdPrelude: route.grok && sse,
        requireTerminal: disclosed && sse && !route.grok,
        onBytes: (size) => {
          bytes += size;
        },
        onReject: () => {
          reason = "local_rejection";
        },
      });
      reason = "upstream_unavailable";
      // Keep the downstream socket outside pipeline's automatic destruction so
      // a local validation failure can end on a complete protocol event.
      await pipeline(
        upstream,
        receipt,
        async (source) => {
          for await (const chunk of source) {
            if (!res.headersSent) writeHeaders();
            if (!res.write(chunk)) await once(res, "drain", { signal: controller.signal });
          }
        },
        { signal: controller.signal },
      );
      if (!res.headersSent) {
        // Grok can retry a 502 until it has received output from the stream.
        if (route.grok && sse) fail("SECRET_MODEL_UPSTREAM_UNAVAILABLE");
        writeHeaders();
      }
      res.end();
    } catch (error) {
      if (!route.target) throw error;
      if (controller.signal.aborted || error?.code === "SECRET_MODEL_CANCELED") reason = "canceled";
      else if (error?.code === "SECRET_MODEL_PROXY_INVALID") reason = "local_rejection";
      if (started !== undefined) {
        try {
          this.onDiagnostic({ reason, elapsedMs: Math.round(performance.now() - started), bytes });
        } catch {}
      }
      if (res.destroyed || res.writableEnded) return;
      const upstreamFailed = reason === "upstream_unavailable";
      // The original-content fallback authorizes one send of that request.
      const retryable = upstreamFailed && !disclosed;
      if (search && started !== undefined) {
        writeError(
          res,
          502,
          "CODEX_WEB_SEARCH_UNAVAILABLE",
          "Codex web search is temporarily unavailable.",
        );
      } else if (!retryable && sse && !route.grok) {
        if (!res.headersSent)
          res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
        const message = upstreamFailed
          ? "Model service temporarily unavailable."
          : reason === "canceled"
            ? "SECRET_MODEL_CANCELED"
            : "SECRET_MODEL_RESPONSE_INVALID";
        res.end(
          `event: response.failed\ndata: ${JSON.stringify({
            type: "response.failed",
            response: {
              id: "shoggoth-local-failure",
              status: "failed",
              error: { code: "invalid_prompt", message },
            },
          })}\n\n`,
        );
      } else if (res.headersSent) res.destroy();
      else if (upstreamFailed)
        writeError(
          res,
          retryable ? 502 : 400,
          "upstream_unavailable",
          "Model service temporarily unavailable.",
          retryable ? retryHeaders : {},
        );
      else if (route.grok && this.projection !== null)
        writeError(res, 400, PROJECTION_UNAVAILABLE, PROJECTION_UNAVAILABLE);
      else throw error;
    } finally {
      req.removeListener("aborted", aborted);
      res.removeListener("close", aborted);
      controller.abort();
      route.requests.delete(controller);
      this.inflight.delete(controller);
    }
  }
  async dispatch(url, options, data, timeoutMs) {
    if (!this.request) {
      this.transport ||= createModelSecretTransport({ env: this.env });
      return this.transport.send(url, options, data, timeoutMs);
    }
    const upstream = await new Promise((resolve, reject) => {
      const outgoing = this.request(url, { ...options, agent: false }, resolve);
      outgoing.on("error", reject);
      outgoing.setTimeout(timeoutMs, () =>
        outgoing.destroy(new Error("Model transport idle timeout")),
      );
      outgoing.end(data);
    });
    return { statusCode: upstream.statusCode, headers: upstream.headers, body: upstream };
  }
  receiptStream(
    scope,
    sse,
    { holdPrelude = false, requireTerminal = false, onBytes = () => {}, onReject = () => {} } = {},
  ) {
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    let prelude = holdPrelude ? "" : null,
      terminal = false;
    const readEvent = (text) => {
      if (!text.trim() || text.trim() === "[DONE]") return null;
      let value;
      try {
        value = JSON.parse(text);
      } catch {
        if (scope) fail("SECRET_MODEL_RESPONSE_INVALID");
        return null;
      }
      if (scope)
        this.provenance.record(
          scope,
          value.item || value.response?.output || value.output || value,
        );
      return value;
    };
    return new Transform({
      transform(chunk, _encoding, done) {
        onBytes(Buffer.byteLength(chunk));
        if (!sse && !scope) {
          done(null, chunk);
          return;
        }
        try {
          buffer += decoder.write(chunk);
          if (sse) {
            let start = 0;
            for (const boundary of buffer.matchAll(/\r?\n\r?\n/gu)) {
              const end = boundary.index + boundary[0].length;
              const frame = buffer.slice(start, end);
              start = end;
              if (Buffer.byteLength(frame) > MAX_BODY) fail("SECRET_MODEL_RESPONSE_INVALID");
              const data = frame
                .split(/\r?\n/u)
                .filter((line) => line.startsWith("data:"))
                .map((line) => line.slice(5).trimStart())
                .join("\n");
              const value = scope || prelude !== null || requireTerminal ? readEvent(data) : null;
              if (requireTerminal && RESPONSE_TERMINAL.has(value?.type)) terminal = true;
              if (prelude !== null && (!data || RESPONSE_PRELUDE.has(value?.type))) {
                prelude += frame;
                if (Buffer.byteLength(prelude) > MAX_BODY) fail("SECRET_MODEL_RESPONSE_INVALID");
                continue;
              }
              if (prelude) this.push(prelude);
              prelude = null;
              this.push(frame);
            }
            buffer = buffer.slice(start);
          }
          if (Buffer.byteLength(buffer) > MAX_BODY) fail("SECRET_MODEL_RESPONSE_INVALID");
          done();
        } catch (error) {
          onReject();
          done(error);
        }
      },
      flush: (done) => {
        if (!sse && !scope) {
          done();
          return;
        }
        if (requireTerminal && !terminal) {
          done(
            serviceError(
              "SECRET_MODEL_UPSTREAM_UNAVAILABLE",
              "Model stream ended before a terminal event.",
            ),
          );
          return;
        }
        try {
          buffer += decoder.end();
          if (!sse) {
            readEvent(buffer);
            done(null, Buffer.from(buffer));
            return;
          }
          if (scope && buffer.trim()) fail("SECRET_MODEL_RESPONSE_INVALID");
          done(null, prelude === null && !buffer.trim() ? buffer : undefined);
        } catch (error) {
          onReject();
          done(error);
        }
      },
    });
  }
  async close() {
    this.closed = true;
    this.disclosures?.close();
    for (const route of this.routes.values()) {
      route.active = false;
      if (route.grokMedia) route.grokMedia.current = null;
    }
    this.routes.clear();
    for (const controller of this.inflight) controller.abort();
    if (this.starting) await this.starting.catch(() => {});
    if (this.server?.listening) {
      this.server.closeAllConnections();
      await new Promise((resolve) => this.server.close(resolve));
    }
    await this.transport?.close();
    this.transport = null;
  }
}
module.exports = { ModelSecretGateway, TARGETS };
