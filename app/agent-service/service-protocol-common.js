"use strict";

const DEFAULT_OPAQUE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;

function createProtocolErrorFactory(publicMessages, options = {}) {
  const { createError, fallbackCode = "INTERNAL_ERROR" } = options;
  return function protocolError(code) {
    const safeCode = typeof code === "string" && Object.hasOwn(publicMessages, code)
      ? code
      : fallbackCode;
    const message = publicMessages[safeCode];
    if (typeof createError === "function") {
      return createError(safeCode, message);
    }
    const error = new Error(message);
    error.code = safeCode;
    return error;
  };
}

function probeOwnDataValue(value, key) {
  try {
    if (value === null || (typeof value !== "object" && typeof value !== "function")) {
      return { ok: true, found: false, value: undefined };
    }
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor || !Object.hasOwn(descriptor, "value")) {
      return { ok: true, found: false, value: undefined };
    }
    return { ok: true, found: true, value: descriptor.value };
  } catch {
    return { ok: false, found: false, value: undefined };
  }
}

function createPublicErrorMapper(publicMessages, options = {}) {
  const {
    codeReadMode = "ownDescriptor",
    directMap = null,
    mapCode = null,
    resolveCode = null,
    fallbackCode = "INTERNAL_ERROR",
  } = options;
  const fallbackResult = () => Object.freeze({
    code: fallbackCode,
    message: publicMessages[fallbackCode],
  });

  return function mapPublicError(error, context = {}) {
    let internalCode = "";
    if (codeReadMode === "direct") {
      internalCode = typeof error?.code === "string" ? error.code : "";
    } else if (codeReadMode === "tryCatch") {
      let raw;
      try { raw = error?.code; } catch {}
      internalCode = typeof raw === "string" ? raw : "";
    } else {
      const codeProbe = probeOwnDataValue(error, "code");
      if (!codeProbe.ok) return fallbackResult();
      internalCode = codeProbe.found && typeof codeProbe.value === "string"
        ? codeProbe.value
        : "";
    }

    let publicCode;
    if (typeof mapCode === "function") {
      publicCode = mapCode(internalCode, context);
    } else {
      publicCode = Object.hasOwn(publicMessages, internalCode)
        ? internalCode
        : (directMap && Object.hasOwn(directMap, internalCode) ? directMap[internalCode] : undefined);
      if (!publicCode && typeof resolveCode === "function") {
        publicCode = resolveCode(internalCode, context);
      }
    }

    if (typeof publicCode !== "string" || !Object.hasOwn(publicMessages, publicCode)) {
      return fallbackResult();
    }
    return Object.freeze({ code: publicCode, message: publicMessages[publicCode] });
  };
}

function ownDataObject(value, options = {}) {
  const { checkDescriptors = true, rejectUndefined = false } = options;
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.some((key) => typeof key !== "string")) return false;
  if (!checkDescriptors) return true;
  return keys.every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor?.enumerable === true
      && Object.hasOwn(descriptor, "value")
      && (!rejectUndefined || descriptor.value !== undefined);
  });
}

function exactObject(value, fields, options) {
  return ownDataObject(value, options)
    && Object.keys(value).length === fields.length
    && fields.every((field) => Object.hasOwn(value, field));
}

function validString(value, maxBytes, options = {}) {
  const opts = typeof options === "boolean" ? { nullable: options } : (options || {});
  if (opts.nullable && value === null) return true;
  return typeof value === "string"
    && (opts.allowEmpty === true || value.length > 0)
    && value.isWellFormed()
    && !value.includes("\0")
    && Buffer.byteLength(value, "utf8") <= maxBytes;
}

function validOpaqueId(value, options = {}) {
  const opts = typeof options === "boolean" ? { nullable: options } : (options || {});
  const {
    maxBytes,
    maxChars,
    pattern = DEFAULT_OPAQUE_ID_PATTERN,
    nullable = false,
  } = opts;
  if (nullable && value === null) return true;
  const effectiveMaxBytes = maxBytes !== undefined
    ? maxBytes
    : (maxChars !== undefined ? Infinity : 128);
  if (!validString(value, effectiveMaxBytes)) return false;
  if (maxChars !== undefined && value.length > maxChars) return false;
  return pattern.test(value);
}

