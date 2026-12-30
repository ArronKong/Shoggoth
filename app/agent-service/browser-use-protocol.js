"use strict";

const BROWSER_SERVICE_METHODS = Object.freeze([
  "browser.status",
  "browser.close",
  "browser.takeover",
  "browser.resume",
  "browser.reopen_headed",
  "browser.preview",
]);
const BROWSER_PREVIEW_MAX_BYTES = 256 * 1024;
const BROWSER_PREVIEW_MAX_RESPONSE_BYTES = 512 * 1024;
const BROWSER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;
const BROWSER_SESSION_STATUSES = new Set(["starting", "ready", "paused_by_user", "closing", "close_failed"]);
const BROWSER_PUBLIC_MESSAGES = Object.freeze({
  BROWSER_DISABLED: "Browser Use 已关闭，请在设置中开启",
  BROWSER_ENGINE_UNAVAILABLE: "Playwright MCP 组件不可用，请检查 Shoggoth 安装",
  BROWSER_EXECUTABLE_UNAVAILABLE: "未找到 Google Chrome，请安装 Chrome 后重新检测",
  BROWSER_SESSION_NOT_FOUND: "浏览器会话已结束，请重新打开",
  BROWSER_SESSION_FORBIDDEN: "当前任务无权访问此浏览器会话",
  BROWSER_SESSION_BUSY: "浏览器会话正在操作，请等待完成",
  BROWSER_SESSION_PAUSED_BY_USER: "浏览器会话正由人工接管，请等待用户交还控制权后再继续",
  BROWSER_SHARED_PROFILE_BUSY: "共享浏览器正在使用中，请在当前任务关闭浏览器后重试",
  BROWSER_SESSION_CAPACITY: "浏览器会话已达上限，请先关闭已有会话",
  BROWSER_SESSION_START_FAILED: "浏览器未能启动，请检查浏览器安装后重试",
  BROWSER_SESSION_CLOSE_FAILED: "浏览器退出尚未确认，请重新检测状态",
  BROWSER_USER_WAIT_UNAVAILABLE: "浏览器正在后台运行，无法人工接管。请在 Browser Use 设置中关闭后台运行后重新打开会话",
  BROWSER_USER_WAIT_FAILED: "浏览器人工接管等待未完成，会话已停止。请重新确认后打开浏览器",
  BROWSER_REOPEN_FAILED: "未能以可见窗口重新打开浏览器会话，请重试",
  BROWSER_PREVIEW_UNAVAILABLE: "暂时无法获取浏览器实时预览",
  BROWSER_TOOL_FORBIDDEN: "此 Playwright 工具未开放给 Browser Use",
  BROWSER_ARGUMENTS_INVALID: "Browser Use 参数无效",
  BROWSER_CALL_OUTCOME_UNKNOWN: "浏览器请求已发送，但结果未能确认。请检查页面状态，勿自动重复操作",
  BROWSER_SERVICE_UNAVAILABLE: "Browser Use 后台服务暂不可用",
});

function browserError(code) {
  return Object.assign(new Error(BROWSER_PUBLIC_MESSAGES[code] || BROWSER_PUBLIC_MESSAGES.BROWSER_SERVICE_UNAVAILABLE), { code });
}

function exactRecord(record, keys) {
  return Boolean(record) && Object.getPrototypeOf(record) === Object.prototype
    && Object.keys(record).length === keys.length && Object.keys(record).every(key => keys.includes(key));
}

function validateBrowserSession(entry) {
  if (!exactRecord(entry, ["id", "profileId", "workRunId", "browser", "headless", "isolated", "status", "expiresAt"])
    || [entry.id, entry.profileId, entry.workRunId].some(id => typeof id !== "string" || !BROWSER_ID_PATTERN.test(id))
    || entry.browser !== "chrome" || !BROWSER_SESSION_STATUSES.has(entry.status)
    || typeof entry.headless !== "boolean" || typeof entry.isolated !== "boolean"
    || (entry.expiresAt !== null && (!Number.isSafeInteger(entry.expiresAt) || entry.expiresAt <= 0))) {
    throw browserError("BROWSER_SERVICE_UNAVAILABLE");
  }
  return structuredClone(entry);
}

function validateBrowserState(value) {
  if (!exactRecord(value, ["available", "reason", "engineVersion", "browser", "sessions"])
    || typeof value.available !== "boolean" || value.browser !== "chrome"
    || (value.reason !== null && !Object.hasOwn(BROWSER_PUBLIC_MESSAGES, value.reason))
    || (value.available && value.reason !== null) || (!value.available && value.reason === null)
    || (value.engineVersion !== null && (typeof value.engineVersion !== "string" || !/^\d+\.\d+\.\d+$/u.test(value.engineVersion)))
    || !Array.isArray(value.sessions) || value.sessions.length > 4) throw browserError("BROWSER_SERVICE_UNAVAILABLE");
  for (const entry of value.sessions) validateBrowserSession(entry);
  return structuredClone(value);
}

