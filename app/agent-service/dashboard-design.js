"use strict";
const { serviceError } = require("./security");
const { secretReferences } = require("../core/chat-secret-contract");

const METHOD = "dashboard.design";
const TIMEOUT = 120_000;
const MAX_OUTPUT = 32 * 1024;
const ERRORS = [
  "DASHBOARD_DESIGN_INVALID",
  "DASHBOARD_DESIGN_UNAVAILABLE",
  "DASHBOARD_DESIGN_BUSY",
  "DASHBOARD_DESIGN_TIMEOUT",
  "DASHBOARD_DESIGN_AUTH",
  "DASHBOARD_DESIGN_CANCELED",
  "DASHBOARD_DESIGN_FAILED",
];
function publicCode(error) {
  const code = error?.code;
  if (ERRORS.includes(code)) return code;
  if (code === "gateway_draining" || /BUSY|BACKOFF|ACTIVE_LIMIT|RATE_LIMIT/.test(code))
    return "DASHBOARD_DESIGN_BUSY";
  if (/TIMEOUT/.test(code)) return "DASHBOARD_DESIGN_TIMEOUT";
  if (/AUTH_REQUIRED|UNAUTHENTICATED/.test(code)) return "DASHBOARD_DESIGN_AUTH";
  if (/CANCELED|ABORTED/.test(code)) return "DASHBOARD_DESIGN_CANCELED";
  if (
    /STALE|UNAVAILABLE|UNSUPPORTED|UNVERIFIED|DISABLED|NOT_FOUND|NOT_INSTALLED|INCOMPATIBLE|NOT_READY/.test(
      code,
    )
  ) {
    return "DASHBOARD_DESIGN_UNAVAILABLE";
  }
  return "DASHBOARD_DESIGN_FAILED";
}

const fail = (code = "DASHBOARD_DESIGN_INVALID") => {
  throw serviceError(code, "Dashboard design unavailable");
};
const object = (value) => !!value && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, fields) =>
  object(value) &&
  Object.keys(value).length === fields.length &&
  fields.every((key) => Object.hasOwn(value, key));
const id = (value) =>
  typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u.test(value);
const text = (value) =>
  typeof value === "string" && value.trim().length && value.isWellFormed() && !value.includes("\0");
const message = (value) => text(value) && value.length <= 4000;
function validData(value, depth = 0) {
  if (depth > 16) return false;
  if (value === null || typeof value === "boolean" || Number.isFinite(value)) return true;
  if (typeof value === "string") return value.isWellFormed() && !value.includes("\0");
  if (Array.isArray(value)) return value.every((item) => validData(item, depth + 1));
  return (
    object(value) &&
    Object.entries(value).every(
      ([key, child]) =>
        text(key) &&
        !["__proto__", "constructor", "prototype"].includes(key) &&
        validData(child, depth + 1),
    )
  );
}

// Reserve space for the authenticated IPC envelope inside the 64 KiB frame.
// The current spec is inert prompt data. The renderer validates all component props.
function validateInput(input) {
  if (
    !exact(input, ["agentId", "request", "current", "history", "language"]) ||
    !id(input.agentId) ||
    !message(input.request) ||
    typeof input.language !== "string" ||
    !/^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/iu.test(input.language) ||
    !Array.isArray(input.history) ||
    input.history.length > 4 ||
    !input.history.every(
      (item) => exact(item, ["request", "reply"]) && message(item.request) && message(item.reply),
    ) ||
    (input.current !== null &&
      (!object(input.current) ||
        !validData(input.current) ||
        Buffer.byteLength(JSON.stringify(input.current)) > MAX_OUTPUT))
  )
    fail();
  const encoded = JSON.stringify(input);
  if (Buffer.byteLength(encoded) > 60 * 1024 || secretReferences(encoded).length) fail();
  return input;
}

function validateResult(result) {
  if (
    !exact(result, ["text"]) ||
    !text(result.text) ||
    Buffer.byteLength(result.text) > MAX_OUTPUT ||
    Buffer.byteLength(JSON.stringify(result)) > 60 * 1024 ||
    secretReferences(result.text).length
  ) {
    fail("DASHBOARD_DESIGN_FAILED");
  }
  return { text: result.text };
}

function createDesigner(products, coordinator) {
  const pending = new Set();
  return async (params, { signal, assertCurrent }) => {
    if (
      !exact(params, ["profileId", "bindingId", "runtime", "runtimeAccountId", "input"]) ||
      ![params.profileId, params.bindingId, params.runtime, params.runtimeAccountId].every(id)
    )
      fail();
    const { profileId, bindingId, runtime, runtimeAccountId } = params;
    const { agentId, request, current, history, language } = validateInput(params.input);
    const check = () => {
      assertCurrent();
      const profile = products.getAgentProfile(profileId);
      if (
        !profile?.enabled ||
        profile.agentId !== agentId ||
        profile.defaultBindingId !== bindingId ||
        profile.runtime !== runtime ||
        profile.runtimeAccountId !== runtimeAccountId
      )
        fail("DASHBOARD_DESIGN_UNAVAILABLE");
    };
    check();
    if (pending.has(profileId)) fail("DASHBOARD_DESIGN_BUSY");
    pending.add(profileId);
    try {
      const prompt = require("./dashboard-design-prompt").buildDashboardPrompt({
        request,
        current,
        history,
        language,
      });
      const { text } = await coordinator().generateDashboardDesign({
        profileId,
        prompt,
        signal,
        assertCurrent: check,
      });
      check();
      return validateResult({ text });
    } finally {
      pending.delete(profileId);
    }
  };
}

module.exports = {
  METHOD,
  TIMEOUT,
  MAX_OUTPUT,
  ERRORS,
  publicCode,
  validateInput,
  validateResult,
  createDesigner,
};
