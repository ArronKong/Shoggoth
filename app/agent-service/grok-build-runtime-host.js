"use strict";
const { runtimeFailureDetail } = require("./runtime-failure-detail");

const { executionTimeoutMs, isExecutionTimeoutMs } = require("../execution-timeout");
const { projectLedgerSession } = require("./runtime-ledger-content");
const { openRuntimeLedger, settledRuntimeSession } = require("./runtime-shared-ledger");

const { imageAttachments } = require("./chat-attachments");

const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { fileURLToPath, pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const { imageReferences } = require("../core/session-image-media");
const { GrokBuildAcpJsonlClient } = require("./grok-build-acp-jsonl");
const { safeSnapshot } = require("./codex-event-snapshot");
const { GrokBuildRuntimeLedger } = require("./grok-build-runtime-ledger");
const { readGrokUsage } = require("./grok-build-usage");
const { readGrokSessionContext } = require("./grok-build-session-context");
const { quotaScopeDigest, quotaSnapshot } = require("../core/oauth-account-quota");
const {
  GROK_BUILD_RUNTIME,
  buildGrokBuildArgs,
  grokBuildWorkspaceShardId,
  normalizeGrokBuildPermissionPolicy,
  normalizeGrokBuildWorkspace,
  resolveGrokBuildBinary,
  resolveGrokBuildExecutable,
} = require("./grok-build-runtime-paths");
const { validateRegisteredSecrets } = require("./codex-rpc-safety");
const { effortId } = require("./model-reasoning-catalog");
const { runtimeBinding, validRuntimeProfileId } = require("./runtime-adapter");
const { normalizeRuntimeCommands, parseRuntimeCommand } = require("./runtime-commands");
const { mergeNativeCommands, requireRuntimeCommand } = require("./native-cli-commands");
const { validateResolvedEnvironment } = require("./runtime-account-resolver");
const { readPrivateFile } = require("./private-file");
const { classifyProviderFailure, classifyProviderLimit } = require("./runtime-provider-errors");
const { unknownRuntimeContextUsage } = require("./runtime-context-usage");
const { serviceError } = require("./security");

// A written prompt with an unknown receipt can only run in the process that
// received it. The shared workspace ledger is reopened only after every host
// of the previous generation stopped, so liveness is kept per ledger instance.
const LIVE_UNKNOWN_TURNS = new WeakMap();

const PARENT_ENV_ALLOWLIST = Object.freeze([
  "HOME",
  "PATH",
  "TMPDIR",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TERM",
  "COLORTERM",
  "USER",
  "LOGNAME",
  "SHELL",
]);
const PROXY_ENV_KEYS = Object.freeze([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
]);
const PROXY_URL_ENV_KEYS = new Set([
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
]);
const FIXED_NO_PROXY = Object.freeze(["localhost", "127.0.0.1", "::1", ".local"]);
const GROK_BUILD_PROXY_TARGET_URL = "https://cli-chat-proxy.grok.com/v1/responses";
const MAX_PROXY_RESOLUTION_BYTES = 16 * 1024;
const MAX_PROXY_URL_BYTES = 4096;
const GROK_COMPAT_DISABLE_ENV = Object.freeze(
  ["CLAUDE", "CURSOR", "CODEX"].flatMap((agent) =>
    ["SKILLS", "RULES", "AGENTS", "MCPS", "HOOKS", "SESSIONS"].map(
      (surface) => `GROK_${agent}_${surface}_ENABLED`,
    ),
  ),
);
const RESERVED_ENV = new Set([
  "GROK_HOME",
  "HOME",
  "PATH",
  "TMPDIR",
  "GROK_MEMORY",
  ...PROXY_ENV_KEYS,
  ...GROK_COMPAT_DISABLE_ENV,
]);
const STOP_REASONS = new Set([
  "end_turn",
  "max_tokens",
  "max_turn_requests",
  "refusal",
  "cancelled",
]);
const PERMISSION_KINDS = new Set(["allow_once", "allow_always", "reject_once", "reject_always"]);
const TOOL_KINDS = new Set([
  "read",
  "edit",
  "delete",
  "move",
  "search",
  "execute",
  "think",
  "fetch",
  "switch_mode",
  "other",
]);
const TOOL_STATUSES = new Set(["pending", "in_progress", "completed", "failed"]);
const PLAN_PRIORITIES = new Set(["high", "medium", "low"]);
const PLAN_STATUSES = new Set(["pending", "in_progress", "completed"]);
const { MESSAGE_BYTES: MAX_ASSISTANT_MESSAGE_BYTES } = require("./runtime-capacity");
const MAX_TURN_TRANSCRIPT_BYTES = MAX_ASSISTANT_MESSAGE_BYTES;
const MAX_TURN_MESSAGES = 1024;
const SESSION_UPDATE_KINDS = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
  "available_commands_update",
  "current_mode_update",
  "config_option_update",
  "session_info_update",
  "usage_update",
]);
const TURN_ACCEPTANCE_UPDATE_KINDS = new Set([
  "user_message_chunk",
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "plan",
]);
// ACP auth methods are interaction-capable unless a specific protocol method has been
// verified non-interactive. Grok 1.0.13's `grok.com` method starts OAuth/device auth.
const EAGER_HEADLESS_AUTH_METHOD_IDS = new Set();
const GROK_BUILD_BOOTSTRAP_COMMANDS = normalizeRuntimeCommands([
  { name: "compact", description: "Compact conversation history", args: "[instructions]" },
  { name: "context", description: "Show current context usage" },
  { name: "review", description: "Review the current code changes", args: "[instructions]" },
  { name: "skills", description: "List or invoke available skills", args: "[skill]" },
]);

function hostError(code, message) {
  return serviceError(code, message);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function safeString(value, maxBytes, { empty = false, absolute = false } = {}) {
  return (
    typeof value === "string" &&
    (empty || value.length > 0) &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes &&
    (!absolute || path.isAbsolute(value))
  );
}

function plain(value) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

const GROK_IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".bmp",
  ".avif",
]);
const GROK_IMAGE_TOOL_NAMES = new Set([
  "imagegen",
  "imageedit",
  "imagegenerate",
  "generateimage",
  "editimage",
]);
const GROK_IMAGE_PATH_KEYS = [
  "path",
  "savedPath",
  "saved_path",
  "output_path",
  "outputPath",
  "file",
  "filePath",
  "file_path",
];

function isGrokImageTool(names) {
  for (const raw of names) {
    if (typeof raw !== "string" || !raw) continue;
    const trimmed = raw.trim();
    const parts = trimmed.split(/(?:__|[./:])/u);
    const head = (parts[0] || "").replace(/[^a-z0-9]/giu, "").toLowerCase();
    const tail = (parts.at(-1) || "").replace(/[^a-z0-9]/giu, "").toLowerCase();
    if (
      GROK_IMAGE_TOOL_NAMES.has(head) ||
      GROK_IMAGE_TOOL_NAMES.has(tail) ||
      /^(?:generate|edit)\s+image\b/iu.test(trimmed)
    )
      return true;
  }
  return false;
}

function collectGeneratedImagePaths(value, cwd, out, depth = 0) {
  if (depth > 8 || out.length >= 16 || value === null || value === undefined) return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length <= 64 * 1024 && (trimmed.startsWith("{") || trimmed.startsWith("["))) {
      try {
        collectGeneratedImagePaths(JSON.parse(trimmed), cwd, out, depth + 1);
      } catch {
        /* plain text output */
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectGeneratedImagePaths(item, cwd, out, depth + 1);
    return;
  }
  if (typeof value !== "object") return;
  for (const key of GROK_IMAGE_PATH_KEYS) {
    const raw = value[key];
    // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
    if (typeof raw !== "string" || !raw.trim() || raw.length > 4096 || /[\x00-\x1f\x7f]/.test(raw))
      continue;
    let candidate = raw.trim();
    if (/^file:/i.test(candidate)) {
      try {
        candidate = fileURLToPath(candidate);
      } catch {
        continue;
      }
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(candidate) || candidate.startsWith("//")) continue;
    if (!path.isAbsolute(candidate)) {
      if (typeof cwd !== "string" || !path.isAbsolute(cwd)) continue;
      candidate = path.resolve(cwd, candidate);
    } else {
      candidate = path.resolve(candidate);
    }
    if (
      GROK_IMAGE_EXTENSIONS.has(path.extname(candidate).toLowerCase()) &&
      !out.includes(candidate)
    ) {
      out.push(candidate);
    }
  }
  for (const child of Object.values(value)) {
    if (child && (typeof child === "object" || typeof child === "string")) {
      collectGeneratedImagePaths(child, cwd, out, depth + 1);
    }
  }
}

// X tools return their arguments in a JSON string on the receipt, unlike web
// search's action.query. This is display metadata, never a dispatch identity.
function completedToolInput(output) {
  if (!plain(output)) return undefined;
  if (plain(output.action) && typeof output.action.query === "string" && output.action.query) {
    return { query: output.action.query };
  }
  if (
    !["x_semantic_search", "x_keyword_search", "x_thread_fetch"].includes(output.name) ||
    typeof output.input !== "string" ||
    Buffer.byteLength(output.input) > 64 * 1024
  )
    return undefined;
  let input;
  try {
    input = JSON.parse(output.input);
  } catch {
    return undefined;
  }
  if (!plain(input)) return undefined;
  const key = output.name === "x_thread_fetch" ? "post_id" : "query";
  if (!safeString(input[key], 64 * 1024)) return undefined;
  return { operation: output.name, [key]: input[key] };
}

function defined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function namedSecretValues(entries) {
  const candidates = [];
  for (const [name, value] of Object.entries(entries)) {
    if (
      /(?:authorization|cookie|credential|nonce|password|secret|token|api[_-]?key)/iu.test(name) &&
      typeof value === "string" &&
      Buffer.byteLength(value, "utf8") >= 4
    ) {
      candidates.push(value);
    }
  }
  return candidates;
}

function sessionById(data, sessionId) {
  return data.sessions.find((session) => session.id === sessionId) || null;
}

function turnByOperation(session, operationId) {
  return session?.turns.find((turn) => turn.operationId === operationId) || null;
}

function turnById(session, turnId) {
  return session?.turns.find((turn) => turn.id === turnId) || null;
}

function canonicalAttachmentValue(value, depth = 0) {
  if (depth > 16)
    throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Grok Build attachment is too deeply nested");
  if (
    value === null ||
    typeof value === "boolean" ||
    (typeof value === "string" && value.isWellFormed()) ||
    (typeof value === "number" && Number.isFinite(value))
  )
    return value;
  if (Array.isArray(value))
    return Array.from(value, (item) => canonicalAttachmentValue(item, depth + 1));
  if (plain(value)) {
    const entries = Object.keys(value)
      .sort()
      .map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor || !Object.hasOwn(descriptor, "value")) {
          throw hostError(
            "RUNTIME_TURN_PARAMS_INVALID",
            "Grok Build attachment must contain data fields",
          );
        }
        return [key, canonicalAttachmentValue(descriptor.value, depth + 1)];
      });
    return Object.fromEntries(entries);
  }
  throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Grok Build attachment is not JSON data");
}

function fingerprintAttachments(attachments) {
  if (attachments === undefined || attachments === null) return [];
  if (!Array.isArray(attachments) || attachments.some((attachment) => !plain(attachment))) {
    throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Grok Build attachments are invalid");
  }
  return canonicalAttachmentValue(attachments);
}

function inputFingerprint(input, attachments) {
  const fields = [
    input.sessionId,
    input.operationId,
    input.prompt,
    input.context ?? null,
    input.model ?? null,
    input.cwd ?? null,
    input.permissionPolicy ?? null,
    input.permissionMode ?? null,
  ];
  fields.push(attachments);
  // Keep the v2 fingerprint byte-for-byte for existing turns without holding
  // the base64 representation of every group image in memory at once.
  const hash = crypto.createHash("sha256").update(JSON.stringify(fields).slice(0, -1)).update(",[");
  let separator = "";
  for (const image of require("./chat-attachments").inlineImageAttachments(attachments)) {
    hash.update(separator).update(JSON.stringify(image));
    separator = ",";
  }
  hash.update("]");
  if (input.turnDeveloperInstructions != null)
    hash
      .update(",")
      .update(
        JSON.stringify(require("./native-instruction-delivery").turnInstructionFingerprint(input)),
      );
  if (input.thinkingLevel != null)
    hash.update(",").update(JSON.stringify({ thinkingLevel: input.thinkingLevel }));
  return hash.update("]").digest("hex");
}

function normalizePermissionMode(value) {
  const mode = value || "ask";
  if (!["ask", "auto", "always-approve"].includes(mode)) {
    throw hostError("RUNTIME_PERMISSION_POLICY_INVALID", "Grok Build permission mode is invalid");
  }
  return mode;
}

function permissionMeta(mode) {
  return { yoloMode: mode === "always-approve", autoMode: mode === "auto" };
}

function makeDeferred() {
  const deferred = { settled: false, resolve: null, reject: null, promise: null };
  deferred.promise = new Promise((resolve, reject) => {
    deferred.resolve = (value) => {
      if (deferred.settled) return false;
      deferred.settled = true;
      resolve(value);
      return true;
    };
    deferred.reject = (error) => {
      if (deferred.settled) return false;
      deferred.settled = true;
      reject(error);
      return true;
    };
  });
  deferred.promise.catch(() => {});
  return deferred;
}

function validateHeaderEntry(value, label) {
  if (
    !plain(value) ||
    Object.keys(value).some((key) => !["name", "value"].includes(key)) ||
    !safeString(value.name, 256) ||
    !safeString(value.value, 16 * 1024, { empty: true })
  ) {
    throw hostError("GROK_BUILD_MCP_INVALID", `Grok Build ${label} is invalid`);
  }
  return { name: value.name, value: value.value };
}

function validateHttpHeaderEntry(value) {
  const entry = validateHeaderEntry(value, "MCP header");
  if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(entry.name) || /[\r\n]/u.test(entry.value)) {
    throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP header is unsafe");
  }
  return entry;
}

function validateEnvEntry(value) {
  const entry = validateHeaderEntry(value, "MCP environment entry");
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(entry.name)) {
    throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP environment name is invalid");
  }
  return entry;
}

function optionalSafeString(value, maxBytes) {
  return value === undefined || value === null || safeString(value, maxBytes, { empty: true });
}

function validContentChunk(update) {
  if (
    !plain(update.content) ||
    update.content.type !== "text" ||
    !optionalSafeString(update.messageId, 512)
  )
    return false;
  return safeString(update.content.text, MAX_ASSISTANT_MESSAGE_BYTES, { empty: true });
}

function validToolUpdate(update, creation) {
  return (
    safeString(update.toolCallId, 512) &&
    (!creation || safeString(update.title, 16 * 1024)) &&
    optionalSafeString(update.title, 16 * 1024) &&
    (update.kind === undefined || update.kind === null || TOOL_KINDS.has(update.kind)) &&
    (update.status === undefined || update.status === null || TOOL_STATUSES.has(update.status))
  );
}

function validPlan(update) {
  return (
    Array.isArray(update.entries) &&
    update.entries.length <= 256 &&
    update.entries.every(
      (entry) =>
        plain(entry) &&
        safeString(entry.content, 16 * 1024) &&
        PLAN_PRIORITIES.has(entry.priority) &&
        PLAN_STATUSES.has(entry.status),
    )
  );
}

function validAuxiliaryUpdate(update) {
  if (update.sessionUpdate === "available_commands_update") {
    return (
      Array.isArray(update.availableCommands) &&
      update.availableCommands.length <= 256 &&
      update.availableCommands.every(
        (command) =>
          plain(command) &&
          safeString(command.name, 512) &&
          safeString(command.description, 16 * 1024),
      )
    );
  }
  if (update.sessionUpdate === "current_mode_update") {
    return safeString(update.currentModeId, 512);
  }
  if (update.sessionUpdate === "config_option_update") {
    return (
      Array.isArray(update.configOptions) &&
      update.configOptions.length <= 256 &&
      update.configOptions.every(plain)
    );
  }
  if (update.sessionUpdate === "session_info_update") {
    return optionalSafeString(update.title, 16 * 1024) && optionalSafeString(update.updatedAt, 256);
  }
  if (update.sessionUpdate === "usage_update") {
    return (
      Number.isSafeInteger(update.used) &&
      update.used >= 0 &&
      Number.isSafeInteger(update.size) &&
      update.size >= 0
    );
  }
  return false;
}

