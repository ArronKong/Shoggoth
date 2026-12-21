"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { TextDecoder } = require("node:util");
const { ShoggothPageStore, projectPageSummary } = require("./page-store");
const { PAGE_AUTHORING_DECISION_PROMPT, PAGE_SDK_REFERENCE_MD } = require("./page-sdk-types");
const {
  ASSET_NAME_PATTERN,
  PAGE_PART_VERSION,
  pageError,
  normalizePagePart,
  pageSummaryFallbackText,
  validatePageRpcParams,
} = require("./page-contract");

const MAX_WORKSPACE_TSX_BYTES = 256 * 1024;
const MAX_ASSET_BYTES = 5 * 1024 * 1024;

const ALLOWED_ASSET_MIME_BY_EXT = Object.freeze({
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
});

function pageEventId(authority, run) {
  return `page-${crypto
    .createHash("sha256")
    .update(`${authority.profileId}\0${run.id}\0${authority.callId}`)
    .digest("hex")
    .slice(0, 32)}`;
}

function sanitizeAssetName(filePath) {
  const base = path.basename(filePath || "asset.bin").replace(/[^A-Za-z0-9._-]/gu, "_");
  const trimmed = base.replace(/^[^A-Za-z0-9]+/u, "") || "asset.bin";
  return trimmed.slice(0, 128);
}

/**
 * Safely read a regular file strictly inside `workspace` without following symlinks
 * or escaping the workspace root. Mirrors ChatUiController._sourceFile safety checks.
 */
