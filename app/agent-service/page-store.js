"use strict";

const { validDataSources } = require("./page-data-sources");

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { PageCompiler } = require("./page-compiler");
const { buildSandboxPageHtml } = require("../page-sandbox-html");
const { PAGE_ID_PATTERN, pageError } = require("./page-contract");

const EXAMPLES_DIR = path.resolve(__dirname, "../page-kit/examples");
const MAX_PERSISTED_PAGES = 200;

/** Generate deterministic crisp SVG data URLs matching sample-a..f.png descriptions in the gallery. */
function makeSampleAssetDataUri(bg, circleColor, label, sublabel) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480" viewBox="0 0 720 480">
    <defs>
      <radialGradient id="g" cx="50%" cy="44%" r="54%">
        <stop offset="0%" stop-color="${circleColor}" stop-opacity="0.95"/>
        <stop offset="100%" stop-color="${circleColor}" stop-opacity="0.72"/>
      </radialGradient>
    </defs>
    <rect width="720" height="480" fill="${bg}"/>
    <circle cx="360" cy="220" r="124" fill="url(#g)"/>
    <circle cx="360" cy="220" r="154" fill="none" stroke="${circleColor}" stroke-opacity="0.28" stroke-width="2" stroke-dasharray="6 6"/>
    <text x="360" y="216" text-anchor="middle" font-family="system-ui, -apple-system, PingFang SC, sans-serif" font-size="30" font-weight="600" fill="#ffffff">${label}</text>
    <text x="360" y="250" text-anchor="middle" font-family="Menlo, monospace" font-size="14" fill="rgba(255,255,255,0.85)">${sublabel}</text>
  </svg>`;
  return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
}

const SAMPLE_GALLERY_ASSETS = Object.freeze({
  "asset:sample-a.png": makeSampleAssetDataUri(
    "#d6c6b2",
    "#8c6d4f",
    "示例照片甲",
    "asset:sample-a.png",
  ),
  "asset:sample-b.png": makeSampleAssetDataUri(
    "#a7d3cd",
    "#2d7d76",
    "示例照片乙",
    "asset:sample-b.png",
  ),
  "asset:sample-c.png": makeSampleAssetDataUri(
    "#c5bed1",
    "#655880",
    "示例照片丙",
    "asset:sample-c.png",
  ),
  "asset:sample-d.png": makeSampleAssetDataUri(
    "#f0dfb4",
    "#c48b28",
    "示例照片丁",
    "asset:sample-d.png",
  ),
  "asset:sample-e.png": makeSampleAssetDataUri(
    "#bcc8d4",
    "#476682",
    "示例照片戊",
    "asset:sample-e.png",
  ),
  "asset:sample-f.png": makeSampleAssetDataUri(
    "#cfc9bf",
    "#72685b",
    "示例照片己",
    "asset:sample-f.png",
  ),
});

const BUILTIN_SPECS = [
  {
    id: "us-stocks-15d",
    file: "us-stocks-15d.canvas.tsx",
    badge: "行情分析 · 资料包原稿",
    agentPrompt:
      "帮我整理一下美股近 15 个交易日的三大指数行情、成交量和 VIX 变化，要带图表、逐日涨跌切换和口径来源，我后面还要对照看。",
    assistantIntro:
      "这份分析需要多指数对比折线、VIX 与成交量双栏图，以及可切换收盘价/涨跌幅的逐日明细表，方便你留存复盘，我已用页面组件生成：",
    assistantOutro:
      "你可以点击上方卡片在宽屏阅读器里查看交互图表与逐日切换，也可以一键导出为离线 HTML 分享给同事。",
    assets: {},
  },
  {
    id: "shoggoth-runtime-report",
    file: "shoggoth-runtime-report.canvas.tsx",
    badge: "Shoggoth 原生场景",
    agentPrompt:
      "对比一下最近两周 Shoggoth 里 Codex、Grok Build、DeepSeek 和 Pi 的延迟、成本和工具成功率，给我一份能反复看和切换维度的周报。",
    assistantIntro:
      "已汇总近 14 天的本地运行数据并做成独立周报页面，支持在「首字延迟 / 每日成本」间切换图表，并附带象限图和页面发布链路图：",
    assistantOutro:
      "如需加入 OpenClaw 或 Hermes 外部后端的数据对比，直接告诉我，我会在当前页面基础上发布 v2 修订版。",
    assets: {},
  },
  {
    id: "component-gallery",
    file: "component-gallery.canvas.tsx",
    badge: "全量组件图鉴 · 73 个组件",
    agentPrompt: "把 Page SDK 的所有组件放到一个页面给我看。",
    assistantIntro:
      "我把 Page SDK 的 73 个组件放进了同一份图鉴。展开卡片后，可以从目录跳到各类示例并试用交互。",
    assistantOutro: "图片、音频和视频都使用随图鉴提供的本地素材。",
    assets: SAMPLE_GALLERY_ASSETS,
    assetFiles: { "sample-tone.mp3": "audio/mpeg", "sample-motion.mp4": "video/mp4" },
  },
];

function sha256(text) {
  return crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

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

function projectPageSummary(p) {
  return {
    id: p.id,
    builtin: Boolean(p.builtin),
    badge: p.badge || (p.sessionKey ? "Agent 生成页面" : "自定义页面"),
    revision: p.revision,
    firstAvailableRevision: p.firstAvailableRevision ?? p.revision,
    title: p.title,
    summary: p.summary,
    width: p.width,
    lang: p.lang,
    sourceHash: p.sourceHash,
    compileOk: Boolean(p.compiledJs),
    compileDurationMs: p.compileDurationMs || 0,
    referencedAssets: p.referencedAssets || [],
    agentPrompt: p.agentPrompt || "",
    assistantIntro: p.assistantIntro || "",
    assistantOutro: p.assistantOutro || "",
    profileId: p.profileId || null,
    sessionKey: p.sessionKey || null,
    creatorRunId: p.creatorRunId || null,
    sourceEventId: p.sourceEventId || null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    revisions: p.revisions || [],
  };
}

/**
 * Durable Page Store backing Shoggoth Page Components.
 * When `storageDir` is supplied (e.g. `stateDir/pages`), Agent-created and user-saved
 * pages persist atomically on disk across Service & App restarts.
 */
class ShoggothPageStore {
  constructor({ compiler, storageDir = null, includeBuiltins = true } = {}) {
    this.compiler = compiler || new PageCompiler();
    this.storageDir = storageDir ? path.resolve(storageDir) : null;
    this.includeBuiltins = includeBuiltins !== false;
    this.pages = new Map();
    this.memoryRevisions = new Map();
    this.memoryAssetUploads = new Map();
    this.stagedAssets = new Map(); // scopeKey -> { "asset:name": dataUri }
    this.opened = false;
    this.seededPromise = null;
  }

  open() {
    if (this.opened) return;
    if (this.storageDir) {
      fs.mkdirSync(this.storageDir, { recursive: true, mode: 0o700 });
      this.#loadPersistedFromDisk();
    }
    this.opened = true;
  }

  async close() {
    this.opened = false;
    this.stagedAssets.clear();
    if (this.compiler && typeof this.compiler.close === "function") {
      await this.compiler.close();
    }
  }

  #indexPath() {
    return path.join(this.storageDir, "index.json");
  }

  #pageDir(id) {
    return path.join(this.storageDir, "records", id);
  }

  #writeRevision(page) {
    if (this.storageDir) {
      atomicWriteFile(
        path.join(this.#pageDir(page.id), "revisions", page.revision + ".json"),
        JSON.stringify(page),
      );
    } else {
      const history = this.memoryRevisions.get(page.id) || new Map();
      history.set(page.revision, page);
      this.memoryRevisions.set(page.id, history);
    }
  }

  #readRevision(id, revision) {
    if (!this.storageDir) return this.memoryRevisions.get(id)?.get(revision) ?? null;
    let page;
    try {
      page = JSON.parse(
        fs.readFileSync(path.join(this.#pageDir(id), "revisions", revision + ".json"), "utf8"),
      );
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw pageError("PAGE_STORAGE_UNAVAILABLE");
    }
    if (
      page?.id !== id ||
      page.revision !== revision ||
      typeof page.source !== "string" ||
      sha256(page.source) !== page.sourceHash ||
      typeof page.compiledJs !== "string"
    ) {
      throw pageError("PAGE_STORAGE_UNAVAILABLE");
    }
    return page;
  }

  #loadPersistedFromDisk() {
    if (!this.storageDir) return;
    const idxFile = this.#indexPath();
    if (!fs.existsSync(idxFile)) return;
    let index;
    try {
      index = JSON.parse(fs.readFileSync(idxFile, "utf8"));
    } catch {
      return;
    }
    if (!index || index.schemaVersion !== 1 || !Array.isArray(index.pages)) return;
    for (const meta of index.pages) {
      if (!meta || typeof meta.id !== "string" || !PAGE_ID_PATTERN.test(meta.id)) continue;
      if (Number.isSafeInteger(meta.firstAvailableRevision)) {
        try {
          const page = this.#readRevision(meta.id, meta.revision);
          if (page) this.pages.set(meta.id, page);
        } catch {
          /* Damage to one page must not prevent loading other pages. */
        }
        continue;
      }
      const dir = this.#pageDir(meta.id);
      const sourcePath = path.join(dir, "source.tsx");
      const compiledPath = path.join(dir, "compiled.js");
      const assetsPath = path.join(dir, "assets.json");
      if (!fs.existsSync(sourcePath) || !fs.existsSync(compiledPath)) continue;
      try {
        const source = fs.readFileSync(sourcePath, "utf8");
        const compiledJs = fs.readFileSync(compiledPath, "utf8");
        let assets = {};
        if (fs.existsSync(assetsPath)) {
          const parsedAssets = JSON.parse(fs.readFileSync(assetsPath, "utf8"));
          if (parsedAssets && typeof parsedAssets === "object" && !Array.isArray(parsedAssets)) {
            assets = parsedAssets;
          }
        }
        this.pages.set(meta.id, {
          ...meta,
          source,
          compiledJs,
          assets,
          diagnostics: [],
        });
      } catch {
        // Ignore corrupt individual page directory without poisoning other pages.
      }
    }
  }

  #persistIndex(nextPages) {
    if (!this.storageDir) return;
    const persisted = Array.from(nextPages.values())
      .filter((p) => !p.builtin || p.modifiedFromBuiltin === true)
      .map((p) => ({
        id: p.id,
        builtin: Boolean(p.builtin),
        modifiedFromBuiltin: Boolean(p.modifiedFromBuiltin),
        badge: p.badge,
        agentPrompt: p.agentPrompt,
        assistantIntro: p.assistantIntro,
        assistantOutro: p.assistantOutro,
        profileId: p.profileId || null,
        sessionKey: p.sessionKey || null,
        creatorRunId: p.creatorRunId || null,
        sourceEventId: p.sourceEventId || null,
        revision: p.revision,
        firstAvailableRevision: p.firstAvailableRevision,
        title: p.title,
        summary: p.summary,
        width: p.width,
        lang: p.lang,
        sourceHash: p.sourceHash,
        compileDurationMs: p.compileDurationMs,
        referencedAssets: p.referencedAssets,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        revisions: p.revisions,
      }));
    atomicWriteFile(
      this.#indexPath(),
      `${JSON.stringify({ schemaVersion: 1, updatedAt: Date.now(), pages: persisted }, null, 2)}\n`,
    );
  }

  async ensureSeeded() {
    if (!this.opened) this.open();
    if (!this.includeBuiltins) return;
    if (this.seededPromise) return this.seededPromise;
    this.seededPromise = (async () => {
      for (const spec of BUILTIN_SPECS) {
        if (this.pages.has(spec.id)) continue;
        const filePath = path.join(EXAMPLES_DIR, spec.file);
        if (!fs.existsSync(filePath)) continue;
        const source = fs.readFileSync(filePath, "utf8");
        const compiled = await this.compiler.compile(source);
        const assets = { ...spec.assets };
        for (const [name, mime] of Object.entries(spec.assetFiles || {})) {
          const content = fs.readFileSync(path.join(EXAMPLES_DIR, "assets", name));
          assets[`asset:${name}`] = `data:${mime};base64,${content.toString("base64")}`;
        }
        const now = Date.now();
        this.pages.set(spec.id, {
          id: spec.id,
          builtin: true,
          modifiedFromBuiltin: false,
          badge: spec.badge,
          agentPrompt: spec.agentPrompt,
          assistantIntro: spec.assistantIntro,
          assistantOutro: spec.assistantOutro,
          profileId: null,
          sessionKey: null,
          creatorRunId: null,
          sourceEventId: null,
          revision: 1,
          title: compiled.metadata?.title || spec.id,
          summary: compiled.metadata?.summary || "",
          width: compiled.metadata?.width || "wide",
          lang: compiled.metadata?.lang || "zh-Hans",
          source,
          sourceHash: sha256(source),
          compiledJs: compiled.ok ? compiled.compiledJs : null,
          diagnostics: compiled.diagnostics || [],
          compileDurationMs: compiled.durationMs || 0,
          referencedAssets: compiled.referencedAssets || [],
          assets,
          createdAt: now,
          updatedAt: now,
          revisions: [
            {
              revision: 1,
              title: compiled.metadata?.title || spec.id,
              sourceHash: sha256(source),
              createdAt: now,
              note: "初始版本",
            },
          ],
        });
      }
    })();
    return this.seededPromise;
  }

  stageAsset(scopeKey, assetName, dataUri) {
    const ref = assetName.startsWith("asset:") ? assetName : `asset:${assetName}`;
    const bucket = this.stagedAssets.get(scopeKey) || {};
    bucket[ref] = dataUri;
    this.stagedAssets.set(scopeKey, bucket);
    return ref;
  }

  getStagedAssets(scopeKey) {
    return { ...(this.stagedAssets.get(scopeKey) || {}) };
  }

  #pageAssetUploads(page) {
    let uploads;
    if (this.storageDir) {
      try {
        uploads = JSON.parse(
          fs.readFileSync(path.join(this.#pageDir(page.id), "asset-uploads.json"), "utf8"),
        );
      } catch (error) {
        if (error.code !== "ENOENT") throw pageError("PAGE_STORAGE_UNAVAILABLE");
      }
    } else {
      uploads = this.memoryAssetUploads.get(page.id);
    }
    return uploads?.revision === page.revision ? uploads.assets : {};
  }

  getRegisteredAssets(page) {
    return { ...page.assets, ...this.#pageAssetUploads(page) };
  }

  async attachAsset(pageId, assetName, dataUri, profileId = null) {
    await this.ensureSeeded();
    const existing = this.pages.get(pageId);
    if (!existing) throw pageError("PAGE_NOT_FOUND");
    if (profileId && existing.profileId && existing.profileId !== profileId)
      throw pageError("PAGE_SCOPE_MISMATCH");
    const ref = assetName.startsWith("asset:") ? assetName : `asset:${assetName}`;
    const uploads = {
      revision: existing.revision,
      assets: { ...this.#pageAssetUploads(existing), [ref]: dataUri },
    };
    if (this.storageDir)
      atomicWriteFile(
        path.join(this.#pageDir(pageId), "asset-uploads.json"),
        JSON.stringify(uploads),
      );
    else this.memoryAssetUploads.set(pageId, uploads);
    return ref;
  }

  async listPages({ profileId = null, sessionKey = null } = {}) {
    await this.ensureSeeded();
    const all = Array.from(this.pages.values());
    const filtered = all.filter((p) => {
      if (profileId && p.profileId && p.profileId !== profileId) return false;
      if (p.builtin) return true;
      if (sessionKey && p.sessionKey && p.sessionKey !== sessionKey) return false;
      return true;
    });
    // Sort user/Agent-created pages newest first, then built-in examples.
    filtered.sort((a, b) => {
      if (Boolean(a.builtin) !== Boolean(b.builtin)) return a.builtin ? 1 : -1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    return filtered.map(projectPageSummary);
  }

  async getPage(id, revision) {
    await this.ensureSeeded();
    const current = this.pages.get(id);
    if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))
      throw pageError("PAGE_REQUEST_INVALID");
    if (!current || revision === undefined || current.revision === revision) return current || null;
    if (
      revision < (current.firstAvailableRevision ?? current.revision) ||
      revision > current.revision
    )
      return null;
    return this.#readRevision(current.id, revision);
  }

  async compileOnly(source) {
    return this.compiler.compile(source);
  }

  async savePage({
    id,
    source,
    assets,
    note,
    badge,
    profileId = null,
    sessionKey = null,
    dataSources,
    creatorRunId = null,
    sourceEventId = null,
  }) {
    await this.ensureSeeded();
    if (dataSources !== undefined && !validDataSources(dataSources))
      throw pageError("PAGE_REQUEST_INVALID");
    const compiled = await this.compiler.compile(source);
    if (!compiled.ok) {
      return { ok: false, diagnostics: compiled.diagnostics, durationMs: compiled.durationMs };
    }
    const now = Date.now();
    const pageId = id && PAGE_ID_PATTERN.test(id) ? id : `page-${crypto.randomUUID().slice(0, 8)}`;
    const existing = this.pages.get(pageId);
    if (!existing) {
      const customCount = Array.from(this.pages.values()).filter((p) => !p.builtin).length;
      if (customCount >= MAX_PERSISTED_PAGES) {
        throw pageError("PAGE_STORAGE_UNAVAILABLE", "页面保存数量已达上限");
      }
    }
    const nextRev = existing ? existing.revision + 1 : 1;
    const mergedAssets = { ...(existing && this.getRegisteredAssets(existing)), ...assets };
    const record = {
      id: pageId,
      builtin: existing?.builtin ?? false,
      modifiedFromBuiltin: existing?.builtin ? true : false,
      badge: badge || existing?.badge || (sessionKey ? "Agent 生成页面" : "自定义页面"),
      agentPrompt: existing?.agentPrompt || "",
      assistantIntro: existing?.assistantIntro || "",
      assistantOutro: existing?.assistantOutro || "",
      profileId: profileId || existing?.profileId || null,
      sessionKey: sessionKey || existing?.sessionKey || null,
      creatorRunId: creatorRunId || existing?.creatorRunId || null,
      sourceEventId: sourceEventId || existing?.sourceEventId || null,
      revision: nextRev,
      dataSources: dataSources ?? existing?.dataSources ?? [],
      firstAvailableRevision: existing?.firstAvailableRevision ?? existing?.revision ?? nextRev,
      title: compiled.metadata?.title || existing?.title || pageId,
      summary: compiled.metadata?.summary || "",
      width: compiled.metadata?.width || "column",
      lang: compiled.metadata?.lang || "zh-Hans",
      source,
      sourceHash: sha256(source),
      compiledJs: compiled.compiledJs,
      diagnostics: [],
      compileDurationMs: compiled.durationMs,
      referencedAssets: compiled.referencedAssets || [],
      assets: mergedAssets,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      revisions: [
        ...(existing?.revisions || []).slice(-19),
        {
          revision: nextRev,
          title: compiled.metadata?.title || pageId,
          sourceHash: sha256(source),
          createdAt: now,
          note: note || (nextRev === 1 ? "初始版本" : `修订 v${nextRev}`),
        },
      ],
    };
    // Legacy stores and bundled examples have a single readable head. Capture it before the first edit.
    if (existing && existing.firstAvailableRevision === undefined) this.#writeRevision(existing);
    this.#writeRevision(record);
    const nextPages = new Map(this.pages).set(pageId, record);
    this.#persistIndex(nextPages);
    this.pages = nextPages;
    this.memoryAssetUploads.delete(pageId);
    return { ok: true, page: record, durationMs: compiled.durationMs };
  }

  async deletePage(id) {
    await this.ensureSeeded();
    const existing = this.pages.get(id);
    if (!existing) throw pageError("PAGE_NOT_FOUND");
    if (existing.builtin) throw pageError("PAGE_DELETE_FORBIDDEN");
    const nextPages = new Map(this.pages);
    nextPages.delete(id);
    this.#persistIndex(nextPages);
    this.pages = nextPages;
    this.memoryRevisions.delete(id);
    this.memoryAssetUploads.delete(id);
    if (this.storageDir) {
      const dir = this.#pageDir(id);
      fs.rmSync(dir, { recursive: true, force: true });
    }
    return { ok: true, deleted: true, id };
  }

  async renderHtml({
    id,
    revision,
    source,
    theme = "light",
    widthOverride = null,
    standalone = false,
    assets = {},
  }) {
    await this.ensureSeeded();
    if (revision !== undefined && (!id || source !== undefined || Object.keys(assets).length))
      throw pageError("PAGE_REQUEST_INVALID");
    if (typeof source === "string" && source.trim()) {
      const compiled = await this.compiler.compile(source);
      if (!compiled.ok) {
        return { ok: false, diagnostics: compiled.diagnostics, durationMs: compiled.durationMs };
      }
      const existing = id ? this.pages.get(id) : null;
      const html = buildSandboxPageHtml({
        title: compiled.metadata?.title || "Shoggoth Page",
        compiledJs: compiled.compiledJs,
        assets: { ...(existing && this.getRegisteredAssets(existing)), ...assets },
        theme,
        widthOverride,
        standalone,
      });
      return {
        ok: true,
        html,
        metadata: compiled.metadata,
        durationMs: compiled.durationMs,
      };
    }

    const page = await this.getPage(id, revision);
    if (!page || !page.compiledJs) {
      const error =
        revision !== undefined && this.pages.has(id)
          ? pageError("PAGE_REVISION_UNAVAILABLE")
          : pageError("PAGE_NOT_FOUND");
      return {
        ok: false,
        diagnostics: [
          { stage: "store", line: 1, column: 1, code: error.code, message: error.message },
        ],
      };
    }
    const html = buildSandboxPageHtml({
      title: page.title,
      compiledJs: page.compiledJs,
      assets: { ...page.assets, ...assets },
      theme,
      widthOverride,
      standalone,
    });
    return {
      ok: true,
      html,
      metadata: {
        title: page.title,
        summary: page.summary,
        width: page.width,
        lang: page.lang,
        revision: page.revision,
        dataSources: (page.dataSources ?? []).map(({ id, refreshSeconds = 60 }) => ({
          id,
          refreshSeconds,
        })),
      },
      durationMs: page.compileDurationMs,
    };
  }
}

module.exports = { ShoggothPageStore, SAMPLE_GALLERY_ASSETS, projectPageSummary };
