const { runtimeFailureDetail } = require("./runtime-failure-detail");
const {
  openCodeProjectionFailure,
  projectionFailureDetail,
} = require("./model-projection-failure");

const { executionTimeoutMs, isExecutionTimeoutMs } = require("../execution-timeout");

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { ensurePrivateDirectoryTree, serviceError } = require("./security");
const { runtimeBinding } = require("./runtime-adapter");
const { validateResolvedEnvironment } = require("./runtime-account-resolver");
const { projectLedgerSession } = require("./runtime-ledger-content");
const { openRuntimeLedger, settledRuntimeSession } = require("./runtime-shared-ledger");
const { OpenCodeRuntimeLedger } = require("./opencode-runtime-ledger");
const { OpenCodeHttpClient } = require("./opencode-http-client");
const { openCodeThinkingOptions } = require("./opencode-model-only");
const {
  IMAGE_TYPES,
  nativeAttachmentParts,
  legacyAttachmentText,
} = require("./opencode-attachments");
const { validateRegisteredSecrets } = require("./codex-rpc-safety");
const { safeSnapshot } = require("./codex-event-snapshot");
const { MESSAGE_BYTES, LARGE_RESULT_BYTES, MEDIA_BYTES } = require("./runtime-capacity");
const { contextToolContent } = require("./context-tool-content");
const { classifyProviderFailure, classifyProviderLimit } = require("./runtime-provider-errors");
const { normalizeRuntimeCommands, parseRuntimeCommand } = require("./runtime-commands");
const { unknownRuntimeContextUsage } = require("./runtime-context-usage");
const { DEFAULT_MCP_TOOL_TIMEOUT_MS } = require("./interactive-timeouts");
const {
  OPENCODE_RUNTIME,
  normalizeOpenCodePermissionPolicy,
  normalizeOpenCodeWorkspace,
  openCodeWorkspaceShardId,
  parseOpenCodeVersion,
} = require("./opencode-runtime-paths");

const error = (code, message) => serviceError(code, message);
const sleep = (ms) =>
  new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
const safe = (value, max = 512, empty = false) =>
  typeof value === "string" &&
  (empty || value.length > 0) &&
  value.isWellFormed() &&
  !value.includes("\0") &&
  Buffer.byteLength(value, "utf8") <= max;
const sessionById = (ledger, id) => ledger.sessions.find((session) => session.id === id);
const turnById = (session, id) => session?.turns.find((turn) => turn.id === id);
const turnByOperation = (session, id) => session?.turns.find((turn) => turn.operationId === id);
const MAX_CONTROL_BYTES = 64 * 1024;
const MODEL_LIMIT = 2048;
const OPENCODE_COMMANDS = normalizeRuntimeCommands([
  {
    name: "compact",
    description: "Compact conversation history",
    source: "OpenCode runtime",
    execution: "runtime",
  },
]);
const unsupportedFilePart = (part) => part?.type === "file" && !IMAGE_TYPES.has(part.mime);
const copiedMessageContent = (message) =>
  JSON.stringify({
    role: message.info.role,
    error: message.info.error ?? null,
    parts: message.parts.map(({ id, sessionID, messageID, ...content }) => content),
  });
// Settings sign-in into model providers (OpenCode's own provider auth API).
const LOGIN_PROVIDER_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const LOGIN_PROMPT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;
const LOGIN_PROVIDER_LIMIT = 600;
const LOGIN_CALLBACK_TIMEOUT_MS = 60 * 60_000;

function loginProvider(value) {
  if (typeof value !== "string" || !LOGIN_PROVIDER_ID.test(value)) {
    throw error("RUNTIME_LOGIN_PARAMS_INVALID", "OpenCode provider id is invalid");
  }
  return value;
}

function loginPrompt(value) {
  if (
    !value ||
    !["text", "select"].includes(value.type) ||
    typeof value.key !== "string" ||
    !LOGIN_PROMPT_KEY.test(value.key) ||
    !safe(value.message, 512)
  )
    return null;
  const when =
    value.when &&
    typeof value.when.key === "string" &&
    LOGIN_PROMPT_KEY.test(value.when.key) &&
    ["eq", "neq"].includes(value.when.op) &&
    safe(value.when.value, 256, true)
      ? { key: value.when.key, op: value.when.op, value: value.when.value }
      : null;
  const options =
    value.type === "select" && Array.isArray(value.options)
      ? value.options
          .filter((option) => safe(option?.label, 256) && safe(option?.value, 256, true))
          .slice(0, 32)
          .map((option) => ({
            label: option.label,
            value: option.value,
            hint: safe(option.hint, 256) ? option.hint : null,
          }))
      : [];
  if (value.type === "select" && options.length === 0) return null;
  return {
    type: value.type,
    key: value.key,
    message: value.message,
    placeholder: safe(value.placeholder, 256) ? value.placeholder : null,
    options,
    when,
  };
}

// A provider without its own methods signs in with an API key. `index` stays
// the position OpenCode expects back.
function loginMethods(raw) {
  const methods = Array.isArray(raw) ? raw : [{ type: "api", label: "API Key" }];
  return methods.slice(0, 8).flatMap((method, index) =>
    !method || !["oauth", "api"].includes(method.type) || !safe(method.label, 256)
      ? []
      : [
          {
            index,
            type: method.type,
            label: method.label,
            prompts: Array.isArray(method.prompts)
              ? method.prompts.slice(0, 8).map(loginPrompt).filter(Boolean)
              : [],
          },
        ],
  );
}
const OUTCOME_UNKNOWN = "RUNTIME_TURN_OUTCOME_UNKNOWN";
const OUTPUT_LIMIT = "OPENCODE_HTTP_RESPONSE_TOO_LARGE";
// OpenCode honors provider retry-after for up to days; a retry this far away
// is a limit, not a hiccup, so the turn is stopped instead of held.
const LONG_RETRY_MS = 2 * 60_000;
const EVENT_SETTLE_MS = 500;
const POLL_RETRY_DELAYS_MS = [200, 600];
const POLL_ERRORS = new Set(["RUNTIME_CONNECTION_LOST", "OPENCODE_POLL_TIMEOUT"]);
const STOP_CODES = new Set([
  "RUNTIME_RATE_LIMITED",
  "RUNTIME_QUOTA_EXHAUSTED",
  "RUNTIME_UPSTREAM_UNAVAILABLE",
  "OPENCODE_TURN_TIMEOUT",
  OUTPUT_LIMIT,
  ...POLL_ERRORS,
]);
// Only the private server that accepted a turn can still execute it. The shared
// workspace ledger is reopened only after every host of the previous generation
// stopped, so this liveness is kept per ledger instance and never persisted.
const LIVE_TURNS = new WeakMap();

function completedAssistant(message) {
  return (
    Number.isSafeInteger(message?.info?.time?.completed) &&
    (message.info.error || message.info.finish !== "tool-calls")
  );
}

function assistantOutput(messages) {
  const texts = [];
  let oversized = false;
  for (const message of messages) {
    for (const part of message.parts) {
      if (!["text", "reasoning"].includes(part?.type) || typeof part.text !== "string") continue;
      // The native session keeps the original. Settle the operation with an
      // explicit error rather than poisoning all future ledger writes.
      if (Buffer.byteLength(part.text) > MESSAGE_BYTES) oversized = true;
      else if (part.type === "text")
        texts.push({ id: part.id || message.info.id, text: part.text });
    }
  }
  return { texts, oversized };
}

function missingAssistantResult(message) {
  const { error, finish } = message.info;
  if (error) return false;
  if (finish === "error") return true;
  if (finish && finish !== "unknown") return false;
  return !message.parts.some(
    (part) =>
      part?.type === "tool" ||
      part?.type === "file" ||
      (part?.type === "text" && typeof part.text === "string" && part.text.trim()),
  );
}

function unresolvedTurn(turn) {
  return (
    turn.status === "inProgress" ||
    turn.acceptance === "unknown" ||
    turn.errorCode === OUTCOME_UNKNOWN
  );
}

function fingerprint(input) {
  return crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        prompt: input.prompt,
        context: input.context ?? null,
        model: input.model ?? null,
        ...require("./native-instruction-delivery").turnInstructionFingerprint(input),
        ...(input.thinkingLevel != null ? { thinkingLevel: input.thinkingLevel } : {}),
        cwd: input.cwd ?? null,
        permissionPolicy: input.permissionPolicy ?? null,
        permissionMode: input.permissionMode ?? null,
        attachments:
          input.attachments?.map((item) => ({
            id: item.id,
            name: item.name,
            mimeType: item.mimeType,
            size: item.size,
          })) ?? [],
      }),
    )
    .digest("hex");
}

function modelRef(value) {
  if (value === null || value === undefined) return null;
  if (!safe(value, 512) || !value.includes("/"))
    throw error("RUNTIME_MODEL_UNAVAILABLE", "OpenCode model must be provider/model");
  const slash = value.indexOf("/");
  const providerID = value.slice(0, slash),
    id = value.slice(slash + 1);
  if (!safe(providerID, 128) || !safe(id, 384))
    throw error("RUNTIME_MODEL_UNAVAILABLE", "OpenCode model reference is invalid");
  return { providerID, id };
}

function usageFromTokens(tokens) {
  if (!tokens || typeof tokens !== "object") return null;
  const number = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
  const inputTokens = number(tokens.input),
    outputTokens = number(tokens.output);
  const reasoningOutputTokens = number(tokens.reasoning);
  const cachedInputTokens = number(tokens.cache?.read);
  const cacheWriteInputTokens = number(tokens.cache?.write);
  return {
    inputTokens,
    outputTokens,
    reasoningOutputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    totalTokens:
      Number.isSafeInteger(tokens.total) && tokens.total >= 0
        ? tokens.total
        : inputTokens + outputTokens + reasoningOutputTokens,
  };
}

function openCodeRateLimited(value) {
  if (
    value &&
    typeof value === "object" &&
    (value.statusCode === 429 || value.data?.statusCode === 429)
  )
    return true;
  const message = typeof value === "string" ? value : (value?.data?.message ?? value?.message);
  return (
    typeof message === "string" &&
    message.length <= 4096 &&
    /\brate[\s_-]*limit(?:ed)?\b|\btoo many requests\b/iu.test(message)
  );
}

function openCodeFailureCode(nativeError) {
  if (
    [nativeError?.data?.message, nativeError?.message].some(
      (value) => value === "SECRET_MODEL_PROJECTION_UNAVAILABLE",
    ) ||
    openCodeProjectionFailure(nativeError)
  )
    return "SECRET_MODEL_PROJECTION_UNAVAILABLE";
  if (
    classifyProviderLimit(
      nativeError?.data?.responseBody,
      nativeError?.data?.message,
      nativeError?.message,
    ) === "RUNTIME_QUOTA_EXHAUSTED"
  )
    return "RUNTIME_QUOTA_EXHAUSTED";
  if (openCodeRateLimited(nativeError)) return "RUNTIME_RATE_LIMITED";
  const statusCode = nativeError?.data?.statusCode ?? nativeError?.statusCode;
  if (Number.isInteger(statusCode) && statusCode >= 500 && statusCode <= 599) {
    return "RUNTIME_UPSTREAM_UNAVAILABLE";
  }
  if (
    classifyProviderFailure(nativeError?.data?.message, nativeError?.message) ===
    "RUNTIME_ATTACHMENT_UNSUPPORTED"
  ) {
    return "RUNTIME_ATTACHMENT_UNSUPPORTED";
  }
  return "OPENCODE_TURN_FAILED";
}

function recordTurnError(turn, code, nativeError) {
  turn.errorCode = code;
  // History can settle before the live event or after a restart. Only
  // preserve the bounded local reason and count, never a native error body.
  const local =
    code === "SECRET_MODEL_PROJECTION_UNAVAILABLE" && openCodeProjectionFailure(nativeError);
  if (local) turn.projectionFailure = local;
  else delete turn.projectionFailure;
}

function openCodeFailureDetail(error, secrets, code) {
  if (code === "SECRET_MODEL_PROJECTION_UNAVAILABLE") {
    // The plugin's 400 only stops the SDK from replaying the turn.
    return projectionFailureDetail(openCodeProjectionFailure(error), secrets);
  }
  const statusCode = error?.data?.statusCode ?? error?.statusCode;
  return (
    runtimeFailureDetail({ message: error?.data?.responseBody, statusCode }, secrets) ||
    runtimeFailureDetail({ message: error?.data?.message ?? error?.message, statusCode }, secrets)
  );
}

function openCodeRetryLimit(status, now, deadline) {
  // OpenCode rewrites free-tier/Go limits to messages without "rate limit" and
  // marks them with action.reason; waiting for those resets cannot help the turn.
  const code = ["free_tier_limit", "account_rate_limit"].includes(status?.action?.reason)
    ? "RUNTIME_QUOTA_EXHAUSTED"
    : classifyProviderLimit(status?.message);
  const next = Number.isSafeInteger(status?.next) ? status.next : null;
  return {
    code,
    giveUp:
      code === "RUNTIME_QUOTA_EXHAUSTED" ||
      (next !== null && (next - now > LONG_RETRY_MS || next >= deadline)),
  };
}

function openCodeRetryDetail(status, secrets) {
  // The V1 retry event uses an upsell as its message when the free tier
  // returns FreeUsageLimitError. Keep the reason without the promotion.
  return runtimeFailureDetail(
    status.action?.reason === "free_tier_limit"
      ? { message: "Free usage limit reached", upstreamCode: "FreeUsageLimitError" }
      : status.message,
    secrets,
  );
}

function aborted(nativeError) {
  return nativeError?.name === "MessageAbortedError";
}

function projectedSession(session, includeTurns = false) {
  return {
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
            ...(turn.errorCode === "SECRET_MODEL_PROJECTION_UNAVAILABLE" && turn.projectionFailure
              ? { error: projectionFailureDetail(turn.projectionFailure) }
              : {}),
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
  };
}

function nativePermissionRules(policy, workspaceExecutionVersion = null) {
  if (workspaceExecutionVersion === 1)
    return [
      { permission: "*", pattern: "*", action: "deny" },
      { permission: "shoggoth_*", pattern: "*", action: "ask" },
    ];
  const rules = [
    { permission: "*", pattern: "*", action: policy.approvalPolicy === "never" ? "deny" : "ask" },
  ];
  if (policy.sandbox === "read-only")
    rules.push(
      { permission: "edit", pattern: "*", action: "deny" },
      { permission: "bash", pattern: "*", action: "deny" },
    );
  if (policy.sandbox !== "danger-full-access")
    rules.push({ permission: "external_directory", pattern: "*", action: "deny" });
  return rules;
}

function commandEnvironment(
  parentEnv,
  runtimeEnvironment,
  privateConfig,
  password,
  policy,
  gate,
  workspaceExecutionVersion = null,
) {
  const env = Object.create(null);
  for (const key of [
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "PATH",
    "TMPDIR",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_USE_ENV_PROXY",
  ]) {
    const value = parentEnv[key];
    if (safe(value, 64 * 1024, true)) env[key] = value;
  }
  env.PATH = [
    ...new Set([
      "/opt/homebrew/bin",
      "/usr/local/bin",
      "/usr/bin",
      "/bin",
      ...String(env.PATH || "")
        .split(path.delimiter)
        .filter(path.isAbsolute),
    ]),
  ].join(path.delimiter);
  env.HOME = runtimeEnvironment.spawnEnv.HOME;
  env.XDG_DATA_HOME = runtimeEnvironment.spawnEnv.XDG_DATA_HOME;
  env.XDG_CONFIG_HOME = path.join(privateConfig, "config");
  env.XDG_CACHE_HOME = path.join(privateConfig, "cache");
  env.XDG_STATE_HOME = path.join(privateConfig, "state");
  env.OPENCODE_SERVER_PASSWORD = password;
  env.OPENCODE_DISABLE_AUTOUPDATE = "1";
  // HOME is the user's real home, so OpenCode would otherwise load the user's
  // Claude Code ~/.claude/CLAUDE.md as global Agent instructions. Grok's Claude
  // rules compatibility is disabled for the same reason.
  env.OPENCODE_DISABLE_CLAUDE_CODE_PROMPT = "1";
  if (workspaceExecutionVersion === 1) {
    env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
    env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1";
    env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS = "1";
    env.OPENCODE_DISABLE_LSP_DOWNLOAD = "1";
  }
  const permission = {
    "*":
      workspaceExecutionVersion === 1 ? "deny" : policy.approvalPolicy === "never" ? "deny" : "ask",
  };
  if (policy.sandbox === "read-only") {
    permission.edit = "deny";
    permission.bash = "deny";
  }
  if (policy.sandbox !== "danger-full-access") permission.external_directory = "deny";
  if (workspaceExecutionVersion === 1) permission["shoggoth_*"] = "ask";
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
    autoupdate: false,
    permission,
    ...(gate
      ? {
          mcp: {
            shoggoth: {
              type: "local",
              timeout: DEFAULT_MCP_TOOL_TIMEOUT_MS,
              command: [gate.command, ...gate.args],
              environment: Object.fromEntries(gate.env.map((entry) => [entry.name, entry.value])),
            },
          },
        }
      : {}),
  });
  // Local projection and MCP requests must not pass through the user's proxy.
  const bypass = new Set(
    [env.NO_PROXY, env.no_proxy].filter(Boolean).flatMap((value) =>
      value
        .split(",")
        .map((host) => host.trim())
        .filter(Boolean),
    ),
  );
  for (const host of ["localhost", "127.0.0.1", "::1"]) bypass.add(host);
  env.NO_PROXY = env.no_proxy = [...bypass].join(",");
  return env;
}

