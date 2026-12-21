"use strict";

const { serviceError } = require("./security");
const { validQuotaScope } = require("../core/oauth-account-quota");

const RUNTIME_CAPABILITY_KEYS = Object.freeze([
  "session.start",
  "session.resume",
  "session.read",
  "session.read.scoped",
  "session.list",
  "session.rename",
  "session.archive",
  "session.unarchive",
  "session.delete",
  "turn.start",
  "turn.start.prepare",
  "turn.steer",
  "turn.interrupt",
  "models.list",
  "commands.list",
  "commands.execute",
  "account.read",
  "account.quota.read",
  "account.login",
  "account.logout",
  "events",
  "serverRequests",
  "context.usage.exact",
  "context.usage.estimated",
  "context.compact.native",
  "context.compact.auto",
  "model.session.release",
  "model.generate.toolFree",
  "model.generate.settings",
  "model.resolve.toolFree",
  "model.resolve.explicit",
]);

function runtimeError(code, message) {
  return serviceError(code, message);
}

function exactObject(value, fields) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === fields.length &&
    fields.every((field) => Object.prototype.hasOwnProperty.call(value, field))
  );
}

function validRuntime(value) {
  return typeof value === "string" && /^[a-z][a-z0-9-]{0,63}$/u.test(value);
}

function validRuntimeProfileId(value) {
  return (
    typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(value)
  );
}

function validRuntimeAccountId(value) {
  return (
    typeof value === "string" && value.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u.test(value)
  );
}

function validRefId(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    value.isWellFormed() &&
    !value.includes("\0")
  );
}

function runtimeBinding(value) {
  if (
    !exactObject(value, ["runtime", "runtimeProfileId", "runtimeAccountId"]) ||
    !validRuntime(value.runtime) ||
    !validRuntimeProfileId(value.runtimeProfileId) ||
    !validRuntimeAccountId(value.runtimeAccountId)
  ) {
    throw runtimeError("RUNTIME_BINDING_INVALID", "Runtime binding is invalid");
  }
  return Object.freeze({
    runtime: value.runtime,
    runtimeProfileId: value.runtimeProfileId,
    runtimeAccountId: value.runtimeAccountId,
  });
}

function runtimeSessionRef(bindingValue, sessionId) {
  const binding = runtimeBinding(bindingValue);
  if (!validRefId(sessionId))
    throw runtimeError("RUNTIME_REF_INVALID", "Runtime session ref is invalid");
  return Object.freeze({ ...binding, sessionId });
}

function runtimeTurnRef(bindingValue, sessionId, turnId) {
  const session = runtimeSessionRef(bindingValue, sessionId);
  if (!validRefId(turnId)) throw runtimeError("RUNTIME_REF_INVALID", "Runtime turn ref is invalid");
  return Object.freeze({ ...session, turnId });
}

// A local preparation receipt is separate from accepted native references.
// It never permits replay or claims remote acceptance by itself.
function runtimeAttemptRef(bindingValue, value) {
  const binding = runtimeBinding(bindingValue);
  const fields = [
    "sessionId",
    "turnId",
    "attemptId",
    "operationId",
    "fingerprint",
    "dispatchState",
  ];
  if (
    !exactObject(value, fields) ||
    Reflect.ownKeys(value).length !== fields.length ||
    fields.some((key) => {
      const property = Object.getOwnPropertyDescriptor(value, key);
      return !property || !Object.hasOwn(property, "value") || !property.enumerable;
    }) ||
    !["sessionId", "turnId", "attemptId", "operationId"].every((key) => validRefId(value[key])) ||
    !/^[a-f0-9]{64}$/u.test(value.fingerprint) ||
    !["prepared", "write_attempted"].includes(value.dispatchState)
  ) {
    throw runtimeError("RUNTIME_REF_INVALID", "Runtime attempt ref is invalid");
  }
  return Object.freeze({
    ...binding,
    ...Object.fromEntries(fields.map((key) => [key, value[key]])),
  });
}

function confirmedAcpExecution(value, attempt, turn) {
  return (
    !!attempt &&
    !!value &&
    exactObject(value, [
      "version",
      "sessionId",
      "turnId",
      "attemptId",
      "operationId",
      "fingerprint",
      "dispatchState",
      "frameWritten",
      "remoteAccepted",
      "terminal",
      "unknown",
      "stopReason",
    ]) &&
    value.version === 1 &&
    ["sessionId", "turnId", "attemptId", "operationId", "fingerprint"].every(
      (key) => value[key] === attempt[key],
    ) &&
    value.dispatchState === "write_attempted" &&
    typeof value.frameWritten === "boolean" &&
    value.remoteAccepted === true &&
    value.terminal === true &&
    value.unknown === false &&
    ["end_turn", "cancelled", "max_tokens", "max_turn_requests", "refusal"].includes(
      value.stopReason,
    ) &&
    turn?.id === attempt.turnId &&
    turn.status ===
      (value.stopReason === "end_turn"
        ? "completed"
        : value.stopReason === "cancelled"
          ? "canceled"
          : "failed")
  );
}

function runtimeCapabilities(value = {}) {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some((key) => !RUNTIME_CAPABILITY_KEYS.includes(key)) ||
    Object.values(value).some((enabled) => typeof enabled !== "boolean")
  ) {
    throw runtimeError("RUNTIME_CAPABILITIES_INVALID", "Runtime capabilities are invalid");
  }
  return Object.freeze(
    Object.fromEntries(RUNTIME_CAPABILITY_KEYS.map((key) => [key, value[key] === true])),
  );
}

