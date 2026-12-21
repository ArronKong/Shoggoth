import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import { installModelSecretProjection } from "./shoggoth-dsh-secret-projection.mjs";

export const name = "shoggoth-runtime-bridge";
export const inject = [
  "agentDefaultModel",
  "agents",
  "approval",
  "commands",
  "credentials",
  "llm",
  "permissionPresets",
  "sessionPersistence",
  "sessions",
  "systemPrompt",
  "tools",
  "userQuestions",
];

const PROTOCOL = "shoggoth-dsh-runtime";
const PROTOCOL_VERSION = 1;
// This bridge runs outside the Electron package. Mirror runtime-capacity.js
// and pin the values in the native transport contract tests.
const MAX_LINE_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_BYTES = MAX_LINE_BYTES;
const MAX_RESULT_BYTES = 32 * 1024 * 1024;
const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
const DEEPSEEK_API_ORIGIN = "https://api.deepseek.com";
const MAX_BALANCE_BYTES = 64 * 1024;
// Private bridge-to-Host field only. The Host redacts before any publication.
function protocolFailure(error) {
  return typeof error?.message === "string" && Buffer.byteLength(error.message) <= 64 * 1024
    ? { message: error.message, ...(Number.isInteger(error.status) ? { httpStatus: error.status } : {}),
      ...(typeof error.code === "string" ? { upstreamCode: error.code } : {}) } : null;
}
const WRITE_TOOL_PATTERN = /(?:write|edit|replace|patch|notebook|delete|move|rename|mkdir)/iu;
const SHELL_TOOL_PATTERN = /(?:bash|pwsh|shell|terminal|exec|command)/iu;
const AUTH_ENV_KEYS = [
  "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY", "ANTHROPIC_OAUTH_TOKEN",
  "OPENAI_API_KEY", "AZURE_OPENAI_API_KEY", "DEEPSEEK_API_KEY", "NVIDIA_API_KEY",
  "GEMINI_API_KEY", "GROQ_API_KEY", "CEREBRAS_API_KEY", "XAI_API_KEY",
  "FIREWORKS_API_KEY", "TOGETHER_API_KEY", "OPENROUTER_API_KEY", "MISTRAL_API_KEY",
  "MINIMAX_API_KEY", "MOONSHOT_API_KEY", "KIMI_API_KEY", "AWS_ACCESS_KEY_ID",
  "AWS_BEARER_TOKEN_BEDROCK",
];

