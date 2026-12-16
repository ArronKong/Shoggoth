"use strict";
const { serviceError } = require("./security");
const { object, safeJson, digest } = require("./hook-contract");
const {
  validExtensionManifest,
  isExtensionId,
  isExtensionVersion,
  isToolName,
} = require("../core/native-extension-manifest.mjs");

const METHODS = new Set(
  ["list", "install", "assign", "remove", "rollback", "test", "context"].map(
    (action) => "nativeExtension." + action,
  ),
);
const errors = {
  EXTENSION_INVALID: [400, "插件格式或请求无效"],
  EXTENSION_ARGUMENTS_INVALID: [400, "请按工具声明填写参数"],
  EXTENSION_NOT_FOUND: [404, "插件或工具不存在"],
  EXTENSION_REVISION_CONFLICT: [409, "插件信息已变化，请刷新"],
  EXTENSION_VERSION_CONFLICT: [409, "请选择更高版本的插件"],
  EXTENSION_ROLLBACK_UNAVAILABLE: [409, "没有可回滚的版本"],
  EXTENSION_PROFILE_INVALID: [409, "所选助理已不可用"],
  EXTENSION_SANDBOX_UNAVAILABLE: [503, "插件沙箱不可用，无法运行"],
  EXTENSION_CAPACITY: [413, "插件或数据超过容量限制"],
  EXTENSION_STORE_UNAVAILABLE: [503, "插件存储不可用"],
  EXTENSION_STORAGE_FULL: [507, "磁盘空间不足，请释放空间后重试"],
  EXTENSION_REVOKED: [403, "插件授权已变更"],
  EXTENSION_CANCELED: [409, "已取消插件调用"],
  EXTENSION_TIMEOUT: [408, "插件运行超时"],
  EXTENSION_EXECUTION_FAILED: [422, "插件执行失败，请检查代码和输入"],
  EXTENSION_SECRET_FORBIDDEN: [403, "插件不能包含或使用受保护的凭据"],
  EXTENSION_UNAVAILABLE: [503, "原生插件服务不可用"],
};
function publicError(error) {
  const code = Object.hasOwn(errors, error?.code) ? error.code : "EXTENSION_UNAVAILABLE";
  const [status, message] = errors[code];
  return { code, status, message };
}
function fail(code = "EXTENSION_INVALID") {
  throw serviceError(code, errors[code][1]);
}
const exact = (v, fields) =>
  object(v) && Object.keys(v).length === fields.length && fields.every((k) => Object.hasOwn(v, k));
const revision = (n) => Number.isSafeInteger(n) && n >= 0;
const profileId = (s) => typeof s === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(s);
const ids = (v) =>
  Array.isArray(v) && v.length <= 1024 && v.every(profileId) && new Set(v).size === v.length;
