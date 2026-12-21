"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { STORE_SCHEMA_VERSION } = require("./product-schema-version");
const { BUILTIN_CLI_AGENT_PROFILES } = require("./builtin-cli-profiles");
const {
  runtimeBinding,
  runtimeSessionRef,
  runtimeTurnRef,
  runtimeAttemptRef,
} = require("./runtime-adapter");
const {
  DEFAULT_RUNTIME_ACCOUNTS,
  SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
  validateRuntimeAccount,
} = require("./runtime-account");
const {
  BINDING_STATE_FIELDS,
  PROJECTED_RUNTIME_FIELDS,
  MAX_AGENT_RUNTIME_BINDINGS,
  MAX_BINDING_OPERATIONS,
  bindingError,
  bindingId,
  runtimeProfileIdForBinding,
  validBindingModel,
  validateAgentRuntimeBinding,
  validateBindingState,
  withInitialBinding,
  projectProfile,
  runtimeModelProfile,
  profileToDisk,
  profileWithoutBindingState,
} = require("./agent-runtime-binding");

const READABLE_PRODUCT_SCHEMA_VERSIONS = Object.freeze([15, 16, STORE_SCHEMA_VERSION]);
const DEFAULT_AGENT_PROFILE_UUID = "f8a76c25-bd49-4c12-9d63-7b7d1eb1d0a4";
const DEFAULT_AGENT_PROFILE_ID = DEFAULT_AGENT_PROFILE_UUID;
const DEFAULT_AGENT_BACKEND_ID = "shoggoth";
const DEFAULT_AGENT_RUNTIME = "codex";
const DEFAULT_AGENT_ID = `shoggoth-${DEFAULT_AGENT_PROFILE_UUID}`;
const DEFAULT_RUNTIME_PROFILE_ID = DEFAULT_AGENT_ID;
const MAX_REGISTERED_SENSITIVE_VALUES = 1024;
const MAX_REGISTERED_SENSITIVE_VALUE_BYTES = 64 * 1024;
const MIN_REGISTERED_SENSITIVE_VALUE_BYTES = 8;
const APPROVAL_POLICIES = new Set(["untrusted", "on-failure", "on-request", "never"]);
const SANDBOX_POLICIES = new Set(["read-only", "workspace-write", "danger-full-access"]);
const SNAPSHOT_FIELDS = Object.freeze([
  "schemaVersion",
  "lastSeq",
  "modelProviders",
  "runtimeAccounts",
  "runtimeAccountTombstones",
  "agentProfiles",
  "workRuns",
  "runNotes",
  "mcpToolCalls",
  "checksum",
]);
const AGENT_PROFILE_FIELDS = Object.freeze([
  "id",
  "backendId",
  "agentId",
  "name",
  "runtime",
  "runtimeProfileId",
  "runtimeAccountId",
  "providerRef",
  "defaultModel",
  "defaultCwd",
  "permissionPolicy",
  "concurrency",
  "isDefault",
  "enabled",
  "createdAt",
  "updatedAt",
]);
const BINDING_AGENT_PROFILE_FIELDS = Object.freeze([
  ...AGENT_PROFILE_FIELDS.filter((field) => !PROJECTED_RUNTIME_FIELDS.includes(field)),
  ...BINDING_STATE_FIELDS,
]);
const WORK_RUN_FIELDS = Object.freeze([
  "id",
  "source",
  "sourceId",
  "idempotencyKey",
  "profileId",
  "workspace",
  "status",
  "contextSnapshotId",
  "runtimeSessionRef",
  "runtimeTurnRef",
  "runtimeAttemptRef",
  "eventSeq",
  "waitingRequestId",
  "startedAt",
  "finishedAt",
  "resultSummary",
  "errorCode",
  "retryOf",
]);
const RUN_NOTE_FIELDS = Object.freeze([
  "id",
  "runId",
  "profileId",
  "kind",
  "cardId",
  "body",
  "percent",
  "createdAt",
]);
const MCP_TOOL_CALL_FIELDS = Object.freeze([
  "id",
  "profileId",
  "callId",
  "name",
  "fingerprint",
  "operationId",
  "binding",
  "createdAt",
  "status",
  "result",
]);
const RUN_NOTE_KINDS = new Set(["note", "progress"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const RUNTIME_ACCOUNT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const DEFAULT_RUNTIME_ACCOUNT_IDS = new Set(DEFAULT_RUNTIME_ACCOUNTS.map((account) => account.id));
const BACKEND_ID_PATTERN = /^[a-z][a-z0-9-]{0,63}$/u;
const DEFAULT_MAX_RUN_NOTES = 10_000;
const DEFAULT_MAX_RUN_NOTES_PER_RUN = 1_000;
const MAX_RUN_NOTE_BODY_BYTES = 4096;
const DEFAULT_MAX_MCP_TOOL_CALLS = 4096;
const MAX_MCP_TOOL_CALL_RESULT_BYTES = 48 * 1024;
const DEFAULT_MAX_MCP_TOOL_RESULT_BYTES_TOTAL = 16 * 1024 * 1024;
const AGENT_LIFECYCLE_LEDGER_RETENTION_MS = 24 * 60 * 60 * 1000;
const SHA256_PATTERN = /^[a-f0-9]{64}$/u;
const MODEL_PROVIDER_FIELDS = Object.freeze([
  "id",
  "kind",
  "name",
  "baseUrl",
  "model",
  "credentialRef",
  "headers",
  "awsRegion",
  "awsProfile",
  "validationStatus",
]);
const MODEL_PROVIDER_KINDS = new Set([
  "chatgpt",
  "openai-api-key",
  "openrouter",
  "ollama",
  "lmstudio",
  "custom-responses",
  "amazon-bedrock",
]);
const MODEL_PROVIDER_VALIDATION_STATUSES = new Set([
  "unverified",
  "protocol_valid",
  "agent_compatible",
  "invalid",
]);
const CODEX_OWNED_CREDENTIAL_KINDS = new Set(["chatgpt", "amazon-bedrock"]);
const CUSTOM_ENDPOINT_PROVIDER_KINDS = new Set([
  "openrouter",
  "ollama",
  "lmstudio",
  "custom-responses",
]);
const FORBIDDEN_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
]);
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
const WORK_RUN_SOURCES = new Set([
  "chat",
  "kanban",
  "cron",
  "inspiration",
  "compaction",
  "proactive",
  "watch",
]);
const WORK_RUN_STATUSES = new Set([
  "queued",
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
  "completed",
  "failed",
  "canceled",
  "interrupted",
  "skipped",
]);
const ACTIVE_WORK_RUN_STATUSES = new Set([
  "starting",
  "running",
  "waiting_approval",
  "waiting_input",
]);
const HIGH_CONFIDENCE_SECRET_PATTERNS = Object.freeze([
  ["bearer", /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i],
  ["openai-key", /\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/],
  ["aws-access-key", /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/],
  ["private-key", /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----/],
  [
    "secret-assignment",
    /\b(?:[a-z0-9]+[_-])*(?:token|api[_-]?key|secret(?:[_-]access[_-]key)?|authorization)\s*[:=]\s*["']?[^\s"']{8,}/i,
  ],
]);

function storeError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function writeFully(fileSystem, fd, value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, "utf8");
  let offset = 0;
  while (offset < bytes.length) {
    const written = fileSystem.writeSync(fd, bytes, offset, bytes.length - offset, null);
    if (!Number.isSafeInteger(written) || written <= 0) {
      throw storeError("STORE_WRITE_FAILED", "ProductStore 文件写入未取得进展");
    }
    offset += written;
  }
}

function normalizedKey(key) {
  return String(key)
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function assertNoSensitiveFields(
  value,
  location = "payload",
  seen = new Set(),
  isRegisteredSensitiveValue = null,
) {
  if (typeof value === "string") {
    const match = HIGH_CONFIDENCE_SECRET_PATTERNS.find(([, pattern]) => pattern.test(value));
    if (match)
      throw storeError("STORE_SENSITIVE_VALUE", `拒绝持久化高置信 ${match[0]}: ${location}`);
    if (isRegisteredSensitiveValue?.(value)) {
      throw storeError("STORE_SENSITIVE_VALUE", `拒绝持久化已登记敏感值: ${location}`);
    }
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (seen.has(value)) throw storeError("STORE_INVALID_VALUE", `${location} 不能包含循环引用`);
  seen.add(value);
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      assertNoSensitiveFields(item, `${location}[${index}]`, seen, isRegisteredSensitiveValue);
    });
  } else {
    for (const [key, item] of Object.entries(value)) {
      const normalized = normalizedKey(key);
      // Durable onboarding binds only a one-way SHA-256 digest so a retry can prove
      // it supplied the same secret without persisting the secret itself. A
      // profile.bind call has no secret, but keeps the same durable binding
      // shape with an explicit null digest.
      const allowedSecretDigest =
        normalized === "secretdigest" &&
        (item === null || (typeof item === "string" && SHA256_PATTERN.test(item))) &&
        location.endsWith(".binding");
      if (
        !allowedSecretDigest &&
        (normalized.includes("token") ||
          normalized.includes("apikey") ||
          normalized.includes("authorization") ||
          normalized.includes("secret"))
      ) {
        throw storeError("STORE_SENSITIVE_FIELD", `拒绝持久化敏感字段: ${location}.${key}`);
      }
      assertNoSensitiveFields(item, `${location}.${key}`, seen, isRegisteredSensitiveValue);
    }
  }
  seen.delete(value);
}

function requireString(value, field, nullable = false) {
  if (nullable && value === null) return;
  if (typeof value !== "string" || value.length === 0) {
    throw storeError(
      "STORE_INVALID_RECORD",
      `${field} 必须是非空字符串${nullable ? "或 null" : ""}`,
    );
  }
}

function requireNullableTimestamp(value, field) {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw storeError("STORE_INVALID_RECORD", `${field} 必须是非负安全整数或 null`);
  }
}

function assertJsonRoundTripStable(value, location = "payload", seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value))
      throw storeError("STORE_INVALID_JSON", `${location} 必须是有限 JSON number`);
    return;
  }
  if (typeof value !== "object") {
    throw storeError("STORE_INVALID_JSON", `${location} 含不可持久化 JSON 值`);
  }
  if (seen.has(value)) throw storeError("STORE_INVALID_JSON", `${location} 含循环引用`);
  seen.add(value);
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (!Object.prototype.hasOwnProperty.call(value, index)) {
        throw storeError("STORE_INVALID_JSON", `${location} 不能包含 sparse array`);
      }
      assertJsonRoundTripStable(value[index], `${location}[${index}]`, seen);
    }
    if (
      Reflect.ownKeys(value).some(
        (key) => key !== "length" && !(typeof key === "string" && /^(0|[1-9][0-9]*)$/.test(key)),
      )
    ) {
      throw storeError("STORE_INVALID_JSON", `${location} 数组含非索引字段`);
    }
  } else {
    if (Object.getPrototypeOf(value) !== Object.prototype) {
      throw storeError("STORE_INVALID_JSON", `${location} 必须是 plain object`);
    }
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.some((key) => typeof key !== "string")) {
      throw storeError("STORE_INVALID_JSON", `${location} 不能包含 symbol key`);
    }
    for (const key of ownKeys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !("value" in descriptor)) {
        throw storeError(
          "STORE_INVALID_JSON",
          `${location}.${key} 必须是 enumerable data property`,
        );
      }
      assertJsonRoundTripStable(descriptor.value, `${location}.${key}`, seen);
    }
  }
  seen.delete(value);
}

function pickExact(record, fields, kind) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw storeError("STORE_INVALID_RECORD", `${kind} 必须是对象`);
  }
  const unknown = Object.keys(record).filter((key) => !fields.includes(key));
  if (unknown.length > 0) {
    throw storeError("STORE_INVALID_RECORD", `${kind} 含未知字段: ${unknown.join(", ")}`);
  }
  return Object.fromEntries(fields.map((field) => [field, clone(record[field] ?? null)]));
}

function validateAgentProfileShape(record, fields, allowInheritedConcurrency = false) {
  const profile = pickExact(record, fields, "AgentProfile");
  for (const field of ["id", "backendId", "agentId", "name", "runtime", "runtimeProfileId"]) {
    requireString(profile[field], `AgentProfile.${field}`);
  }
  if (fields.includes("runtimeAccountId")) {
    requireString(profile.runtimeAccountId, "AgentProfile.runtimeAccountId");
    if (!RUNTIME_ACCOUNT_ID_PATTERN.test(profile.runtimeAccountId)) {
      throw storeError("STORE_INVALID_RECORD", "AgentProfile.runtimeAccountId 无效");
    }
  }
  if (profile.backendId !== DEFAULT_AGENT_BACKEND_ID) {
    throw storeError("STORE_INVALID_RECORD", "AgentProfile.backendId 无效");
  }
  if (fields.includes("runtimeAccountId")) {
    try {
      runtimeBinding({
        runtime: profile.runtime,
        runtimeProfileId: profile.runtimeProfileId,
        runtimeAccountId: profile.runtimeAccountId,
      });
    } catch {
      throw storeError("STORE_INVALID_RECORD", "AgentProfile Runtime binding 无效");
    }
  } else if (
    !/^[a-z][a-z0-9-]{0,63}$/u.test(profile.runtime) ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(profile.runtimeProfileId)
  ) {
    throw storeError("STORE_INVALID_RECORD", "AgentProfile Runtime binding 无效");
  }
  for (const field of ["providerRef", "defaultModel", "defaultCwd"]) {
    requireString(profile[field], `AgentProfile.${field}`, true);
  }
  if (
    !profile.permissionPolicy ||
    typeof profile.permissionPolicy !== "object" ||
    Array.isArray(profile.permissionPolicy) ||
    Object.getPrototypeOf(profile.permissionPolicy) !== Object.prototype ||
    Object.keys(profile.permissionPolicy).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(profile.permissionPolicy, "approvalPolicy") ||
    !Object.prototype.hasOwnProperty.call(profile.permissionPolicy, "sandbox") ||
    !APPROVAL_POLICIES.has(profile.permissionPolicy.approvalPolicy) ||
    !SANDBOX_POLICIES.has(profile.permissionPolicy.sandbox)
  ) {
    throw storeError("STORE_INVALID_RECORD", "AgentProfile.permissionPolicy 无效");
  }
  const validLimit = (value, minimum) =>
    (allowInheritedConcurrency && value === null) ||
    (Number.isSafeInteger(value) && value >= minimum);
  if (
    !profile.concurrency ||
    typeof profile.concurrency !== "object" ||
    Array.isArray(profile.concurrency) ||
    Object.getPrototypeOf(profile.concurrency) !== Object.prototype ||
    Object.keys(profile.concurrency).length !== 2 ||
    !Object.hasOwn(profile.concurrency, "maxActive") ||
    !Object.hasOwn(profile.concurrency, "maxWorkspaceWrites") ||
    !validLimit(profile.concurrency.maxActive, 1) ||
    !validLimit(profile.concurrency.maxWorkspaceWrites, 0)
  ) {
    throw storeError("STORE_INVALID_RECORD", "AgentProfile.concurrency 无效");
  }
  if (typeof profile.isDefault !== "boolean" || typeof profile.enabled !== "boolean") {
    throw storeError("STORE_INVALID_RECORD", "AgentProfile flags 必须是 boolean");
  }
  requireNullableTimestamp(profile.createdAt, "AgentProfile.createdAt");
  requireNullableTimestamp(profile.updatedAt, "AgentProfile.updatedAt");
  assertNoSensitiveFields(profile);
  return profile;
}

function validateAgentProfile(record) {
  if (!Object.hasOwn(record || {}, "bindings"))
    return validateAgentProfileShape(record, AGENT_PROFILE_FIELDS, true);
  const bindingState = validateBindingState(record);
  const profile = validateAgentProfileShape(
    profileWithoutBindingState(projectProfile(record)),
    AGENT_PROFILE_FIELDS,
    true,
  );
  return { ...profile, ...bindingState };
}

function builtinRuntimeAccountBindingMatches(profile, account) {
  return profile.bindings.some(
    (binding) => binding.runtimeAccountId === account.id && binding.runtime === account.runtime,
  );
}

function runtimeAccountFromDisk(record, code, location) {
  try {
    return validateRuntimeAccount(record);
  } catch (error) {
    if (error?.code !== "RUNTIME_ACCOUNT_INVALID") throw error;
    throw storeError(code, `${location} 的 RuntimeAccount 无效: ${error.message}`);
  }
}

function agentProfileFromDisk(record, schemaVersion) {
  const canonical = pickExact(record, BINDING_AGENT_PROFILE_FIELDS, "AgentProfile");
  const state = validateBindingState(canonical);
  if (schemaVersion < 17 && state.bindings.some((binding) => binding.defaultModel !== undefined)) {
    throw storeError("STORE_INVALID_RECORD", "旧版 Binding 不包含默认模型");
  }
  const selected = state.bindings.find((binding) => binding.id === state.defaultBindingId);
  return {
    profile: validateAgentProfile({
      ...canonical,
      runtime: selected.runtime,
      runtimeProfileId: selected.runtimeProfileId,
      runtimeAccountId: selected.runtimeAccountId,
    }),
  };
}

