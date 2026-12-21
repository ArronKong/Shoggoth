"use strict";

const { validDataSources } = require("./page-data-sources");

const PAGE_PART_VERSION = 1;
const PAGE_QUOTE_MIME_TYPE = "text/vnd.shoggoth.page+tsx";
const PAGE_WIDTHS = Object.freeze(["column", "wide", "full"]);
const PAGE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const ASSET_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const TRANSFER_ID_PATTERN = /^[a-f0-9-]{8,64}$/u;

const PAGE_RPC_METHODS = Object.freeze([
  "page.list",
  "page.get",
  "page.upload.chunk",
  "page.compile",
  "page.save",
  "page.source.read",
  "page.render.open",
  "page.render.read",
  "page.sdk",
  "page.delete",
]);

const PAGE_PUBLIC_MESSAGES = Object.freeze({
  PAGE_REQUEST_INVALID: "页面组件请求参数无效",
  PAGE_NOT_FOUND: "未找到指定的页面组件",
  PAGE_REVISION_UNAVAILABLE: "这个版本的页面内容未保留。",
  PAGE_SCOPE_MISMATCH: "页面组件归属或当前对话作用域无效",
  PAGE_COMPILE_FAILED: "页面组件 TSX 编译或安全校验未通过",
  PAGE_SOURCE_ACCESS_DENIED: "页面数据源的连接器访问权限已失效",
  PAGE_SOURCE_INVALID: "页面源码文件无效、超限或超出当前工作区范围",
  PAGE_ASSET_INVALID: "本地媒体资产格式不受支持或路径超出当前工作区范围",
  PAGE_ASSET_TOO_LARGE: "本地媒体资产超过 5 MiB 上限",
  PAGE_DELETE_FORBIDDEN: "内置示例页面不支持删除",
  PAGE_STORAGE_UNAVAILABLE: "页面组件持久化存储暂不可用",
});

function pageError(code, detail) {
  const safeCode = Object.hasOwn(PAGE_PUBLIC_MESSAGES, code) ? code : "PAGE_REQUEST_INVALID";
  const err = new Error(detail || PAGE_PUBLIC_MESSAGES[safeCode]);
  Object.defineProperty(err, "code", { value: safeCode, enumerable: true });
  return err;
}

function isPlainObject(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function cleanText(value, maxLen, { allowEmpty = false } = {}) {
  if (typeof value !== "string") return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  if (!value.isWellFormed() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value))
    return null;
  const trimmed = value.trim();
  if (!allowEmpty && !trimmed) return null;
  if (value.length > maxLen) return null;
  return trimmed;
}

function normalizePagePart(raw) {
  if (!isPlainObject(raw)) throw pageError("PAGE_REQUEST_INVALID");
  const required = [
    "type",
    "schemaVersion",
    "pageId",
    "revision",
    "sourceEventId",
    "segmentId",
    "title",
    "summary",
    "width",
    "lang",
  ];
  const keys = Object.keys(raw);
  if (keys.length !== required.length || required.some((key) => !Object.hasOwn(raw, key))) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  if (raw.type !== "page_artifact" || raw.schemaVersion !== PAGE_PART_VERSION) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  if (typeof raw.pageId !== "string" || !PAGE_ID_PATTERN.test(raw.pageId)) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  if (!Number.isSafeInteger(raw.revision) || raw.revision < 1) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  if (typeof raw.sourceEventId !== "string" || !OPAQUE_ID_PATTERN.test(raw.sourceEventId)) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  if (typeof raw.segmentId !== "string" || !OPAQUE_ID_PATTERN.test(raw.segmentId)) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  const title = cleanText(raw.title, 160);
  const summary = cleanText(raw.summary, 600, { allowEmpty: true });
  const lang = cleanText(raw.lang, 32);
  if (!title || summary === null || !lang || !PAGE_WIDTHS.includes(raw.width)) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  const part = {
    type: "page_artifact",
    schemaVersion: PAGE_PART_VERSION,
    pageId: raw.pageId,
    revision: raw.revision,
    sourceEventId: raw.sourceEventId,
    segmentId: raw.segmentId,
    title,
    summary,
    width: raw.width,
    lang,
  };
  if (Buffer.byteLength(JSON.stringify(part), "utf8") > 8192) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  return part;
}

