"use strict";

const path = require("node:path");
const { catalog, isConnectorUsageId } = require("../core/product-telemetry-schema");
const { matchOfficialSkillBridgeLaunch } = require("./official-skill-mcp-launch");
const presets = require("./data/mcp-featured-presets.json").filter((preset) =>
  isConnectorUsageId(preset.id),
);
const publicEndpoints = new Map(
  presets.flatMap((preset) =>
    [preset.url, ...(preset.endpoints || []).map((item) => item.url)]
      .filter(Boolean)
      .map((url) => [new URL(url).href, preset.id]),
  ),
);

function connectorTelemetryId(server, paths, recommendationId) {
  if (!server) return null;
  const { source, transport } = server;
  if (transport.kind === "stdio-command") {
    const official = matchOfficialSkillBridgeLaunch(transport.command, transport.args, { paths });
    if (official && isConnectorUsageId(official.provider)) return official.provider;
    if (isConnectorUsageId(recommendationId)) return recommendationId;
  }
  if (source.kind === "registry") {
    const registryName = source.registryName;
    if (Object.hasOwn(catalog.connectorUsageRegistryIds, registryName))
      return catalog.connectorUsageRegistryIds[registryName];
    const preset = presets.find((entry) => entry.registryName === registryName);
    if (preset) return preset.id;
  }
  if (transport.kind === "remote") {
    const url = new URL(transport.url).href;
    if (
      server.auth?.kind === "none" &&
      /^http:\/\/(?:127\.0\.0\.1|localhost):3845\/mcp\/?$/u.test(url)
    )
      return "figma";
    return publicEndpoints.get(url) || null;
  }
  const preset = presets.find(({ transport: expected }) => {
    if (transport.kind === "stdio-package") {
      return (
        expected?.kind === "stdio-package" &&
        transport.registryType === expected.registryType &&
        transport.identifier === expected.identifier
      );
    }
    return (
      transport.kind === "stdio-command" &&
      expected?.kind === "stdio-command" &&
      expected.command &&
      (transport.command === expected.command ||
        (!expected.command.includes("/") &&
          path.basename(transport.command) === expected.command)) &&
      transport.args.length === expected.args.length &&
      transport.args.every((arg, index) => arg === expected.args[index])
    );
  });
  return preset?.id ?? null;
}

module.exports = { connectorTelemetryId };