function byteLengthWithin(value, max) {
  return Buffer.byteLength(value, "utf8") <= max;
}

function isWellFormedUnicode(value) {
  for (let index = 0; index < value.length; index += 1) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index += 1;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      return false;
    }
  }
  return true;
}

function validateModelProvider(record) {
  const hasModels = Object.prototype.hasOwnProperty.call(record || {}, "models");
  const hasRevision = Object.hasOwn(record || {}, "revision");
  const provider = pickExact(
    record,
    [
      ...MODEL_PROVIDER_FIELDS,
      ...(hasModels ? ["models"] : []),
      ...(hasRevision ? ["revision"] : []),
    ],
    "ModelProvider",
  );
  if (hasRevision && (!Number.isSafeInteger(provider.revision) || provider.revision < 1)) {
    throw storeError("STORE_INVALID_RECORD", "ModelProvider.revision 无效");
  }
  for (const field of ["id", "kind", "name", "validationStatus"]) {
    requireString(provider[field], `ModelProvider.${field}`);
  }
  requireString(provider.model, "ModelProvider.model", true);
  if (
    hasModels &&
    (provider.kind !== "custom-responses" ||
      !Array.isArray(provider.models) ||
      provider.models.length === 0 ||
      provider.models.length > 500 ||
      new Set(provider.models).size !== provider.models.length ||
      !provider.models.includes(provider.model) ||
      provider.models.some(
        (model) =>
          typeof model !== "string" ||
          !model.trim() ||
          model !== model.trim() ||
          !isWellFormedUnicode(model) ||
          // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
          /[\u0000-\u001f\u007f]/u.test(model) ||
          Buffer.byteLength(model, "utf8") > 512,
      ))
  ) {
    throw storeError("STORE_INVALID_RECORD", "Custom ModelProvider.models 无效");
  }
  if (provider.id.length > 128 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(provider.id)) {
    throw storeError("STORE_INVALID_RECORD", "ModelProvider.id 必须是有界稳定 ID");
  }
  if (!MODEL_PROVIDER_KINDS.has(provider.kind)) {
    throw storeError("STORE_INVALID_RECORD", "ModelProvider.kind 不受支持");
  }
  if (!MODEL_PROVIDER_VALIDATION_STATUSES.has(provider.validationStatus)) {
    throw storeError("STORE_INVALID_RECORD", "ModelProvider.validationStatus 不受支持");
  }
  if (
    !byteLengthWithin(provider.name, 512) ||
    !isWellFormedUnicode(provider.name) ||
    (provider.model !== null &&
      (!byteLengthWithin(provider.model, 1024) || !isWellFormedUnicode(provider.model)))
  ) {
    throw storeError("STORE_INVALID_RECORD", "ModelProvider name/model 超出长度限制");
  }
  requireString(provider.baseUrl, "ModelProvider.baseUrl", true);
  if (CUSTOM_ENDPOINT_PROVIDER_KINDS.has(provider.kind)) {
    if (
      provider.baseUrl === null ||
      !byteLengthWithin(provider.baseUrl, 4096) ||
      !isWellFormedUnicode(provider.baseUrl) ||
      // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
      /[\u0000-\u001f\u007f]/u.test(provider.baseUrl)
    ) {
      throw storeError("STORE_INVALID_RECORD", "custom ModelProvider.baseUrl 无效");
    }
    let parsed;
    try {
      parsed = new URL(provider.baseUrl);
    } catch {
      throw storeError("STORE_INVALID_RECORD", "custom ModelProvider.baseUrl 无效");
    }
    if (
      !new Set(["http:", "https:"]).has(parsed.protocol) ||
      !parsed.hostname ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash
    ) {
      throw storeError("STORE_INVALID_RECORD", "custom ModelProvider.baseUrl 无效");
    }
  } else if (provider.baseUrl !== null) {
    throw storeError("STORE_INVALID_RECORD", "authority ModelProvider.baseUrl 必须为 null");
  }
  requireString(provider.credentialRef, "ModelProvider.credentialRef", true);
  if (
    provider.credentialRef !== null &&
    (provider.credentialRef.length > 128 ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(provider.credentialRef))
  ) {
    throw storeError("STORE_INVALID_RECORD", "ModelProvider.credentialRef 必须是 opaque ID");
  }
  if (CODEX_OWNED_CREDENTIAL_KINDS.has(provider.kind) && provider.credentialRef !== null) {
    throw storeError(
      "STORE_INVALID_RECORD",
      "该 ModelProvider kind 的凭据只能由 Codex/AWS authority 管理",
    );
  }
  requireString(provider.awsRegion, "ModelProvider.awsRegion", true);
  requireString(provider.awsProfile, "ModelProvider.awsProfile", true);
  if (provider.kind === "amazon-bedrock") {
    if (
      provider.awsRegion === null ||
      provider.awsRegion.length > 64 ||
      !/^[a-z]{2}(?:-[a-z0-9]+)+-[0-9]+$/u.test(provider.awsRegion)
    ) {
      throw storeError("STORE_INVALID_RECORD", "Amazon Bedrock awsRegion 无效");
    }
    if (
      provider.awsProfile !== null &&
      (provider.awsProfile.length > 128 ||
        !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u.test(provider.awsProfile))
    ) {
      throw storeError("STORE_INVALID_RECORD", "Amazon Bedrock awsProfile 无效");
    }
  } else if (provider.awsRegion !== null || provider.awsProfile !== null) {
    throw storeError("STORE_INVALID_RECORD", "非 Bedrock ModelProvider 不允许 AWS 字段");
  }
  if (provider.headers !== null) {
    if (
      typeof provider.headers !== "object" ||
      Array.isArray(provider.headers) ||
      Object.getPrototypeOf(provider.headers) !== Object.prototype ||
      Object.keys(provider.headers).length > 32
    ) {
      throw storeError(
        "STORE_INVALID_RECORD",
        "ModelProvider.headers 必须是最多 32 项的 plain object",
      );
    }
    for (const [name, value] of Object.entries(provider.headers)) {
      const normalized = normalizedKey(name);
      if (
        !HEADER_NAME_PATTERN.test(name) ||
        !byteLengthWithin(name, 128) ||
        !isWellFormedUnicode(name) ||
        FORBIDDEN_HEADER_NAMES.has(name.toLowerCase()) ||
        normalized.includes("apikey") ||
        normalized.includes("token") ||
        normalized.includes("secret") ||
        normalized.includes("credential") ||
        typeof value !== "string" ||
        !byteLengthWithin(value, 4096) ||
        !isWellFormedUnicode(value) ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
        /[\u0000-\u001f\u007f]/u.test(value)
      ) {
        throw storeError("STORE_INVALID_RECORD", "ModelProvider.headers 含非法或敏感 header");
      }
    }
  }
  assertNoSensitiveFields(provider);
  return provider;
}

function modelProviderFromDisk(record) {
  return validateModelProvider(record);
}

function modelProviderView(provider) {
  if (!provider) return null;
  const { revision: _revision, ...publicFields } = provider;
  return clone(publicFields);
}

function validateWorkRun(record, source = null) {
  const run = pickExact(record, WORK_RUN_FIELDS, "WorkRun");
  for (const field of ["id", "source", "sourceId", "idempotencyKey", "profileId", "status"]) {
    requireString(run[field], `WorkRun.${field}`);
  }
  requireString(run.contextSnapshotId, "WorkRun.contextSnapshotId", true);
  if (run.contextSnapshotId !== null && !/^ctx-[a-f0-9]{64}$/u.test(run.contextSnapshotId)) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.contextSnapshotId 无效");
  }
  if (
    !(source === null
      ? WORK_RUN_SOURCES.has(run.source)
      : source === "automation" && run.source === source) ||
    !WORK_RUN_STATUSES.has(run.status)
  ) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.source/status 不受支持");
  }
  if (
    run.workspace !== null &&
    (typeof run.workspace !== "string" || run.workspace.trim().length === 0)
  ) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.workspace 必须是非空路径字符串或 null");
  }
  for (const field of ["waitingRequestId", "resultSummary", "errorCode", "retryOf"])
    requireString(run[field], `WorkRun.${field}`, true);
  try {
    if (run.runtimeSessionRef !== null)
      run.runtimeSessionRef = runtimeSessionRef(
        {
          runtime: run.runtimeSessionRef.runtime,
          runtimeProfileId: run.runtimeSessionRef.runtimeProfileId,
          runtimeAccountId: run.runtimeSessionRef.runtimeAccountId,
        },
        run.runtimeSessionRef.sessionId,
      );
    if (run.runtimeTurnRef !== null)
      run.runtimeTurnRef = runtimeTurnRef(
        {
          runtime: run.runtimeTurnRef.runtime,
          runtimeProfileId: run.runtimeTurnRef.runtimeProfileId,
          runtimeAccountId: run.runtimeTurnRef.runtimeAccountId,
        },
        run.runtimeTurnRef.sessionId,
        run.runtimeTurnRef.turnId,
      );
    if (run.runtimeAttemptRef !== null) {
      const { runtime, runtimeProfileId, runtimeAccountId, ...attempt } = run.runtimeAttemptRef;
      run.runtimeAttemptRef = runtimeAttemptRef(
        { runtime, runtimeProfileId, runtimeAccountId },
        attempt,
      );
    }
  } catch {
    throw storeError("STORE_INVALID_RECORD", "WorkRun Runtime ref 无效");
  }
  if (
    run.runtimeTurnRef !== null &&
    (run.runtimeSessionRef === null ||
      run.runtimeTurnRef.runtime !== run.runtimeSessionRef.runtime ||
      run.runtimeTurnRef.runtimeProfileId !== run.runtimeSessionRef.runtimeProfileId ||
      run.runtimeTurnRef.runtimeAccountId !== run.runtimeSessionRef.runtimeAccountId ||
      run.runtimeTurnRef.sessionId !== run.runtimeSessionRef.sessionId)
  ) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.runtimeTurnRef 需要匹配 runtimeSessionRef");
  }
  if (
    run.runtimeAttemptRef !== null &&
    (run.status === "queued" ||
      (run.runtimeAttemptRef.dispatchState === "prepared" &&
        (run.runtimeSessionRef !== null || run.runtimeTurnRef !== null)) ||
      [run.runtimeSessionRef, run.runtimeTurnRef].some(
        (ref) =>
          ref !== null &&
          ["runtime", "runtimeProfileId", "runtimeAccountId", "sessionId"].some(
            (key) => ref[key] !== run.runtimeAttemptRef[key],
          ),
      ) ||
      (run.runtimeTurnRef !== null &&
        (run.runtimeAttemptRef.dispatchState !== "write_attempted" ||
          run.runtimeTurnRef.turnId !== run.runtimeAttemptRef.turnId)))
  ) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun attempt 与执行引用冲突");
  }
  if (!Number.isSafeInteger(run.eventSeq) || run.eventSeq < 1) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.eventSeq 必须是正安全整数");
  }
  requireNullableTimestamp(run.startedAt, "WorkRun.startedAt");
  requireNullableTimestamp(run.finishedAt, "WorkRun.finishedAt");
  const terminal = !ACTIVE_WORK_RUN_STATUSES.has(run.status) && run.status !== "queued";
  const waiting = run.status === "waiting_approval" || run.status === "waiting_input";
  if (
    run.status === "queued" &&
    (run.startedAt !== null || run.finishedAt !== null || run.waitingRequestId !== null)
  ) {
    throw storeError("STORE_INVALID_RECORD", "queued WorkRun 时间/等待字段无效");
  }
  if (
    ACTIVE_WORK_RUN_STATUSES.has(run.status) &&
    (run.startedAt === null || run.finishedAt !== null)
  ) {
    throw storeError("STORE_INVALID_RECORD", "active WorkRun 时间字段无效");
  }
  if ((waiting && run.waitingRequestId === null) || (!waiting && run.waitingRequestId !== null)) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.waitingRequestId 与 status 不匹配");
  }
  if (
    terminal &&
    (run.finishedAt === null || (run.startedAt !== null && run.finishedAt < run.startedAt))
  ) {
    throw storeError("STORE_INVALID_RECORD", "terminal WorkRun 时间字段无效");
  }
  const needsError = run.status === "failed" || run.status === "interrupted";
  if ((needsError && run.errorCode === null) || (!needsError && run.errorCode !== null)) {
    throw storeError("STORE_INVALID_RECORD", "WorkRun.errorCode 与 status 不匹配");
  }
  assertNoSensitiveFields(run);
  return run;
}

function workRunFromDisk(record, schemaVersion = STORE_SCHEMA_VERSION) {
  if (schemaVersion === 15) {
    if (Object.hasOwn(record, "runtimeAttemptRef"))
      throw storeError("STORE_INVALID_RECORD", "Legacy WorkRun attempt 无效");
    return validateWorkRun({ ...record, runtimeAttemptRef: null });
  }
  return validateWorkRun(record);
}

function sameRuntimeRef(left, right) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function workRunView(run) {
  return run === null || run === undefined ? null : clone(run);
}

function validateRunNote(record) {
  const note = pickExact(record, RUN_NOTE_FIELDS, "RunNote");
  for (const field of ["id", "runId", "profileId", "kind", "body"]) {
    requireString(note[field], `RunNote.${field}`);
  }
  if (
    note.id.length > 128 ||
    !OPAQUE_ID_PATTERN.test(note.id) ||
    note.runId.length > 256 ||
    !OPAQUE_ID_PATTERN.test(note.runId) ||
    note.profileId.length > 128 ||
    !OPAQUE_ID_PATTERN.test(note.profileId) ||
    !RUN_NOTE_KINDS.has(note.kind) ||
    !isWellFormedUnicode(note.body) ||
    note.body.includes("\0") ||
    !byteLengthWithin(note.body, MAX_RUN_NOTE_BODY_BYTES) ||
    !Number.isSafeInteger(note.createdAt) ||
    note.createdAt < 0
  ) {
    throw storeError("STORE_INVALID_RECORD", "RunNote 字段无效");
  }
  if (note.kind === "note") {
    if (note.cardId !== null || note.percent !== null) {
      throw storeError("STORE_INVALID_RECORD", "note RunNote 不允许 cardId/percent");
    }
  } else if (
    !UUID_PATTERN.test(note.cardId) ||
    !(
      note.percent === null ||
      (Number.isSafeInteger(note.percent) && note.percent >= 0 && note.percent <= 100)
    )
  ) {
    throw storeError("STORE_INVALID_RECORD", "progress RunNote cardId/percent 无效");
  }
  assertNoSensitiveFields(note);
  return note;
}

function mcpToolCallIdentity(profileId, callId) {
  return `mcp-call-${crypto
    .createHash("sha256")
    .update(profileId)
    .update("\0")
    .update(callId)
    .digest("hex")
    .slice(0, 48)}`;
}

function mcpToolOperationId(profileId, callId, name, fingerprint) {
  return `mcp-v1-${crypto
    .createHash("sha256")
    .update(profileId)
    .update("\0")
    .update(callId)
    .update("\0")
    .update(name)
    .update("\0")
    .update(fingerprint)
    .digest("hex")
    .slice(0, 48)}`;
}

function blocksArchivedProfilePurge(call, profileId) {
  if (call.status !== "pending") return false;
  if (call.profileId === profileId || call.binding?.profileId === profileId) return true;
  // Managed file edits require a live, enabled target immediately before each write.
  return call.binding?.targetProfileId === profileId && call.name !== "native_agent_file_update";
}

