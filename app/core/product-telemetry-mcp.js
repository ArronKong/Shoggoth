"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { atomicWritePrivateFile, readPrivateFile } = require("../agent-service/private-file");
const { getUtcDay, isConnectorUsageId, isUuid, LIMITS } = require("./product-telemetry-schema");

const categories = new Set(["local", "registry", "custom"]);
const leaseMs = 2 * LIMITS.flushMs;
const read = (file, maxBytes = 4096) => {
  try {
    return JSON.parse(readPrivateFile(file, { maxBytes }));
  } catch {
    return null;
  }
};

function createMcpTelemetryBridge(root, now = Date.now, allowed = () => true) {
  const directory = path.join(root, "product-telemetry");
  const leaseFile = path.join(directory, "mcp-lease.json");
  const countsFile = path.join(directory, "mcp-counts.json");
  const readCounts = () => read(countsFile, LIMITS.eventBytes);
  const write = (file, value) =>
    atomicWritePrivateFile(file, JSON.stringify(value), { trustedRoot: root });
  const lease = () => {
    const row = read(leaseFile);
    return isUuid(row?.epoch) &&
      isUuid(row.session) &&
      row.until > now() &&
      row.until <= now() + leaseMs
      ? row
      : null;
  };

  function renew() {
    const current = lease();
    if (current?.until > now() + LIMITS.flushMs) return;
    const prior = read(leaseFile);
    const epoch = isUuid(prior?.epoch) ? prior.epoch : randomUUID();
    write(leaseFile, { epoch, session: current?.session || randomUUID(), until: now() + leaseMs });
  }

  function clear() {
    for (const file of [leaseFile, countsFile]) {
      try {
        fs.unlinkSync(file);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }

  function readDay(day) {
    const current = lease();
    const snapshot = current && readCounts();
    return snapshot?.epoch === current?.epoch ? snapshot?.days?.[day] : null;
  }

  async function observe(category, invoke, connectorId) {
    const permittedLease = () => {
      try {
        return allowed() ? lease() : null;
      } catch {
        return null;
      }
    };
    if (!categories.has(category)) return invoke();
    const start = permittedLease();
    let outcome = "unknown";
    try {
      const result = await invoke();
      if (result && typeof result === "object")
        outcome = result.isError === true ? "error" : "success";
      return result;
    } finally {
      try {
        if (start && start.session === permittedLease()?.session) {
          const { epoch } = start;
          const at = now();
          const day = getUtcDay(at);
          const previous = getUtcDay(at - 86_400_000);
          const snapshot = readCounts();
          const days = snapshot?.epoch === epoch ? snapshot.days : {};
          const counts = { ...days[day] };
          const key = `mcp_call_${category}_${outcome}_count`;
          counts[key] = Math.min(LIMITS.count, (counts[key] || 0) + 1);
          if (outcome === "success" && isConnectorUsageId(connectorId)) {
            const connectorCounts = { ...counts.connectorCallCounts };
            connectorCounts[connectorId] = Math.min(
              LIMITS.count,
              (connectorCounts[connectorId] || 0) + 1,
            );
            counts.connectorCallCounts = connectorCounts;
          }
          write(countsFile, {
            epoch,
            days: { ...(days[previous] && { [previous]: days[previous] }), [day]: counts },
          });
          // The UI can revoke the lease while the private write is in progress.
          if (read(leaseFile)?.epoch !== epoch) fs.unlinkSync(countsFile);
        }
      } catch {
        /* Telemetry cannot affect connector calls. */
      }
    }
  }

  const stop = () => {
    const current = lease();
    if (current) write(leaseFile, { ...current, until: 0 });
  };
  return { renew, clear, readDay, observe, stop };
}

module.exports = { createMcpTelemetryBridge };
