"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const {
  normalizeSessionBoardOps,
  normalizeSessionBoardCanvasSpec,
  normalizeSessionBoardGrantSpec,
} = require("../core/session-board-projection");

const MAX_HTML_BYTES = 256 * 1024;
const SIZE_TO_WIDTH = Object.freeze({
  sm: 4,
  md: 6,
  lg: 8,
  xl: 10,
  full: 12,
});

function atomicWriteFile(filePath, content) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmpPath = `${filePath}.tmp-${process.pid}-${crypto.randomBytes(6).toString("hex")}`;
  try {
    fs.writeFileSync(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    fs.renameSync(tmpPath, filePath);
  } finally {
    fs.rmSync(tmpPath, { force: true });
  }
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildStaticCanvasHtml(page, titleOverride) {
  const title = escapeHtml(titleOverride || page.title || page.id);
  const badge = escapeHtml(page.badge || "Shoggoth Page");
  const summary = escapeHtml(page.summary || "");
  const pageId = escapeHtml(page.id);
  const revision = Number.isSafeInteger(page.revision) ? page.revision : 1;
  const sourceExcerpt = typeof page.source === "string"
    ? escapeHtml(page.source.slice(0, 8192))
    : "";
  return `<!doctype html>
<html lang="${escapeHtml(page.lang || "en")}">
<head>
<meta charset="utf-8">
<style>
  :root {
    color-scheme: light dark;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--surface, transparent);
    color: var(--text, #1a1a1a);
    font-family: var(--font-body, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif);
    font-size: 13px;
    line-height: 1.5;
  }
  .canvas-card {
    padding: 16px;
    display: grid;
    gap: 10px;
  }
  .canvas-meta {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
    font-size: 11px;
    color: var(--muted, #6b7280);
  }
  .canvas-badge {
    padding: 2px 8px;
    border-radius: 999px;
    border: 1px solid var(--border, rgba(128,128,128,0.25));
    color: var(--text, inherit);
    font-weight: 500;
  }
  .canvas-title {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
    color: var(--text, inherit);
  }
  .canvas-summary {
    margin: 0;
    color: var(--muted, #6b7280);
  }
  .canvas-code {
    margin: 0;
    padding: 10px 12px;
    border-radius: var(--radius, 8px);
    border: 1px solid var(--border, rgba(128,128,128,0.22));
    background: var(--card, rgba(128,128,128,0.06));
    font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
    font-size: 11px;
    line-height: 1.45;
    white-space: pre-wrap;
    word-break: break-word;
    max-height: 360px;
    overflow: auto;
  }
</style>
</head>
<body>
  <main class="canvas-card">
    <div class="canvas-meta">
      <span class="canvas-badge">${badge}</span>
      <span>${pageId} · r${revision}</span>
    </div>
    <h1 class="canvas-title">${title}</h1>
    ${summary ? `<p class="canvas-summary">${summary}</p>` : ""}
    ${sourceExcerpt ? `<pre class="canvas-code">${sourceExcerpt}</pre>` : ""}
  </main>
</body>
</html>`;
}

function emptyBoard(sessionKey) {
  return {
    sessionKey,
    revision: 0,
    tabs: [],
    widgets: [],
  };
}

function projectPublicSnapshot(record) {
  return {
    sessionKey: record.sessionKey,
    revision: record.revision,
    tabs: record.tabs.map((tab) => ({
      tabId: tab.tabId,
      title: tab.title,
      position: tab.position,
      chatDock: tab.chatDock,
    })),
    widgets: record.widgets.map((widget) => ({
      name: widget.name,
      tabId: widget.tabId,
      ...(widget.title ? { title: widget.title } : {}),
      contentKind: widget.contentKind,
      ...(widget.presentation ? { presentation: widget.presentation } : {}),
      ...(widget.heightMode ? { heightMode: widget.heightMode } : {}),
      sizeW: widget.sizeW,
      sizeH: widget.sizeH,
      position: widget.position,
      grantState: widget.grantState,
      revision: widget.revision,
      ...(widget.instanceId ? { instanceId: widget.instanceId } : {}),
      ...(widget.declared ? { declared: structuredClone(widget.declared) } : {}),
      ...(widget.accessSummary ? { accessSummary: structuredClone(widget.accessSummary) } : {}),
    })),
  };
}

class SessionBoardStore {
  constructor({ storageDir = null } = {}) {
    this.storageDir = storageDir ? path.resolve(storageDir) : null;
    this.boards = new Map();
    this.widgetHtml = new Map(); // `${sessionKey}\0${name}` -> { revision, instanceId, html }
    this.opened = false;
  }

  open() {
    if (this.opened) return;
    if (this.storageDir) {
      fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
    }
    this.opened = true;
  }

  close() {
    this.opened = false;
  }

  #filePath(sessionKey) {
    const hash = crypto.createHash("sha256").update(sessionKey, "utf8").digest("hex");
    return path.join(this.storageDir, `${hash}.json`);
  }

  #loadBoard(sessionKey) {
    if (this.boards.has(sessionKey)) return this.boards.get(sessionKey);
    if (this.storageDir) {
      const file = this.#filePath(sessionKey);
      if (fs.existsSync(file)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
          if (parsed && parsed.schemaVersion === 1 && parsed.board?.sessionKey === sessionKey) {
            this.boards.set(sessionKey, parsed.board);
            if (parsed.html && typeof parsed.html === "object") {
              for (const [name, entry] of Object.entries(parsed.html)) {
                if (entry && typeof entry.html === "string") {
                  this.widgetHtml.set(`${sessionKey}\0${name}`, entry);
                }
              }
            }
            return parsed.board;
          }
        } catch {
          // Ignore unreadable/corrupt file and start from empty board
        }
      }
    }
    const board = emptyBoard(sessionKey);
    this.boards.set(sessionKey, board);
    return board;
  }

  #persistBoard(sessionKey, board) {
    this.boards.set(sessionKey, board);
    if (!this.storageDir) return;
    const html = {};
    for (const widget of board.widgets) {
      const entry = this.widgetHtml.get(`${sessionKey}\0${widget.name}`);
      if (entry) html[widget.name] = entry;
    }
    atomicWriteFile(this.#filePath(sessionKey), JSON.stringify({
      schemaVersion: 1,
      board,
      html,
    }));
  }

  getBoard(sessionKey) {
    const board = this.#loadBoard(sessionKey);
    return projectPublicSnapshot(board);
  }

  updateBoard(sessionKey, rawOps) {
    const ops = normalizeSessionBoardOps(rawOps);
    if (!ops) throw Object.assign(new Error("Invalid board ops"), { code: "INVALID_REQUEST" });
    const current = this.#loadBoard(sessionKey);
    const board = structuredClone(current);

    for (const op of ops) {
      if (op.kind === "tab_create") {
        if (board.tabs.some((tab) => tab.tabId === op.tabId)) {
          throw Object.assign(new Error("Tab already exists"), { code: "INVALID_REQUEST" });
        }
        const nextPos = board.tabs.length
          ? Math.max(...board.tabs.map((tab) => tab.position)) + 1
          : 0;
        board.tabs.push({
          tabId: op.tabId,
          title: op.title,
          position: nextPos,
          chatDock: op.chatDock || "right",
        });
      } else if (op.kind === "tab_update") {
        const tab = board.tabs.find((item) => item.tabId === op.tabId);
        if (!tab) throw Object.assign(new Error("Tab not found"), { code: "INVALID_REQUEST" });
        if (op.title !== undefined) tab.title = op.title;
        if (op.chatDock !== undefined) tab.chatDock = op.chatDock;
        if (op.position !== undefined) tab.position = op.position;
      } else if (op.kind === "tab_delete") {
        const idx = board.tabs.findIndex((item) => item.tabId === op.tabId);
        if (idx < 0) throw Object.assign(new Error("Tab not found"), { code: "INVALID_REQUEST" });
        board.tabs.splice(idx, 1);
        const removed = board.widgets.filter((w) => w.tabId === op.tabId);
        board.widgets = board.widgets.filter((w) => w.tabId !== op.tabId);
        for (const w of removed) this.widgetHtml.delete(`${sessionKey}\0${w.name}`);
      } else if (op.kind === "tabs_reorder") {
        const order = new Map(op.tabIds.map((id, index) => [id, index]));
        let tail = op.tabIds.length;
        for (const tab of board.tabs) {
          tab.position = order.has(tab.tabId) ? order.get(tab.tabId) : tail++;
        }
      } else if (op.kind === "widget_move") {
        const widget = board.widgets.find((item) => item.name === op.name);
        if (!widget) throw Object.assign(new Error("Widget not found"), { code: "INVALID_REQUEST" });
        if (op.tabId !== undefined) {
          if (!board.tabs.some((tab) => tab.tabId === op.tabId)) {
            throw Object.assign(new Error("Target tab not found"), { code: "INVALID_REQUEST" });
          }
          widget.tabId = op.tabId;
        }
        const siblings = board.widgets
          .filter((item) => item.tabId === widget.tabId && item.name !== widget.name)
          .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));
        if (op.after !== undefined) {
          const afterIdx = siblings.findIndex((item) => item.name === op.after);
          const insertAt = afterIdx >= 0 ? afterIdx + 1 : siblings.length;
          siblings.splice(insertAt, 0, widget);
        } else if (op.position !== undefined) {
          const clamped = Math.max(0, Math.min(op.position, siblings.length));
          siblings.splice(clamped, 0, widget);
        } else {
          siblings.push(widget);
        }
        siblings.forEach((item, index) => { item.position = index; });
      } else if (op.kind === "widget_resize") {
        const widget = board.widgets.find((item) => item.name === op.name);
        if (!widget) throw Object.assign(new Error("Widget not found"), { code: "INVALID_REQUEST" });
        widget.sizeW = op.sizeW;
        widget.sizeH = op.sizeH;
        if (op.heightMode !== undefined) widget.heightMode = op.heightMode;
      } else if (op.kind === "widget_remove") {
        const idx = board.widgets.findIndex((item) => item.name === op.name);
        if (idx < 0) throw Object.assign(new Error("Widget not found"), { code: "INVALID_REQUEST" });
        board.widgets.splice(idx, 1);
        this.widgetHtml.delete(`${sessionKey}\0${op.name}`);
      }
    }

    board.revision += 1;
    this.#persistBoard(sessionKey, board);
    return projectPublicSnapshot(board);
  }

  pinCanvas(sessionKey, rawSpec, page) {
    const spec = normalizeSessionBoardCanvasSpec(rawSpec);
    if (!spec || !page) throw Object.assign(new Error("Invalid canvas spec"), { code: "INVALID_REQUEST" });
    const html = buildStaticCanvasHtml(page, spec.title);
    if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
      throw Object.assign(new Error("Canvas HTML exceeds maximum widget size"), { code: "TOO_LARGE" });
    }
    return this.putWidget(sessionKey, {
      name: spec.name,
      title: spec.title || page.title || spec.name,
      contentKind: "html",
      html,
      grantState: "none",
      placement: spec.placement,
      docId: spec.docId,
    });
  }

  putWidget(sessionKey, spec) {
    const current = this.#loadBoard(sessionKey);
    const board = structuredClone(current);
    const desiredTabId = spec.placement?.tabId || board.tabs[0]?.tabId || "main";
    if (!board.tabs.some((tab) => tab.tabId === desiredTabId)) {
      board.tabs.push({
        tabId: desiredTabId,
        title: desiredTabId === "main" ? "Board" : desiredTabId,
        position: board.tabs.length,
        chatDock: "right",
      });
    }
    const existing = board.widgets.find((w) => w.name === spec.name);
    const instanceId = crypto.randomBytes(16).toString("hex");
    const nextRevision = existing ? existing.revision + 1 : 1;
    const sizeW = spec.placement?.size
      ? (SIZE_TO_WIDTH[spec.placement.size] || 6)
      : (existing?.sizeW ?? spec.sizeW ?? 6);
    const sizeH = existing?.sizeH ?? spec.sizeH ?? 4;
    const siblings = board.widgets
      .filter((w) => w.tabId === desiredTabId && w.name !== spec.name)
      .sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

    const widget = {
      name: spec.name,
      tabId: desiredTabId,
      title: spec.title || existing?.title || spec.name,
      contentKind: spec.contentKind || "html",
      presentation: spec.presentation || "card",
      heightMode: spec.heightMode || "auto",
      sizeW,
      sizeH,
      position: siblings.length,
      grantState: spec.grantState || "none",
      revision: nextRevision,
      instanceId,
      ...(spec.declared ? { declared: structuredClone(spec.declared) } : {}),
      ...(spec.accessSummary ? { accessSummary: structuredClone(spec.accessSummary) } : {}),
      ...(spec.docId ? { docId: spec.docId } : {}),
    };

    if (existing) {
      const idx = board.widgets.indexOf(existing);
      board.widgets.splice(idx, 1);
    }
    if (spec.placement?.after) {
      const afterIdx = siblings.findIndex((item) => item.name === spec.placement.after);
      const insertAt = afterIdx >= 0 ? afterIdx + 1 : siblings.length;
      siblings.splice(insertAt, 0, widget);
    } else {
      siblings.push(widget);
    }
    siblings.forEach((item, index) => { item.position = index; });
    board.widgets.push(widget);

    if (typeof spec.html === "string") {
      this.widgetHtml.set(`${sessionKey}\0${widget.name}`, {
        revision: widget.revision,
        instanceId: widget.instanceId,
        html: spec.html,
      });
    }

    board.revision += 1;
    this.#persistBoard(sessionKey, board);
    return {
      snapshot: projectPublicSnapshot(board),
      resolvedWidgetName: widget.name,
    };
  }

  decideGrant(sessionKey, rawSpec) {
    const spec = normalizeSessionBoardGrantSpec(rawSpec);
    if (!spec) throw Object.assign(new Error("Invalid grant spec"), { code: "INVALID_REQUEST" });
    const current = this.#loadBoard(sessionKey);
    const board = structuredClone(current);
    const widget = board.widgets.find((item) => item.name === spec.name);
    if (!widget || widget.revision !== spec.revision || widget.instanceId !== spec.instanceId) {
      throw Object.assign(new Error("Widget revision or instanceId mismatch"), { code: "INVALID_REQUEST" });
    }
    if (widget.grantState !== "pending") {
      throw Object.assign(new Error("Widget grant is not pending"), { code: "INVALID_REQUEST" });
    }
    widget.grantState = spec.decision;
    board.revision += 1;
    this.#persistBoard(sessionKey, board);
    return projectPublicSnapshot(board);
  }

  getHtmlWidget(sessionKey, spec) {
    const board = this.#loadBoard(sessionKey);
    const widget = board.widgets.find((item) => item.name === spec.name);
    if (!widget) return { ok: false, reason: "widget-not-found" };
    if (widget.revision !== spec.revision || widget.instanceId !== spec.instanceId) {
      return { ok: false, reason: "widget-stale" };
    }
    if (widget.contentKind !== "html" || (widget.grantState !== "none" && widget.grantState !== "granted")) {
      return { ok: false, reason: "widget-not-renderable" };
    }
    const stored = this.widgetHtml.get(`${sessionKey}\0${widget.name}`);
    if (!stored || stored.revision !== widget.revision || stored.instanceId !== widget.instanceId
      || typeof stored.html !== "string") {
      return { ok: false, reason: "not-found" };
    }
    const htmlBuffer = Buffer.from(stored.html, "utf8");
    if (htmlBuffer.length > MAX_HTML_BYTES) {
      return { ok: false, reason: "too-large" };
    }
    return {
      ok: true,
      html: htmlBuffer,
      boardRevision: board.revision,
      widgetIdentity: {
        name: widget.name,
        revision: widget.revision,
        instanceId: widget.instanceId,
      },
      viewGeneration: widget.instanceId,
    };
  }
}

module.exports = { SessionBoardStore, buildStaticCanvasHtml };