function validateManifest(m) {
  if (!validExtensionManifest(m)) fail();
  return m;
}
function argumentObject(args) {
  if (
    !object(args) ||
    Object.keys(args).length > 16 ||
    !Object.entries(args).every(
      ([k, v]) =>
        isToolName(k) &&
        ((typeof v === "string" && !v.includes("\0")) ||
          typeof v === "boolean" ||
          Number.isFinite(v)),
    ) ||
    Buffer.byteLength(JSON.stringify(args)) > 16 * 1024
  )
    fail("EXTENSION_ARGUMENTS_INVALID");
}
function validateArgs(tool, args) {
  argumentObject(args);
  const { required, properties } = tool.inputSchema;
  if (
    required.some((k) => !Object.hasOwn(args, k)) ||
    Object.entries(args).some(
      ([k, v]) =>
        !Object.hasOwn(properties, k) ||
        (properties[k].type === "integer"
          ? !Number.isSafeInteger(v)
          : typeof v !== properties[k].type),
    )
  ) {
    fail("EXTENSION_ARGUMENTS_INVALID");
  }
  return args;
}
function validateParams(method, p) {
  if (!METHODS.has(method)) fail();
  if (method === "nativeExtension.list") {
    if (!exact(p, [])) fail();
    return p;
  }
  if (!revision(p?.expectedRevision)) fail();
  if (method === "nativeExtension.install") {
    if (!exact(p, ["expectedRevision", "manifest"])) fail();
    validateManifest(p.manifest);
  } else {
    if (!isExtensionId(p.id)) fail();
    if (method === "nativeExtension.assign") {
      if (!exact(p, ["expectedRevision", "id", "profileIds"]) || !ids(p.profileIds)) fail();
    } else if (method === "nativeExtension.context") {
      if (
        !exact(p, ["id", "expectedRevision", "profileId", "sessionId", "runId"]) ||
        p.id !== "context-meter" ||
        !profileId(p.profileId) ||
        (p.sessionId !== null && !profileId(p.sessionId)) ||
        (p.runId !== null && (!p.sessionId || !profileId(p.runId)))
      )
        fail();
    } else if (method === "nativeExtension.test") {
      if (!exact(p, ["expectedRevision", "id", "toolName", "arguments"]) || !isToolName(p.toolName))
        fail();
      argumentObject(p.arguments);
    } else if (!exact(p, ["expectedRevision", "id"])) fail();
  }
  if (Buffer.byteLength(JSON.stringify(p)) > 60 * 1024) fail("EXTENSION_CAPACITY");
  return p;
}
function validSummary(summary, length) {
  const counts = ["total", "input", "output", "cached", "written", "peak", "duration"];
  const coverage = ["reported", "timed", "complete"];
  const nullable = (n) => n === null || revision(n);
  return (
    exact(summary, [...counts, ...coverage, "hitRate", "split"]) &&
    counts.every((key) => nullable(summary[key])) &&
    coverage.every((key) => revision(summary[key]) && summary[key] <= length) &&
    (summary.hitRate === null ||
      (Number.isFinite(summary.hitRate) && summary.hitRate >= 0 && summary.hitRate <= 1)) &&
    Array.isArray(summary.split) &&
    summary.split.length === 4 &&
    summary.split.every(nullable)
  );
}
function validateResult(method, r, params) {
  if (!METHODS.has(method)) fail();
  if (method === "nativeExtension.context") {
    if (
      !exact(r, ["stats", "summary"]) ||
      !require("./native-extension-context").validContextStats(r.stats) ||
      r.stats.profileId !== params.profileId ||
      r.stats.sessionId !== params.sessionId ||
      (params.runId !== null && r.stats.runId !== params.runId) ||
      (params.sessionId === null
        ? r.summary !== null
        : !validSummary(r.summary, r.stats.turns.length))
    )
      fail();
    if (Buffer.byteLength(JSON.stringify(r)) > 60 * 1024) fail("EXTENSION_CAPACITY");
    return r;
  }
  if (method === "nativeExtension.test") {
    if (!exact(r, ["output"])) fail();
    try {
      safeJson(r.output, 8192);
    } catch {
      fail("EXTENSION_EXECUTION_FAILED");
    }
    return r;
  }
  if (
    !exact(r, ["revision", "available", "items", "agents"]) ||
    !revision(r.revision) ||
    typeof r.available !== "boolean" ||
    !Array.isArray(r.agents) ||
    !r.agents.every((a) => exact(a, ["id", "name"]) && typeof a.name === "string") ||
    !ids(r.agents.map((a) => a.id)) ||
    !Array.isArray(r.items) ||
    r.items.length > 64
  )
    fail();
  const agents = new Set(r.agents.map((a) => a.id));
  const packages = new Set();
  for (const item of r.items) {
    if (
      !exact(item, ["manifest", "digest", "previousVersion", "profileIds"]) ||
      !validExtensionManifest(item.manifest) ||
      packages.has(item.manifest.id) ||
      digest(item.manifest) !== item.digest ||
      !(item.previousVersion === null || isExtensionVersion(item.previousVersion)) ||
      !ids(item.profileIds) ||
      item.profileIds.some((id) => !agents.has(id))
    )
      fail();
    packages.add(item.manifest.id);
  }
  if (Buffer.byteLength(JSON.stringify(r)) > 60 * 1024) fail("EXTENSION_CAPACITY");
  if (method !== "nativeExtension.list") {
    if (r.revision !== params.expectedRevision + 1) fail();
    const item = r.items.find((entry) => entry.manifest.id === (params.manifest?.id ?? params.id));
    if (method === "nativeExtension.remove" ? !!item : !item) fail();
    if (
      method === "nativeExtension.assign" &&
      (item.profileIds.length !== params.profileIds.length ||
        item.profileIds.some((id) => !params.profileIds.includes(id)))
    )
      fail();
    if (
      method === "nativeExtension.install" &&
      (item.profileIds.length || item.digest !== digest(params.manifest))
    )
      fail();
    if (
      method === "nativeExtension.rollback" &&
      (item.profileIds.length || item.previousVersion !== null)
    )
      fail();
  }
  return r;
}
module.exports = {
  METHODS,
  ERROR_CODES: Object.keys(errors),
  publicError,
  validateParams,
  validateResult,
  validateManifest,
  validateArgs,
};