function validateMcpToolCall(record) {
  const call = pickExact(record, MCP_TOOL_CALL_FIELDS, "McpToolCall");
  for (const field of [
    "id",
    "profileId",
    "callId",
    "name",
    "fingerprint",
    "operationId",
    "status",
  ]) {
    requireString(call[field], `McpToolCall.${field}`);
  }
  if (
    call.profileId.length > 128 ||
    !OPAQUE_ID_PATTERN.test(call.profileId) ||
    !UUID_PATTERN.test(call.callId) ||
    call.name.length > 64 ||
    !OPAQUE_ID_PATTERN.test(call.name) ||
    !SHA256_PATTERN.test(call.fingerprint) ||
    call.id !== mcpToolCallIdentity(call.profileId, call.callId) ||
    call.operationId !==
      mcpToolOperationId(call.profileId, call.callId, call.name, call.fingerprint) ||
    !(
      call.binding === null ||
      (call.binding &&
        typeof call.binding === "object" &&
        !Array.isArray(call.binding) &&
        Object.getPrototypeOf(call.binding) === Object.prototype)
    ) ||
    !Number.isSafeInteger(call.createdAt) ||
    call.createdAt < 0 ||
    (call.status !== "pending" && call.status !== "completed")
  ) {
    throw storeError("STORE_INVALID_RECORD", "McpToolCall 字段无效");
  }
  if (call.binding !== null) {
    assertJsonRoundTripStable(call.binding, "McpToolCall.binding");
    if (Buffer.byteLength(JSON.stringify(call.binding), "utf8") > 4096) {
      throw storeError("STORE_INVALID_RECORD", "McpToolCall binding 超过容量");
    }
  }
  if (call.status === "pending") {
    if (call.result !== null)
      throw storeError("STORE_INVALID_RECORD", "pending McpToolCall result 必须为空");
  } else {
    if (
      !call.result ||
      typeof call.result !== "object" ||
      Array.isArray(call.result) ||
      Object.getPrototypeOf(call.result) !== Object.prototype ||
      !["ok", call.result.ok === true ? "result" : "publicCode"].every((field) =>
        Object.prototype.hasOwnProperty.call(call.result, field),
      ) ||
      Object.keys(call.result).length !== 2 ||
      typeof call.result.ok !== "boolean" ||
      (call.result.ok === true
        ? !call.result.result ||
          typeof call.result.result !== "object" ||
          Array.isArray(call.result.result) ||
          Object.getPrototypeOf(call.result.result) !== Object.prototype
        : typeof call.result.publicCode !== "string" ||
          !/^[A-Z][A-Z0-9_]{0,63}$/u.test(call.result.publicCode))
    ) {
      throw storeError("STORE_INVALID_RECORD", "completed McpToolCall result 无效");
    }
    assertJsonRoundTripStable(call.result, "McpToolCall.result");
    if (Buffer.byteLength(JSON.stringify(call.result), "utf8") > MAX_MCP_TOOL_CALL_RESULT_BYTES) {
      throw storeError("STORE_INVALID_RECORD", "McpToolCall result 超过容量");
    }
  }
  assertNoSensitiveFields(call);
  return call;
}

function envelopeBody(event) {
  return {
    schemaVersion: event.schemaVersion,
    seq: event.seq,
    aggregateId: event.aggregateId,
    type: event.type,
    time: event.time,
    payload: event.payload,
  };
}

function eventChecksum(event) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(envelopeBody(event)))
    .digest("hex");
}

function snapshotBody(snapshot) {
  return {
    schemaVersion: snapshot.schemaVersion,
    lastSeq: snapshot.lastSeq,
    modelProviders: snapshot.modelProviders,
    runtimeAccounts: snapshot.runtimeAccounts,
    runtimeAccountTombstones: snapshot.runtimeAccountTombstones,
    agentProfiles: snapshot.agentProfiles,
    workRuns: snapshot.workRuns,
    runNotes: snapshot.runNotes,
    mcpToolCalls: snapshot.mcpToolCalls,
  };
}

function snapshotChecksum(snapshot) {
  return crypto
    .createHash("sha256")
    .update(JSON.stringify(snapshotBody(snapshot)))
    .digest("hex");
}

function defaultAgentProfileIdentityMatches(profile) {
  return (
    profile.id === DEFAULT_AGENT_PROFILE_ID &&
    profile.backendId === DEFAULT_AGENT_BACKEND_ID &&
    profile.agentId === DEFAULT_AGENT_ID &&
    (profile.bindings ||
      (profile.runtime === DEFAULT_AGENT_RUNTIME &&
        profile.runtimeProfileId === DEFAULT_RUNTIME_PROFILE_ID &&
        profile.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID)) &&
    profile.isDefault === true
  );
}

function defaultAgentProfile(now) {
  return {
    id: DEFAULT_AGENT_PROFILE_ID,
    backendId: DEFAULT_AGENT_BACKEND_ID,
    agentId: DEFAULT_AGENT_ID,
    name: "Shoggoth",
    runtime: DEFAULT_AGENT_RUNTIME,
    runtimeProfileId: DEFAULT_RUNTIME_PROFILE_ID,
    runtimeAccountId: SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID,
    providerRef: null,
    defaultModel: null,
    defaultCwd: null,
    permissionPolicy: { approvalPolicy: "on-request", sandbox: "danger-full-access" },
    concurrency: { maxActive: null, maxWorkspaceWrites: null },
    isDefault: true,
    enabled: true,
    createdAt: now,
    updatedAt: now,
  };
}

class ProductStore {
  open() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.open 未实现");
  }
  close() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.close 未实现");
  }
  setSensitiveValueMatcher() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.setSensitiveValueMatcher 未实现");
  }
  setSensitiveValueMatcherSessionFactory() {
    throw storeError(
      "STORE_NOT_IMPLEMENTED",
      "ProductStore.setSensitiveValueMatcherSessionFactory 未实现",
    );
  }
  listAgentProfiles() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.listAgentProfiles 未实现");
  }
  getAgentProfile() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getAgentProfile 未实现");
  }
  putAgentProfile() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.putAgentProfile 未实现");
  }
  setAgentDefaultModel() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.setAgentDefaultModel 未实现");
  }
  listRuntimeAccounts() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.listRuntimeAccounts 未实现");
  }
  getRuntimeAccount() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getRuntimeAccount 未实现");
  }
  putRuntimeAccount() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.putRuntimeAccount 未实现");
  }
  deleteRuntimeAccount() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.deleteRuntimeAccount 未实现");
  }
  listModelProviders() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.listModelProviders 未实现");
  }
  getModelProvider() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getModelProvider 未实现");
  }
  getModelProviderRevision() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getModelProviderRevision 未实现");
  }
  putModelProvider() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.putModelProvider 未实现");
  }
  deleteModelProvider() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.deleteModelProvider 未实现");
  }
  listWorkRuns() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.listWorkRuns 未实现");
  }
  iterateWorkRuns() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.iterateWorkRuns 未实现");
  }
  getWorkRun() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getWorkRun 未实现");
  }
  getWorkRunByIdempotencyKey() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getWorkRunByIdempotencyKey 未实现");
  }
  putWorkRun() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.putWorkRun 未实现");
  }
  listRunNotes() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.listRunNotes 未实现");
  }
  getRunNote() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getRunNote 未实现");
  }
  addRunNote() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.addRunNote 未实现");
  }
  listMcpToolCalls() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.listMcpToolCalls 未实现");
  }
  getMcpToolCall() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.getMcpToolCall 未实现");
  }
  lookupMcpToolCall() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.lookupMcpToolCall 未实现");
  }
  chatScheduleReceipts() {
    return [];
  }
  beginMcpToolCall() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.beginMcpToolCall 未实现");
  }
  completeMcpToolCall() {
    throw storeError("STORE_NOT_IMPLEMENTED", "ProductStore.completeMcpToolCall 未实现");
  }
  recoverActiveRunAfterServiceRestart() {
    throw storeError(
      "STORE_NOT_IMPLEMENTED",
      "ProductStore.recoverActiveRunAfterServiceRestart 未实现",
    );
  }
}

class JsonlProductStore extends ProductStore {
  #readOnlyProfiles = null;

  constructor(options = {}) {
    super();
    if (
      !options.paths?.stateDir ||
      !options.paths?.stateSnapshotPath ||
      !options.paths?.eventLogPath
    ) {
      throw storeError("STORE_PATHS_REQUIRED", "ProductStore 需要完整 Service paths");
    }
    this.paths = options.paths;
    this.schemaVersion = options.paths.productSchemaVersion ?? STORE_SCHEMA_VERSION;
    if (this.schemaVersion !== STORE_SCHEMA_VERSION) {
      throw storeError("STORE_INVALID_OPTIONS", "ProductStore 只支持当前数据格式");
    }
    this.fs = options.fs || fs;
    this.now = options.now || Date.now;
    this.maxRunNotes = options.maxRunNotes ?? DEFAULT_MAX_RUN_NOTES;
    this.maxRunNotesPerRun = options.maxRunNotesPerRun ?? DEFAULT_MAX_RUN_NOTES_PER_RUN;
    this.maxMcpToolCalls = options.maxMcpToolCalls ?? DEFAULT_MAX_MCP_TOOL_CALLS;
    this.maxMcpToolResultBytesTotal =
      options.maxMcpToolResultBytesTotal ?? DEFAULT_MAX_MCP_TOOL_RESULT_BYTES_TOTAL;
    if (
      !Number.isSafeInteger(this.maxRunNotes) ||
      this.maxRunNotes < 1 ||
      this.maxRunNotes > DEFAULT_MAX_RUN_NOTES ||
      !Number.isSafeInteger(this.maxRunNotesPerRun) ||
      this.maxRunNotesPerRun < 1 ||
      this.maxRunNotesPerRun > DEFAULT_MAX_RUN_NOTES_PER_RUN ||
      this.maxRunNotesPerRun > this.maxRunNotes ||
      !Number.isSafeInteger(this.maxMcpToolCalls) ||
      this.maxMcpToolCalls < 1 ||
      this.maxMcpToolCalls > DEFAULT_MAX_MCP_TOOL_CALLS ||
      !Number.isSafeInteger(this.maxMcpToolResultBytesTotal) ||
      this.maxMcpToolResultBytesTotal < 1 ||
      this.maxMcpToolResultBytesTotal > DEFAULT_MAX_MCP_TOOL_RESULT_BYTES_TOTAL
    ) {
      throw storeError("STORE_INVALID_OPTIONS", "RunNote 容量配置无效");
    }
    if (options.isSensitiveValue !== undefined && typeof options.isSensitiveValue !== "function") {
      throw storeError("STORE_INVALID_OPTIONS", "isSensitiveValue 必须是函数");
    }
    this.sensitiveValueBuffers = [];
    if (options.sensitiveValues !== undefined) {
      if (
        typeof options.sensitiveValues === "string" ||
        options.sensitiveValues === null ||
        typeof options.sensitiveValues[Symbol.iterator] !== "function"
      ) {
        throw storeError("STORE_INVALID_OPTIONS", "sensitiveValues 必须是字符串集合");
      }
      for (const value of options.sensitiveValues) {
        if (typeof value !== "string") {
          throw storeError("STORE_INVALID_OPTIONS", "sensitiveValues 只能包含字符串");
        }
        const bytes = Buffer.from(value, "utf8");
        if (
          bytes.length < MIN_REGISTERED_SENSITIVE_VALUE_BYTES ||
          bytes.length > MAX_REGISTERED_SENSITIVE_VALUE_BYTES ||
          this.sensitiveValueBuffers.length >= MAX_REGISTERED_SENSITIVE_VALUES
        ) {
          throw storeError("STORE_INVALID_OPTIONS", "sensitiveValues 超出安全容量限制");
        }
        this.sensitiveValueBuffers.push(bytes);
      }
    }
    this.isSensitiveValue = options.isSensitiveValue || null;
    this.requiredSensitiveValueMatcher = null;
    this.sensitiveValueMatcherSessionFactory = null;
    this.activeSensitiveValueMatcher = null;
    this.beforeCreateDefaultAgentProfile = options.beforeCreateDefaultAgentProfile;
    this.readOnly = options.readOnly === true;
    this.opened = false;
    this.commitUncertain = false;
    this.commitError = null;
    this.lastEventSeq = 0;
    this.legacySourceFiles = new Map();
    this.legacyProductVersion = null;
    this.snapshotSchemaVersion = null;
    this.modelProviders = new Map();
    this.runtimeAccounts = new Map();
    this.runtimeAccountTombstones = new Map();
    this.agentProfiles = new Map();
    this.workRuns = new Map();
    this.workRunIdempotency = new Map();
    this.runNotes = new Map();
    this.mcpToolCalls = new Map();
    this.workRunsVersion = 0;
    this.workRunsIndexVersion = -1;
    this.workRunsBySourceAndId = new Map();
    this.workRunsBySource = new Map();
    this.workRunsByProfile = new Map();
    this.liveWorkRuns = new Map();
    this.activeThreadOwners = new Map();
    this.workRunReadOnlyCache = new Map();
    this.runNoteCountByRun = new Map();
  }

