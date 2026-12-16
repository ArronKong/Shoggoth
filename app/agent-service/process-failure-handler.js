"use strict";

const { recordServiceProcessFailure } = require("../bootstrap-diagnostics");
const { appendRotatingLog } = require("../core/rotating-log");

function formatProcessFailure(error, origin) {
  const header = `[${origin || "uncaughtException"}]`;
  if (error instanceof Error) {
    const detail = error.stack || `${error.name}: ${error.message}`;
    return `${header} ${detail}`;
  }
  return `${header} ${String(error ?? "Unknown service process failure")}`;
}

function installServiceProcessFailureHandler(options = {}) {
  const emitter = options.emitter || process;
  const exit = options.exit || ((code) => process.exit(code));
  const record = options.record || recordServiceProcessFailure;
  let failed = false;
  const fail = (error, origin) => {
    if (failed) return;
    failed = true;
    try {
      record(error, { paths: options.paths, origin });
    } catch {
      // Diagnostics must never prevent the fatal exit (including disk-full).
    }
    try {
      const logsDir = options.paths?.logsDir;
      if (logsDir) appendRotatingLog(logsDir, "agent-service.log", formatProcessFailure(error, origin));
    } catch {
      // Never block fatal exit on log write failure.
    } finally {
      // Electron's default handler opens a blocking error dialog when it is
      // the only uncaughtException listener. A background Service must exit
      // instead, leaving durable operation recovery to its next owner.
      exit(1);
    }
  };
  const onException = (error, origin) => fail(error,
    origin === "unhandledRejection" ? origin : "uncaughtException");
  const onRejection = (error) => fail(error, "unhandledRejection");
  emitter.on("uncaughtException", onException);
  emitter.on("unhandledRejection", onRejection);
  return () => {
    emitter.off("uncaughtException", onException);
    emitter.off("unhandledRejection", onRejection);
  };
}

module.exports = { installServiceProcessFailureHandler };
