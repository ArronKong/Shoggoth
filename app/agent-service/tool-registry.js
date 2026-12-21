"use strict";

const crypto = require("node:crypto");
const { VIEW_HEADERS } = require("./agent-definition-defaults");

const MAX_TOOLS_MARKDOWN_BYTES = 32 * 1024;
function descriptionExcerpt(value, maxBytes) {
  const bytes = Buffer.from(value, "utf8");
  if (bytes.length <= maxBytes) return value;
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return `${bytes.subarray(0, end).toString("utf8")}…`;
}

function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
    .join(",")}}`;
}

function clone(value) {
  return structuredClone(value);
}
function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

// These tools are only for a running card. A projection controls discovery,
// never authorization: the controller checks the live run and its card link.
const CARD_RUN_TOOLS = Object.freeze([
  "kanban_get",
  "kanban_update_progress",
  "kanban_add_comment",
  "kanban_request_complete",
]);
function modelVisible(tool, source) {
  return tool.modelVisible !== false || (source === "kanban" && CARD_RUN_TOOLS.includes(tool.tool));
}

function modelInputSchema(schema, source) {
  const workSource = schema?.properties?.source;
  if (source === "kanban" || !workSource?.enum?.includes("kanban")) return schema;
  return {
    ...schema,
    properties: {
      ...schema.properties,
      source: { ...workSource, enum: workSource.enum.filter((value) => value !== "kanban") },
    },
  };
}

function buildState({ capabilities, definitions, domainNotes = [], lifecycle = {} }) {
  if (
    !Array.isArray(capabilities) ||
    !Array.isArray(definitions) ||
    capabilities.length === 0 ||
    capabilities.length !== definitions.length
  ) {
    throw new TypeError("Tool Registry 能力与 schema 数量不一致");
  }
  const capabilityByName = new Map();
  for (const capability of capabilities) {
    if (
      !capability ||
      typeof capability.tool !== "string" ||
      capability.tool.length === 0 ||
      !["read", "write", "confirm", "destructive"].includes(capability.risk) ||
      capabilityByName.has(capability.tool)
    )
      throw new TypeError("Tool Registry capability 无效");
    capabilityByName.set(capability.tool, clone(capability));
  }
  const tools = definitions.map((definition) => {
    const capability = capabilityByName.get(definition?.name);
    if (!capability || !definition.inputSchema || typeof definition.description !== "string") {
      throw new TypeError("Tool Registry definition 无效");
    }
    return { ...clone(capability), definition: clone(definition), enabled: true };
  });
  if (new Set(tools.map((tool) => tool.tool)).size !== tools.length) {
    throw new TypeError("Tool Registry definition 重复");
  }
  const material = {
    schemaVersion: 1,
    tools,
    domainNotes: clone(domainNotes),
    lifecycle: clone(lifecycle),
  };
  const revision = crypto.createHash("sha256").update(canonicalJson(material)).digest("hex");
  return deepFreeze({ ...material, revision });
}

class ToolRegistry {
  constructor(input) {
    this.state = buildState(input);
  }
  get revision() {
    return this.state.revision;
  }
  get(name) {
    const tool = this.state.tools.find((candidate) => candidate.tool === name);
    return tool ? clone(tool) : null;
  }
  list() {
    return this.state.tools.map(clone);
  }
  // Capability checks need no MCP definitions. Read the current frozen
  // snapshot on every call and expose only the fields used in policy hashes.
  permissionMetadata() {
    return this.state.tools.map(({ tool, domain, description, risk, enabled, modelVisible }) => ({
      tool,
      domain,
      description,
      risk,
      enabled,
      modelVisible,
    }));
  }
  replace(input) {
    const next = buildState(input);
    this.state = next;
    return this.revision;
  }
  mcpDefinitions(source) {
    return this.state.tools
      .filter((tool) => tool.enabled && modelVisible(tool, source))
      .map((tool) => ({
        ...clone({
          ...tool.definition,
          inputSchema: modelInputSchema(tool.definition.inputSchema, source),
        }),
        _meta: {
          ...(tool.definition._meta || {}),
          "shoggoth/toolRegistryRevision": this.revision,
        },
      }));
  }
  publicProjection() {
    return {
      revision: this.revision,
      capabilities: this.state.tools
        .filter((tool) => tool.enabled && modelVisible(tool) && tool.uiVisible !== false)
        .map((tool) => ({
          domain: tool.domain,
          feature: tool.feature,
          tool: tool.tool,
          risk: tool.risk,
        })),
      uiOnly: clone(this.state.domainNotes),
      lifecycle: clone(this.state.lifecycle),
    };
  }
  // Every Runtime already receives the full tool list (or a tool search over
  // it), so the policy names only the domains to search, not every tool.
  developerSummary(source) {
    const domains = new Set();
    for (const tool of this.state.tools) {
      if (tool.enabled && modelVisible(tool, source)) domains.add(tool.domain);
    }
    return [
      `Shoggoth Tool Registry revision: ${this.revision}`,
      `Shoggoth product tool domains: ${[...domains].join(", ")}. Exact tool names, descriptions and input schemas come from the runtime's tool list or tool search; this summary never grants permissions.`,
    ].join("\n");
  }
  toolsMarkdown() {
    const visible = this.state.tools.filter((tool) => tool.enabled && modelVisible(tool));
    const render = (budget) =>
      [
        VIEW_HEADERS.TOOLS.trimEnd(),
        "",
        `Registry revision: \`${this.revision}\``,
        "",
        ...(Number.isFinite(budget)
          ? [
              "This is a bounded capability index. Descriptions may be excerpts; MCP tools/list supplies the full descriptions and input schemas for this same revision. This index never grants permissions.",
              "",
            ]
          : []),
        "| Tool | Domain | Risk | Description |",
        "|---|---|---|---|",
        ...visible.map(
          (tool) =>
            `| \`${tool.tool}\` | ${tool.domain} | ${tool.risk} | ${descriptionExcerpt(tool.description, budget).replace(/\|/gu, "\\|")} |`,
        ),
        "",
      ].join("\n");
    for (const budget of [Infinity, 512, 384, 256, 128, 64, 0]) {
      const document = render(budget);
      if (Buffer.byteLength(document, "utf8") <= MAX_TOOLS_MARKDOWN_BYTES) return document;
    }
    throw new RangeError("Tool Registry capability index exceeds its document limit");
  }
}

module.exports = {
  ToolRegistry,
  canonicalJson,
  descriptionExcerpt,
  MAX_TOOLS_MARKDOWN_BYTES,
  CARD_RUN_TOOLS,
  modelVisible,
  modelInputSchema,
};