function readWorkspaceRegularFile(workspace, relativePath, { maxBytes, errorCode }) {
  if (
    typeof workspace !== "string" ||
    !path.isAbsolute(workspace) ||
    typeof relativePath !== "string" ||
    !relativePath.trim() ||
    relativePath.includes("\\") ||
    relativePath.includes("\0")
  ) {
    throw pageError(errorCode);
  }
  const segments = relativePath.split("/");
  if (segments.some((seg) => !seg || seg === "." || seg === "..")) {
    throw pageError(errorCode);
  }
  let root;
  try {
    root = fs.realpathSync(workspace);
  } catch {
    throw pageError(errorCode);
  }
  const target = path.resolve(root, relativePath);
  const rel = path.relative(root, target);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw pageError(errorCode);
  }
  let fd;
  try {
    let cursor = root;
    for (const seg of rel.split(path.sep).slice(0, -1)) {
      cursor = path.join(cursor, seg);
      const stat = fs.lstatSync(cursor);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw pageError(errorCode);
    }
    const stat = fs.lstatSync(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw pageError(errorCode);
    if (stat.size > maxBytes) {
      throw pageError(errorCode === "PAGE_ASSET_INVALID" ? "PAGE_ASSET_TOO_LARGE" : errorCode);
    }
    fd = fs.openSync(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const opened = fs.fstatSync(fd);
    if (opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > maxBytes) {
      throw pageError(errorCode === "PAGE_ASSET_INVALID" ? "PAGE_ASSET_TOO_LARGE" : errorCode);
    }
    const buf = Buffer.alloc(opened.size);
    let offset = 0;
    while (offset < opened.size) {
      const n = fs.readSync(fd, buf, offset, opened.size - offset, null);
      if (n <= 0) break;
      offset += n;
    }
    if (offset !== opened.size) throw pageError(errorCode);
    return buf;
  } catch (err) {
    if (err?.code?.startsWith("PAGE_")) throw err;
    throw pageError(errorCode);
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}

function readWorkspaceUtf8(workspace, relativePath) {
  const buf = readWorkspaceRegularFile(workspace, relativePath, {
    maxBytes: MAX_WORKSPACE_TSX_BYTES,
    errorCode: "PAGE_SOURCE_INVALID",
  });
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    throw pageError("PAGE_SOURCE_INVALID");
  }
}

function readWorkspaceMediaAsDataUri(workspace, relativePath) {
  const ext = path.extname(relativePath).toLowerCase();
  const mimeType = ALLOWED_ASSET_MIME_BY_EXT[ext];
  if (!mimeType) throw pageError("PAGE_ASSET_INVALID");
  const buf = readWorkspaceRegularFile(workspace, relativePath, {
    maxBytes: MAX_ASSET_BYTES,
    errorCode: "PAGE_ASSET_INVALID",
  });
  return {
    mimeType,
    sizeBytes: buf.length,
    dataUri: `data:${mimeType};base64,${buf.toString("base64")}`,
  };
}

function filterSdkMarkdownByTopic(topic) {
  if (!topic || topic === "all") {
    return `${PAGE_AUTHORING_DECISION_PROMPT}\n\n${PAGE_SDK_REFERENCE_MD}`;
  }
  if (topic === "rules") {
    return [
      "# Shoggoth Page Authoring Decision Rules",
      PAGE_AUTHORING_DECISION_PROMPT,
      "",
      "## Hard Security & Compilation Rules",
      '- Import everything (components, React hooks, usePageTheme / useGrokTheme) from "shoggoth/page" (or "grok/canvas") only.',
      "- Export one default React component returning a single <Page title=... width='column'|'wide'|'full' lang=...>.",
      "- The compiler rejects native HTML substitutes for SDK components and custom chart styles. Use JSX and the matching SDK components. Basic flex grouping and inline text semantics are supported. Use Image for registered illustrations and SvgArrow to compose custom diagrams.",
      "- No <form>, no onSubmit, no fetch/XMLHttpRequest/WebSocket, no eval/Function, no window.top/document.cookie.",
      "- Never use ReplyButton, WatchCard, or Suggestions inside Page TSX.",
      "- Local media must use asset:<name> registered via page_asset_upload or page_write.assetFiles.",
    ].join("\n");
  }
  const headingMap = {
    shell: "## Shell & Structure",
    data: "## Data & Lists",
    controls: "## Layout & View Controls",
    charts: "## Charts, Diagrams, Calendar & Math",
    diagrams: "## Charts, Diagrams, Calendar & Math",
    media: "## Media",
  };
  const target = headingMap[topic];
  if (!target) return PAGE_SDK_REFERENCE_MD;
  const sections = PAGE_SDK_REFERENCE_MD.split(/\n(?=## )/u);
  const intro = sections[0] || "";
  const match = sections.find((section) => section.startsWith(target));
  return match ? `${intro}\n\n${match}` : PAGE_SDK_REFERENCE_MD;
}

/**
 * Agent Service controller for Shoggoth Page Components.
 * Owns durable page persistence, off-thread TSX compilation, chat transcript
 * artifact emission, live run streaming events, and Service RPC handlers.
 */
class PageController {
  constructor({
    store = null,
    storageDir = null,
    sourceProvider = null,
    workDispatcher = null,
    chatSessionStore = null,
    transcriptStore = null,
    resolvePageChat = null,
    coordinator = null,
    now = Date.now,
    randomUUID = crypto.randomUUID,
  } = {}) {
    this.store = store || new ShoggothPageStore({ storageDir });
    this.workDispatcher = workDispatcher;
    this.chatSessionStore = chatSessionStore;
    this.transcriptStore = transcriptStore;
    this.resolvePageChat = resolvePageChat;
    this.coordinator = coordinator;
    this.now = now;
    this.randomUUID = randomUUID;
    this.storageError = null;
    this.sourceProvider =
      sourceProvider ?? require("./page-source-reader").createPageSourceProvider();
    this.sourceReads = new Map();
    this.sourceLifetime = new AbortController();
    this.sourceUploads = new Map();
    this.renderBuffers = new Map();
  }

  open() {
    if (this.sourceLifetime.signal.aborted) this.sourceLifetime = new AbortController();
    try {
      this.store.open();
      this.storageError = null;
    } catch (error) {
      this.storageError = error;
    }
  }

  async close() {
    this.sourceLifetime.abort();
    await Promise.allSettled(this.sourceReads.values());
    this.sourceUploads.clear();
    this.renderBuffers.clear();
    await this.store.close();
  }

  #sweepTransfers() {
    const cutoff = this.now() - 60_000;
    for (const [key, entry] of this.sourceUploads) {
      if (entry.updatedAt <= cutoff) this.sourceUploads.delete(key);
    }
    for (const [key, entry] of this.renderBuffers) {
      if (entry.updatedAt <= cutoff) this.renderBuffers.delete(key);
    }
  }

  #consumeUploadedSource(uploadId) {
    this.#sweepTransfers();
    const entry = this.sourceUploads.get(uploadId);
    if (!entry || !entry.done) throw pageError("PAGE_REQUEST_INVALID");
    this.sourceUploads.delete(uploadId);
    return entry.chunks.join("");
  }

  #sliceUtf8Chars(text, offset, maxBytes) {
    const fullChars = Array.from(text || "");
    const sliceChars = [];
    let byteCount = 0;
    let index = offset;
    while (index < fullChars.length) {
      const ch = fullChars[index];
      const chBytes = Buffer.byteLength(ch, "utf8");
      if (byteCount + chBytes > maxBytes && sliceChars.length > 0) break;
      sliceChars.push(ch);
      byteCount += chBytes;
      index += 1;
    }
    const hasMore = index < fullChars.length;
    return { chunk: sliceChars.join(""), nextOffset: hasMore ? index : null, hasMore };
  }

  #assertReady() {
    if (this.storageError) throw pageError("PAGE_STORAGE_UNAVAILABLE");
    if (!this.store.opened) this.store.open();
  }

  #resolveRunContext(authority, scope) {
    scope?.assertCurrent?.();
    const runId = scope?.runId || null;
    const run = runId && this.workDispatcher ? this.workDispatcher.getRun(runId) : null;
    if (run && run.profileId !== authority.profileId) {
      throw pageError("PAGE_SCOPE_MISMATCH");
    }
    const sessionKey =
      run && this.coordinator?.getRunSessionKey ? this.coordinator.getRunSessionKey(run) : null;
    const session =
      sessionKey && this.chatSessionStore ? this.chatSessionStore.getSession(sessionKey) : null;
    const owner =
      session && session.profileId === authority.profileId
        ? {
            profileId: authority.profileId,
            sessionKey: session.sessionKey,
            transcriptSessionId: session.id,
          }
        : null;
    return { run, session, owner };
  }

  #scopeAssetKey(authority, owner) {
    return owner ? `${owner.profileId}:${owner.sessionKey}` : `profile:${authority.profileId}`;
  }

  async sdkReference(args = {}, authority, scope) {
    const topic = typeof args?.topic === "string" ? args.topic : "all";
    let available;
    if (topic === "data" && authority) {
      scope?.assertCurrent?.();
      if (args.uri) {
        const binding = { kind: "mcp-resource", serverId: args.serverId, uri: args.uri };
        const value = await this.sourceProvider.read(
          binding,
          authority.profileId,
          this.sourceLifetime.signal,
        );
        const json = JSON.stringify(value);
        available = {
          serverId: args.serverId,
          uri: args.uri,
          sampleJson: json.slice(0, 2048),
          truncated: json.length > 2048,
        };
      } else {
        available = await this.sourceProvider.discover(
          authority.profileId,
          args.serverId,
          this.sourceLifetime.signal,
        );
      }
      scope?.assertCurrent?.();
    }
    return {
      ok: true,
      ...(available && { available }),
      topic,
      sdkModule: "shoggoth/page",
      compatModule: "grok/canvas",
      decisionPrompt: PAGE_AUTHORING_DECISION_PROMPT,
      referenceMarkdown: filterSdkMarkdownByTopic(topic),
    };
  }

  async uploadAsset(args, authority, scope) {
    this.#assertReady();
    const { run, owner } = this.#resolveRunContext(authority, scope);
    if (!run || !run.workspace) throw pageError("PAGE_SCOPE_MISMATCH");
    const { mimeType, sizeBytes, dataUri } = readWorkspaceMediaAsDataUri(
      run.workspace,
      args.relativePath,
    );
    const assetName = args.assetName || sanitizeAssetName(args.relativePath);
    if (!ASSET_NAME_PATTERN.test(assetName)) throw pageError("PAGE_ASSET_INVALID");
    let assetRef;
    if (args.pageId) {
      assetRef = await this.store.attachAsset(args.pageId, assetName, dataUri, authority.profileId);
    } else {
      assetRef = this.store.stageAsset(this.#scopeAssetKey(authority, owner), assetName, dataUri);
    }
    return {
      ok: true,
      assetRef,
      assetName,
      mimeType,
      sizeBytes,
      attachedToPageId: args.pageId || null,
    };
  }

  async #agentPage(pageId, profileId, revision) {
    const current = await this.store.getPage(pageId);
    if (!current) throw pageError("PAGE_NOT_FOUND");
    if (current.profileId && current.profileId !== profileId)
      throw pageError("PAGE_SCOPE_MISMATCH");
    if (revision === undefined || revision === current.revision) return current;
    const page = await this.store.getPage(pageId, revision);
    if (!page) throw pageError("PAGE_REVISION_UNAVAILABLE");
    if (page.profileId && page.profileId !== profileId) throw pageError("PAGE_SCOPE_MISMATCH");
    return page;
  }

  async readPage(args, authority, scope) {
    this.#assertReady();
    const { owner } = this.#resolveRunContext(authority, scope);
    if (!args.pageId) {
      const pages = await this.store.listPages({ profileId: authority.profileId });
      const ordered = [...pages].sort((a, b) => {
        const aSame = owner && a.sessionKey === owner.sessionKey ? 0 : 1;
        const bSame = owner && b.sessionKey === owner.sessionKey ? 0 : 1;
        if (aSame !== bSame) return aSame - bSame;
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      });
      const offset = args.offset ?? 0;
      const batch = ordered.slice(offset, offset + 20);
      const hasMore = offset + batch.length < ordered.length;
      return {
        ok: true,
        hasMore,
        nextOffset: hasMore ? offset + batch.length : null,
        pages: batch.map((p) => ({
          pageId: p.id,
          title: p.title,
          summary: p.summary,
          revision: p.revision,
          width: p.width,
          lang: p.lang,
          builtin: p.builtin,
          inCurrentSession: Boolean(owner && p.sessionKey === owner.sessionKey),
          updatedAt: p.updatedAt,
        })),
      };
    }

    const page = await this.#agentPage(args.pageId, authority.profileId);
    const offset = Number.isSafeInteger(args.offset) ? args.offset : 0;
    const maxBytes = Number.isSafeInteger(args.maxBytes) ? args.maxBytes : 16 * 1024;
    const fullChars = Array.from(page.source || "");
    const sliceChars = [];
    let byteCount = 0;
    let index = offset;
    while (index < fullChars.length) {
      const ch = fullChars[index];
      const chBytes = Buffer.byteLength(ch, "utf8");
      if (byteCount + chBytes > maxBytes && sliceChars.length > 0) break;
      sliceChars.push(ch);
      byteCount += chBytes;
      index += 1;
    }
    const hasMore = index < fullChars.length;
    return {
      ok: true,
      pageId: page.id,
      revision: page.revision,
      title: page.title,
      summary: page.summary,
      width: page.width,
      lang: page.lang,
      sourceHash: page.sourceHash,
      referencedAssets: page.referencedAssets || [],
      dataSources: page.dataSources ?? [],
      registeredAssets: Object.keys(this.store.getRegisteredAssets(page)),
      revisions: (page.revisions || []).slice(-10),
      sourceChunk: sliceChars.join(""),
      offset,
      nextOffset: hasMore ? index : null,
      hasMore,
    };
  }

  async sendPage({ pageId, revision }, authority, scope) {
    this.#assertReady();
    if (!scope?.runId || typeof scope.assertCurrent !== "function")
      throw pageError("PAGE_SCOPE_MISMATCH");
    scope.assertCurrent();
    const page = await this.#agentPage(pageId, authority.profileId, revision);
    if (!page.compiledJs) throw pageError("PAGE_COMPILE_FAILED");

    // Resolve the destination from the live call after loading the saved revision.
    // The original publication and its chat binding stay on the Page record.
    const { owner, run } = this.#resolveRunContext(authority, scope);
    if (!owner || !this.transcriptStore) throw pageError("PAGE_SCOPE_MISMATCH");
    const delivery = this.#publishPage(page, owner, run, pageEventId(authority, run), "page-send");
    const { part } = delivery;
    return {
      ok: true,
      publishedInChat: true,
      pageId: part.pageId,
      revision: part.revision,
      title: part.title,
      ...delivery,
    };
  }

  #notifyPage(owner, run, part, event) {
    try {
      this.coordinator?.publishNativePageArtifact?.(owner, run.id, part, event);
      return { part };
    } catch (error) {
      // The transcript is authoritative. A dropped preview must not cause
      // another publication. Authorization and ownership errors still propagate.
      if (
        ![
          "RUN_EVENT_STREAM_CLOSED",
          "RUN_EVENT_TOO_LARGE",
          "RUN_EVENT_SNAPSHOT_TOO_LARGE",
        ].includes(error?.code)
      )
        throw error;
      return {
        part,
        liveDelivery: false,
        hint: "Saved in chat history. Refresh the chat to view the card. Do not resend.",
      };
    }
  }

  #publishPage(page, owner, run, sourceEventId, segmentKind = "page") {
    // A retry after the transcript commit must use the card already delivered,
    // even if the Page has since been revised.
    const existing = this.transcriptStore.getEvent(
      owner.profileId,
      owner.transcriptSessionId,
      sourceEventId,
    );
    if (existing) {
      const part = normalizePagePart(existing.content?.pageArtifact);
      if (
        existing.runId !== run.id ||
        part.sourceEventId !== sourceEventId ||
        part.pageId !== page.id
      ) {
        throw pageError("PAGE_SCOPE_MISMATCH");
      }
      return this.#notifyPage(owner, run, part, existing);
    }

    // Explicit sends of different versions must survive same-turn draft folding.
    const segmentId = `${segmentKind}:${page.id}:v${page.revision}:${sourceEventId.slice(-8)}`;
    const part = normalizePagePart({
      type: "page_artifact",
      schemaVersion: PAGE_PART_VERSION,
      pageId: page.id,
      revision: page.revision,
      sourceEventId,
      segmentId,
      title: page.title,
      summary: page.summary || "",
      width: ["column", "wide", "full"].includes(page.width) ? page.width : "column",
      lang: page.lang || "zh-Hans",
    });

    // Flush any streamed intro text before the page card so ordering stays natural.
    if (typeof this.coordinator?.flushNativePageText === "function") {
      try {
        this.coordinator.flushNativePageText(owner, run.id, sourceEventId);
      } catch {
        // Non-fatal if no text boundary exists yet.
      }
    }

    const event = this.transcriptStore.appendEvent({
      profileId: owner.profileId,
      sessionId: owner.transcriptSessionId,
      id: sourceEventId,
      runId: run.id,
      kind: "artifact",
      content: {
        text: pageSummaryFallbackText(part),
        pageArtifact: part,
        origin: "assistant_generated_page",
      },
      runtimeRef: null,
      contextExcluded: false,
      occurredAt: this.now(),
    });

    return this.#notifyPage(owner, run, part, event);
  }

  async writePage(args, authority, scope) {
    this.#assertReady();
    const { run, owner } = this.#resolveRunContext(authority, scope);
    const sourceEventId = owner && run ? pageEventId(authority, run) : null;
    // An interrupted MCP receipt may already have committed its chat card.
    const prior =
      sourceEventId &&
      this.transcriptStore?.getEvent(owner.profileId, owner.transcriptSessionId, sourceEventId);
    if (prior) {
      const part = normalizePagePart(prior.content?.pageArtifact);
      const page = await this.#agentPage(part.pageId, authority.profileId, part.revision);
      scope.assertCurrent();
      if (
        prior.runId !== run.id ||
        part.sourceEventId !== sourceEventId ||
        page.sourceEventId !== sourceEventId ||
        (args.pageId && args.pageId !== part.pageId)
      )
        throw pageError("PAGE_SCOPE_MISMATCH");
      return this.#writeResult(
        page,
        page.compileDurationMs,
        this.#notifyPage(owner, run, part, prior),
      );
    }
    let source = args.source;
    if (args.sourceFile) {
      if (!run || !run.workspace) throw pageError("PAGE_SCOPE_MISMATCH");
      source = readWorkspaceUtf8(run.workspace, args.sourceFile);
    }
    if (typeof source !== "string" || !source.trim()) {
      throw pageError("PAGE_SOURCE_INVALID");
    }

    // A customized built-in Page can also have a private owner.
    if (args.pageId) {
      const existing = await this.store.getPage(args.pageId);
      if (existing?.profileId && existing.profileId !== authority.profileId) {
        throw pageError("PAGE_SCOPE_MISMATCH");
      }
    }

    // Collect staged assets for this session/profile + any inline assetFiles from workspace.
    const scopeAssetKey = this.#scopeAssetKey(authority, owner);
    const mergedAssets = this.store.getStagedAssets(scopeAssetKey);
    if (args.assetFiles && typeof args.assetFiles === "object") {
      if (!run || !run.workspace) throw pageError("PAGE_SCOPE_MISMATCH");
      for (const [assetName, relPath] of Object.entries(args.assetFiles)) {
        if (!ASSET_NAME_PATTERN.test(assetName)) throw pageError("PAGE_ASSET_INVALID");
        const { dataUri } = readWorkspaceMediaAsDataUri(run.workspace, relPath);
        mergedAssets[`asset:${assetName}`] = dataUri;
      }
    }

    const saved = await this.store.savePage({
      id: args.pageId || undefined,
      source,
      assets: mergedAssets,
      dataSources: args.dataSources,
      note: args.note || undefined,
      badge: "Agent 生成页面",
      profileId: authority.profileId,
      sessionKey: owner?.sessionKey || null,
      creatorRunId: run?.id || null,
      sourceEventId,
    });

    if (!saved.ok) {
      return {
        ok: false,
        compiled: false,
        durationMs: saved.durationMs || 0,
        diagnostics: (saved.diagnostics || []).slice(0, 12),
        hint: "Fix the reported diagnostics before retrying page_write. For component diagnostics, use the named Page SDK replacement and check its props with page_sdk_reference. When revising, retry with the same pageId.",
      };
    }

    scope?.assertCurrent?.();
    const delivery =
      sourceEventId && this.transcriptStore
        ? this.#publishPage(saved.page, owner, run, sourceEventId)
        : null;
    return this.#writeResult(saved.page, saved.durationMs, delivery);
  }

  #writeResult(page, durationMs, delivery) {
    const registeredAssetSet = new Set(Object.keys(page.assets || {}));
    const missingAssets = (page.referencedAssets || []).filter(
      (ref) => !registeredAssetSet.has(ref),
    );

    return {
      ok: true,
      compiled: true,
      publishedInChat: Boolean(delivery),
      pageId: page.id,
      revision: page.revision,
      title: page.title,
      summary: page.summary,
      width: page.width,
      lang: page.lang,
      sourceHash: page.sourceHash,
      compileDurationMs: durationMs || 0,
      referencedAssets: page.referencedAssets || [],
      missingAssets,
      ...delivery,
    };
  }

  async handleRpc(method, rawParams) {
    this.#assertReady();
    this.#sweepTransfers();
    const params = validatePageRpcParams(method, rawParams);

    if (method === "page.list") {
      const pages = await this.store.listPages(params);
      // Keep page.list comfortably inside the 64 KiB IPC frame limit.
      const bounded = [];
      let estBytes = 128;
      for (const p of pages) {
        const compact = {
          ...p,
          revisions: (p.revisions || []).slice(-6),
        };
        const size = Buffer.byteLength(JSON.stringify(compact), "utf8");
        if (estBytes + size > 48 * 1024 && bounded.length > 0) break;
        bounded.push(compact);
        estBytes += size;
      }
      return { ok: true, pages: bounded };
    }

    if (method === "page.get") {
      const page = await this.store.getPage(params.id, params.revision);
      if (!page)
        throw pageError(
          params.revision === undefined ? "PAGE_NOT_FOUND" : "PAGE_REVISION_UNAVAILABLE",
        );
      const { chunk, nextOffset, hasMore } = this.#sliceUtf8Chars(
        page.source || "",
        params.offset,
        params.maxBytes,
      );
      return {
        ok: true,
        page:
          params.offset === 0
            ? { ...projectPageSummary(page), revisions: (page.revisions || []).slice(-12) }
            : { id: page.id, revision: page.revision },
        ...(params.includeChat && { chat: this.resolvePageChat?.(page) ?? null }),
        sourceChunk: chunk,
        offset: params.offset,
        nextOffset,
        hasMore,
      };
    }

    if (method === "page.upload.chunk") {
      let entry = this.sourceUploads.get(params.uploadId);
      if (!entry) {
        if (params.index !== 0) throw pageError("PAGE_REQUEST_INVALID");
        while (this.sourceUploads.size >= 16) {
          this.sourceUploads.delete(this.sourceUploads.keys().next().value);
        }
        entry = { chunks: [], totalBytes: 0, done: false, updatedAt: this.now() };
        this.sourceUploads.set(params.uploadId, entry);
      }
      if (entry.done || params.index !== entry.chunks.length)
        throw pageError("PAGE_REQUEST_INVALID");
      const chunkBytes = Buffer.byteLength(params.chunk, "utf8");
      if (entry.totalBytes + chunkBytes > 512 * 1024) {
        this.sourceUploads.delete(params.uploadId);
        throw pageError("PAGE_SOURCE_INVALID");
      }
      entry.chunks.push(params.chunk);
      entry.totalBytes += chunkBytes;
      entry.done = params.done;
      entry.updatedAt = this.now();
      return {
        ok: true,
        uploadId: params.uploadId,
        receivedBytes: entry.totalBytes,
        done: entry.done,
      };
    }

    if (method === "page.sdk") {
      return {
        ok: true,
        decisionPrompt: PAGE_AUTHORING_DECISION_PROMPT,
        referenceMarkdown: filterSdkMarkdownByTopic(params.topic),
      };
    }

    if (method === "page.compile") {
      const source = params.uploadId ? this.#consumeUploadedSource(params.uploadId) : params.source;
      const result = await this.store.compileOnly(source);
      return {
        ok: result.ok,
        diagnostics: (result.diagnostics || []).slice(0, 24),
        metadata: result.metadata || null,
        referencedAssets: (result.referencedAssets || []).slice(0, 32),
        durationMs: result.durationMs || 0,
      };
    }

    if (method === "page.source.read") {
      const page = await this.store.getPage(params.id);
      if (page?.revision !== params.revision)
        return { ok: false, clear: true, error: "Page revision changed" };
      const binding = page.dataSources?.find((source) => source.id === params.sourceId);
      if (!binding) throw pageError("PAGE_REQUEST_INVALID");
      const key = JSON.stringify([page.id, page.revision, binding.id]);
      if (this.sourceReads.has(key)) return this.sourceReads.get(key);
      if (this.sourceReads.size >= 16) return { ok: false, error: "Data sources are busy" };
      const read = async () => {
        try {
          const { signal } = this.sourceLifetime;
          const value = await this.sourceProvider.read(binding, page.profileId, signal);
          signal.throwIfAborted();
          if ((await this.store.getPage(page.id)) !== page)
            return { ok: false, clear: true, error: "Page revision changed" };
          if (Buffer.byteLength(JSON.stringify(value)) > 40 * 1024)
            return { ok: false, error: "Source data exceeds 40 KiB" };
          return { ok: true, value, asOf: new Date(this.now()).toISOString() };
        } catch (error) {
          if (error?.code === "PAGE_SOURCE_ACCESS_DENIED")
            return { ok: false, clear: true, error: "Data source access revoked" };
          return { ok: false, error: "Data source unavailable" };
        }
      };
      const pending = read().finally(() => this.sourceReads.delete(key));
      this.sourceReads.set(key, pending);
      return pending;
    }

    if (method === "page.save") {
      const source = params.uploadId ? this.#consumeUploadedSource(params.uploadId) : params.source;
      const saved = await this.store.savePage({
        id: params.id,
        source,
        note: params.note,
        dataSources: params.dataSources,
      });
      if (!saved.ok) {
        return {
          ok: false,
          diagnostics: (saved.diagnostics || []).slice(0, 24),
          durationMs: saved.durationMs || 0,
        };
      }
      return {
        ok: true,
        durationMs: saved.durationMs || 0,
        page: {
          ...projectPageSummary(saved.page),
          revisions: (saved.page.revisions || []).slice(-12),
        },
      };
    }

    if (method === "page.render.open") {
      const source = params.uploadId ? this.#consumeUploadedSource(params.uploadId) : params.source;
      const rendered = await this.store.renderHtml({
        id: params.id,
        revision: params.revision,
        source,
        theme: params.theme,
        widthOverride: params.widthOverride,
        standalone: params.standalone,
      });
      if (!rendered.ok) {
        return {
          ok: false,
          diagnostics: (rendered.diagnostics || []).slice(0, 24),
          durationMs: rendered.durationMs || 0,
        };
      }
      while (this.renderBuffers.size >= 16) {
        this.renderBuffers.delete(this.renderBuffers.keys().next().value);
      }
      const renderId = this.randomUUID();
      const buf = Buffer.from(rendered.html, "utf8");
      this.renderBuffers.set(renderId, { buf, updatedAt: this.now() });
      return {
        ok: true,
        renderId,
        totalBytes: buf.length,
        metadata: rendered.metadata || null,
        durationMs: rendered.durationMs || 0,
      };
    }

    if (method === "page.render.read") {
      const entry = this.renderBuffers.get(params.renderId);
      if (!entry) throw pageError("PAGE_NOT_FOUND");
      entry.updatedAt = this.now();
      const end = Math.min(entry.buf.length, params.offset + params.maxBytes);
      const slice = entry.buf.subarray(params.offset, end);
      const hasMore = end < entry.buf.length;
      if (!hasMore) this.renderBuffers.delete(params.renderId);
      return {
        ok: true,
        chunkBase64: slice.toString("base64"),
        offset: params.offset,
        nextOffset: hasMore ? end : null,
        hasMore,
      };
    }

    if (method === "page.delete") {
      return this.store.deletePage(params.id);
    }

    throw pageError("PAGE_REQUEST_INVALID");
  }
}

module.exports = { PageController };
