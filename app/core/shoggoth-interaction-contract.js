"use strict";

const MAX_FIELDS = 32;
const MAX_OPTIONS = 32;
const MAX_TEXT_BYTES = 16 * 1024;
const MAX_COMMAND_BYTES = 24 * 1024;
const MAX_MESSAGE_BYTES = 4 * 1024;
const MAX_SCHEMA_BYTES = 64 * 1024;
// Codex's typed MCP form schema drops extension keywords. Carry suggestions in
// the standard description string while leaving the answer an unrestricted string.
const INPUT_CHOICES_DESCRIPTION_PREFIX = "Shoggoth input choices v1\n";

function encodeInputChoicesDescription(description, options) {
  return INPUT_CHOICES_DESCRIPTION_PREFIX + JSON.stringify({ description, options });
}
// Keep enough headroom for the federation event envelope. Run events and the
// Service event ring both cap an encoded item at 48 KiB, but the latter adds
// profile/session routing fields around this payload.
const MAX_RENDERABLE_APPROVAL_PAYLOAD_BYTES = 32 * 1024;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const MCP_PART_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const MCP_PERMISSION_MESSAGE_PATTERN =
  /^Allow the ([A-Za-z0-9][A-Za-z0-9._-]{0,127}) MCP server to run tool "([A-Za-z0-9][A-Za-z0-9._-]{0,127})"\?$/u;
