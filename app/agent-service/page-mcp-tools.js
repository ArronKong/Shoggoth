"use strict";

const { dataSourcesSchema, validDataSources } = require("./page-data-sources");

// Runtime discovery must not initialize ProductStore or any private data root.
const PAGE_ID_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$";
const ASSET_NAME_PATTERN = "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$";
const SDK_TOPICS = ["all", "shell", "data", "controls", "charts", "diagrams", "media", "rules"];

const PAGE_MCP_TOOL_DEFINITIONS = Object.freeze([
  {
    name: "page_sdk_reference",
    inputSchema: {
      type: "object",
      properties: {
        uri: {
          type: "string",
          maxLength: 1024,
          description: "Listed URI to sample with serverId.",
        },
        serverId: {
          type: "string",
          maxLength: 128,
          description: "With topic=data, list this connector’s resources.",
        },
        topic: {
          type: "string",
          enum: SDK_TOPICS,
          description: "Defaults to all.",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "page_write",
    inputSchema: {
      type: "object",
      properties: {
        source: {
          type: "string",
          minLength: 1,
          maxLength: 48 * 1024,
          description: "Inline Page SDK TSX. For larger sources use sourceFile.",
        },
        sourceFile: {
          type: "string",
          minLength: 1,
          maxLength: 1024,
          description: "Workspace-relative UTF-8 TSX, up to 256 KiB.",
        },
        pageId: {
          type: "string",
          pattern: PAGE_ID_PATTERN,
          description: "Stable ID to create or revise. Omit for a new ID.",
        },
        note: {
          type: "string",
          maxLength: 240,
          description: "Revision note.",
        },
        dataSources: dataSourcesSchema,
        assetFiles: {
          type: "object",
          maxProperties: 16,
          additionalProperties: { type: "string", minLength: 1, maxLength: 1024 },
          description:
            "Optional map of assetName (e.g. 'chart.png') to workspace-relative file path, exposed as asset:<assetName>.",
        },
      },
      oneOf: [
        { type: "object", required: ["source"] },
        { type: "object", required: ["sourceFile"] },
      ],
      additionalProperties: false,
    },
  },
  {
    name: "page_read",
    inputSchema: {
      type: "object",
      properties: {
        pageId: {
          type: "string",
          pattern: PAGE_ID_PATTERN,
          description:
            "Page ID to read. Omit to list existing pages (current session pages first).",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description:
            "Continue at nextOffset (list index without pageId, TSX character offset with pageId).",
        },
        maxBytes: {
          type: "integer",
          minimum: 256,
          maximum: 32 * 1024,
          description: "Maximum UTF-8 bytes of TSX source to return (default 16384).",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
  {
    name: "page_send",
    inputSchema: {
      type: "object",
      properties: {
        pageId: {
          type: "string",
          pattern: PAGE_ID_PATTERN,
          description: "Existing Page ID from page_read or a chat card.",
        },
        revision: {
          type: "integer",
          minimum: 1,
          description: "A specific saved version. Omit for the latest.",
        },
      },
      required: ["pageId"],
      additionalProperties: false,
    },
  },
  {
    name: "page_asset_upload",
    inputSchema: {
      type: "object",
      properties: {
        relativePath: {
          type: "string",
          minLength: 1,
          maxLength: 1024,
          description:
            "Relative path inside the current WorkRun workspace to a local image, audio, or video file (max 5 MiB).",
        },
        assetName: {
          type: "string",
          pattern: ASSET_NAME_PATTERN,
          description:
            "Optional asset identifier used in TSX as asset:<assetName>. Defaults to the sanitized file basename.",
        },
        pageId: {
          type: "string",
          pattern: PAGE_ID_PATTERN,
          description:
            "Optional existing pageId to attach the asset to immediately. Omit to stage for the next page_write in this session.",
        },
      },
      required: ["relativePath"],
      additionalProperties: false,
    },
  },
]);

const PAGE_MCP_WRITE_TOOLS = Object.freeze(["page_write", "page_send", "page_asset_upload"]);
const PAGE_TOOL_BY_NAME = new Map(PAGE_MCP_TOOL_DEFINITIONS.map((def) => [def.name, def]));
const PAGE_ID_RE = new RegExp(PAGE_ID_PATTERN, "u");
const ASSET_NAME_RE = new RegExp(ASSET_NAME_PATTERN, "u");

function isPlainObject(value) {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function validString(value, { min = 0, max = Infinity, allowEmpty = false } = {}) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    value.length >= min &&
    value.length <= max &&
    (allowEmpty || Boolean(value.trim()))
  );
}

function isPageMcpTool(name) {
  return PAGE_TOOL_BY_NAME.has(name);
}

function validatePageMcpArguments(name, args) {
  if (!isPageMcpTool(name) || !isPlainObject(args)) return false;
  try {
    if (Buffer.byteLength(JSON.stringify(args), "utf8") > 56 * 1024) return false;
  } catch {
    return false;
  }

  if (name === "page_sdk_reference") {
    const keys = Object.keys(args);
    if (keys.some((k) => k !== "topic" && k !== "serverId" && k !== "uri")) return false;
    if (
      args.serverId !== undefined &&
      (args.topic !== "data" ||
        typeof args.serverId !== "string" ||
        !/^[\w.:-]{1,128}$/u.test(args.serverId))
    )
      return false;
    if (
      args.uri !== undefined &&
      (args.topic !== "data" ||
        !validDataSources([
          { id: "preview", kind: "mcp-resource", serverId: args.serverId, uri: args.uri },
        ]))
    )
      return false;
    return (
      args.topic === undefined ||
      (typeof args.topic === "string" && SDK_TOPICS.includes(args.topic))
    );
  }

  if (name === "page_write") {
    const allowed = new Set([
      "source",
      "sourceFile",
      "pageId",
      "note",
      "assetFiles",
      "dataSources",
    ]);
    if (Object.keys(args).some((k) => !allowed.has(k))) return false;
    const hasSource = Object.hasOwn(args, "source");
    const hasFile = Object.hasOwn(args, "sourceFile");
    if (Number(hasSource) + Number(hasFile) !== 1) return false;
    if (hasSource && !validString(args.source, { min: 1, max: 48 * 1024 })) return false;
    if (hasFile && !validString(args.sourceFile, { min: 1, max: 1024 })) return false;
    if (
      Object.hasOwn(args, "pageId") &&
      (!validString(args.pageId, { min: 1, max: 64 }) || !PAGE_ID_RE.test(args.pageId))
    ) {
      return false;
    }
    if (
      Object.hasOwn(args, "note") &&
      !validString(args.note, { min: 0, max: 240, allowEmpty: true })
    ) {
      return false;
    }
    if (Object.hasOwn(args, "dataSources") && !validDataSources(args.dataSources)) return false;
    if (Object.hasOwn(args, "assetFiles")) {
      if (!isPlainObject(args.assetFiles)) return false;
      const entries = Object.entries(args.assetFiles);
      if (entries.length > 16) return false;
      for (const [k, v] of entries) {
        if (!ASSET_NAME_RE.test(k) || !validString(v, { min: 1, max: 1024 })) return false;
      }
    }
    return true;
  }

  if (name === "page_send") {
    return (
      Object.keys(args).every((key) => key === "pageId" || key === "revision") &&
      Object.hasOwn(args, "pageId") &&
      validString(args.pageId, { min: 1, max: 64 }) &&
      PAGE_ID_RE.test(args.pageId) &&
      (!Object.hasOwn(args, "revision") ||
        (Number.isSafeInteger(args.revision) && args.revision >= 1))
    );
  }

  if (name === "page_read") {
    const allowed = new Set(["pageId", "offset", "maxBytes"]);
    if (Object.keys(args).some((k) => !allowed.has(k))) return false;
    if (
      Object.hasOwn(args, "pageId") &&
      (!validString(args.pageId, { min: 1, max: 64 }) || !PAGE_ID_RE.test(args.pageId))
    ) {
      return false;
    }
    if (Object.hasOwn(args, "offset") && (!Number.isSafeInteger(args.offset) || args.offset < 0)) {
      return false;
    }
    if (
      Object.hasOwn(args, "maxBytes") &&
      (!Number.isSafeInteger(args.maxBytes) || args.maxBytes < 256 || args.maxBytes > 32 * 1024)
    ) {
      return false;
    }
    return true;
  }

  if (name === "page_asset_upload") {
    const allowed = new Set(["relativePath", "assetName", "pageId"]);
    if (Object.keys(args).some((k) => !allowed.has(k))) return false;
    if (
      !Object.hasOwn(args, "relativePath") ||
      !validString(args.relativePath, { min: 1, max: 1024 })
    ) {
      return false;
    }
    if (
      Object.hasOwn(args, "assetName") &&
      (!validString(args.assetName, { min: 1, max: 128 }) || !ASSET_NAME_RE.test(args.assetName))
    ) {
      return false;
    }
    if (
      Object.hasOwn(args, "pageId") &&
      (!validString(args.pageId, { min: 1, max: 64 }) || !PAGE_ID_RE.test(args.pageId))
    ) {
      return false;
    }
    return true;
  }

  return false;
}

module.exports = {
  PAGE_MCP_TOOL_DEFINITIONS,
  PAGE_MCP_WRITE_TOOLS,
  isPageMcpTool,
  validatePageMcpArguments,
};
