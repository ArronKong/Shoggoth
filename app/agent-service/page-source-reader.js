"use strict";

const { publicUrl, requestPublic } = require("./web-service");
const { pageError } = require("./page-contract");

function readDeadline(signal) {
  const timeout = AbortSignal.timeout(15_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

function createPageSourceProvider({
  connectors,
  manager,
  getProfile,
  request = requestPublic,
} = {}) {
  function assertAccess(profileId, serverId) {
    if (!getProfile?.(profileId)?.enabled || !connectors?.isAvailable(serverId, profileId)) {
      throw pageError("PAGE_SOURCE_ACCESS_DENIED");
    }
  }

  return {
    async discover(profileId, serverId, signal) {
      if (!getProfile?.(profileId)?.enabled) return { connectors: [] };
      if (!serverId) {
        return {
          connectors: connectors
            .list()
            .servers.filter((s) => connectors.isAvailable(s.id, profileId))
            .slice(0, 64)
            .map((s) => s.id),
        };
      }
      const assertCurrent = () => assertAccess(profileId, serverId);
      assertCurrent();
      const resources = await manager.resourceChannel(serverId, null, {
        signal: readDeadline(signal),
        readOnce: true,
        assertCurrent,
      });
      assertCurrent();
      // Leave space for the SDK text and protocol envelope.
      let bytes = 0;
      return {
        serverId,
        resources: resources
          .slice(0, 64)
          // biome-ignore lint/suspicious/noAssignInExpressions: preserve baseline assignment expression
          .filter((uri) => (bytes += Buffer.byteLength(JSON.stringify(uri))) <= 8192),
      };
    },

    async read(binding, profileId, ownerSignal) {
      const signal = readDeadline(ownerSignal);
      if (binding.kind === "https-json") {
        const url = publicUrl(binding.url);
        if (url.protocol !== "https:") throw pageError("PAGE_REQUEST_INVALID");
        const response = await request(url.href, {
          signal,
          maxBytes: 40 * 1024,
          headers: { Accept: "application/json" },
          redirectTarget: (_from, to) => {
            if (to.protocol !== "https:") throw pageError("PAGE_REQUEST_INVALID");
            return to;
          },
        });
        return JSON.parse(response.body.toString("utf8"));
      }
      const assertCurrent = () => assertAccess(profileId, binding.serverId);
      assertCurrent();
      try {
        return await manager.resourceChannel(binding.serverId, binding.uri, {
          signal,
          readOnce: true,
          assertCurrent,
        });
      } finally {
        assertCurrent();
      }
    },
  };
}

module.exports = { createPageSourceProvider };
