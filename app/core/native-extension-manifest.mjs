// Shared by the management renderer and the Service. Inspect data only, never evaluate package code.
const idPattern = /^[a-z][a-z0-9-]{0,47}$/;
const versionPattern = /^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const keyPattern = /^[A-Za-z][A-Za-z0-9_]{0,47}$/;
const record = (v) =>
  v !== null && typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype;
const exact = (v, names) =>
  record(v) && Object.keys(v).length === names.length && names.every((k) => Object.hasOwn(v, k));
const label = (v, max) =>
  typeof v === "string" &&
  v.length <= max &&
  v.trim() !== "" &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
  !/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\p{Surrogate}]/u.test(v);
const identifier = (v) =>
  typeof v === "string" &&
  keyPattern.test(v) &&
  v !== "prototype" &&
  !Object.hasOwn(Object.prototype, v);
export const isExtensionId = (v) => typeof v === "string" && idPattern.test(v);
export const isExtensionVersion = (v) => typeof v === "string" && versionPattern.test(v);
export const isToolName = identifier;

function validView(view, properties) {
  const inputs = Object.values(properties);
  return (
    inputs.length === 1 &&
    inputs[0].type === "string" &&
    exact(view, ["title", "action", "inputLabel", "sample"]) &&
    [view.title, view.action, view.inputLabel].every(
      (v) => label(v, 80) && !/[\p{Bidi_Control}\u0080-\u009f\u2028\u2029]/u.test(v),
    ) &&
    typeof view.sample === "string" &&
    view.sample.length <= 4096 &&
    view.sample.trim() !== "" &&
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Bidi_Control}\p{Surrogate}]/u.test(
      view.sample,
    )
  );
}

function validTool(t) {
  const fields = ["name", "description", "inputSchema", "source"];
  const hasView = t != null && Object.hasOwn(t, "view");
  if (
    !exact(t, hasView ? [...fields, "view"] : fields) ||
    !identifier(t.name) ||
    !label(t.description, 512) ||
    typeof t.source !== "string" ||
    !t.source.trim() ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    /[\u0000\p{Surrogate}]/u.test(t.source)
  )
    return false;
  const s = t.inputSchema;
  return (
    exact(s, ["type", "properties", "required", "additionalProperties"]) &&
    s.type === "object" &&
    s.additionalProperties === false &&
    record(s.properties) &&
    Object.keys(s.properties).length <= 16 &&
    Object.entries(s.properties).every(
      ([k, p]) =>
        identifier(k) &&
        exact(p, ["type", "description"]) &&
        label(p.description, 256) &&
        ["string", "integer", "number", "boolean"].includes(p.type),
    ) &&
    Array.isArray(s.required) &&
    s.required.every((k) => identifier(k) && Object.hasOwn(s.properties, k)) &&
    new Set(s.required).size === s.required.length &&
    (!hasView || validView(t.view, s.properties))
  );
}
export function validExtensionManifest(m) {
  return (
    exact(m, ["schemaVersion", "id", "version", "name", "description", "tools"]) &&
    m.schemaVersion === 1 &&
    isExtensionId(m.id) &&
    isExtensionVersion(m.version) &&
    label(m.name, 80) &&
    label(m.description, 512) &&
    Array.isArray(m.tools) &&
    m.tools.length > 0 &&
    m.tools.length <= 12 &&
    m.tools.every(validTool) &&
    new Set(m.tools.map((t) => t.name)).size === m.tools.length &&
    new TextEncoder().encode(JSON.stringify(m)).byteLength <= 16 * 1024
  );
}
