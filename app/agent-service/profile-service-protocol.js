"use strict";

const { validModelCapabilities } = require("./chat-model-settings");
const { validQuotaScope } = require("../core/oauth-account-quota");

const { validateChatServiceResult } = require("./chat-service-protocol");

const PROFILE_SERVICE_METHODS = Object.freeze([
  "profile.models.list",
  "profile.binding.models.list",
  "profile.auth.read",
  "profile.binding.auth.read",
  "profile.capabilities.read",
  "profile.binding.capabilities.read",
  "profile.bind",
  "profile.configure",
  "profile.clear",
]);
const PROFILE_SERVICE_METHOD_SET = new Set(PROFILE_SERVICE_METHODS);
const OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const PUBLIC_MESSAGES = Object.freeze({
  RUNTIME_INCOMPATIBLE: "当前 CLI 未满足必需协议，请更新 CLI 或应用后重新检查",
  RUNTIME_EXECUTABLE_CHANGED: "CLI 安装已变化，请等待当前任务结束后重新检查",
  RUNTIME_IDENTITY_UNAVAILABLE: "暂时无法确认 CLI 安装状态，请稍后重新检查",
  RUNTIME_CAPABILITY_UNSUPPORTED: "当前 Agent Runtime 不支持该操作",
  INVALID_PARAMS: "请求参数无效",
  PROFILE_TARGET_FORBIDDEN: "只允许配置 Shoggoth 内置 Codex Profile",
  PROFILE_NOT_FOUND: "Shoggoth Profile 不存在",
  PROFILE_PROVIDER_NOT_FOUND: "Provider 不存在",
  PROFILE_PROVIDER_NOT_READY: "Provider 尚未通过本地协议验证",
  PROFILE_PROVIDER_TARGET_FORBIDDEN: "OpenAI Provider 已绑定其他 Profile",
  PROFILE_MODEL_MISMATCH: "模型与 Provider 配置不一致",
  PROFILE_MODEL_NOT_AVAILABLE: "所选模型不在当前 Agent 的可用目录中",
  PROFILE_MODEL_CATALOG_UNAVAILABLE: "暂时无法读取当前 Agent 的模型目录",
  PROFILE_AUTH_REQUIRED: "ChatGPT 尚未登录",
  PROFILE_AUTH_STATUS_UNAVAILABLE: "暂时无法验证 Agent CLI 登录状态",
  CODEX_NATIVE_AUTH_READ_FAILED: "暂时无法读取本机 Codex 登录状态，请稍后重试",
  CODEX_RUNTIME_CLEANUP_INCOMPLETE: "尚未确认上一次 Codex 进程已退出。请重启 Shoggoth 后台后重试。",
  PROFILE_OPERATION_CONFLICT: "operationId 已用于其他 Profile 配置",
  PROFILE_ACCOUNT_BUSY: "该运行账号当前有任务或配置操作正在进行",
  PROFILE_OPERATION_EXPIRED: "Profile 配置操作已过期",
  PROFILE_SERVICE_CLOSED: "Profile 配置服务不可用",
  PROFILE_COMMIT_UNCERTAIN: "Profile 配置结果不确定，需要重启 Service",
  PROFILE_RESPONSE_INVALID: "Profile 配置响应无效",
  INTERNAL_ERROR: "Service 内部请求处理失败",
});

function protocolError(code) {
  const safeCode = Object.prototype.hasOwnProperty.call(PUBLIC_MESSAGES, code)
    ? code
    : "INTERNAL_ERROR";
  const error = new Error(PUBLIC_MESSAGES[safeCode]);
  error.code = safeCode;
  return error;
}

function ownDataObject(value) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return false;
  if (Reflect.ownKeys(value).some((key) => typeof key !== "string")) return false;
  return Object.keys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      descriptor?.enumerable === true && Object.prototype.hasOwnProperty.call(descriptor, "value")
    );
  });
}

function exactObject(value, fields) {
  return (
    ownDataObject(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.prototype.hasOwnProperty.call(value, field))
  );
}

