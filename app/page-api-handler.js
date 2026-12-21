"use strict";

const crypto = require("node:crypto");
const { ShoggothPageStore } = require("./agent-service/page-store");
const { PAGE_SANDBOX_HTTP_CSP } = require("./page-sandbox-html");
const {
  PAGE_AUTHORING_DECISION_PROMPT,
  PAGE_SDK_REFERENCE_MD,
} = require("./agent-service/page-sdk-types");

const MAX_BODY_BYTES = 1024 * 1024;
const MAX_FRAME_TICKETS = 64;
const FRAME_PERMISSIONS_POLICY =
  "camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=(), serial=(), bluetooth=()";
const EXPIRED_THUMBNAIL =
  '<!doctype html><meta charset="utf-8">' +
  '<script>window.parent.postMessage({type:"shoggoth-page:frame-expired"},"*");</script>';

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      try {
        const raw = Buffer.concat(chunks).toString("utf8");
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { statusCode: 400 }));
      }
    });
    req.on("error", reject);
  });
}

function createPageApiHandler({ store, registry } = {}) {
  let fallbackStore = store || null;
  const frameTickets = new Map();
  let localSourceController;

  function getFallbackStore() {
    if (!fallbackStore) fallbackStore = new ShoggothPageStore();
    return fallbackStore;
  }

  function issueFrameTicket(html) {
    const ticket = crypto.randomBytes(16).toString("hex");
    frameTickets.set(ticket, html);
    while (frameTickets.size > MAX_FRAME_TICKETS) {
      const oldest = frameTickets.keys().next().value;
      frameTickets.delete(oldest);
    }
    return `/__api/pages/frame?ticket=${ticket}`;
  }

  async function tryRegistry(fn) {
    if (!registry) return null;
    try {
      const result = await fn(registry);
      if (result && result.supported === false) return null;
      return result;
    } catch (error) {
      // If the page RPC error is a real domain error (e.g. PAGE_NOT_FOUND / PAGE_DELETE_FORBIDDEN),
      // surface it instead of silently falling back to the standalone store.
      if (typeof error?.code === "string" && error.code.startsWith("PAGE_")) throw error;
      return null;
    }
  }

  async function handle(req, res, segs, sendJson) {
    const method = req.method || "GET";
    const url = new URL(req.url, "http://127.0.0.1");

    try {
      // GET /__api/pages/frame?ticket=... (isolated HTML document with independent sandbox CSP)
      if (segs.length === 2 && segs[1] === "frame" && method === "GET") {
        const ticket = url.searchParams.get("ticket") || "";
        const html = /^[a-f0-9]{32}$/.test(ticket) ? frameTickets.get(ticket) : null;
        if (!html && url.searchParams.get("layout") !== "thumbnail") {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Page frame ticket expired or not found");
          return;
        }
        if (html) {
          frameTickets.delete(ticket);
          frameTickets.set(ticket, html);
        }
        const buf = Buffer.from(html ?? EXPIRED_THUMBNAIL, "utf8");
        res.writeHead(html ? 200 : 404, {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Length": buf.length,
          "Content-Security-Policy": PAGE_SANDBOX_HTTP_CSP,
          "Permissions-Policy": FRAME_PERMISSIONS_POLICY,
          "Cache-Control": "no-store",
          "Referrer-Policy": "no-referrer",
          "X-Content-Type-Options": "nosniff",
        });
        res.end(buf);
        return;
      }

      // GET /__api/pages
      if (segs.length === 1 && method === "GET") {
        const sessionKey = url.searchParams.get("sessionKey") || undefined;
        const profileId = url.searchParams.get("profileId") || undefined;
        const remote = await tryRegistry((reg) => reg.listPages({ sessionKey, profileId }));
        if (remote) return sendJson(res, 200, remote);
        const pages = await getFallbackStore().listPages({ sessionKey, profileId });
        return sendJson(res, 200, { ok: true, pages });
      }

      // DELETE /__api/pages?id=...
      if (segs.length === 1 && method === "DELETE") {
        const id = url.searchParams.get("id") || "";
        if (!id) return sendJson(res, 400, { ok: false, error: "missing id" });
        const remote = await tryRegistry((reg) => reg.deletePage(id));
        if (remote) return sendJson(res, 200, remote);
        const deleted = await getFallbackStore().deletePage(id);
        return sendJson(res, 200, deleted);
      }

      // GET /__api/pages/detail?id=...
      if (segs.length === 2 && segs[1] === "detail" && method === "GET") {
        const id = url.searchParams.get("id") || "";
        if (!id) return sendJson(res, 400, { ok: false, error: "missing id" });
        const metadataOnly = url.searchParams.get("metadata") === "1";
        const includeChat = metadataOnly && url.searchParams.get("chat") === "1";
        const revision =
          includeChat && url.searchParams.has("revision")
            ? Number(url.searchParams.get("revision"))
            : undefined;
        if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1)) {
          return sendJson(res, 400, { ok: false, error: "invalid revision" });
        }
        const remote = await tryRegistry((reg) =>
          reg.getPage(id, { metadataOnly, ...(includeChat && { includeChat, revision }) }),
        );
        if (metadataOnly) {
          const page = remote ? remote.page : await getFallbackStore().getPage(id, revision);
          if (!page) return sendJson(res, 404, { ok: false, error: "page not found" });
          res.setHeader("Cache-Control", "no-store");
          return sendJson(res, 200, {
            ok: true,
            ...(includeChat && remote?.chat && { chat: remote.chat }),
            page: {
              id: page.id,
              revision: page.revision,
              firstAvailableRevision: page.firstAvailableRevision ?? page.revision,
              title: page.title,
            },
          });
        }
        if (remote) return sendJson(res, 200, remote);
        const page = await getFallbackStore().getPage(id);
        if (!page) return sendJson(res, 404, { ok: false, error: "page not found" });
        return sendJson(res, 200, {
          ok: true,
          page: {
            id: page.id,
            builtin: page.builtin,
            badge: page.badge,
            revision: page.revision,
            title: page.title,
            summary: page.summary,
            width: page.width,
            lang: page.lang,
            source: page.source,
            sourceHash: page.sourceHash,
            compileDurationMs: page.compileDurationMs,
            referencedAssets: page.referencedAssets,
            agentPrompt: page.agentPrompt,
            assistantIntro: page.assistantIntro,
            assistantOutro: page.assistantOutro,
            profileId: page.profileId || null,
            sessionKey: page.sessionKey || null,
            revisions: page.revisions,
            updatedAt: page.updatedAt,
          },
        });
      }

      // GET /__api/pages/sdk
      if (segs.length === 2 && segs[1] === "sdk" && method === "GET") {
        const topic = url.searchParams.get("topic") || undefined;
        const remote = await tryRegistry((reg) => reg.getPageSdk(topic));
        if (remote) return sendJson(res, 200, remote);
        return sendJson(res, 200, {
          ok: true,
          decisionPrompt: PAGE_AUTHORING_DECISION_PROMPT,
          referenceMarkdown: PAGE_SDK_REFERENCE_MD,
        });
      }

      // POST /__api/pages/compile
      if (segs.length === 2 && segs[1] === "compile" && method === "POST") {
        const body = await readJsonBody(req);
        const src = typeof body?.source === "string" ? body.source : "";
        const remote = await tryRegistry((reg) => reg.compilePage(src));
        if (remote) return sendJson(res, 200, remote);
        const result = await getFallbackStore().compileOnly(src);
        return sendJson(res, 200, {
          ok: result.ok,
          diagnostics: result.diagnostics || [],
          metadata: result.metadata || null,
          referencedAssets: result.referencedAssets || [],
          durationMs: result.durationMs || 0,
        });
      }

      // POST /__api/pages/render
      if (segs.length === 2 && segs[1] === "render" && method === "POST") {
        const body = await readJsonBody(req);
        if (
          body?.revision !== undefined &&
          (!Number.isSafeInteger(body.revision) ||
            body.revision < 1 ||
            !body.id ||
            body.source !== undefined)
        )
          return sendJson(res, 400, { ok: false, code: "PAGE_REQUEST_INVALID" });
        const standalone = body?.standalone === true;
        const spec = {
          id: typeof body?.id === "string" ? body.id : undefined,
          ...(body?.revision !== undefined && { revision: body.revision }),
          source: typeof body?.source === "string" ? body.source : undefined,
          theme: body?.theme === "dark" ? "dark" : "light",
          widthOverride: ["column", "wide", "full"].includes(body?.widthOverride)
            ? body.widthOverride
            : null,
          standalone,
        };
        const remote = await tryRegistry((reg) => reg.renderPage(spec));
        const result = remote || (await getFallbackStore().renderHtml(spec));
        if (!result.ok) {
          return sendJson(res, 200, result);
        }
        if (standalone) {
          return sendJson(res, 200, result);
        }
        const frameUrl = issueFrameTicket(result.html);
        return sendJson(res, 200, {
          ok: true,
          frameUrl,
          metadata: result.metadata,
          durationMs: result.durationMs,
        });
      }

      if (segs.length === 2 && segs[1] === "source" && method === "POST") {
        const params = await readJsonBody(req);
        const remote = await registry?.readPageSource?.(params);
        if (remote && remote.supported !== false) return sendJson(res, 200, remote);
        const { PageController } = require("./agent-service/page-controller");
        localSourceController ??= new PageController({ store: getFallbackStore() });
        return sendJson(
          res,
          200,
          await localSourceController.handleRpc("page.source.read", params),
        );
      }

      // POST /__api/pages/save
      if (segs.length === 2 && segs[1] === "save" && method === "POST") {
        const body = await readJsonBody(req);
        const spec = {
          id: typeof body?.id === "string" ? body.id : undefined,
          source: typeof body?.source === "string" ? body.source : "",
          ...(body?.dataSources !== undefined && { dataSources: body.dataSources }),
          note: typeof body?.note === "string" ? body.note : undefined,
        };
        const remote = await tryRegistry((reg) => reg.savePage(spec));
        if (remote) return sendJson(res, 200, remote);
        const saved = await getFallbackStore().savePage(spec);
        if (!saved.ok) {
          return sendJson(res, 200, saved);
        }
        const p = saved.page;
        return sendJson(res, 200, {
          ok: true,
          durationMs: saved.durationMs,
          page: {
            id: p.id,
            revision: p.revision,
            title: p.title,
            summary: p.summary,
            width: p.width,
            lang: p.lang,
            sourceHash: p.sourceHash,
            revisions: p.revisions,
            updatedAt: p.updatedAt,
          },
        });
      }

      return sendJson(res, 404, { ok: false, error: "not found" });
    } catch (error) {
      const status = ["PAGE_NOT_FOUND", "PAGE_REVISION_UNAVAILABLE"].includes(error?.code)
        ? 404
        : error?.code === "PAGE_DELETE_FORBIDDEN"
          ? 403
          : error?.code === "PAGE_REQUEST_INVALID"
            ? 400
            : error?.statusCode || 500;
      return sendJson(res, status, {
        ok: false,
        code: error?.code || undefined,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    handle,
    get store() {
      return fallbackStore;
    },
  };
}

module.exports = { createPageApiHandler };