function validSessionUpdate(update) {
  if (!plain(update) || !SESSION_UPDATE_KINDS.has(update.sessionUpdate)) return false;
  if (
    ["user_message_chunk", "agent_message_chunk", "agent_thought_chunk"].includes(
      update.sessionUpdate,
    )
  )
    return validContentChunk(update);
  if (update.sessionUpdate === "tool_call") return validToolUpdate(update, true);
  if (update.sessionUpdate === "tool_call_update") return validToolUpdate(update, false);
  if (update.sessionUpdate === "plan") return validPlan(update);
  return validAuxiliaryUpdate(update);
}

function validateMcpServer(value, fileSystem = fs) {
  if (!plain(value) || !safeString(value.name, 256)) {
    throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP descriptor is invalid");
  }
  if (value.type === "http" || value.type === "sse") {
    if (
      Object.keys(value).some(
        (key) => !["type", "name", "url", "headers", "_meta"].includes(key),
      ) ||
      !safeString(value.url, 4096) ||
      !Array.isArray(value.headers) ||
      value.headers.length > 128
    ) {
      throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP network descriptor is invalid");
    }
    let parsed;
    try {
      parsed = new URL(value.url);
    } catch {
      throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP URL is invalid");
    }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
      throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP URL is unsafe");
    }
    return defined({
      type: value.type,
      name: value.name,
      url: value.url,
      headers: value.headers.map(validateHttpHeaderEntry),
      _meta: value._meta === undefined ? undefined : structuredClone(value._meta),
    });
  }
  if (value.type !== undefined && value.type !== "stdio") {
    throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP transport is invalid");
  }
  if (
    Object.keys(value).some(
      (key) => !["type", "name", "command", "args", "env", "_meta"].includes(key),
    ) ||
    !safeString(value.command, 4096, { absolute: true }) ||
    !Array.isArray(value.args) ||
    value.args.length > 256 ||
    value.args.some((item) => !safeString(item, 16 * 1024, { empty: true })) ||
    !Array.isArray(value.env) ||
    value.env.length > 256
  ) {
    throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP stdio descriptor is invalid");
  }
  return defined({
    type: value.type,
    name: value.name,
    command: resolveGrokBuildExecutable(value.command, {
      fs: fileSystem,
      code: "GROK_BUILD_MCP_INVALID",
      message: "Grok Build MCP command must be an absolute executable regular file",
    }),
    args: [...value.args],
    env: value.env.map(validateEnvEntry),
    _meta: value._meta === undefined ? undefined : structuredClone(value._meta),
  });
}

const EFFORT_ORDER = new Map(
  ["off", "none", "minimal", "low", "medium", "high", "xhigh", "extra_high", "max", "ultra"].map(
    (id, index) => [id, index],
  ),
);

const EMPTY_MODEL_CAPABILITIES = Object.freeze({
  thinkingOptions: Object.freeze([]),
  thinkingDefault: null,
  fastTier: null,
});

function sortEffortOptions(values) {
  return [...values].sort((left, right) => {
    const leftRank = EFFORT_ORDER.get(left);
    const rightRank = EFFORT_ORDER.get(right);
    if (leftRank !== undefined && rightRank !== undefined) return leftRank - rightRank;
    if (leftRank !== undefined) return -1;
    if (rightRank !== undefined) return 1;
    return 0;
  });
}

function modelCapabilitiesFromMeta(meta) {
  if (
    !plain(meta) ||
    meta.supportsReasoningEffort === false ||
    !Array.isArray(meta.reasoningEfforts)
  ) {
    return EMPTY_MODEL_CAPABILITIES;
  }
  const seen = new Set();
  const options = [];
  let explicitDefault = null;
  for (const entry of meta.reasoningEfforts) {
    const id = plain(entry) ? (entry.value ?? entry.id) : entry;
    if (!effortId(id) || seen.has(id)) continue;
    seen.add(id);
    options.push(id);
    if (plain(entry) && entry.default === true && explicitDefault === null) explicitDefault = id;
    if (options.length >= 16) break;
  }
  if (options.length === 0) return EMPTY_MODEL_CAPABILITIES;
  const sorted = Object.freeze(sortEffortOptions(options));
  const fallbackDefault =
    effortId(meta.reasoningEffort) && seen.has(meta.reasoningEffort) ? meta.reasoningEffort : null;
  return Object.freeze({
    thinkingOptions: sorted,
    thinkingDefault: explicitDefault ?? fallbackDefault,
    fastTier: null,
  });
}

function thinkingConfigFromOptions(configOptions) {
  if (!Array.isArray(configOptions)) return null;
  const option = configOptions.find(
    (entry) =>
      plain(entry) &&
      (entry.id === "reasoning_effort" || entry.category === "thought_level") &&
      safeString(entry.id, 128) &&
      Array.isArray(entry.options),
  );
  if (!option) return null;
  const seen = new Set();
  const options = [];
  for (const entry of option.options) {
    const value = plain(entry) ? entry.value : null;
    if (!effortId(value) || seen.has(value)) continue;
    seen.add(value);
    options.push(value);
    if (options.length >= 16) break;
  }
  const currentValue =
    effortId(option.currentValue) && seen.has(option.currentValue) ? option.currentValue : null;
  return Object.freeze({
    configId: option.id,
    currentValue,
    options: Object.freeze(sortEffortOptions(options)),
  });
}

function validateThinkingLevel(value) {
  if (value === undefined || value === null) return value;
  if (!effortId(value))
    throw hostError("RUNTIME_MODEL_SETTINGS_INVALID", "Grok Build thinking level is invalid");
  return value;
}

function modelCatalogFromInitialize(response) {
  const state = response?._meta?.modelState;
  if (!plain(state) || !Array.isArray(state.availableModels))
    return Object.freeze({ current: null, models: [] });
  const models = [];
  const seen = new Set();
  for (const item of state.availableModels) {
    const model = item?.modelId;
    if (!safeString(model, 512) || seen.has(model)) continue;
    const displayName = safeString(item.name, 512) ? item.name : model;
    const description =
      typeof item.description === "string" &&
      item.description.isWellFormed() &&
      !item.description.includes("\0") &&
      Buffer.byteLength(item.description, "utf8") <= 4096
        ? item.description
        : "";
    const capabilities = modelCapabilitiesFromMeta(item?._meta);
    seen.add(model);
    models.push(Object.freeze({ model, displayName, description, capabilities }));
  }
  const current =
    safeString(state.currentModelId, 512) && seen.has(state.currentModelId)
      ? state.currentModelId
      : null;
  return Object.freeze({ current, models: Object.freeze(models) });
}

function validProxyHost(value) {
  if (!safeString(value, 253) || !/^[0-9A-Za-z.-]+$/u.test(value)) return false;
  if (net.isIP(value) === 4 || value.toLowerCase() === "localhost") return true;
  if (/^\d+(?:\.\d+){3}$/u.test(value)) return false;
  return value
    .split(".")
    .every(
      (label) =>
        label.length > 0 &&
        label.length <= 63 &&
        /^[0-9A-Za-z](?:[0-9A-Za-z-]*[0-9A-Za-z])?$/u.test(label),
    );
}

function parseProxyAuthority(value) {
  if (!safeString(value, 1024) || /[\r\n\0\s/@?#]/u.test(value)) return null;
  const ipv6 = /^\[([^\]]+)\]:(\d{1,5})$/u.exec(value);
  if (ipv6) {
    const port = Number(ipv6[2]);
    if (net.isIP(ipv6[1]) !== 6 || port < 1 || port > 65_535) return null;
    return `[${ipv6[1].toLowerCase()}]:${port}`;
  }
  const hostAndPort = /^([^:]+):(\d{1,5})$/u.exec(value);
  if (!hostAndPort || !validProxyHost(hostAndPort[1])) return null;
  const port = Number(hostAndPort[2]);
  if (port < 1 || port > 65_535) return null;
  return `${hostAndPort[1].toLowerCase()}:${port}`;
}

function parseResolvedProxy(value) {
  if (!safeString(value, MAX_PROXY_RESOLUTION_BYTES) || /[\r\n\0]/u.test(value)) return null;
  for (const rawCandidate of value.split(";")) {
    const candidate = rawCandidate.trim();
    if (/^DIRECT$/iu.test(candidate)) return Object.freeze({ kind: "direct" });
    const match = /^(PROXY|HTTPS|SOCKS|SOCKS4|SOCKS5)\s+(\S+)$/iu.exec(candidate);
    if (!match) continue;
    const authority = parseProxyAuthority(match[2]);
    if (!authority) continue;
    const kind = match[1].toUpperCase();
    const scheme =
      kind === "PROXY"
        ? "http"
        : kind === "HTTPS"
          ? "https"
          : kind === "SOCKS4"
            ? "socks4"
            : "socks5";
    return Object.freeze({ kind: "proxy", family: kind, url: `${scheme}://${authority}` });
  }
  return null;
}

function baseNoProxyEnvironment() {
  const value = FIXED_NO_PROXY.join(",");
  return { NO_PROXY: value, no_proxy: value };
}

function resolvedProxyEnvironment(candidate) {
  const env = baseNoProxyEnvironment();
  if (candidate.kind === "direct") return env;
  if (["PROXY", "HTTPS"].includes(candidate.family)) {
    env.HTTP_PROXY = candidate.url;
    env.HTTPS_PROXY = candidate.url;
    env.http_proxy = candidate.url;
    env.https_proxy = candidate.url;
  } else {
    env.ALL_PROXY = candidate.url;
    env.all_proxy = candidate.url;
  }
  return env;
}

function validExplicitProxyPort(value) {
  const schemeEnd = value.indexOf("://");
  if (schemeEnd < 1) return false;
  const remainder = value.slice(schemeEnd + 3);
  const boundary = remainder.search(/[/?#]/u);
  const authority = boundary < 0 ? remainder : remainder.slice(0, boundary);
  const match = authority.startsWith("[")
    ? /^\[[^\]]+\](?::(\d+))?$/u.exec(authority)
    : /^[^:]+(?::(\d+))?$/u.exec(authority);
  if (!match) return false;
  if (match[1] === undefined) return true;
  const port = Number(match[1]);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65_535;
}

function validProxyUrl(value, name) {
  if (
    !safeString(value, MAX_PROXY_URL_BYTES) ||
    value !== value.trim() ||
    /[\r\n\0]/u.test(value) ||
    !validExplicitProxyPort(value)
  )
    return false;
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  const allowed =
    name.toUpperCase() === "ALL_PROXY"
      ? new Set(["http:", "https:", "socks:", "socks4:", "socks5:", "socks5h:"])
      : new Set(["http:", "https:"]);
  if (
    !allowed.has(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    (parsed.pathname !== "" && parsed.pathname !== "/") ||
    parsed.search ||
    parsed.hash
  )
    return false;
  const hostname =
    parsed.hostname.startsWith("[") && parsed.hostname.endsWith("]")
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
  return net.isIP(hostname) !== 0 || validProxyHost(hostname);
}

function normalizeNoProxyToken(value) {
  if (!safeString(value, 512) || /[\r\n\0@?#]/u.test(value)) return null;
  if (value === "*" || value.toLowerCase() === "<local>") return value.toLowerCase();
  const cidr = /^(.+)\/(\d{1,3})$/u.exec(value);
  if (cidr) {
    const family = net.isIP(cidr[1]);
    const prefix = Number(cidr[2]);
    if ((family === 4 && prefix <= 32) || (family === 6 && prefix <= 128)) {
      return `${cidr[1].toLowerCase()}/${prefix}`;
    }
    return null;
  }
  const bracketed = /^\[([^\]]+)\](?::(\d{1,5}))?$/u.exec(value);
  if (bracketed) {
    const port = bracketed[2] === undefined ? null : Number(bracketed[2]);
    if (net.isIP(bracketed[1]) !== 6 || (port !== null && (port < 1 || port > 65_535))) {
      return null;
    }
    return `[${bracketed[1].toLowerCase()}]${port === null ? "" : `:${port}`}`;
  }
  if (net.isIP(value) !== 0) return value.toLowerCase();
  let host = value;
  let port = null;
  const hostPort = /^(.+):(\d{1,5})$/u.exec(value);
  if (hostPort && !hostPort[1].includes(":")) {
    host = hostPort[1];
    port = Number(hostPort[2]);
    if (port < 1 || port > 65_535) return null;
  }
  const prefix = host.startsWith("*.") ? "*." : host.startsWith(".") ? "." : "";
  const bareHost = prefix === "*." ? host.slice(2) : prefix === "." ? host.slice(1) : host;
  if (!validProxyHost(bareHost)) return null;
  return `${prefix}${bareHost.toLowerCase()}${port === null ? "" : `:${port}`}`;
}

function normalizeNoProxy(value) {
  if (value === undefined) return [];
  if (!safeString(value, MAX_PROXY_RESOLUTION_BYTES, { empty: true }) || /[\r\n\0]/u.test(value))
    return [];
  const values = value.split(",");
  if (values.length > 256) return [];
  const normalized = [];
  for (const item of values) {
    const token = normalizeNoProxyToken(item.trim());
    if (!token) return [];
    normalized.push(token);
  }
  return normalized;
}

function fallbackProxyEnvironment(parentEnv) {
  const env = {};
  for (const name of PROXY_URL_ENV_KEYS) {
    const value = parentEnv[name];
    if (validProxyUrl(value, name)) env[name] = value;
  }
  for (const name of ["NO_PROXY", "no_proxy"]) {
    const entries = [...FIXED_NO_PROXY, ...normalizeNoProxy(parentEnv[name])];
    env[name] = [...new Set(entries)].join(",");
  }
  return env;
}

function runtimePath(parentPath, home) {
  const entries =
    typeof parentPath === "string"
      ? parentPath.split(path.delimiter).filter((entry) => entry.length > 0)
      : ["/usr/bin", "/bin"];
  const safeHome = safeString(home, 4096, { absolute: true }) ? home : null;
  const localBin = safeHome ? path.join(safeHome, ".local", "bin") : null;
  if (localBin && !entries.includes(localBin)) entries.push(localBin);
  return entries.join(path.delimiter);
}

async function resolveSpawnProxyEnvironment(options) {
  const parentEnv = options.parentEnv || process.env;
  if (options.resolveProxy === undefined) return fallbackProxyEnvironment(parentEnv);
  let resolved;
  let timeout;
  try {
    const configuredTimeout = options.initializeTimeoutMs;
    const timeoutMs =
      Number.isSafeInteger(configuredTimeout) && configuredTimeout > 0
        ? Math.min(configuredTimeout, 5_000)
        : 5_000;
    resolved = await Promise.race([
      Promise.resolve().then(() => options.resolveProxy(GROK_BUILD_PROXY_TARGET_URL)),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error("proxy resolver timed out")), timeoutMs);
      }),
    ]);
  } catch {
    try {
      options.onDiagnostic?.({ code: "GROK_BUILD_PROXY_RESOLVE_FAILED" });
    } catch {}
    return fallbackProxyEnvironment(parentEnv);
  } finally {
    clearTimeout(timeout);
  }
  const candidate = parseResolvedProxy(resolved);
  if (candidate) return resolvedProxyEnvironment(candidate);
  try {
    options.onDiagnostic?.({ code: "GROK_BUILD_PROXY_RESOLVE_INVALID" });
  } catch {}
  return fallbackProxyEnvironment(parentEnv);
}

async function buildSpawnEnv(runtimeEnvironment, options) {
  const parentEnv = options.parentEnv || process.env;
  const env = {};
  for (const key of PARENT_ENV_ALLOWLIST) {
    if (safeString(parentEnv[key], 64 * 1024, { empty: true })) env[key] = parentEnv[key];
  }
  env.PATH = runtimePath(env.PATH, options.homedir || os.homedir());
  env.TMPDIR ||= os.tmpdir();
  Object.assign(env, await resolveSpawnProxyEnvironment(options));
  for (const [key, value] of Object.entries(options.spawnEnv || {})) {
    if (
      RESERVED_ENV.has(key) ||
      !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(key) ||
      !safeString(value, 64 * 1024, { empty: true })
    ) {
      throw hostError("GROK_BUILD_SPAWN_ENV_INVALID", "Grok Build spawn environment is invalid");
    }
    env[key] = value;
  }
  env.HOME = runtimeEnvironment.spawnEnv.HOME;
  env.GROK_HOME = runtimeEnvironment.spawnEnv.GROK_HOME;
  for (const key of GROK_COMPAT_DISABLE_ENV) env[key] = "false";
  // Shoggoth Memory is the Agent's only memory; Grok's own cross-session
  // memory would keep a second, unmanaged copy (forget, sharing and recall
  // would never see it).
  env.GROK_MEMORY = "0";
  return Object.freeze(env);
}