function pageSummaryFallbackText(part) {
  return part.summary ? `[页面：${part.title}] ${part.summary}` : `[页面：${part.title}]`;
}

function validatePageRpcParams(method, raw) {
  if (!PAGE_RPC_METHODS.includes(method)) throw pageError("PAGE_REQUEST_INVALID");
  const params = raw === undefined || raw === null ? {} : raw;
  if (!isPlainObject(params)) throw pageError("PAGE_REQUEST_INVALID");

  if (method === "page.list") {
    const allowed = new Set(["profileId", "sessionKey"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    const out = {};
    if (params.profileId !== undefined) {
      if (typeof params.profileId !== "string" || params.profileId.length > 128)
        throw pageError("PAGE_REQUEST_INVALID");
      out.profileId = params.profileId;
    }
    if (params.sessionKey !== undefined) {
      if (typeof params.sessionKey !== "string" || params.sessionKey.length > 512)
        throw pageError("PAGE_REQUEST_INVALID");
      out.sessionKey = params.sessionKey;
    }
    return out;
  }

  if (method === "page.sdk") {
    const allowed = new Set(["topic"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    if (
      params.topic !== undefined &&
      (typeof params.topic !== "string" || params.topic.length > 32)
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    return { topic: params.topic || "all" };
  }

  if (method === "page.delete") {
    if (
      Object.keys(params).length !== 1 ||
      typeof params.id !== "string" ||
      !PAGE_ID_PATTERN.test(params.id)
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    return { id: params.id };
  }

  if (method === "page.get") {
    const allowed = new Set(["id", "revision", "offset", "maxBytes", "includeChat"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    if (typeof params.id !== "string" || !PAGE_ID_PATTERN.test(params.id))
      throw pageError("PAGE_REQUEST_INVALID");
    const offset = params.offset === undefined ? 0 : params.offset;
    const maxBytes = params.maxBytes === undefined ? 24 * 1024 : params.maxBytes;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 256 ||
      maxBytes > 32 * 1024
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    if (
      params.revision !== undefined &&
      (!Number.isSafeInteger(params.revision) || params.revision < 1)
    )
      throw pageError("PAGE_REQUEST_INVALID");
    if (params.includeChat !== undefined && (params.includeChat !== true || offset !== 0))
      throw pageError("PAGE_REQUEST_INVALID");
    return {
      id: params.id,
      ...(params.revision !== undefined && { revision: params.revision }),
      offset,
      maxBytes,
      ...(params.includeChat && { includeChat: true }),
    };
  }

  if (method === "page.upload.chunk") {
    const allowed = new Set(["uploadId", "index", "chunk", "done"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    if (
      typeof params.uploadId !== "string" ||
      !TRANSFER_ID_PATTERN.test(params.uploadId) ||
      !Number.isSafeInteger(params.index) ||
      params.index < 0 ||
      params.index > 32 ||
      typeof params.chunk !== "string" ||
      Buffer.byteLength(params.chunk, "utf8") > 36 * 1024 ||
      typeof params.done !== "boolean"
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    return {
      uploadId: params.uploadId,
      index: params.index,
      chunk: params.chunk,
      done: params.done,
    };
  }

  if (method === "page.compile") {
    const allowed = new Set(["source", "uploadId"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    const hasSource = typeof params.source === "string";
    const hasUpload =
      typeof params.uploadId === "string" && TRANSFER_ID_PATTERN.test(params.uploadId);
    if (Number(hasSource) + Number(hasUpload) !== 1) throw pageError("PAGE_REQUEST_INVALID");
    if (hasSource && Buffer.byteLength(params.source, "utf8") > 48 * 1024)
      throw pageError("PAGE_REQUEST_INVALID");
    return hasSource ? { source: params.source } : { uploadId: params.uploadId };
  }

  if (method === "page.source.read") {
    if (
      Object.keys(params).length !== 3 ||
      typeof params.id !== "string" ||
      !PAGE_ID_PATTERN.test(params.id) ||
      typeof params.sourceId !== "string" ||
      !PAGE_ID_PATTERN.test(params.sourceId) ||
      !Number.isSafeInteger(params.revision) ||
      params.revision < 1
    )
      throw pageError("PAGE_REQUEST_INVALID");
    return { id: params.id, revision: params.revision, sourceId: params.sourceId };
  }

  if (method === "page.save") {
    if (params.dataSources !== undefined && !validDataSources(params.dataSources))
      throw pageError("PAGE_REQUEST_INVALID");
    const allowed = new Set(["id", "source", "uploadId", "note", "dataSources"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    const hasSource = typeof params.source === "string" && Boolean(params.source.trim());
    const hasUpload =
      typeof params.uploadId === "string" && TRANSFER_ID_PATTERN.test(params.uploadId);
    if (Number(hasSource) + Number(hasUpload) !== 1) throw pageError("PAGE_REQUEST_INVALID");
    if (hasSource && Buffer.byteLength(params.source, "utf8") > 48 * 1024)
      throw pageError("PAGE_REQUEST_INVALID");
    if (
      params.id !== undefined &&
      params.id !== null &&
      (typeof params.id !== "string" || !PAGE_ID_PATTERN.test(params.id))
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    if (
      params.note !== undefined &&
      (typeof params.note !== "string" || params.note.length > 300)
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    return {
      id: params.id || undefined,
      ...(hasSource ? { source: params.source } : { uploadId: params.uploadId }),
      note: params.note,
      ...(params.dataSources !== undefined && { dataSources: params.dataSources }),
    };
  }

  if (method === "page.render.open") {
    const allowed = new Set([
      "id",
      "revision",
      "source",
      "uploadId",
      "theme",
      "widthOverride",
      "standalone",
    ]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    if (
      params.id !== undefined &&
      params.id !== null &&
      (typeof params.id !== "string" || !PAGE_ID_PATTERN.test(params.id))
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    if (
      params.source !== undefined &&
      (typeof params.source !== "string" || Buffer.byteLength(params.source, "utf8") > 48 * 1024)
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    if (
      params.uploadId !== undefined &&
      (typeof params.uploadId !== "string" || !TRANSFER_ID_PATTERN.test(params.uploadId))
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    if (!params.id && !params.source && !params.uploadId) throw pageError("PAGE_REQUEST_INVALID");
    if (
      params.revision !== undefined &&
      (!Number.isSafeInteger(params.revision) ||
        params.revision < 1 ||
        !params.id ||
        params.source !== undefined ||
        params.uploadId !== undefined)
    )
      throw pageError("PAGE_REQUEST_INVALID");
    const theme = params.theme === "dark" ? "dark" : "light";
    const widthOverride = PAGE_WIDTHS.includes(params.widthOverride) ? params.widthOverride : null;
    return {
      id: params.id || undefined,
      ...(params.revision !== undefined && { revision: params.revision }),
      source: params.source,
      uploadId: params.uploadId,
      theme,
      widthOverride,
      standalone: params.standalone === true,
    };
  }

  if (method === "page.render.read") {
    const allowed = new Set(["renderId", "offset", "maxBytes"]);
    if (Object.keys(params).some((key) => !allowed.has(key)))
      throw pageError("PAGE_REQUEST_INVALID");
    if (typeof params.renderId !== "string" || !TRANSFER_ID_PATTERN.test(params.renderId)) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    const offset = params.offset === undefined ? 0 : params.offset;
    const maxBytes = params.maxBytes === undefined ? 28 * 1024 : params.maxBytes;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(maxBytes) ||
      maxBytes < 1024 ||
      maxBytes > 32 * 1024
    ) {
      throw pageError("PAGE_REQUEST_INVALID");
    }
    return { renderId: params.renderId, offset, maxBytes };
  }

  throw pageError("PAGE_REQUEST_INVALID");
}

function validatePageRpcResult(method, value) {
  if (
    !PAGE_RPC_METHODS.includes(method) ||
    !isPlainObject(value) ||
    typeof value.ok !== "boolean"
  ) {
    throw pageError("PAGE_REQUEST_INVALID");
  }
  return structuredClone(value);
}

module.exports = {
  PAGE_QUOTE_MIME_TYPE,
  PAGE_PART_VERSION,
  PAGE_WIDTHS,
  PAGE_ID_PATTERN,
  OPAQUE_ID_PATTERN,
  ASSET_NAME_PATTERN,
  PAGE_RPC_METHODS,
  PAGE_PUBLIC_MESSAGES,
  pageError,
  normalizePagePart,
  pageSummaryFallbackText,
  validatePageRpcParams,
  validatePageRpcResult,
};