function validUuid(value) {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

function validTimestamp(value, nullable = false) {
  return (nullable && value === null) || (Number.isSafeInteger(value) && value >= 0);
}

function validInteger(value, options = {}) {
  const opts = typeof options === "boolean" ? { nullable: options } : (options || {});
  const { min = 0, max = Number.MAX_SAFE_INTEGER, nullable = false } = opts;
  if (nullable && value === null) return true;
  return Number.isSafeInteger(value) && value >= min && value <= max;
}

function validRequestId(value) {
  return (typeof value === "string" && validString(value, 256))
    || (typeof value === "number" && Number.isFinite(value));
}

function createCanonicalCloner(options = {}) {
  const {
    maxDepth = 64,
    onInvalid = () => { throw new Error("INVALID_CANONICAL_VALUE"); },
    ownDataObjectOptions = {},
    rejectUndefinedArrayItems = false,
  } = options;

  function cloneCanonical(value, depth = 0, ancestors = new Set()) {
    if (depth > maxDepth) onInvalid();
    if (value === null || typeof value === "boolean") return value;
    if (typeof value === "string") {
      if (!value.isWellFormed()) onInvalid();
      return value;
    }
    if (typeof value === "number") {
      if (!Number.isFinite(value)) onInvalid();
      return value;
    }
    if (!value || typeof value !== "object" || ancestors.has(value)) onInvalid();
    ancestors.add(value);
    try {
      if (Array.isArray(value)) {
        const keys = Object.keys(value);
        if (keys.length !== value.length) onInvalid();
        const output = [];
        for (let index = 0; index < value.length; index += 1) {
          if (keys[index] !== String(index)) onInvalid();
          const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
          if (!descriptor || descriptor.get || descriptor.set || !descriptor.enumerable
            || (rejectUndefinedArrayItems && descriptor.value === undefined)) {
            onInvalid();
          }
          output.push(cloneCanonical(descriptor.value, depth + 1, ancestors));
        }
        return output;
      }
      if (!ownDataObject(value, ownDataObjectOptions)) onInvalid();
      const output = {};
      for (const key of Object.keys(value)) {
        Object.defineProperty(output, key, {
          configurable: true,
          enumerable: true,
          writable: true,
          value: cloneCanonical(
            Object.getOwnPropertyDescriptor(value, key).value,
            depth + 1,
            ancestors,
          ),
        });
      }
      return output;
    } finally {
      ancestors.delete(value);
    }
  }

  return cloneCanonical;
}

function cloneShallowOwnData(value) {
  return Object.fromEntries(Object.keys(value).map((key) => [
    key,
    Object.getOwnPropertyDescriptor(value, key).value,
  ]));
}

function jsonlBytes(value, options = {}) {
  const {
    onInvalid = () => { throw new Error("INVALID_JSONL_VALUE"); },
    requireString = true,
  } = options;
  let encoded;
  try {
    encoded = JSON.stringify(value);
  } catch {
    onInvalid();
  }
  if (requireString && typeof encoded !== "string") onInvalid();
  return Buffer.byteLength(`${encoded}\n`, "utf8");
}

function createResponseFrameSizer(options = {}) {
  const {
    maxFrameBytes = null,
    onInvalid = () => { throw new Error("INVALID_RESPONSE_FRAME"); },
    onTooLarge = () => onInvalid("RESPONSE_TOO_LARGE"),
    checkResponseIdFirst = true,
    requireString = true,
  } = options;

  return function responseFrameBytes(responseId, result) {
    if (checkResponseIdFirst && responseId !== null && !validRequestId(responseId)) {
      onInvalid();
    }
    const bytes = jsonlBytes({ id: responseId, ok: true, result }, { onInvalid, requireString });
    if (maxFrameBytes !== null && bytes > maxFrameBytes) {
      onTooLarge();
    }
    if (!checkResponseIdFirst && responseId !== null && !validRequestId(responseId)) {
      onInvalid();
    }
    return bytes;
  };
}

function queryForPage(method, params) {
  const queryParams = { ...params };
  delete queryParams.cursor;
  return { method, params: queryParams };
}

module.exports = {
  cloneShallowOwnData,
  createCanonicalCloner,
  createProtocolErrorFactory,
  createPublicErrorMapper,
  createResponseFrameSizer,
  exactObject,
  jsonlBytes,
  ownDataObject,
  probeOwnDataValue,
  queryForPage,
  validInteger,
  validOpaqueId,
  validRequestId,
  validString,
  validTimestamp,
  validUuid,
};
