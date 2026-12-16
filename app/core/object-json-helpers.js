"use strict";

/**
 * Validates that `value` is a plain `Object.prototype` object whose own keys
 * are strings backed by enumerable own data descriptors.
 *
 * @param {unknown} value
 * @param {{ rejectNonEnumerable?: boolean, rejectUndefined?: boolean }} [options]
 * @returns {boolean}
 */
function ownDataObject(value, options = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) {
    return false;
  }
  const rejectNonEnumerable = options?.rejectNonEnumerable === true;
  const rejectUndefined = options?.rejectUndefined === true;
  const ownKeys = Reflect.ownKeys(value);
  if (rejectNonEnumerable) {
    return ownKeys.every((key) => {
      if (typeof key !== "string") return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (descriptor?.enumerable !== true || !Object.hasOwn(descriptor, "value")) {
        return false;
      }
      return !rejectUndefined || descriptor.value !== undefined;
    });
  }
  if (ownKeys.some((key) => typeof key !== "string")) {
    return false;
  }
  return Object.keys(value).every((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (descriptor?.enumerable !== true || !Object.hasOwn(descriptor, "value")) {
      return false;
    }
    return !rejectUndefined || descriptor.value !== undefined;
  });
}

/**
 * Validates that `value` is a plain `Object.prototype` object with the exact
 * set of own enumerable keys specified in `fields`.
 *
 * When `options.ownData` is `true`, delegates to `ownDataObject(value, options)`
 * before checking the exact field set.
 *
 * @param {unknown} value
 * @param {readonly string[]} fields
 * @param {{ ownData?: boolean, rejectNonEnumerable?: boolean, rejectUndefined?: boolean }} [options]
 * @returns {boolean}
 */
function exactObject(value, fields, options = {}) {
  if (options?.ownData === true) {
    return ownDataObject(value, options)
      && Object.keys(value).length === fields.length
      && fields.every((field) => Object.hasOwn(value, field));
  }
  return Boolean(
    value
    && typeof value === "object"
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype
    && Object.keys(value).length === fields.length
    && fields.every((field) => Object.hasOwn(value, field)),
  );
}

/**
 * Serializes `value` into deterministic JSON with recursively sorted object keys.
 *
 * @param {unknown} value
 * @returns {string | undefined}
 */
function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

module.exports = {
  ownDataObject,
  exactObject,
  stableJson,
};