  #activeThreadKey(run) {
    if (!run || !ACTIVE_WORK_RUN_STATUSES.has(run.status)) return null;
    const owned = run.runtimeSessionRef ?? run.runtimeAttemptRef;
    if (!owned) return null;
    return JSON.stringify([
      owned.runtime,
      owned.runtimeProfileId,
      owned.runtimeAccountId,
      owned.sessionId,
    ]);
  }

  #syncLiveWorkRunIndexes(previous, next) {
    const oldKey = this.#activeThreadKey(previous);
    if (oldKey !== null && this.activeThreadOwners.get(oldKey) === previous.id) {
      this.activeThreadOwners.delete(oldKey);
    }
    const key = this.#activeThreadKey(next);
    if (key !== null) this.activeThreadOwners.set(key, next.id);

    // Admission reads this order to find older messages in the same session.
    // Replacing a Map value in place preserves FIFO even when starting -> queued.
    if (next && (next.status === "queued" || ACTIVE_WORK_RUN_STATUSES.has(next.status))) {
      this.liveWorkRuns.set(next.id, next);
    } else if (previous) {
      this.liveWorkRuns.delete(previous.id);
    }
  }

  #clearLiveWorkRunIndexes() {
    this.liveWorkRuns.clear();
    this.activeThreadOwners.clear();
  }

  #bumpWorkRunsVersion(mutatedId = null) {
    this.workRunsVersion += 1;
    if (mutatedId === null) this.workRunReadOnlyCache.clear();
    else this.workRunReadOnlyCache.delete(mutatedId);
  }

  #ensureWorkRunsIndex() {
    if (this.workRunsIndexVersion === this.workRunsVersion) return;
    const bySourceAndId = new Map();
    const bySource = new Map();
    const byProfile = new Map();
    for (const run of this.workRuns.values()) {
      const composite = `${run.source}\0${run.sourceId}`;
      let list = bySourceAndId.get(composite);
      if (!list) {
        list = [];
        bySourceAndId.set(composite, list);
      }
      list.push(run);
      let sList = bySource.get(run.source);
      if (!sList) {
        sList = [];
        bySource.set(run.source, sList);
      }
      sList.push(run);
      let pList = byProfile.get(run.profileId);
      if (!pList) {
        pList = [];
        byProfile.set(run.profileId, pList);
      }
      pList.push(run);
    }
    this.workRunsBySourceAndId = bySourceAndId;
    this.workRunsBySource = bySource;
    this.workRunsByProfile = byProfile;
    this.workRunsIndexVersion = this.workRunsVersion;
  }

  openReadOnly() {
    if (!this.readOnly) throw storeError("STORE_READ_ONLY_REQUIRED", "只读打开必须显式声明");
    if (this.opened) return this;
    this.agentProfiles.clear();
    this.modelProviders.clear();
    this.runtimeAccounts.clear();
    this.runtimeAccountTombstones.clear();
    this.workRuns.clear();
    this.#clearLiveWorkRunIndexes();
    this.workRunIdempotency.clear();
    this.runNotes.clear();
    this.runNoteCountByRun.clear();
    this.mcpToolCalls.clear();
    this.lastEventSeq = 0;
    this.#bumpWorkRunsVersion();
    this.commitUncertain = false;
    this.commitError = null;
    this.#readSnapshot();
    this.#ensureDefaultRuntimeAccounts();
    this.#replayEventLog();
    this.#assertAllReferences();
    this.opened = true;
    return this;
  }

  open({ deferDefaultProfile = false } = {}) {
    if (this.readOnly) return this.openReadOnly();
    if (this.opened) return this;
    this.fs.mkdirSync(this.paths.stateDir, { recursive: true, mode: 0o700 });
    this.agentProfiles.clear();
    this.modelProviders.clear();
    this.runtimeAccounts.clear();
    this.runtimeAccountTombstones.clear();
    this.workRuns.clear();
    this.#clearLiveWorkRunIndexes();
    this.workRunIdempotency.clear();
    this.runNotes.clear();
    this.runNoteCountByRun.clear();
    this.mcpToolCalls.clear();
    this.#bumpWorkRunsVersion();
    this.lastEventSeq = 0;
    this.commitUncertain = false;
    this.commitError = null;
    this.legacySourceFiles = new Map();
    this.legacyProductVersion = null;
    this.snapshotSchemaVersion = null;
    this.#readSnapshot();
    this.#ensureDefaultRuntimeAccounts();
    this.#replayEventLog(() => {
      this.#assertAllReferences();
      // Validate and retain the exact legacy sources before any journal repair.
      // A failed backup or invalid reference must leave the original bytes intact.
      if (this.legacyProductVersion)
        require("./product-schema-migration").preserveLegacyProduct({
          paths: this.paths,
          fs: this.fs,
          sources: this.legacySourceFiles,
          from: this.legacyProductVersion,
          to: this.schemaVersion,
        });
      this.legacySourceFiles.clear();
    });
    this.opened = true;
    if (!deferDefaultProfile) {
      this.ensureDefaultProfile();
    }
    return this;
  }

  ensureDefaultProfile() {
    this.#assertOpen();
    if (!this.agentProfiles.has(DEFAULT_AGENT_PROFILE_ID)) {
      const profile = defaultAgentProfile(this.now());
      this.beforeCreateDefaultAgentProfile?.(profile);
      this.putAgentProfile(profile);
    }
    return this;
  }

  close() {
    if (!this.opened) return;
    if (this.readOnly) {
      this.opened = false;
      return;
    }
    if (this.commitUncertain) {
      this.opened = false;
      return;
    }
    this.#writeSnapshot();
    this.opened = false;
  }

  setSensitiveValueMatcher(matcher) {
    if (typeof matcher !== "function") {
      throw storeError("STORE_INVALID_OPTIONS", "敏感值 matcher 必须是函数");
    }
    this.requiredSensitiveValueMatcher = matcher;
    return this;
  }

  purgeArchivedProfile(profileId) {
    this.#assertOpen();
    const profile = this.agentProfiles.get(profileId);
    if (!profile) return;
    if (profile.enabled || profile.isDefault || profileId === DEFAULT_AGENT_PROFILE_ID) {
      throw storeError("AGENT_PROTECTED", "只能清理已归档的非默认 Agent");
    }
    const runs = new Set(
      [...this.workRuns.values()].filter((run) => run.profileId === profileId).map((run) => run.id),
    );
    const ownsCall = (call) =>
      call.profileId === profileId ||
      call.binding?.profileId === profileId ||
      call.binding?.targetProfileId === profileId;
    if (
      [...this.workRuns.values()].some((run) =>
        runs.has(run.id)
          ? run.status === "queued" || ACTIVE_WORK_RUN_STATUSES.has(run.status)
          : runs.has(run.retryOf),
      ) ||
      [...this.mcpToolCalls.values()].some((call) => blocksArchivedProfilePurge(call, profileId))
    ) {
      throw storeError("AGENT_OPERATION_BUSY", "Agent 仍有未完成或被引用的操作");
    }
    this.agentProfiles.delete(profileId);
    for (const id of runs) {
      const removed = this.workRuns.get(id);
      this.workRunIdempotency.delete(removed.idempotencyKey);
      this.workRuns.delete(id);
      this.#syncLiveWorkRunIndexes(removed, null);
    }
    if (runs.size) this.#bumpWorkRunsVersion();
    for (const [id, note] of this.runNotes) {
      if (note.profileId === profileId || runs.has(note.runId)) {
        this.runNotes.delete(id);
        const nextCount = (this.runNoteCountByRun.get(note.runId) || 1) - 1;
        if (nextCount <= 0) this.runNoteCountByRun.delete(note.runId);
        else this.runNoteCountByRun.set(note.runId, nextCount);
      }
    }
    for (const [id, call] of this.mcpToolCalls) {
      if (ownsCall(call)) this.mcpToolCalls.delete(id);
    }
    // Snapshot first: replay skips entries through lastSeq after an interrupted
    // journal truncation, so a purged Profile cannot return after a restart.
    try {
      this.#writeSnapshot();
    } catch (cause) {
      this.commitUncertain = true;
      const error = storeError("STORE_COMMIT_UNCERTAIN", "Agent 清理提交需要重启后核对");
      error.cause = cause;
      throw error;
    }
  }

  setSensitiveValueMatcherSessionFactory(factory) {
    if (typeof factory !== "function") {
      throw storeError("STORE_INVALID_OPTIONS", "敏感值 matcher session factory 必须是函数");
    }
    this.sensitiveValueMatcherSessionFactory = factory;
    return this;
  }

  listRuntimeAccounts() {
    this.#assertOpen();
    return [...this.runtimeAccounts.values()].map(clone);
  }

  getRuntimeAccount(id) {
    this.#assertOpen();
    return clone(this.runtimeAccounts.get(id) || null);
  }

  putRuntimeAccount(input) {
    return this.#withSensitiveValueMatcher(() => this.#putRuntimeAccount(input));
  }

  #putRuntimeAccount(input) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    const existing = typeof input?.id === "string" ? this.runtimeAccounts.get(input.id) : null;
    const tombstone =
      existing || typeof input?.id !== "string"
        ? null
        : this.runtimeAccountTombstones.get(input.id) || null;
    const time = this.now();
    const candidate = validateRuntimeAccount({
      ...input,
      createdAt: existing
        ? existing.createdAt
        : tombstone
          ? tombstone.createdAt
          : (input.createdAt ?? time),
      updatedAt: existing
        ? Math.max(time, (existing.updatedAt ?? -1) + 1)
        : tombstone
          ? Math.max(time, (tombstone.updatedAt ?? -1) + 1)
          : (input.updatedAt ?? time),
    });
    this.#assertRuntimeAccountIdentityImmutable(
      existing || tombstone,
      candidate,
      "RUNTIME_ACCOUNT_IDENTITY_IMMUTABLE",
    );
    this.#append("runtime_account.put", candidate.id, { account: candidate });
    this.runtimeAccounts.set(candidate.id, candidate);
    this.runtimeAccountTombstones.delete(candidate.id);
    return clone(candidate);
  }

  deleteRuntimeAccount(id) {
    return this.#withSensitiveValueMatcher(() => this.#deleteRuntimeAccount(id));
  }

  #deleteRuntimeAccount(id) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(id);
    requireString(id, "RuntimeAccount.id");
    const existing = this.runtimeAccounts.get(id);
    if (!existing) return null;
    if (existing.isDefault) {
      throw storeError("RUNTIME_ACCOUNT_DEFAULT", "默认 RuntimeAccount 不可删除");
    }
    if (
      [...this.agentProfiles.values()].some((profile) =>
        profile.bindings.some((binding) => binding.runtimeAccountId === id),
      )
    ) {
      throw storeError("RUNTIME_ACCOUNT_IN_USE", "RuntimeAccount 仍被 AgentProfile 引用");
    }
    this.#append("runtime_account.delete", id, {});
    this.runtimeAccounts.delete(id);
    this.runtimeAccountTombstones.set(id, existing);
    return clone(existing);
  }

  listAgentProfiles() {
    this.#assertOpen();
    return [...this.agentProfiles.values()].map((profile) => clone(projectProfile(profile)));
  }

  // Memory checks read the roster thousands of times per turn. Share one frozen
  // projection; stored profiles are replaced, never edited, so a changed object
  // identity (or count) rebuilds it.
  listAgentProfilesReadOnly() {
    this.#assertOpen();
    const sources = [...this.agentProfiles.values()],
      cached = this.#readOnlyProfiles;
    if (
      !cached ||
      cached.sources.length !== sources.length ||
      cached.sources.some((source, index) => source !== sources[index])
    ) {
      this.#readOnlyProfiles = {
        sources,
        value: deepFreeze(sources.map((profile) => clone(projectProfile(profile)))),
      };
    }
    return this.#readOnlyProfiles.value;
  }

  getAgentProfile(id) {
    this.#assertOpen();
    const profile = this.agentProfiles.get(id);
    return profile ? clone(projectProfile(profile)) : null;
  }

  getAgentRuntimeBindings(profileId) {
    this.#assertOpen();
    const profile = this.agentProfiles.get(profileId);
    if (!profile) throw bindingError("NOT_FOUND");
    return clone({
      bindings: profile.bindings,
      defaultBindingId: profile.defaultBindingId,
      revision: profile.bindingsRevision,
    });
  }

  getAgentRuntimeBinding(profileId, selectedId) {
    this.#assertOpen();
    return clone(
      this.agentProfiles.get(profileId)?.bindings.find((binding) => binding.id === selectedId) ||
        null,
    );
  }

  resolveAgentRuntimeProfile(profileId, selectedId) {
    this.#assertOpen();
    const profile = this.agentProfiles.get(profileId);
    if (!profile) throw bindingError("NOT_FOUND");
    const id = selectedId === undefined ? profile.defaultBindingId : selectedId;
    const binding = profile.bindings.find((entry) => entry.id === id);
    if (!binding) throw bindingError("NOT_FOUND");
    if (!binding.enabled || !profile.enabled) throw bindingError("DISABLED");
    return clone(
      runtimeModelProfile({ ...projectProfile(profile, id), selectedBindingId: id }, binding),
    );
  }

  addAgentRuntimeBinding(profileId, spec, options = {}) {
    return this.#withSensitiveValueMatcher(() => {
      this.#assertOpen();
      const profile = this.agentProfiles.get(profileId);
      if (!profile) throw bindingError("NOT_FOUND");
      if (
        !spec ||
        typeof spec !== "object" ||
        Array.isArray(spec) ||
        Object.keys(spec).some(
          (key) => !["runtime", "runtimeAccountId", "label", "enabled"].includes(key),
        ) ||
        typeof options.operationId !== "string" ||
        !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(options.operationId)
      ) {
        throw bindingError("INVALID");
      }
      const normalized = {
        runtime: spec.runtime,
        runtimeAccountId: spec.runtimeAccountId,
        label: spec.label ?? null,
        enabled: spec.enabled ?? true,
      };
      const fingerprint = crypto
        .createHash("sha256")
        .update(JSON.stringify(normalized))
        .digest("hex");
      const prior = profile.bindingOperations.find(
        (entry) => entry.operationId === options.operationId,
      );
      if (prior) {
        const binding = profile.bindings.find((entry) => entry.id === prior.bindingId);
        if (prior.fingerprint !== fingerprint || !binding) throw bindingError("OPERATION_CONFLICT");
        return { binding: clone(binding), ...this.getAgentRuntimeBindings(profileId) };
      }
      if (options.revision !== undefined) this.#assertBindingRevision(profile, options.revision);
      if (
        profile.bindings.length >= MAX_AGENT_RUNTIME_BINDINGS ||
        profile.bindingOperations.length >= MAX_BINDING_OPERATIONS
      ) {
        throw bindingError("CAPACITY");
      }
      const runtimeProfileId = runtimeProfileIdForBinding(profileId, options.operationId);
      const time = this.now();
      const binding = validateAgentRuntimeBinding({
        id: bindingId(profileId, runtimeProfileId),
        profileId,
        ...normalized,
        runtimeProfileId,
        revision: profile.bindingsRevision + 1,
        createdAt: time,
        updatedAt: time,
      });
      return this.#commitProfileBindings(
        profile,
        {
          bindings: [...profile.bindings, binding],
          defaultBindingId: profile.defaultBindingId,
          bindingOperations: [
            ...profile.bindingOperations,
            { operationId: options.operationId, bindingId: binding.id, fingerprint },
          ],
        },
        binding,
      );
    });
  }

  updateAgentRuntimeBinding(profileId, selectedId, patch, { revision } = {}) {
    return this.#withSensitiveValueMatcher(() => {
      this.#assertOpen();
      const profile = this.agentProfiles.get(profileId);
      const current = profile?.bindings.find((entry) => entry.id === selectedId);
      if (!current) throw bindingError("NOT_FOUND");
      this.#assertBindingRevision(profile, revision);
      if (
        !patch ||
        typeof patch !== "object" ||
        Array.isArray(patch) ||
        Object.keys(patch).length === 0 ||
        Object.keys(patch).some(
          (field) => !["label", "enabled", "runtimeAccountId"].includes(field),
        )
      )
        throw bindingError("INVALID");
      if (
        (patch.enabled === false ||
          (patch.runtimeAccountId !== undefined &&
            patch.runtimeAccountId !== current.runtimeAccountId)) &&
        this.#bindingInUse(profileId, current)
      )
        throw bindingError("IN_USE");
      if (patch.enabled === false && profile.defaultBindingId === selectedId)
        throw bindingError("DEFAULT_PROTECTED");
      const { defaultModel, ...identity } = current;
      const keepModel =
        defaultModel !== undefined &&
        (patch.runtimeAccountId ?? current.runtimeAccountId) === current.runtimeAccountId;
      const binding = validateAgentRuntimeBinding({
        ...identity,
        ...patch,
        ...(keepModel ? { defaultModel } : {}),
        revision: profile.bindingsRevision + 1,
        updatedAt: Math.max(this.now(), current.updatedAt + 1),
      });
      return this.#commitProfileBindings(
        profile,
        {
          bindings: profile.bindings.map((entry) => (entry.id === selectedId ? binding : entry)),
          defaultBindingId: profile.defaultBindingId,
          bindingOperations: profile.bindingOperations,
        },
        binding,
      );
    });
  }

  removeAgentRuntimeBinding(profileId, selectedId, { revision } = {}) {
    return this.#withSensitiveValueMatcher(() => {
      this.#assertOpen();
      const profile = this.agentProfiles.get(profileId);
      const binding = profile?.bindings.find((entry) => entry.id === selectedId);
      if (!binding) throw bindingError("NOT_FOUND");
      this.#assertBindingRevision(profile, revision);
      if (profile.defaultBindingId === selectedId) throw bindingError("DEFAULT_PROTECTED");
      if (this.#bindingInUse(profileId, binding)) throw bindingError("IN_USE");
      return this.#commitProfileBindings(
        profile,
        {
          bindings: profile.bindings.filter((entry) => entry.id !== selectedId),
          defaultBindingId: profile.defaultBindingId,
          bindingOperations: profile.bindingOperations,
        },
        null,
      );
    });
  }

  setAgentDefaultBinding(profileId, selectedId, { revision } = {}) {
    return this.#withSensitiveValueMatcher(() => {
      this.#assertOpen();
      const profile = this.agentProfiles.get(profileId);
      const binding = profile?.bindings.find((entry) => entry.id === selectedId);
      if (!binding) throw bindingError("NOT_FOUND");
      this.#assertBindingRevision(profile, revision);
      if (!binding.enabled) throw bindingError("DISABLED");
      if (profile.defaultBindingId === selectedId)
        return { binding: clone(binding), ...this.getAgentRuntimeBindings(profileId) };
      return this.#commitProfileBindings(
        profile,
        {
          bindings: profile.bindings,
          defaultBindingId: selectedId,
          bindingOperations: profile.bindingOperations,
        },
        binding,
      );
    });
  }

  setAgentDefaultModel(profileId, selectedId, { revision, model, providerRef = null } = {}) {
    return this.#withSensitiveValueMatcher(() => {
      this.#assertOpen();
      const profile = this.agentProfiles.get(profileId);
      const current = profile?.bindings.find((binding) => binding.id === selectedId);
      if (!current) throw bindingError("NOT_FOUND");
      this.#assertBindingRevision(profile, revision);
      if (!profile.enabled || !current.enabled) throw bindingError("DISABLED");
      const harness = current.runtimeAccountId === SHOGGOTH_INTERNAL_CODEX_RUNTIME_ACCOUNT_ID;
      if (
        !validBindingModel(model) ||
        (providerRef !== null && (!harness || !this.modelProviders.has(providerRef)))
      ) {
        throw bindingError("INVALID");
      }
      if (
        profile.defaultBindingId === selectedId &&
        (harness
          ? profile.defaultModel === model && profile.providerRef === providerRef
          : current.defaultModel === model)
      ) {
        return { binding: clone(current), ...this.getAgentRuntimeBindings(profileId) };
      }
      const binding = validateAgentRuntimeBinding({
        ...current,
        ...(harness ? {} : { defaultModel: model }),
        revision: profile.bindingsRevision + 1,
        updatedAt: Math.max(this.now(), current.updatedAt + 1),
      });
      // One durable profile event; there is no intermediate Runtime/model pair.
      return this.#commitProfileBindings(
        profile,
        {
          defaultBindingId: selectedId,
          bindings: profile.bindings.map((entry) => (entry.id === selectedId ? binding : entry)),
          ...(harness ? { defaultModel: model, providerRef } : {}),
        },
        binding,
      );
    });
  }

  #assertBindingRevision(profile, revision) {
    if (!Number.isSafeInteger(revision) || revision !== profile.bindingsRevision)
      throw bindingError("REVISION_CONFLICT");
  }

  #bindingInUse(profileId, binding) {
    const matches = (run) =>
      run.profileId === profileId &&
      (run.runtimeSessionRef === null ||
        (run.runtimeSessionRef.runtime === binding.runtime &&
          run.runtimeSessionRef.runtimeProfileId === binding.runtimeProfileId &&
          run.runtimeSessionRef.runtimeAccountId === binding.runtimeAccountId));
    for (const run of this.liveWorkRuns.values()) if (matches(run)) return true;
    return false;
  }

  #commitProfileBindings(previous, state, selected) {
    const profile = validateAgentProfile({
      ...previous,
      ...state,
      bindingsRevision: previous.bindingsRevision + 1,
      updatedAt: Math.max(this.now(), (previous.updatedAt ?? -1) + 1),
    });
    this.#assertAgentBindingReferences(profile, "AGENT_BINDING_INVALID");
    this.#assertAgentProfileIdentityUnique(profile, "AGENT_BINDING_INVALID");
    this.#assertBuiltinProfileIdentity(profile, "AGENT_BINDING_INVALID");
    this.#append("agent_profile.put", profile.id, { profile: profileToDisk(profile) });
    this.agentProfiles.set(profile.id, profile);
    return { binding: clone(selected), ...this.getAgentRuntimeBindings(profile.id) };
  }

  putAgentProfile(input, { initialBindingModel } = {}) {
    return this.#withSensitiveValueMatcher(() => this.#putAgentProfile(input, initialBindingModel));
  }

  #putAgentProfile(input, initialBindingModel) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    const existing = typeof input?.id === "string" ? this.agentProfiles.get(input.id) : null;
    if (existing && initialBindingModel !== undefined) throw bindingError("PROJECTION_READONLY");
    if (Object.hasOwn(input || {}, "bindings") || Object.hasOwn(input || {}, "bindingOperations")) {
      throw bindingError("PROJECTION_READONLY", "Binding 只能通过专用接口修改");
    }
    if (existing) {
      if (
        PROJECTED_RUNTIME_FIELDS.some(
          (field) => Object.hasOwn(input, field) && input[field] !== existing[field],
        ) ||
        (Object.hasOwn(input, "defaultBindingId") &&
          input.defaultBindingId !== existing.defaultBindingId)
      ) {
        throw bindingError("PROJECTION_READONLY", "Runtime 字段是默认 Binding 的只读投影");
      }
      if (
        Object.hasOwn(input, "bindingsRevision") &&
        input.bindingsRevision !== existing.bindingsRevision
      ) {
        throw bindingError("REVISION_CONFLICT", "Binding revision 已变化");
      }
    }
    const time = this.now();
    const candidate = {
      ...profileWithoutBindingState(input),
      createdAt: existing?.createdAt ?? input.createdAt ?? time,
      updatedAt: existing ? Math.max(time, existing.updatedAt + 1) : (input.updatedAt ?? time),
    };
    if (
      candidate.id === DEFAULT_AGENT_PROFILE_ID &&
      !defaultAgentProfileIdentityMatches(
        existing ? { ...candidate, bindings: existing.bindings } : candidate,
      )
    ) {
      throw storeError(
        "DEFAULT_AGENT_PROFILE_IDENTITY_IMMUTABLE",
        "保留的 Shoggoth profile 稳定身份不可变更",
      );
    }
    if (existing && candidate.backendId !== existing.backendId) {
      throw storeError(
        "AGENT_PROFILE_BACKEND_IMMUTABLE",
        "AgentProfile.backendId 持久化后不可更改",
      );
    }
    const profile = validateAgentProfile(
      existing
        ? { ...candidate, ...validateBindingState(existing) }
        : withInitialBinding(validateAgentProfile(candidate), initialBindingModel),
    );
    this.#assertBuiltinProfileIdentity(profile, "AGENT_PROFILE_IDENTITY_CONFLICT");
    this.#assertAgentProfileIdentityUnique(profile, "AGENT_PROFILE_IDENTITY_CONFLICT");
    if (profile.providerRef !== null && !this.modelProviders.has(profile.providerRef)) {
      throw storeError("UNKNOWN_MODEL_PROVIDER", "AgentProfile.providerRef 不存在");
    }
    if (profile.isDefault) {
      const conflict = [...this.agentProfiles.values()].find(
        (candidate) => candidate.isDefault && candidate.id !== profile.id,
      );
      if (conflict)
        throw storeError("DEFAULT_AGENT_PROFILE_CONFLICT", "只允许一个默认 AgentProfile");
    }
    this.#runtimeAccountForProfileWrite(profile);
    this.#append("agent_profile.put", profile.id, { profile: profileToDisk(profile) });
    this.agentProfiles.set(profile.id, profile);
    return this.getAgentProfile(profile.id);
  }

  listModelProviders() {
    this.#assertOpen();
    return [...this.modelProviders.values()].map(modelProviderView);
  }

  getModelProvider(id) {
    this.#assertOpen();
    return modelProviderView(this.modelProviders.get(id));
  }

  getModelProviderRevision(id) {
    this.#assertOpen();
    const provider = this.modelProviders.get(id);
    return provider ? (provider.revision ?? 0) : null;
  }

  putModelProvider(input) {
    return this.#withSensitiveValueMatcher(() => this.#putModelProvider(input));
  }

  #putModelProvider(input) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    const provider = validateModelProvider({ ...input, revision: this.lastEventSeq + 1 });
    this.#assertCredentialRefUnique(provider, "MODEL_PROVIDER_CREDENTIAL_CONFLICT");
    this.#append("model_provider.put", provider.id, { provider });
    this.modelProviders.set(provider.id, provider);
    return modelProviderView(provider);
  }

  deleteModelProvider(id) {
    return this.#withSensitiveValueMatcher(() => this.#deleteModelProvider(id));
  }

  #deleteModelProvider(id) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(id);
    requireString(id, "ModelProvider.id");
    const existing = this.modelProviders.get(id);
    if (!existing) return null;
    if ([...this.agentProfiles.values()].some((profile) => profile.providerRef === id)) {
      throw storeError("MODEL_PROVIDER_IN_USE", "ModelProvider 仍被 AgentProfile 引用");
    }
    this.#append("model_provider.delete", id, {});
    this.modelProviders.delete(id);
    return modelProviderView(existing);
  }

  listWorkRuns(query = {}) {
    this.#assertOpen();
    let base;
    if (
      query.liveOnly === true ||
      query.activeOnly === true ||
      query.status === "queued" ||
      ACTIVE_WORK_RUN_STATUSES.has(query.status)
    ) {
      base = this.liveWorkRuns.values();
    } else if (query.source !== undefined && query.sourceId !== undefined) {
      this.#ensureWorkRunsIndex();
      base = this.workRunsBySourceAndId.get(`${query.source}\0${query.sourceId}`) || [];
    } else if (query.source !== undefined) {
      this.#ensureWorkRunsIndex();
      base = this.workRunsBySource.get(query.source) || [];
    } else if (query.profileId !== undefined) {
      this.#ensureWorkRunsIndex();
      base = this.workRunsByProfile.get(query.profileId) || [];
    } else {
      base = this.workRuns.values();
    }
    const results = [];
    for (const run of base) {
      if (query.source !== undefined && run.source !== query.source) continue;
      if (query.sourceId !== undefined && run.sourceId !== query.sourceId) continue;
      if (query.profileId !== undefined && run.profileId !== query.profileId) continue;
      if (query.workspace !== undefined && run.workspace !== query.workspace) continue;
      if (query.status !== undefined && run.status !== query.status) continue;
      if (query.retryOf !== undefined && run.retryOf !== query.retryOf) continue;
      if (query.profileIds !== undefined && !query.profileIds.has(run.profileId)) continue;
      if (
        query.sinceMs !== undefined &&
        (run.finishedAt ?? run.startedAt ?? run.createdAt) < query.sinceMs
      )
        continue;
      if (query.activeOnly === true && !ACTIVE_WORK_RUN_STATUSES.has(run.status)) continue;
      if (
        query.runtimeSessionId !== undefined &&
        run.runtimeSessionRef?.sessionId !== query.runtimeSessionId
      )
        continue;
      results.push(workRunView(run));
    }
    return results;
  }

  getWorkRun(id) {
    this.#assertOpen();
    return workRunView(this.workRuns.get(id) || null);
  }

  getWorkRunReadOnly(id) {
    this.#assertOpen();
    const run = this.workRuns.get(id);
    if (!run) return null;
    let cached = this.workRunReadOnlyCache.get(id);
    if (!cached) {
      cached = Object.freeze({
        ...run,
        ...(run.runtimeSessionRef
          ? { runtimeSessionRef: Object.freeze({ ...run.runtimeSessionRef }) }
          : {}),
        ...(run.runtimeTurnRef ? { runtimeTurnRef: Object.freeze({ ...run.runtimeTurnRef }) } : {}),
        ...(run.runtimeAttemptRef
          ? { runtimeAttemptRef: Object.freeze({ ...run.runtimeAttemptRef }) }
          : {}),
      });
      this.workRunReadOnlyCache.set(id, cached);
    }
    return cached;
  }

  getWorkRunsVersion() {
    this.#assertOpen();
    return this.workRunsVersion;
  }

  *iterateWorkRuns() {
    this.#assertOpen();
    const existingCount = this.workRuns.size;
    let visited = 0;
    for (const [id, run] of this.workRuns) {
      if (visited++ === existingCount) break;
      // A consumer rebuilding a derived index can yield between records
      // without copying the WorkRun collection, including non-Cron rows.
      yield {
        id,
        source: run.source,
        sourceId: run.sourceId,
        status: run.status,
        finishedAt: run.finishedAt,
        profileId: run.profileId,
        workspace: run.workspace,
      };
    }
  }

  getWorkRunByIdempotencyKey(idempotencyKey) {
    this.#assertOpen();
    const id = this.workRunIdempotency.get(idempotencyKey);
    return id ? this.getWorkRun(id) : null;
  }

  listRunNotes(query = {}) {
    this.#assertOpen();
    if (
      !query ||
      typeof query !== "object" ||
      Array.isArray(query) ||
      Object.getPrototypeOf(query) !== Object.prototype ||
      Object.keys(query).some((field) => !["runId", "profileId", "kind"].includes(field)) ||
      (query.runId !== undefined &&
        (typeof query.runId !== "string" || !OPAQUE_ID_PATTERN.test(query.runId))) ||
      (query.profileId !== undefined &&
        (typeof query.profileId !== "string" || !OPAQUE_ID_PATTERN.test(query.profileId))) ||
      (query.kind !== undefined && !RUN_NOTE_KINDS.has(query.kind))
    ) {
      throw storeError("RUN_NOTE_INVALID", "RunNote 查询无效");
    }
    let notes = [...this.runNotes.values()];
    for (const field of ["runId", "profileId", "kind"]) {
      if (query[field] !== undefined) notes = notes.filter((note) => note[field] === query[field]);
    }
    notes.sort(
      (left, right) =>
        left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
    return notes.map(clone);
  }

  getRunNote(id) {
    this.#assertOpen();
    if (typeof id !== "string" || id.length > 128 || !OPAQUE_ID_PATTERN.test(id)) {
      throw storeError("RUN_NOTE_INVALID", "RunNote.id 无效");
    }
    return clone(this.runNotes.get(id) || null);
  }

  addRunNote(input) {
    return this.#withSensitiveValueMatcher(() => this.#addRunNote(input));
  }

  #addRunNote(input) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    const note = validateRunNote(input);
    const existing = this.runNotes.get(note.id);
    if (existing) {
      if (JSON.stringify(existing) !== JSON.stringify(note)) {
        throw storeError("RUN_NOTE_ID_CONFLICT", "RunNote.id 已用于其他内容");
      }
      return clone(existing);
    }
    const run = this.workRuns.get(note.runId);
    if (
      !run ||
      !this.agentProfiles.has(note.profileId) ||
      run.profileId !== note.profileId ||
      (note.kind === "progress" && (run.source !== "kanban" || run.sourceId !== note.cardId))
    ) {
      throw storeError("RUN_NOTE_REFERENCE_INVALID", "RunNote 的 Profile/Run/Card 引用无效");
    }
    const perRun = this.runNoteCountByRun.get(note.runId) || 0;
    if (this.runNotes.size >= this.maxRunNotes || perRun >= this.maxRunNotesPerRun) {
      throw storeError("RUN_NOTE_CAPACITY", "RunNote 容量已满");
    }
    this.#append("run_note.add", note.id, { note });
    this.runNotes.set(note.id, note);
    this.runNoteCountByRun.set(note.runId, perRun + 1);
    return clone(note);
  }

  listMcpToolCalls(query = {}) {
    this.#assertOpen();
    if (
      !query ||
      typeof query !== "object" ||
      Array.isArray(query) ||
      Object.getPrototypeOf(query) !== Object.prototype ||
      Object.keys(query).some((field) => !["profileId", "name", "status"].includes(field)) ||
      (query.profileId !== undefined &&
        (typeof query.profileId !== "string" ||
          query.profileId.length > 128 ||
          !OPAQUE_ID_PATTERN.test(query.profileId))) ||
      (query.name !== undefined &&
        (typeof query.name !== "string" ||
          query.name.length > 64 ||
          !OPAQUE_ID_PATTERN.test(query.name))) ||
      (query.status !== undefined && query.status !== "pending" && query.status !== "completed")
    ) {
      throw storeError("MCP_TOOL_CALL_INVALID", "McpToolCall 查询无效");
    }
    let calls = [...this.mcpToolCalls.values()];
    for (const field of ["profileId", "name", "status"]) {
      if (query[field] !== undefined) calls = calls.filter((call) => call[field] === query[field]);
    }
    calls.sort(
      (left, right) =>
        left.createdAt - right.createdAt || (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    );
    return calls.map(clone);
  }

  // Reuse the existing durable MCP ledger. Do not clone prompts, tool
  // arguments, or the results of unrelated calls to resolve one chat turn.
  chatScheduleReceipts(profileId, runId) {
    this.#assertOpen();
    const rows = [];
    for (const call of this.mcpToolCalls.values()) {
      const binding = call.binding;
      // A tool response can fail after the scheduler has already committed.
      // Keep the operation identity for reconciliation. Only the scheduler's
      // own creation record and current job can establish success.
      if (
        call.name !== "cron_create" ||
        call.profileId !== profileId ||
        binding?.kind !== "chatSchedule" ||
        binding.runId !== runId
      )
        continue;
      rows.push({
        key: binding.key,
        operationId: binding.original?.operationId ?? call.operationId,
        createdAt: binding.original?.createdAt ?? call.createdAt,
      });
    }
    return rows;
  }

  getMcpToolCall(id) {
    this.#assertOpen();
    if (typeof id !== "string" || !/^mcp-call-[a-f0-9]{48}$/u.test(id)) {
      throw storeError("MCP_TOOL_CALL_INVALID", "McpToolCall.id 无效");
    }
    return clone(this.mcpToolCalls.get(id) || null);
  }

  lookupMcpToolCall(input) {
    this.#assertOpen();
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Object.prototype ||
      Object.keys(input).length !== 4 ||
      !["profileId", "callId", "name", "fingerprint"].every((field) =>
        Object.prototype.hasOwnProperty.call(input, field),
      ) ||
      typeof input.profileId !== "string" ||
      input.profileId.length > 128 ||
      !OPAQUE_ID_PATTERN.test(input.profileId) ||
      !UUID_PATTERN.test(input.callId) ||
      typeof input.name !== "string" ||
      input.name.length > 64 ||
      !OPAQUE_ID_PATTERN.test(input.name) ||
      !SHA256_PATTERN.test(input.fingerprint)
    ) {
      throw storeError("MCP_TOOL_CALL_INVALID", "McpToolCall lookup 无效");
    }
    const existing = this.mcpToolCalls.get(mcpToolCallIdentity(input.profileId, input.callId));
    if (!existing) return null;
    if (
      existing.profileId !== input.profileId ||
      existing.callId !== input.callId ||
      existing.name !== input.name ||
      existing.fingerprint !== input.fingerprint
    ) {
      throw storeError("MCP_TOOL_CALL_CONFLICT", "callId 已用于其他 MCP 工具调用");
    }
    return clone(existing);
  }

  beginMcpToolCall(input) {
    return this.#withSensitiveValueMatcher(() => this.#beginMcpToolCall(input));
  }

  #beginMcpToolCall(input) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).length !== 6 ||
      !["profileId", "callId", "name", "fingerprint", "binding", "createdAt"].every((field) =>
        Object.prototype.hasOwnProperty.call(input, field),
      )
    ) {
      throw storeError("MCP_TOOL_CALL_INVALID", "beginMcpToolCall 输入无效");
    }
    const found = this.lookupMcpToolCall({
      profileId: input.profileId,
      callId: input.callId,
      name: input.name,
      fingerprint: input.fingerprint,
    });
    if (found) return found;
    if (!this.agentProfiles.has(input.profileId)) {
      throw storeError("UNKNOWN_AGENT_PROFILE", "McpToolCall profileId 不存在");
    }
    const call = validateMcpToolCall({
      id: mcpToolCallIdentity(input.profileId, input.callId),
      profileId: input.profileId,
      callId: input.callId,
      name: input.name,
      fingerprint: input.fingerprint,
      operationId: mcpToolOperationId(input.profileId, input.callId, input.name, input.fingerprint),
      binding: input.binding,
      createdAt: input.createdAt,
      status: "pending",
      result: null,
    });
    const evictedIds = this.#mcpToolCallEvictions({ additionalCalls: 1 });
    this.#append("mcp_tool_call.put", call.id, { call, evictedIds });
    for (const id of evictedIds) this.mcpToolCalls.delete(id);
    this.mcpToolCalls.set(call.id, call);
    return clone(call);
  }

  completeMcpToolCall(input) {
    return this.#withSensitiveValueMatcher(() => this.#completeMcpToolCall(input));
  }

  #completeMcpToolCall(input) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(input, "id") ||
      !Object.prototype.hasOwnProperty.call(input, "outcome")
    ) {
      throw storeError("MCP_TOOL_CALL_INVALID", "completeMcpToolCall 输入无效");
    }
    const existing = this.getMcpToolCall(input.id);
    if (!existing) throw storeError("MCP_TOOL_CALL_NOT_FOUND", "McpToolCall 不存在");
    if (existing.status === "completed") {
      if (JSON.stringify(existing.result) !== JSON.stringify(input.outcome)) {
        throw storeError("MCP_TOOL_CALL_CONFLICT", "McpToolCall outcome 冲突");
      }
      return existing;
    }
    const call = validateMcpToolCall({ ...existing, status: "completed", result: input.outcome });
    const resultBytes = Buffer.byteLength(JSON.stringify(call.result), "utf8");
    const evictedIds = this.#mcpToolCallEvictions({ resultBytes, excludeId: call.id });
    this.#append("mcp_tool_call.put", call.id, { call, evictedIds });
    for (const id of evictedIds) this.mcpToolCalls.delete(id);
    this.mcpToolCalls.set(call.id, call);
    return clone(call);
  }

  #mcpToolCallEvictions(options = {}) {
    const evictedIds = [];
    let callCount = this.mcpToolCalls.size + (options.additionalCalls || 0);
    let resultBytes =
      [...this.mcpToolCalls.values()].reduce(
        (total, call) =>
          total +
          (call.status === "completed"
            ? Buffer.byteLength(JSON.stringify(call.result), "utf8")
            : 0),
        0,
      ) + (options.resultBytes || 0);
    const lifecycleRetentionCutoff = this.now() - AGENT_LIFECYCLE_LEDGER_RETENTION_MS;
    const candidates = [...this.mcpToolCalls.values()]
      .filter(
        (call) =>
          call.status === "completed" &&
          call.id !== options.excludeId &&
          (!call.name.startsWith("agent.") || call.createdAt < lifecycleRetentionCutoff),
      )
      .sort(
        (left, right) =>
          left.createdAt - right.createdAt ||
          (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
      );
    while (callCount > this.maxMcpToolCalls || resultBytes > this.maxMcpToolResultBytesTotal) {
      const candidate = candidates.shift();
      if (!candidate) throw storeError("MCP_TOOL_CALL_CAPACITY", "McpToolCall 容量已满");
      evictedIds.push(candidate.id);
      callCount -= 1;
      resultBytes -= Buffer.byteLength(JSON.stringify(candidate.result), "utf8");
    }
    return evictedIds;
  }

  putWorkRun(input) {
    return this.#withSensitiveValueMatcher(() => this.#putWorkRun(input));
  }

  #putWorkRun(input) {
    this.#assertOpen();
    this.#assertNoSensitiveFields(input);
    assertJsonRoundTripStable(input);
    const existingInput = typeof input?.id === "string" ? this.workRuns.get(input.id) : null;
    this.#assertBindingImmutable(existingInput, input, "WORK_RUN_BINDING_IMMUTABLE");
    this.#assertWorkRunIdentityImmutable(existingInput, input, "WORK_RUN_IDENTITY_IMMUTABLE");
    const run = validateWorkRun(input);
    const existing = this.workRuns.get(run.id);
    const runProfile = this.agentProfiles.get(run.profileId);
    if (runProfile) {
      this.#assertWorkRunRuntimeBinding(run, runProfile, "WORK_RUN_BINDING_INVALID");
    }
    const skippedDisabledTarget =
      run.status === "skipped" &&
      ((run.source === "cron" && run.resultSummary === "CRON_TARGET_DISABLED") ||
        (run.source === "kanban" && run.resultSummary === "KANBAN_TARGET_DISABLED"));
    const canceledBeforeDispatch =
      run.source === "chat" &&
      run.status === "canceled" &&
      run.startedAt === null &&
      run.runtimeSessionRef === null &&
      run.runtimeTurnRef === null &&
      run.runtimeAttemptRef === null &&
      run.contextSnapshotId === null &&
      run.resultSummary === null &&
      run.retryOf === null &&
      run.idempotencyKey.startsWith("shoggoth:chat-send:");
    const disabledTargetAudit = skippedDisabledTarget || canceledBeforeDispatch;
    if (!existing && (!runProfile || (runProfile.enabled !== true && !disabledTargetAudit))) {
      throw storeError(
        runProfile ? "AGENT_PROFILE_DISABLED" : "UNKNOWN_AGENT_PROFILE",
        runProfile ? "WorkRun profileId 已停用" : "WorkRun profileId 不存在",
      );
    }
    if (!existing && run.retryOf !== null && !this.workRuns.has(run.retryOf)) {
      throw storeError("UNKNOWN_RETRY_WORK_RUN", "WorkRun retryOf 不存在");
    }
    const expectedEventSeq = existing ? existing.eventSeq + 1 : 1;
    if (run.eventSeq !== expectedEventSeq) {
      throw storeError(
        "WORK_RUN_EVENT_SEQ_CONFLICT",
        `WorkRun.eventSeq 必须单调递增: expected ${expectedEventSeq}, got ${run.eventSeq}`,
      );
    }
    const idempotentId = this.workRunIdempotency.get(run.idempotencyKey);
    if (idempotentId && idempotentId !== run.id) {
      throw storeError("WORK_RUN_IDEMPOTENCY_CONFLICT", "idempotencyKey 已属于另一个 WorkRun");
    }
    this.#assertActiveThreadUnique(run, "THREAD_ACTIVE_TURN_CONFLICT");
    this.#append("work_run.put", run.id, { run });
    this.workRuns.set(run.id, run);
    this.#syncLiveWorkRunIndexes(existing, run);
    this.workRunIdempotency.set(run.idempotencyKey, run.id);
    this.#bumpWorkRunsVersion(run.id);
    return workRunView(run);
  }

  recoverActiveRunAfterServiceRestart(id) {
    this.#assertOpen();
    requireString(id, "WorkRun.id");
    const existing = this.workRuns.get(id);
    if (!existing) throw storeError("WORK_RUN_NOT_FOUND", `WorkRun 不存在: ${id}`);
    if (!ACTIVE_WORK_RUN_STATUSES.has(existing.status)) {
      throw storeError("WORK_RUN_NOT_ACTIVE", `WorkRun 不是 active 状态: ${id}`);
    }
    const controlledNow = this.now();
    const finishedAt =
      existing.startedAt === null ? controlledNow : Math.max(controlledNow, existing.startedAt);
    const candidate = {
      ...clone(existing),
      status: "interrupted",
      eventSeq: existing.eventSeq + 1,
      waitingRequestId: null,
      finishedAt,
      errorCode: "SERVICE_RESTARTED",
    };
    this.#assertNoSensitiveFields(candidate, false);
    assertJsonRoundTripStable(candidate);
    const run = validateWorkRun(candidate);
    for (const field of WORK_RUN_FIELDS) {
      let expected = existing[field];
      if (field === "status") expected = "interrupted";
      else if (field === "eventSeq") expected = existing.eventSeq + 1;
      else if (field === "waitingRequestId") expected = null;
      else if (field === "finishedAt") expected = finishedAt;
      else if (field === "errorCode") expected = "SERVICE_RESTARTED";
      const unchanged =
        field === "runtimeSessionRef" || field === "runtimeTurnRef" || field === "runtimeAttemptRef"
          ? sameRuntimeRef(run[field], expected)
          : run[field] === expected;
      if (!unchanged) {
        throw storeError(
          "WORK_RUN_RECOVERY_DIFF_INVALID",
          `WorkRun recovery 非法修改字段: ${field}`,
        );
      }
    }
    this.#assertBindingImmutable(existing, run, "WORK_RUN_BINDING_IMMUTABLE");
    this.#assertWorkRunIdentityImmutable(existing, run, "WORK_RUN_IDENTITY_IMMUTABLE");
    if (
      !this.agentProfiles.has(run.profileId) ||
      (run.retryOf !== null && !this.workRuns.has(run.retryOf))
    ) {
      throw storeError("WORK_RUN_RECOVERY_REFERENCE_INVALID", "WorkRun recovery 引用无效");
    }
    const idempotentId = this.workRunIdempotency.get(run.idempotencyKey);
    if (idempotentId !== run.id) {
      throw storeError("WORK_RUN_IDEMPOTENCY_CONFLICT", "WorkRun recovery idempotencyKey 无效");
    }
    this.#assertActiveThreadUnique(run, "THREAD_ACTIVE_TURN_CONFLICT");
    this.#append("work_run.put", run.id, { run }, false);
    this.workRuns.set(run.id, run);
    this.#syncLiveWorkRunIndexes(existing, run);
    this.#bumpWorkRunsVersion(run.id);
    return workRunView(run);
  }

  #assertOpen() {
    if (this.commitUncertain) {
      throw storeError("STORE_COMMIT_UNCERTAIN", "ProductStore 提交状态不确定，必须重新打开");
    }
    if (!this.opened) throw storeError("STORE_NOT_OPEN", "ProductStore 尚未打开");
  }

  #withSensitiveValueMatcher(action) {
    if (!this.sensitiveValueMatcherSessionFactory) return action();
    if (this.activeSensitiveValueMatcher) {
      throw storeError("STORE_REENTRANT_WRITE", "ProductStore 不允许重入写入");
    }
    let actionError = null;
    try {
      return this.sensitiveValueMatcherSessionFactory((matcher) => {
        if (typeof matcher !== "function") {
          throw storeError("STORE_SENSITIVE_VALUE_CHECK_FAILED", "敏感值 matcher session 无效");
        }
        this.activeSensitiveValueMatcher = matcher;
        try {
          return action();
        } catch (error) {
          actionError = error;
          throw error;
        } finally {
          this.activeSensitiveValueMatcher = null;
        }
      });
    } catch {
      if (actionError) throw actionError;
      throw storeError("STORE_SENSITIVE_VALUE_CHECK_FAILED", "敏感值判定器执行失败");
    }
  }

  #readSnapshot() {
    if (!this.#lstatIfExists(this.paths.stateSnapshotPath)) return;
    let snapshot;
    const fd = this.#openExistingSafe(this.paths.stateSnapshotPath, this.fs.constants.O_RDONLY);
    try {
      const original = this.fs.readFileSync(fd);
      this.legacySourceFiles?.set("snapshot", Buffer.from(original));
      snapshot = JSON.parse(original.toString("utf8"));
    } catch (error) {
      throw storeError(
        "STORE_CORRUPT_SNAPSHOT",
        `无法读取 ProductStore snapshot: ${error.message}`,
      );
    } finally {
      this.fs.closeSync(fd);
    }
    if (!READABLE_PRODUCT_SCHEMA_VERSIONS.includes(snapshot?.schemaVersion)) {
      throw storeError(
        "STORE_SCHEMA_UNSUPPORTED",
        `不支持 ProductStore snapshot schemaVersion: ${String(snapshot?.schemaVersion)}`,
      );
    }
    const snapshotKeys = Object.keys(snapshot);
    const currentShape =
      snapshotKeys.length === SNAPSHOT_FIELDS.length &&
      snapshotKeys.every((key, index) => key === SNAPSHOT_FIELDS[index]);
    if (
      !currentShape ||
      !Number.isSafeInteger(snapshot.lastSeq) ||
      snapshot.lastSeq < 0 ||
      ![
        "agentProfiles",
        "workRuns",
        "modelProviders",
        "runtimeAccounts",
        "runtimeAccountTombstones",
        "runNotes",
        "mcpToolCalls",
      ].every((field) => Array.isArray(snapshot[field])) ||
      typeof snapshot.checksum !== "string" ||
      snapshot.checksum !== snapshotChecksum(snapshot)
    ) {
      throw storeError("STORE_CORRUPT_SNAPSHOT", "ProductStore snapshot 结构无效");
    }
    this.snapshotSchemaVersion = snapshot.schemaVersion;
    if (snapshot.schemaVersion < this.schemaVersion)
      this.legacyProductVersion = snapshot.schemaVersion;
    this.#assertNoSensitiveFields(snapshot, false);
    for (const raw of snapshot.modelProviders || []) {
      const provider = modelProviderFromDisk(raw, snapshot.schemaVersion);
      if (provider.revision !== undefined && provider.revision > snapshot.lastSeq) {
        throw storeError("STORE_CORRUPT_SNAPSHOT", "ModelProvider revision 超过已提交事件序号");
      }
      if (this.modelProviders.has(provider.id)) {
        throw storeError("STORE_CORRUPT_SNAPSHOT", `重复 ModelProvider: ${provider.id}`);
      }
      this.#assertCredentialRefUnique(provider, "STORE_CORRUPT_SNAPSHOT");
      this.modelProviders.set(provider.id, provider);
    }
    for (const raw of snapshot.runtimeAccounts || []) {
      const account = runtimeAccountFromDisk(
        raw,
        "STORE_CORRUPT_SNAPSHOT",
        "snapshot",
        snapshot.schemaVersion,
      );
      if (this.runtimeAccounts.has(account.id)) {
        throw storeError("STORE_CORRUPT_SNAPSHOT", `重复 RuntimeAccount: ${account.id}`);
      }
      this.runtimeAccounts.set(account.id, account);
    }
    for (const raw of snapshot.runtimeAccountTombstones || []) {
      const tombstone = runtimeAccountFromDisk(
        raw,
        "STORE_CORRUPT_SNAPSHOT",
        "snapshot",
        snapshot.schemaVersion,
      );
      if (
        tombstone.isDefault ||
        this.runtimeAccounts.has(tombstone.id) ||
        this.runtimeAccountTombstones.has(tombstone.id)
      ) {
        throw storeError(
          "STORE_CORRUPT_SNAPSHOT",
          `RuntimeAccount tombstone 身份冲突: ${tombstone.id}`,
        );
      }
      this.runtimeAccountTombstones.set(tombstone.id, tombstone);
    }
    this.#ensureDefaultRuntimeAccounts();
    for (const raw of snapshot.agentProfiles) {
      this.#applyAgentProfileFromDisk(
        agentProfileFromDisk(raw, snapshot.schemaVersion),
        "snapshot",
        snapshot.schemaVersion,
      );
    }
    for (const raw of snapshot.workRuns) {
      const profile = this.agentProfiles.get(raw?.profileId);
      this.#applyWorkRunFromDisk(workRunFromDisk(raw, snapshot.schemaVersion, profile), "snapshot");
    }
    for (const raw of snapshot.runNotes || []) {
      this.#applyRunNoteFromDisk(validateRunNote(raw), "snapshot");
    }
    for (const raw of snapshot.mcpToolCalls || []) {
      this.#applyMcpToolCallFromDisk(validateMcpToolCall(raw), "snapshot");
    }
    this.lastEventSeq = snapshot.lastSeq;
  }

  #replayEventLog(afterValidated = () => {}) {
    const target = this.paths.eventLogPath;
    if (!this.#lstatIfExists(target)) {
      if (this.readOnly) throw storeError("STORE_SOURCE_MISSING", "只读 Product journal 缺失");
      afterValidated();
      const fd = this.#openNewSafe(
        target,
        this.fs.constants.O_CREAT | this.fs.constants.O_EXCL | this.fs.constants.O_RDWR,
      );
      try {
        this.fs.fsyncSync(fd);
      } finally {
        this.fs.closeSync(fd);
      }
      this.#fsyncStateDirectory();
      return;
    }
    const fd = this.#openExistingSafe(
      target,
      this.readOnly ? this.fs.constants.O_RDONLY : this.fs.constants.O_RDWR,
    );
    try {
      const bytes = this.fs.readFileSync(fd);
      this.legacySourceFiles?.set("journal", Buffer.from(bytes));
      const lastNewline = bytes.lastIndexOf(0x0a);
      const completeLength = lastNewline < 0 ? 0 : lastNewline + 1;
      const complete = bytes.subarray(0, completeLength).toString("utf8");
      const lines = complete.length === 0 ? [] : complete.slice(0, -1).split("\n");
      let expectedSeq = this.lastEventSeq + 1;
      let previousLogSeq = null;
      for (let index = 0; index < lines.length; index += 1) {
        let event;
        try {
          event = JSON.parse(lines[index]);
        } catch {
          throw storeError(
            "STORE_CORRUPT_EVENT_LOG",
            `events.jsonl 第 ${index + 1} 行不是有效 JSON`,
          );
        }
        this.#validateEnvelope(event, index + 1);
        if (previousLogSeq !== null && event.seq !== previousLogSeq + 1) {
          throw storeError("STORE_CORRUPT_EVENT_LOG", `events.jsonl 物理 seq 不连续: ${event.seq}`);
        }
        previousLogSeq = event.seq;
        if (event.seq <= this.lastEventSeq) continue;
        if (event.seq !== expectedSeq) {
          throw storeError("STORE_CORRUPT_EVENT_LOG", `events.jsonl seq 不连续: ${event.seq}`);
        }
        this.#applyEvent(event);
        this.lastEventSeq = event.seq;
        expectedSeq += 1;
      }
      afterValidated();
      if (completeLength !== bytes.length) {
        if (this.readOnly)
          throw storeError("STORE_TRANSACTION_UNSETTLED", "只读 Product journal 拒绝未闭合尾部");
        // 只有完整前缀已经全部验证后才截掉崩溃尾部；使用已 pin inode 的 fd 截断。
        this.fs.ftruncateSync(fd, completeLength);
        this.fs.fsyncSync(fd);
      }
    } finally {
      this.fs.closeSync(fd);
    }
  }

  #validateEnvelope(event, line) {
    if (!READABLE_PRODUCT_SCHEMA_VERSIONS.includes(event?.schemaVersion)) {
      throw storeError(
        "STORE_SCHEMA_UNSUPPORTED",
        `不支持 events.jsonl 第 ${line} 行 schemaVersion: ${String(event?.schemaVersion)}`,
      );
    }
    if (
      !Number.isSafeInteger(event.seq) ||
      event.seq < 1 ||
      typeof event.aggregateId !== "string" ||
      !event.aggregateId ||
      typeof event.type !== "string" ||
      !event.type ||
      !Number.isSafeInteger(event.time) ||
      event.time < 0 ||
      !event.payload ||
      typeof event.payload !== "object" ||
      Array.isArray(event.payload) ||
      typeof event.checksum !== "string" ||
      event.checksum !== eventChecksum(event)
    ) {
      throw storeError("STORE_CORRUPT_EVENT_LOG", `events.jsonl 第 ${line} 行 envelope/校验和无效`);
    }
    if (
      this.snapshotSchemaVersion !== this.schemaVersion &&
      event.schemaVersion < this.schemaVersion
    ) {
      this.legacyProductVersion = Math.max(this.legacyProductVersion ?? 0, event.schemaVersion);
    }
    this.#assertNoSensitiveFields(event.payload, false);
  }

  #applyEvent(event) {
    if (
      event.type === "runtime_account.put" &&
      event.payload?.account &&
      Object.keys(event.payload).length === 1
    ) {
      const account = runtimeAccountFromDisk(
        event.payload.account,
        "STORE_CORRUPT_EVENT_LOG",
        "events.jsonl",
        event.schemaVersion,
      );
      if (account.id !== event.aggregateId) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "RuntimeAccount aggregateId 不匹配");
      }
      const existing = this.runtimeAccounts.get(account.id);
      const tombstone = existing ? null : this.runtimeAccountTombstones.get(account.id) || null;
      this.#assertRuntimeAccountIdentityImmutable(
        existing || tombstone,
        account,
        "STORE_CORRUPT_EVENT_LOG",
      );
      this.runtimeAccounts.set(account.id, account);
      this.runtimeAccountTombstones.delete(account.id);
      return;
    }
    if (
      event.type === "runtime_account.delete" &&
      event.payload &&
      Object.keys(event.payload).length === 0
    ) {
      const account = this.runtimeAccounts.get(event.aggregateId);
      if (
        !account ||
        account.isDefault ||
        [...this.agentProfiles.values()].some((profile) =>
          profile.bindings.some((binding) => binding.runtimeAccountId === event.aggregateId),
        )
      ) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "events.jsonl 删除了受保护的 RuntimeAccount");
      }
      this.runtimeAccounts.delete(event.aggregateId);
      this.runtimeAccountTombstones.set(event.aggregateId, account);
      return;
    }
    if (event.type === "model_provider.put" && event.payload?.provider) {
      const provider = modelProviderFromDisk(event.payload.provider, event.schemaVersion);
      if (provider.revision !== undefined && provider.revision !== event.seq) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "ModelProvider revision 与事件序号不匹配");
      }
      if (provider.id !== event.aggregateId) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "ModelProvider aggregateId 不匹配");
      }
      this.#assertCredentialRefUnique(provider, "STORE_CORRUPT_EVENT_LOG");
      this.modelProviders.set(provider.id, provider);
      return;
    }
    if (
      event.type === "model_provider.delete" &&
      event.payload &&
      Object.keys(event.payload).length === 0
    ) {
      if (!this.modelProviders.has(event.aggregateId)) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "删除的 ModelProvider 不存在");
      }
      if (
        [...this.agentProfiles.values()].some(
          (profile) => profile.providerRef === event.aggregateId,
        )
      ) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "events.jsonl 删除了仍被引用的 ModelProvider");
      }
      this.modelProviders.delete(event.aggregateId);
      return;
    }
    if (event.type === "agent_profile.put" && event.payload?.profile) {
      const payloadKeys = Object.keys(event.payload);
      const validPayload = payloadKeys.length === 1 && payloadKeys[0] === "profile";
      if (!validPayload) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "AgentProfile event payload 无效");
      }
      const decoded = agentProfileFromDisk(event.payload.profile, event.schemaVersion);
      if (decoded.profile.id !== event.aggregateId) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "AgentProfile aggregateId 不匹配");
      }
      this.#applyAgentProfileFromDisk(decoded, "events.jsonl", event.schemaVersion, event.time);
      return;
    }
    if (event.type === "work_run.put" && event.payload?.run) {
      const run = workRunFromDisk(
        event.payload.run,
        event.schemaVersion,
        this.agentProfiles.get(event.payload.run?.profileId),
      );
      if (run.id !== event.aggregateId) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "WorkRun aggregateId 不匹配");
      }
      this.#applyWorkRunFromDisk(run, "events.jsonl");
      return;
    }
    if (
      event.type === "run_note.add" &&
      event.payload?.note &&
      Object.keys(event.payload).length === 1 &&
      Object.prototype.hasOwnProperty.call(event.payload, "note")
    ) {
      const note = validateRunNote(event.payload.note);
      if (note.id !== event.aggregateId) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "RunNote aggregateId 不匹配");
      }
      this.#applyRunNoteFromDisk(note, "events.jsonl");
      return;
    }
    if (
      event.type === "mcp_tool_call.put" &&
      event.payload?.call &&
      Array.isArray(event.payload?.evictedIds) &&
      Object.keys(event.payload).length === 2 &&
      Object.prototype.hasOwnProperty.call(event.payload, "call") &&
      Object.prototype.hasOwnProperty.call(event.payload, "evictedIds")
    ) {
      const call = validateMcpToolCall(event.payload.call);
      if (
        call.id !== event.aggregateId ||
        event.payload.evictedIds.some(
          (id) => typeof id !== "string" || !/^mcp-call-[a-f0-9]{48}$/u.test(id),
        )
      ) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "McpToolCall envelope 无效");
      }
      const evictedIds = new Set(event.payload.evictedIds);
      if (evictedIds.size !== event.payload.evictedIds.length || evictedIds.has(call.id)) {
        throw storeError("STORE_CORRUPT_EVENT_LOG", "McpToolCall eviction 无效");
      }
      for (const id of evictedIds) {
        const evicted = this.mcpToolCalls.get(id);
        if (!evicted || evicted.status !== "completed") {
          throw storeError("STORE_CORRUPT_EVENT_LOG", "McpToolCall eviction 引用无效");
        }
      }
      for (const id of evictedIds) this.mcpToolCalls.delete(id);
      this.#applyMcpToolCallFromDisk(call, "events.jsonl");
      return;
    }
    throw storeError("STORE_CORRUPT_EVENT_LOG", `未知 ProductStore event type: ${event.type}`);
  }

  #applyWorkRunFromDisk(run, source) {
    const existing = this.workRuns.get(run.id);
    const corruptCode =
      source === "snapshot" ? "STORE_CORRUPT_SNAPSHOT" : "STORE_CORRUPT_EVENT_LOG";
    const profile = this.agentProfiles.get(run.profileId);
    if (profile) this.#assertWorkRunRuntimeBinding(run, profile, corruptCode);
    this.#assertBindingImmutable(existing, run, corruptCode);
    this.#assertWorkRunIdentityImmutable(existing, run, corruptCode);
    if (
      !this.agentProfiles.has(run.profileId) ||
      (run.retryOf !== null && !this.workRuns.has(run.retryOf))
    ) {
      throw storeError(corruptCode, `${source} 的 WorkRun 引用无效`);
    }
    if (existing && run.eventSeq !== existing.eventSeq + 1) {
      throw storeError(
        "STORE_CORRUPT_EVENT_LOG",
        `${source} 的 WorkRun eventSeq/idempotencyKey 无效`,
      );
    }
    const previousId = this.workRunIdempotency.get(run.idempotencyKey);
    if (previousId && previousId !== run.id) {
      throw storeError("STORE_CORRUPT_EVENT_LOG", `${source} 含冲突 idempotencyKey`);
    }
    this.#assertActiveThreadUnique(run, corruptCode);
    this.workRuns.set(run.id, run);
    this.#syncLiveWorkRunIndexes(existing, run);
    this.workRunIdempotency.set(run.idempotencyKey, run.id);
    this.#bumpWorkRunsVersion(run.id);
  }

  #applyRunNoteFromDisk(note, source) {
    const corruptCode =
      source === "snapshot" ? "STORE_CORRUPT_SNAPSHOT" : "STORE_CORRUPT_EVENT_LOG";
    const run = this.workRuns.get(note.runId);
    if (
      this.runNotes.has(note.id) ||
      !run ||
      !this.agentProfiles.has(note.profileId) ||
      run.profileId !== note.profileId ||
      (note.kind === "progress" && (run.source !== "kanban" || run.sourceId !== note.cardId))
    ) {
      throw storeError(corruptCode, `${source} 的 RunNote 引用或身份无效`);
    }
    const perRun = this.runNoteCountByRun.get(note.runId) || 0;
    if (this.runNotes.size >= this.maxRunNotes || perRun >= this.maxRunNotesPerRun) {
      throw storeError(corruptCode, `${source} 的 RunNote 超过容量`);
    }
    this.runNotes.set(note.id, note);
    this.runNoteCountByRun.set(note.runId, perRun + 1);
  }

  #applyMcpToolCallFromDisk(call, source) {
    const corruptCode =
      source === "snapshot" ? "STORE_CORRUPT_SNAPSHOT" : "STORE_CORRUPT_EVENT_LOG";
    const existing = this.mcpToolCalls.get(call.id);
    if (!this.agentProfiles.has(call.profileId)) {
      throw storeError(corruptCode, `${source} 的 McpToolCall Profile 引用无效`);
    }
    if (source === "snapshot") {
      if (existing || this.mcpToolCalls.size >= this.maxMcpToolCalls) {
        throw storeError(corruptCode, `${source} 的 McpToolCall 身份或容量无效`);
      }
    } else if (!existing) {
      if (call.status !== "pending" || this.mcpToolCalls.size >= this.maxMcpToolCalls) {
        throw storeError(corruptCode, `${source} 的 McpToolCall begin 无效`);
      }
    } else if (
      existing.status !== "pending" ||
      call.status !== "completed" ||
      ["id", "profileId", "callId", "name", "fingerprint", "operationId", "createdAt"].some(
        (field) => existing[field] !== call[field],
      ) ||
      JSON.stringify(existing.binding) !== JSON.stringify(call.binding)
    ) {
      throw storeError(corruptCode, `${source} 的 McpToolCall transition 无效`);
    }
    const totalBytes = [...this.mcpToolCalls.values()]
      .filter((candidate) => candidate.status === "completed" && candidate.id !== call.id)
      .reduce(
        (total, candidate) => total + Buffer.byteLength(JSON.stringify(candidate.result), "utf8"),
        call.status === "completed" ? Buffer.byteLength(JSON.stringify(call.result), "utf8") : 0,
      );
    if (totalBytes > this.maxMcpToolResultBytesTotal) {
      throw storeError(corruptCode, `${source} 的 McpToolCall result 总容量无效`);
    }
    this.mcpToolCalls.set(call.id, call);
  }

  #ensureDefaultRuntimeAccounts() {
    for (const template of DEFAULT_RUNTIME_ACCOUNTS) {
      const existing = this.runtimeAccounts.get(template.id);
      if (!existing) {
        this.runtimeAccounts.set(template.id, clone(template));
        continue;
      }
      this.#assertRuntimeAccountFixedIdentity(
        template,
        existing,
        "STORE_RUNTIME_ACCOUNT_DEFAULT_CONFLICT",
      );
    }
  }

  #assertRuntimeAccountIdentityImmutable(existing, candidate, code) {
    if (!existing) return;
    this.#assertRuntimeAccountFixedIdentity(existing, candidate, code);
    if (
      existing.updatedAt !== null &&
      (candidate.updatedAt === null || candidate.updatedAt < existing.updatedAt)
    ) {
      throw storeError(code, "RuntimeAccount.updatedAt 不可倒退");
    }
  }

  #assertRuntimeAccountFixedIdentity(existing, candidate, code) {
    for (const field of [
      "runtime",
      "kind",
      "installationKind",
      "homeKind",
      "isDefault",
      "createdAt",
    ]) {
      if (candidate[field] !== existing[field]) {
        throw storeError(code, `RuntimeAccount.${field} 创建后不可变更`);
      }
    }
  }

  #runtimeAccountForProfileWrite(profile) {
    const account = this.runtimeAccounts.get(profile.runtimeAccountId);
    if (!account)
      throw storeError("UNKNOWN_RUNTIME_ACCOUNT", "AgentProfile.runtimeAccountId 不存在");
    if (account.runtime !== profile.runtime)
      throw storeError(
        "RUNTIME_ACCOUNT_PROFILE_MISMATCH",
        "AgentProfile runtime 与 RuntimeAccount runtime 不一致",
      );
    this.#assertBuiltinRuntimeAccountBinding(profile, account, "AGENT_PROFILE_IDENTITY_CONFLICT");
    return account;
  }

  #applyAgentProfileFromDisk(decoded, source) {
    const profile = decoded.profile;
    const corruptCode =
      source === "snapshot" ? "STORE_CORRUPT_SNAPSHOT" : "STORE_CORRUPT_EVENT_LOG";
    if (source === "snapshot" && this.agentProfiles.has(profile.id))
      throw storeError(corruptCode, `重复 AgentProfile: ${profile.id}`);
    if (profile.id === DEFAULT_AGENT_PROFILE_ID && !defaultAgentProfileIdentityMatches(profile)) {
      throw storeError(corruptCode, "保留的 Shoggoth profile 稳定身份无效");
    }
    const existing = this.agentProfiles.get(profile.id);
    if (existing) this.#assertBindingTransition(existing, profile, corruptCode);
    this.#assertBuiltinProfileIdentity(profile, corruptCode);
    this.#assertAgentProfileIdentityUnique(profile, corruptCode);
    if (
      profile.isDefault &&
      [...this.agentProfiles.values()].some(
        (candidate) => candidate.isDefault && candidate.id !== profile.id,
      )
    ) {
      throw storeError(corruptCode, `${source} 产生多个默认 AgentProfile`);
    }
    if (profile.providerRef !== null && !this.modelProviders.has(profile.providerRef)) {
      throw storeError(corruptCode, `${source} 的 AgentProfile Provider 引用无效`);
    }
    const account = this.runtimeAccounts.get(profile.runtimeAccountId);
    if (!account || account.runtime !== profile.runtime)
      throw storeError(corruptCode, "AgentProfile RuntimeAccount 引用无效");
    this.#assertBuiltinRuntimeAccountBinding(profile, account, corruptCode);
    this.#assertAgentBindingReferences(profile, corruptCode);
    this.agentProfiles.set(profile.id, profile);
  }

  #assertAllReferences() {
    const danglingProfileProvider = [...this.agentProfiles.values()].find(
      (profile) => profile.providerRef !== null && !this.modelProviders.has(profile.providerRef),
    );
    const invalidProfile = [...this.agentProfiles.values()].find((profile) =>
      profile.bindings.some((binding) => {
        const account = this.runtimeAccounts.get(binding.runtimeAccountId);
        return !account || account.runtime !== binding.runtime;
      }),
    );
    if (!danglingProfileProvider && !invalidProfile) return;
    throw storeError("STORE_CORRUPT_EVENT_LOG", "ProductStore RuntimeAccount/Profile 引用无效");
  }

  #assertAgentBindingReferences(profile, code) {
    for (const binding of profile.bindings) {
      const account = this.runtimeAccounts.get(binding.runtimeAccountId);
      if (!account || account.runtime !== binding.runtime) {
        throw storeError(code, "Binding 必须引用该 Runtime 已有的账号");
      }
    }
  }

  #assertBindingTransition(previous, next, code) {
    const same =
      JSON.stringify(validateBindingState(previous)) === JSON.stringify(validateBindingState(next));
    if (
      (same && next.bindingsRevision !== previous.bindingsRevision) ||
      (!same && next.bindingsRevision !== previous.bindingsRevision + 1)
    ) {
      throw storeError(code, "Binding 集合 revision 不连续");
    }
    for (const before of previous.bindings) {
      const after = next.bindings.find((binding) => binding.id === before.id);
      if (
        after &&
        (after.runtime !== before.runtime ||
          after.createdAt !== before.createdAt ||
          after.revision < before.revision ||
          after.updatedAt < before.updatedAt ||
          (after.revision === before.revision && JSON.stringify(after) !== JSON.stringify(before)))
      ) {
        throw storeError(code, "Binding 身份或 revision 不可倒退");
      }
      if (
        (!after || !after.enabled || after.runtimeAccountId !== before.runtimeAccountId) &&
        this.#bindingInUse(previous.id, before)
      )
        throw storeError(code, "活跃 WorkRun 引用的 Binding 不可移除或改绑");
    }
    for (const operation of previous.bindingOperations) {
      if (
        !next.bindingOperations.some((entry) => JSON.stringify(entry) === JSON.stringify(operation))
      ) {
        throw storeError(code, "Binding operation receipt 不可删除或更换");
      }
    }
  }

  #assertCredentialRefUnique(candidate, code) {
    if (candidate.credentialRef === null) return;
    const owner = [...this.modelProviders.values()].find(
      (provider) =>
        provider.id !== candidate.id && provider.credentialRef === candidate.credentialRef,
    );
    if (owner) throw storeError(code, "ModelProvider.credentialRef 已属于另一个 Provider");
  }

  #assertBuiltinProfileIdentity(candidate, code) {
    for (const spec of BUILTIN_CLI_AGENT_PROFILES) {
      const identityMatches =
        candidate.backendId === spec.backendId &&
        candidate.agentId === spec.agentId &&
        candidate.isDefault === false;
      if (candidate.id === spec.id && !identityMatches) {
        throw storeError(code, `内置 AgentProfile 稳定身份冲突: ${spec.name}`);
      }
      if (
        candidate.id !== spec.id &&
        (candidate.agentId === spec.agentId ||
          (candidate.runtime === spec.runtime &&
            candidate.runtimeProfileId === spec.runtimeProfileId))
      ) {
        throw storeError(code, `内置 AgentProfile 命名空间已被占用: ${spec.name}`);
      }
      const occupied = [...this.agentProfiles.values()].find(
        (profile) =>
          profile.id !== candidate.id &&
          (profile.agentId === spec.agentId ||
            (profile.runtime === spec.runtime &&
              profile.runtimeProfileId === spec.runtimeProfileId)),
      );
      if (candidate.id === spec.id && occupied) {
        throw storeError(code, `内置 AgentProfile 命名空间已被占用: ${spec.name}`);
      }
    }
  }

  #assertBuiltinRuntimeAccountBinding(profile, account, code) {
    if (!builtinRuntimeAccountBindingMatches(profile, account)) {
      throw storeError(code, "AgentProfile RuntimeAccount binding 无效");
    }
  }

  #assertAgentProfileIdentityUnique(candidate, code) {
    const conflict = [...this.agentProfiles.values()].find(
      (profile) =>
        profile.id !== candidate.id &&
        (profile.agentId === candidate.agentId ||
          (profile.bindings || [profile]).some((left) =>
            (candidate.bindings || [candidate]).some(
              (right) =>
                left.runtime === right.runtime && left.runtimeProfileId === right.runtimeProfileId,
            ),
          )),
    );
    if (conflict) {
      throw storeError(code, "AgentProfile agentId/runtimeProfileId 必须全局唯一");
    }
  }

  #assertBindingImmutable(existing, candidate, code) {
    if (!existing) return;
    for (const field of ["runtimeSessionRef", "runtimeTurnRef"]) {
      if (existing[field] !== null && !sameRuntimeRef(candidate[field], existing[field])) {
        throw storeError(code, `WorkRun.${field} 非空后不可清空或更换`);
      }
    }
    if (
      existing.runtimeAttemptRef === null &&
      candidate.runtimeAttemptRef != null &&
      (existing.status !== "starting" ||
        existing.runtimeSessionRef !== null ||
        existing.runtimeTurnRef !== null)
    ) {
      throw storeError(code, "不能为已接受的执行补造准备身份");
    }
    if (
      existing.runtimeAttemptRef?.dispatchState === "prepared" &&
      (candidate.runtimeSessionRef !== null || candidate.runtimeTurnRef !== null)
    ) {
      throw storeError(code, "接受引用需要先持久化写出标记");
    }
    if (existing.runtimeAttemptRef !== null) {
      const before = existing.runtimeAttemptRef,
        after = candidate.runtimeAttemptRef ?? null;
      const unsentRequeue =
        before.dispatchState === "prepared" &&
        candidate.status === "queued" &&
        existing.status === "starting" &&
        existing.runtimeSessionRef === null &&
        existing.runtimeTurnRef === null &&
        candidate.runtimeSessionRef === null &&
        candidate.runtimeTurnRef === null &&
        after === null;
      const monotonic =
        after &&
        Object.keys(before).every((key) =>
          key === "dispatchState"
            ? before[key] === after[key] ||
              (before[key] === "prepared" && after[key] === "write_attempted")
            : before[key] === after[key],
        );
      if (!unsentRequeue && !monotonic)
        throw storeError(code, "WorkRun attempt 不能更换或撤回写出证据");
    }
    if (
      existing.contextSnapshotId !== null &&
      candidate.contextSnapshotId !== existing.contextSnapshotId
    ) {
      // A proven-unsent attempt can be requeued before native ownership is
      // bound. Re-admission freezes a new plan; the append-only journal retains
      // the previous snapshot. An accepted/running request remains immutable.
      const replanning =
        existing.status === "queued" &&
        candidate.status === "starting" &&
        existing.startedAt === null &&
        existing.waitingRequestId === null &&
        existing.runtimeSessionRef === null &&
        existing.runtimeTurnRef === null &&
        candidate.runtimeSessionRef === null &&
        candidate.runtimeTurnRef === null &&
        candidate.contextSnapshotId !== null;
      if (!replanning) throw storeError(code, "WorkRun.contextSnapshotId 接收后不可清空或更换");
    }
  }

  #assertWorkRunRuntimeBinding(run, profile, code) {
    for (const ref of [run.runtimeSessionRef, run.runtimeTurnRef, run.runtimeAttemptRef]) {
      if (ref === null) continue;
      const matched = (profile.bindings || [profile]).some(
        (binding) =>
          ref.runtime === binding.runtime &&
          ref.runtimeProfileId === binding.runtimeProfileId &&
          ref.runtimeAccountId === binding.runtimeAccountId,
      );
      // A terminal WorkRun owns its immutable historical ref even if that
      // Binding is later removed. Only live work requires a current Binding.
      if (!matched && (run.status === "queued" || ACTIVE_WORK_RUN_STATUSES.has(run.status))) {
        throw storeError(code, "WorkRun Runtime ref 与 AgentProfile binding 不匹配");
      }
    }
  }

  #assertWorkRunIdentityImmutable(existing, candidate, code) {
    if (!existing) return;
    for (const field of [
      "source",
      "sourceId",
      "idempotencyKey",
      "profileId",
      "workspace",
      "retryOf",
    ]) {
      if (candidate[field] !== existing[field]) {
        throw storeError(code, `WorkRun.${field} 创建后不可变更`);
      }
    }
  }

  #assertActiveThreadUnique(candidate, code) {
    const key = this.#activeThreadKey(candidate);
    if (key === null) return;
    const ownerId = this.activeThreadOwners.get(key);
    if (ownerId && ownerId !== candidate.id) {
      const owned = candidate.runtimeSessionRef ?? candidate.runtimeAttemptRef;
      throw storeError(code, `Runtime session ${owned.sessionId} 已绑定 active Run ${ownerId}`);
    }
  }

  #append(type, aggregateId, payload, includeRequiredMatcher = true) {
    if (this.readOnly) throw storeError("STORE_READ_ONLY", "只读 Product 禁止写入");
    this.#assertNoSensitiveFields(payload, includeRequiredMatcher);
    const event = {
      schemaVersion: this.schemaVersion,
      seq: this.lastEventSeq + 1,
      aggregateId,
      type,
      time: this.now(),
      payload: clone(payload),
    };
    event.checksum = eventChecksum(event);
    const fd = this.#openExistingSafe(
      this.paths.eventLogPath,
      this.fs.constants.O_WRONLY | this.fs.constants.O_APPEND,
    );
    let writeAttempted = false;
    let operationError = null;
    let closeError = null;
    try {
      this.fs.fchmodSync(fd, 0o600);
      writeAttempted = true;
      writeFully(this.fs, fd, `${JSON.stringify(event)}\n`);
      this.fs.fsyncSync(fd);
    } catch (error) {
      operationError = error;
    }
    try {
      this.fs.closeSync(fd);
    } catch (error) {
      closeError = error;
    }
    if (operationError || closeError) {
      if (writeAttempted) {
        this.commitUncertain = true;
        const uncertain = storeError(
          "STORE_COMMIT_UNCERTAIN",
          "ProductStore event 提交状态不确定，必须重新打开",
        );
        uncertain.cause = operationError || closeError;
        this.commitError = uncertain;
        throw uncertain;
      }
      throw operationError || closeError;
    }
    this.lastEventSeq = event.seq;
    return clone(event);
  }

  #writeSnapshot() {
    if (this.readOnly) throw storeError("STORE_READ_ONLY", "只读 Product 禁止 snapshot 写入");
    const snapshot = {
      schemaVersion: this.schemaVersion,
      lastSeq: this.lastEventSeq,
      modelProviders: [...this.modelProviders.values()].map(clone),
      runtimeAccounts: [...this.runtimeAccounts.values()].map(clone),
      runtimeAccountTombstones: [...this.runtimeAccountTombstones.values()].map(clone),
      agentProfiles: [...this.agentProfiles.values()].map((profile) =>
        clone(profileToDisk(profile)),
      ),
      workRuns: [...this.workRuns.values()].map(clone),
      runNotes: [...this.runNotes.values()].map(clone),
      mcpToolCalls: [...this.mcpToolCalls.values()].map(clone),
    };
    snapshot.checksum = snapshotChecksum(snapshot);
    for (const run of this.workRuns.values()) {
      this.#assertActiveThreadUnique(run, "STORE_CORRUPT_SNAPSHOT");
    }
    this.#assertNoSensitiveFields(snapshot, false);
    const tempPath = `${this.paths.stateSnapshotPath}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    const logTempPath = `${this.paths.eventLogPath}.${process.pid}.${crypto.randomBytes(8).toString("hex")}.tmp`;
    let fd;
    let logFd;
    try {
      fd = this.#openNewSafe(
        tempPath,
        this.fs.constants.O_CREAT | this.fs.constants.O_EXCL | this.fs.constants.O_WRONLY,
      );
      writeFully(this.fs, fd, `${JSON.stringify(snapshot)}\n`);
      this.fs.fchmodSync(fd, 0o600);
      this.fs.fsyncSync(fd);
      this.fs.closeSync(fd);
      fd = undefined;
      this.#assertSafeExistingPath(this.paths.stateSnapshotPath, true);
      this.fs.renameSync(tempPath, this.paths.stateSnapshotPath);
      this.#fsyncStateDirectory();
      logFd = this.#openNewSafe(
        logTempPath,
        this.fs.constants.O_CREAT | this.fs.constants.O_EXCL | this.fs.constants.O_WRONLY,
      );
      this.fs.fsyncSync(logFd);
      this.fs.closeSync(logFd);
      logFd = undefined;
      this.#assertSafeExistingPath(this.paths.eventLogPath);
      this.fs.renameSync(logTempPath, this.paths.eventLogPath);
      this.#fsyncStateDirectory();
    } finally {
      if (fd !== undefined) this.fs.closeSync(fd);
      if (logFd !== undefined) this.fs.closeSync(logFd);
      try {
        this.fs.unlinkSync(tempPath);
      } catch (error) {
        // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
        if (error.code !== "ENOENT") throw error;
      }
      try {
        this.fs.unlinkSync(logTempPath);
      } catch (error) {
        // biome-ignore lint/correctness/noUnsafeFinally: intentional fail-closed cleanup check in finally
        if (error.code !== "ENOENT") throw error;
      }
    }
  }

  #lstatIfExists(target) {
    try {
      return this.fs.lstatSync(target);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  #validateSafeFileStat(stat, target) {
    if (stat.isSymbolicLink?.())
      throw storeError("UNSAFE_SYMLINK", `拒绝状态文件 symlink: ${target}`);
    if (!stat.isFile?.()) throw storeError("UNSAFE_PATH", `状态路径不是普通文件: ${target}`);
    if (stat.nlink !== 1) throw storeError("UNSAFE_HARDLINK", `拒绝状态文件 hardlink: ${target}`);
    return stat;
  }

  #openExistingSafe(target, flags) {
    const before = this.#validateSafeFileStat(this.fs.lstatSync(target), target);
    const noFollow = this.fs.constants.O_NOFOLLOW || 0;
    let fd;
    try {
      fd = this.fs.openSync(target, flags | noFollow);
      const opened = this.#validateSafeFileStat(this.fs.fstatSync(fd), target);
      if (before.dev !== opened.dev || before.ino !== opened.ino) {
        throw storeError("UNSAFE_PATH", `状态文件 inode 在打开时变化: ${target}`);
      }
      return fd;
    } catch (error) {
      if (fd !== undefined) this.fs.closeSync(fd);
      if (error.code === "ELOOP")
        throw storeError("UNSAFE_SYMLINK", `拒绝状态文件 symlink: ${target}`);
      throw error;
    }
  }

  #openNewSafe(target, flags) {
    const noFollow = this.fs.constants.O_NOFOLLOW || 0;
    let fd;
    try {
      fd = this.fs.openSync(target, flags | noFollow, 0o600);
      this.#validateSafeFileStat(this.fs.fstatSync(fd), target);
      this.fs.fchmodSync(fd, 0o600);
      return fd;
    } catch (error) {
      if (fd !== undefined) this.fs.closeSync(fd);
      if (error.code === "ELOOP")
        throw storeError("UNSAFE_SYMLINK", `拒绝状态文件 symlink: ${target}`);
      throw error;
    }
  }

  #assertSafeExistingPath(target, allowMissing = false) {
    const stat = this.#lstatIfExists(target);
    if (!stat) {
      if (allowMissing) return;
      throw storeError("UNSAFE_PATH", `状态文件不存在: ${target}`);
    }
    const fd = this.#openExistingSafe(target, this.fs.constants.O_RDONLY);
    this.fs.closeSync(fd);
  }

  #fsyncStateDirectory() {
    const dirFd = this.fs.openSync(
      path.dirname(this.paths.stateSnapshotPath),
      this.fs.constants.O_RDONLY,
    );
    try {
      this.fs.fsyncSync(dirFd);
    } finally {
      this.fs.closeSync(dirFd);
    }
  }

  #assertNoSensitiveFields(value, includeRequiredMatcher = true) {
    assertNoSensitiveFields(value, "payload", new Set(), (candidate) => {
      const candidateBytes = Buffer.from(candidate, "utf8");
      let matched = false;
      for (const registered of this.sensitiveValueBuffers) {
        if (candidateBytes.length < registered.length) continue;
        for (let offset = 0; offset <= candidateBytes.length - registered.length; offset += 1) {
          matched =
            crypto.timingSafeEqual(
              candidateBytes.subarray(offset, offset + registered.length),
              registered,
            ) || matched;
        }
      }
      if (matched) return true;
      const matchers = includeRequiredMatcher
        ? [
            this.isSensitiveValue,
            this.activeSensitiveValueMatcher || this.requiredSensitiveValueMatcher,
          ]
        : [this.isSensitiveValue];
      for (const matcher of matchers) {
        if (!matcher) continue;
        try {
          if (matcher(candidate) === true) return true;
        } catch {
          throw storeError("STORE_SENSITIVE_VALUE_CHECK_FAILED", "敏感值判定器执行失败");
        }
      }
      return false;
    });
  }
}

module.exports = {
  AGENT_PROFILE_FIELDS,
  BINDING_AGENT_PROFILE_FIELDS,
  BACKEND_ID_PATTERN,
  DEFAULT_AGENT_PROFILE_ID,
  DEFAULT_AGENT_PROFILE_UUID,
  DEFAULT_RUNTIME_PROFILE_ID,
  JsonlProductStore,
  MCP_TOOL_CALL_FIELDS,
  MODEL_PROVIDER_FIELDS,
  MODEL_PROVIDER_KINDS,
  MODEL_PROVIDER_VALIDATION_STATUSES,
  ProductStore,
  RUN_NOTE_FIELDS,
  STORE_SCHEMA_VERSION,
  READABLE_PRODUCT_SCHEMA_VERSIONS,
  WORK_RUN_FIELDS,
  assertNoSensitiveFields,
  blocksArchivedProfilePurge,
  defaultAgentProfile,
  eventChecksum,
  snapshotChecksum,
  storeError,
  validateModelProvider,
  validateMcpToolCall,
  validateRunNote,
  validateWorkRun,
};