const MCP_APP_PERMISSION_MESSAGE_PATTERN =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: intentional control character pattern
  /^Allow ([^\x00-\x1f\x7f"<>]{1,128}) to run tool "([A-Za-z0-9][A-Za-z0-9._-]{0,127})"\?$/u;

function interactionError(code = "INTERACTION_REQUEST_INVALID") {
  const error = new Error(code);
  error.code = code;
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
  return Reflect.ownKeys(value).every((key) => {
    if (typeof key !== "string") return false;
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return (
      descriptor?.enumerable === true && Object.prototype.hasOwnProperty.call(descriptor, "value")
    );
  });
}

function safeString(value, maxBytes = MAX_TEXT_BYTES, allowEmpty = false) {
  return (
    typeof value === "string" &&
    value.isWellFormed() &&
    !value.includes("\0") &&
    (allowEmpty || value.length > 0) &&
    Buffer.byteLength(value, "utf8") <= maxBytes
  );
}

function text(value, fallback = "", maxBytes = MAX_TEXT_BYTES) {
  return safeString(value, maxBytes, true) ? value : fallback;
}

function exactKeys(value, keys) {
  return (
    ownDataObject(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function deepFreeze(value) {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}

function emptyMcpConsent(payload) {
  if (
    !ownDataObject(payload) ||
    payload.method !== "mcpServer/elicitation/request" ||
    payload.kind !== "mcp_elicitation" ||
    payload.mode !== "form" ||
    !safeString(payload.serverName, 128) ||
    !MCP_PART_PATTERN.test(payload.serverName) ||
    !safeString(payload.message, 512)
  )
    return false;
  const schema = payload.requestedSchema;
  if (
    !ownDataObject(schema) ||
    schema.type !== "object" ||
    !ownDataObject(schema.properties) ||
    Object.keys(schema.properties).length !== 0 ||
    Object.keys(schema).some(
      (key) => !["type", "properties", "required", "additionalProperties"].includes(key),
    ) ||
    (Object.hasOwn(schema, "required") &&
      (!Array.isArray(schema.required) || schema.required.length !== 0)) ||
    (Object.hasOwn(schema, "additionalProperties") && schema.additionalProperties !== false)
  ) {
    return false;
  }
  return true;
}

function parseMcpToolPermission(payload) {
  if (!emptyMcpConsent(payload)) return null;
  const match = MCP_PERMISSION_MESSAGE_PATTERN.exec(payload.message);
  if (match && match[1] === payload.serverName && MCP_PART_PATTERN.test(match[2])) {
    return deepFreeze({ serverName: match[1], toolName: match[2] });
  }
  // Codex Apps asks on behalf of an app (for example Figma), while the MCP
  // server identity remains codex_apps. The display name is untrusted text;
  // only serverName and the parsed tool name enter the approval details.
  const appMatch =
    payload.serverName === "codex_apps"
      ? MCP_APP_PERMISSION_MESSAGE_PATTERN.exec(payload.message)
      : null;
  return appMatch ? deepFreeze({ serverName: payload.serverName, toolName: appMatch[2] }) : null;
}

function mcpElicitationUsesApprovalWait(payload) {
  if (emptyMcpConsent(payload)) return true;
  if (
    !ownDataObject(payload) ||
    payload.method !== "mcpServer/elicitation/request" ||
    payload.kind !== "mcp_elicitation" ||
    payload.mode !== "form"
  )
    return false;
  try {
    return normalizeFields(payload.requestedSchema).some(
      (field) => field.id === "confirm_product_action",
    );
  } catch {
    return false;
  }
}

function optionDescriptions(description, labels) {
  const lines = description.split("\n");
  if (lines.length !== labels.length + 1) return null;
  const values = [];
  for (let index = 0; index < labels.length; index += 1) {
    const prefix = `${labels[index]}: `;
    if (!lines[index + 1].startsWith(prefix)) return null;
    values.push(lines[index + 1].slice(prefix.length));
  }
  return { field: lines[0], options: values };
}

function normalizeFields(schema) {
  if (!ownDataObject(schema) || schema.type !== "object" || !ownDataObject(schema.properties)) {
    throw interactionError();
  }
  let schemaBytes;
  try {
    schemaBytes = Buffer.byteLength(JSON.stringify(schema), "utf8");
  } catch {
    throw interactionError();
  }
  if (schemaBytes > MAX_SCHEMA_BYTES) throw interactionError("INTERACTION_REQUEST_TOO_LARGE");
  const entries = Object.entries(schema.properties);
  if (entries.length === 0 || entries.length > MAX_FIELDS) throw interactionError();
  const requiredValues = schema.required === undefined ? [] : schema.required;
  if (
    !Array.isArray(requiredValues) ||
    requiredValues.length > entries.length ||
    requiredValues.some((value) => !safeString(value, 128))
  )
    throw interactionError();
  const required = new Set(requiredValues);
  if (
    required.size !== requiredValues.length ||
    [...required].some((id) => !Object.prototype.hasOwnProperty.call(schema.properties, id))
  ) {
    throw interactionError();
  }
  const ids = new Set();
  const fields = entries.map(([id, spec]) => {
    if (!safeString(id, 128) || !SAFE_ID_PATTERN.test(id) || ids.has(id) || !ownDataObject(spec)) {
      throw interactionError();
    }
    ids.add(id);
    const label = text(spec.title, id, 512);
    const rawDescription = text(spec.description, "", 2048);
    const secret = spec.writeOnly === true || spec.format === "password";
    if (
      typeof spec.description === "string" &&
      spec.description.startsWith(INPUT_CHOICES_DESCRIPTION_PREFIX)
    ) {
      if (
        spec.type !== "string" ||
        spec.enum !== undefined ||
        spec.enumNames !== undefined ||
        secret ||
        id === "confirm_product_action" ||
        !safeString(spec.description, MAX_TEXT_BYTES)
      )
        throw interactionError();
      let suggested;
      try {
        suggested = JSON.parse(spec.description.slice(INPUT_CHOICES_DESCRIPTION_PREFIX.length));
      } catch {
        throw interactionError();
      }
      if (
        !exactKeys(suggested, ["description", "options"]) ||
        !safeString(suggested.description, 2048, true) ||
        !Array.isArray(suggested.options) ||
        suggested.options.length < 2 ||
        suggested.options.length > MAX_OPTIONS ||
        suggested.options.some(
          (option) =>
            !exactKeys(option, ["label", "description"]) ||
            !safeString(option.label, 512) ||
            !safeString(option.description, 2048, true),
        ) ||
        new Set(suggested.options.map((option) => option.label)).size !== suggested.options.length
      )
        throw interactionError();
      return {
        id,
        type: "choice_or_text",
        label,
        description: suggested.description,
        required: required.has(id),
        secret: false,
        options: suggested.options.map((option) => ({ value: option.label, ...option })),
      };
    }
    if (Array.isArray(spec.enum)) {
      if (
        spec.type !== "string" ||
        spec.enum.length < 2 ||
        spec.enum.length > MAX_OPTIONS ||
        spec.enum.some((value) => !safeString(value, 512))
      )
        throw interactionError();
      const values = [...spec.enum];
      if (new Set(values).size !== values.length) throw interactionError();
      const labels = spec.enumNames === undefined ? values : spec.enumNames;
      if (
        !Array.isArray(labels) ||
        labels.length !== values.length ||
        labels.some((value) => !safeString(value, 512)) ||
        new Set(labels).size !== labels.length
      ) {
        throw interactionError();
      }
      const described = optionDescriptions(rawDescription, labels);
      return {
        id,
        type: "choice",
        label,
        description: described?.field ?? rawDescription,
        required: required.has(id),
        secret,
        options: values.map((value, index) => ({
          value,
          label: labels[index],
          description: described?.options[index] ?? "",
        })),
      };
    }
    if (spec.type !== "string" || spec.enumNames !== undefined) throw interactionError();
    return {
      id,
      type: "text",
      label,
      description: rawDescription,
      required: required.has(id),
      secret,
      options: [],
    };
  });
  return fields;
}

const APPROVAL_DETAIL_KEYS = [
  "kind",
  "toolName",
  "serverName",
  "command",
  "cwd",
  "grantRoot",
  "input",
  "permissions",
  "actions",
  "networkHost",
];
const MAX_COMMAND_ACTIONS = 16;

function validInteractiveApprovalChoice(choice) {
  return (
    ["once", "session", "deny", "cancel"].includes(choice) ||
    (typeof choice === "string" && /^runtime:(?:[0-9]|[12][0-9]|3[01])$/u.test(choice))
  );
}

function validInteractiveApprovalOptions(options) {
  return (
    Array.isArray(options) &&
    options.length > 0 &&
    options.length <= MAX_OPTIONS &&
    new Set(options.map((option) => option?.choice)).size === options.length &&
    options.every(
      (option) =>
        ownDataObject(option) &&
        exactKeys(option, [
          "choice",
          "label",
          "kind",
          ...(Object.hasOwn(option, "scope") ? ["scope"] : []),
        ]) &&
        validInteractiveApprovalChoice(option.choice) &&
        !["session", "cancel"].includes(option.choice) &&
        safeString(option.label, 4 * 1024) &&
        ["allow_once", "allow_always", "reject_once", "reject_always"].includes(option.kind) &&
        (option.choice !== "once" || option.kind === "allow_once") &&
        (option.choice !== "deny" || option.kind === "reject_once") &&
        (!Object.hasOwn(option, "scope") ||
          (option.kind === "allow_always" &&
            ["tool", "server", "session_files", "all_operations"].includes(option.scope))),
    )
  );
}

function interactiveApprovalCanAllow(request) {
  return (
    Array.isArray(request.approvalChoices) &&
    request.approvalChoices.some(
      (choice) =>
        ["once", "session"].includes(choice) ||
        (Array.isArray(request.approvalOptions) &&
          request.approvalOptions.some(
            (option) =>
              option?.choice === choice &&
              typeof option.kind === "string" &&
              option.kind.startsWith("allow_"),
          )),
    )
  );
}

function validInteractiveApprovalDetails(value) {
  return (
    ownDataObject(value) &&
    Object.keys(value).length > 0 &&
    Object.keys(value).every(
      (key) =>
        APPROVAL_DETAIL_KEYS.includes(key) &&
        safeString(value[key], key === "command" ? MAX_COMMAND_BYTES : MAX_TEXT_BYTES),
    ) &&
    (!value.kind || ["command", "file_change", "permissions"].includes(value.kind)) &&
    Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_RENDERABLE_APPROVAL_PAYLOAD_BYTES
  );
}

// Codex parses a command into read/list/search actions for display; keep only
// what describes the action.
function commandActions(value) {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  return JSON.stringify(
    value.slice(0, MAX_COMMAND_ACTIONS).map((action) => ({
      type: typeof action?.type === "string" ? action.type : "unknown",
      ...(typeof action?.path === "string" ? { path: action.path } : {}),
      ...(typeof action?.query === "string" ? { query: action.query } : {}),
    })),
  );
}

function approvalDetails(payload) {
  const details = {};
  for (const key of ["kind", "toolName", "command", "cwd", "grantRoot", "networkHost"]) {
    if (payload[key] === undefined || payload[key] === null || payload[key] === "") continue;
    if (key === "kind" && !["command", "file_change", "permissions"].includes(payload.kind))
      continue;
    details[key] = payload[key];
  }
  for (const [key, source] of [
    ["input", "toolInput"],
    ["permissions", "permissions"],
  ]) {
    if (payload[source] !== undefined && payload[source] !== null) {
      details[key] = JSON.stringify(payload[source]);
    }
  }
  const actions = commandActions(payload.commandActions);
  if (actions) details.actions = actions;
  if (Object.keys(details).length === 0) return null;
  if (!validInteractiveApprovalDetails(details)) throw interactionError();
  return details;
}

function normalizeInteractiveRequestV1(input) {
  if (
    !ownDataObject(input) ||
    !safeString(input.runId, 128) ||
    !["approval", "prompt"].includes(input.eventType) ||
    !ownDataObject(input.payload)
  ) {
    throw interactionError();
  }
  const { payload } = input;
  if (!safeString(payload.requestId, 128) || !SAFE_ID_PATTERN.test(payload.requestId)) {
    throw interactionError();
  }
  const expiresAt =
    input.expiresAt === undefined || input.expiresAt === null ? null : input.expiresAt;
  if (expiresAt !== null && (!Number.isSafeInteger(expiresAt) || expiresAt <= 0)) {
    throw interactionError();
  }
  if (input.eventType === "approval") {
    let details = null;
    let invalidDetails = false;
    try {
      details = approvalDetails(payload);
    } catch {
      invalidDetails = true;
    }
    let encodedPayloadBytes = Infinity;
    try {
      encodedPayloadBytes = Buffer.byteLength(JSON.stringify(payload), "utf8");
    } catch {}
    const reasonPresent = Object.prototype.hasOwnProperty.call(payload, "reason");
    const messagePresent = Object.prototype.hasOwnProperty.call(payload, "message");
    const nativeOptions = Object.hasOwn(payload, "approvalOptions")
      ? payload.approvalOptions
      : undefined;
    const detailCannotBeRendered =
      payload.redacted === true ||
      invalidDetails ||
      (nativeOptions !== undefined && !validInteractiveApprovalOptions(nativeOptions)) ||
      encodedPayloadBytes > MAX_RENDERABLE_APPROVAL_PAYLOAD_BYTES ||
      (reasonPresent && !safeString(payload.reason, MAX_MESSAGE_BYTES, true)) ||
      (!reasonPresent && messagePresent && !safeString(payload.message, MAX_MESSAGE_BYTES, true));
    if (detailCannotBeRendered) {
      return deepFreeze({
        version: 1,
        requestId: payload.requestId,
        runId: input.runId,
        kind: "runtime_approval",
        title: "审批详情不可用",
        message: "审批详情无法安全完整显示，只能拒绝或取消。请在 Agent 对话中重新发起任务。",
        fields: [],
        approvalChoices: ["deny", "cancel"],
        expiresAt,
      });
    }
    const message = text(
      payload.reason,
      text(payload.message, "需要用户授权", MAX_MESSAGE_BYTES),
      MAX_MESSAGE_BYTES,
    );
    return deepFreeze({
      version: 1,
      requestId: payload.requestId,
      runId: input.runId,
      kind: "runtime_approval",
      title: "需要授权",
      message,
      fields: [],
      approvalChoices: nativeOptions
        ? [...new Set([...nativeOptions.map((option) => option.choice), "deny", "cancel"])]
        : payload.sessionApprovalAvailable === true
          ? ["once", "session", "deny", "cancel"]
          : ["once", "deny", "cancel"],
      ...(nativeOptions ? { approvalOptions: structuredClone(nativeOptions) } : {}),
      ...(details ? { approvalDetails: details } : {}),
      expiresAt,
    });
  }
  const permission = parseMcpToolPermission(payload);
  if (permission || emptyMcpConsent(payload)) {
    return deepFreeze({
      version: 1,
      requestId: payload.requestId,
      runId: input.runId,
      kind: "mcp_permission",
      title: "工具授权",
      message:
        permission &&
        payload.message ===
          `Allow the ${permission.serverName} MCP server to run tool "${permission.toolName}"?`
          ? `允许 ${permission.serverName} MCP 运行工具“${permission.toolName}”？`
          : payload.message,
      fields: [],
      approvalChoices: ["once", "deny"],
      approvalDetails: {
        serverName: payload.serverName,
        ...(permission ? { toolName: permission.toolName } : {}),
      },
      expiresAt,
    });
  }
  const fields = normalizeFields(payload.requestedSchema);
  const productConfirmation = fields.some((field) => field.id === "confirm_product_action");
  // A product operation can include the complete 32-member roster and message.
  // Never replace oversized approval details with a generic, actionable form.
  if (productConfirmation && !safeString(payload.message, MAX_TEXT_BYTES)) throw interactionError();
  return deepFreeze({
    version: 1,
    requestId: payload.requestId,
    runId: input.runId,
    kind: productConfirmation ? "product_confirmation" : "user_input",
    title: productConfirmation ? "确认产品操作" : "需要补充信息",
    message: text(
      payload.message,
      "请完成以下字段",
      productConfirmation ? MAX_TEXT_BYTES : MAX_MESSAGE_BYTES,
    ),
    fields,
    approvalChoices: [],
    expiresAt,
  });
}

function validateInteractiveResponseV1(request, response) {
  if (
    !ownDataObject(request) ||
    request.version !== 1 ||
    !Array.isArray(request.fields) ||
    !ownDataObject(response)
  )
    throw interactionError("INTERACTION_RESPONSE_INVALID");
  if (request.fields.length === 0) {
    if (!exactKeys(response, ["choice"]) || !request.approvalChoices.includes(response.choice)) {
      throw interactionError("INTERACTION_RESPONSE_INVALID");
    }
    return deepFreeze({ choice: response.choice });
  }
  if (response.action === "cancel") {
    if (
      !exactKeys(response, ["action", "answers"]) ||
      !ownDataObject(response.answers) ||
      Object.keys(response.answers).length !== 0
    )
      throw interactionError("INTERACTION_RESPONSE_INVALID");
    return deepFreeze({ action: "cancel", answers: {} });
  }
  if (
    !exactKeys(response, ["action", "answers"]) ||
    response.action !== "submit" ||
    !ownDataObject(response.answers)
  )
    throw interactionError("INTERACTION_RESPONSE_INVALID");
  const fieldById = new Map(request.fields.map((field) => [field.id, field]));
  if (Object.keys(response.answers).some((id) => !fieldById.has(id))) {
    throw interactionError("INTERACTION_RESPONSE_INVALID");
  }
  const answers = {};
  for (const field of request.fields) {
    const hasValue = Object.prototype.hasOwnProperty.call(response.answers, field.id);
    if (!hasValue) {
      if (field.required) throw interactionError("INTERACTION_RESPONSE_INVALID");
      continue;
    }
    const value = response.answers[field.id];
    if (
      !safeString(value, MAX_TEXT_BYTES, !field.required) ||
      (field.type === "choice_or_text" && field.required && !value.trim()) ||
      (field.type === "choice" && !field.options.some((option) => option.value === value))
    ) {
      throw interactionError("INTERACTION_RESPONSE_INVALID");
    }
    answers[field.id] = value;
  }
  return deepFreeze({ action: "submit", answers });
}

module.exports = {
  encodeInputChoicesDescription,
  mcpElicitationUsesApprovalWait,
  normalizeInteractiveRequestV1,
  parseMcpToolPermission,
  validateInteractiveResponseV1,
  validInteractiveApprovalDetails,
  validInteractiveApprovalChoice,
  validInteractiveApprovalOptions,
  interactiveApprovalCanAllow,
};