function plain(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

function safeString(value, maxBytes = 1024, empty = false) {
  return typeof value === "string" && (empty || value.length > 0) && value.isWellFormed()
    && !value.includes("\0") && Buffer.byteLength(value, "utf8") <= maxBytes;
}

function quotaWallets(sources) {
  const wallets = [];
  for (const [source, kind, field] of sources) {
    if (!Array.isArray(source)) continue;
    for (const unit of ["USD", "CNY"]) {
      const amountText = source.find(wallet => wallet?.currency === unit)?.[field];
      if (!safeString(amountText, 128) || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u.test(amountText)) continue;
      const amount = Number(amountText);
      if (Number.isFinite(amount) && amount >= 0 && amount <= Number.MAX_SAFE_INTEGER) wallets.push({ kind, amount, unit });
    }
  }
  const positive = wallets.filter(wallet => wallet.amount > 0);
  return positive.length ? positive : wallets.filter((wallet, index) => wallets.findIndex(item => item.unit === wallet.unit) === index);
}

function bridgeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function serializeError(error) {
  const code = safeString(error?.code, 128) ? error.code : "DEEPSEEK_HARNESS_BRIDGE_FAILED";
  const message = safeString(error?.message, 4096)
    ? error.message : "DeepSeek Bridge request failed";
  return { code, message };
}

function turnErrorCode(error) {
  if (error?.status === 401 || ["AUTH", "MISSING_CREDENTIAL"].includes(error?.code)) {
    return "RUNTIME_AUTH_REQUIRED";
  }
  return serializeError(error).code;
}

function stableUuid(value) {
  const hex = crypto.createHash("sha256").update(value).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function messageText(message) {
  if (!plain(message) || !Array.isArray(message.content)) return "";
  return message.content.filter((block) => block?.type === "text" && typeof block.text === "string")
    .map((block) => block.text).join("");
}

function reasoningText(message) {
  if (!plain(message) || !Array.isArray(message.content)) return "";
  return message.content.filter((block) => block?.type === "reasoning" && typeof block.text === "string")
    .map((block) => block.text).join("");
}

function normalizeUsage(value) {
  const usage = plain(value) ? value : {};
  const number = (candidate) => Number.isSafeInteger(candidate) && candidate >= 0 ? candidate : 0;
  const inputTokens = number(usage.inputTokens);
  const outputTokens = number(usage.outputTokens);
  const cachedInputTokens = number(usage.cacheReadTokens);
  const cacheWriteInputTokens = number(usage.cacheWriteTokens);
  const reasoningOutputTokens = number(usage.reasoningTokens);
  const derivedTotal = inputTokens + cachedInputTokens + cacheWriteInputTokens + outputTokens;
  return {
    inputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    outputTokens,
    reasoningOutputTokens,
    totalTokens: Number.isSafeInteger(usage.totalTokens) && usage.totalTokens >= 0
      ? usage.totalTokens : derivedTotal,
  };
}

const EFFORT_ID_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;

function capabilitiesFromReasoning(reasoning) {
  if (reasoning === undefined) {
    return { thinkingOptions: [], thinkingDefault: null, fastTier: null };
  }
  const options = reasoning?.efforts?.map((effort) => effort?.id);
  if (!Array.isArray(options) || options.length > 16 || new Set(options).size !== options.length
    || options.some((id) => typeof id !== "string" || !EFFORT_ID_PATTERN.test(id))
    || (reasoning?.defaultEffort !== undefined && !options.includes(reasoning.defaultEffort))) {
    return null;
  }
  return {
    thinkingOptions: options,
    thinkingDefault: reasoning?.defaultEffort ?? null,
    fastTier: null,
  };
}

function modelRef(selection) {
  return `${selection.provider}/${selection.model}`;
}

function parseModelRef(value) {
  if (!safeString(value, 640)) return null;
  const separator = value.indexOf("/");
  if (separator < 1 || separator === value.length - 1) return null;
  return { provider: value.slice(0, separator), model: value.slice(separator + 1) };
}

function sessionNotFound(error, sessionId) {
  return error?.name === "SessionPersistenceNotFoundError"
    || (error instanceof Error && error.message === `session "${sessionId}" not found`);
}

function userMessage(id, text, source) {
  return Object.freeze({
    id,
    role: "user",
    content: Object.freeze([Object.freeze({ type: "text", text })]),
    source: Object.freeze(source),
  });
}

function turnStatus(reason) {
  if (reason?.kind === "completed" || reason?.kind === "max-tokens") return "completed";
  if (["aborted", "interrupted", "disposed"].includes(reason?.kind)) return "interrupted";
  return "failed";
}

// This is the live event copy. Native session persistence owns the original.
function toolResultPreview(event) {
  const block = event?.data?.message?.content?.[0];
  let text = "";
  if (block?.type === "tool-result" && Array.isArray(block.content)) {
    for (const part of block.content) {
      if (part?.type !== "text" || typeof part.text !== "string") continue;
      const available = 64_000 - text.length;
      text += part.text.slice(0, available);
      if (part.text.length > available) return { text: text.replace(/[\uD800-\uDBFF]$/u, "")
        + "\n[Live preview shortened. Read the source by line or offset.]", truncated: true };
    }
  }
  return { text, truncated: false };
}

// The transport may carry the original separately from the live preview.
// Reserve space for IDs and the bounded preview. Unrecognized blocks remain
// in native history and are never advertised as a complete reconstruction.
function toolResultOriginal(event, preview) {
  const parts = event?.data?.message?.content?.[0]?.content;
  if (!Array.isArray(parts)) return {};
  let mediaBytes = 0;
  for (const part of parts) {
    if (part?.type === "text" && typeof part.text === "string") continue;
    if (!["image", "audio", "video"].includes(part?.type) || typeof part.mimeType !== "string"
      || !part.mimeType.startsWith(part.type + "/") || typeof part.data !== "string"
      || part.data.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/u.test(part.data)) return { contextIncomplete: true };
    mediaBytes += part.data.length;
  }
  if (!preview.truncated && !mediaBytes) return {};
  const original = mediaBytes ? parts : parts.map(part => part.text).join("");
  const bytes = Buffer.byteLength(JSON.stringify(original)) + Buffer.byteLength(JSON.stringify(preview.text)) + 16 * 1024;
  if (bytes > MAX_MEDIA_BYTES || bytes - mediaBytes > MAX_RESULT_BYTES) return { contextIncomplete: true };
  return { contextOutput: original };
}

function commandFromToolCall(call) {
  if (!call) return null;
  let input = null;
  try { input = JSON.parse(call.arguments); } catch {}
  if (typeof input?.command === "string") return input.command;
  if (typeof input?.cmd === "string") return input.cmd;
  return `${call.name}(${call.arguments || "{}"})`;
}

export function installWorkspaceExecutionGuard(ctx) {
  if (typeof ctx.tools?.guard !== "function" || typeof ctx.tools?.restrict !== "function") {
    throw bridgeError("WORKSPACE_RUNTIME_GUARD_UNAVAILABLE", "DeepSeek's monotonic native tool guard is unavailable");
  }
  const denied = exec => !/^mcp__shoggoth__[A-Za-z0-9_-]+$/u.test(exec.name)
    ? "Use mcp__shoggoth__workspace_execute for workspace operations in this mode." : undefined;
  ctx.on("tools/pre-execute", (exec, next) => {
    const reason = denied(exec);
    return reason ? Promise.resolve({ kind: "deny", reason }) : next();
  }, { prepend: true });
  ctx.tools.guard(denied);
}

export class BridgeRuntime {
  constructor(ctx, options = {}) {
    this.ctx = ctx;
    this.fetchBalance = options.fetch ?? globalThis.fetch;
    this.workspaceExecution = options.workspaceExecution
      ?? (process.env.SHOGGOTH_DSH_WORKSPACE_EXECUTION_VERSION === "1");
    this.sessions = new Map();
    this.activeTurns = new Map();
    this.modelRequests = new Map();
    this.pendingServerRequests = new Map();
    this.writeChain = Promise.resolve();
    this.requestChain = Promise.resolve();
    this.nextServerRequest = 0;
    this.closed = false;
    this.ready = false;
  }

  start() {
    if (process.env.SHOGGOTH_DSH_SECRET_PROJECTION) {
      this.modelProjectionReady = installModelSecretProjection(this.ctx, process.env.SHOGGOTH_DSH_SECRET_PROJECTION);
    }
    if (this.workspaceExecution) {
      // Pre-execute avoids showing a native approval that we will decline. The
      // registry-owned monotonic guard also denies after other pre-execute
      // listeners, including previously approved native tools and subdispatch.
      installWorkspaceExecutionGuard(this.ctx);
    }
    this.ctx.on("session/event", (session, event) => this.onSessionEvent(session, event));
    this.ctx.on("approval/request", (request) => this.onApprovalRequest(request), { prepend: true });
    this.ctx.on("user-questions/request", (request) => this.onUserQuestionsRequest(request), {
      prepend: true,
    });
    const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
    lines.on("line", (line) => this.onLine(line));
    lines.on("close", () => this.onInputClosed());
    void this.waitUntilReady().catch((error) => this.fatal(error));
  }

  async waitUntilReady() {
    await this.ctx.get("loader")?.await();
    await this.modelProjectionReady?.();
    if (this.closed) return;
    this.ready = true;
    await this.write({ type: "ready", protocol: PROTOCOL, protocolVersion: PROTOCOL_VERSION,
      ...(this.workspaceExecution ? { workspaceExecutionVersion: 1 } : {}) });
  }

  onLine(line) {
    if (this.closed) return;
    if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
      this.fatal(bridgeError("DEEPSEEK_HARNESS_FRAME_TOO_LARGE", "Bridge input exceeds its limit"));
      return;
    }
    let message;
    try { message = JSON.parse(line); } catch {
      this.fatal(bridgeError("DEEPSEEK_HARNESS_FRAME_INVALID", "Bridge input is malformed JSON"));
      return;
    }
    if (message?.type === "server_response") {
      this.onServerResponse(message);
      return;
    }
    if (message?.type === "request" && ["model/generate", "model/cancel"].includes(message.command)) {
      void this.onRequest(message).catch(error => this.fatal(error));
      return;
    }
    this.requestChain = this.requestChain.then(() => this.onRequest(message), () => this.onRequest(message));
    this.requestChain.catch((error) => this.fatal(error));
  }

  async onRequest(message) {
    if (!plain(message) || message.type !== "request" || !safeString(message.id, 256)
      || !safeString(message.command, 128) || !plain(message.params || {})) {
      throw bridgeError("DEEPSEEK_HARNESS_REQUEST_INVALID", "Bridge request is invalid");
    }
    try {
      const data = await this.dispatch(message.command, message.params || {});
      await this.write({
        type: "response",
        id: message.id,
        command: message.command,
        success: true,
        data: data ?? {},
      });
      if (message.command === "turn/start") {
        await this.releaseAcceptedTurn(message.params.remoteSessionId, message.params.turnId);
      } else if (message.command === "shutdown") {
        queueMicrotask(() => this.onInputClosed());
      }
    } catch (error) {
      await this.write({
        type: "response",
        id: message.id,
        command: message.command,
        success: false,
        error: serializeError(error),
      });
    }
  }

  dispatch(command, params) {
    switch (command) {
      case "models/list": return this.modelsList();
      case "commands/list": return this.commandsList(params);
      case "auth/read": return this.authRead(params);
      case "quota/read": return this.quotaRead(params);
      case "model/generate": return this.generateModelOnly(params);
      case "model/describe": return this.describeModel(params);
      case "model/resolve": {
        if (Object.hasOwn(params, "model")) return this.resolveExplicitModel(params);
        if (Object.keys(params).length) throw bridgeError("MODEL_RESOLUTION_INVALID", "Invalid model discovery request");
        const selection = this.ctx.agentDefaultModel.currentSelection();
        if (!safeString(selection?.provider, 128) || !safeString(selection?.model, 512)) {
          throw bridgeError("RUNTIME_MODEL_UNAVAILABLE", "Model unavailable");
        }
        return { model: modelRef(selection), provider: selection.provider };
      }
      case "model/cancel": {
        if (!safeString(params.operationId, 256)) throw bridgeError("MODEL_ONLY_INVALID", "Invalid model operation");
        this.modelRequests.get(params.operationId)?.abort();
        return {};
      }
      case "session/start": return this.sessionStart(params);
      case "session/resume": return this.sessionResume(params);
      case "session/read": return this.sessionRead(params);
      case "session/delete": return this.sessionDelete(params);
      case "turn/start": return this.turnStart(params);
      case "turn/steer": return this.turnSteer(params);
      case "turn/interrupt": return this.turnInterrupt(params);
      case "shutdown": return this.shutdown();
      default: throw bridgeError("DEEPSEEK_HARNESS_COMMAND_UNSUPPORTED", "Bridge command is unsupported");
    }
  }

  async resolveExplicitModel(params) {
    if (Object.keys(params).some(key => !["model", "operationId"].includes(key))
      || !safeString(params.model, 512) || !safeString(params.operationId, 256)
      || this.modelRequests.size >= 4 || this.modelRequests.has(params.operationId)) {
      throw bridgeError("MODEL_RESOLUTION_INVALID", "Invalid model discovery request");
    }
    const selection = parseModelRef(params.model);
    if (!selection || typeof this.ctx.llm.resolveModelInfo !== "function") {
      throw bridgeError("RUNTIME_MODEL_UNAVAILABLE", "Model unavailable");
    }
    const controller = new AbortController(); this.modelRequests.set(params.operationId, controller);
    const timer = setTimeout(() => controller.abort(), 3500);
    try {
      // The native LLM API explicitly rejects aliases: it attests an exact
      // provider/model pair without dispatching a model request. Never rename
      // a requested route based on a catalog label or an unverified result.
      const info = await this.ctx.llm.resolveModelInfo(selection.provider, selection.model, controller.signal);
      if (controller.signal.aborted) throw bridgeError("MODEL_ONLY_CANCELED", "Model discovery canceled");
      if (info?.provider !== selection.provider || info?.id !== selection.model) throw new Error();
      return { model: modelRef(selection), provider: selection.provider };
    } catch {
      throw bridgeError(controller.signal.aborted ? "MODEL_ONLY_CANCELED" : "RUNTIME_MODEL_UNAVAILABLE", "Model unavailable");
    } finally { clearTimeout(timer); this.modelRequests.delete(params.operationId); }
  }

  async describeModel(params) {
    if (Object.keys(params).some(key => key !== "model")
      || params.model !== null && !safeString(params.model, 640)
      || typeof this.ctx.llm.resolveModelInfo !== "function" || typeof this.ctx.llm.prepareCall !== "function") {
      throw bridgeError("MODEL_ONLY_SETTINGS_UNAVAILABLE", "Model settings unavailable");
    }
    const selection = params.model ? parseModelRef(params.model) : this.ctx.agentDefaultModel.currentSelection();
    if (!safeString(selection?.provider, 128) || !safeString(selection?.model, 512)) {
      throw bridgeError("RUNTIME_MODEL_UNAVAILABLE", "Model unavailable");
    }
    try {
      const info = await this.ctx.llm.resolveModelInfo(selection.provider, selection.model, AbortSignal.timeout(4_000));
      if (info?.id !== selection.model) throw new Error();
      const capabilities = capabilitiesFromReasoning(info?.reasoning);
      if (!capabilities) throw new Error();
      return { model: modelRef(selection), provider: selection.provider, capabilities };
    } catch { throw bridgeError("MODEL_ONLY_SETTINGS_UNAVAILABLE", "Model settings unavailable"); }
  }

  async generateModelOnly(params) {
    if (!safeString(params.operationId, 256) || !safeString(params.prompt, 128 * 1024)
      || Object.keys(params).some(key => !["operationId", "prompt", "model", "streamText", "streamProgress", "settings", "secretSessionId"].includes(key))
      || params.secretSessionId !== undefined && !safeString(params.secretSessionId, 512)
      || (params.streamText !== undefined && typeof params.streamText !== "boolean")
      || (params.streamProgress !== undefined && typeof params.streamProgress !== "boolean")
      || params.settings !== undefined && (!plain(params.settings)
        || Object.keys(params.settings).some(key => key !== "reasoningEffort")
        || params.settings.reasoningEffort !== undefined && (typeof params.settings.reasoningEffort !== "string"
          || !/^[a-z][a-z0-9_-]{0,31}$/u.test(params.settings.reasoningEffort)))
      || this.modelRequests.size >= 4 || this.modelRequests.has(params.operationId)) {
      throw bridgeError("MODEL_ONLY_INVALID", "Invalid or duplicate model request");
    }
    const selection = params.model ? parseModelRef(params.model) : this.ctx.agentDefaultModel.currentSelection();
    if (!selection?.provider || !selection?.model) throw bridgeError("RUNTIME_MODEL_UNAVAILABLE", "Model unavailable");
    const controller = new AbortController();
    this.modelRequests.set(params.operationId, controller);
    let text = "", usage = null, finished = false;
    const timer = setTimeout(() => controller.abort(), 60 * 60_000);
    try {
      let call = { ...selection, maxTokens: 4096 }, prepared;
      if (params.settings) {
        if (typeof this.ctx.llm.prepareCall !== "function") {
          throw bridgeError("MODEL_ONLY_SETTINGS_UNAVAILABLE", "Model settings unavailable");
        }
        try {
          // The native SDK revalidates the exact effort and binds this call to
          // one adapter generation. A registry reload cannot change dispatch.
          prepared = await this.ctx.llm.prepareCall({ ...call, ...params.settings }, controller.signal);
          call = prepared.config;
        } catch { throw bridgeError("MODEL_ONLY_SETTINGS_UNAVAILABLE", "Model settings unavailable"); }
      }
      if (controller.signal.aborted) throw bridgeError("MODEL_ONLY_CANCELED", "Model task canceled");
      // Direct LLM call: no Agent, MCP, tool registry, workspace or permission
      // preset is attached. Even a returned tool call cannot execute anything.
      const request = { ...call,
        ...(params.secretSessionId ? { sessionId: params.secretSessionId } : {}),
        messages: [userMessage(params.operationId, params.prompt, { kind: "plugin", plugin: name })],
        system: "Complete the supplied text task using only the provided data. Tools and external actions are unavailable. Return only the requested output.", tools: [],
        purpose: "compaction", signal: controller.signal };
      for await (const chunk of prepared ? prepared.stream(request) : this.ctx.llm.stream(request)) {
        if (chunk.type === "finish" && chunk.reason?.failure?.code === "SECRET_MODEL_PROJECTION_UNAVAILABLE") {
          throw bridgeError("SECRET_MODEL_PROJECTION_UNAVAILABLE", "SECRET_MODEL_PROJECTION_UNAVAILABLE");
        }
        if (chunk.type === "text-delta") text += chunk.text;
        if (Buffer.byteLength(text) > 32 * 1024) throw bridgeError("MODEL_ONLY_OUTPUT_TOO_LARGE", "Model output too large");
        if (chunk.type === "text-delta" && params.streamText === true) {
          await this.write({ type: "event", event: { known: true, method: "deepseek-harness/model_text",
            type: "model_text", operationId: params.operationId, delta: chunk.text } });
        }
        if (chunk.type === "reasoning-delta" && typeof chunk.text === "string" && chunk.text.length && params.streamProgress === true) {
          await this.write({ type: "event", event: { known: true, method: "deepseek-harness/model_progress",
            type: "model_progress", operationId: params.operationId } });
        }
        if (chunk.type === "usage") usage = normalizeUsage(chunk.usage);
        if (chunk.type === "tool-call-delta") throw bridgeError("MODEL_ONLY_OUTPUT_TOOL_CALL", "Unexpected tool call");
        if (chunk.type === "finish") {
          const kind = chunk.reason?.kind;
          if (controller.signal.aborted || ["aborted", "interrupted", "disposed"].includes(kind)) {
            throw bridgeError("MODEL_ONLY_CANCELED", "Model task canceled");
          }
          // DSH maps a normal stop with zero content blocks to EMPTY_RESPONSE.
          // Keep all other provider failures eligible for a later retry.
          if (kind === "error" && chunk.reason.failure?.code === "EMPTY_RESPONSE") {
            throw bridgeError("MODEL_ONLY_OUTPUT_EMPTY", "Model output empty");
          }
          if (chunk.reason?.failure || kind === "error") throw bridgeError("MODEL_ONLY_FAILED", "Model provider failed");
          if (kind === "tool-calls") throw bridgeError("MODEL_ONLY_OUTPUT_TOOL_CALL", "Unexpected tool call");
          if (["length", "max-tokens"].includes(kind)) throw bridgeError("MODEL_ONLY_OUTPUT_TOO_LARGE", "Model output truncated");
          finished = kind === "stop";
        }
      }
      if (!finished) throw bridgeError("MODEL_ONLY_FAILED", "Model stream incomplete");
      if (!text.trim()) throw bridgeError("MODEL_ONLY_OUTPUT_EMPTY", "Model output empty");
      return { text, usage, provider: selection.provider, model: modelRef(selection) };
    } finally { clearTimeout(timer); controller.abort(); this.modelRequests.delete(params.operationId); }
  }

  async resolveModelDetails(providerId, modelId, fallbackReasoning) {
    let info = null;
    if (typeof this.ctx.llm.resolveModelInfo === "function") {
      try {
        const resolved = await this.ctx.llm.resolveModelInfo(providerId, modelId, AbortSignal.timeout(4_000));
        if (resolved?.id === modelId) info = resolved;
      } catch { /* Fall back to catalog entry metadata when exact lookup is unavailable. */ }
    }
    const capabilities = capabilitiesFromReasoning(info?.reasoning ?? fallbackReasoning)
      ?? { thinkingOptions: [], thinkingDefault: null, fastTier: null };
    const contextWindow = Number.isSafeInteger(info?.context?.contextWindow) && info.context.contextWindow > 0
      ? info.context.contextWindow : null;
    return { capabilities, contextWindow };
  }

  async modelsList() {
    const providers = this.ctx.llm.listProviders();
    const selected = this.ctx.agentDefaultModel.currentSelection();
    const models = [];
    for (const provider of providers) {
      const listed = await this.ctx.llm.listModels(provider.id);
      const details = await Promise.all(
        listed.map((model) => this.resolveModelDetails(provider.id, model.id, model.reasoning)),
      );
      for (let index = 0; index < listed.length; index += 1) {
        const model = listed[index];
        const detail = details[index];
        const contextWindow = Number.isSafeInteger(model.context?.contextWindow) && model.context.contextWindow > 0
          ? model.context.contextWindow : detail.contextWindow;
        models.push({
          model: `${provider.id}/${model.id}`,
          provider: provider.id,
          modelId: model.id,
          displayName: model.name || `${provider.id}/${model.id}`,
          description: model.description || provider.name || provider.id,
          input: Array.isArray(model.inputModalities) ? [...model.inputModalities] : ["text"],
          isDefault: provider.id === selected.provider && model.id === selected.model,
          contextWindow,
          capabilities: detail.capabilities,
        });
      }
    }
    if (!models.some((model) => model.isDefault)) {
      const detail = await this.resolveModelDetails(selected.provider, selected.model, undefined);
      models.unshift({
        model: modelRef(selected),
        provider: selected.provider,
        modelId: selected.model,
        displayName: selected.model,
        description: selected.provider,
        input: ["text"],
        isDefault: true,
        contextWindow: detail.contextWindow,
        capabilities: detail.capabilities,
      });
    }
    return { models };
  }

  commandsList(params) {
    const record = params.remoteSessionId == null ? null : this.sessions.get(params.remoteSessionId);
    if (params.remoteSessionId != null && !safeString(params.remoteSessionId, 256)) {
      throw bridgeError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek session id is invalid");
    }
    // ScopedLayers explicitly supports undefined as the global registry view;
    // draft discovery must not create a persisted conversation or run inference.
    return { commands: this.ctx.commands.list(record?.agent), scoped: !!record };
  }

  async accountQuotaScope(account) {
    try {
      const session = await account?.getPlatformSession?.();
      if (safeString(session?.origin, 512) && safeString(session.accountId, 256)) {
        return crypto.createHash("sha256").update(JSON.stringify([
          "shoggoth-oauth-quota", "deepseek-harness", session.origin, session.accountId,
        ])).digest("hex");
      }
    } catch { /* This SDK may not supply an account identity. */ }
    return undefined;
  }

  async platformQuotaAccount() {
    const account = this.ctx.get("deepseekAccount");
    return typeof account?.getBalance === "function" && (await account.getState?.())?.status === "credential-stored"
      ? account : null;
  }

  async officialQuotaCredential() {
    if (this.ctx.agentDefaultModel?.currentSelection()?.provider !== "deepseek-official") return null;
    const config = this.ctx.get("settings")?.get?.("llm-deepseek");
    if (!plain(config) || config.apiKey != null) return null;
    const env = this.ctx.get("launchEnvironment");
    const baseURL = config.baseURL
      ?? (env ? env.get("DEEPSEEK_BASE_URL")?.value : process.env.DEEPSEEK_BASE_URL)
      ?? DEEPSEEK_API_ORIGIN;
    // This key belongs to the Harness's active official route. Never send a
    // credential configured for a custom endpoint to the balance API.
    if (typeof baseURL !== "string" || ![DEEPSEEK_API_ORIGIN, DEEPSEEK_API_ORIGIN + "/",
      DEEPSEEK_API_ORIGIN + "/v1", DEEPSEEK_API_ORIGIN + "/v1/"].includes(baseURL)) return null;
    const ref = config.apiKeyEnv ?? "DEEPSEEK_API_KEY";
    if (!safeString(ref, 256)) return null;
    const credential = await this.ctx.credentials.resolve?.(ref);
    const key = credential?.value;
    if (!safeString(key, 4096) || /[^\x21-\x7e]/u.test(key)) return null;
    const quotaScope = crypto.createHash("sha256").update(JSON.stringify([
      "shoggoth-oauth-quota", "deepseek-harness-api-key", DEEPSEEK_API_ORIGIN, key,
    ])).digest("hex");
    return { key, quotaScope };
  }

  async apiKeyQuotaRead() {
    const credential = await this.officialQuotaCredential();
    if (!credential) return { status: "unsupported" };
    try {
      const response = await this.fetchBalance(DEEPSEEK_API_ORIGIN + "/user/balance", {
        method: "GET", redirect: "error", signal: AbortSignal.timeout(12_000),
        headers: { Authorization: `Bearer ${credential.key}`, Accept: "application/json" },
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        return { status: "unavailable" };
      }
      let size = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.byteLength;
        if (size > MAX_BALANCE_BYTES) return { status: "unavailable" };
        chunks.push(chunk);
      }
      const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (credential.quotaScope !== (await this.officialQuotaCredential())?.quotaScope
        || await this.platformQuotaAccount()) return { status: "unavailable" };
      const wallets = quotaWallets([
        [result?.balance_infos, "recharge", "topped_up_balance"],
        [result?.balance_infos, "bonus", "granted_balance"],
      ]);
      return wallets.length ? { status: "available", wallets, quotaScope: credential.quotaScope } : { status: "unavailable" };
    } catch {
      return { status: "unavailable" };
    }
  }

  async authRead({ includeQuotaScope = false } = {}) {
    const descriptions = await Promise.all(
      AUTH_ENV_KEYS.map((key) => this.ctx.credentials.describe(key)),
    );
    const records = await this.ctx.credentials.listRecords();
    const credentialPresent = descriptions.some((description) => description?.configured === true)
      || records.length > 0;
    let quotaScope;
    if (includeQuotaScope && credentialPresent) {
      try {
        const account = await this.platformQuotaAccount();
        quotaScope = account ? await this.accountQuotaScope(account) : (await this.officialQuotaCredential())?.quotaScope;
      } catch { /* The account SDK is optional for other credential sources. */ }
    }
    return { authenticated: credentialPresent, credentialPresent, ...(quotaScope ? { quotaScope } : {}) };
  }

  async quotaRead({ version }) {
    const account = await this.platformQuotaAccount();
    if (!account) return this.apiKeyQuotaRead();
    if (!safeString(version, 128)) return { status: "unavailable" };
    const quotaScope = await this.accountQuotaScope(account);
    const client = {
      version, locale: "en", timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60,
    };
    const [balance, profile] = await Promise.all([
      account.getBalance(client),
      typeof account.getProfile === "function" ? Promise.resolve().then(() => account.getProfile(client)).catch(() => null) : null,
    ]);
    if (balance?.status !== "ready" || quotaScope !== await this.accountQuotaScope(account)) return { status: "unavailable" };

    const wallets = quotaWallets([[balance.value, "recharge", "balance"], [balance.bonusWallets, "bonus", "balance"]]);
    const identity = profile?.status === "ready" ? profile.value : null;
    const accountName = [identity?.name, identity?.contact].find(value => safeString(value, 254) && value.trim());
    return wallets.length ? { status: "available", wallets, ...(accountName ? { accountName } : {}),
      ...(quotaScope ? { quotaScope } : {}) } : { status: "unsupported" };
  }

  validateSessionParams(params) {
    if (!safeString(params.remoteSessionId, 256) || !safeString(params.cwd, 4096)
      || !path.isAbsolute(params.cwd)
      || !safeString(params.developerInstructions ?? "", 1024 * 1024, true)) {
      throw bridgeError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek session input is invalid");
    }
    const selection = params.model == null
      ? this.ctx.agentDefaultModel.currentSelection() : parseModelRef(params.model);
    const permissionMode = params.permissionMode || "workspace-write";
    if (!selection) {
      throw bridgeError("RUNTIME_MODEL_UNAVAILABLE", "DeepSeek model reference is invalid");
    }
    if (!["workspace-write", "danger-full-access"].includes(permissionMode)) {
      throw bridgeError("RUNTIME_PERMISSION_POLICY_INVALID", "DeepSeek permission mode is invalid");
    }
    return {
      remoteSessionId: params.remoteSessionId,
      cwd: params.cwd,
      developerInstructions: params.developerInstructions || "",
      selection,
      permissionMode,
    };
  }

  setupAgent(agentCtx, developerInstructions) {
    if (!agentCtx.systemPrompt || typeof agentCtx.systemPrompt.section !== "function"
      || typeof agentCtx.systemPrompt.variable !== "function") {
      throw bridgeError(
        "DEEPSEEK_HARNESS_API_INCOMPATIBLE",
        "DeepSeek system prompt API is unavailable",
      );
    }
    let turnInstructions = "";
    let turnReasoningEffort;
    // DSH expands section templates, but never scans a substituted value again.
    // Host rules and credential references are literal text, not DSH variables.
    agentCtx.systemPrompt.variable("shoggoth_developer_instructions", () =>
      [developerInstructions, turnInstructions].filter(Boolean).join("\n\n"));
    agentCtx.systemPrompt.section({
      name: "shoggoth:developer-instructions",
      order: 0,
      // DSH permits one complete prompt and rejects duplicate registrations.
      // Evaluate the current turn inside that one section on every assembly.
      text: "{{shoggoth_developer_instructions}}",
      complete: true,
    });
    if (typeof agentCtx.on === "function") {
      // Apply the current turn's explicit reasoningEffort, or clear any
      // persisted effort on `null` so the adapter resolves its own default.
      agentCtx.on("agent/request", async (_payload, next) => {
        const resolved = await next();
        if (turnReasoningEffort === undefined) return resolved;
        const { reasoningEffort: _inheritedEffort, ...withoutInheritedEffort } = resolved;
        return {
          ...withoutInheritedEffort,
          ...(turnReasoningEffort === null ? {} : { reasoningEffort: turnReasoningEffort }),
        };
      });
    }
    return {
      setTurnInstructions: (text) => { turnInstructions = text; },
      setTurnReasoningEffort: (effort) => { turnReasoningEffort = effort; },
    };
  }

  async createHandle(config, resume) {
    const agentOptions = { provider: config.selection.provider, model: config.selection.model };
    let setTurnInstructions;
    let setTurnReasoningEffort;
    const setup = (agentCtx) => {
      if (this.workspaceExecution) {
        if (typeof agentCtx.tools?.restrict !== "function" || typeof agentCtx.tools?.schemas !== "function"
          || typeof agentCtx.tools?.presentAs !== "function") {
          throw bridgeError("WORKSPACE_RUNTIME_GUARD_UNAVAILABLE", "DeepSeek's scoped native tool catalog is unavailable");
        }
        agentCtx.tools.presentAs("native");
        const names = agentCtx.tools.schemas().map(tool => tool.name)
          .filter(name => /^mcp__shoggoth__[A-Za-z0-9_-]+$/u.test(name));
        if (!names.includes("mcp__shoggoth__workspace_execute")) {
          throw bridgeError("WORKSPACE_RUNTIME_GUARD_UNAVAILABLE", "DeepSeek's managed workspace tool is unavailable");
        }
        agentCtx.tools.restrict({ allow: names });
      }
      ({ setTurnInstructions, setTurnReasoningEffort } = this.setupAgent(agentCtx, config.developerInstructions));
    };
    const handle = resume
      ? await this.ctx.agents.resume({
        resumeSessionId: config.remoteSessionId,
        agentOptions,
        setup,
      })
      : await this.ctx.agents.create({
        sessionId: config.remoteSessionId,
        meta: { cwd: config.cwd },
        agentOptions,
        setup,
      });
    const record = {
      handle,
      agent: handle.agent,
      setTurnInstructions,
      setTurnReasoningEffort,
      config,
      key: JSON.stringify([config.cwd, config.developerInstructions, config.selection]),
    };
    this.sessions.set(config.remoteSessionId, record);
    await this.ctx.permissionPresets.set(record.agent.session, config.permissionMode);
    return record;
  }

  async replaceHandle(config, resume) {
    const existing = this.sessions.get(config.remoteSessionId);
    const key = JSON.stringify([config.cwd, config.developerInstructions, config.selection]);
    if (existing?.key === key) return existing;
    if (existing) {
      await existing.agent.whenIdle();
      await this.ctx.sessions.flush(existing.agent.session);
      await existing.handle.dispose();
      this.sessions.delete(config.remoteSessionId);
      resume = true;
    }
    return this.createHandle(config, resume);
  }

  async sessionStart(params) {
    const config = this.validateSessionParams(params);
    const existing = this.sessions.get(config.remoteSessionId);
    if (existing) {
      await this.ctx.permissionPresets.set(existing.agent.session, config.permissionMode);
      return { remoteSessionId: config.remoteSessionId };
    }
    let resume = false;
    try {
      await this.ctx.sessionPersistence.inspect(config.remoteSessionId);
      resume = true;
    } catch (error) {
      if (!sessionNotFound(error, config.remoteSessionId)) throw error;
    }
    const record = await this.createHandle(config, resume);
    if (typeof this.ctx.sessionPersistence.ensureMaterialized === "function") {
      await this.ctx.sessionPersistence.ensureMaterialized(record.agent.session);
    } else {
      await this.ctx.sessions.flush(record.agent.session);
    }
    return { remoteSessionId: config.remoteSessionId };
  }

  async sessionResume(params) {
    const config = this.validateSessionParams(params);
    const record = await this.replaceHandle(config, true);
    await this.ctx.permissionPresets.set(record.agent.session, config.permissionMode);
    return { remoteSessionId: config.remoteSessionId };
  }

  async sessionRead(params) {
    if (!safeString(params.remoteSessionId, 256)) {
      throw bridgeError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek session id is invalid");
    }
    const live = this.sessions.get(params.remoteSessionId);
    if (live) await this.ctx.sessions.flush(live.agent.session);
    let inspection;
    try {
      inspection = await this.ctx.sessionPersistence.inspect(params.remoteSessionId);
    } catch (error) {
      if (!live || !sessionNotFound(error, params.remoteSessionId)) throw error;
      inspection = { meta: live.agent.session.header, events: [] };
    }
    return {
      remoteSessionId: params.remoteSessionId,
      createdAt: inspection.meta.createdAt,
      cwd: inspection.meta.cwd || null,
      eventCount: inspection.events.length,
    };
  }

  async sessionDelete(params) {
    if (!safeString(params.remoteSessionId, 256)) {
      throw bridgeError("RUNTIME_SESSION_PARAMS_INVALID", "DeepSeek session id is invalid");
    }
    const active = this.activeTurns.get(params.remoteSessionId);
    if (active) throw bridgeError("RUNTIME_SESSION_BUSY", "DeepSeek session is active");
    const live = this.sessions.get(params.remoteSessionId);
    let inspection;
    if (live) {
      await this.ctx.sessions.flush(live.agent.session);
      inspection = {
        meta: live.agent.session.header,
      };
      await live.handle.dispose();
      this.sessions.delete(params.remoteSessionId);
    } else {
      inspection = await this.ctx.sessionPersistence.inspect(params.remoteSessionId);
    }
    const location = this.ctx.sessionPersistence.locate(inspection.meta);
    if (!location || location.kind !== "jsonl" || !path.isAbsolute(location.path)) {
      throw bridgeError(
        "DEEPSEEK_HARNESS_SESSION_DELETE_FAILED",
        "DeepSeek session artifact cannot be deleted safely",
      );
    }
    const sessionsRoot = path.resolve(process.env.DSH_HOME, "sessions");
    const target = path.resolve(location.path);
    const relative = path.relative(sessionsRoot, target);
    if (relative === "" || relative === ".." || relative.startsWith(`..${path.sep}`)
      || path.isAbsolute(relative)) {
      throw bridgeError(
        "DEEPSEEK_HARNESS_SESSION_DELETE_FAILED",
        "DeepSeek session artifact escapes managed storage",
      );
    }
    try {
      const stat = fs.lstatSync(target);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error("unsafe file");
      fs.unlinkSync(target);
    } catch (error) {
      if (error?.code !== "ENOENT") {
        throw bridgeError(
          "DEEPSEEK_HARNESS_SESSION_DELETE_FAILED",
          "DeepSeek session artifact could not be deleted safely",
        );
      }
    }
    return {};
  }

  findOperation(events, operationId) {
    const messageId = stableUuid(`shoggoth-dsh-user:${operationId}`);
    const index = events.findIndex((event) => event.type === "user/message"
      && event.data?.id === messageId);
    if (index < 0) return null;
    let start = index;
    while (start > 0 && events[start].type !== "turn/start") start -= 1;
    let end = index;
    while (end < events.length && events[end].type !== "turn/end") end += 1;
    const selected = events.slice(start, Math.min(end + 1, events.length));
    return { messageId, events: selected };
  }

  async turnStart(params) {
    if (!safeString(params.remoteSessionId, 256) || !safeString(params.sessionId, 512)
      || !safeString(params.turnId, 512) || !safeString(params.operationId, 512)
      || !safeString(params.prompt, 1024 * 1024, true)
      || !safeString(params.context ?? "", 4 * 1024 * 1024, true)
      || !safeString(params.turnDeveloperInstructions ?? "", 1024 * 1024, true)
      || (params.reasoningEffort !== undefined && params.reasoningEffort !== null
        && (typeof params.reasoningEffort !== "string" || !EFFORT_ID_PATTERN.test(params.reasoningEffort)))) {
      throw bridgeError("RUNTIME_TURN_PARAMS_INVALID", "DeepSeek turn input is invalid");
    }
    const record = this.sessions.get(params.remoteSessionId);
    if (!record) throw bridgeError("RUNTIME_SESSION_NOT_FOUND", "DeepSeek session is not active");
    if (this.activeTurns.has(params.remoteSessionId)) {
      throw bridgeError("RUNTIME_SESSION_BUSY", "DeepSeek session is active");
    }
    // The host catalog and bridge can have different defaults. Use the limit
    // only for the model configured on this native session.
    const window = params.modelContext?.window;
    const contextWindow = Number.isSafeInteger(window) && window > 0 && record.config?.selection
      && params.modelContext.model === modelRef(record.config.selection) ? window : null;
    record.setTurnInstructions(params.turnDeveloperInstructions || "");
    record.setTurnReasoningEffort?.(params.reasoningEffort);
    if (params.prompt.trimStart().startsWith("/")) {
      return this.commandTurnStart(record, params, contextWindow);
    }
    await this.ctx.sessions.flush(record.agent.session);
    let replay = null;
    try {
      const inspection = await this.ctx.sessionPersistence.inspect(params.remoteSessionId);
      replay = this.findOperation(inspection.events, params.operationId);
    } catch (error) {
      if (!sessionNotFound(error, params.remoteSessionId)) throw error;
    }
    const active = {
      remoteSessionId: params.remoteSessionId,
      sessionId: params.sessionId,
      turnId: params.turnId,
      operationId: params.operationId,
      agent: record.agent,
      contextWindow,
      toolCalls: new Map(),
      accepting: true,
      buffered: [],
      settled: false,
      userMessageId: replay?.messageId || stableUuid(`shoggoth-dsh-user:${params.operationId}`),
      acceptanceReady: null,
      resolveAcceptanceReady: null,
    };
    if (replay) {
      this.activeTurns.set(params.remoteSessionId, active);
      queueMicrotask(() => {
        for (const event of replay.events) this.publishMappedEvent(active, event);
      });
      this.observeTurnIdle(active);
      return { turnId: params.turnId, replayed: true };
    }
    active.acceptanceReady = new Promise((resolve) => { active.resolveAcceptanceReady = resolve; });
    this.activeTurns.set(params.remoteSessionId, active);
    if (params.context) {
      record.agent.inject(userMessage(
        stableUuid(`shoggoth-dsh-context:${params.operationId}`),
        params.context,
        { kind: "plugin", plugin: "shoggoth-dynamic-context", form: "snapshot", sections: [] },
      ));
    }
    try {
      record.agent.followup(userMessage(active.userMessageId, params.prompt, { kind: "user" }));
      // An early native failure can end the turn before user/message exists.
      // Observe idle now and accept either the user record or the terminal
      // result, then flush before acknowledging the dispatch.
      this.observeTurnIdle(active);
      await active.acceptanceReady;
      await this.ctx.sessions.flush(record.agent.session);
    } catch (error) {
      if (this.activeTurns.get(params.remoteSessionId) === active) {
        this.activeTurns.delete(params.remoteSessionId);
      }
      throw error;
    }
    return { turnId: params.turnId, replayed: false };
  }

  commandTurnStart(record, params, contextWindow) {
    const name = /^\/([a-z0-9][a-z0-9._:-]*)(?:\s|$)/u.exec(params.prompt.trim())?.[1];
    if (!name || !this.ctx.commands.find(record.agent, name)) {
      throw bridgeError("RUNTIME_COMMAND_NOT_FOUND", "DeepSeek command is not available");
    }
    const active = {
      remoteSessionId: params.remoteSessionId, sessionId: params.sessionId,
      turnId: params.turnId, operationId: params.operationId,
      agent: record.agent, contextWindow, toolCalls: new Map(), accepting: true, buffered: [],
      settled: false, commandTurn: true, commandName: name, abortController: new AbortController(),
    };
    this.activeTurns.set(params.remoteSessionId, active);
    const publish = (event) => {
      const value = { known: true, method: "deepseek-harness/command", sessionId: active.sessionId, turnId: active.turnId, ...event };
      if (active.accepting) active.buffered.push(value);
      else void this.write({ type: "event", event: value }).catch((error) => this.fatal(error));
    };
    // Admit immediately to the existing run coordinator. It owns cancellation,
    // approvals and transcript persistence even when the command starts work.
    queueMicrotask(async () => {
      let status = "completed";
      try {
        if (params.context) record.agent.inject(userMessage(
          stableUuid(`shoggoth-dsh-context:${params.operationId}`), params.context,
          { kind: "plugin", plugin: "shoggoth-dynamic-context", form: "snapshot", sections: [] },
        ));
        const execution = await this.ctx.commands.execute(record.agent, params.prompt, [], active.abortController.signal);
        if (!execution) throw bridgeError("RUNTIME_COMMAND_NOT_FOUND", "DeepSeek command disappeared");
        await record.agent.whenIdle();
        await this.ctx.sessions.flush(record.agent.session);
        status = execution.result.kind === "error" ? "failed" : "completed";
        // A native lifecycle event precedes the persistence checkpoint. Only
        // expose its replacement receipt after this command has saved it.
        if (status === "completed" && active.pendingCompacted) publish(active.pendingCompacted);
        publish({ type: "text", itemId: `deepseek-harness-command-${params.turnId}`, text: execution.result.text || `/${name} completed.`, phase: "final_answer", delivery: "local" });
      } catch (error) {
        status = active.abortController.signal.aborted ? "interrupted" : "failed";
        publish({ type: "text", itemId: `deepseek-harness-command-${params.turnId}`, text: error.message || "Command failed", phase: "final_answer", delivery: "local" });
      } finally {
        if (active.abortController.signal.aborted) status = "interrupted";
        publish({ type: "complete", status,
          ...(name === "compact" && status === "failed" ? { errorCode: "RUNTIME_COMPACTION_FAILED" } : {}) });
        active.settled = true;
        if (!active.accepting && this.activeTurns.get(active.remoteSessionId) === active) this.activeTurns.delete(active.remoteSessionId);
      }
    });
    return { turnId: params.turnId, replayed: false };
  }

  async releaseAcceptedTurn(remoteSessionId, turnId) {
    const active = this.activeTurns.get(remoteSessionId);
    if (!active || active.turnId !== turnId) return;
    active.accepting = false;
    for (const event of active.buffered.splice(0)) await this.write({ type: "event", event });
    if (active.settled && this.activeTurns.get(remoteSessionId) === active) {
      this.activeTurns.delete(remoteSessionId);
    }
  }

  async turnSteer(params) {
    if (!safeString(params.remoteSessionId, 256) || !safeString(params.turnId, 512)
      || !safeString(params.message, 1024 * 1024)) {
      throw bridgeError("RUNTIME_TURN_PARAMS_INVALID", "DeepSeek steer input is invalid");
    }
    const active = this.activeTurns.get(params.remoteSessionId);
    if (!active || active.turnId !== params.turnId || active.settled) {
      throw bridgeError("RUNTIME_TURN_NOT_ACTIVE", "DeepSeek turn is not active");
    }
    active.agent.steer(userMessage(
      stableUuid(`shoggoth-dsh-steer:${params.operationId || crypto.randomUUID()}`),
      params.message,
      { kind: "user" },
    ));
    return { turnId: params.turnId };
  }

  async turnInterrupt(params) {
    if (!safeString(params.remoteSessionId, 256) || !safeString(params.turnId, 512)) {
      throw bridgeError("RUNTIME_TURN_PARAMS_INVALID", "DeepSeek interrupt input is invalid");
    }
    const active = this.activeTurns.get(params.remoteSessionId);
    if (!active) return {};
    if (active.turnId !== params.turnId) {
      throw bridgeError("RUNTIME_TURN_STALE", "DeepSeek turn is stale");
    }
    active.abortController?.abort();
    active.agent.cancel({ kind: "user" });
    await active.agent.whenIdle();
    await this.ctx.sessions.flush(active.agent.session);
    return {};
  }

  onSessionEvent(session, event) {
    const active = this.activeTurns.get(session.id);
    if (!active || active.settled) return;
    if (event.type === "turn/end"
      || (event.type === "user/message" && event.data?.id === active.userMessageId)) {
      active.resolveAcceptanceReady?.();
      active.resolveAcceptanceReady = null;
    }
    if (event.type === "tool/call") {
      active.toolCalls.set(event.data.callId, {
        name: event.data.name,
        arguments: event.data.arguments,
      });
    }
    this.publishMappedEvent(active, event);
  }

  publishMappedEvent(active, event) {
    const mapped = this.mapEvent(active, event);
    if (event.type === "turn/end") {
      try {
        const measure = this.ctx.get("tokenMeter")?.measure(active.agent.session);
        if (Number.isSafeInteger(measure?.totalTokens) && measure.totalTokens >= 0) mapped.unshift({
          known: true, type: "context_usage", method: "deepseek-harness/context_usage",
          sessionId: active.sessionId, turnId: active.turnId, contextUsage: {
            runtimeSessionId: active.sessionId, usedTokens: measure.totalTokens,
            contextWindow: active.contextWindow ?? null, quality: "estimated", source: "session_stats", observedAt: Date.now(),
          },
        });
      } catch { /* Optional meter failures cannot affect the completed turn. */ }
    }
    for (const item of mapped) {
      if (active.commandTurn && item.type === "complete") continue;
      if (active.commandTurn && item.type === "context_compacted") {
        active.pendingCompacted = item;
        continue;
      }
      if (active.accepting) active.buffered.push(item);
      else void this.write({ type: "event", event: item }).catch((error) => this.fatal(error));
    }
    if (event.type === "turn/end" && !active.commandTurn) {
      active.settled = true;
      if (!active.accepting && this.activeTurns.get(active.remoteSessionId) === active) {
        this.activeTurns.delete(active.remoteSessionId);
      }
    }
  }

  mapEvent(active, event) {
    const base = {
      known: true,
      sessionId: active.sessionId,
      turnId: active.turnId,
    };
    if (event.type === "command/run" && active.commandTurn && active.commandName === "compact"
      && event.data?.name === "compact" && safeString(event.data.commandId, 256)) {
      active.nativeCommandId = event.data.commandId;
      return [];
    }
    if (event.type.startsWith("compaction/")) {
      const data = event.data;
      if (!safeString(data?.compactionId, 256)) return [];
      if (event.type === "compaction/start") {
        // Manual events must belong to this exact command; ordinary turns may
        // carry the CLI's own automatic compaction without a source command.
        if (active.commandTurn && (active.commandName !== "compact"
          || !active.nativeCommandId || data.sourceCommandId !== active.nativeCommandId)) return [];
        active.nativeCompaction = { id: data.compactionId, sourceCommandId: data.sourceCommandId,
          turn: data.turn, summarized: false };
        return [{ ...base, method: "deepseek-harness/compaction_start", type: "status", status: "compacting" }];
      }
      const current = active.nativeCompaction;
      if (!current || current.id !== data.compactionId || current.sourceCommandId !== data.sourceCommandId) return [];
      if (event.type === "compaction/summary") {
        current.summarized = Array.isArray(data.summary)
          && data.summary.some(block => block?.type === "text" && typeof block.text === "string" && block.text.trim())
          && Array.isArray(data.shadowedSeqs) && data.shadowedSeqs.length > 0;
        return [];
      }
      if (event.type !== "compaction/end" || current.turn !== data.turn) return [];
      active.nativeCompaction = null;
      // No command text or summary text proves a replacement. A matching
      // successful native transaction does; failed/partial attempts stay failed.
      if (data.error !== undefined || !current.summarized) return [];
      let usedTokens = null;
      try {
        const measure = this.ctx.get("tokenMeter")?.measure(active.agent.session);
        if (Number.isSafeInteger(measure?.totalTokens) && measure.totalTokens >= 0) usedTokens = measure.totalTokens;
      } catch { /* Metering is optional; the transaction remains authoritative. */ }
      return [{ ...base, method: "deepseek-harness/compaction_end", type: "context_compacted", contextUsage: {
        runtimeSessionId: active.sessionId, usedTokens, contextWindow: active.contextWindow ?? null,
        quality: usedTokens === null ? "unknown" : "estimated", source: "session_stats", observedAt: Date.now(),
      } }];
    }
    if (event.type === "assistant/chunk") {
      const chunk = event.data?.chunk;
      const itemId = `deepseek-harness-message-${active.turnId}-${event.data?.step || 0}`;
      if (chunk?.type === "text-delta" && safeString(chunk.text, MAX_TEXT_BYTES, true)) {
        return [{ ...base, method: "deepseek-harness/assistant_chunk", type: "text_delta", itemId, delta: chunk.text }];
      }
      if (chunk?.type === "reasoning-delta" && safeString(chunk.text, MAX_TEXT_BYTES, true)) {
        return [{
          ...base,
          method: "deepseek-harness/assistant_chunk",
          type: "reasoning_delta",
          itemId: `${itemId}-reasoning`,
          delta: chunk.text,
        }];
      }
      return [];
    }
    if (event.type === "assistant/message") {
      const output = [];
      const itemId = `deepseek-harness-message-${active.turnId}-${event.data?.step || 0}`;
      const text = messageText(event.data?.message);
      const reasoning = reasoningText(event.data?.message);
      if (reasoning) output.push({
        ...base,
        method: "deepseek-harness/assistant_message",
        type: "reasoning",
        itemId: `${itemId}-reasoning`,
        text: reasoning,
      });
      if (text) output.push({
        ...base,
        method: "deepseek-harness/assistant_message",
        type: "text",
        itemId,
        text,
        phase: event.data?.message?.content?.some(block => block?.type === "tool-call") ? "commentary" : "final_answer",
        delivery: "local",
      });
      if (event.data?.usage) {
        const source = event.data.message?.source || {};
        output.push({
          ...base,
          method: "deepseek-harness/usage",
          type: "usage",
          responseId: `deepseek-harness-response-${active.remoteSessionId}-${event.data?.turn || 0}-${event.data?.step || 0}`,
          provider: safeString(source.provider, 128) ? source.provider : null,
          model: safeString(source.model, 512) ? source.model : null,
          usage: normalizeUsage(event.data.usage),
        });
      }
      return output;
    }
    if (event.type === "tool/call") {
      return [{
        ...base,
        method: "deepseek-harness/tool_call",
        type: "tool_start",
        itemId: event.data.callId,
        toolCallId: event.data.callId,
        tool: {
          kind: "function",
          name: event.data.name,
          status: "in_progress",
          input: event.data.arguments,
        },
      }];
    }
    if (event.type === "tool/result") {
      const callId = event.data?.message?.source?.callId;
      const call = active.toolCalls.get(callId);
      const preview = toolResultPreview(event);
      return [{
        ...base,
        method: "deepseek-harness/tool_result",
        type: "tool_result",
        itemId: callId,
        toolCallId: callId,
        ...toolResultOriginal(event, preview),
        tool: {
          kind: "function",
          name: call?.name || "tool",
          status: event.data.error ? "failed" : "completed",
          success: !event.data.error,
          output: preview.text,
          errorCode: event.data.error?.code,
        },
      }];
    }
    if (event.type === "turn/end") {
      const status = turnStatus(event.data?.reason);
      const error = event.data?.reason?.error;
      return [{
        ...base,
        method: "deepseek-harness/turn_end",
        type: "complete",
        status,
        ...(status === "failed" ? { errorCode: turnErrorCode(error), failure: protocolFailure(error) } : {}),
      }];
    }
    return [];
  }

  observeTurnIdle(active) {
    void Promise.resolve().then(() => active.agent.whenIdle())
      .then(() => this.ensureTurnSettled(active))
      .catch((error) => this.failTurn(active, error))
      .catch((error) => this.fatal(error));
  }

  async ensureTurnSettled(active) {
    if (active.settled) return;
    await this.ctx.sessions.flush(active.agent.session);
    if (!active.settled) {
      await this.failTurn(active, bridgeError(
        "DEEPSEEK_HARNESS_TURN_INCOMPLETE",
        "DeepSeek became idle without a durable turn end",
      ));
    }
  }

  async failTurn(active, error) {
    if (active.settled) return;
    active.settled = true;
    active.resolveAcceptanceReady?.();
    active.resolveAcceptanceReady = null;
    if (!active.accepting && this.activeTurns.get(active.remoteSessionId) === active) {
      this.activeTurns.delete(active.remoteSessionId);
    }
    const event = {
      known: true,
      method: "deepseek-harness/error",
      type: "complete",
      sessionId: active.sessionId,
      turnId: active.turnId,
      status: "failed",
      errorCode: turnErrorCode(error),
      failure: protocolFailure(error),
    };
    if (active.accepting) active.buffered.push(event);
    else await this.write({ type: "event", event });
  }

  async onApprovalRequest(request) {
    const active = request?.agent ? this.activeTurns.get(request.agent.id) : null;
    if (!active || active.settled) return "unavailable";
    if (this.workspaceExecution && /^mcp__shoggoth__[A-Za-z0-9_-]+$/u.test(request.toolName || "")) {
      return "allowed-once"; // Authentication and product confirmation remain in Shoggoth's MCP controller.
    }
    const call = request.callId ? active.toolCalls.get(request.callId) : null;
    const fileChange = WRITE_TOOL_PATTERN.test(request.toolName || "")
      && !SHELL_TOOL_PATTERN.test(request.toolName || "");
    const cwd = active.agent?.session?.header?.cwd || process.cwd();
    const method = fileChange
      ? "item/fileChange/requestApproval" : "item/commandExecution/requestApproval";
    // Structured tool and arguments let Shoggoth describe the request; a reason is
    // only sent when DSH gave one.
    const toolName = typeof request.toolName === "string" && request.toolName ? request.toolName : undefined;
    let toolInput;
    try { toolInput = JSON.parse(call?.arguments || "null"); } catch {}
    if (!toolInput || typeof toolInput !== "object" || Array.isArray(toolInput)) toolInput = undefined;
    const reason = typeof request.reason === "string" && request.reason ? request.reason : undefined;
    const described = { ...(toolName ? { toolName } : {}), ...(toolInput ? { toolInput } : {}),
      ...(reason ? { reason } : {}) };
    const params = method === "item/fileChange/requestApproval"
      ? {
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: request.callId,
        grantRoot: cwd,
        ...described,
        sessionApprovalAvailable: true,
      }
      : {
        sessionId: active.sessionId,
        turnId: active.turnId,
        itemId: request.callId,
        command: commandFromToolCall(call) || `${request.toolName}()`,
        cwd,
        ...described,
        sessionApprovalAvailable: true,
      };
    try {
      const response = await this.serverRequest(method, params, request.signal);
      if (["accept", "acceptForSession"].includes(response?.decision)) return "allowed-once";
      return response?.decision === "cancel" ? "cancelled" : "rejected";
    } catch {
      return request.signal?.aborted ? "cancelled" : "unavailable";
    }
  }

  async onUserQuestionsRequest(request) {
    const active = request?.agent ? this.activeTurns.get(request.agent.id) : null;
    if (!active || active.settled) throw bridgeError("ASK_UNAVAILABLE", "User input is unavailable");
    const properties = {};
    const required = [];
    for (const question of request.questions || []) {
      if (!safeString(question.id, 128) || !safeString(question.question, 4096)) continue;
      const labels = Array.isArray(question.options)
        ? question.options.map((option) => option?.label).filter((label) => safeString(label, 1024)) : [];
      properties[question.id] = question.multiSelect
        ? { type: "array", title: question.question, items: labels.length ? { type: "string", enum: labels } : { type: "string" } }
        : { type: "string", title: question.question, ...(labels.length ? { enum: labels } : {}) };
      required.push(question.id);
    }
    const response = await this.serverRequest("mcpServer/elicitation/request", {
      sessionId: active.sessionId,
      turnId: active.turnId,
      serverName: "deepseek-harness",
      mode: "form",
      message: "DeepSeek 需要补充信息",
      requestedSchema: { type: "object", properties, required },
    }, request.signal);
    if (response?.action !== "accept" || !plain(response.content)) {
      throw bridgeError("ASK_CANCELLED", "User cancelled the question");
    }
    return {
      answers: (request.questions || []).map((question) => {
        const value = response.content[question.id];
        const selected = Array.isArray(value)
          ? value.filter((item) => typeof item === "string")
          : typeof value === "string" ? [value] : [];
        return { id: question.id, selected };
      }),
    };
  }

  serverRequest(method, params, signal) {
    if (this.closed || signal?.aborted) {
      return Promise.reject(bridgeError("DEEPSEEK_HARNESS_REQUEST_ABORTED", "Bridge request was aborted"));
    }
    const id = `dsh-server-${++this.nextServerRequest}`;
    return new Promise((resolve, reject) => {
      const abort = () => {
        this.pendingServerRequests.delete(id);
        reject(bridgeError("DEEPSEEK_HARNESS_REQUEST_ABORTED", "Bridge request was aborted"));
      };
      if (signal) signal.addEventListener("abort", abort, { once: true });
      this.pendingServerRequests.set(id, { resolve, reject, signal, abort });
      this.write({ type: "server_request", id, method, params }).catch((error) => {
        this.pendingServerRequests.delete(id);
        if (signal) signal.removeEventListener("abort", abort);
        reject(error);
      });
    });
  }

  onServerResponse(message) {
    if (!safeString(message.id, 256) || typeof message.success !== "boolean") return;
    const pending = this.pendingServerRequests.get(message.id);
    if (!pending) return;
    this.pendingServerRequests.delete(message.id);
    if (pending.signal) pending.signal.removeEventListener("abort", pending.abort);
    if (message.success) pending.resolve(message.data);
    else pending.reject(bridgeError(
      safeString(message.error?.code, 128) ? message.error.code : "DEEPSEEK_HARNESS_SERVER_REQUEST_FAILED",
      safeString(message.error?.message, 4096)
        ? message.error.message : "Shoggoth rejected the Bridge request",
    ));
  }

  async shutdown() {
    for (const controller of this.modelRequests.values()) controller.abort();
    for (const active of [...this.activeTurns.values()]) {
      active.agent.cancel({ kind: "disposed" });
    }
    for (const record of [...this.sessions.values()]) {
      try { await record.handle.dispose(); } catch {}
    }
    this.sessions.clear();
    return {};
  }

  async write(value) {
    const frame = `${JSON.stringify(value)}\n`;
    const limit = value.type === "event" && value.event?.type === "tool_result"
      && value.event.method === "deepseek-harness/tool_result"
      ? Array.isArray(value.event.contextOutput) ? MAX_MEDIA_BYTES : MAX_RESULT_BYTES
      : MAX_LINE_BYTES;
    if (Buffer.byteLength(frame, "utf8") > limit) {
      throw bridgeError("DEEPSEEK_HARNESS_FRAME_TOO_LARGE", "Bridge output exceeds its limit");
    }
    this.writeChain = this.writeChain.then(() => new Promise((resolve, reject) => {
      process.stdout.write(frame, (error) => error ? reject(error) : resolve());
    }));
    return this.writeChain;
  }

  onInputClosed() {
    if (this.closed) return;
    this.closed = true;
    for (const pending of this.pendingServerRequests.values()) {
      pending.reject(bridgeError("DEEPSEEK_HARNESS_BRIDGE_CLOSED", "Bridge input closed"));
    }
    this.pendingServerRequests.clear();
    const exit = this.ctx.get("appExit");
    const ready = this.ctx.get("appReady");
    if (ready?.onReady) {
      ready.onReady(() => exit?.(0));
      return;
    }
    const entrypoint = process.env.SHOGGOTH_DSH_ENTRYPOINT;
    let currentEntrypoint = false;
    try {
      currentEntrypoint = path.isAbsolute(entrypoint || "")
        && fs.realpathSync(entrypoint) === fs.realpathSync(process.argv[1]);
    } catch {}
    // Older DSH launchers finish their HMR watchers after loader.await(). Wait
    // for the host-verified CLI entry module to finish booting before disposing
    // them. Embedded Bridge users retain the ordinary immediate exit path.
    if (currentEntrypoint) {
      import(pathToFileURL(entrypoint).href).then(() => exit?.(0), () => exit?.(1));
    } else exit?.(0);
  }

  fatal(error) {
    if (this.closed) return;
    this.closed = true;
    process.stderr.write(`shoggoth-dsh-bridge: ${serializeError(error).message}\n`);
    this.ctx.get("appExit")?.(1);
  }
}

export function apply(ctx) {
  new BridgeRuntime(ctx).start();
}
