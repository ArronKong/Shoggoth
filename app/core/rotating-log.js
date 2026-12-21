"use strict";

const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB cap per log file, with 1 rotated backup (.log.1)
const SAFE_FILENAME_RE = /^[a-zA-Z0-9._-]+$/u;

// Patterns for stripping API keys, bearer tokens, authorization headers, and secret assignments.
const REDACTION_PATTERNS = [
  // Authorization headers (Bearer, Basic, Token, ApiKey, etc.)
  [/\b(authorization\s*[:=]\s*(?:bearer|basic|token|apikey)\s+)([^\s"',;}\]]+)/giu, "$1[REDACTED]"],
  [/\b(authorization\s*[:=]\s*)(?!(?:bearer|basic|token|apikey)\b)([^\s"',;}\]]+)/giu, "$1[REDACTED]"],
  // x-api-key / api-key headers
  [/\b(x-api-key\s*[:=]\s*)([^\s"',;}\]]+)/giu, "$1[REDACTED]"],
  // Standalone Bearer tokens
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gu, "$1[REDACTED]"],
  // Known provider API key prefixes
  [/\b(?:sk-ant-[A-Za-z0-9_-]{10,}|sk-proj-[A-Za-z0-9_-]{10,}|sk-[A-Za-z0-9_-]{16,})\b/gu, "[REDACTED]"],
  [/\b(?:gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{10,})\b/gu, "[REDACTED]"],
  [/\b(?:xox[baprs]-[A-Za-z0-9-]{10,}|glpat-[A-Za-z0-9_-]{10,})\b/gu, "[REDACTED]"],
  [/\bAIza[0-9A-Za-z_-]{20,}\b/gu, "[REDACTED]"],
  [/\bAKIA[0-9A-Z]{16}\b/gu, "[REDACTED]"],
  // Key-value secret assignments (env vars, JSON fields, query params)
  [
    /((?:["']?)(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|client[_-]?secret|secret[_-]?key|private[_-]?key|password|passwd|token)(?:["']?)\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,&;}\]]+)/giu,
    "$1[REDACTED]",
  ],
];

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/**
 * Redacts API keys, bearer tokens, authorization headers, and caller-supplied
 * secret values from a log string before writing it to disk.
 */
function redactLogText(input, extraSecrets = []) {
  if (typeof input !== "string" || !input) return "";
  let text = input;
  if (Array.isArray(extraSecrets) && extraSecrets.length > 0) {
    const unique = [...new Set(extraSecrets.filter((v) => typeof v === "string" && v.length >= 4))]
      .sort((a, b) => b.length - a.length);
    if (unique.length > 0) {
      const literalPattern = new RegExp(unique.map(escapeRegex).join("|"), "gu");
      text = text.replace(literalPattern, "[REDACTED]");
    }
  }
  for (const [pattern, replacement] of REDACTION_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text;
}

/**
 * Sanitizes an identifier segment (e.g. MCP serverId or backendId) so it can
 * safely form a filename like `mcp-<id>.log` or `backend-<id>.log`.
 */
function sanitizeLogId(id) {
  const raw = typeof id === "string" ? id.trim() : "";
  const cleaned = raw.replace(/[^a-zA-Z0-9._-]+/gu, "-").replace(/^\.+/, "").replace(/\.{2,}/gu, ".");
  return cleaned || "unknown";
}

/**
 * Validates `relativeFile` strictly against `[a-zA-Z0-9._-]`, rejecting any
 * path separators, `..`, NUL bytes, or escapes outside `logsDir`.
 * Returns the resolved absolute path inside `logsDir`, or `null` if invalid.
 */
function resolveSafeLogPath(logsDir, relativeFile) {
  if (typeof logsDir !== "string" || !logsDir || !path.isAbsolute(logsDir)) return null;
  if (typeof relativeFile !== "string" || !relativeFile || relativeFile.length > 128) return null;
  if (relativeFile.includes("/") || relativeFile.includes("\\") || relativeFile.includes("\0") || relativeFile.includes("..")) {
    return null;
  }
  if (!SAFE_FILENAME_RE.test(relativeFile)) return null;
  if (relativeFile === "." || relativeFile === "..") return null;
  const baseDir = path.resolve(logsDir);
  const resolved = path.resolve(baseDir, relativeFile);
  if (path.dirname(resolved) !== baseDir) return null;
  return resolved;
}

function ensureLogsDir(logsDir) {
  if (typeof logsDir !== "string" || !logsDir || !path.isAbsolute(logsDir)) return false;
  try {
    fs.mkdirSync(logsDir, { recursive: true, mode: 0o700 });
    return true;
  } catch {
    return false;
  }
}

/**
 * Appends a redacted, timestamped line to `<logsDir>/<filename>`, rotating
 * `<filename>` -> `<filename>.1` whenever appending would exceed `maxBytes`
 * (default 2 MB). Never throws.
 */
function appendRotatingLog(logsDir, filename, message, options = {}) {
  try {
    const targetPath = resolveSafeLogPath(logsDir, filename);
    if (!targetPath) return false;
    if (!ensureLogsDir(logsDir)) return false;

    const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0
      ? Math.floor(options.maxBytes)
      : DEFAULT_MAX_BYTES;
    const timestamp = options.timestamp === false
      ? ""
      : `[${new Date(typeof options.now === "function" ? options.now() : Date.now()).toISOString()}] `;
    const redacted = redactLogText(String(message ?? ""), options.extraSecrets).replace(/\r?\n/gu, "\n");
    let entry = `${timestamp}${redacted}`;
    if (!entry.endsWith("\n")) entry += "\n";

    let entryBuf = Buffer.from(entry, "utf8");
    if (entryBuf.length > maxBytes) {
      const suffix = Buffer.from("...[truncated]\n", "utf8");
      const sliceLen = Math.max(0, maxBytes - suffix.length);
      entryBuf = Buffer.concat([entryBuf.subarray(0, sliceLen), suffix]);
    }

    let currentSize = 0;
    try {
      currentSize = fs.statSync(targetPath).size;
    } catch (err) {
      if (err?.code !== "ENOENT") return false;
    }

    if (currentSize > 0 && currentSize + entryBuf.length > maxBytes) {
      const backupPath = `${targetPath}.1`;
      try {
        fs.renameSync(targetPath, backupPath);
      } catch {
        try { fs.unlinkSync(targetPath); } catch { /* ignore */ }
      }
    }

    const fd = fs.openSync(targetPath, "a", 0o600);
    try {
      fs.writeSync(fd, entryBuf);
    } finally {
      fs.closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Creates a line-buffered stream writer that redacts and appends each line to
 * a size-capped rotating log file. Useful for child process stderr streams.
 */
function createRotatingLineWriter(logsDir, filename, options = {}) {
  let remainder = "";
  const writeLine = (line) => {
    if (!line) return;
    appendRotatingLog(logsDir, filename, line, options);
  };
  return {
    push(chunk) {
      if (chunk == null) return;
      remainder += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      let idx = remainder.indexOf("\n");
      while (idx >= 0) {
        const line = remainder.slice(0, idx).replace(/\r$/u, "");
        remainder = remainder.slice(idx + 1);
        if (line.trim()) writeLine(line);
        idx = remainder.indexOf("\n");
      }
      // Prevent unbounded memory growth if a process emits a huge line without newlines.
      if (remainder.length > 64 * 1024) {
        writeLine(remainder);
        remainder = "";
      }
    },
    flush() {
      const line = remainder.replace(/\r$/u, "");
      remainder = "";
      if (line.trim()) writeLine(line);
    },
    writeLine,
  };
}

module.exports = {
  DEFAULT_MAX_BYTES,
  appendRotatingLog,
  createRotatingLineWriter,
  ensureLogsDir,
  redactLogText,
  resolveSafeLogPath,
  sanitizeLogId,
};
