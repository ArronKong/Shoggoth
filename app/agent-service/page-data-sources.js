"use strict";

const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u;
const common = {
  id: { type: "string", pattern: SOURCE_ID.source },
  refreshSeconds: { type: "integer", minimum: 10, maximum: 3600 },
};
const variant = (kind, fields) => ({
  type: "object",
  additionalProperties: false,
  required: ["id", "kind", ...Object.keys(fields)],
  properties: { ...common, kind: { type: "string", enum: [kind] }, ...fields },
});
const dataSourcesSchema = {
  type: "array",
  maxItems: 8,
  description:
    "Live JSON bindings. Omit to retain, [] clears. Default interval 60s. See SDK data topic.",
  items: {
    oneOf: [
      variant("https-json", { url: { type: "string", maxLength: 2048 } }),
      variant("mcp-resource", {
        serverId: { type: "string", maxLength: 128 },
        uri: { type: "string", maxLength: 1024 },
      }),
    ],
  },
};

function validDataSources(sources) {
  if (!Array.isArray(sources) || sources.length > 8) return false;
  const ids = new Set();
  return sources.every((s) => {
    if (
      !s ||
      typeof s !== "object" ||
      typeof s.id !== "string" ||
      !SOURCE_ID.test(s.id) ||
      Object.hasOwn(Object.prototype, s.id) ||
      ids.has(s.id)
    )
      return false;
    ids.add(s.id);
    if (
      s.refreshSeconds !== undefined &&
      (!Number.isInteger(s.refreshSeconds) || s.refreshSeconds < 10 || s.refreshSeconds > 3600)
    )
      return false;
    const shape = dataSourcesSchema.items.oneOf.find((v) =>
      v.properties.kind.enum.includes(s.kind),
    );
    if (!shape || Object.keys(s).some((k) => !Object.hasOwn(shape.properties, k))) return false;
    if (s.kind === "mcp-resource")
      return (
        typeof s.serverId === "string" &&
        /^[\w.:-]{1,128}$/u.test(s.serverId) &&
        typeof s.uri === "string" &&
        s.uri.length <= 1024 &&
        /^[a-z][a-z0-9+.-]*:\S+$/iu.test(s.uri)
      );
    if (typeof s.url !== "string" || s.url.length > 2048) return false;
    try {
      const url = require("./web-service").publicUrl(s.url);
      return url.protocol === "https:" && !s.url.includes("#");
    } catch {
      return false;
    }
  });
}

module.exports = { validDataSources, dataSourcesSchema };