// OpenCode names MCP tools `<server>_<tool>`. Only when Shoggoth's injected
// server is the one server whose name starts with "shoggoth" can no other MCP
// server produce a `shoggoth_` tool name.
function answersShoggothToolPrompts(configuration) {
  const servers =
    configuration?.mcp && typeof configuration.mcp === "object"
      ? Object.keys(configuration.mcp)
      : [];
  return (
    servers.includes("shoggoth") &&
    servers.every((name) => name === "shoggoth" || !/^shoggoth/iu.test(name))
  );
}

const MODEL_CONNECTION_KEYS = Object.freeze([
  "provider",
  "model",
  "small_model",
  "enabled_providers",
  "disabled_providers",
]);
const PROVIDER_DISCOVERY_TIMEOUT_MS = 3_000;
const PROVIDER_DISCOVERY_MAX_BYTES = 4 * 1024 * 1024;
const PROVIDER_DISCOVERY_MAX_PROVIDERS = 16;
const PUBLIC_MODEL_CACHE_MAX_BYTES = LARGE_RESULT_BYTES;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function parseOpenCodeConfig(content) {
  // OpenCode accepts JSON with comments and trailing commas. Preserve string
  // bytes (URLs, escaped quotes and credential placeholders included) while
  // removing only JSONC syntax.
  const text = content.toString("utf8").replace(/^\uFEFF/u, "");
  let json = "",
    quoted = false,
    escaped = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index],
      next = text[index + 1];
    if (quoted) {
      json += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') {
      quoted = true;
      json += char;
    } else if (char === "/" && next === "/") {
      index += 2;
      while (index < text.length && !/[\r\n]/u.test(text[index])) index++;
      json += "\n";
    } else if (char === "/" && next === "*") {
      const end = text.indexOf("*/", index + 2);
      if (end < 0)
        throw error(
          "OPENCODE_NATIVE_CONFIG_INVALID",
          "Native OpenCode config has an unterminated comment",
        );
      index = end + 1;
      json += " ";
    } else json += char;
  }
  let prepared = "";
  quoted = false;
  escaped = false;
  for (let index = 0; index < json.length; index++) {
    const char = json[index];
    if (!quoted && char === "," && /^[\s]*[}\]]/u.test(json.slice(index + 1))) continue;
    prepared += char;
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
  }
  let parsed;
  try {
    parsed = JSON.parse(prepared);
  } catch {
    throw error("OPENCODE_NATIVE_CONFIG_INVALID", "Native OpenCode config is malformed");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    throw error("OPENCODE_NATIVE_CONFIG_INVALID", "Native OpenCode config must be an object");
  return parsed;
}

function modelConnectionConfig(content) {
  // Native MCP, hooks/plugins, shell commands and file-based instructions are
  // not part of the model connection and must not execute before the tool guard exists.
  const parsed = parseOpenCodeConfig(content);
  return (
    JSON.stringify(
      Object.fromEntries(
        MODEL_CONNECTION_KEYS.filter((key) => Object.hasOwn(parsed, key)).map((key) => [
          key,
          parsed[key],
        ]),
      ),
    ) + "\n"
  );
}

function readSafeOwnedFile(fileSystem, original, maxBytes = 1024 * 1024) {
  let file;
  try {
    file = fileSystem.openSync(
      original,
      fileSystem.constants.O_RDONLY | fileSystem.constants.O_NOFOLLOW,
    );
  } catch (cause) {
    if (cause?.code === "ENOENT") return null;
    throw error("OPENCODE_NATIVE_CONFIG_INVALID", "Native OpenCode config file is unsafe");
  }
  try {
    const stat = fileSystem.fstatSync(file);
    if (
      !stat.isFile() ||
      (typeof process.getuid === "function" && stat.uid !== process.getuid()) ||
      stat.size > maxBytes
    ) {
      throw error(
        "OPENCODE_NATIVE_CONFIG_INVALID",
        "Native OpenCode config file is unsafe or too large",
      );
    }
    return fileSystem.readFileSync(file);
  } finally {
    fileSystem.closeSync(file);
  }
}

function seedPublicModelCache(fileSystem, fromConfig, toConfig, trustedRoot) {
  const cacheRelativePath = path.join("cache", "opencode", "models.json");
  let catalog;
  try {
    catalog = readSafeOwnedFile(
      fileSystem,
      path.join(fromConfig, cacheRelativePath),
      PUBLIC_MODEL_CACHE_MAX_BYTES,
    );
  } catch {
    return;
  }
  if (!catalog?.length) return;
  const destination = path.join(toConfig, cacheRelativePath);
  ensurePrivateDirectoryTree(path.dirname(destination), trustedRoot);
  fileSystem.writeFileSync(destination, catalog, { flag: "wx", mode: 0o600 });
}

function readNativeAuthApiKey(fileSystem, dataHome, providerId) {
  if (!safe(dataHome, 4096) || !safe(providerId, 128)) return null;
  try {
    const raw = readSafeOwnedFile(fileSystem, path.join(dataHome, "opencode", "auth.json"));
    if (!raw) return null;
    const auth = JSON.parse(raw.toString("utf8"));
    const entry =
      auth && typeof auth === "object" && !Array.isArray(auth) && Object.hasOwn(auth, providerId)
        ? auth[providerId]
        : null;
    return entry?.type === "api" && safe(entry.key, 8192) ? entry.key : null;
  } catch {
    return null;
  }
}

function parseDiscoveredModelsPayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const models = Object.create(null);
  let count = 0;
  if (Array.isArray(payload.models)) {
    for (const item of payload.models) {
      if (count >= MODEL_LIMIT) break;
      const id = item?.id;
      if (!safe(id, 384) || FORBIDDEN_OBJECT_KEYS.has(id)) continue;
      if (item.entry && typeof item.entry === "object" && !Array.isArray(item.entry)) {
        models[id] = item.entry;
      } else {
        const name = safe(item?.name, 512) ? item.name : id;
        models[id] = { name };
      }
      count += 1;
    }
  } else if (Array.isArray(payload.data)) {
    for (const item of payload.data) {
      if (count >= MODEL_LIMIT) break;
      const id = item?.id;
      if (!safe(id, 384) || FORBIDDEN_OBJECT_KEYS.has(id)) continue;
      const name = safe(item?.name, 512) ? item.name : id;
      const context =
        Number.isSafeInteger(item?.context_length) && item.context_length > 0
          ? item.context_length
          : Number.isSafeInteger(item?.max_model_len) && item.max_model_len > 0
            ? item.max_model_len
            : null;
      models[id] = { name, ...(context ? { limit: { context } } : {}) };
      count += 1;
    }
  }
  return count > 0 ? models : null;
}

async function fetchBoundedJson(fetchImpl, targetUrl, headers, timeoutMs, maxBytes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  let response;
  try {
    response = await fetchImpl(targetUrl, {
      method: "GET",
      redirect: "error",
      signal: controller.signal,
      headers,
    });
    if (!response?.ok) return { ok: false, status: response?.status ?? 0, data: null };
    const reader = response.body?.getReader?.();
    let buffer;
    if (reader) {
      const chunks = [];
      let size = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) {
            controller.abort();
            return { ok: false, status: response.status, data: null };
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      buffer = Buffer.concat(chunks, size);
    } else {
      const text = await response.text();
      if (Buffer.byteLength(text, "utf8") > maxBytes)
        return { ok: false, status: response.status, data: null };
      buffer = Buffer.from(text, "utf8");
    }
    return { ok: true, status: response.status, data: JSON.parse(buffer.toString("utf8")) };
  } catch {
    return { ok: false, status: 0, data: null };
  } finally {
    clearTimeout(timer);
    try {
      await response?.body?.cancel?.();
    } catch {}
  }
}

