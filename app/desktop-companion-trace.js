"use strict";
const fs = require("node:fs");
const path = require("node:path");

// The turn UUID joins the existing local transcript. Keep no transcript,
// model arguments, app/window names, coordinates, URLs or screen data here.
function createCompanionTrace(root) {
  const file = path.join(root, "companion-operations.jsonl");
  return ({
    turnId,
    operationId,
    stage,
    steps,
    completed,
    status,
    verification,
    elapsedMs,
    protocolCode,
    attempt,
    delayMs,
  }) => {
    let fd;
    try {
      if (!/^[a-f\d-]{36}$/u.test(turnId)) return;
      const tag = (v) => (typeof v === "string" && /^[a-z_]{1,40}$/u.test(v) ? v : undefined);
      const row = {
        at: new Date().toISOString(),
        turnId,
        operationId: /^[a-f\d-]{36}$/u.test(operationId) ? operationId : undefined,
        stage: tag(stage),
        steps: steps?.map(tag),
        completed: Number.isInteger(completed) ? completed : undefined,
        status: tag(status),
        verification: tag(verification),
        elapsedMs: Math.round(elapsedMs || 0),
        protocolCode:
          Number.isInteger(protocolCode) && protocolCode >= 100 && protocolCode < 5000
            ? protocolCode
            : undefined,
        attempt: Number.isInteger(attempt) && attempt > 0 && attempt <= 10 ? attempt : undefined,
        delayMs:
          Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 30000 ? delayMs : undefined,
      };
      fd = fs.openSync(
        file,
        fs.constants.O_APPEND |
          fs.constants.O_WRONLY |
          fs.constants.O_CREAT |
          fs.constants.O_NOFOLLOW,
        0o600,
      );
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid() || stat.mode & 0o077)
        return;
      if (stat.size >= 512 * 1024) fs.ftruncateSync(fd, 0);
      fs.writeSync(fd, JSON.stringify(row) + "\n");
    } catch {
      /* Diagnostics must never change execution or trigger a retry. */
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
  };
}
module.exports = { createCompanionTrace };
