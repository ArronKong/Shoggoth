"use strict";

const { chatSecrets, projection } = require("./chat-error-messages.json");
const { runtimeFailureDetail } = require("./runtime-failure-detail");
const { storageIssueCode } = require("../system-issue");

// This is the complete vocabulary allowed across the loopback boundary and
// into history. Error messages, stacks, URLs and arbitrary codes can contain
// the unprocessed request or the local route token.
const reasons = new Map(Object.entries(chatSecrets));
for (const [key, codes] of Object.entries({
  disconnected: ["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "ConnectionClosed", "SocketClosed"],
  unreachable: ["ECONNREFUSED", "SECRET_MODEL_CONNECTION_FAILED"],
  timeout: [
    "ETIMEDOUT",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
  ],
  busy: ["EAGAIN", "EBUSY", "SECRET_MODEL_GATEWAY_BUSY"],
  changed: ["SECRET_MODEL_PROJECTION_STALE"],
  canceled: ["SECRET_MODEL_CANCELED"],
  route: ["SECRET_MODEL_ROUTE_INVALID", "SECRET_MODEL_GATEWAY_CLOSED"],
  identity: ["SECRET_MODEL_IDENTITY_UNAVAILABLE", "SECRET_MODEL_SCOPE_INVALID"],
  invalid: [
    "SECRET_MODEL_INPUT_INVALID",
    "SECRET_MODEL_REQUEST_INVALID",
    "SECRET_MODEL_REMOTE_CONTEXT_UNVERIFIED",
  ],
  tooLarge: ["SECRET_MODEL_INPUT_TOO_LARGE", "SECRET_MODEL_RESPONSE_TOO_LARGE"],
  response: ["SECRET_MODEL_RESPONSE_INVALID", "SECRET_MODEL_RESPONSE_INTERRUPTED"],
  history: ["SECRET_MODEL_PROVENANCE_UNAVAILABLE", "SECRET_MODEL_SIGNED_CONTEXT_UNSAFE"],
  storage: ["EACCES", "EPERM", "EIO", "EROFS"],
  full: ["STORAGE_FULL", "ENOSPC", "EDQUOT", "SQLITE_FULL"],
  internal: ["SECRET_MODEL_PROJECTION_FAILED"],
}))
  for (const code of codes) reasons.set(code, projection[key]);

function projectionFailureCode(error) {
  if (error?.name === "AbortError") return "SECRET_MODEL_CANCELED";
  if (storageIssueCode(error)) {
    for (const code of [error.code, error.cause?.code]) {
      if (["ENOSPC", "EDQUOT", "SQLITE_FULL"].includes(code)) return code;
    }
    return "STORAGE_FULL";
  }
  return reasons.has(error?.code) ? error.code : "SECRET_MODEL_PROJECTION_FAILED";
}

const PUBLIC_CODE = "SECRET_MODEL_PROJECTION_UNAVAILABLE";
function openCodeProjectionFailure(error) {
  const message = error?.data?.message ?? error?.message;
  if (message === PUBLIC_CODE + ":SECRET_MODEL_RUNTIME_UNSUPPORTED")
    return { reason: "SECRET_MODEL_RUNTIME_UNSUPPORTED", retries: 0 };
  if (message === PUBLIC_CODE + ":SECRET_MODEL_IDENTITY_UNAVAILABLE")
    return { reason: "SECRET_MODEL_IDENTITY_UNAVAILABLE", retries: 0 };
  const body = error?.data?.responseBody;
  try {
    if (
      (error?.data?.statusCode ?? error?.statusCode) !== 400 ||
      typeof body !== "string" ||
      body.length > 2048
    )
      return null;
    const envelope = JSON.parse(body)?.error;
    if (
      envelope?.type !== "invalid_request_error" ||
      envelope.code !== PUBLIC_CODE ||
      envelope.message !== PUBLIC_CODE
    )
      return null;
    const local = envelope.projection;
    if (!reasons.has(local?.reason) || ![0, 1, 2].includes(local.retries)) return null;
    return { reason: local.reason, retries: local.retries };
  } catch {
    return null;
  }
}

function projectionFailureDetail(local, secrets) {
  if (!reasons.has(local?.reason) || ![0, 1, 2].includes(local.retries)) return null;
  const suffix = local.retries ? `（已重试 ${local.retries} 次）` : "";
  return runtimeFailureDetail(
    { message: reasons.get(local.reason) + suffix, upstreamCode: local.reason },
    secrets,
  );
}

module.exports = { projectionFailureCode, openCodeProjectionFailure, projectionFailureDetail };