function validString(value, maxBytes, nullable = false) {
  if (nullable && value === null) return true;
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

function validText(value, maxBytes) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

function validOpaqueId(value, nullable = false) {
  return validString(value, 128, nullable) && (value === null || OPAQUE_ID_PATTERN.test(value));
}

function cloneParams(value) {
  return Object.fromEntries(
    Object.keys(value).map((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      return [key, descriptor.value];
    }),
  );
}

function validateProfileServiceParams(method, params) {
  if (!PROFILE_SERVICE_METHOD_SET.has(method)) throw protocolError("INVALID_PARAMS");
  if (method === "profile.models.list" || method === "profile.binding.models.list") {
    // `source: "chatgpt"` reads only the ChatGPT catalog of a Profile that
    // offers several model sources (codex-session-provider).
    const sourced = method === "profile.models.list" && Object.hasOwn(params || {}, "source");
    const withStatus =
      method === "profile.binding.models.list" &&
      Object.hasOwn(params || {}, "includeSourceStatus");
    if (
      !exactObject(params, [
        "profileId",
        "cursor",
        "limit",
        ...(method === "profile.binding.models.list" ? ["bindingId"] : []),
        ...(sourced ? ["source"] : []),
        ...(withStatus ? ["includeSourceStatus"] : []),
      ]) ||
      (sourced && params.source !== "chatgpt") ||
      (withStatus && params.includeSourceStatus !== true) ||
      !validOpaqueId(params.profileId) ||
      !validString(params.cursor, 1024, true) ||
      (method === "profile.binding.models.list" && !validOpaqueId(params.bindingId)) ||
      !Number.isSafeInteger(params.limit) ||
      params.limit < 1 ||
      params.limit > 100
    ) {
      throw protocolError("INVALID_PARAMS");
    }
    return cloneParams(params);
  }
  if (
    [
      "profile.auth.read",
      "profile.binding.auth.read",
      "profile.capabilities.read",
      "profile.binding.capabilities.read",
    ].includes(method)
  ) {
    const bound = method.startsWith("profile.binding.");
    const scoped =
      method.endsWith(".auth.read") && Object.hasOwn(params || {}, "includeQuotaScope");
    if (
      !exactObject(params, [
        "profileId",
        ...(bound ? ["bindingId"] : []),
        ...(scoped ? ["includeQuotaScope"] : []),
      ]) ||
      (scoped && params.includeQuotaScope !== true) ||
      !validOpaqueId(params.profileId) ||
      (bound && !validOpaqueId(params.bindingId))
    ) {
      throw protocolError("INVALID_PARAMS");
    }
    return cloneParams(params);
  }
  const fields =
    method === "profile.configure"
      ? ["operationId", "profileId", "providerRef", "defaultModel", "secret", "createdAt"]
      : ["operationId", "profileId", "providerRef", "defaultModel", "createdAt"];
  if (
    !exactObject(params, fields) ||
    !validOpaqueId(params.operationId) ||
    !validOpaqueId(params.profileId) ||
    !validOpaqueId(params.providerRef, true) ||
    !validString(params.defaultModel, 512, method === "profile.clear") ||
    !Number.isSafeInteger(params.createdAt) ||
    params.createdAt < 0 ||
    (method === "profile.configure" &&
      (params.providerRef === null ||
        !validString(params.secret, 64 * 1024) ||
        Buffer.byteLength(params.secret, "utf8") < 4)) ||
    (method === "profile.clear" && (params.providerRef === null) !== (params.defaultModel === null))
  ) {
    throw protocolError("INVALID_PARAMS");
  }
  return cloneParams(params);
}

function validateProfileServiceResult(method, result) {
  if (method === "profile.capabilities.read" || method === "profile.binding.capabilities.read") {
    if (
      !exactObject(result, ["attachments", "resume", "compact", "steer"]) ||
      !Array.isArray(result.attachments) ||
      result.attachments.length > 3 ||
      new Set(result.attachments).size !== result.attachments.length ||
      result.attachments.some((kind) => !["image", "pdf", "file"].includes(kind)) ||
      ["resume", "compact", "steer"].some(
        (name) => !["supported", "unsupported", "unverified"].includes(result[name]),
      )
    ) {
      throw protocolError("PROFILE_RESPONSE_INVALID");
    }
    return {
      attachments: [...result.attachments],
      resume: result.resume,
      compact: result.compact,
      steer: result.steer,
    };
  }
  if (method === "profile.auth.read" || method === "profile.binding.auth.read") {
    const scoped = Object.hasOwn(result || {}, "quotaScope");
    if (
      !exactObject(result, ["status", ...(scoped ? ["quotaScope"] : [])]) ||
      !["authenticated", "unverified", "unauthenticated"].includes(result.status) ||
      (scoped &&
        (result.status !== "authenticated" ||
          (result.quotaScope !== null && !validQuotaScope(result.quotaScope))))
    ) {
      throw protocolError("PROFILE_RESPONSE_INVALID");
    }
    return { status: result.status, ...(scoped ? { quotaScope: result.quotaScope } : {}) };
  }
  if (method === "profile.models.list" || method === "profile.binding.models.list") {
    const partial =
      method === "profile.binding.models.list" && Object.hasOwn(result || {}, "unavailableSource");
    if (
      !exactObject(result, [
        "models",
        "nextCursor",
        "hasMore",
        ...(partial ? ["unavailableSource"] : []),
      ]) ||
      (partial && result.unavailableSource !== "ChatGPT") ||
      !Array.isArray(result.models) ||
      result.models.length > 100 ||
      !validString(result.nextCursor, 1024, true) ||
      typeof result.hasMore !== "boolean" ||
      result.hasMore !== (result.nextCursor !== null)
    ) {
      throw protocolError("PROFILE_RESPONSE_INVALID");
    }
    const seen = new Set();
    const models = result.models.map((model) => {
      // Optional source of a row (built-in Codex with custom endpoints): the
      // selection token (absent = Profile default source) and its display name.
      const sourced = Object.hasOwn(model || {}, "modelProviderRef");
      const named = Object.hasOwn(model || {}, "sourceName");
      const absoluteSource = Object.hasOwn(model || {}, "sourceProviderRef");
      const validSource = (value) =>
        typeof value === "string" && /^(?:@chatgpt|[A-Za-z0-9][A-Za-z0-9._-]{0,127})$/u.test(value);
      const key = `${sourced ? model.modelProviderRef : ""}\0${model?.id}`;
      if (
        !exactObject(model, [
          "id",
          "displayName",
          "description",
          "isDefault",
          ...(Object.hasOwn(model || {}, "inputTokenLimit") ? ["inputTokenLimit"] : []),
          ...(Object.hasOwn(model || {}, "capabilities") ? ["capabilities"] : []),
          ...(sourced ? ["modelProviderRef"] : []),
          ...(named ? ["sourceName"] : []),
          ...(absoluteSource ? ["sourceProviderRef"] : []),
        ]) ||
        (Object.hasOwn(model || {}, "inputTokenLimit") &&
          (!Number.isSafeInteger(model.inputTokenLimit) || model.inputTokenLimit <= 0)) ||
        (Object.hasOwn(model || {}, "capabilities") &&
          !validModelCapabilities(model.capabilities)) ||
        (sourced && !validSource(model.modelProviderRef)) ||
        (absoluteSource &&
          (!validSource(model.sourceProviderRef) ||
            (sourced && model.sourceProviderRef !== model.modelProviderRef))) ||
        (named && !validString(model.sourceName, 512)) ||
        !validString(model.id, 512) ||
        !validString(model.displayName, 512) ||
        !validText(model.description, 4096) ||
        typeof model.isDefault !== "boolean" ||
        seen.has(key)
      ) {
        throw protocolError("PROFILE_RESPONSE_INVALID");
      }
      seen.add(key);
      return {
        id: model.id,
        displayName: model.displayName,
        description: model.description,
        isDefault: model.isDefault,
        ...(model.inputTokenLimit ? { inputTokenLimit: model.inputTokenLimit } : {}),
        ...(model.capabilities ? { capabilities: structuredClone(model.capabilities) } : {}),
        ...(sourced ? { modelProviderRef: model.modelProviderRef } : {}),
        ...(named ? { sourceName: model.sourceName } : {}),
        ...(absoluteSource ? { sourceProviderRef: model.sourceProviderRef } : {}),
      };
    });
    return {
      models,
      nextCursor: result.nextCursor,
      hasMore: result.hasMore,
      ...(partial ? { unavailableSource: "ChatGPT" } : {}),
    };
  }
  if (!PROFILE_SERVICE_METHOD_SET.has(method) || !exactObject(result, ["profile"])) {
    throw protocolError("PROFILE_RESPONSE_INVALID");
  }
  try {
    const profile = validateChatServiceResult("profile.list", {
      profiles: [Object.getOwnPropertyDescriptor(result, "profile").value],
      nextCursor: null,
      hasMore: false,
    }).profiles[0];
    return { profile };
  } catch {
    throw protocolError("PROFILE_RESPONSE_INVALID");
  }
}

function mapProfileServiceError(error) {
  let code = null;
  try {
    const descriptor =
      error && (typeof error === "object" || typeof error === "function")
        ? Object.getOwnPropertyDescriptor(error, "code")
        : null;
    if (
      descriptor &&
      Object.prototype.hasOwnProperty.call(descriptor, "value") &&
      typeof descriptor.value === "string"
    )
      code = descriptor.value;
  } catch {}
  if (!Object.prototype.hasOwnProperty.call(PUBLIC_MESSAGES, code)) code = "INTERNAL_ERROR";
  return Object.freeze({ code, message: PUBLIC_MESSAGES[code] });
}

module.exports = {
  PROFILE_SERVICE_METHODS,
  PUBLIC_MESSAGES,
  mapProfileServiceError,
  validateProfileServiceParams,
  validateProfileServiceResult,
};