// Custom OpenAI-compatible providers in opencode.json(c) may leave `models`
// empty because a native OpenCode plugin populates them via a config hook.
// Shoggoth keeps `--pure` / plugin isolation intact and queries those
// configured baseURLs directly so their models appear without running plugins.
async function discoverOpenCodeProviderModels(
  fileSystem,
  sourceHome,
  dataHome = null,
  options = {},
) {
  const discovered = new Map();
  if (!safe(sourceHome, 4096)) return discovered;
  const source = path.join(sourceHome, "opencode");
  let sourceStat;
  try {
    sourceStat = fileSystem.lstatSync(source);
  } catch {
    return discovered;
  }
  if (
    !sourceStat.isDirectory() ||
    sourceStat.isSymbolicLink() ||
    (typeof process.getuid === "function" && sourceStat.uid !== process.getuid())
  )
    return discovered;
  let disabledProviders = null,
    enabledProviders = null;
  const providers = new Map();
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    let parsed;
    try {
      const content = readSafeOwnedFile(fileSystem, path.join(source, name));
      if (!content) continue;
      parsed = parseOpenCodeConfig(content);
    } catch {
      continue;
    }
    if (Array.isArray(parsed.disabled_providers)) disabledProviders = parsed.disabled_providers;
    if (Array.isArray(parsed.enabled_providers)) enabledProviders = parsed.enabled_providers;
    if (parsed.provider && typeof parsed.provider === "object" && !Array.isArray(parsed.provider)) {
      for (const [id, entry] of Object.entries(parsed.provider)) {
        if (!safe(id, 128) || FORBIDDEN_OBJECT_KEYS.has(id)) continue;
        const previous = providers.get(id);
        providers.set(
          id,
          previous && entry && typeof entry === "object" && !Array.isArray(entry)
            ? {
                ...previous,
                ...entry,
                options: { ...(previous.options || {}), ...(entry.options || {}) },
                models: entry.models !== undefined ? entry.models : previous.models,
              }
            : entry,
        );
      }
    }
  }
  const candidates = [];
  for (const [id, entry] of providers) {
    if (candidates.length >= PROVIDER_DISCOVERY_MAX_PROVIDERS) break;
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (Array.isArray(disabledProviders) && disabledProviders.includes(id)) continue;
    if (Array.isArray(enabledProviders) && !enabledProviders.includes(id)) continue;
    if (
      entry.models &&
      typeof entry.models === "object" &&
      !Array.isArray(entry.models) &&
      Object.keys(entry.models).length > 0
    )
      continue;
    if (entry.npm !== undefined && entry.npm !== "@ai-sdk/openai-compatible") continue;
    const rawBaseUrl = entry.options?.baseURL;
    if (!safe(rawBaseUrl, 2048)) continue;
    let parsedUrl;
    try {
      parsedUrl = new URL(rawBaseUrl);
    } catch {
      continue;
    }
    if (!["http:", "https:"].includes(parsedUrl.protocol)) continue;
    const rawKey = entry.options?.apiKey;
    const inlineKey =
      safe(rawKey, 8192) && !/^\{(?:env|file):/u.test(rawKey.trim()) ? rawKey : null;
    const apiKey = inlineKey ?? readNativeAuthApiKey(fileSystem, dataHome, id);
    candidates.push({ id, baseUrl: rawBaseUrl.replace(/\/+$/u, ""), apiKey });
  }
  if (!candidates.length) return discovered;
  const fetchImpl = options.fetch || globalThis.fetch;
  if (typeof fetchImpl !== "function") return discovered;
  const timeoutMs = options.timeoutMs ?? PROVIDER_DISCOVERY_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? PROVIDER_DISCOVERY_MAX_BYTES;
  await Promise.all(
    candidates.map(async ({ id, baseUrl, apiKey }) => {
      const headers = {
        Accept: "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      };
      const first = await fetchBoundedJson(
        fetchImpl,
        `${baseUrl}/models?format=opencode`,
        headers,
        timeoutMs,
        maxBytes,
      );
      let models = first.ok ? parseDiscoveredModelsPayload(first.data) : null;
      if (!models && [400, 404, 422].includes(first.status)) {
        const fallback = await fetchBoundedJson(
          fetchImpl,
          `${baseUrl}/models`,
          headers,
          timeoutMs,
          maxBytes,
        );
        models = fallback.ok ? parseDiscoveredModelsPayload(fallback.data) : null;
      }
      if (models) discovered.set(id, models);
    }),
  );
  return discovered;
}

function injectDiscoveredProviderModels(parsed, discoveredProviderModels) {
  if (
    !discoveredProviderModels ||
    discoveredProviderModels.size === 0 ||
    !parsed?.provider ||
    typeof parsed.provider !== "object" ||
    Array.isArray(parsed.provider)
  ) {
    return false;
  }
  let changed = false;
  for (const [providerId, models] of discoveredProviderModels) {
    if (!Object.hasOwn(parsed.provider, providerId)) continue;
    const entry = parsed.provider[providerId];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    if (
      entry.models &&
      typeof entry.models === "object" &&
      !Array.isArray(entry.models) &&
      Object.keys(entry.models).length > 0
    )
      continue;
    parsed.provider[providerId] = { ...entry, models };
    changed = true;
  }
  return changed;
}

function preparePrivateOpenCodeConfig(
  fileSystem,
  sourceHome,
  privateConfig,
  trustedRoot,
  workspaceExecutionVersion = null,
  discoveredProviderModels = null,
) {
  const destination = path.join(privateConfig, "config", "opencode");
  ensurePrivateDirectoryTree(destination, trustedRoot);
  const source = path.join(sourceHome, "opencode");
  let sourceStat;
  try {
    sourceStat = fileSystem.lstatSync(source);
  } catch (cause) {
    if (cause?.code !== "ENOENT")
      throw error("OPENCODE_NATIVE_CONFIG_INVALID", "Native OpenCode config is unavailable");
  }
  if (
    sourceStat &&
    (!sourceStat.isDirectory() ||
      sourceStat.isSymbolicLink() ||
      (typeof process.getuid === "function" && sourceStat.uid !== process.getuid()))
  ) {
    throw error("OPENCODE_NATIVE_CONFIG_INVALID", "Native OpenCode config directory is unsafe");
  }
  for (const name of ["opencode.json", "opencode.jsonc"]) {
    const target = path.join(destination, name);
    const original = path.join(source, name);
    let content = readSafeOwnedFile(fileSystem, original);
    if (content === null) {
      try {
        fileSystem.unlinkSync(target);
      } catch (cause) {
        if (cause?.code !== "ENOENT")
          throw error(
            "OPENCODE_PRIVATE_CONFIG_INVALID",
            "Private OpenCode config cannot be updated",
          );
      }
      continue;
    }
    const hasDiscovered =
      discoveredProviderModels instanceof Map && discoveredProviderModels.size > 0;
    if (workspaceExecutionVersion === 1) {
      const parsed = parseOpenCodeConfig(content);
      const filtered = Object.fromEntries(
        MODEL_CONNECTION_KEYS.filter((key) => Object.hasOwn(parsed, key)).map((key) => [
          key,
          parsed[key],
        ]),
      );
      if (hasDiscovered) injectDiscoveredProviderModels(filtered, discoveredProviderModels);
      content = JSON.stringify(filtered) + "\n";
    } else if (hasDiscovered) {
      const parsed = parseOpenCodeConfig(content);
      if (injectDiscoveredProviderModels(parsed, discoveredProviderModels)) {
        content = JSON.stringify(parsed) + "\n";
      }
    }
    const temporary = path.join(
      destination,
      `.${name}.${crypto.randomBytes(8).toString("hex")}.tmp`,
    );
    try {
      fileSystem.writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
      fileSystem.renameSync(temporary, target);
    } finally {
      try {
        fileSystem.unlinkSync(temporary);
      } catch (cause) {
        // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
        if (cause?.code !== "ENOENT") throw cause;
      }
    }
  }
}

class OpenCodeRuntimeHost {
  #largeHistorySessions = new Set();

  constructor(options = {}) {
    this.paths = options.paths;
    if (!this.paths?.stateDir || !this.paths?.trustedRoot)
      throw error("OPENCODE_HOST_OPTIONS_INVALID", "OpenCode paths are invalid");
    this.binding = runtimeBinding(options.runtimeBinding);
    if (this.binding.runtime !== OPENCODE_RUNTIME)
      throw error("RUNTIME_UNSUPPORTED", "OpenCode binding is invalid");
    this.runtimeProfileId = this.binding.runtimeProfileId;
    this.runtimeAccountId = this.binding.runtimeAccountId;
    this.runtimeEnvironment = validateResolvedEnvironment(options.runtimeEnvironment, this.binding);
    this.permissionPolicy = normalizeOpenCodePermissionPolicy(options.permissionPolicy);
    this.workspaceExecutionVersion = options.workspaceExecutionVersion === 1 ? 1 : null;
    this.controlInstance = options.controlInstance === true;
    this.modelOnlyInstance = options.modelOnlyInstance === true;
    this.modelCatalogFromConfig = options.modelCatalogFromConfig;
    this.storageOptimization = options.storageOptimization;
    this.modelInstructions = options.modelInstructions ?? "";
    if (!safe(this.modelInstructions, 1024 * 1024, true)) {
      throw error("OPENCODE_HOST_OPTIONS_INVALID", "OpenCode model instructions are invalid");
    }
    this.workspace = this.controlInstance ? null : normalizeOpenCodeWorkspace(options.workspace);
    this.mcpExecutionRunId = options.mcpExecutionRunId ?? null;
    this.mcpGateIssuer = options.mcpGateIssuer || null;
    this.secretGateway = options.secretGateway || null;
    this.modelSecretScopes = new Map();
    this.modelSecretRoute = null;
    this.modelProjectionPluginPath =
      options.modelProjectionPluginPath ||
      path.resolve(__dirname, "../../resources/opencode/shoggoth-secret-projection.mjs");
    this.ledgerSlot = options.ledgerSlot || { promise: null };
    this.parentEnv = options.parentEnv || process.env;
    this.fs = options.fs || fs;
    this.fetch = options.fetch || globalThis.fetch;
    this.spawnProcess = options.spawnProcess || spawn;
    this.now = options.now || Date.now;
    this.promptTimeoutMs = executionTimeoutMs(options.promptTimeoutMs);
    if (!isExecutionTimeoutMs(this.promptTimeoutMs))
      throw error("OPENCODE_OPTIONS_INVALID", "Prompt timeout is invalid");
    this.randomUUID = options.randomUUID || crypto.randomUUID;
    this.listeners = new Set();
    this.serverRequestHandlers = new Map();
    this.activeTurns = new Map();
    this.compactions = new Set();
    this.modelWorkers = new Set();
    this.sessionConfigs = new Map();
    this.state = "new";
    this.child = null;
    this.childClosed = false;
    this.client = null;
    this.ledger = null;
    this.reservationId = null;
    this.stopPromise = null;
    this.registeredSecrets = [];
    this.terminated = new Promise((resolve, reject) => {
      this.resolveTerminated = resolve;
      this.rejectTerminated = reject;
    });
    this.terminated.catch(() => {});
  }

  async initialize() {
    if (this.state === "ready") return this;
    if (this.state !== "new")
      throw error("OPENCODE_HOST_STATE_INVALID", "OpenCode host state is invalid");
    this.state = "initializing";
    try {
      // Version labels are diagnostic. The private protocol, loaded protection
      // plugin, readiness handshake and effective permissions are checked below.
      const versionText = await this.#controlVersion();
      this.cliVersion = parseOpenCodeVersion(versionText);
      if (this.state !== "initializing")
        throw error("MODEL_ONLY_CANCELED", "OpenCode initialization canceled");
      const shard = openCodeWorkspaceShardId({
        controlInstance: this.controlInstance,
        workspace: this.workspace,
      });
      if (!this.modelOnlyInstance)
        this.ledger = await openRuntimeLedger(this.ledgerSlot, () =>
          new OpenCodeRuntimeLedger({
            fs: this.fs,
            runtimeProfileId: this.runtimeProfileId,
            runtimeAccountId: this.runtimeAccountId,
            workspaceShardId: shard,
            stateRoot: path.join(this.paths.stateDir, "runtime-ledgers", "opencode"),
            trustedRoot: this.paths.trustedRoot,
          }).open(),
        );
      await this.#startServer(shard);
      if (this.state !== "initializing")
        throw error("MODEL_ONLY_CANCELED", "OpenCode initialization canceled");
      this.state = "ready";
      return this;
    } catch (cause) {
      await this.stop().catch(() => {});
      throw cause;
    }
  }

  beginAcquire() {
    this.#assertReady();
  }
  canRetireIdle() {
    return (
      this.state === "ready" &&
      this.activeTurns.size === 0 &&
      this.compactions.size === 0 &&
      this.modelWorkers.size === 0 &&
      this.childClosed === false
    );
  }
  subscribe(listener) {
    if (typeof listener !== "function")
      throw error("RUNTIME_EVENT_LISTENER_INVALID", "OpenCode listener is invalid");
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  registerServerRequestHandler(method, handler) {
    if (!safe(method, 128) || typeof handler !== "function")
      throw error("RUNTIME_SERVER_REQUEST_HANDLER_INVALID", "OpenCode handler is invalid");
    this.serverRequestHandlers.set(method, handler);
    return () => {
      if (this.serverRequestHandlers.get(method) === handler)
        this.serverRequestHandlers.delete(method);
    };
  }
  pauseManagedToolTimeout({ sessionId, turnId }) {
    const active = this.activeTurns.get(sessionId);
    if (!active || active.turnId !== turnId || active.done)
      throw error("RUNTIME_SESSION_BUSY", "OpenCode turn is not active");
    active.managedToolWaitDepth = (active.managedToolWaitDepth || 0) + 1;
    if (active.managedToolWaitDepth === 1) active.managedToolWaitStarted = this.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      active.managedToolWaitDepth--;
      if (active.managedToolWaitDepth === 0) {
        active.managedToolWaitMs =
          (active.managedToolWaitMs || 0) + Math.max(0, this.now() - active.managedToolWaitStarted);
        active.managedToolWaitStarted = null;
      }
    };
  }
  #publish(event) {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch {}
    }
  }
  #assertReady() {
    if (this.state !== "ready")
      throw error("RUNTIME_HOST_TERMINATED", "OpenCode host is unavailable");
  }
  #assertExecution() {
    this.#assertReady();
    if (this.controlInstance)
      throw error("RUNTIME_EXECUTION_INSTANCE_REQUIRED", "OpenCode execution host is required");
  }
  #cwd(value) {
    const cwd = normalizeOpenCodeWorkspace(value);
    if (cwd !== this.workspace)
      throw error("RUNTIME_SESSION_NOT_FOUND", "OpenCode workspace does not match");
    return cwd;
  }
  #assertInputPermissionPolicy(value) {
    const policy = normalizeOpenCodePermissionPolicy(value);
    if (
      policy.approvalPolicy !== this.permissionPolicy.approvalPolicy ||
      policy.sandbox !== this.permissionPolicy.sandbox
    ) {
      throw error("RUNTIME_PERMISSION_POLICY_CONFLICT", "OpenCode turn policy changed");
    }
  }
  #requireSession(id) {
    const session = sessionById(this.ledger.snapshot(), id);
    if (!session) throw error("RUNTIME_SESSION_NOT_FOUND", "OpenCode session was not found");
    return session;
  }
  #markLive(turnId) {
    let live = LIVE_TURNS.get(this.ledger);
    if (!live) {
      live = new Map();
      LIVE_TURNS.set(this.ledger, live);
    }
    live.set(turnId, this);
  }
  // An unresolved receipt stays the fence for its own operation forever, but
  // blocks other operations only while its accepting server may still run it.
  #mayStillRun(turn) {
    return LIVE_TURNS.get(this.ledger)?.has(turn.id) === true;
  }
  #markStopped(turnId) {
    const live = LIVE_TURNS.get(this.ledger);
    if (live?.get(turnId) === this) live.delete(turnId);
  }
  #releaseLiveTurns() {
    const live = LIVE_TURNS.get(this.ledger);
    for (const [turnId, owner] of live || []) if (owner === this) live.delete(turnId);
  }

  async readConfiguredProviderCatalog(signal) {
    this.#assertReady();
    if (!this.protocolFeatures?.configuredProviders) {
      return (await this.client.request("GET", "/provider", undefined, { signal })).data;
    }
    // V1 config.providers contains only active providers, including free ones.
    // The global provider.list additionally expands every disconnected model.
    const { data } = await this.client.request("GET", "/config/providers", undefined, { signal });
    if (
      !Array.isArray(data?.providers) ||
      data.providers.some((provider) => typeof provider?.id !== "string")
    ) {
      throw error(
        "RUNTIME_MODEL_CATALOG_INVALID",
        "OpenCode configured provider catalog is invalid",
      );
    }
    return {
      all: data.providers,
      connected: data.providers.map((provider) => provider.id),
      default: data.default,
    };
  }

  async authenticationState() {
    const provider = await this.readConfiguredProviderCatalog();
    if (
      !Array.isArray(provider?.connected) ||
      provider.connected.some((id) => typeof id !== "string")
    ) {
      throw error(
        "OPENCODE_PROTOCOL_UNSUPPORTED",
        "OpenCode provider status protocol is unavailable",
      );
    }
    const configured = provider.connected.length > 0;
    return { authenticated: configured, credentialPresent: configured };
  }

  async generateModelOnly(input) {
    this.#assertReady();
    return require("./opencode-model-only").generateOpenCodeModelOnly(this, input);
  }

  async modelsList(input = {}) {
    this.#assertReady();
    const [result, configuration] = await Promise.all([
      this.readConfiguredProviderCatalog(),
      this.client.request("GET", "/config").then((response) => response.data),
    ]);
    if (!Array.isArray(result?.all) || !Array.isArray(result.connected)) {
      throw error("RUNTIME_MODEL_CATALOG_INVALID", "OpenCode provider catalog is invalid");
    }
    const connected = new Set(result.connected);
    const models = [];
    for (const provider of result.all) {
      if (!safe(provider?.id, 128) || !connected.has(provider.id)) continue;
      for (const [id, model] of Object.entries(provider.models || {})) {
        if (!safe(id, 384) || models.length >= MODEL_LIMIT) continue;
        models.push({
          model: `${provider.id}/${id}`,
          displayName: model?.name || `${provider.id}/${id}`,
          description: provider.name || provider.id,
          isDefault: false,
          hidden: false,
          contextWindow: Number.isSafeInteger(model?.limit?.context) ? model.limit.context : null,
          capabilities: {
            thinkingOptions: openCodeThinkingOptions(model),
            thinkingDefault: null,
            fastTier: null,
          },
        });
      }
    }
    const configured = typeof configuration?.model === "string" ? configuration.model : null;
    const providerDefault = result.connected
      .map((provider) =>
        result.default?.[provider] ? `${provider}/${result.default[provider]}` : null,
      )
      .find(Boolean);
    const chosen =
      models.find((item) => item.model === configured) ||
      models.find((item) => item.model === providerDefault) ||
      models[0];
    if (chosen) {
      chosen.isDefault = true;
      models.splice(models.indexOf(chosen), 1);
      models.unshift(chosen);
    }
    const offset = input.cursor == null ? 0 : Number(input.cursor),
      limit = input.limit ?? 100;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== String(input.cursor ?? offset) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw error("RUNTIME_MODEL_CURSOR_INVALID", "OpenCode model cursor is invalid");
    return {
      data: models.slice(offset, offset + limit),
      nextCursor: offset + limit < models.length ? String(offset + limit) : null,
    };
  }

  // ---- Settings sign-in into model providers ----
  async providerLoginOptions() {
    this.#assertReady();
    const [catalog, methods] = await Promise.all([
      this.client.request("GET", "/provider").then((response) => response.data),
      this.client.request("GET", "/provider/auth").then((response) => response.data),
    ]);
    if (!Array.isArray(catalog?.all) || !Array.isArray(catalog.connected)) {
      throw error("RUNTIME_LOGIN_OPTIONS_INVALID", "OpenCode provider catalog is invalid");
    }
    const connected = new Set(catalog.connected);
    return {
      providers: catalog.all
        .filter(
          (provider) => typeof provider?.id === "string" && LOGIN_PROVIDER_ID.test(provider.id),
        )
        .slice(0, LOGIN_PROVIDER_LIMIT)
        .map((provider) => ({
          id: provider.id,
          name: safe(provider.name, 256) ? provider.name : provider.id,
          connected: connected.has(provider.id),
          methods: loginMethods(methods?.[provider.id]),
        })),
    };
  }

  async providerLoginAuthorize({ providerId, method, inputs }) {
    this.#assertReady();
    const result = (
      await this.client.request(
        "POST",
        `/provider/${encodeURIComponent(loginProvider(providerId))}/oauth/authorize`,
        { method, inputs },
      )
    ).data;
    if (!safe(result?.url, 4096) || !["auto", "code"].includes(result.method)) {
      throw error("RUNTIME_LOGIN_FAILED", "OpenCode returned an invalid authorization");
    }
    return {
      url: result.url,
      mode: result.method,
      instructions: safe(result.instructions, 2048, true) ? result.instructions : "",
    };
  }

  // "auto" waits here until the browser finishes; "code" sends the pasted code.
  async providerLoginCallback({ providerId, method, code, signal }) {
    this.#assertReady();
    const result = (
      await this.client.request(
        "POST",
        `/provider/${encodeURIComponent(loginProvider(providerId))}/oauth/callback`,
        code === undefined ? { method } : { method, code },
        { signal, timeoutMs: LOGIN_CALLBACK_TIMEOUT_MS },
      )
    ).data;
    return result === true;
  }

  async providerLoginApiKey({ providerId, key, metadata }) {
    this.#assertReady();
    const body = {
      type: "api",
      key,
      ...(metadata && Object.keys(metadata).length > 0 ? { metadata } : {}),
    };
    return (
      (
        await this.client.request(
          "PUT",
          `/auth/${encodeURIComponent(loginProvider(providerId))}`,
          body,
        )
      ).data === true
    );
  }

  #checkSecretScope(session, scope) {
    const previous =
      session && this.modelSecretScopes.get(session.attachmentSessionId ?? session.id);
    if (
      previous &&
      (previous.profileId !== scope?.profileId || previous.sessionId !== scope?.sessionId)
    ) {
      throw error("SECRET_MODEL_IDENTITY_UNAVAILABLE", "OpenCode session ownership changed");
    }
    if (scope && !this.modelSecretRoute?.ready())
      throw error("SECRET_MODEL_PROJECTION_UNAVAILABLE", "OpenCode model protection is not ready");
  }

  #configureSession(id, input) {
    // Check again after asynchronous probes. A retry during backoff must
    // never acquire another conversation's credentials or instructions.
    const session = this.#requireSession(id);
    const scope = input.modelSecretScope;
    this.#checkSecretScope(session, scope);
    if (scope)
      this.modelSecretScopes.set(session.attachmentSessionId ?? id, Object.freeze({ ...scope }));
    this.sessionConfigs.set(id, {
      model: input.model ?? null,
      developerInstructions: input.developerInstructions ?? "",
    });
  }

  async sessionStart(input) {
    this.#assertExecution();
    if (
      !input ||
      !safe(input.source, 256) ||
      !safe(input.developerInstructions ?? "", 1024 * 1024, true)
    ) {
      throw error("RUNTIME_SESSION_PARAMS_INVALID", "OpenCode session input is invalid");
    }
    this.#assertInputPermissionPolicy(input.permissionPolicy);
    this.#cwd(input.cwd);
    const model = modelRef(input.model);
    await this.assertModelAvailable(input.model);
    const existing = this.ledger
      .snapshot()
      .sessions.find((session) => session.source === input.source);
    this.#checkSecretScope(existing, input.modelSecretScope);
    if (existing) {
      await this.#ensureNativeSession(existing);
      this.#configureSession(existing.id, input);
      return { session: projectedSession(existing) };
    }
    const now = this.now();
    const response = await this.client.request("POST", "/session", {
      ...(model ? { model } : {}),
      permission: this.#sessionPermissionRules(),
    });
    const id = response.data?.id;
    if (
      !/^ses_[A-Za-z0-9_-]{8,128}$/u.test(id) ||
      response.data?.directory !== this.workspace ||
      JSON.stringify(response.data?.permission) !== JSON.stringify(this.#sessionPermissionRules())
    ) {
      throw error("OPENCODE_SESSION_IDENTITY_MISMATCH", "OpenCode created an invalid session");
    }
    const session = {
      id,
      source: input.source,
      cwd: this.workspace,
      title: null,
      archived: false,
      created: true,
      createdAt: now,
      updatedAt: now,
      turns: [],
    };
    this.ledger.update((data) => data.sessions.push(session));
    this.#configureSession(id, input);
    return { session: projectedSession(this.#requireSession(id)) };
  }

  #sessionPermissionRules() {
    return nativePermissionRules(this.permissionPolicy, this.workspaceExecutionVersion);
  }

  async assertModelAvailable(value, signal) {
    const reference = modelRef(value);
    if (!reference) return;
    const provider = await this.readConfiguredProviderCatalog(signal);
    const entry = Array.isArray(provider?.all)
      ? provider.all.find((item) => item?.id === reference.providerID)
      : null;
    if (
      !Array.isArray(provider?.connected) ||
      !provider.connected.includes(reference.providerID) ||
      !entry ||
      !Object.hasOwn(entry.models || {}, reference.id)
    ) {
      throw error(
        "RUNTIME_MODEL_UNAVAILABLE",
        "OpenCode model is not available from a connected provider",
      );
    }
    return entry.models[reference.id];
  }

  async #ensureNativeSession(session, observation) {
    const found = observation ?? (await this.client.request("GET", this.#sessionRoute(session.id)));
    const native = found.data;
    if (native?.id !== this.#nativeSessionId(session.id) || native.directory !== session.cwd) {
      throw error("OPENCODE_SESSION_IDENTITY_MISMATCH", "OpenCode session identity changed");
    }
    const desired = this.#sessionPermissionRules(),
      actual = JSON.stringify(native.permission);
    if (actual !== JSON.stringify(desired)) {
      const guarded = JSON.stringify(nativePermissionRules(this.permissionPolicy, 1));
      const known = ["read-only", "workspace-write", "danger-full-access"].flatMap((sandbox) =>
        ["never", "on-request"].map((approvalPolicy) =>
          JSON.stringify(nativePermissionRules({ sandbox, approvalPolicy })),
        ),
      );
      // A new Run may enter or leave managed workspace execution. Change only
      // our exact known rules on an idle session; an unknown native policy is
      // still an identity error, and no in-flight native operation is replayed.
      if (
        !((this.workspaceExecutionVersion === 1 && known.includes(actual)) || actual === guarded)
      ) {
        throw error(
          "OPENCODE_SESSION_IDENTITY_MISMATCH",
          "OpenCode effective session permissions changed",
        );
      }
      const status = (await this.client.request("GET", "/session/status")).data?.[native.id];
      if (status && status.type !== "idle")
        throw error("RUNTIME_SESSION_BUSY", "OpenCode session is active");
      const updated = (
        await this.client.request("PATCH", this.#sessionRoute(session.id), { permission: desired })
      ).data;
      if (
        updated?.id !== native.id ||
        updated.directory !== session.cwd ||
        JSON.stringify(updated.permission) !== JSON.stringify(desired)
      ) {
        throw error(
          "OPENCODE_SESSION_IDENTITY_MISMATCH",
          "OpenCode did not confirm the managed tool boundary",
        );
      }
      return updated;
    }
    return native;
  }

  #nativeSessionId(sessionId) {
    return this.#requireSession(sessionId).attachmentSessionId ?? sessionId;
  }

  #sessionRoute(sessionId, suffix = "") {
    return `/session/${encodeURIComponent(this.#nativeSessionId(sessionId))}${suffix}`;
  }

  async *#legacyFileParts(nativeId) {
    for await (const { data } of this.#messagePages(nativeId, { scan: true })) {
      for (const message of data) {
        if (message.info.role !== "user") continue;
        for (const part of message.parts) if (unsupportedFilePart(part)) yield { message, part };
      }
    }
  }

  async #hasLegacyFiles(nativeId) {
    for await (const _ of this.#legacyFileParts(nativeId)) return true;
    return false;
  }

  async #attachmentHistoryDigest(nativeId) {
    const digest = crypto.createHash("sha256");
    // Pages arrive newest first, with oldest-first rows inside each page.
    // Compare the same content in a stable order even when the fork uses
    // different page sizes. Exclude only native IDs regenerated by the fork.
    for await (const { data } of this.#messagePages(nativeId, { scan: true })) {
      for (let i = data.length - 1; i >= 0; i--)
        digest.update(copiedMessageContent(data[i])).update("\n");
    }
    return digest.digest("hex");
  }

  // Older Hosts sent ordinary files as native multimodal parts. OpenCode then
  // carries those parts into every later prompt, even after a failed turn. Only
  // a new, explicit operation may continue: fork the idle session, keep the
  // original history intact and normalize file references in the copy. No model
  // request, tool execution or retry is made while preparing that copy.
  async #prepareAttachmentContinuation(sessionId) {
    const session = this.#requireSession(sessionId);
    if (
      !session.turns.some(
        (turn) =>
          turn.status === "failed" &&
          ["OPENCODE_TURN_FAILED", "RUNTIME_ATTACHMENT_UNSUPPORTED"].includes(turn.errorCode),
      )
    )
      return;
    await this.#ensureNativeSession(session);
    const nativeId = this.#nativeSessionId(sessionId);
    const statuses = (await this.client.request("GET", "/session/status")).data;
    if (!statuses || typeof statuses !== "object" || Array.isArray(statuses)) {
      throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode session status is invalid");
    }
    if (statuses[nativeId] && statuses[nativeId].type !== "idle") {
      throw error("RUNTIME_SESSION_BUSY", "OpenCode attachment history is still active");
    }
    try {
      if (!(await this.#hasLegacyFiles(nativeId))) return;
      if (!session.attachmentSessionId) {
        const original = await this.#attachmentHistoryDigest(nativeId);
        const fork = (await this.client.request("POST", this.#sessionRoute(sessionId, "/fork"), {}))
          .data;
        if (
          !/^ses_[A-Za-z0-9_-]{8,128}$/u.test(fork?.id) ||
          fork.id === sessionId ||
          fork.directory !== session.cwd ||
          this.ledger
            .snapshot()
            .sessions.some((item) => item.id === fork.id || item.attachmentSessionId === fork.id)
        ) {
          throw error("OPENCODE_SESSION_IDENTITY_MISMATCH", "OpenCode attachment copy is invalid");
        }
        const permission = this.#sessionPermissionRules();
        const configured = (
          await this.client.request("PATCH", `/session/${fork.id}`, { permission })
        ).data;
        if (
          configured?.id !== fork.id ||
          configured.directory !== session.cwd ||
          JSON.stringify(configured.permission) !== JSON.stringify(permission)
        ) {
          throw error(
            "OPENCODE_SESSION_IDENTITY_MISMATCH",
            "OpenCode attachment copy permissions differ",
          );
        }
        if ((await this.#attachmentHistoryDigest(fork.id)) !== original) {
          throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode attachment copy lost history");
        }
        // Persist before normalizing: an interrupted preparation resumes on the
        // same copy, and cannot execute the unmodified original by accident.
        this.ledger.update((data) => {
          sessionById(data, sessionId).attachmentSessionId = fork.id;
        });
        // Only the verified continuation can issue future model requests.
        const scope = this.modelSecretScopes.get(sessionId);
        if (scope) {
          this.modelSecretScopes.delete(sessionId);
          this.modelSecretScopes.set(fork.id, scope);
        }
      }
      const copyId = this.#nativeSessionId(sessionId);
      if (copyId === sessionId)
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode attachment copy is unavailable");
      for await (const { message, part } of this.#legacyFileParts(copyId)) {
        if (
          !/^prt_[A-Za-z0-9_-]{8,128}$/u.test(part.id) ||
          part.messageID !== message.info.id ||
          part.sessionID !== copyId ||
          copyId !== this.#nativeSessionId(sessionId)
        ) {
          throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode attachment part identity differs");
        }
        const text = legacyAttachmentText({
          ...part,
          filename: safe(part.filename, 1024) ? part.filename : "attachment",
          mime: safe(part.mime, 256) ? part.mime : "application/octet-stream",
        });
        const replacement = {
          id: part.id,
          sessionID: part.sessionID,
          messageID: part.messageID,
          type: "text",
          text,
        };
        const updated = (
          await this.client.request(
            "PATCH",
            this.#sessionRoute(
              sessionId,
              `/message/${encodeURIComponent(message.info.id)}/part/${encodeURIComponent(part.id)}`,
            ),
            replacement,
          )
        ).data;
        if (
          updated?.id !== part.id ||
          updated.sessionID !== part.sessionID ||
          updated.messageID !== part.messageID ||
          updated.type !== "text" ||
          updated.text !== text
        ) {
          throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode attachment update was not confirmed");
        }
      }
      if (await this.#hasLegacyFiles(copyId))
        throw error(
          "RUNTIME_PROTOCOL_INVALID",
          "OpenCode attachment history is still incompatible",
        );
    } catch {
      throw error(
        "RUNTIME_ATTACHMENT_RECOVERY_REQUIRED",
        "OpenCode attachment history could not be safely prepared",
      );
    }
  }

  async sessionResume(input) {
    this.#assertExecution();
    this.#assertInputPermissionPolicy(input?.permissionPolicy);
    this.#cwd(input?.cwd);
    const session = this.#requireSession(input?.sessionId);
    if (session.archived) throw error("RUNTIME_SESSION_NOT_FOUND", "OpenCode session is archived");
    this.#checkSecretScope(session, input.modelSecretScope);
    // Resolve the provider and native identity in parallel. No permission
    // update or continuation may start until both read-only probes succeed.
    const preparation = await Promise.allSettled([
      this.assertModelAvailable(input.model),
      this.client.request("GET", this.#sessionRoute(session.id)),
    ]);
    this.#assertExecution();
    for (const result of preparation) if (result.status === "rejected") throw result.reason;
    await this.#ensureNativeSession(session, preparation[1].value);
    this.#configureSession(session.id, input);
    await this.#reconcileSession(session.id);
    const reconciled = this.#requireSession(session.id);
    if (reconciled.turns.some((turn) => turn.acceptance === "unknown" && this.#mayStillRun(turn))) {
      throw error("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "OpenCode turn receipt is unknown");
    }
    if (
      reconciled.turns.some((turn) => turn.errorCode === OUTCOME_UNKNOWN && this.#mayStillRun(turn))
    ) {
      throw error("RUNTIME_TURN_OUTCOME_UNKNOWN", "OpenCode turn outcome is unknown");
    }
    this.#resumePending(session.id);
    return { session: projectedSession(reconciled) };
  }

  async sessionRead(input) {
    const settled = settledRuntimeSession(this, input?.sessionId);
    if (settled)
      return { session: projectLedgerSession(this.ledger, settled, input, projectedSession) };
    this.#assertReady();
    const session = this.#requireSession(input?.sessionId);
    await this.#reconcileSession(session.id);
    if (!this.controlInstance) this.#resumePending(session.id);
    const updated = this.#requireSession(session.id);
    if (updated.turns.some((turn) => turn.acceptance === "unknown" && this.#mayStillRun(turn))) {
      throw error("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "OpenCode turn receipt is unknown");
    }
    if (
      updated.turns.some((turn) => turn.errorCode === OUTCOME_UNKNOWN && this.#mayStillRun(turn))
    ) {
      throw error("RUNTIME_TURN_OUTCOME_UNKNOWN", "OpenCode turn outcome is unknown");
    }
    return { session: projectLedgerSession(this.ledger, updated, input, projectedSession) };
  }

  sessionList(input = {}) {
    this.#assertReady();
    const offset = input.cursor == null ? 0 : Number(input.cursor),
      limit = input.limit ?? 100;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      String(offset) !== String(input.cursor ?? offset) ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw error("RUNTIME_SESSION_CURSOR_INVALID", "OpenCode session cursor is invalid");
    }
    const sessions = this.ledger
      .snapshot()
      .sessions.filter((item) => item.archived === (input.archived === true))
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    return {
      data: sessions.slice(offset, offset + limit).map((session) => projectedSession(session)),
      nextCursor: offset + limit < sessions.length ? String(offset + limit) : null,
    };
  }

  async sessionRename(input) {
    this.#assertReady();
    if (!safe(input?.name, 1024))
      throw error("RUNTIME_SESSION_PARAMS_INVALID", "OpenCode title is invalid");
    const session = this.#requireSession(input.sessionId);
    const response = await this.client.request("PATCH", this.#sessionRoute(session.id), {
      title: input.name,
    });
    if (response.data?.id !== this.#nativeSessionId(session.id))
      throw error("OPENCODE_SESSION_IDENTITY_MISMATCH", "OpenCode rename returned another session");
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.title = input.name;
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    return {};
  }
  sessionArchive(input) {
    return this.#setArchived(input?.sessionId, true);
  }
  sessionUnarchive(input) {
    return this.#setArchived(input?.sessionId, false);
  }
  #setArchived(id, archived) {
    this.#assertReady();
    const session = this.#requireSession(id);
    if (this.activeTurns.has(id)) throw error("RUNTIME_SESSION_BUSY", "OpenCode session is active");
    this.ledger.update((data) => {
      const current = sessionById(data, id);
      current.archived = archived;
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    return {};
  }
  async sessionDelete(input) {
    this.#assertReady();
    const session = this.#requireSession(input?.sessionId);
    if (this.activeTurns.has(session.id))
      throw error("RUNTIME_SESSION_BUSY", "OpenCode session is active");
    for (const nativeId of new Set([session.attachmentSessionId, session.id].filter(Boolean))) {
      const result = await this.client.request(
        "DELETE",
        `/session/${encodeURIComponent(nativeId)}`,
        undefined,
        { accept: [404] },
      );
      if (result.status !== 404 && result.data !== true)
        throw error("OPENCODE_SESSION_DELETE_UNCONFIRMED", "OpenCode did not confirm deletion");
      this.modelSecretScopes.delete(nativeId);
    }
    this.ledger.update((data) => {
      data.sessions.splice(
        data.sessions.findIndex((item) => item.id === session.id),
        1,
      );
    });
    this.sessionConfigs.delete(session.id);
    return {};
  }

  commandsList(input = {}) {
    this.#assertReady();
    if (
      !input ||
      typeof input !== "object" ||
      (input.sessionId !== undefined && input.sessionId !== null && !safe(input.sessionId))
    ) {
      return Promise.reject(
        error("RUNTIME_COMMAND_PARAMS_INVALID", "OpenCode command catalog input is invalid"),
      );
    }
    if (input.sessionId) this.#requireSession(input.sessionId);
    return Promise.resolve({
      supported: true,
      reason: null,
      commands: this.protocolFeatures?.nativeCompact === false ? [] : OPENCODE_COMMANDS,
    });
  }

  // `/compact` runs OpenCode's own session summarize outside any turn. The
  // request returns after the compaction finishes; the compacted notice is the
  // completion fact the coordinator waits for.
  async commandExecute(input) {
    this.#assertExecution();
    if (this.protocolFeatures?.nativeCompact === false) {
      throw error("RUNTIME_CAPABILITY_UNSUPPORTED", "OpenCode native compaction is unavailable");
    }
    if (
      !input ||
      typeof input !== "object" ||
      (input.sessionId !== null && !safe(input.sessionId)) ||
      !safe(input.text, 64 * 1024)
    ) {
      throw error("RUNTIME_COMMAND_PARAMS_INVALID", "OpenCode command input is invalid");
    }
    const parsed = parseRuntimeCommand(input.text, OPENCODE_COMMANDS);
    if (!parsed) throw error("RUNTIME_COMMAND_NOT_FOUND", "OpenCode command is not available");
    if (parsed.args) throw error("RUNTIME_COMMAND_PARAMS_INVALID", "Usage: /compact");
    if (!input.sessionId)
      throw error(
        "RUNTIME_COMMAND_SESSION_REQUIRED",
        "Start the OpenCode conversation before using this command",
      );
    this.#cwd(input.cwd);
    const session = this.#requireSession(input.sessionId);
    if (session.archived) throw error("RUNTIME_SESSION_ARCHIVED", "OpenCode session is archived");
    if (
      this.activeTurns.has(session.id) ||
      this.compactions.has(session.id) ||
      session.turns.some((turn) => turn.status === "inProgress")
    ) {
      throw error("RUNTIME_SESSION_BUSY", "OpenCode session is active");
    }
    this.compactions.add(session.id);
    try {
      let model = modelRef(this.sessionConfigs.get(session.id)?.model ?? null);
      if (!model) {
        const last = (await this.#messages(session.id, null)).findLast(
          (message) =>
            message.info.role === "assistant" &&
            safe(message.info.providerID, 128) &&
            safe(message.info.modelID, 384),
        );
        if (last) model = { providerID: last.info.providerID, id: last.info.modelID };
      }
      if (!model) throw error("RUNTIME_MODEL_UNAVAILABLE", "OpenCode compaction requires a model");
      const response = await this.client.request(
        "POST",
        this.#sessionRoute(session.id, "/summarize"),
        { providerID: model.providerID, modelID: model.id },
        { timeoutMs: 45 * 60_000 },
      );
      if (response.data !== true)
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode summarize response is invalid");
      this.#publish({
        known: true,
        method: "opencode/session.summarize",
        type: "context_compacted",
        sessionId: session.id,
        turnId: null,
        contextUsage: unknownRuntimeContextUsage(session.id, {
          observedAt: this.now(),
          source: "runtime_event",
        }),
      });
      return { kind: "output", text: "OpenCode conversation compacted.", warning: null };
    } finally {
      this.compactions.delete(session.id);
    }
  }

  async turnStart(input) {
    this.#assertExecution();
    if (
      !safe(input?.sessionId) ||
      !safe(input.operationId) ||
      !safe(input.prompt, 1024 * 1024, true) ||
      !safe(input.context ?? "", 4 * 1024 * 1024, true)
    ) {
      throw error("RUNTIME_TURN_PARAMS_INVALID", "OpenCode turn input is invalid");
    }
    this.#assertInputPermissionPolicy(input.permissionPolicy);
    this.#cwd(input.cwd);
    const session = this.#requireSession(input.sessionId);
    if (session.archived) throw error("RUNTIME_SESSION_ARCHIVED", "OpenCode session is archived");
    if (this.activeTurns.has(session.id) || this.compactions.has(session.id)) {
      throw error("RUNTIME_SESSION_BUSY", "OpenCode session is active");
    }
    const model = input.model ?? this.sessionConfigs.get(session.id)?.model ?? null;
    const variant = input.thinkingLevel;
    const nativeModel = await this.assertModelAvailable(model);
    const defaultRow =
      variant != null && model === null ? (await this.modelsList({ limit: 1 })).data[0] : null;
    const hash = fingerprint({ ...input, model });
    await this.#reconcileSession(session.id);
    const currentSession = this.#requireSession(session.id);
    const previous = turnByOperation(currentSession, input.operationId);
    if (previous) {
      if (previous.fingerprint !== hash)
        throw error("RUNTIME_OPERATION_CONFLICT", "OpenCode operation changed");
      if (previous.acceptance === "unknown")
        throw error("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "OpenCode receipt is unknown");
      if (previous.errorCode === "RUNTIME_TURN_OUTCOME_UNKNOWN") {
        throw error("RUNTIME_TURN_OUTCOME_UNKNOWN", "OpenCode turn outcome is unknown");
      }
      if (previous.acceptance === "failed")
        throw error(previous.errorCode || "OPENCODE_TURN_FAILED", "OpenCode turn failed");
      this.#resumePending(session.id);
      return { turn: { id: previous.id, status: previous.status, items: [] } };
    }
    if (
      currentSession.turns.some((turn) => turn.acceptance === "unknown" && this.#mayStillRun(turn))
    ) {
      throw error("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "A prior OpenCode turn is unresolved");
    }
    if (
      currentSession.turns.some(
        (turn) => turn.errorCode === OUTCOME_UNKNOWN && this.#mayStillRun(turn),
      )
    ) {
      throw error("RUNTIME_TURN_OUTCOME_UNKNOWN", "A prior OpenCode turn outcome is unresolved");
    }
    if (currentSession.turns.some((turn) => turn.status === "inProgress")) {
      throw error("RUNTIME_SESSION_BUSY", "A prior OpenCode turn is still running");
    }
    // An inherited selection uses the same default as the model picker when
    // choosing an effort. An ordinary turn still lets OpenCode resolve it.
    if (
      variant != null &&
      !(defaultRow?.capabilities.thinkingOptions ?? openCodeThinkingOptions(nativeModel)).includes(
        variant,
      )
    ) {
      throw error("RUNTIME_MODEL_SETTINGS_INVALID", "OpenCode model does not support this variant");
    }
    const selectedModel = model ?? defaultRow?.model ?? null;
    const reference = modelRef(selectedModel);
    for (const item of input.attachments || []) {
      if (
        !safe(item.path, 4096) ||
        !path.isAbsolute(item.path) ||
        !safe(item.name, 1024) ||
        !safe(item.mimeType, 256)
      ) {
        throw error("RUNTIME_ATTACHMENT_INVALID", "OpenCode attachment is invalid");
      }
    }
    // Submitted UTF-8 text can be read even when its private saved copy is
    // outside a restricted workspace. Other files keep scoped references;
    // ordinary MIME types never become native multimodal file inputs.
    const files = nativeAttachmentParts(input.attachments || []);
    await this.#prepareAttachmentContinuation(session.id);
    const now = this.now(),
      id = `opencode-turn-${this.randomUUID()}`;
    const messageId = `msg_${crypto.randomBytes(16).toString("hex")}`;
    this.ledger.update((data) => {
      const current = sessionById(data, session.id);
      current.turns.push({
        id,
        operationId: input.operationId,
        fingerprint: hash,
        messageId,
        acceptance: "unknown",
        status: "inProgress",
        errorCode: null,
        assistantMessages: [],
        createdAt: now,
        updatedAt: now,
      });
      current.updatedAt = Math.max(current.updatedAt, now);
    });
    const active = {
      sessionId: session.id,
      turnId: id,
      operationId: input.operationId,
      messageId,
      accepted: false,
      done: false,
      idle: false,
      cursor: 0,
      pending: new Set(),
      responded: new Set(),
      usage: null,
      model: selectedModel,
      contextWindow: nativeModel?.limit?.context ?? defaultRow?.contextWindow,
      abort: new AbortController(),
    };
    this.activeTurns.set(session.id, active);
    this.#markLive(id);
    try {
      // The per-turn Run ID goes with the user message so the system prompt
      // stays identical across turns unless rules or memory actually change.
      // Fresh out-of-band published notices also travel with the current user
      // turn so they sit chronologically after earlier dialogue instead of
      // above the whole thread in the system prompt.
      const delivery = require("./native-instruction-delivery");
      const turn = delivery.splitTurnInstructions(delivery.turnInstructions(input));
      let systemContext = typeof input.context === "string" ? input.context : "";
      const noticeParts = [];
      const sections = delivery.contextSections(systemContext, input.contextIndex ?? null);
      if (sections) {
        const retained = [];
        for (const section of sections) {
          if (section.retain) continue;
          if (section.key === "published-notices" && section.once === true && section.text) {
            noticeParts.push({ type: "text", text: section.text });
          } else if (section.text) {
            retained.push(section.text);
          }
        }
        systemContext = retained.join("\n\n");
      }
      const system = [
        this.sessionConfigs.get(session.id)?.developerInstructions,
        turn.rules,
        systemContext,
      ]
        .filter(Boolean)
        .join("\n\n");
      if (this.protocolFeatures?.sessionEvents) {
        const nativeId = this.#nativeSessionId(session.id);
        active.observesEvents = await this.client.observeEvents((event) => {
          if (
            !active.dispatched ||
            active.done ||
            event?.type !== "session.status" ||
            event.properties?.sessionID !== nativeId
          )
            return;
          const status = event.properties.status;
          if (status?.type === "idle") active.observedIdle = true;
          if (status?.type !== "retry") return;
          const { code } = openCodeRetryLimit(status, this.now(), Infinity);
          active.retryFailure = code
            ? { code, detail: openCodeRetryDetail(status, this.registeredSecrets) }
            : null;
        }, active.abort.signal);
        this.#assertExecution();
        if (active.done)
          throw error("RUNTIME_TURN_NOT_ACTIVE", "OpenCode turn was stopped before submission");
      }
      active.dispatched = true;
      const response = await this.client.request(
        "POST",
        this.#sessionRoute(session.id, "/prompt_async"),
        {
          messageID: messageId,
          ...(reference
            ? { model: { providerID: reference.providerID, modelID: reference.id } }
            : {}),
          ...(variant != null ? { variant } : {}),
          ...(system ? { system } : {}),
          parts: [
            ...noticeParts,
            { type: "text", text: input.prompt },
            ...(turn.run ? [{ type: "text", text: turn.run }] : []),
            ...files,
          ],
        },
        { timeoutMs: 30_000 },
      );
      if (response.status !== 204) {
        throw error("RUNTIME_TURN_ACCEPTANCE_UNKNOWN", "OpenCode prompt receipt is invalid");
      }
      active.accepted = true;
      this.ledger.update((data) => {
        const turn = turnById(sessionById(data, session.id), id);
        turn.acceptance = "accepted";
        turn.updatedAt = Math.max(turn.updatedAt, this.now());
      });
      void this.#pump(active).catch((cause) => this.#failActive(active, cause));
      return { turn: { id, status: "inProgress", items: [] } };
    } catch (cause) {
      if (active.accepted) throw cause;
      const accepted =
        active.dispatched && (await this.#reconcileAcceptance(active).catch(() => false));
      if (accepted) {
        active.accepted = true;
        void this.#pump(active).catch((failure) => this.#failActive(active, failure));
        return { turn: { id, status: "inProgress", items: [] } };
      }
      active.abort.abort();
      this.activeTurns.delete(session.id);
      const definitelyRejected =
        !active.dispatched ||
        [
          "RUNTIME_ATTACHMENT_INVALID",
          "RUNTIME_ATTACHMENT_UNSUPPORTED",
          "RUNTIME_MODEL_UNAVAILABLE",
        ].includes(cause?.code);
      if (definitelyRejected) this.#markStopped(id);
      this.ledger.update((data) => {
        const turn = turnById(sessionById(data, session.id), id);
        turn.acceptance = definitelyRejected ? "failed" : "unknown";
        turn.status = "failed";
        turn.errorCode = definitelyRejected
          ? cause.code || "OPENCODE_TURN_FAILED"
          : "RUNTIME_TURN_ACCEPTANCE_UNKNOWN";
        turn.updatedAt = Math.max(turn.updatedAt, this.now());
      });
      throw definitelyRejected
        ? cause
        : error(
            "RUNTIME_TURN_ACCEPTANCE_UNKNOWN",
            "OpenCode prompt receipt could not be confirmed",
          );
    }
  }

  async #reconcileAcceptance(active) {
    const route = this.#sessionRoute(active.sessionId, `/message/${active.messageId}`);
    const found = await this.client.request("GET", route, undefined, { accept: [404] });
    if (found.status !== 200 || found.data?.info?.id !== active.messageId) return false;
    this.ledger.update((data) => {
      turnById(sessionById(data, active.sessionId), active.turnId).acceptance = "accepted";
    });
    return true;
  }

  async #pump(active) {
    active.textSeen = new Map();
    active.reasoningSeen = new Map();
    active.toolSeen = new Map();
    const deadline = this.promptTimeoutMs === null ? Infinity : this.now() + this.promptTimeoutMs;
    const turnDeadline = () =>
      deadline +
      (active.managedToolWaitMs || 0) +
      (active.managedToolWaitDepth > 0
        ? Math.max(0, this.now() - active.managedToolWaitStarted)
        : 0);
    let failures = 0;
    while (!active.done && this.state === "ready") {
      if (active.interruptRequested) {
        await sleep(50);
        continue;
      }
      // Retry only the read-only snapshot on the accepting server. Discard
      // partial reads, including prompts for permission, and keep the original
      // operation, approval receipts, stream cursors and execution deadline.
      const readDeadline = failures ? this.now() + 5000 : Infinity;
      const pollOptions = () => {
        const options = { poll: true, signal: active.abort.signal };
        if (!failures) return options;
        const remaining = turnDeadline() - this.now();
        if (remaining <= 0) throw error("OPENCODE_TURN_TIMEOUT", "OpenCode turn did not settle");
        // All history pages and status endpoints share the same retry budget.
        options.timeoutMs = Math.min(remaining, readDeadline - this.now());
        if (options.timeoutMs <= 0)
          throw error("OPENCODE_POLL_TIMEOUT", "OpenCode status read timed out");
        return options;
      };
      let messages, permission, question, statuses;
      try {
        messages = await this.#messages(active.sessionId, active.messageId, { pollOptions });
        permission = (await this.client.request("GET", "/permission", undefined, pollOptions()))
          .data;
        question = (await this.client.request("GET", "/question", undefined, pollOptions())).data;
        statuses = (await this.client.request("GET", "/session/status", undefined, pollOptions()))
          .data;
      } catch (cause) {
        if (active.done || this.state !== "ready") return;
        if (active.interruptRequested) continue;
        if (!POLL_ERRORS.has(cause?.code)) throw cause;
        if (failures >= POLL_RETRY_DELAYS_MS.length) {
          // A status read can fail even after the native final answer was
          // committed. The matching user and assistant pair is also the
          // evidence used by history reconciliation. A tool step is not final.
          if (messages) {
            this.#projectMessageParts(active, messages);
            if (!active.managedToolWaitDepth)
              await this.#finishFromMessages(active, messages, true);
          }
          if (active.done) return;
          if (active.interruptRequested) continue;
          if (this.now() >= turnDeadline())
            throw error("OPENCODE_TURN_TIMEOUT", "OpenCode turn did not settle");
          throw cause;
        }
        await sleep(
          Math.min(POLL_RETRY_DELAYS_MS[failures++], Math.max(0, turnDeadline() - this.now())),
        );
        continue;
      }
      if (active.done || this.state !== "ready") return;
      if (active.interruptRequested) continue;
      failures = 0;
      this.#projectMessageParts(active, messages);
      await this.#pollInteractions(active, { permission, question });
      if (active.done) return;
      if (active.interruptRequested) continue;
      if (!statuses || typeof statuses !== "object" || Array.isArray(statuses)) {
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode session status is invalid");
      }
      const nativeStatus = statuses[this.#nativeSessionId(active.sessionId)];
      const status = nativeStatus?.type ?? "idle";
      const currentDeadline = turnDeadline();
      if (status === "retry") {
        // OpenCode can retry a provider error for a long time without writing
        // a completed assistant message. A short retry keeps the turn with a
        // safe reason; a quota or a far-away retry stops and settles it.
        // Terminal diagnostics leave the host only after projection.
        const limit = openCodeRetryLimit(nativeStatus, this.now(), currentDeadline);
        if (limit.giveUp) {
          const code = limit.code || "RUNTIME_UPSTREAM_UNAVAILABLE";
          active.retryFailure = {
            code,
            detail: openCodeRetryDetail(nativeStatus, this.registeredSecrets),
          };
          throw error(code, "OpenCode provider retry cannot settle this turn");
        }
        const reason = limit.code === "RUNTIME_RATE_LIMITED" ? limit.code : null;
        if (active.retryReason !== (reason || "retry")) {
          active.retryReason = reason || "retry";
          this.#publish({
            known: true,
            method: "opencode/session.status",
            type: "status",
            sessionId: active.sessionId,
            turnId: active.turnId,
            status: "retrying",
            ...(reason ? { reason } : {}),
          });
        }
      } else if (active.retryReason) {
        active.retryReason = null;
        this.#publish({
          known: true,
          method: "opencode/session.status",
          type: "status",
          sessionId: active.sessionId,
          turnId: active.turnId,
          status: "running",
        });
      }
      if (status === "idle" && !(active.managedToolWaitDepth > 0)) {
        await this.#finishFromMessages(active, messages);
        active.idleSince ??= this.now();
        if (!active.done && this.now() - active.idleSince >= 60_000) {
          throw error(
            "RUNTIME_TURN_OUTCOME_UNKNOWN",
            "OpenCode became idle without a completed assistant message",
          );
        }
      } else active.idleSince = null;
      if (this.now() >= currentDeadline)
        throw error("OPENCODE_TURN_TIMEOUT", "OpenCode turn did not settle");
      await sleep(250);
    }
  }

  #projectMessageParts(active, messages) {
    const base = {
      known: true,
      method: "opencode/session.message",
      sessionId: active.sessionId,
      turnId: active.turnId,
    };
    for (const message of messages) {
      if (message?.info?.role !== "assistant" || message.info.parentID !== active.messageId)
        continue;
      if (!Array.isArray(message.parts))
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode message parts are invalid");
      for (const part of message.parts) {
        if (part?.type === "text" || part?.type === "reasoning") {
          if (typeof part.text === "string" && Buffer.byteLength(part.text) > MESSAGE_BYTES) {
            if (completedAssistant(message)) continue; // assistantOutput reports the terminal size error.
            throw error(OUTPUT_LIMIT, "OpenCode message part exceeds its size limit");
          }
          if (!safe(part.id) || !safe(part.text, MESSAGE_BYTES, true)) continue;
          const cache = part.type === "text" ? active.textSeen : active.reasoningSeen;
          const prior = cache.get(part.id) || "";
          if (!part.text.startsWith(prior))
            throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode text part changed non-monotonically");
          const delta = part.text.slice(prior.length);
          cache.set(part.id, part.text);
          if (delta)
            this.#publish({
              ...base,
              type: part.type === "text" ? "text_delta" : "reasoning_delta",
              itemId: part.id,
              delta,
            });
        } else if (part?.type === "tool" && safe(part.id) && safe(part.callID)) {
          const previous = active.toolSeen.get(part.id);
          const original = part.state?.input ?? {};
          const inputSignature = crypto
            .createHash("sha256")
            .update(JSON.stringify(original))
            .digest("hex");
          const status = part.state?.status;
          const activityTitle = safe(part.state?.title, 256) ? part.state.title : undefined;
          if (
            previous &&
            previous.status === status &&
            previous.inputSignature === inputSignature &&
            previous.activityTitle === activityTitle
          )
            continue;
          // Keep the source once for context. Tool cards get bounded, redacted
          // snapshots. Permission decisions still use the full native request.
          const snapshot = (value) =>
            safeSnapshot(value, { registeredSecrets: this.registeredSecrets });
          const input = snapshot(original);
          if (!previous)
            this.#publish({
              ...base,
              type: "tool_start",
              itemId: part.id,
              toolCallId: part.callID,
              tool: { name: part.tool, kind: part.tool, input, activityTitle },
              input,
              ...contextToolContent({ input: original }, this.registeredSecrets),
            });
          else if (
            previous.inputSignature !== inputSignature ||
            (previous.activityTitle !== activityTitle && !["completed", "error"].includes(status))
          ) {
            this.#publish({
              ...base,
              type: "tool_update",
              itemId: part.id,
              toolCallId: part.callID,
              tool: { name: part.tool, kind: part.tool, input, activityTitle },
              ...contextToolContent({ input: original }, this.registeredSecrets),
            });
          }
          if (status !== previous?.status && ["completed", "error"].includes(status)) {
            const result = part.state?.output ?? part.state?.error ?? "";
            const output = snapshot(result);
            const attachments = part.state?.attachments;
            const originalOutput =
              Array.isArray(attachments) && attachments.length
                ? { output: result, attachments }
                : result;
            this.#publish({
              ...base,
              type: "tool_result",
              itemId: part.id,
              toolCallId: part.callID,
              tool: {
                name: part.tool,
                kind: part.tool,
                status: status === "error" ? "failed" : "completed",
                input,
                activityTitle,
                output,
              },
              output,
              ...contextToolContent({ output: originalOutput }, this.registeredSecrets),
            });
          }
          active.toolSeen.set(part.id, { status, inputSignature, activityTitle });
        }
      }
    }
  }

  deferredWriteIdentity() {
    this.#assertExecution();
    this.assertRuntimeIdentityCurrent();
    const env = this.runtimeEnvironment;
    if (
      this.cliVersion?.join(".") !== "1.19.6" ||
      !this.runtimeIdentity?.digest ||
      this.runtimeIdentity.interpreted ||
      this.modelOnlyInstance ||
      this.workspaceExecutionVersion ||
      !this.mcpExecutionRunId ||
      !this.effectivePermissionsVerified ||
      (this.secretGateway && !this.modelSecretRoute?.ready()) ||
      !this.reservationId ||
      this.permissionPolicy.approvalPolicy !== "on-request" ||
      this.permissionPolicy.sandbox !== "danger-full-access"
    ) {
      throw error("MCP_EXTERNAL_APPROVAL_INVALID", "OpenCode 写入授权不可用");
    }
    const files = [
      ...(this.secretGateway ? [this.modelProjectionPluginPath] : []),
      path.join(env.spawnEnv.XDG_DATA_HOME, "opencode", "auth.json"),
    ];
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      files.push(
        path.join(env.configSourceHome, "opencode", name),
        path.join(this.privateConfig, "config", "opencode", name),
      );
    }
    const digest = crypto
      .createHash("sha256")
      .update(
        JSON.stringify([
          this.runtimeIdentity.digest,
          env,
          this.workspace,
          this.permissionPolicy,
          files,
        ]),
      );
    for (const file of files) {
      const content = readSafeOwnedFile(this.fs, file);
      digest.update(
        content === null ? "absent" : crypto.createHash("sha256").update(content).digest("hex"),
      );
    }
    return digest.digest("hex");
  }

  async checkDeferredWriteAccount(model, identity) {
    const reference = modelRef(model);
    if (
      !reference ||
      this.deferredWriteIdentity() !== identity ||
      !(await require("./opencode-deferred-write").verifiedBinary(this))
    )
      return false;
    const config = (await this.client.request("GET", "/config")).data;
    const provider = config?.provider?.[reference.providerID],
      key = provider?.options?.apiKey;
    // Only explicit, local static credentials and a declared model. Dynamic
    // auth plugins, OAuth refresh and the default free catalog give no proof
    // of the original credential. Never probe by sending another prompt.
    const declarations = ["opencode.json", "opencode.jsonc"].flatMap((name) => {
      const source = readSafeOwnedFile(
        this.fs,
        path.join(this.runtimeEnvironment.configSourceHome, "opencode", name),
      );
      const entry = source && parseOpenCodeConfig(source).provider?.[reference.providerID];
      return entry ? [entry] : [];
    });
    if (
      declarations.length !== 1 ||
      /\{(?:env|file):/u.test(JSON.stringify(declarations)) ||
      !safe(key, 8192) ||
      !key.trim() ||
      declarations[0].options?.apiKey !== key ||
      declarations[0].options?.baseURL !== provider.options.baseURL ||
      provider.npm !== "@ai-sdk/openai-compatible" ||
      !Object.hasOwn(provider.models || {}, reference.id) ||
      JSON.stringify(config.permission) !== '{"*":"ask"}' ||
      JSON.stringify(config.plugin ?? []) !==
        JSON.stringify(
          this.secretGateway
            ? [require("node:url").pathToFileURL(this.modelProjectionPluginPath).href]
            : [],
        ) ||
      Object.keys(config.mcp || {}).some((name) => name !== "shoggoth")
    )
      return false;
    await this.assertModelAvailable(model);
    return this.deferredWriteIdentity() === identity;
  }

  async #deferWrite(active, request) {
    if (
      !this.deferredWrite ||
      request.permission !== "edit" ||
      !active.accepted ||
      !active.dispatched ||
      active.done ||
      active.pending.size ||
      active.responded.size ||
      active.managedToolWaitDepth ||
      this.activeTurns.size !== 1 ||
      this.compactions.size ||
      this.modelWorkers.size
    )
      return false;
    const { matchWrite } = require("./opencode-deferred-write");
    const read = () => this.#messages(active.sessionId, active.messageId);
    const native = async () =>
      (await this.client.request("GET", this.#sessionRoute(active.sessionId))).data;
    const permissions = async () => (await this.client.request("GET", "/permission")).data;
    const current = () =>
      !active.done &&
      !active.interruptRequested &&
      this.state === "ready" &&
      this.activeTurns.get(active.sessionId) === active &&
      this.activeTurns.size === 1;
    let call;
    try {
      const session = await native();
      if (
        session?.directory !== this.workspace ||
        session.id !== request.sessionID ||
        JSON.stringify(session.permission) !== JSON.stringify(this.#sessionPermissionRules())
      )
        return false;
      call = matchWrite(request, await read(), active, this.workspace);
      if (!call || !current()) return false;
      active.cwd = this.workspace;
      active.writeCall = call;
      await this.deferredWrite.prepare(active, call.id, call.args);
      if (
        !current() ||
        JSON.stringify(await permissions()) !== JSON.stringify([request]) ||
        JSON.stringify(matchWrite(request, await read(), active, this.workspace)) !==
          JSON.stringify(call)
      )
        return false;
    } catch {
      return false;
    } // No decision sent yet. Retain the live prompt.
    const failed = () => {
      throw error("OPENCODE_TURN_FAILED", "无法确认 OpenCode 已取消写入");
    };
    if (!current()) failed();
    // From here on, no fallback to an approval callback or a second reply.
    const reply = await this.client.request("POST", "/permission/" + request.id + "/reply", {
      reply: "reject",
    });
    if (reply.data !== true || !current()) failed();
    const stopped = await this.client.request(
      "POST",
      this.#sessionRoute(active.sessionId, "/abort"),
      {},
    );
    if (
      stopped.data !== true ||
      !(await this.#waitIdle(active.sessionId)) ||
      (await permissions()).length !== 0
    )
      failed();
    const messages = await read();
    if (
      !current() ||
      JSON.stringify(matchWrite(request, messages, active, this.workspace, true)) !==
        JSON.stringify(call)
    )
      failed();
    this.#projectMessageParts(active, messages);
    this.mcpGateIssuer.revokeMcpServer({ reservationId: this.reservationId });
    this.reservationId = null;
    active.done = true;
    active.abort.abort();
    this.activeTurns.delete(active.sessionId);
    this.#onWriteClose = () => {
      // Require both a closed child and an empty detached process group.
      let gone = false;
      try {
        process.kill(-this.child.pid, 0);
      } catch (cause) {
        gone = cause.code === "ESRCH";
      }
      if (!gone) {
        this.deferredWrite.poison(error("RUNTIME_STOP_UNCONFIRMED", "无法确认 OpenCode 已停止"));
        failed();
      }
      const message = {
        id: "deferred-" + active.turnId,
        text: "新建文件需要你确认。请在工具审批卡片中核对文件路径和内容。",
      };
      this.ledger.update((data) => {
        const session = sessionById(data, active.sessionId),
          turn = turnById(session, active.turnId);
        if (
          turn.acceptance !== "accepted" ||
          turn.status !== "inProgress" ||
          turn.messageId !== active.messageId
        )
          failed();
        turn.status = "completed";
        turn.assistantMessages = [message];
        turn.updatedAt = Math.max(turn.updatedAt, this.now());
        session.updatedAt = Math.max(session.updatedAt, turn.updatedAt);
      });
      this.deferredWrite.stopped(
        projectLedgerSession(
          this.ledger,
          this.#requireSession(active.sessionId),
          { includeTurns: true, operationId: active.operationId, turnId: active.turnId },
          projectedSession,
        ),
      );
      const base = {
        known: true,
        method: "opencode/session.message",
        sessionId: active.sessionId,
        turnId: active.turnId,
      };
      this.#publish({
        ...base,
        type: "text",
        itemId: message.id,
        text: message.text,
        phase: "final_answer",
        delivery: "local",
      });
      this.#publish({ ...base, type: "complete", status: "completed" });
    };
    try {
      await this.stop();
    } catch (cause) {
      this.deferredWrite.poison(cause);
      throw cause;
    }
    return true;
  }

  #onWriteClose;

  async #pollInteractions(active, requests) {
    for (const [kind, method] of [
      ["permission", "item/commandExecution/requestApproval"],
      ["question", "mcpServer/elicitation/request"],
    ]) {
      const result = requests[kind];
      if (!Array.isArray(result))
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode interaction list is invalid");
      for (const request of result.filter(
        (item) => item?.sessionID === this.#nativeSessionId(active.sessionId),
      )) {
        if (active.done || active.interruptRequested) return;
        if (
          !safe(request?.id) ||
          active.pending.has(request.id) ||
          active.responded.has(request.id)
        )
          continue;
        if (
          this.deferredWrite &&
          kind === "permission" &&
          result.length === 1 &&
          (await this.#deferWrite(active, request))
        )
          return;
        if (active.done || active.interruptRequested) return;
        active.pending.add(request.id);
        void this.#replyInteraction(active, kind, method, request)
          .catch((cause) => {
            this.#failActive(active, cause);
          })
          .finally(() => active.pending.delete(request.id));
      }
    }
  }

  async #replyInteraction(active, kind, method, request) {
    if (kind === "permission") {
      // Shoggoth's own product tools are admitted by their per-run lease and
      // approval flow; the runtime prompt would only duplicate that decision.
      // "once" only: OpenCode saves an "always" reply for the whole project.
      if (
        !active.done &&
        this.answersShoggothToolPrompts &&
        typeof request.permission === "string" &&
        request.permission.startsWith("shoggoth_")
      ) {
        await this.client.request("POST", `/permission/${request.id}/reply`, { reply: "once" });
        active.responded.add(request.id);
        return;
      }
      const action = safe(request.permission, 128) ? request.permission : "tool";
      const resource = Array.isArray(request.patterns)
        ? request.patterns.join("\n").slice(0, 16 * 1024)
        : "";
      const fileChange = action === "edit";
      const routedMethod = fileChange ? "item/fileChange/requestApproval" : method;
      const handler = this.serverRequestHandlers.get(routedMethod);
      // The permission names the tool; its patterns are the command, URL or path.
      const argument =
        { bash: "command", webfetch: "url", edit: "path", external_directory: "path" }[action] ||
        "pattern";
      const toolInput = resource ? { [argument]: resource } : undefined;
      let decision = "reject";
      if (handler && !active.done) {
        try {
          const reply = await handler(
            fileChange
              ? {
                  sessionId: active.sessionId,
                  turnId: active.turnId,
                  itemId: request.id,
                  grantRoot: this.workspace,
                  toolName: action,
                  ...(toolInput ? { toolInput } : {}),
                  sessionApprovalAvailable: false,
                }
              : {
                  sessionId: active.sessionId,
                  turnId: active.turnId,
                  itemId: request.id,
                  ...(action === "bash" && resource ? { command: resource } : {}),
                  cwd: this.workspace,
                  toolName: action,
                  ...(toolInput ? { toolInput } : {}),
                  sessionApprovalAvailable: false,
                },
            { method: routedMethod, sourceMethod: "opencode.permission" },
          );
          if (["accept", "acceptForSession"].includes(reply?.decision)) decision = "once";
        } catch {}
      }
      if (active.done || active.interruptRequested) return;
      await this.client.request("POST", `/permission/${request.id}/reply`, { reply: decision });
      active.responded.add(request.id);
      return;
    }
    const questions = Array.isArray(request.questions) ? request.questions : [];
    const properties = {},
      required = [];
    for (let index = 0; index < Math.min(questions.length, 16); index += 1) {
      const question = questions[index];
      const key = `answer${index}`;
      const options = Array.isArray(question.options)
        ? question.options.map((option) => option?.label).filter((label) => safe(label, 1024))
        : [];
      properties[key] = {
        type: "string",
        title: question.question || question.header || "Answer",
        ...(options.length && question.custom !== true ? { enum: options } : {}),
      };
      required.push(key);
    }
    const handler = this.serverRequestHandlers.get(method);
    let response = null;
    if (handler && required.length)
      try {
        response = await handler(
          {
            sessionId: active.sessionId,
            turnId: active.turnId,
            serverName: "opencode",
            mode: "form",
            message: "OpenCode requires input",
            requestedSchema: { type: "object", properties, required },
            elicitationId: request.id,
          },
          {},
        );
      } catch {}
    if (active.done || active.interruptRequested) return;
    if (response?.action !== "accept") {
      await this.client.request("POST", `/question/${request.id}/reject`, {});
      active.responded.add(request.id);
      return;
    }
    const answers = required.map((key) => [String(response.content?.[key] ?? "")]);
    await this.client.request("POST", `/question/${request.id}/reply`, { answers });
    active.responded.add(request.id);
  }

  async *#messagePages(nativeId, { scan = false, pollOptions } = {}) {
    const cursors = new Set();
    let before = null,
      cursorPaging = false;
    let limit = this.#largeHistorySessions.has(nativeId) ? 1 : 100;
    // A broken server can keep issuing distinct cursors. Bound a read-only
    // scan by pages as well as each HTTP response, independently of text size.
    for (let page = 0; page < (scan ? 4096 : 20); page += 1) {
      if (scan) this.#assertExecution();
      // Retry only a read, at the same cursor. An unrelated old output must
      // not keep a new prompt from being observed. Grow pages back gradually.
      const read = () =>
        this.client.request(
          "GET",
          `/session/${encodeURIComponent(nativeId)}/message?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ""}`,
          undefined,
          pollOptions?.(),
        );
      let response;
      try {
        response = await read();
      } catch (cause) {
        if (cause?.code !== OUTPUT_LIMIT || limit === 1) throw cause;
        this.#largeHistorySessions.add(nativeId);
        limit = 1;
        response = await read();
      }
      const batch = response.data;
      if (
        !Array.isArray(batch) ||
        batch.length > limit ||
        batch.some(
          (message) =>
            message?.info?.sessionID !== nativeId ||
            !safe(message.info.id) ||
            !Array.isArray(message.parts),
        )
      ) {
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode messages are invalid");
      }
      if (!batch.length) return;
      yield response;
      if (response.cursor) cursorPaging = true;
      else if (cursorPaging || batch.length < limit) return;
      const next = response.cursor || batch[0].info.id;
      if (cursors.has(next))
        throw error("RUNTIME_PROTOCOL_INVALID", "OpenCode message cursor did not advance");
      cursors.add(next);
      before = next;
      limit = Math.min(limit * 2, 100);
    }
    throw error(
      "OPENCODE_MESSAGE_HISTORY_LIMIT",
      "OpenCode turn history exceeds reconciliation limit",
    );
  }

  async #messages(sessionId, targetMessageId, { pollOptions } = {}) {
    const messages = [];
    let retained = 0;
    for await (const response of this.#messagePages(this.#nativeSessionId(sessionId), {
      pollOptions,
    })) {
      const batch = response.data;
      const target = targetMessageId
        ? batch.findIndex((message) => message.info.id === targetMessageId)
        : -1;
      const needed = target > 0 ? batch.slice(target) : batch;
      // Only the observed operation needs to fit in the snapshot. Earlier
      // messages fetched with the target are not part of the retained data.
      retained +=
        needed !== batch && retained + response.historyBytes > MEDIA_BYTES
          ? Buffer.byteLength(JSON.stringify(needed))
          : (response.historyBytes ?? 0);
      if (retained > MEDIA_BYTES)
        throw error(OUTPUT_LIMIT, "OpenCode reconciliation snapshot exceeds its size limit");
      messages.unshift(...needed);
      if (target >= 0 || (!targetMessageId && messages.length >= 100)) return messages;
    }
    return messages;
  }

  async #messageContextUsage(active, info) {
    if (info.summary || !safe(info.providerID, 128) || !safe(info.modelID, 384)) return null;
    const { tokens } = info;
    const counts = [
      tokens?.input,
      tokens?.output,
      tokens?.reasoning,
      tokens?.cache?.read,
      tokens?.cache?.write,
    ];
    if (tokens?.output <= 0 || !counts.every((count) => Number.isSafeInteger(count) && count >= 0))
      return null;
    // Match OpenCode's context meter: one assistant request, including its
    // cached input and reasoning. The accumulated turn usage is a separate fact.
    const usedTokens = counts.reduce((sum, count) => sum + count, 0);
    if (!Number.isSafeInteger(usedTokens)) return null;
    let window =
      active.model === `${info.providerID}/${info.modelID}` ? active.contextWindow : null;
    if (!Number.isSafeInteger(window) || window <= 0) {
      try {
        const catalog = await this.readConfiguredProviderCatalog(AbortSignal.timeout(1000));
        const models = catalog.all?.find((provider) => provider.id === info.providerID)?.models;
        window =
          models && Object.hasOwn(models, info.modelID)
            ? models[info.modelID]?.limit?.context
            : null;
      } catch {
        /* An unavailable catalog cannot change the completed turn. */
      }
    }
    return {
      runtimeSessionId: active.sessionId,
      usedTokens,
      contextWindow: Number.isSafeInteger(window) && window > 0 ? window : null,
      quality: "estimated",
      source: "session_stats",
      observedAt: this.now(),
    };
  }

  async #finishFromMessages(active, messages, recoveringPoll = false) {
    const userIndex = messages.findIndex(
      (message) => message.info.id === active.messageId && message.info.role === "user",
    );
    if (userIndex < 0) return;
    const subsequent = messages
      .slice(userIndex + 1)
      .filter(
        (message) =>
          message.info.role === "assistant" && message.info.parentID === active.messageId,
      );
    const last = subsequent.at(-1);
    if (!completedAssistant(last)) return;
    const missingResult = missingAssistantResult(last);
    if (recoveringPoll && (missingResult || (!last.info.error && last.info.finish !== "stop")))
      return;
    // V1 can publish retry -> idle between polls and persist an empty
    // assistant without its error. Let the event stream catch up to history.
    if (
      missingResult &&
      !active.done &&
      active.observesEvents &&
      !active.observedIdle &&
      !active.retryFailure &&
      this.now() - (active.idleSince ?? this.now()) < EVENT_SETTLE_MS
    )
      return;
    const { texts, oversized } = assistantOutput(subsequent);
    const status = aborted(last.info.error)
      ? "interrupted"
      : last.info.error || missingResult || oversized
        ? "failed"
        : "completed";
    const errorCode =
      status !== "failed"
        ? null
        : oversized
          ? OUTPUT_LIMIT
          : missingResult
            ? (active.retryFailure?.code ?? "OPENCODE_TURN_FAILED")
            : openCodeFailureCode(last.info.error);
    const failure = missingResult
      ? (active.retryFailure?.detail ?? runtimeFailureDetail("OpenCode did not return a reply."))
      : openCodeFailureDetail(last.info.error, this.registeredSecrets, errorCode);
    const beforeObservation = active.done;
    const contextUsage =
      status === "completed" ? await this.#messageContextUsage(active, last.info) : null;
    if (
      active.done !== beforeObservation ||
      active.interruptRequested ||
      this.activeTurns.get(active.sessionId) !== active
    )
      return;
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      turn.acceptance = "accepted";
      turn.status = status;
      recordTurnError(turn, errorCode, last.info.error);
      turn.assistantMessages = texts;
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    active.done = true;
    active.abort.abort();
    this.#markStopped(active.turnId);
    this.activeTurns.delete(active.sessionId);
    for (const message of texts)
      this.#publish({
        known: true,
        method: "opencode/session.message",
        type: "text",
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: message.id,
        text: message.text,
        phase: "final_answer",
        delivery: "local",
      });
    const usage = usageFromTokens(last.info.tokens) || active.usage;
    if (usage)
      this.#publish({
        known: true,
        method: "opencode/session.message",
        type: "usage",
        sessionId: active.sessionId,
        turnId: active.turnId,
        responseId: last.info.id,
        provider: last.info.providerID,
        model: last.info.modelID,
        usage,
        ...(typeof last.info.cost === "number" ? { costUsd: last.info.cost } : {}),
      });
    if (contextUsage)
      this.#publish({
        known: true,
        method: "opencode/session.message",
        type: "context_usage",
        sessionId: active.sessionId,
        turnId: active.turnId,
        contextUsage,
      });
    this.#publish({
      known: true,
      method: "opencode/session.message",
      type: "complete",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status,
      ...(errorCode ? { errorCode, failure } : {}),
    });
  }

  async #reconcileSession(sessionId) {
    const unresolved = this.#requireSession(sessionId).turns.filter(unresolvedTurn);
    if (!unresolved.length) return;
    // Do not force observation of a new, live operation to walk back through
    // an older unobservable receipt. Its own idempotency fence is unchanged.
    const live = unresolved.filter((turn) => this.#mayStillRun(turn));
    const pending = live.length ? live : unresolved;
    let messages;
    try {
      messages = await this.#messages(sessionId, pending[0].messageId);
    } catch (cause) {
      // As for missing history, the receipt remains unknown and its operation
      // remains fenced. Never assume a still-live server has stopped a turn.
      if (
        ![OUTPUT_LIMIT, "OPENCODE_MESSAGE_HISTORY_LIMIT"].includes(cause?.code) ||
        pending.some((turn) => this.#mayStillRun(turn))
      )
        throw cause;
      messages = [];
    }
    const pendingIds = new Set(pending.map((turn) => turn.id));
    // A live observer can settle the receipt while the history read is in flight.
    for (const turn of this.#requireSession(sessionId).turns) {
      if (!pendingIds.has(turn.id) || !unresolvedTurn(turn)) continue;
      const index = messages.findIndex(
        (message) => message.info.id === turn.messageId && message.info.role === "user",
      );
      if (index < 0) {
        // Reopening a workspace ledger proves its previous server generation
        // stopped. Missing native history must keep this operation fenced, but
        // must not resume an orphaned observer and block new user messages.
        if (!this.#mayStillRun(turn) && turn.status === "inProgress") {
          this.ledger.update((data) => {
            const current = turnById(sessionById(data, sessionId), turn.id);
            current.status = "failed";
            current.errorCode =
              current.acceptance === "accepted"
                ? OUTCOME_UNKNOWN
                : "RUNTIME_TURN_ACCEPTANCE_UNKNOWN";
            current.updatedAt = Math.max(current.updatedAt, this.now());
          });
        }
        continue;
      }
      const end = messages.findIndex(
        (message, offset) => offset > index && message.info.role === "user",
      );
      const slice = messages.slice(index + 1, end < 0 ? undefined : end);
      const assistants = slice.filter(
        (message) => message.info.role === "assistant" && message.info.parentID === turn.messageId,
      );
      const last = assistants.at(-1);
      const completed = completedAssistant(last);
      const missingResult = completed && missingAssistantResult(last);
      // The accepting host can still have a matching retry event in flight.
      if (missingResult && this.#mayStillRun(turn)) continue;
      if (completed) this.#markStopped(turn.id);
      this.ledger.update((data) => {
        const current = turnById(sessionById(data, sessionId), turn.id);
        current.acceptance = "accepted";
        if (completed) {
          const { texts, oversized } = assistantOutput(assistants);
          current.status = aborted(last.info.error)
            ? "interrupted"
            : last.info.error || missingResult || oversized
              ? "failed"
              : "completed";
          recordTurnError(
            current,
            current.status === "failed"
              ? oversized
                ? OUTPUT_LIMIT
                : missingResult
                  ? "OPENCODE_TURN_FAILED"
                  : openCodeFailureCode(last.info.error)
              : null,
            last.info.error,
          );
          current.assistantMessages = texts;
        } else if (!this.#mayStillRun(turn) && current.status === "inProgress") {
          current.status = "failed";
          current.errorCode = OUTCOME_UNKNOWN;
        }
        current.updatedAt = Math.max(current.updatedAt, this.now());
      });
    }
  }

  #resumePending(sessionId) {
    if (this.activeTurns.has(sessionId)) return;
    const session = this.#requireSession(sessionId);
    const pending = session.turns.find(
      (turn) => turn.acceptance === "accepted" && turn.status === "inProgress",
    );
    if (!pending) return;
    // A different per-Run server has its own status map. Its idle response
    // cannot observe or stop the server that actually accepted this turn.
    if (LIVE_TURNS.get(this.ledger)?.get(pending.id) !== this) return;
    const active = {
      sessionId,
      turnId: pending.id,
      messageId: pending.messageId,
      accepted: true,
      done: false,
      pending: new Set(),
      responded: new Set(),
      usage: null,
      abort: new AbortController(),
    };
    this.activeTurns.set(sessionId, active);
    void this.#pump(active).catch((cause) => this.#failActive(active, cause));
  }

  #failActive(active, cause) {
    if (active.done) return;
    if (active.interruptRequested && this.state === "ready") {
      // A pending reply can fail while the user's /abort is in flight. The
      // explicit stop owns settlement; never send a second /abort or reply.
      active.interruptFailure = cause;
      return;
    }
    active.done = true;
    active.abort.abort();
    // A turn this server accepted is stopped natively first, so its own history
    // proves how it ended and later operations need not wait for it.
    if (active.dispatched && active.accepted && this.state === "ready") {
      void this.#stopAndSettle(active, cause);
      return;
    }
    this.#settleUnknown(active, cause);
  }

  async #stopAndSettle(active, cause) {
    try {
      const response = await this.client.request(
        "POST",
        this.#sessionRoute(active.sessionId, "/abort"),
        {},
        { timeoutMs: 5000 },
      );
      if (response.data === true && (await this.#waitIdle(active.sessionId))) {
        // Execution liveness and durable outcome are separate facts. ENOSPC
        // while saving the terminal must not erase this confirmed native stop.
        try {
          if (await this.#settleStopped(active, cause)) return;
        } finally {
          this.#markStopped(active.turnId);
        }
      }
    } catch {}
    this.#settleUnknown(active, cause);
  }

  async #waitIdle(sessionId) {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const statuses = (await this.client.request("GET", "/session/status")).data;
      if (!statuses || typeof statuses !== "object" || Array.isArray(statuses)) return false;
      const nativeId = this.#nativeSessionId(sessionId);
      if (!statuses?.[nativeId] || statuses[nativeId].type === "idle") return true;
      await sleep(100);
    }
    return false;
  }

  async #settleStopped(active, cause) {
    const messages = await this.#messages(active.sessionId, active.messageId);
    const userIndex = messages.findIndex(
      (message) => message.info.id === active.messageId && message.info.role === "user",
    );
    if (userIndex < 0) return false;
    const subsequent = messages
      .slice(userIndex + 1)
      .filter(
        (message) =>
          message.info.role === "assistant" && message.info.parentID === active.messageId,
      );
    const last = subsequent.at(-1);
    const nativeError = last?.info.error ?? null;
    if (
      completedAssistant(last) &&
      !nativeError &&
      (!missingAssistantResult(last) || !STOP_CODES.has(cause?.code))
    ) {
      await this.#finishFromMessages(active, messages);
      return true;
    }
    const providerFailure =
      nativeError && !aborted(nativeError) ? openCodeFailureCode(nativeError) : null;
    const errorCode =
      STOP_CODES.has(cause?.code) && !(POLL_ERRORS.has(cause.code) && providerFailure)
        ? cause.code
        : providerFailure;
    const status =
      errorCode && errorCode !== "OPENCODE_TURN_TIMEOUT" && !POLL_ERRORS.has(errorCode)
        ? "failed"
        : "interrupted";
    const { texts } = assistantOutput(subsequent);
    const timestamp = this.now();
    this.ledger.update((data) => {
      const session = sessionById(data, active.sessionId);
      const turn = turnById(session, active.turnId);
      turn.acceptance = "accepted";
      turn.status = status;
      recordTurnError(turn, errorCode, nativeError);
      turn.assistantMessages = texts;
      turn.updatedAt = Math.max(turn.updatedAt, timestamp);
      session.updatedAt = Math.max(session.updatedAt, timestamp);
    });
    this.#markStopped(active.turnId);
    this.activeTurns.delete(active.sessionId);
    for (const message of texts)
      this.#publish({
        known: true,
        method: "opencode/session.message",
        type: "text",
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: message.id,
        text: message.text,
        phase: "final_answer",
        delivery: "local",
      });
    const usage = usageFromTokens(last?.info.tokens) || active.usage;
    if (usage && last)
      this.#publish({
        known: true,
        method: "opencode/session.message",
        type: "usage",
        sessionId: active.sessionId,
        turnId: active.turnId,
        responseId: last.info.id,
        provider: last.info.providerID,
        model: last.info.modelID,
        usage,
        ...(typeof last.info.cost === "number" ? { costUsd: last.info.cost } : {}),
      });
    this.#publish({
      known: true,
      method: "opencode/session.message",
      type: "complete",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status,
      ...(errorCode
        ? {
            errorCode,
            failure: POLL_ERRORS.has(errorCode)
              ? null
              : active.retryFailure?.code === errorCode
                ? active.retryFailure.detail
                : openCodeFailureDetail(nativeError, this.registeredSecrets, errorCode),
          }
        : {}),
    });
    return true;
  }

  #settleUnknown(active, cause) {
    this.activeTurns.delete(active.sessionId);
    // A transport failure cannot prove acceptance or completion. Only native
    // message reconciliation may clear this state; never send this turn again.
    const code = active.accepted ? OUTCOME_UNKNOWN : "RUNTIME_TURN_ACCEPTANCE_UNKNOWN";
    try {
      this.ledger.update((data) => {
        const turn = turnById(sessionById(data, active.sessionId), active.turnId);
        turn.status = "failed";
        turn.acceptance = active.accepted ? "accepted" : "unknown";
        turn.errorCode = code;
        turn.updatedAt = Math.max(turn.updatedAt, this.now());
      });
    } catch {
      /* The failure event still releases Service waiters; ledger recovery remains conservative. */
    }
    const failure = POLL_ERRORS.has(cause?.code)
      ? {
          upstreamCode: cause.code,
          message:
            cause.code === "OPENCODE_POLL_TIMEOUT"
              ? "OpenCode status read timed out."
              : "OpenCode connection lost.",
        }
      : null;
    this.#publish({
      known: true,
      type: "complete",
      method: "opencode/failed",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status: "failed",
      errorCode: code,
      ...(failure && { failure }),
    });
  }

  async turnSteer(input) {
    throw error("RUNTIME_CAPABILITY_UNSUPPORTED", "OpenCode V1 turn steering is unavailable");
  }

  async turnInterrupt(input) {
    this.#assertReady();
    const session = this.#requireSession(input?.sessionId);
    const turn = turnById(session, input?.turnId);
    if (!turn) throw error("RUNTIME_TURN_STALE", "OpenCode turn is stale");
    const active = this.activeTurns.get(session.id);
    if (!active || active.turnId !== turn.id) {
      if (["interrupted", "canceled"].includes(turn.status)) return {};
      throw error("RUNTIME_TURN_NOT_ACTIVE", "OpenCode turn is not active");
    }
    // A failing turn is already being stopped natively and settles on its own.
    if (active.done) return {};
    active.interruptRequested = true;
    try {
      const response = await this.client.request(
        "POST",
        this.#sessionRoute(session.id, "/abort"),
        {},
      );
      if (response.data !== true)
        throw error("RUNTIME_TURN_CANCEL_UNKNOWN", "OpenCode did not accept interruption");
      if (!(await this.#waitIdle(session.id)))
        throw error("RUNTIME_TURN_CANCEL_UNKNOWN", "OpenCode did not become idle");
    } catch (cause) {
      if (!active.done && active.interruptFailure) {
        active.done = true;
        active.abort.abort();
        this.#settleUnknown(active, active.interruptFailure);
      }
      throw cause;
    } finally {
      active.interruptRequested = false;
    }
    if (active.done) return {};
    active.done = true;
    active.abort.abort();
    this.#markStopped(turn.id);
    this.activeTurns.delete(session.id);
    this.ledger.update((data) => {
      const current = turnById(sessionById(data, session.id), turn.id);
      current.status = "interrupted";
      current.updatedAt = Math.max(current.updatedAt, this.now());
    });
    this.#publish({
      known: true,
      type: "complete",
      method: "opencode/interrupt",
      sessionId: session.id,
      turnId: turn.id,
      status: "interrupted",
    });
    return {};
  }

  async stop() {
    if (this.stopPromise) return this.stopPromise;
    this.stopPromise = (async () => {
      if (this.state === "stopped") return;
      this.state = "stopping";
      this.modelSecretRoute?.close();
      this.modelSecretScopes.clear();
      const modelStops = await Promise.allSettled(
        [...this.modelWorkers].map((worker) => worker.stop()),
      );
      for (const active of this.activeTurns.values()) {
        active.abort.abort();
        this.#failActive(active, error("RUNTIME_HOST_TERMINATED", "OpenCode host stopped"));
      }
      if (this.reservationId)
        try {
          this.mcpGateIssuer.revokeMcpServer({ reservationId: this.reservationId });
        } catch {}
      if (this.child && !this.childClosed) {
        try {
          process.kill(-this.child.pid, "SIGTERM");
        } catch {}
        await Promise.race([this.terminated.catch(() => {}), sleep(3000)]);
        if (!this.childClosed) {
          try {
            process.kill(-this.child.pid, "SIGKILL");
          } catch {}
          await Promise.race([this.terminated.catch(() => {}), sleep(2000)]);
        }
        if (!this.childClosed)
          throw error("OPENCODE_PROCESS_CLOSE_TIMEOUT", "OpenCode process did not terminate");
      }
      this.#releaseLiveTurns();
      this.state = "stopped";
      if (!this.child) this.resolveTerminated();
      if (this.modelOnlyInstance && this.privateConfig)
        this.fs.rmSync(this.privateConfig, { recursive: true, force: true });
      if (modelStops.some((result) => result.status === "rejected")) {
        throw error("RUNTIME_STOP_UNCONFIRMED", "OpenCode model worker did not terminate");
      }
    })();
    return this.stopPromise;
  }

  async #controlVersion() {
    const binary = this.runtimeEnvironment.binaryPath;
    return new Promise((resolve, reject) => {
      const child = this.spawnProcess(binary, ["--version"], {
        cwd: this.runtimeEnvironment.spawnEnv.HOME,
        env: {
          HOME: this.runtimeEnvironment.spawnEnv.HOME,
          PATH: this.parentEnv.PATH || "/usr/bin:/bin",
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      const timer = setTimeout(() => {
        try {
          child.kill("SIGKILL");
        } catch {}
      }, 5000);
      timer.unref?.();
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (Buffer.byteLength(output) > MAX_CONTROL_BYTES) child.kill("SIGKILL");
      });
      child.once("error", (cause) => {
        clearTimeout(timer);
        reject(
          error(
            "OPENCODE_VERSION_PROBE_FAILED",
            String(cause?.code || "OpenCode version probe failed"),
          ),
        );
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(output.trim());
        else reject(error("OPENCODE_VERSION_PROBE_FAILED", "OpenCode version probe failed"));
      });
    });
  }

  async #startServer(shard) {
    // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
    const privateConfig = (this.privateConfig = path.join(
      this.paths.stateDir,
      "runtime-integration",
      "opencode",
      this.runtimeAccountId,
      this.runtimeProfileId,
      this.modelOnlyInstance ? `model-only-${crypto.randomUUID()}` : shard,
    ));
    if (this.storageOptimization && !this.modelOnlyInstance) {
      await this.storageOptimization.useRuntime(privateConfig, this.terminated);
      if (this.state !== "initializing")
        throw error("OPENCODE_HOST_STATE_INVALID", "OpenCode initialization canceled");
    }
    ensurePrivateDirectoryTree(privateConfig, this.paths.trustedRoot);
    for (const name of ["cache", "state"]) {
      ensurePrivateDirectoryTree(path.join(privateConfig, name), this.paths.trustedRoot);
    }
    if (this.modelOnlyInstance && this.modelCatalogFromConfig) {
      // A new worker may briefly use the bundled catalog while the native
      // refresh is pending. Start with the parent's downloaded public catalog.
      seedPublicModelCache(
        this.fs,
        this.modelCatalogFromConfig,
        privateConfig,
        this.paths.trustedRoot,
      );
    }
    const isolated = !this.controlInstance || this.modelOnlyInstance;
    const protectedModel = this.secretGateway && isolated;
    const protectionPlugin = protectedModel
      ? require("node:url").pathToFileURL(this.modelProjectionPluginPath).href
      : null;
    const discoveredProviderModels = await discoverOpenCodeProviderModels(
      this.fs,
      this.runtimeEnvironment.configSourceHome,
      this.runtimeEnvironment.spawnEnv.XDG_DATA_HOME,
      { fetch: this.fetch },
    );
    preparePrivateOpenCodeConfig(
      this.fs,
      this.runtimeEnvironment.configSourceHome,
      privateConfig,
      this.paths.trustedRoot,
      isolated ? 1 : this.workspaceExecutionVersion,
      discoveredProviderModels,
    );
    const password = crypto.randomBytes(32).toString("hex");
    let gate = null;
    if (!this.controlInstance && !this.modelOnlyInstance && this.mcpGateIssuer) {
      gate = this.mcpGateIssuer.reserveMcpServer({
        runtimeProfileId: this.runtimeProfileId,
        runtimeAccountId: this.runtimeAccountId,
        executionRunId: this.mcpExecutionRunId,
        parentExecutable: this.runtimeEnvironment.binaryPath,
        toolExposure: require("./product-tool-exposure").toolExposureFor("opencode"),
      });
      this.reservationId = gate.reservationId;
    }
    const env = commandEnvironment(
      this.parentEnv,
      this.runtimeEnvironment,
      privateConfig,
      password,
      this.permissionPolicy,
      gate,
      this.workspaceExecutionVersion,
    );
    if (this.modelOnlyInstance) {
      require("./opencode-model-only").isolateOpenCodeModelEnvironment(env, privateConfig);
      ensurePrivateDirectoryTree(env.HOME, this.paths.trustedRoot);
    }
    if (isolated) {
      // Isolate execution even with no protection hook. Native account
      // credentials and sessions stay at their original XDG data path.
      const runtimeHome = path.join(privateConfig, "home");
      ensurePrivateDirectoryTree(runtimeHome, this.paths.trustedRoot);
      env.HOME = runtimeHome;
      env.OPENCODE_DISABLE_PROJECT_CONFIG = "1";
      env.OPENCODE_DISABLE_EXTERNAL_SKILLS = "1";
      env.OPENCODE_DISABLE_CLAUDE_CODE_SKILLS = "1";
      env.OPENCODE_DISABLE_LSP_DOWNLOAD = "1";
    }
    if (protectedModel) {
      // This local JavaScript plugin has no package imports. OpenCode starts a
      // background SDK install even for such plugins; keep that unrelated
      // discovery offline so readiness never depends on npm availability.
      env.npm_config_offline = "true";
      env.npm_config_cache = path.join(privateConfig, "cache", "npm");
      this.modelSecretRoute?.close();
      this.modelSecretRoute = await this.secretGateway.bindLocalSessions({
        resolveScope: (id) => this.modelSecretScopes.get(id),
        assertCurrent: () => {
          if (["stopping", "stopped"].includes(this.state))
            throw error("SECRET_MODEL_CANCELED", "Model worker stopped");
        },
      });
      env.SHOGGOTH_OPENCODE_SECRET_PROJECTION = this.modelSecretRoute.baseUrl;
      const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT);
      config.plugin = [protectionPlugin];
      env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config);
    }
    this.registeredSecrets = validateRegisteredSecrets([
      password,
      ...(gate?.env || [])
        .filter(
          (entry) =>
            /(?:authorization|credential|nonce|password|secret|token|api[_-]?key)/iu.test(
              entry.name,
            ) &&
            typeof entry.value === "string" &&
            Buffer.byteLength(entry.value, "utf8") >= 4,
        )
        .map((entry) => entry.value),
    ]);
    const cwd = this.modelOnlyInstance
      ? env.HOME
      : this.workspace || this.runtimeEnvironment.spawnEnv.HOME;
    const child = this.spawnProcess(
      this.runtimeEnvironment.binaryPath,
      ["serve", "--hostname", "127.0.0.1", "--port", "0", ...(protectedModel ? [] : ["--pure"])],
      { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] },
    );
    this.child = child;
    let spawnError = null;
    child.once("error", (cause) => {
      spawnError = cause;
    });
    if (gate && Number.isSafeInteger(child.pid)) {
      this.mcpGateIssuer.bindMcpServer({ reservationId: gate.reservationId, parentPid: child.pid });
    }
    let output = "";
    child.stdout.on("data", (chunk) => {
      output = (output + chunk).slice(-MAX_CONTROL_BYTES);
    });
    child.stderr.on("data", () => {});
    child.once("close", () => {
      this.childClosed = true;
      try {
        this.#onWriteClose?.();
      } catch {
        /* No proven terminal. Existing host-loss reconciliation fails closed. */
      }
      this.#onWriteClose = null;
      this.modelSecretRoute?.close();
      this.modelSecretScopes.clear();
      this.resolveTerminated();
      if (this.state === "ready") {
        this.state = "stopped";
        for (const active of this.activeTurns.values())
          this.#failActive(active, error("RUNTIME_CONNECTION_LOST", "OpenCode process closed"));
      }
      // Nothing this server accepted can run any more; unresolved receipts
      // remain fences for their own operations only.
      this.#releaseLiveTurns();
    });
    const deadline = this.now() + 20_000;
    while (this.now() < deadline && child.exitCode === null && child.signalCode === null) {
      if (spawnError)
        throw error("OPENCODE_SERVER_START_FAILED", "OpenCode process could not spawn");
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
      if (address) {
        const invalidAuthorization = Buffer.from(
          `opencode:${crypto.randomBytes(32).toString("hex")}`,
        ).toString("base64");
        const unauthenticated = await fetch(`${address}/config`, {
          redirect: "error",
          headers: { Authorization: `Basic ${invalidAuthorization}` },
        });
        try {
          if (unauthenticated.status !== 401) {
            throw error(
              "OPENCODE_HANDSHAKE_FAILED",
              "OpenCode private server did not require its password",
            );
          }
        } finally {
          try {
            await unauthenticated.body?.cancel();
          } catch {}
        }
        const client = new OpenCodeHttpClient({ url: address, password });
        const health = await client.request("GET", "/global/health");
        if (health.status !== 200)
          throw error("OPENCODE_HANDSHAKE_FAILED", "OpenCode health check failed");
        const doc = await client.request("GET", "/doc");
        if (
          !doc.data?.paths?.["/session/{sessionID}/prompt_async"] ||
          !doc.data?.paths?.["/session/{sessionID}/message"] ||
          !doc.data?.paths?.["/permission/{requestID}/reply"]
        ) {
          throw error(
            "OPENCODE_PROTOCOL_UNSUPPORTED",
            "OpenCode V1 session protocol is unavailable",
          );
        }
        const configuration = (await client.request("GET", "/config")).data;
        if (this.modelOnlyInstance)
          require("./opencode-model-only").assertOpenCodeModelConfiguration(
            configuration,
            protectionPlugin,
          );
        if (
          protectedModel &&
          JSON.stringify(configuration?.plugin) !== JSON.stringify([protectionPlugin])
        ) {
          throw error(
            "SECRET_MODEL_PROJECTION_UNAVAILABLE",
            "OpenCode loaded an unexpected protection plugin configuration",
          );
        }
        if (protectedModel && !this.modelSecretRoute?.ready()) {
          throw error(
            "SECRET_MODEL_PROJECTION_UNAVAILABLE",
            "OpenCode protection plugin did not complete its readiness handshake",
          );
        }
        if (
          configuration?.permission?.["*"] !==
            (this.workspaceExecutionVersion === 1 ||
            this.permissionPolicy.approvalPolicy === "never"
              ? "deny"
              : "ask") ||
          (this.workspaceExecutionVersion === 1 && configuration.permission["shoggoth_*"] !== "ask")
        ) {
          throw error(
            "OPENCODE_PERMISSION_UNSAFE",
            "OpenCode effective tool permissions differ from Shoggoth policy",
          );
        }
        if (
          (isolated || this.workspaceExecutionVersion === 1) &&
          Object.keys(configuration?.mcp || {}).some((name) => name !== "shoggoth")
        ) {
          throw error(
            "WORKSPACE_RUNTIME_GUARD_UNSAFE",
            "OpenCode loaded an unmanaged native MCP server",
          );
        }
        this.answersShoggothToolPrompts = answersShoggothToolPrompts(configuration);
        const summarize = doc.data.paths["/session/{sessionID}/summarize"]?.post;
        this.protocolFeatures = Object.freeze({
          nativeCompact: !!summarize && typeof summarize === "object" && !Array.isArray(summarize),
          sessionEvents: Boolean(doc.data.paths["/event"]?.get),
          configuredProviders: Boolean(doc.data.paths["/config/providers"]?.get),
        });
        this.effectivePermissionsVerified = true;
        this.client = client;
        return;
      }
      await sleep(100);
    }
    throw error("OPENCODE_SERVER_START_FAILED", "OpenCode private server did not start");
  }
}

module.exports = {
  OpenCodeRuntimeHost,
  answersShoggothToolPrompts,
  commandEnvironment,
  modelRef,
  usageFromTokens,
  preparePrivateOpenCodeConfig,
  discoverOpenCodeProviderModels,
  nativePermissionRules,
  modelConnectionConfig,
  openCodeFailureCode,
  openCodeRetryLimit,
};