function defaultKillProcessGroup(pid, signal) {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, signal);
  } catch (error) {
    if (error?.code !== "ESRCH") throw error;
  }
}

function defaultProcessGroupExists(pid) {
  try {
    process.kill(process.platform === "win32" ? pid : -pid, 0);
    return true;
  } catch (error) {
    if (error?.code === "ESRCH") return false;
    if (error?.code === "EPERM") return true;
    throw error;
  }
}

class GrokBuildRuntimeHost {
  constructor(options = {}) {
    this.options = { ...options, spawnEnv: { ...(options.spawnEnv || {}) } };
    this.secretGateway = options.secretGateway || null;
    this.modelSecretScope = null;
    this.modelSecretRoutes = [];
    this.fs = options.fs || fs;
    // Hosts are created per WorkRun: the shared store keeps what each native
    // session already holds across Runs and restarts.
    this.promptLedger = new (require("./native-instruction-delivery").PromptBlockLedger)({
      store: options.promptLedgerStore ?? null,
      scope: "grok-build",
    });
    if (options.resolveProxy !== undefined && typeof options.resolveProxy !== "function") {
      throw hostError("GROK_BUILD_PROXY_RESOLVER_INVALID", "Grok Build proxy resolver is invalid");
    }
    if (
      options.authProof !== undefined &&
      (!options.authProof ||
        typeof options.authProof.read !== "function" ||
        typeof options.authProof.verify !== "function" ||
        typeof options.authProof.invalidate !== "function" ||
        typeof options.authProof.clear !== "function")
    ) {
      throw hostError("GROK_BUILD_AUTH_PROOF_INVALID", "Grok Build auth proof store is invalid");
    }
    this.authProof = options.authProof || null;
    if (!validRuntimeProfileId(options.runtimeProfileId)) {
      throw hostError(
        "GROK_BUILD_RUNTIME_PROFILE_INVALID",
        "Grok Build runtime profile id is invalid",
      );
    }
    this.binding = runtimeBinding(
      options.runtimeBinding || {
        runtime: GROK_BUILD_RUNTIME,
        runtimeProfileId: options.runtimeProfileId,
        runtimeAccountId: options.runtimeAccountId,
      },
    );
    this.runtimeProfileId = this.binding.runtimeProfileId;
    this.runtimeAccountId = this.binding.runtimeAccountId;
    this.mcpExecutionRunId = options.mcpExecutionRunId ?? null;
    this.ledgerSlot = options.ledgerSlot || { promise: null };
    this.runtimeEnvironment = validateResolvedEnvironment(options.runtimeEnvironment, this.binding);
    this.permissionPolicy = normalizeGrokBuildPermissionPolicy(options.permissionPolicy);
    this.modelOnlyInstance = options.modelOnlyInstance === true;
    this.modelOnlyHome = null;
    if (
      this.modelOnlyInstance &&
      (this.permissionPolicy.approvalPolicy !== "never" ||
        this.permissionPolicy.sandbox !== "read-only" ||
        options.workspace !== null ||
        options.controlInstance === true)
    )
      throw hostError("MODEL_ONLY_TOOLS_FORBIDDEN", "Invalid model-only policy");
    if (options.controlInstance !== undefined && typeof options.controlInstance !== "boolean") {
      throw hostError(
        "GROK_BUILD_WORKSPACE_INVALID",
        "Grok Build control instance flag is invalid",
      );
    }
    this.controlInstance = options.controlInstance ?? options.workspace === undefined;
    if (this.controlInstance && options.workspace !== undefined && options.workspace !== null) {
      throw hostError(
        "GROK_BUILD_WORKSPACE_INVALID",
        "Grok Build control instance cannot own a workspace",
      );
    }
    this.workspace = this.controlInstance ? null : normalizeGrokBuildWorkspace(options.workspace);
    if (
      !this.controlInstance &&
      this.workspace === null &&
      this.permissionPolicy.sandbox !== "read-only"
    ) {
      throw hostError(
        "WORKSPACE_REQUIRED_FOR_WRITABLE_RUN",
        "Writable Grok Build execution requires an explicit workspace",
      );
    }
    this.workspaceShardId = grokBuildWorkspaceShardId({
      controlInstance: this.controlInstance,
      workspace: this.workspace,
    });
    this.spawnProcess = options.spawnProcess || spawn;
    this.killProcessGroup = options.killProcessGroup || defaultKillProcessGroup;
    this.processGroupExists = options.processGroupExists || defaultProcessGroupExists;
    this.now = options.now || Date.now;
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.initializeTimeoutMs = options.initializeTimeoutMs ?? 30_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 90_000;
    this.promptTimeoutMs = executionTimeoutMs(options.promptTimeoutMs);
    if (!isExecutionTimeoutMs(this.promptTimeoutMs))
      throw hostError("GROK_HOST_OPTIONS_INVALID", "Prompt timeout is invalid");
    // Grok can wait on initial inference before emitting a turn update.
    this.acceptanceTimeoutMs = options.acceptanceTimeoutMs ?? 90_000;
    this.shutdownGraceMs = options.shutdownGraceMs ?? 2_000;
    this.killGraceMs = options.killGraceMs ?? 1_000;
    this.packageVersion = String(options.packageVersion || "0.0.0");
    this.state = "idle";
    this.startupStage = "process_spawn";
    this.child = null;
    this.binaryPath = null;
    this.runtimeHome = null;
    this.childClosed = false;
    this.rpc = null;
    this.initializedResponse = null;
    this.authenticated = false;
    this.authMethods = [];
    this.headlessAuthMethodIds = new Set();
    this.authMethodId = null;
    this.authAttemptFingerprint = null;
    this.authenticatedFingerprint = null;
    this.authRejectedFingerprint = null;
    this.authRefresh = null;
    this.modelCatalog = Object.freeze({ current: null, models: [] });
    this.agentCapabilities = {};
    this.sessionConfigs = new Map();
    this.commandCatalogs = new Map();
    this.lastNativePromptIds = new Map();
    this.activeTurns = new Map();
    this.subscribers = new Set();
    this.serverRequestHandlers = new Map();
    this.starting = null;
    this.stopping = null;
    this.fatalError = null;
    this.cleanupIncomplete = false;
    this.baseRegisteredSecrets = validateRegisteredSecrets([
      ...(options.registeredSecrets || []),
      ...namedSecretValues(options.spawnEnv || {}),
    ]);
    this.registeredSecrets = [...this.baseRegisteredSecrets];
    const paths = options.paths || {
      stateDir: options.stateRoot ? path.dirname(path.dirname(options.stateRoot)) : "",
      trustedRoot: options.trustedRoot,
    };
    const expectedStateRoot = path.join(
      paths.stateDir || "",
      "runtime-ledgers",
      GROK_BUILD_RUNTIME,
    );
    if (
      options.stateRoot !== undefined &&
      path.resolve(options.stateRoot) !== path.resolve(expectedStateRoot)
    ) {
      throw hostError(
        "GROK_BUILD_PATHS_INVALID",
        "Grok Build stateRoot must be <stateDir>/runtime-ledgers/grok-build",
      );
    }
    this.paths = Object.freeze({ stateDir: paths.stateDir, trustedRoot: paths.trustedRoot });
    this.ledger =
      options.ledger ||
      new GrokBuildRuntimeLedger({
        fs: this.fs,
        runtimeProfileId: this.runtimeProfileId,
        workspaceShardId: this.workspaceShardId,
        stateRoot: expectedStateRoot,
        trustedRoot: paths.trustedRoot,
      });
    if (this.ledger.workspaceShardId !== this.workspaceShardId) {
      throw hostError("GROK_BUILD_PATHS_INVALID", "Grok Build ledger workspace shard is invalid");
    }
    this.terminated = new Promise((resolve, reject) => {
      this.resolveTerminated = resolve;
      this.rejectTerminated = reject;
    });
    this.terminated.catch(() => {});
  }

  initialize() {
    if (this.state === "ready") return Promise.resolve(this.initializedResponse);
    if (this.starting) return this.starting;
    if (this.state !== "idle") {
      return Promise.reject(
        hostError("GROK_BUILD_HOST_NOT_STARTABLE", "Grok Build host cannot start"),
      );
    }
    this.state = "starting";
    this.starting = this._start().catch(async (error) => {
      await this._fatal(error);
      throw error;
    });
    return this.starting;
  }

