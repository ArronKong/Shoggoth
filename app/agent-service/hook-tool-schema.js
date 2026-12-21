"use strict";
const Ajv = require("ajv");
const Ajv2019 = require("ajv/dist/2019");
const Ajv2020 = require("ajv/dist/2020");
const { fail, safeJson } = require("./hook-contract");
const ajv = new Ajv({ strict: false, allErrors: false, validateFormats: false });
const ajv2019 = new Ajv2019({ strict: false, allErrors: false, validateFormats: false });
const ajv2020 = new Ajv2020({ strict: false, allErrors: false, validateFormats: false });
const validators = new WeakMap();
const mcpValidators = new WeakMap();
const MODERN_KEYWORDS = [
  "prefixItems",
  "unevaluatedItems",
  "unevaluatedProperties",
  "$dynamicRef",
  "$dynamicAnchor",
  "dependentRequired",
  "dependentSchemas",
  "minContains",
  "maxContains",
];

// Older connections sometimes omit $schema on Draft-07 tuples. Inspect only
// subschemas, so keys in examples, defaults or property maps do not select a
// dialect. A mixed schema with modern keywords must pass modern validation.
function usesLegacyTuple(schema) {
  const pending = [schema];
  let tuple = false;
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object" || Array.isArray(node)) continue;
    if (MODERN_KEYWORDS.some((key) => Object.hasOwn(node, key))) return false;
    if (Array.isArray(node.items)) tuple = true;
    for (const key of ["items", "allOf", "anyOf", "oneOf"]) {
      if (Array.isArray(node[key])) pending.push(...node[key]);
      else pending.push(node[key]);
    }
    for (const key of ["properties", "patternProperties", "dependencies", "definitions", "$defs"]) {
      const children = node[key];
      if (children && typeof children === "object" && !Array.isArray(children))
        pending.push(...Object.values(children));
    }
    for (const key of [
      "contains",
      "additionalItems",
      "additionalProperties",
      "propertyNames",
      "not",
      "if",
      "then",
      "else",
      "contentSchema",
    ]) {
      pending.push(node[key]);
    }
  }
  return tuple;
}

function validateHookToolArguments(
  schema,
  args,
  { maxSchemaBytes = 65536, onInvalid, mcp = false } = {},
) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema))
    fail("HOOK_TOOL_CONTRACT_UNAVAILABLE");
  const cache = mcp ? mcpValidators : validators;
  let validate = cache.get(schema);
  if (!validate) {
    try {
      safeJson(schema, maxSchemaBytes);
      const dialect = schema.$schema;
      let compiler = ajv;
      if (dialect?.includes("2020-12")) compiler = ajv2020;
      else if (dialect?.includes("2019-09")) compiler = ajv2019;
      else if (mcp && dialect === undefined && !usesLegacyTuple(schema)) compiler = ajv2020;
      validate = compiler.compile(schema);
      cache.set(schema, validate);
    } catch {
      fail("HOOK_TOOL_CONTRACT_INVALID");
    }
  }
  const valid = validate(args) === true;
  if (!valid) onInvalid?.(validate.errors?.at(-1));
  return valid;
}
module.exports = { validateHookToolArguments };