function validateBrowserServiceParams(method, params) {
  if (!BROWSER_SERVICE_METHODS.includes(method)) throw browserError("BROWSER_ARGUMENTS_INVALID");
  if (method === "browser.status") {
    if (!exactRecord(params, [])) throw Object.assign(new Error("Browser Use request params invalid"), { code: "INVALID_PARAMS" });
    return {};
  }
  if (!exactRecord(params, ["sessionId"]) || typeof params.sessionId !== "string" || !BROWSER_ID_PATTERN.test(params.sessionId)) {
    throw Object.assign(new Error("Browser Use request params invalid"), { code: "INVALID_PARAMS" });
  }
  return { sessionId: params.sessionId };
}

function validateRecentActions(actions) {
  if (!Array.isArray(actions) || actions.length > 20) throw browserError("BROWSER_SERVICE_UNAVAILABLE");
  for (const item of actions) {
    if (!exactRecord(item, ["toolName", "summary", "timestamp", "status"])
      || typeof item.toolName !== "string" || item.toolName.length > 128
      || typeof item.summary !== "string" || item.summary.length > 256
      || !Number.isSafeInteger(item.timestamp) || item.timestamp <= 0
      || !["ok", "paused", "error"].includes(item.status)) {
      throw browserError("BROWSER_SERVICE_UNAVAILABLE");
    }
  }
}

function validateBrowserServiceResult(method, value) {
  if (method === "browser.status") return validateBrowserState(value);
  if (method === "browser.close") {
    if (!exactRecord(value, ["closed", "sessionId"]) || typeof value.closed !== "boolean"
      || typeof value.sessionId !== "string" || !BROWSER_ID_PATTERN.test(value.sessionId)) {
      throw browserError("BROWSER_SERVICE_UNAVAILABLE");
    }
    return { closed: value.closed, sessionId: value.sessionId };
  }
  if (method === "browser.takeover") {
    if (!exactRecord(value, ["session", "focused"]) || typeof value.focused !== "boolean") {
      throw browserError("BROWSER_SERVICE_UNAVAILABLE");
    }
    return { session: validateBrowserSession(value.session), focused: value.focused };
  }
  if (method === "browser.resume") {
    if (!exactRecord(value, ["session", "snapshot"])) throw browserError("BROWSER_SERVICE_UNAVAILABLE");
    const session = validateBrowserSession(value.session);
    if (value.snapshot !== null) {
      if (!exactRecord(value.snapshot, ["content", "isError", "untrusted", "outputTruncated"])
        || !Array.isArray(value.snapshot.content)
        || typeof value.snapshot.isError !== "boolean"
        || value.snapshot.untrusted !== true
        || typeof value.snapshot.outputTruncated !== "boolean") {
        throw browserError("BROWSER_SERVICE_UNAVAILABLE");
      }
    }
    return { session, snapshot: structuredClone(value.snapshot) };
  }
  if (method === "browser.reopen_headed") {
    if (!exactRecord(value, ["session"])) throw browserError("BROWSER_SERVICE_UNAVAILABLE");
    return { session: validateBrowserSession(value.session) };
  }
  if (method === "browser.preview") {
    if (!exactRecord(value, ["sessionId", "status", "headless", "isolated", "url", "title", "mimeType",
      "imageBase64", "width", "height", "secretMasked", "recentActions", "updatedAt"])
      || typeof value.sessionId !== "string" || !BROWSER_ID_PATTERN.test(value.sessionId)
      || !BROWSER_SESSION_STATUSES.has(value.status)
      || typeof value.headless !== "boolean" || typeof value.isolated !== "boolean"
      || typeof value.url !== "string" || value.url.length > 2048
      || typeof value.title !== "string" || value.title.length > 512
      || (value.mimeType !== null && value.mimeType !== "image/jpeg")
      || (value.imageBase64 !== null && (typeof value.imageBase64 !== "string"
        || Buffer.byteLength(value.imageBase64, "base64") > BROWSER_PREVIEW_MAX_BYTES))
      || (value.secretMasked && value.imageBase64 !== null)
      || !Number.isSafeInteger(value.width) || value.width < 0 || value.width > 4096
      || !Number.isSafeInteger(value.height) || value.height < 0 || value.height > 4096
      || typeof value.secretMasked !== "boolean"
      || !Number.isSafeInteger(value.updatedAt) || value.updatedAt <= 0) {
      throw browserError("BROWSER_SERVICE_UNAVAILABLE");
    }
    validateRecentActions(value.recentActions);
    return structuredClone(value);
  }
  throw browserError("BROWSER_SERVICE_UNAVAILABLE");
}

module.exports = {
  BROWSER_SERVICE_METHODS,
  BROWSER_PUBLIC_MESSAGES,
  BROWSER_PREVIEW_MAX_BYTES,
  BROWSER_PREVIEW_MAX_RESPONSE_BYTES,
  BROWSER_ID_PATTERN,
  browserError,
  validateBrowserSession,
  validateBrowserState,
  validateBrowserServiceParams,
  validateBrowserServiceResult,
};