function ownDataValue(value, key) {
  try {
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype
    )
      return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor && Object.prototype.hasOwnProperty.call(descriptor, "value")
      ? descriptor.value
      : undefined;
  } catch {
    return undefined;
  }
}

function authenticationState(status, quotaScope) {
  return Object.freeze({
    status,
    ...(status === "authenticated" && (quotaScope === null || validQuotaScope(quotaScope))
      ? { quotaScope }
      : {}),
  });
}

function authenticationReadError(cause) {
  const error = runtimeError(
    "RUNTIME_AUTH_STATUS_UNAVAILABLE",
    "Runtime auth status is unavailable",
  );
  // Preserve only a trusted own code, never a getter or upstream error text.
  let code;
  try {
    const descriptor =
      cause && (typeof cause === "object" || typeof cause === "function")
        ? Object.getOwnPropertyDescriptor(cause, "code")
        : null;
    if (descriptor && Object.prototype.hasOwnProperty.call(descriptor, "value"))
      code = descriptor.value;
  } catch {}
  if (typeof code === "string" && /^[A-Z][A-Z0-9_]{0,95}$/u.test(code)) {
    Object.defineProperty(error, "cause", { value: Object.freeze({ code }) });
  }
  return error;
}

async function readRuntimeAuthenticationState(
  handle,
  { allowDeferred = false, includeQuotaScope = false } = {},
) {
  if (!handle || (typeof handle !== "object" && typeof handle !== "function")) {
    throw runtimeError("RUNTIME_AUTH_STATUS_INVALID", "Runtime auth status is invalid");
  }
  let accountRead;
  let runtimeAuthenticationState;
  try {
    accountRead = handle.accountRead;
    runtimeAuthenticationState = handle.authenticationState;
  } catch {
    throw runtimeError("RUNTIME_AUTH_STATUS_UNAVAILABLE", "Runtime auth status is unavailable");
  }
  if (typeof accountRead === "function") {
    let raw;
    try {
      raw = await accountRead.call(handle, {
        refreshToken: false,
        ...(includeQuotaScope ? { includeQuotaScope } : {}),
      });
    } catch (error) {
      throw authenticationReadError(error);
    }
    const account = ownDataValue(raw, "account");
    const requiresOpenaiAuth = ownDataValue(raw, "requiresOpenaiAuth");
    if (
      typeof requiresOpenaiAuth !== "boolean" ||
      (account !== null && (!account || typeof account !== "object" || Array.isArray(account)))
    ) {
      throw runtimeError("RUNTIME_AUTH_STATUS_INVALID", "Runtime auth status is invalid");
    }
    return authenticationState(
      account !== null || requiresOpenaiAuth === false ? "authenticated" : "unauthenticated",
      includeQuotaScope ? ownDataValue(raw, "quotaScope") : undefined,
    );
  }
  if (typeof runtimeAuthenticationState === "function") {
    let raw;
    try {
      raw = await runtimeAuthenticationState.call(handle, {
        allowDeferred,
        ...(includeQuotaScope ? { includeQuotaScope } : {}),
      });
    } catch (error) {
      throw authenticationReadError(error);
    }
    // Trusted adapters with no authoritative auth-state RPC can expose an
    // explicit tri-state cache. Unknown authentication is independent of
    // credential presence and remains unverified during an explicit task.
    const status = ownDataValue(raw, "status");
    if (status !== undefined) {
      if (!["authenticated", "unauthenticated", "unverified"].includes(status)) {
        throw runtimeError("RUNTIME_AUTH_STATUS_INVALID", "Runtime auth status is invalid");
      }
      return authenticationState(
        status,
        includeQuotaScope ? ownDataValue(raw, "quotaScope") : undefined,
      );
    }
    // An adapter may let its executing CLI authenticate the request instead
    // of doing a second network login check. Settings still require an actual
    // check; deferred verification must never be advertised as authenticated.
    if (allowDeferred && ownDataValue(raw, "verificationDeferred") === true) {
      return authenticationState("unverified");
    }
    const authenticated = ownDataValue(raw, "authenticated");
    const credentialPresent = ownDataValue(raw, "credentialPresent");
    if (
      typeof authenticated !== "boolean" ||
      (credentialPresent !== undefined && typeof credentialPresent !== "boolean")
    ) {
      throw runtimeError("RUNTIME_AUTH_STATUS_INVALID", "Runtime auth status is invalid");
    }
    return authenticationState(
      authenticated
        ? "authenticated"
        : credentialPresent === true
          ? "unverified"
          : "unauthenticated",
      includeQuotaScope ? ownDataValue(raw, "quotaScope") : undefined,
    );
  }
  return authenticationState("unsupported");
}

function assertRuntimeAdapter(value) {
  if (
    !value ||
    typeof value !== "object" ||
    ["acquire", "stop", "stopAll"].some((method) => typeof value[method] !== "function")
  ) {
    throw runtimeError("RUNTIME_ADAPTER_INVALID", "Runtime adapter contract is invalid");
  }
  return true;
}

module.exports = {
  RUNTIME_CAPABILITY_KEYS,
  assertRuntimeAdapter,
  confirmedAcpExecution,
  readRuntimeAuthenticationState,
  runtimeBinding,
  runtimeCapabilities,
  runtimeSessionRef,
  runtimeTurnRef,
  runtimeAttemptRef,
  validRuntime,
  validRuntimeAccountId,
  validRuntimeProfileId,
};
