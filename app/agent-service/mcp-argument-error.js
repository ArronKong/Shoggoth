"use strict";

const { serviceError } = require("./security");

const VALIDATION_CODES = new Set(["HOOK_ARGUMENTS_INVALID", "MCP_TOOL_INVALID_ARGUMENTS"]);
const ROOT_FIELD = "/arguments";
const FIELD_PATH = /^\/arguments(?:\/[\p{L}\p{N}_.~:-]{1,64}){0,12}$/u;
const SCHEMA_REASONS = Object.freeze({
  required: "Required field is missing.",
  additionalProperties: "Unexpected field.",
  unevaluatedProperties: "Unexpected field.",
  propertyNames: "Field name does not satisfy the tool schema.",
  dependentRequired: "A related required field is missing.",
  dependencies: "A related required field is missing.",
  enum: "Value is outside the allowed set.",
  const: "Value differs from the required value.",
  pattern: "String does not match the required pattern.",
  minLength: "String is too short.",
  maxLength: "String is too long.",
  minimum: "Number is below the minimum.",
  maximum: "Number is above the maximum.",
  exclusiveMinimum: "Number must be greater than the lower limit.",
  exclusiveMaximum: "Number must be less than the upper limit.",
  multipleOf: "Number is outside the allowed increments.",
  minItems: "Array has too few items.",
  maxItems: "Array has too many items.",
  uniqueItems: "Array contains duplicate items.",
  minProperties: "Object has too few fields.",
  maxProperties: "Object has too many fields.",
  maxArgumentBytes: "Arguments exceed the local size limit.",
  blank: "String must contain a non-whitespace character.",
  anyOf: "Value must match one of the allowed forms.",
  oneOf: "Value must match exactly one of the allowed forms.",
});
const TYPE_REASONS = new Map(
  ["array", "boolean", "integer", "null", "number", "object", "string"].map((type) => [
    type,
    `Expected type ${type}.`,
  ]),
);
const DEFAULT_REASON = "Value does not satisfy the tool schema.";
const PUBLIC_REASONS = new Set([
  DEFAULT_REASON,
  ...Object.values(SCHEMA_REASONS),
  ...TYPE_REASONS.values(),
]);
const validations = new WeakMap();
const remoteRejections = new WeakSet();
const REMOTE_REJECTION_CODE = "MCP_SERVER_ARGUMENTS_REJECTED";
const REMOTE_REJECTION_REASON =
  "The connector received the request and rejected its arguments (JSON-RPC -32602).";

function validFieldPath(field) {
  return typeof field === "string" && Buffer.byteLength(field) <= 256 && FIELD_PATH.test(field);
}

// Only bounded field addresses and fixed reasons cross the Service boundary.
// Ajv's message, input values, schema descriptions and allowed values stay local.
function attachMcpArgumentValidation(error, details) {
  if (
    VALIDATION_CODES.has(error.code) &&
    details?.requestSent === false &&
    validFieldPath(details.field) &&
    PUBLIC_REASONS.has(details.reason)
  ) {
    validations.set(
      error,
      Object.freeze({ field: details.field, reason: details.reason, requestSent: false }),
    );
  }
  return error;
}

function mcpArgumentValidation(error) {
  return validations.get(error);
}

function createMcpArgumentError(code, issue, assertFieldSafe) {
  const parent = ROOT_FIELD + (issue?.instancePath || "");
  const name =
    issue?.params?.missingProperty ??
    issue?.params?.additionalProperty ??
    issue?.params?.unevaluatedProperty ??
    issue?.propertyName;
  const leaf =
    typeof name === "string"
      ? `${parent}/${name.replace(/~/gu, "~0").replace(/\//gu, "~1")}`
      : parent;
  let field = ROOT_FIELD;
  for (const candidate of new Set([leaf, parent])) {
    if (!validFieldPath(candidate)) continue;
    try {
      assertFieldSafe(candidate.replace(/~1/gu, "/").replace(/~0/gu, "~"));
      field = candidate;
      break;
    } catch {
      /* Use the containing object when a field name is sensitive. */
    }
  }
  const reason =
    issue?.keyword === "type"
      ? TYPE_REASONS.get(issue.params?.type)
      : Object.hasOwn(SCHEMA_REASONS, issue?.keyword)
        ? SCHEMA_REASONS[issue.keyword]
        : null;
  return attachMcpArgumentValidation(
    serviceError(code, "MCP connector arguments failed validation"),
    { field, reason: reason ?? DEFAULT_REASON, requestSent: false },
  );
}

function createMcpRemoteArgumentRejection() {
  const error = serviceError(REMOTE_REJECTION_CODE, REMOTE_REJECTION_REASON);
  remoteRejections.add(error);
  return error;
}

function isMcpRemoteArgumentRejection(error) {
  return remoteRejections.has(error);
}

function mcpCallFailure(error, code = error?.code) {
  const validation = mcpArgumentValidation(error);
  if (validation) return { code, ...validation, outcome: "not_sent" };
  if (isMcpRemoteArgumentRejection(error)) {
    return {
      code: REMOTE_REJECTION_CODE,
      reason: REMOTE_REJECTION_REASON,
      outcome: "remote_rejected",
      requestSent: true,
    };
  }
  if (code === "SECRET_TOOL_OUTCOME_UNKNOWN" || code === "MCP_SERVER_RESULT_UNKNOWN") {
    return {
      code,
      reason:
        "No confirmed result is available. Check the connector before repeating this operation.",
      outcome: "unknown",
      requestSent: null,
      retryAllowed: false,
    };
  }
  return null;
}

function mcpCallFailureResult(failure) {
  const field = failure.field ? `Field \`${failure.field}\`. ` : "";
  const dispatch =
    failure.outcome === "not_sent" ? " Connector request blocked before dispatch." : "";
  return {
    content: [{ type: "text", text: `${field}${failure.reason}${dispatch} (${failure.code})` }],
    structuredContent: { error: failure },
    isError: true,
  };
}

module.exports = {
  attachMcpArgumentValidation,
  createMcpArgumentError,
  mcpArgumentValidation,
  createMcpRemoteArgumentRejection,
  isMcpRemoteArgumentRejection,
  mcpCallFailure,
  mcpCallFailureResult,
};