  async _start() {
    this.ledger = await openRuntimeLedger(this.ledgerSlot, () => this.ledger.open());
    this.instructionState = new (require("./runtime-instruction-state").RuntimeInstructionState)({
      directory: path.dirname(this.ledger.ledgerPath),
      trustedRoot: this.paths.trustedRoot,
      binding: {
        runtime: GROK_BUILD_RUNTIME,
        runtimeProfileId: this.runtimeProfileId,
        runtimeAccountId: this.runtimeAccountId,
      },
      fs: this.fs,
    });
    const runtimeHome = this.runtimeEnvironment.home;
    const ledgerRelative = path.relative(runtimeHome, this.ledger.ledgerPath);
    if (
      ledgerRelative === "" ||
      (!ledgerRelative.startsWith(`..${path.sep}`) &&
        ledgerRelative !== ".." &&
        !path.isAbsolute(ledgerRelative))
    ) {
      throw hostError("GROK_BUILD_PATHS_INVALID", "Grok Build ledger must be outside GROK_HOME");
    }
    this.runtimeHome = runtimeHome;
    const binaryPath = this.runtimeEnvironment.binaryPath;
    this.binaryPath = binaryPath;
    if (this.modelOnlyInstance)
      this.modelOnlyHome = await require("./grok-model-only-config").prepareGrokModelOnly(this);
    const args = this.modelOnlyInstance
      ? [
          "--sandbox",
          "read-only",
          "--tools",
          "",
          "--no-subagents",
          "--disable-web-search",
          "agent",
          "--no-leader",
          "--agent-profile",
          this.modelOnlyHome.profile,
          "stdio",
        ]
      : buildGrokBuildArgs(this.permissionPolicy, this.options.agentWorkspace);
    let env = await buildSpawnEnv(this.runtimeEnvironment, this.options);
    if (this.secretGateway) {
      const assertCurrent = () => {
        if (!["starting", "ready"].includes(this.state))
          throw hostError(
            "SECRET_MODEL_PROJECTION_UNAVAILABLE",
            "Local credential processing is unavailable",
          );
      };
      const resolveScope = () => this.modelSecretScope;
      const credentialFingerprint = this._nativeImagineLogin(env);
      if (credentialFingerprint) {
        // Grok treats the loopback Imagine address as custom and needs a key
        // for it. An active xAI sign-in still independently owns chat auth.
        const { routes, localKey } = await this.secretGateway.bindGrokMediaSession({
          assertCurrent,
          resolveScope,
          credentialFingerprint,
        });
        this.modelSecretRoutes.push(...routes);
        this.baseRegisteredSecrets = validateRegisteredSecrets([
          ...this.baseRegisteredSecrets,
          localKey,
        ]);
        this.registeredSecrets = [...this.baseRegisteredSecrets];
        env = { ...env, XAI_API_KEY: localKey };
      } else {
        for (const providerKind of ["grok-cli", "grok-api-key"])
          this.modelSecretRoutes.push(
            await this.secretGateway.bindGrokSession({
              providerKind,
              assertCurrent,
              resolveScope,
            }),
          );
      }
      env = Object.freeze({
        ...env,
        GROK_CLI_CHAT_PROXY_BASE_URL: this.modelSecretRoutes[0].baseUrl,
        GROK_XAI_API_BASE_URL: this.modelSecretRoutes[1].baseUrl,
      });
    }
    this.usageEnv = env;
    // GROK_HOME isolates config/hooks/history. Keep the account's HOME so
    // the native read-only sandbox can identify per-user container sockets.
    // Home/project rules and foreign integrations are independently disabled.
    if (this.modelOnlyHome)
      env = this.usageEnv = Object.freeze({
        ...env,
        GROK_HOME: this.modelOnlyHome.grokHome,
        GROK_AUTH_PATH: this.modelOnlyHome.authPath,
      });
    if (this.state !== "starting") {
      throw hostError("RUNTIME_HOST_TERMINATED", "Grok Build host stopped before process spawn");
    }
    const child = this.spawnProcess(binaryPath, [...args], {
      shell: false,
      cwd:
        this.modelOnlyHome?.cwd ||
        (this.controlInstance ? this.runtimeEnvironment.spawnEnv.HOME : this.workspace),
      detached: process.platform !== "win32",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
      env,
    });
    if (!Number.isSafeInteger(child?.pid) || child.pid <= 1) {
      require("./failed-spawn").retireFailedSpawn(child);
      throw hostError("GROK_BUILD_PROCESS_INVALID", "Grok Build child pid is invalid");
    }
    this.child = child;
    this.childClose = new Promise((resolve) =>
      child.once("close", () => {
        this.childClosed = true;
        resolve();
      }),
    );
    this.rpc = new GrokBuildAcpJsonlClient(child, {
      requestTimeoutMs: this.requestTimeoutMs,
      serverRequestTimeoutMs: this.options.serverRequestTimeoutMs,
      maxFrameBytes: this.options.maxFrameBytes,
      notificationGuard: (message) => this._validateNotification(message),
      serverRequestGuard: (message) => this._validateServerRequest(message),
      onDiagnostic: this.options.onDiagnostic,
    });
    this.rpc.subscribe((message) => {
      try {
        this._onNotification(message);
      } catch (error) {
        void this._fatal(error);
      }
    });
    this.rpc.registerServerRequestHandler(
      "session/request_permission",
      (params) => this._handlePermissionRequest(params),
      { timeoutMs: null },
    );
    this.rpc.terminated.catch((error) => {
      if (!new Set(["stopping", "stopped", "failed"]).has(this.state)) void this._fatal(error);
    });
    this.startupStage = "rpc_initialize";
    const response = await this.rpc.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {
          fs: { readTextFile: false, writeTextFile: false },
          terminal: false,
          auth: { terminal: false },
        },
        clientInfo: { name: "shoggoth", version: this.packageVersion },
      },
      { timeoutMs: this.initializeTimeoutMs },
    );
    this._acceptInitialize(response);
    await this._refreshAuthenticationIfChanged();
    this.initializedResponse = response;
    this.startupStage = "running";
    this.state = "ready";
    return response;
  }

  _acceptInitialize(response) {
    if (
      !plain(response) ||
      response.protocolVersion !== 1 ||
      !plain(response.agentCapabilities ?? {})
    ) {
      throw hostError("GROK_ACP_INITIALIZE_INVALID", "Grok ACP initialize response is invalid");
    }
    const methods = Array.isArray(response.authMethods) ? response.authMethods : [];
    this.authMethods = methods.flatMap((method) => {
      if (!plain(method) || !safeString(method.id, 256) || !safeString(method.name, 512)) return [];
      if (EAGER_HEADLESS_AUTH_METHOD_IDS.has(method.id)) this.headlessAuthMethodIds.add(method.id);
      return [
        {
          id: method.id,
          name: method.name,
          type: method.type === "terminal" ? "terminal" : "agent",
        },
      ];
    });
    const defaultMethod = response._meta?.defaultAuthMethodId;
    this.authMethodId =
      safeString(defaultMethod, 256) &&
      this.authMethods.some((method) => method.id === defaultMethod)
        ? defaultMethod
        : null;
    this.authenticated = this.authMethods.length === 0;
    this.agentCapabilities = structuredClone(response.agentCapabilities);
    // Verified against the local 1.0.63 ACP server and its session/new rules
    // contract. Unknown/older servers retain the full prompt fallback.
    const version = /^(\d+)\.(\d+)\.(\d+)(?:\+[a-zA-Z0-9.-]+)?$/u.exec(
      response._meta?.agentVersion ?? "",
    );
    this.nativeRulesSupported =
      !!version && Number(version[1]) === 1 && (Number(version[2]) > 0 || Number(version[3]) >= 63);
    // Grok 1.0.91+ applies yoloMode and autoMode on both resume and load.
    // This ACP dialect rejects the legacy session/set_mode parameter.
    this.resumePermissionMetaSupported =
      !!version && Number(version[1]) === 1 && (Number(version[2]) > 0 || Number(version[3]) >= 91);
    this.modelCatalog = modelCatalogFromInitialize(response);
  }

  async _authenticateCachedAuth(fingerprint) {
    this.authAttemptFingerprint = fingerprint;
    this.authenticated = false;
    this.authenticatedFingerprint = null;
    const available = this.authMethods.filter((method) =>
      this.headlessAuthMethodIds.has(method.id),
    );
    const preferred = available.find((method) => method.id === this.authMethodId);
    const candidates = preferred
      ? [preferred, ...available.filter((method) => method !== preferred)]
      : available;
    for (const method of candidates) {
      const requestFingerprint = this._captureRuntimeAuthFingerprint();
      if (requestFingerprint !== fingerprint) return false;
      try {
        await this.rpc.request(
          "authenticate",
          {
            methodId: method.id,
            _meta: { headless: true },
          },
          { timeoutMs: this.initializeTimeoutMs },
        );
        if (!this._markRuntimeAuthenticated(requestFingerprint)) return false;
        this.authMethodId = method.id;
        return true;
      } catch (error) {
        if (error?.code === "AUTH_REQUIRED") {
          this._markRuntimeAuthFailure(requestFingerprint);
          continue;
        }
        if (error?.code === "GROK_ACP_REMOTE_ERROR") break;
        throw error;
      }
    }
    this.authenticated = false;
    this.authRejectedFingerprint = fingerprint;
    return false;
  }

  _secureCachedAuth() {
    if (!safeString(this.runtimeHome, 4096, { absolute: true })) return null;
    try {
      const stat = this.fs.lstatSync(path.join(this.runtimeHome, "auth.json"));
      if (
        !(
          stat.isFile() &&
          !stat.isSymbolicLink() &&
          stat.nlink === 1 &&
          stat.size > 0 &&
          (stat.mode & 0o777) === 0o600 &&
          (typeof process.getuid !== "function" || stat.uid === process.getuid())
        )
      )
        return null;
      return Object.freeze({
        fingerprint: JSON.stringify([
          String(stat.dev),
          String(stat.ino),
          String(stat.size),
          String(stat.mtimeMs),
          String(stat.ctimeMs),
          String(stat.uid),
          String(stat.mode),
        ]),
      });
    } catch {
      return null;
    }
  }

  _nativeImagineLogin(env) {
    const authFile = path.join(this.runtimeHome, "auth.json");
    if (
      this.controlInstance ||
      this.modelOnlyInstance ||
      env.XAI_API_KEY ||
      env.GROK_CODE_XAI_API_KEY ||
      env.GROK_AUTH ||
      (env.GROK_AUTH_PATH && env.GROK_AUTH_PATH !== authFile)
    )
      return null;
    const readFingerprint = (authorization) => {
      const credential = this._secureCachedAuth();
      if (!credential) return null;
      try {
        const store = JSON.parse(readPrivateFile(authFile, { fs: this.fs, maxBytes: 128 * 1024 }));
        const methods = Object.values(store);
        // An explicit or cached API key must retain Grok's original selection.
        const firstParty = methods.every(
          (info) =>
            info?.auth_mode === "oidc" &&
            ["https://auth.x.ai", "https://auth.x.ai/"].includes(info.oidc_issuer),
        );
        const active =
          firstParty &&
          methods.some(
            (info) =>
              typeof info.key === "string" &&
              info.key.length > 0 &&
              Date.parse(info.expires_at) > this.now() &&
              (!authorization || authorization === `Bearer ${info.key}`),
          );
        return active && this._secureCachedAuth()?.fingerprint === credential.fingerprint
          ? credential.fingerprint
          : null;
      } catch {
        return null;
      }
    };
    if (!readFingerprint()) return null;
    // Recheck a new bearer against the native login after a token refresh.
    return (authorization) =>
      authorization
        ? readFingerprint(authorization)
        : (this._secureCachedAuth()?.fingerprint ?? null);
  }

  _captureRuntimeAuthFingerprint() {
    if (this.authMethods.length === 0) return null;
    return this._secureCachedAuth()?.fingerprint ?? null;
  }

  async _refreshAuthenticationIfChanged() {
    if (this.authMethods.length === 0) {
      this.authenticated = true;
      return true;
    }
    const cached = this._secureCachedAuth();
    if (!cached) {
      const sharedFingerprint = this._readSharedAuthProof();
      if (sharedFingerprint !== null) this._clearSharedAuthProof(sharedFingerprint);
      this.authenticated = false;
      this.authenticatedFingerprint = null;
      this.authAttemptFingerprint = null;
      this.authRejectedFingerprint = null;
      return false;
    }
    const sharedFingerprint = this._readSharedAuthProof();
    if (sharedFingerprint === cached.fingerprint) {
      this.authenticated = true;
      this.authenticatedFingerprint = cached.fingerprint;
      this.authRejectedFingerprint = null;
      return true;
    }
    if (sharedFingerprint !== null) this._clearSharedAuthProof(sharedFingerprint);
    if (
      !this.authProof &&
      this.authenticated &&
      this.authenticatedFingerprint === cached.fingerprint
    ) {
      return true;
    }
    if (this.authRejectedFingerprint === cached.fingerprint) return false;
    if (this.headlessAuthMethodIds.size === 0) {
      this.authenticated = false;
      this.authenticatedFingerprint = null;
      return false;
    }
    if (!this.authenticated && this.authAttemptFingerprint === cached.fingerprint) return false;
    if (this.authRefresh) {
      await this.authRefresh.promise;
      return this._refreshAuthenticationIfChanged();
    }
    const refresh = { fingerprint: cached.fingerprint, promise: null };
    refresh.promise = this._authenticateCachedAuth(cached.fingerprint).finally(() => {
      if (this.authRefresh === refresh) this.authRefresh = null;
    });
    this.authRefresh = refresh;
    return refresh.promise;
  }

  _markRuntimeAuthenticated(fingerprint) {
    if (this.authMethods.length === 0) {
      this.authenticated = true;
      this.authenticatedFingerprint = null;
      this.authAttemptFingerprint = null;
      this.authRejectedFingerprint = null;
      return true;
    }
    if (!safeString(fingerprint, 1024)) return false;
    const cached = this._secureCachedAuth();
    if (!cached || cached.fingerprint !== fingerprint) return false;
    this.authenticated = true;
    this.authenticatedFingerprint = fingerprint;
    this.authAttemptFingerprint = null;
    this.authRejectedFingerprint = null;
    this._verifySharedAuthProof(fingerprint);
    return true;
  }

  _markRuntimeAuthFailure(fingerprint) {
    if (!safeString(fingerprint, 1024)) return false;
    this._invalidateSharedAuthProof(fingerprint);
    const cached = this._secureCachedAuth();
    if (this.authenticatedFingerprint === fingerprint) {
      this.authenticated = false;
      this.authenticatedFingerprint = null;
    }
    if (this.authAttemptFingerprint === fingerprint) this.authAttemptFingerprint = null;
    if (cached?.fingerprint !== fingerprint) return false;
    this.authenticated = false;
    this.authenticatedFingerprint = null;
    this.authRejectedFingerprint = fingerprint;
    return true;
  }

  _readSharedAuthProof() {
    if (!this.authProof) return null;
    const fingerprint = this.authProof.read();
    if (fingerprint !== null && !safeString(fingerprint, 1024)) {
      throw hostError("GROK_BUILD_AUTH_PROOF_INVALID", "Grok Build shared auth proof is invalid");
    }
    return fingerprint;
  }

  _verifySharedAuthProof(fingerprint) {
    if (this.authProof) this.authProof.verify(fingerprint);
  }

  _invalidateSharedAuthProof(fingerprint) {
    if (this.authProof) this.authProof.invalidate(fingerprint);
  }

  _clearSharedAuthProof(fingerprint) {
    if (this.authProof) this.authProof.clear(fingerprint);
  }

  _syncAuthenticationFromProof() {
    const cached = this._secureCachedAuth();
    if (this.authMethods.length === 0) {
      this.authenticated = true;
      return cached;
    }
    if (!cached) {
      const sharedFingerprint = this._readSharedAuthProof();
      if (sharedFingerprint !== null) this._clearSharedAuthProof(sharedFingerprint);
      this.authenticated = false;
      this.authenticatedFingerprint = null;
      this.authRejectedFingerprint = null;
      return null;
    }
    const sharedFingerprint = this._readSharedAuthProof();
    if (sharedFingerprint === cached.fingerprint) {
      this.authenticated = true;
      this.authenticatedFingerprint = cached.fingerprint;
      this.authRejectedFingerprint = null;
      return cached;
    }
    if (sharedFingerprint !== null) this._clearSharedAuthProof(sharedFingerprint);
    if (
      !this.authProof &&
      this.authenticated &&
      this.authenticatedFingerprint === cached.fingerprint
    ) {
      this.authRejectedFingerprint = null;
      return cached;
    }
    this.authenticated = false;
    this.authenticatedFingerprint = null;
    return cached;
  }

  authenticationState({ includeQuotaScope = false } = {}) {
    const cached = this._syncAuthenticationFromProof();
    const quotaScope =
      includeQuotaScope && cached && this.authenticated
        ? quotaScopeDigest("grok-build", this.runtimeHome, cached.fingerprint)
        : undefined;
    return Object.freeze({
      authenticated: this.authenticated,
      credentialPresent: cached !== null,
      methodId: this.authMethodId,
      methods: Object.freeze(this.authMethods.map((method) => Object.freeze({ ...method }))),
      ...(quotaScope ? { quotaScope } : {}),
    });
  }

  async accountQuotaRead() {
    this._assertReady();
    const credential = this._syncAuthenticationFromProof();
    if (!credential || this.modelOnlyInstance) return { status: "unsupported" };
    let response, identity;
    try {
      [response, identity] = await Promise.all([
        this.rpc.request("_x.ai/billing", {}, { timeoutMs: 17_000 }),
        this.rpc.request("_x.ai/auth/info", {}, { timeoutMs: 1_500 }).catch(() => null),
      ]);
    } catch (error) {
      if (error?.rpcCode === -32601) return { status: "unsupported" };
      throw error;
    }
    if (this._syncAuthenticationFromProof()?.fingerprint !== credential.fingerprint)
      return { status: "unavailable" };
    const config = (response?.result ?? response)?.config;
    if (!config) return { status: "unsupported" };
    const total = config.monthlyLimit?.val;
    const used = config.used?.val;
    const usedPercent =
      config.creditUsagePercent ??
      (Number.isFinite(total) && total > 0 && Number.isFinite(used) ? (used / total) * 100 : null);
    const resetsAt = Date.parse(config.currentPeriod?.end ?? config.billingPeriodEnd);
    const startsAt = Date.parse(config.currentPeriod?.start ?? config.billingPeriodStart);
    const durationMinutes =
      config.currentPeriod?.type === "USAGE_PERIOD_TYPE_WEEKLY"
        ? 10_080
        : Number.isFinite(resetsAt - startsAt) && resetsAt > startsAt
          ? Math.round((resetsAt - startsAt) / 60_000)
          : null;
    const cents = config.prepaidBalance?.val;
    const credits =
      Number.isSafeInteger(cents) && cents > 0
        ? { kind: "balance", amount: cents / 100, unit: "USD" }
        : undefined;
    if (usedPercent === null && !credits) return { status: "unsupported" };
    const info = identity?.result ?? identity;
    const fullName = [info?.firstName, info?.lastName]
      .filter((part) => typeof part === "string" && part.trim())
      .map((part) => part.trim())
      .join(" ");
    const accountName = info?.methodId === "xai.api_key" ? undefined : fullName || info?.email;
    const quotaScope = quotaScopeDigest("grok-build", this.runtimeHome, credential.fingerprint);
    return quotaSnapshot([{ usedPercent, durationMinutes, resetsAt }], {
      accountName,
      credits,
      quotaScope,
    });
  }

  canRetireIdle() {
    return (
      this.state === "ready" &&
      !this.cleanupIncomplete &&
      !this.stopping &&
      this.activeTurns.size === 0 &&
      !this.authRefresh &&
      this.rpc?.pending.size === 0 &&
      this.rpc.activeServerRequestIds.size === 0 &&
      !this.rpc.ended &&
      this.child?.stdin?.writableLength === 0
    );
  }

  beginAcquire() {
    this.authAttemptFingerprint = null;
    this.authRejectedFingerprint = null;
  }

  _registerMcpSecrets(servers) {
    const candidates = [];
    for (const server of servers) {
      for (const entry of [...(server.env || []), ...(server.headers || [])]) {
        candidates.push(...namedSecretValues({ [entry.name]: entry.value }));
      }
    }
    // Gate nonce/path values are per-descriptor one-shot credentials. Keep the
    // immutable process/base secrets, but replace the previous descriptor's
    // ephemeral set so a long-lived host cannot exhaust the redaction budget.
    this.registeredSecrets = validateRegisteredSecrets([
      ...this.baseRegisteredSecrets,
      ...candidates,
    ]);
  }

  _assertInputPermissionPolicy(value) {
    return normalizeGrokBuildPermissionPolicy(value);
  }

  _assertExecutionInstance() {
    if (this.controlInstance) {
      throw hostError(
        "RUNTIME_CAPABILITY_UNSUPPORTED",
        "Grok Build control instances cannot create or run sessions",
      );
    }
  }

  _startCwd(value) {
    if (this.modelOnlyHome) return this.modelOnlyHome.cwd;
    if (this.workspace !== null) {
      if (value === undefined || value === null || value === this.workspace) return this.workspace;
      throw hostError(
        "RUNTIME_WORKSPACE_MISMATCH",
        "Grok Build session cwd differs from its host workspace",
      );
    }
    if ((value === undefined || value === null) && this.permissionPolicy.sandbox === "read-only") {
      return this.runtimeHome;
    }
    throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "Grok Build session cwd is invalid");
  }

  _resumeCwd(value, session) {
    const expected = this.modelOnlyHome?.cwd || this.workspace || this.runtimeHome;
    if (session.cwd !== expected) {
      throw hostError(
        "RUNTIME_WORKSPACE_MISMATCH",
        "Grok Build session belongs to another workspace",
      );
    }
    if (value === undefined || value === null || value === expected) return expected;
    throw hostError(
      "RUNTIME_WORKSPACE_MISMATCH",
      "Grok Build resume cwd differs from its host workspace",
    );
  }

  _assertTurnCwd(value, session) {
    const expected = this.modelOnlyHome?.cwd || this.workspace || this.runtimeHome;
    if (session.cwd !== expected || (value !== undefined && value !== null && value !== expected)) {
      throw hostError(
        "RUNTIME_WORKSPACE_MISMATCH",
        "Grok Build turn differs from its host workspace",
      );
    }
  }

  subscribe(listener) {
    if (typeof listener !== "function")
      throw hostError("GROK_BUILD_SUBSCRIBER_INVALID", "Subscriber is invalid");
    this.subscribers.add(listener);
    return () => this.subscribers.delete(listener);
  }

  registerServerRequestHandler(method, handler) {
    if (typeof method !== "string" || typeof handler !== "function") {
      throw hostError("GROK_BUILD_HANDLER_INVALID", "Server request handler is invalid");
    }
    this.serverRequestHandlers.set(method, handler);
    return () => {
      if (this.serverRequestHandlers.get(method) === handler)
        this.serverRequestHandlers.delete(method);
    };
  }

  _publish(event) {
    const frozen = Object.freeze(defined(event));
    for (const listener of this.subscribers) {
      try {
        listener(frozen);
      } catch {
        try {
          this.options.onDiagnostic?.({ code: "GROK_BUILD_SUBSCRIBER_FAILED" });
        } catch {}
      }
    }
  }

  _assertReady() {
    if (this.state !== "ready" || !this.rpc) {
      throw hostError("GROK_BUILD_HOST_NOT_READY", "Grok Build host is not ready");
    }
  }

  _markLive(turnId) {
    let live = LIVE_UNKNOWN_TURNS.get(this.ledger);
    if (!live) {
      live = new Map();
      LIVE_UNKNOWN_TURNS.set(this.ledger, live);
    }
    live.set(turnId, this);
  }

  // An unknown receipt stays the fence for its own operation forever, but
  // blocks other operations only while the receiving process may still run it.
  _mayStillRun(turn) {
    return LIVE_UNKNOWN_TURNS.get(this.ledger)?.has(turn.id) === true;
  }

  _clearLive(turnId) {
    const live = LIVE_UNKNOWN_TURNS.get(this.ledger);
    if (live?.get(turnId) === this) live.delete(turnId);
  }

  _releaseLiveTurns() {
    const live = LIVE_UNKNOWN_TURNS.get(this.ledger);
    for (const [turnId, owner] of live || []) if (owner === this) live.delete(turnId);
  }

  async _prepareAuthentication() {
    this._assertReady();
    if (await this._refreshAuthenticationIfChanged()) return;
    const cached = this._secureCachedAuth();
    if (cached && cached.fingerprint !== this.authRejectedFingerprint) return;
    throw hostError("AUTH_REQUIRED", "Grok Build authentication is required");
  }

  _startAuthBoundRequest(method, params, options) {
    const authFingerprint = this._captureRuntimeAuthFingerprint();
    const handleFailure = (error) => {
      if (error?.code === "AUTH_REQUIRED") this._markRuntimeAuthFailure(authFingerprint);
      throw error;
    };
    let request;
    try {
      request = this.rpc.request(method, params, options);
    } catch (error) {
      return { authFingerprint, promise: Promise.reject(error).catch(handleFailure) };
    }
    return { authFingerprint, promise: Promise.resolve(request).catch(handleFailure) };
  }

  async _mcpServers(context) {
    if (this.modelOnlyInstance) return [];
    const factory = this.options.mcpServersFactory;
    const createMcpServer = this.options.createMcpServer;
    if (factory !== undefined && createMcpServer !== undefined) {
      throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP descriptor sources are ambiguous");
    }
    const factoryContext = Object.freeze({
      ...context,
      runtime: GROK_BUILD_RUNTIME,
      runtimeProfileId: this.runtimeProfileId,
      runtimeAccountId: this.runtimeAccountId,
      executionRunId: this.mcpExecutionRunId,
      parentPid: this.child?.pid,
      parentExecutable: this.binaryPath,
    });
    let value;
    if (createMcpServer !== undefined) {
      if (typeof createMcpServer !== "function") {
        throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP creator is invalid");
      }
      value = [await createMcpServer(factoryContext)];
    } else if (factory !== undefined) {
      if (typeof factory !== "function") {
        throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP factory is invalid");
      }
      value = await factory(factoryContext);
    } else {
      value = this.options.mcpServers || [];
    }
    if (!Array.isArray(value) || value.length > 64) {
      throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP descriptor list is invalid");
    }
    const servers = value.map((server) => validateMcpServer(server, this.fs));
    if (new Set(servers.map((server) => server.name)).size !== servers.length) {
      throw hostError("GROK_BUILD_MCP_INVALID", "Grok Build MCP server names must be unique");
    }
    this._registerMcpSecrets(servers);
    return servers;
  }

  _validateModel(model) {
    if (model === undefined || model === null) return null;
    if (
      !safeString(model, 512) ||
      !this.modelCatalog.models.some((candidate) => candidate.model === model)
    ) {
      throw hostError("RUNTIME_MODEL_UNAVAILABLE", "Grok Build model is unavailable");
    }
    return model;
  }

  _rememberSessionConfigOptions(sessionId, configOptions) {
    if (!Array.isArray(configOptions)) return;
    const config = this.sessionConfigs.get(sessionId) || {};
    const thought = thinkingConfigFromOptions(configOptions);
    const modelOption = configOptions.find(
      (entry) =>
        plain(entry) &&
        (entry.id === "model" || entry.category === "model") &&
        safeString(entry.currentValue, 512),
    );
    this.sessionConfigs.set(sessionId, {
      ...config,
      ...(modelOption ? { currentModel: modelOption.currentValue } : {}),
      thinkingConfigId: thought?.configId ?? config.thinkingConfigId ?? null,
      currentThinkingLevel: thought ? thought.currentValue : null,
      thinkingOptions: thought ? thought.options : [],
    });
  }

  async _applySessionThinking(sessionId, { model, thinkingLevel }) {
    const config = this.sessionConfigs.get(sessionId) || {};
    let activeModel = config.currentModel ?? config.model ?? this.modelCatalog.current ?? null;
    if (model !== undefined && model !== null && model !== activeModel) {
      const modelRequest = this._startAuthBoundRequest(
        "session/set_model",
        {
          sessionId,
          modelId: model,
        },
        { timeoutMs: this.requestTimeoutMs },
      );
      await modelRequest.promise;
      this._markRuntimeAuthenticated(modelRequest.authFingerprint);
      activeModel = model;
      this.sessionConfigs.set(sessionId, {
        ...(this.sessionConfigs.get(sessionId) || {}),
        model,
        currentModel: model,
        currentThinkingLevel: null,
        thinkingOptions: null,
      });
    }
    if (thinkingLevel === undefined) return;
    const latest = this.sessionConfigs.get(sessionId) || {};
    const catalogEntry =
      this.modelCatalog.models.find((entry) => entry.model === activeModel) ?? null;
    const allowedOptions =
      Array.isArray(latest.thinkingOptions) && latest.thinkingOptions.length > 0
        ? latest.thinkingOptions
        : (catalogEntry?.capabilities?.thinkingOptions ?? []);
    const defaultLevel = catalogEntry?.capabilities?.thinkingDefault ?? null;
    const configId = latest.thinkingConfigId || "reasoning_effort";
    let targetLevel = null;
    if (thinkingLevel !== null) {
      if (!allowedOptions.includes(thinkingLevel)) {
        throw hostError(
          "RUNTIME_MODEL_SETTINGS_INVALID",
          "Grok Build thinking level is unavailable for this model",
        );
      }
      if (latest.currentThinkingLevel !== thinkingLevel) targetLevel = thinkingLevel;
    } else if (
      defaultLevel &&
      latest.currentThinkingLevel !== null &&
      latest.currentThinkingLevel !== undefined &&
      latest.currentThinkingLevel !== defaultLevel
    ) {
      targetLevel = defaultLevel;
    }
    if (!targetLevel) return;
    const request = this._startAuthBoundRequest(
      "session/set_config_option",
      {
        sessionId,
        configId,
        value: targetLevel,
      },
      { timeoutMs: this.requestTimeoutMs },
    );
    const response = await request.promise;
    this._markRuntimeAuthenticated(request.authFingerprint);
    if (Array.isArray(response?.configOptions)) {
      this._rememberSessionConfigOptions(sessionId, response.configOptions);
    } else {
      this.sessionConfigs.set(sessionId, {
        ...(this.sessionConfigs.get(sessionId) || {}),
        thinkingConfigId: configId,
        currentThinkingLevel: targetLevel,
      });
    }
  }

  _bindModelSecretScope(input) {
    if (!this.secretGateway) return;
    const scope = input?.modelSecretScope;
    if (
      !scope ||
      !safeString(scope.profileId, 512) ||
      !safeString(scope.sessionId, 1024) ||
      (this.modelSecretScope &&
        (this.modelSecretScope.profileId !== scope.profileId ||
          this.modelSecretScope.sessionId !== scope.sessionId))
    ) {
      throw hostError(
        "SECRET_MODEL_IDENTITY_UNAVAILABLE",
        "A protected Grok worker must belong to exactly one product conversation",
      );
    }
    // Native title requests omit their session id. An immutable product scope
    // per worker also protects those requests and native child-agent traffic.
    // Production execution pools already isolate workers by execution run id.
    this.modelSecretScope ||= Object.freeze({
      profileId: scope.profileId,
      sessionId: scope.sessionId,
    });
  }

  async sessionStart(input) {
    this._bindModelSecretScope(input);
    this._assertExecutionInstance();
    await this._prepareAuthentication();
    if (
      !plain(input) ||
      !safeString(input.source, 256) ||
      (input.developerInstructions !== undefined &&
        !safeString(input.developerInstructions, 1024 * 1024, { empty: true }))
    ) {
      throw hostError(
        "RUNTIME_SESSION_PARAMS_INVALID",
        "Grok Build session start input is invalid",
      );
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const permissionMode = normalizePermissionMode(input.permissionMode);
    const cwd = this._startCwd(input.cwd);
    const model = this._validateModel(input.model);
    const thinkingLevel = validateThinkingLevel(input.thinkingLevel);
    const current = this.ledger.snapshot();
    const existing = current.sessions.find((session) => session.source === input.source);
    if (existing) {
      const nativeRules = this._nativeRules(existing.id, input.developerInstructions ?? "");
      this.sessionConfigs.set(existing.id, {
        nativeRules,
        cwd: existing.cwd,
        developerInstructions:
          typeof input.developerInstructions === "string" ? input.developerInstructions : "",
        model,
        permissionMode,
      });
      return { session: this._projectSession(existing) };
    }
    if (current.pendingSessions.some((pending) => pending.source === input.source)) {
      throw hostError(
        "RUNTIME_SESSION_ACCEPTANCE_UNKNOWN",
        "Grok Build session acceptance is unknown",
      );
    }
    const mcpServers = await this._mcpServers({ operation: "session.start", cwd });
    const params = defined({
      cwd,
      mcpServers,
      _meta:
        model === null && input.permissionMode == null && !this.nativeRulesSupported
          ? undefined
          : {
              ...(model === null ? {} : { modelId: model }),
              ...(input.permissionMode == null ? {} : permissionMeta(permissionMode)),
              ...(this.nativeRulesSupported ? { rules: input.developerInstructions ?? "" } : {}),
              ...(this.modelOnlyInstance ? { agentProfile: "shoggoth-review" } : {}),
            },
    });
    this.rpc.preflightRequest("session/new", params);
    const createdAt = this.now();
    this.ledger.update((data) => {
      // MCP setup is asynchronous. Another caller may have reserved this source
      // since the initial snapshot; never submit session/new twice for it.
      if (data.pendingSessions.some((pending) => pending.source === input.source)) {
        throw hostError(
          "RUNTIME_SESSION_ACCEPTANCE_UNKNOWN",
          "Grok Build session acceptance is unknown",
        );
      }
      if (data.sessions.some((session) => session.source === input.source)) {
        throw hostError(
          "RUNTIME_SESSION_CONFLICT",
          "Grok Build session source was already created",
        );
      }
      data.pendingSessions.push({
        source: input.source,
        cwd,
        createdAt,
        dispatchState: "not_sent",
      });
    });
    let response;
    let request;
    try {
      request = this._startAuthBoundRequest("session/new", params, {
        timeoutMs: this.requestTimeoutMs,
        onWriteAttempt: () =>
          this.ledger.update((data) => {
            const pending = data.pendingSessions.find((item) => item.source === input.source);
            if (!pending)
              throw hostError("RUNTIME_SESSION_CONFLICT", "Grok Build pending session is missing");
            pending.dispatchState = "write_attempted";
          }),
      });
      response = await request.promise;
    } catch (error) {
      if (
        error?.dispatchState === "not_sent" ||
        ["AUTH_REQUIRED", "GROK_ACP_REMOTE_ERROR"].includes(error?.code)
      ) {
        this.ledger.update((data) => {
          data.pendingSessions = data.pendingSessions.filter(
            (item) => item.source !== input.source,
          );
        });
      }
      throw error;
    }
    if (!plain(response) || !safeString(response.sessionId, 512)) {
      throw hostError(
        "GROK_ACP_SESSION_RESPONSE_INVALID",
        "Grok ACP session/new response is invalid",
      );
    }
    this._markRuntimeAuthenticated(request.authFingerprint);
    const session = {
      id: response.sessionId,
      source: input.source,
      cwd,
      title: null,
      archived: false,
      createdAt,
      updatedAt: createdAt,
      turns: [],
    };
    if (this.nativeRulesSupported) {
      if (this.ledger.snapshot().sessions.some((candidate) => candidate.id === session.id)) {
        throw hostError("RUNTIME_SESSION_CONFLICT", "Grok Build returned a duplicate session id");
      }
      // Commit the receipt before publishing a usable session. If persistence
      // fails, retain the pending-source tombstone: a retry must not mistake a
      // new immutable-policy session for a legacy session or create it twice.
      try {
        this.instructionState.record(session.id, input.developerInstructions ?? "");
      } catch (cause) {
        const error = hostError(
          "RUNTIME_SESSION_ACCEPTANCE_UNKNOWN",
          "Grok Build instruction state was not committed",
        );
        error.cause = cause;
        throw error;
      }
    }
    this.ledger.update((data) => {
      if (data.sessions.some((candidate) => candidate.id === session.id)) {
        throw hostError("RUNTIME_SESSION_CONFLICT", "Grok Build returned a duplicate session id");
      }
      data.pendingSessions = data.pendingSessions.filter((item) => item.source !== input.source);
      data.sessions.push(session);
    });
    this.sessionConfigs.set(session.id, {
      nativeRules: this.nativeRulesSupported === true,
      cwd,
      developerInstructions:
        typeof input.developerInstructions === "string" ? input.developerInstructions : "",
      model,
      currentModel: model ?? this.modelCatalog.current ?? null,
      permissionMode,
    });
    this._rememberSessionConfigOptions(session.id, response?.configOptions);
    if (thinkingLevel !== undefined) {
      await this._applySessionThinking(session.id, { thinkingLevel });
    }
    return { session: this._projectSession(session) };
  }

  async sessionResume(input) {
    this._bindModelSecretScope(input);
    this._assertExecutionInstance();
    await this._prepareAuthentication();
    if (
      !plain(input) ||
      !safeString(input.sessionId, 512) ||
      (input.developerInstructions !== undefined &&
        !safeString(input.developerInstructions, 1024 * 1024, { empty: true }))
    ) {
      throw hostError(
        "RUNTIME_SESSION_PARAMS_INVALID",
        "Grok Build session resume input is invalid",
      );
    }
    this._assertInputPermissionPolicy(input.permissionPolicy);
    const permissionMode = normalizePermissionMode(input.permissionMode);
    const model = this._validateModel(input.model);
    const thinkingLevel = validateThinkingLevel(input.thinkingLevel);
    const snapshot = this.ledger.snapshot();
    const session = sessionById(snapshot, input.sessionId);
    if (!session || session.archived) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "Grok Build session is unavailable");
    }
    if (this.activeTurns.has(session.id)) {
      throw hostError("RUNTIME_SESSION_BUSY", "Grok Build session has an active turn");
    }
    const cwd = this._resumeCwd(input.cwd, session);
    if (session.cwd !== cwd) {
      throw hostError("RUNTIME_SESSION_NOT_FOUND", "Grok Build session cwd does not match");
    }
    const nativeRules =
      input.preserveRunningContext === true
        ? this.instructionState.matches(session.id, input.developerInstructions ?? "")
        : this._nativeRules(session.id, input.developerInstructions ?? "");
    const mcpServers = await this._mcpServers({
      operation: "session.resume",
      cwd,
      sessionId: input.sessionId,
    });
    const capabilities = this.agentCapabilities?.sessionCapabilities || {};
    const resumeParams = {
      sessionId: input.sessionId,
      cwd,
      mcpServers,
      ...(input.permissionMode != null && this.resumePermissionMetaSupported
        ? { _meta: permissionMeta(permissionMode) }
        : {}),
    };
    try {
      let request;
      if (plain(capabilities.resume)) {
        request = this._startAuthBoundRequest("session/resume", resumeParams, {
          timeoutMs: this.requestTimeoutMs,
        });
      } else if (this.agentCapabilities?.loadSession === true) {
        request = this._startAuthBoundRequest("session/load", resumeParams, {
          timeoutMs: this.requestTimeoutMs,
        });
      } else {
        throw hostError("RUNTIME_CAPABILITY_UNSUPPORTED", "Grok Build cannot resume sessions");
      }
      const resumeResponse = await request.promise;
      this._markRuntimeAuthenticated(request.authFingerprint);
      if (model !== null) {
        const modelRequest = this._startAuthBoundRequest(
          "session/set_model",
          {
            sessionId: input.sessionId,
            modelId: model,
          },
          { timeoutMs: this.requestTimeoutMs },
        );
        await modelRequest.promise;
        this._markRuntimeAuthenticated(modelRequest.authFingerprint);
      }
      if (input.permissionMode != null && !this.resumePermissionMetaSupported) {
        const modeRequest = this._startAuthBoundRequest(
          "session/set_mode",
          {
            sessionId: input.sessionId,
            modeId:
              permissionMode === "always-approve"
                ? "bypassPermissions"
                : permissionMode === "auto"
                  ? "auto"
                  : "default",
          },
          { timeoutMs: this.requestTimeoutMs },
        );
        await modeRequest.promise;
        this._markRuntimeAuthenticated(modeRequest.authFingerprint);
      }
      this.sessionConfigs.set(session.id, {
        nativeRules,
        cwd,
        developerInstructions:
          typeof input.developerInstructions === "string" ? input.developerInstructions : "",
        model,
        currentModel: model ?? this.modelCatalog.current ?? null,
        permissionMode,
      });
      if (model === null)
        this._rememberSessionConfigOptions(session.id, resumeResponse?.configOptions);
      if (thinkingLevel !== undefined) {
        await this._applySessionThinking(session.id, { thinkingLevel });
      }
    } catch (error) {
      throw error;
    }
    return { session: this._projectSession(session) };
  }

  sessionRead(input) {
    const settled = settledRuntimeSession(this, input?.sessionId);
    if (!settled) this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512)) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_PARAMS_INVALID", "Grok Build session read input is invalid"),
      );
    }
    const session = settled || sessionById(this.ledger.snapshot(), input.sessionId);
    if (!session)
      return Promise.reject(
        hostError("RUNTIME_SESSION_NOT_FOUND", "Grok Build session was not found"),
      );
    if (session.turns.some((turn) => turn.acceptance === "unknown" && this._mayStillRun(turn))) {
      return Promise.reject(
        hostError("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "Grok Build turn acceptance is unknown"),
      );
    }
    return Promise.resolve({
      session: projectLedgerSession(this.ledger, session, input, this._projectSession.bind(this)),
    });
  }

  sessionList(input = {}) {
    this._assertReady();
    const snapshot = this.ledger.snapshot();
    // A pending session is a per-source fail-closed tombstone: sessionStart keeps
    // rejecting that source, but confirmed sessions and unrelated sources remain usable.
    const archived = input.archived === true;
    const offset = input.cursor === undefined || input.cursor === null ? 0 : Number(input.cursor);
    const limit = input.limit ?? 100;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== String(input.cursor ?? offset) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_CURSOR_INVALID", "Grok Build session cursor is invalid"),
      );
    }
    const sessions = snapshot.sessions
      .filter((session) => session.archived === archived)
      .sort((left, right) => left.createdAt - right.createdAt || left.id.localeCompare(right.id));
    const page = sessions
      .slice(offset, offset + limit)
      .map((session) => this._projectSession(session));
    const next = offset + page.length;
    return Promise.resolve({
      data: page,
      nextCursor: next < sessions.length ? String(next) : null,
    });
  }

  sessionRename(input) {
    this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512) || !safeString(input.name, 1024)) {
      return Promise.reject(
        hostError("RUNTIME_SESSION_PARAMS_INVALID", "Grok Build session rename input is invalid"),
      );
    }
    this.ledger.update((data) => {
      const session = sessionById(data, input.sessionId);
      if (!session)
        throw hostError("RUNTIME_SESSION_NOT_FOUND", "Grok Build session was not found");
      session.title = input.name;
      session.updatedAt = Math.max(session.updatedAt, this.now());
    });
    return Promise.resolve({});
  }

  async sessionArchive(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id)) {
      throw hostError("RUNTIME_SESSION_BUSY", "Grok Build session has an active turn");
    }
    if (
      this.agentCapabilities?.sessionCapabilities?.close &&
      plain(this.agentCapabilities.sessionCapabilities.close)
    ) {
      const request = this._startAuthBoundRequest(
        "session/close",
        { sessionId: session.id },
        { timeoutMs: this.requestTimeoutMs },
      );
      await request.promise;
      this._markRuntimeAuthenticated(request.authFingerprint);
    } else {
      await this.rpc.notify("session/cancel", { sessionId: session.id });
    }
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.archived = true;
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    return {};
  }

  sessionUnarchive(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.archived = false;
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    return Promise.resolve({});
  }

  async sessionDelete(input) {
    this._assertReady();
    const session = this._requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id)) {
      throw hostError("RUNTIME_SESSION_BUSY", "Grok Build session has an active turn");
    }
    const capabilities = this.agentCapabilities?.sessionCapabilities || {};
    if (plain(capabilities.delete)) {
      const request = this._startAuthBoundRequest(
        "session/delete",
        { sessionId: session.id },
        { timeoutMs: this.requestTimeoutMs },
      );
      await request.promise;
      this._markRuntimeAuthenticated(request.authFingerprint);
    } else {
      throw hostError(
        "RUNTIME_CAPABILITY_UNSUPPORTED",
        "Grok Build does not advertise physical session deletion",
      );
    }
    this.ledger.update((data) => {
      data.sessions = data.sessions.filter((candidate) => candidate.id !== session.id);
    });
    this.sessionConfigs.delete(session.id);
    this.commandCatalogs.delete(session.id);
    this.lastNativePromptIds.delete(session.id);
    return {};
  }

  _requireSession(sessionId) {
    if (!safeString(sessionId, 512)) {
      throw hostError("RUNTIME_SESSION_PARAMS_INVALID", "Grok Build session id is invalid");
    }
    const session = sessionById(this.ledger.snapshot(), sessionId);
    if (!session) throw hostError("RUNTIME_SESSION_NOT_FOUND", "Grok Build session was not found");
    return session;
  }

  async turnStart(input) {
    this._assertExecutionInstance();
    await this._prepareAuthentication();
    if (
      !plain(input) ||
      !safeString(input.sessionId, 512) ||
      !safeString(input.operationId, 512) ||
      !safeString(input.prompt, 1024 * 1024, { empty: true })
    ) {
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Grok Build turn input is invalid");
    }
    const permissionPolicy = this._assertInputPermissionPolicy(input.permissionPolicy);
    const permissionMode = normalizePermissionMode(
      input.permissionMode ?? this.sessionConfigs.get(input.sessionId)?.permissionMode,
    );
    const model = this._validateModel(input.model);
    const thinkingLevel = validateThinkingLevel(input.thinkingLevel);
    const session = this._requireSession(input.sessionId);
    this._assertTurnCwd(input.cwd, session);
    if (session.archived)
      throw hostError("RUNTIME_SESSION_ARCHIVED", "Grok Build session is archived");
    const existing = turnByOperation(session, input.operationId);
    if (
      !existing &&
      session.turns.some((turn) => turn.acceptance === "unknown" && this._mayStillRun(turn))
    ) {
      throw hostError(
        "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
        "A previous Grok Build turn is unresolved",
      );
    }
    if (!existing && this.activeTurns.has(session.id)) {
      throw hostError("RUNTIME_SESSION_BUSY", "Grok Build session already has an active turn");
    }
    const fingerprintVersion = 2;
    const attachments = fingerprintAttachments(input.attachments);
    const fingerprint = inputFingerprint(input, attachments);
    if (existing) {
      if (existing.fingerprint !== fingerprint) {
        throw hostError(
          "RUNTIME_OPERATION_CONFLICT",
          "Grok Build operationId was reused with different input",
        );
      }
      const active = this.activeTurns.get(session.id);
      if (active?.turnId === existing.id) return active.acceptance.promise;
      if (existing.acceptance === "unknown") {
        throw hostError("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "Grok Build turn acceptance is unknown");
      }
      if (existing.acceptance === "failed") {
        throw hostError(
          existing.errorCode || "GROK_ACP_REMOTE_ERROR",
          "Grok Build turn was rejected",
        );
      }
      return { turn: { id: existing.id, status: existing.status, items: [] } };
    }
    // Apply model/thinking settings before any turn receipt exists so a
    // validation or config error never creates a partial turn record.
    await this._applySessionThinking(session.id, { model, thinkingLevel });
    // Read attachments and validate the whole encoded frame before creating a
    // receipt. Text limits alone do not cover base64 expansion or JSON overhead.
    const promptParts = this._promptParts(session.id, input);
    const prompt = promptParts.text;
    const params = { sessionId: session.id, prompt: [{ type: "text", text: prompt }] };
    const envelope = this.rpc.preflightRequest("session/prompt", params);
    params.prompt.push(
      ...imageAttachments(attachments, {
        frameBytes: envelope.maxFrameBytes - envelope.frameBytes,
        prompt,
      }).map((image) => ({ type: "image", ...image })),
    );
    this.rpc.preflightRequest("session/prompt", params);
    const turnId = `grok-turn-${this.randomUUID()}`;
    if (!safeString(turnId, 512))
      throw hostError("RUNTIME_TURN_ID_INVALID", "Grok Build turn id is invalid");
    const createdAt = this.now();
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.turns.push({
        id: turnId,
        operationId: input.operationId,
        fingerprint,
        fingerprintVersion,
        acceptance: "unknown",
        dispatchState: "not_sent",
        status: "inProgress",
        errorCode: null,
        assistantMessages: [],
        createdAt,
        updatedAt: createdAt,
      });
      current.updatedAt = Math.max(current.updatedAt, createdAt);
    });
    const acceptance = makeDeferred();
    const active = {
      sessionId: session.id,
      promptCommit: promptParts.commit,
      createdAt,
      cwd: session.cwd,
      model,
      turnId,
      operationId: input.operationId,
      promptText: prompt,
      acceptance,
      terminal: makeDeferred(),
      accepted: false,
      dispatchState: "not_sent",
      timedOut: false,
      messages: new Map(),
      messageOrder: [],
      implicitMessageIndex: 0,
      implicitMessageOpen: false,
      messageBytes: 0,
      toolCalls: new Map(),
      generatedImages: [],
      authFingerprint: null,
      nativePromptId: null,
      failureCode: null,
      timer: null,
      permissionPolicy,
      permissionMode,
    };
    this.activeTurns.set(session.id, active);
    const promptRequest = this._startAuthBoundRequest("session/prompt", params, {
      timeoutMs: this.promptTimeoutMs,
      onWriteAttempt: () => {
        this.ledger.update((data) => {
          const current = sessionById(data, session.id);
          const turn = turnById(current, turnId);
          if (!turn)
            throw hostError("RUNTIME_TURN_RECEIPT_CONFLICT", "Grok Build turn receipt is missing");
          turn.dispatchState = "write_attempted";
        });
        this._markLive(turnId);
        active.dispatchState = "write_attempted";
        active.timer = setTimeout(
          () => this._markAcceptanceUnknown(active),
          this.acceptanceTimeoutMs,
        );
        active.timer.unref?.();
      },
    });
    active.authFingerprint = promptRequest.authFingerprint;
    void promptRequest.promise
      .then(
        (response) => this._finishPrompt(active, response),
        (error) => this._failPrompt(active, error),
      )
      .catch((error) => this._fatal(error));
    return acceptance.promise;
  }

  _promptText(sessionId, input) {
    return this._promptParts(sessionId, input, null).text;
  }

  // Unchanged prompt blocks are not repeated in the native history (see
  // PromptBlockLedger); a bare command such as /compact restarts that record.
  _promptParts(sessionId, input, ledger = this.promptLedger) {
    const commands = this.commandCatalogs.get(sessionId) || GROK_BUILD_BOOTSTRAP_COMMANDS;
    if (parseRuntimeCommand(input.prompt, commands)) {
      ledger?.reset(sessionId);
      return { text: input.prompt.trim(), commit() {} };
    }
    const config = this.sessionConfigs.get(sessionId);
    const delivery = require("./native-instruction-delivery");
    const turn = delivery.splitTurnInstructions(delivery.turnInstructions(input));
    const { blocks, commit } = delivery.promptBlocks(ledger, sessionId, {
      stable:
        config?.developerInstructions && config.nativeRules !== true
          ? `SHOGGOTH DEVELOPER INSTRUCTIONS\n${config.developerInstructions}`
          : "",
      rules: turn.rules,
      context: typeof input.context === "string" ? input.context : "",
      contextIndex: input.contextIndex ?? null,
      run: turn.run,
    });
    blocks.push(`CURRENT USER REQUEST\n${input.prompt}`);
    return { text: blocks.join("\n\n"), commit };
  }

  _nativeRules(sessionId, instructions) {
    // Legacy sessions have no native system-rule receipt. Preserve their exact
    // native history and full policy until normal lifecycle renewal occurs.
    if (!this.instructionState?.has(sessionId)) return false;
    if (!this.instructionState.matches(sessionId, instructions)) {
      const error = hostError(
        "RUNTIME_SESSION_INSTRUCTIONS_CHANGED",
        "Native system rules require a fresh session",
      );
      error.acceptance = "not_sent";
      error.sessionId = sessionId;
      throw error;
    }
    return this.nativeRulesSupported === true;
  }

  turnSteer() {
    return Promise.reject(
      hostError(
        "RUNTIME_CAPABILITY_UNSUPPORTED",
        "Grok ACP does not provide safe in-turn steering",
      ),
    );
  }

  async turnInterrupt(input) {
    this._assertReady();
    if (!plain(input) || !safeString(input.sessionId, 512) || !safeString(input.turnId, 512)) {
      throw hostError("RUNTIME_TURN_PARAMS_INVALID", "Grok Build interrupt input is invalid");
    }
    const session = this._requireSession(input.sessionId);
    const turn = turnById(session, input.turnId);
    if (!turn) throw hostError("RUNTIME_TURN_STALE", "Grok Build interrupt turn is stale");
    const active = this.activeTurns.get(input.sessionId);
    if (!active) {
      if (turn.status === "canceled") return {};
      throw hostError("RUNTIME_TURN_NOT_ACTIVE", "Grok Build turn is no longer active");
    }
    if (active.turnId !== input.turnId) {
      throw hostError("RUNTIME_TURN_STALE", "Grok Build interrupt turn is stale");
    }
    await this.rpc.notify("session/cancel", { sessionId: input.sessionId });
    let timer;
    let terminal;
    try {
      terminal = await Promise.race([
        active.terminal.promise,
        new Promise((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                hostError(
                  "RUNTIME_TURN_CANCEL_UNKNOWN",
                  "Grok Build did not confirm turn cancellation",
                ),
              ),
            this.requestTimeoutMs,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (terminal?.status !== "canceled") {
      throw hostError(
        "RUNTIME_TURN_CANCEL_NOT_CONFIRMED",
        "Grok Build completed the turn without confirming cancellation",
      );
    }
    return {};
  }

  modelsList(input = {}) {
    this._assertReady();
    const offset = input.cursor === undefined || input.cursor === null ? 0 : Number(input.cursor);
    const limit = input.limit ?? 100;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== String(input.cursor ?? offset) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      return Promise.reject(
        hostError("RUNTIME_MODEL_CURSOR_INVALID", "Grok Build model cursor is invalid"),
      );
    }
    const page = this.modelCatalog.models.slice(offset, offset + limit).map((model) => ({
      model: model.model,
      displayName: model.displayName,
      description: model.description,
      isDefault: model.model === this.modelCatalog.current,
      hidden: false,
      ...(model.capabilities &&
      (model.capabilities.thinkingOptions.length > 0 || model.capabilities.fastTier !== null)
        ? {
            capabilities: {
              thinkingOptions: [...model.capabilities.thinkingOptions],
              thinkingDefault: model.capabilities.thinkingDefault,
              fastTier: model.capabilities.fastTier,
            },
          }
        : {}),
    }));
    const next = offset + page.length;
    return Promise.resolve({
      data: page,
      nextCursor: next < this.modelCatalog.models.length ? String(next) : null,
    });
  }

  commandsList(input = {}) {
    this._assertReady();
    if (
      !plain(input) ||
      (input.sessionId !== undefined &&
        input.sessionId !== null &&
        !safeString(input.sessionId, 512))
    ) {
      return Promise.reject(
        hostError("RUNTIME_COMMAND_PARAMS_INVALID", "Grok Build command catalog input is invalid"),
      );
    }
    if (input.sessionId !== undefined && input.sessionId !== null) {
      this._requireSession(input.sessionId);
    }
    return Promise.resolve({
      supported: true,
      reason: null,
      commands: mergeNativeCommands(
        "grok-build",
        this.commandCatalogs.get(input.sessionId) || GROK_BUILD_BOOTSTRAP_COMMANDS,
      ),
    });
  }

  async commandExecute(input) {
    this._assertExecutionInstance();
    if (
      !plain(input) ||
      (input.sessionId !== null && !safeString(input.sessionId, 512)) ||
      !safeString(input.text, 64 * 1024)
    ) {
      return Promise.reject(
        hostError("RUNTIME_COMMAND_PARAMS_INVALID", "Grok Build command input is invalid"),
      );
    }
    if (input.sessionId !== null) this._requireSession(input.sessionId);
    const commands = mergeNativeCommands(
      "grok-build",
      this.commandCatalogs.get(input.sessionId) || GROK_BUILD_BOOTSTRAP_COMMANDS,
    );
    const parsed = requireRuntimeCommand(input.text, commands, "grok-build");
    return Promise.resolve({ kind: "send", text: parsed.text, warning: null });
  }

  _projectSession(session, includeTurns = false) {
    return defined({
      id: session.id,
      source: session.source,
      cwd: session.cwd,
      name: session.title,
      archived: session.archived,
      createdAt: session.createdAt,
      updatedAt: session.updatedAt,
      ...(includeTurns
        ? {
            turns: session.turns.map((turn) => ({
              id: turn.id,
              status: turn.status,
              ...(turn.errorCode ? { errorCode: turn.errorCode } : {}),
              itemsView: "full",
              items:
                turn.acceptance !== "accepted"
                  ? []
                  : [
                      { type: "userMessage", clientId: turn.operationId },
                      ...turn.assistantMessages.map((message) => ({
                        id: message.id,
                        type: "agentMessage",
                        text: message.text,
                        phase: "final_answer",
                        delivery: "local",
                      })),
                    ],
            })),
          }
        : {}),
    });
  }

  _validateNotification(message) {
    if (message.method !== "session/update") return;
    const params = message.params;
    if (
      !plain(params) ||
      !safeString(params.sessionId, 512) ||
      !validSessionUpdate(params.update)
    ) {
      throw hostError("GROK_ACP_NOTIFICATION_INVALID", "Grok ACP session update is invalid");
    }
  }

  _validateServerRequest(message) {
    if (message.method !== "session/request_permission") return;
    const params = message.params;
    if (
      !plain(params) ||
      !safeString(params.sessionId, 512) ||
      !plain(params.toolCall) ||
      !safeString(params.toolCall.toolCallId, 512) ||
      !Array.isArray(params.options) ||
      params.options.length < 1 ||
      params.options.length > 32 ||
      params.options.some(
        (option) =>
          !plain(option) ||
          !safeString(option.optionId, 512) ||
          !safeString(option.name, 1024) ||
          !PERMISSION_KINDS.has(option.kind),
      ) ||
      new Set(params.options.map((option) => option.optionId)).size !== params.options.length ||
      !optionalSafeString(params.toolCall.title, 16 * 1024) ||
      (params.toolCall.kind !== undefined &&
        params.toolCall.kind !== null &&
        !TOOL_KINDS.has(params.toolCall.kind))
    ) {
      throw hostError("GROK_ACP_PERMISSION_INVALID", "Grok ACP permission request is invalid");
    }
  }

  _onNotification(message) {
    if (message.method === "_x.ai/models/update") {
      const catalog = modelCatalogFromInitialize({ _meta: { modelState: message.params } });
      if (catalog.models.length > 0) this.modelCatalog = catalog;
      return;
    }
    if (message.method === "_x.ai/queue/changed") {
      this._onQueueChanged(message.params);
      return;
    }
    if (message.method === "_x.ai/session/update") {
      const params = message.params;
      const active = this.activeTurns.get(params?.sessionId);
      const update = params?.update;
      // Retry notifications have no prompt ID in current Grok. Require an
      // accepted prompt and a fresh native timestamp; only publish finite codes,
      // never provider diagnostics, and never resubmit the prompt ourselves.
      if (
        update?.sessionUpdate === "retry_state" &&
        update.type === "retrying" &&
        active?.accepted &&
        active.nativePromptId &&
        !active.timedOut &&
        active.dispatchState === "write_attempted" &&
        (update.prompt_id === undefined
          ? active.nativeRunningPromptId === active.nativePromptId
          : update.prompt_id === active.nativePromptId) &&
        Number.isSafeInteger(params?._meta?.agentTimestampMs) &&
        params._meta.agentTimestampMs >= active.createdAt &&
        params._meta.agentTimestampMs <= this.now() + 1000 &&
        Number.isSafeInteger(update.attempt) &&
        update.attempt > 0 &&
        Number.isSafeInteger(update.max_retries) &&
        update.max_retries <= 1000 &&
        update.attempt <= update.max_retries &&
        typeof update.reason === "string" &&
        update.reason.length <= 16 * 1024
      ) {
        const failure = classifyProviderFailure(update.reason);
        const reason = ["RUNTIME_RATE_LIMITED", "RUNTIME_UPSTREAM_UNAVAILABLE"].includes(failure)
          ? failure
          : null;
        if (!active.retrying || active.retryReason !== reason) {
          active.retrying = true;
          active.retryReason = reason;
          this._publish({
            known: true,
            method: message.method,
            type: "status",
            sessionId: active.sessionId,
            turnId: active.turnId,
            status: "retrying",
            ...(reason ? { reason } : {}),
          });
        }
      }
      // Only the receipt for this exact prompt can supply a failure category.
      // Never interpret assistant text or a stale session notification as an error.
      if (
        active?.nativePromptId &&
        update?.sessionUpdate === "turn_completed" &&
        update.prompt_id === active.nativePromptId &&
        update.stop_reason === "error" &&
        typeof update.agent_result === "string" &&
        update.agent_result.length <= 16 * 1024
      ) {
        active.failure = runtimeFailureDetail(update.agent_result, this.registeredSecrets);
        const limit = classifyProviderLimit(update.agent_result);
        if (limit === "RUNTIME_QUOTA_EXHAUSTED") {
          active.failureCode = limit;
        } else if (
          /\b(?:user )?account (?:is )?(?:blocked|suspended|deactivated)\b/iu.test(
            update.agent_result,
          )
        ) {
          active.failureCode = "RUNTIME_ACCOUNT_BLOCKED";
        } else if (limit) {
          active.failureCode = limit;
        }
      }
      return;
    }
    if (message.method !== "session/update") return;
    const { sessionId, update } = message.params;
    if (update.sessionUpdate === "available_commands_update") {
      const commands = normalizeRuntimeCommands(update.availableCommands, {
        errorCode: "RUNTIME_COMMAND_CATALOG_INVALID",
        errorMessage: "Grok Build command catalog format changed",
      });
      this.commandCatalogs.set(sessionId, commands);
      return;
    }
    if (update.sessionUpdate === "config_option_update") {
      this._rememberSessionConfigOptions(sessionId, update.configOptions);
      return;
    }
    const active = this.activeTurns.get(sessionId);
    if (!active || active.timedOut || active.dispatchState !== "write_attempted") return;
    if (TURN_ACCEPTANCE_UPDATE_KINDS.has(update.sessionUpdate)) this._acceptTurn(active);
    else if (!active.accepted) return;
    const common = {
      known: true,
      method: "session/update",
      sessionId,
      turnId: active.turnId,
    };
    if (
      active.retrying &&
      [
        "agent_message_chunk",
        "agent_thought_chunk",
        "tool_call",
        "tool_call_update",
        "plan",
      ].includes(update.sessionUpdate)
    ) {
      active.retrying = false;
      active.retryReason = null;
      this._publish({ ...common, type: "status", status: "running" });
    }
    if (update.sessionUpdate === "usage_update") {
      active.contextUsage = {
        runtimeSessionId: sessionId,
        usedTokens: update.used,
        contextWindow: update.size > 0 ? update.size : null,
        quality: "exact",
        source: "runtime_event",
        observedAt: this.now(),
      };
      this._publish({ ...common, type: "context_usage", contextUsage: active.contextUsage });
      return;
    }
    if (update.sessionUpdate === "agent_message_chunk") {
      const text = update.content.type === "text" ? update.content.text : "";
      if (!active.implicitMessageOpen) {
        active.implicitMessageIndex += 1;
        active.implicitMessageOpen = true;
      }
      const itemId = safeString(update.messageId, 512)
        ? update.messageId
        : `grok-message-${active.turnId}-${active.implicitMessageIndex}`;
      const previous = active.messages.get(itemId) || "";
      // Each chunk is already validated as well-formed UTF-8. Count each
      // once, without flattening the full accumulated string per delta.
      const nextTotal = active.messageBytes + Buffer.byteLength(text, "utf8");
      if (
        nextTotal > MAX_TURN_TRANSCRIPT_BYTES ||
        (!active.messages.has(itemId) && active.messageOrder.length >= MAX_TURN_MESSAGES)
      ) {
        throw hostError(
          "GROK_ACP_TURN_OUTPUT_TOO_LARGE",
          "Grok ACP turn output exceeded its limit",
        );
      }
      if (!active.messages.has(itemId)) active.messageOrder.push(itemId);
      active.messages.set(itemId, previous + text);
      active.messageBytes = nextTotal;
      this._publish({ ...common, type: "text_delta", itemId, delta: text });
      return;
    }
    if (update.sessionUpdate === "agent_thought_chunk") {
      const delta =
        update.content?.type === "text" && typeof update.content.text === "string"
          ? update.content.text
          : "";
      this._publish({ ...common, type: "reasoning_delta", delta });
      return;
    }
    if (update.sessionUpdate === "tool_call") {
      // ACP chunks often have no message id. A tool boundary separates the
      // preamble from the final answer; joining them would destroy NO_REPLY.
      active.implicitMessageOpen = false;
      active.toolCalls ||= new Map();
      if (active.toolCalls.size < 1024) {
        active.toolCalls.set(update.toolCallId, {
          title: update.title || "",
          rawInput: update.rawInput,
        });
      }
      const input =
        update.rawInput === undefined
          ? undefined
          : safeSnapshot(update.rawInput, {
              registeredSecrets: this.registeredSecrets,
              maxSnapshotBytes: 64 * 1024,
            });
      this._publish({
        ...common,
        type: "tool_start",
        ...require("./context-tool-content").contextToolContent(
          { input: update.rawInput },
          this.registeredSecrets,
        ),
        itemId: update.toolCallId,
        toolCallId: update.toolCallId,
        tool: {
          kind: update.kind || "other",
          name: update.title || "tool",
          status: update.status || "pending",
          ...(input === undefined ? {} : { input }),
        },
      });
      return;
    }
    if (update.sessionUpdate === "tool_call_update") {
      const completed = update.status === "completed" || update.status === "failed";
      if (completed) active.implicitMessageOpen = false;
      const rawOutput = update.rawOutput ?? update.content;
      const output =
        rawOutput === undefined
          ? undefined
          : safeSnapshot(rawOutput, {
              registeredSecrets: this.registeredSecrets,
              maxSnapshotBytes: 64 * 1024,
            });
      const receiptInput = completedToolInput(rawOutput);
      const rawInput =
        plain(update.rawInput) && receiptInput
          ? { ...update.rawInput, ...receiptInput }
          : (update.rawInput ?? receiptInput);
      if (update.status === "completed") {
        active.generatedImages ||= [];
        if (active.generatedImages.length < 16) {
          const recordedCall = active.toolCalls?.get(update.toolCallId);
          if (
            isGrokImageTool([
              update.title,
              recordedCall?.title,
              rawOutput?.name,
              recordedCall?.rawInput?.name,
            ])
          ) {
            const extracted = [];
            collectGeneratedImagePaths(rawOutput, active.cwd, extracted);
            if (!extracted.length && plain(recordedCall?.rawInput)) {
              const explicitOutput =
                recordedCall.rawInput.output_path ?? recordedCall.rawInput.outputPath;
              if (typeof explicitOutput === "string")
                collectGeneratedImagePaths({ path: explicitOutput }, active.cwd, extracted);
            }
            for (const imagePath of extracted) {
              if (
                active.generatedImages.length < 16 &&
                !active.generatedImages.includes(imagePath)
              ) {
                active.generatedImages.push(imagePath);
              }
            }
          }
        }
      }
      const input =
        rawInput === undefined
          ? undefined
          : safeSnapshot(rawInput, {
              registeredSecrets: this.registeredSecrets,
              maxSnapshotBytes: 64 * 1024,
            });
      this._publish({
        ...common,
        type: completed ? "tool_result" : "tool_update",
        itemId: update.toolCallId,
        toolCallId: update.toolCallId,
        ...require("./context-tool-content").contextToolContent(
          { input: rawInput, ...(completed ? { output: rawOutput } : {}) },
          this.registeredSecrets,
        ),
        tool: {
          ...(update.kind ? { kind: update.kind } : {}),
          ...(update.title ? { name: update.title } : {}),
          ...(update.status ? { status: update.status } : {}),
          ...(completed ? { success: update.status === "completed" } : {}),
          ...(input === undefined ? {} : { input }),
          ...(completed && output !== undefined ? { output } : {}),
        },
        ...(completed ? {} : { progress: update.status, message: update.title }),
      });
      return;
    }
    if (update.sessionUpdate === "plan") {
      this._publish({
        ...common,
        type: "plan",
        plan: Array.isArray(update.entries) ? update.entries : [],
      });
    }
  }

  async _handlePermissionRequest(params) {
    const active = this.activeTurns.get(params.sessionId);
    if (!active || active.timedOut || active.dispatchState !== "write_attempted") {
      return { outcome: { outcome: "cancelled" } };
    }
    this._acceptTurn(active);
    if (active.permissionMode === "always-approve") {
      const allowed = ["allow_always", "allow_once"].flatMap((kind) =>
        params.options.filter((option) => option.kind === kind),
      )[0];
      return allowed
        ? { outcome: { outcome: "selected", optionId: allowed.optionId } }
        : { outcome: { outcome: "cancelled" } };
    }
    if (active.permissionPolicy.approvalPolicy === "never") {
      const rejected = ["reject_always", "reject_once"].flatMap((kind) =>
        params.options.filter((option) => option.kind === kind),
      )[0];
      return rejected
        ? { outcome: { outcome: "selected", optionId: rejected.optionId } }
        : { outcome: { outcome: "cancelled" } };
    }
    const resumePromptTimeout = this.rpc.pauseRequestTimeout(
      "session/prompt",
      (promptParams) => promptParams?.sessionId === params.sessionId,
    );
    try {
      await new Promise((resolve) => setImmediate(resolve));
      const tool = params.toolCall;
      const method = ["edit", "delete", "move"].includes(tool.kind)
        ? "item/fileChange/requestApproval"
        : "item/commandExecution/requestApproval";
      const handler = this.serverRequestHandlers.get(method);
      if (!handler) return { outcome: { outcome: "cancelled" } };
      const command =
        typeof tool.rawInput?.command === "string"
          ? tool.rawInput.command
          : typeof tool.title === "string"
            ? tool.title
            : "Grok Build tool";
      // ACP kinds describe persistence, not its scope. Keep every offered option:
      // remembering one MCP tool and trusting its server may both be allow_always.
      const approvalOptions = params.options.map((option, index) => {
        const firstOfKind =
          params.options.findIndex((candidate) => candidate.kind === option.kind) === index;
        const scope =
          option.kind === "allow_always"
            ? new Map([
                ["allow_always_mcp_tool", "tool"],
                ["allow_always_mcp_server", "server"],
                ["allow_edits_for_session", "session_files"],
                ["enable-always-approve", "all_operations"],
              ]).get(option.optionId)
            : undefined;
        return {
          choice:
            firstOfKind && option.kind === "allow_once"
              ? "once"
              : firstOfKind && option.kind === "reject_once"
                ? "deny"
                : `runtime:${index}`,
          label: option.name,
          kind: option.kind,
          ...(scope ? { scope } : {}),
        };
      });
      const response = await handler(
        {
          sessionId: params.sessionId,
          turnId: active.turnId,
          itemId: tool.toolCallId,
          command,
          toolName:
            typeof tool.title === "string" && /^[A-Za-z0-9_.:-]+$/u.test(tool.title)
              ? tool.title
              : undefined,
          toolInput:
            tool.rawInput === undefined
              ? undefined
              : safeSnapshot(tool.rawInput, {
                  registeredSecrets: this.registeredSecrets,
                  maxSnapshotBytes: 16 * 1024,
                }),
          reason: typeof tool.title === "string" ? tool.title : undefined,
          sessionApprovalAvailable: false,
          approvalOptions,
        },
        { method, sourceMethod: "session/request_permission" },
      );
      const decision = response?.decision;
      if (decision === "cancel") return { outcome: { outcome: "cancelled" } };
      if (response?.approvalChoice !== undefined) {
        const index = approvalOptions.findIndex(
          (option) => option.choice === response.approvalChoice,
        );
        const expectedDecision = approvalOptions[index]?.kind.startsWith("allow_")
          ? "accept"
          : "decline";
        return index >= 0 && decision === expectedDecision
          ? { outcome: { outcome: "selected", optionId: params.options[index].optionId } }
          : { outcome: { outcome: "cancelled" } };
      }
      let desired;
      if (decision === "accept") desired = ["allow_once"];
      else if (decision === "decline") desired = ["reject_once"];
      else return { outcome: { outcome: "cancelled" } };
      const selected = desired.flatMap((kind) =>
        params.options.filter((option) => option.kind === kind),
      )[0];
      return selected
        ? { outcome: { outcome: "selected", optionId: selected.optionId } }
        : { outcome: { outcome: "cancelled" } };
    } finally {
      resumePromptTimeout();
    }
  }

  _onQueueChanged(params) {
    // Grok acknowledges receipt here before inference produces ACP output.
    // This optional extension must never make unrelated or malformed updates
    // count as acceptance of the current operation.
    if (
      !plain(params) ||
      !safeString(params.sessionId, 512) ||
      !Array.isArray(params.entries) ||
      params.entries.length > 256
    )
      return;
    const active = this.activeTurns.get(params.sessionId);
    if (!active || active.timedOut || active.dispatchState !== "write_attempted") return;
    // Acceptance can mean queued. Unkeyed retry notifications belong only to
    // the prompt explicitly identified as running in the latest queue receipt.
    active.nativeRunningPromptId =
      params.runningKind === "prompt" &&
      params.runningText === active.promptText &&
      safeString(params.runningPromptId, 512)
        ? params.runningPromptId
        : null;
    const candidates = [
      ...params.entries,
      {
        id: params.runningPromptId,
        kind: params.runningKind,
        text: params.runningText,
      },
    ];
    const matchingIds = new Set(
      candidates
        .filter(
          (entry) =>
            plain(entry) &&
            entry.kind === "prompt" &&
            safeString(entry.id, 512) &&
            entry.text === active.promptText,
        )
        .map((entry) => entry.id),
    );
    if (matchingIds.size !== 1) return;
    const [nativePromptId] = matchingIds;
    if (nativePromptId === this.lastNativePromptIds.get(active.sessionId)) return;
    this.lastNativePromptIds.set(active.sessionId, nativePromptId);
    active.nativePromptId = nativePromptId;
    this._acceptTurn(active);
  }

  _acceptTurn(active) {
    if (active.accepted || active.timedOut || active.dispatchState !== "write_attempted") return;
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      if (!turn || turn.acceptance !== "unknown") {
        throw hostError("RUNTIME_TURN_RECEIPT_CONFLICT", "Grok Build turn receipt is inconsistent");
      }
      turn.acceptance = "accepted";
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    active.accepted = true;
    active.promptCommit?.();
    this._clearLive(active.turnId);
    this._markRuntimeAuthenticated(active.authFingerprint);
    clearTimeout(active.timer);
    active.timer = null;
    active.acceptance.resolve({ turn: { id: active.turnId, status: "inProgress", items: [] } });
  }

  _markAcceptanceUnknown(active, cause = null) {
    if (active.accepted || active.timedOut || this.activeTurns.get(active.sessionId) !== active)
      return;
    if (active.dispatchState === "not_sent") {
      this._failPrompt(
        active,
        cause || hostError("RUNTIME_REQUEST_NOT_SENT", "Grok Build request was not sent"),
      );
      return;
    }
    active.timedOut = true;
    const error = hostError(
      "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
      "Grok Build did not prove turn acceptance",
    );
    error.dispatchState = active.dispatchState;
    if (cause) Object.defineProperty(error, "cause", { value: cause });
    const timestamp = this.now();
    try {
      this.ledger.update((data) => {
        const session = sessionById(data, active.sessionId);
        const turn = turnById(session, active.turnId);
        turn.status = "interrupted";
        turn.errorCode = cause?.code || error.code;
        turn.updatedAt = Math.max(turn.updatedAt, timestamp);
        session.updatedAt = Math.max(session.updatedAt, timestamp);
      });
    } catch (ledgerFailure) {
      active.acceptance.reject(ledgerFailure);
      active.terminal.reject(ledgerFailure);
      void this._fatal(ledgerFailure);
      return;
    }
    active.acceptance.reject(error);
    active.terminal.reject(error);
    this.rpc?.notify("session/cancel", { sessionId: active.sessionId }).catch(() => {});
  }

  async _readSessionContext(sessionId) {
    try {
      const response = await this.rpc.request(
        "_x.ai/session/info",
        { sessionId },
        { timeoutMs: Math.min(this.requestTimeoutMs, 1000) },
      );
      const info = response?.result;
      if (response?.error || info?.sessionId !== sessionId) return null;
      const context = info.context ?? info.data?.context;
      if (
        !Number.isSafeInteger(context?.used) ||
        context.used < 0 ||
        !Number.isSafeInteger(context.total) ||
        context.total <= 0
      )
        return null;
      return {
        runtimeSessionId: sessionId,
        usedTokens: context.used,
        contextWindow: context.total,
        quality: "estimated",
        source: "session_stats",
        observedAt: this.now(),
      };
    } catch {
      return null;
    }
  }

  async _refreshTurnContext(active, pendingContext) {
    const { sessionId, turnId } = active;
    const contextUsage = await pendingContext;
    if (!contextUsage || this.state !== "ready" || this.activeTurns.has(sessionId)) return;
    const session = sessionById(this.ledger.snapshot(), sessionId);
    if (!session || session.archived || session.turns.at(-1)?.id !== turnId) return;
    this._publish({
      known: true,
      method: "_x.ai/session/info",
      type: "context_usage",
      sessionId,
      turnId,
      contextUsage,
    });
  }

  async _finishPrompt(active, response) {
    if (this.activeTurns.get(active.sessionId) !== active) return;
    if (!plain(response) || !STOP_REASONS.has(response.stopReason)) {
      throw hostError("GROK_ACP_PROMPT_RESPONSE_INVALID", "Grok ACP prompt response is invalid");
    }
    if (!active.timedOut) this._acceptTurn(active);
    const status =
      response.stopReason === "end_turn"
        ? "completed"
        : response.stopReason === "cancelled"
          ? "canceled"
          : "failed";
    const timestamp = this.now();
    const compacted = status === "completed" && /^\/compact(?:\s|$)/u.test(active.promptText);
    // Run-scoped hosts can retire as soon as complete is emitted. Start the
    // optional observation while the completed session is still attached.
    let reportedContext = null;
    const pendingContext =
      !active.timedOut &&
      status === "completed" &&
      (compacted || !active.contextUsage?.contextWindow)
        ? this._readSessionContext(active.sessionId).then((value) => (reportedContext = value))
        : null;
    let usage = [];
    try {
      usage = await (this.options.readUsage || readGrokUsage)({
        binaryPath: this.binaryPath,
        env: this.usageEnv,
        cwd: active.cwd,
        sessionId: active.sessionId,
        sinceMs: active.createdAt,
        untilMs: timestamp,
      });
    } catch {
      /* Unavailable metering must not change the outcome of the work. */
    }
    if (this.activeTurns.get(active.sessionId) !== active) return;
    const assistantMessages = active.messageOrder.map((id) => ({
      id,
      text: active.messages.get(id) || "",
    }));
    if (status === "completed" && active.generatedImages?.length > 0) {
      const combinedReply = assistantMessages.map((item) => item.text).join("\n");
      const alreadyDelivered =
        combinedReply.includes("/managed-files/") || imageReferences(combinedReply).length > 0;
      if (!alreadyDelivered) {
        for (const [index, imagePath] of active.generatedImages.entries()) {
          if (assistantMessages.length >= MAX_TURN_MESSAGES) break;
          assistantMessages.push({
            id: `grok-image-${active.turnId}-${index + 1}`,
            text: `![Generated image](${pathToFileURL(imagePath).href})`,
          });
        }
      }
    }
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      // A response to this exact prompt proves its terminal state even after
      // the caller timed out. Keep its receipt so future operations can proceed.
      turn.acceptance = "accepted";
      turn.status = status;
      turn.errorCode = status === "failed" ? active.failureCode || "GROK_BUILD_TURN_FAILED" : null;
      turn.assistantMessages = assistantMessages;
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    this._clearLive(active.turnId);
    clearTimeout(active.timer);
    this.activeTurns.delete(active.sessionId);
    // The caller already received the timeout; never replay or complete it twice.
    if (active.timedOut) return;
    const common = {
      known: true,
      method: "session/update",
      sessionId: active.sessionId,
      turnId: active.turnId,
    };
    for (const record of usage) this._publish({ ...common, ...record, type: "usage" });
    for (const message of assistantMessages) {
      if (message.text.length > 0) {
        this._publish({
          ...common,
          type: "text",
          itemId: message.id,
          text: message.text,
          phase: "final_answer",
        });
      }
    }
    const refreshContext =
      pendingContext !== null && (compacted || !active.contextUsage?.contextWindow);
    const measured = refreshContext
      ? (reportedContext ??
        readGrokSessionContext({
          home: this.usageEnv.GROK_HOME,
          cwd: active.cwd,
          sessionId: active.sessionId,
          model: active.model,
          sinceMs: active.createdAt,
          untilMs: this.now(),
        }))
      : null;
    if (compacted) {
      this._publish({
        ...common,
        type: "context_compacted",
        contextUsage: unknownRuntimeContextUsage(active.sessionId, {
          observedAt: measured?.observedAt ?? this.now(),
        }),
      });
    }
    if (measured || (refreshContext && !compacted && !active.contextUsage)) {
      this._publish({
        ...common,
        type: "context_usage",
        contextUsage:
          measured || unknownRuntimeContextUsage(active.sessionId, { observedAt: this.now() }),
      });
    }
    this._publish({
      ...common,
      method: "session/prompt",
      type: "complete",
      status,
      ...(status === "failed"
        ? {
            errorCode: active.failureCode || "GROK_BUILD_TURN_FAILED",
            ...(active.failure ? { failure: active.failure } : {}),
          }
        : {}),
    });
    active.terminal.resolve({ status });
    // The contextual read is optional. A slow or unsupported extension must
    // leave the reply and its terminal receipt available immediately.
    if (refreshContext && !measured)
      void this._refreshTurnContext(active, pendingContext).catch(() => {});
  }

  _failPrompt(active, error) {
    if (this.activeTurns.get(active.sessionId) !== active) return;
    // Grok can return a provider failure on the exact session/prompt RPC
    // without emitting its extended turn_completed notification over ACP.
    // Project only a bounded, redacted diagnostic from that private RPC detail.
    const remoteRejected = error?.code === "GROK_ACP_REMOTE_ERROR";
    const failure =
      typeof error?.rpcDetail === "string"
        ? runtimeFailureDetail(error.rpcDetail, this.registeredSecrets)
        : active.failure;
    const providerCode = remoteRejected
      ? active.failureCode ||
        (String(error.rpcDetail).includes("SECRET_MODEL_PROJECTION_UNAVAILABLE")
          ? "SECRET_MODEL_PROJECTION_UNAVAILABLE"
          : classifyProviderLimit(error.rpcDetail))
      : null;
    if (providerCode) {
      const original = error;
      error = hostError(providerCode, "Grok Build provider rejected the prompt");
      error.dispatchState = original.dispatchState || active.dispatchState;
      Object.defineProperty(error, "cause", { value: original });
    }
    if (!error?.dispatchState) {
      const original = error;
      error = hostError(original?.code || "GROK_BUILD_TURN_FAILED", "Grok Build prompt failed");
      error.dispatchState = active.dispatchState;
      if (original) Object.defineProperty(error, "cause", { value: original });
    }
    clearTimeout(active.timer);
    active.timer = null;
    const explicit =
      active.dispatchState === "not_sent" || error?.code === "AUTH_REQUIRED" || remoteRejected;
    if (failure) error.failure = failure;
    if (active.timedOut && !explicit) {
      this.activeTurns.delete(active.sessionId);
      active.terminal.reject(error);
      return;
    }
    if (!active.accepted && !explicit) {
      this._markAcceptanceUnknown(active, error);
      return;
    }
    const timestamp = this.now();
    if (!active.accepted) {
      this.ledger.update((data) => {
        const session = sessionById(data, active.sessionId);
        const turn = turnById(session, active.turnId);
        turn.acceptance = "failed";
        turn.status = "failed";
        turn.errorCode = error?.code || "GROK_ACP_REMOTE_ERROR";
        turn.updatedAt = Math.max(turn.updatedAt, timestamp);
        session.updatedAt = Math.max(session.updatedAt, timestamp);
      });
      this._clearLive(active.turnId);
      active.acceptance.reject(error);
      this.activeTurns.delete(active.sessionId);
      active.terminal.reject(error);
      return;
    }
    const status = error?.code === "AUTH_REQUIRED" || remoteRejected ? "failed" : "interrupted";
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      turn.status = status;
      turn.errorCode = error?.code || "GROK_BUILD_TURN_FAILED";
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    // The Host gave up on an accepted prompt (timeout or transport failure);
    // stop it natively so it cannot keep working behind the next turn.
    if (status === "interrupted") {
      try {
        this.rpc?.notify("session/cancel", { sessionId: active.sessionId })?.catch?.(() => {});
      } catch {}
    }
    this.activeTurns.delete(active.sessionId);
    active.terminal.reject(error);
    this._publish({
      known: true,
      method: "session/prompt",
      type: "complete",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status,
      errorCode: error?.code || "GROK_BUILD_TURN_FAILED",
      ...(failure ? { failure } : {}),
    });
  }

  async _fatal(error) {
    if (this.state === "failed" || this.state === "stopped") return;
    this.fatalError = error?.code
      ? error
      : hostError("GROK_BUILD_RUNTIME_FAILED", "Grok Build runtime failed");
    this.state = "failed";
    for (const active of [...this.activeTurns.values()]) {
      try {
        this._failPrompt(active, this.fatalError);
      } catch {
        active.terminal.reject(this.fatalError);
      }
    }
    try {
      await this._stopProcess(true);
    } catch {
      this.cleanupIncomplete = true;
    }
    this.rejectTerminated(this.fatalError);
  }

  stop() {
    if (this.stopping) return this.stopping;
    if (this.state === "stopped") return Promise.resolve();
    this.state = "stopping";
    this.stopping = this._stopProcess(false).then(
      () => {
        this.state = "stopped";
        this.resolveTerminated();
      },
      (error) => {
        this.state = "failed";
        this.rejectTerminated(error);
        throw error;
      },
    );
    return this.stopping;
  }

  async _stopProcess(fromFatal) {
    for (const route of this.modelSecretRoutes) route.close();
    this.modelSecretRoutes.length = 0;
    this.modelSecretScope = null;
    const termination = hostError("RUNTIME_HOST_TERMINATED", "Grok Build host stopped");
    for (const active of [...this.activeTurns.values()]) {
      clearTimeout(active.timer);
      if (!active.timedOut) this._failPrompt(active, termination);
    }
    this.activeTurns.clear();
    try {
      await this.rpc?.terminate();
    } catch {}
    const child = this.child;
    if (!child) {
      await this.modelOnlyHome?.dispose();
      this.modelOnlyHome = null;
      return;
    }
    let exists = !this.childClosed;
    if (!exists) {
      try {
        exists = this.processGroupExists(child.pid);
      } catch {
        exists = true;
      }
    }
    if (exists) {
      try {
        this.killProcessGroup(child.pid, "SIGTERM");
      } catch {}
      if (this.childClosed) await delay(this.shutdownGraceMs);
      else await Promise.race([this.childClose, delay(this.shutdownGraceMs)]);
    }
    try {
      exists = this.processGroupExists(child.pid);
    } catch {
      exists = true;
    }
    if (exists) {
      try {
        this.killProcessGroup(child.pid, "SIGKILL");
      } catch {}
      await delay(this.killGraceMs);
    }
    try {
      exists = this.processGroupExists(child.pid);
    } catch {
      exists = true;
    }
    if (exists) {
      this.cleanupIncomplete = true;
      const cleanup = hostError(
        "GROK_BUILD_PROCESS_CLOSE_TIMEOUT",
        "Grok Build process cleanup is incomplete",
      );
      cleanup.cleanupIncomplete = true;
      if (!fromFatal) throw cleanup;
      return;
    }
    // Nothing this process received can run any more; unknown receipts remain
    // fences for their own operations only.
    this._releaseLiveTurns();
    await this.modelOnlyHome?.dispose();
    this.modelOnlyHome = null;
  }
}

module.exports = {
  GROK_COMPAT_DISABLE_ENV,
  buildGrokSpawnEnv: buildSpawnEnv,
  GrokBuildRuntimeHost,
  PARENT_ENV_ALLOWLIST,
  modelCatalogFromInitialize,
  validateMcpServer,
};
