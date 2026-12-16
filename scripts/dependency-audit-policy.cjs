"use strict";

const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const picomatchFix = require("./picomatch-security.cjs");

const PICOMATCH_REVIEW_EXPIRES = Date.parse("2026-12-02T00:00:00Z");
// Each row is a locked dev-only npm meta-vulnerability and its complete list
// of causes. Accept this graph as a unit, including the builder dependency cycle.
const globConsumers = {
  fdir: ["6.5.0", "picomatch"],
  tinyglobby: ["0.2.17", "fdir", "picomatch"],
};
const desktopConsumers = {
  ...globConsumers,
  "node-gyp": ["12.4.0", "tinyglobby"],
  "@electron/rebuild": ["4.2.0", "node-gyp"],
  "app-builder-lib": ["26.15.3", "@electron/rebuild", "dmg-builder", "electron-builder-squirrel-windows"],
  "dmg-builder": ["26.15.3", "app-builder-lib"],
  "electron-builder-squirrel-windows": ["26.15.3", "app-builder-lib"],
  "electron-builder": ["26.15.3", "app-builder-lib", "dmg-builder"],
};
const uiConsumers = {
  ...globConsumers,
  vite: ["8.3.5", "picomatch", "tinyglobby"],
  "@vitejs/plugin-react": ["6.1.1", "vite"],
};

function verifiedPicomatchFindings(records, root, now) {
  const leaf = records.picomatch;
  const finding = leaf?.via?.[0];
  if (now >= PICOMATCH_REVIEW_EXPIRES || leaf?.severity !== "high" || leaf.via?.length !== 1
    || leaf.nodes?.length !== 1 || leaf.nodes[0] !== "node_modules/picomatch"
    || finding?.url !== picomatchFix.advisory || finding.source !== 1247710 || finding.name !== "picomatch"
    || finding.dependency !== "picomatch" || finding.severity !== "high" || finding.range !== "<=4.0.7") return [];
  let installed;
  try { installed = picomatchFix.secureInstall(root); } catch { return []; }
  const consumers = installed.desktop ? desktopConsumers : uiConsumers;
  for (const [name, [version, ...causes]] of Object.entries(consumers)) {
    const location = "node_modules/" + name;
    const entry = installed.packages[location];
    const record = records[name];
    if (entry?.version !== version || entry.dev !== true || record?.severity !== "high"
      || record.nodes?.length !== 1 || record.nodes[0] !== location || !Array.isArray(record.via)
      || record.via.length !== causes.length || !causes.every(cause => record.via.includes(cause))) return [];
  }
  return ["picomatch", ...Object.keys(consumers)];
}

const ADVISORY = "https://github.com/advisories/GHSA-g3hv-75wg-m249";
const REVIEW_EXPIRES = Date.parse("2026-11-16T00:00:00Z");
// The maintainer describes the optimizer introduced in modern minimatch.
// Keep the legacy callable API; these exact sources have no such optimizer.
// https://github.com/isaacs/minimatch/security/advisories/GHSA-g3hv-75wg-m249
const LEGACY_SOURCES = Object.freeze({
  "3.1.5": "746849f267c4868a53729225bd85c7dccd387712136fb305fcc0a3eadd4a3d9d",
  "5.1.9": "1339bca8b70e33847860daa8fc3ccfa62487e143670da01a3b718d40d5fd424f",
});

const GLOB_ADVISORY = "https://github.com/advisories/GHSA-c6wh-w8c3-cv3g";
const GLOB_REVIEW_EXPIRES = Date.parse("2026-12-21T00:00:00Z");
// GHSA-c6wh-w8c3-cv3g affects modern glob's TypeScript Ignore.slashRoot rewrite
// (already overridden to 14.0.6 via "glob@>=9"). Legacy CommonJS glob 7.2.3 is
// dev-only under electron-builder/@electron/asar@3/rimraf@3 and has no slashRoot
// or Ignore path-pasting implementation.
const LEGACY_GLOB_SOURCES = Object.freeze({
  "7.2.3": Object.freeze({
    "common.js": "b867e089ab5d4ab19a83e5b34da3dd7f4018fdf255fcacc681aab87d41dc77e8",
    "glob.js": "b8f35657ca927593d0f9e1aae3a8cfe9c33c697bf3c5733c2f6727f25ae25be1",
  }),
});

function reviewedLegacyGlobFinding(record, root, now) {
  if (now >= GLOB_REVIEW_EXPIRES || record.severity !== "moderate"
    || record.range !== "<=14.0.5" || record.via.length !== 1
    || !Array.isArray(record.nodes) || record.nodes.length === 0) return false;
  const advisory = record.via[0];
  if (!advisory || typeof advisory !== "object" || advisory.url !== GLOB_ADVISORY
    || advisory.name !== "glob" || advisory.severity !== "moderate"
    || advisory.range !== "<=14.0.5") return false;
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    return record.nodes.every(location => {
      if (typeof location !== "string" || !location.startsWith("node_modules/")
        || location.split("/").includes("..") || !location.endsWith("/glob")) return false;
      const entry = lock.packages?.[location];
      const expectedHashes = LEGACY_GLOB_SOURCES[entry?.version];
      if (!expectedHashes || entry.dev !== true || !entry.integrity?.startsWith("sha512-")) return false;
      const directory = fs.realpathSync(path.join(root, location));
      if (!directory.startsWith(fs.realpathSync(root) + path.sep)) return false;
      const pkg = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
      if (pkg.name !== "glob" || pkg.version !== entry.version) return false;
      if (fs.existsSync(path.join(directory, "dist"))) return false;
      let combined = "";
      for (const [filename, expectedHash] of Object.entries(expectedHashes)) {
        const file = path.join(directory, filename);
        if (!fs.lstatSync(file).isFile()) return false;
        const source = fs.readFileSync(file);
        if (crypto.createHash("sha256").update(source).digest("hex") !== expectedHash) return false;
        combined += source.toString("utf8");
      }
      return !/slashRoot|PathScurry|magicalBraces/u.test(combined);
    });
  } catch { return false; }
}

function reviewedLegacyFinding(record, root, now) {
  if (now >= REVIEW_EXPIRES || record.severity !== "moderate"
    || record.range !== "<11.0.1" || record.via.length !== 1
    || !Array.isArray(record.nodes) || record.nodes.length === 0) return false;
  const advisory = record.via[0];
  if (!advisory || typeof advisory !== "object" || advisory.url !== ADVISORY
    || advisory.name !== "minimatch" || advisory.severity !== "moderate"
    || advisory.range !== "<11.0.1") return false;
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(root, "package-lock.json"), "utf8"));
    return record.nodes.every(location => {
      if (typeof location !== "string" || !location.startsWith("node_modules/")
        || location.split("/").includes("..") || !location.endsWith("/minimatch")) return false;
      const entry = lock.packages?.[location];
      const expectedHash = LEGACY_SOURCES[entry?.version];
      if (!expectedHash || entry.dev !== true || !entry.integrity?.startsWith("sha512-")) return false;
      const directory = fs.realpathSync(path.join(root, location));
      if (!directory.startsWith(fs.realpathSync(root) + path.sep)) return false;
      const pkg = JSON.parse(fs.readFileSync(path.join(directory, "package.json"), "utf8"));
      if (pkg.name !== "minimatch" || pkg.version !== entry.version) return false;
      const file = path.join(directory, "minimatch.js");
      if (!fs.lstatSync(file).isFile()) return false;
      const source = fs.readFileSync(file);
      return crypto.createHash("sha256").update(source).digest("hex") === expectedHash
        && !/firstPhasePreProcess|secondPhasePreProcess|optimizationLevel/u.test(source.toString("utf8"));
    });
  } catch { return false; }
}

function evaluateAudit(report, { root, now = Date.now() }) {
  if (report?.error || report?.auditReportVersion !== 2 || !report.vulnerabilities
    || typeof report.vulnerabilities !== "object" || Array.isArray(report.vulnerabilities)) {
    throw new Error("DEPENDENCY_AUDIT_REPORT_INVALID");
  }
  const patchedBuildRecords = verifiedPicomatchFindings(report.vulnerabilities, root, now);
  // Unknown dependents still see a missing cause and are rejected by the
  // normal policy. In particular a second advisory cannot ride this patch.
  const records = Object.fromEntries(Object.entries(report.vulnerabilities).filter(([name]) => !patchedBuildRecords.includes(name)));
  const blocked = new Set();
  const reviewed = new Set();
  const reviewedAdvisories = new Set();
  let earliestReviewExpires = null;
  const low = new Set();
  for (const [name, record] of Object.entries(records)) {
    if (!record || !Array.isArray(record.via) || record.via.length === 0
      || !["info", "low", "moderate", "high", "critical"].includes(record.severity)) {
      throw new Error("DEPENDENCY_AUDIT_RECORD_INVALID");
    }
    if (["info", "low"].includes(record.severity)) { low.add(name); continue; }
    if (name === "minimatch" && reviewedLegacyFinding(record, root, now)) {
      reviewed.add(name);
      reviewedAdvisories.add(ADVISORY);
      earliestReviewExpires = earliestReviewExpires === null ? REVIEW_EXPIRES : Math.min(earliestReviewExpires, REVIEW_EXPIRES);
      continue;
    }
    if (name === "glob" && reviewedLegacyGlobFinding(record, root, now)) {
      reviewed.add(name);
      reviewedAdvisories.add(GLOB_ADVISORY);
      earliestReviewExpires = earliestReviewExpires === null ? GLOB_REVIEW_EXPIRES : Math.min(earliestReviewExpires, GLOB_REVIEW_EXPIRES);
      continue;
    }
    if (record.severity !== "moderate" || record.via.some(item =>
      typeof item !== "string" || !Object.hasOwn(records, item))) blocked.add(name);
  }
  // npm's meta-vulnerability graph can contain cycles (builder <-> dmg-builder).
  // Propagate both real blockers and the reviewed leaf through the whole graph.
  let changed;
  do {
    changed = false;
    for (const [name, record] of Object.entries(records)) {
      if (low.has(name)) continue;
      if (!blocked.has(name) && record.via.some(item => typeof item === "string" && blocked.has(item))) {
        blocked.add(name); changed = true;
      }
      if (!reviewed.has(name) && record.via.some(item => typeof item === "string" && reviewed.has(item))) {
        reviewed.add(name); changed = true;
      }
    }
  } while (changed);
  const unresolved = Object.keys(records).filter(name => !low.has(name)
    && (blocked.has(name) || !reviewed.has(name)));
  const advisoryList = [...reviewedAdvisories];
  return { passed: unresolved.length === 0, unresolved,
    patchedBuildRecords,
    ...(patchedBuildRecords.length ? { patchedAdvisory: picomatchFix.advisory,
      patchReviewExpires: new Date(PICOMATCH_REVIEW_EXPIRES).toISOString() } : {}),
    reviewedBuildRecords: [...reviewed].filter(name => !blocked.has(name)),
    reviewedAdvisory: advisoryList.length === 1 ? advisoryList[0] : (advisoryList.length > 1 ? advisoryList : null),
    reviewExpires: earliestReviewExpires !== null ? new Date(earliestReviewExpires).toISOString() : null };
}

const DEFAULT_AUDIT_MAX_RETRIES = 3;
const DEFAULT_AUDIT_RETRY_BASE_MS = 1_000;
const TRANSIENT_AUDIT_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "EPIPE",
  "ESOCKETTIMEDOUT",
  "FETCH_ERROR",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);
const TRANSIENT_HTTP_CODE_RE = /^(?:E)?(?:429|5\d\d)$/iu;
const TRANSIENT_TEXT_RE = /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ECONNABORTED|EAI_AGAIN|ENOTFOUND|ENETUNREACH|EHOSTUNREACH|ESOCKETTIMEDOUT|FETCH_ERROR|429|50[0234]|52[0-4])\b|socket hang up|timed out|network timeout|too many requests|service unavailable|bad gateway|gateway timeout|internal server error/iu;

function isTransientAuditReportError(reportError) {
  if (!reportError) return false;
  if (typeof reportError === "string") return TRANSIENT_TEXT_RE.test(reportError);
  if (typeof reportError !== "object") return false;
  const code = reportError.code !== undefined && reportError.code !== null ? String(reportError.code).trim() : "";
  if (code && (TRANSIENT_AUDIT_ERROR_CODES.has(code.toUpperCase()) || TRANSIENT_HTTP_CODE_RE.test(code))) {
    return true;
  }
  const combined = [reportError.summary, reportError.detail, reportError.message]
    .filter(value => typeof value === "string" && value.length > 0)
    .join(" ");
  return combined.length > 0 && TRANSIENT_TEXT_RE.test(combined);
}

function isTransientAuditCommandFailure(result) {
  if (!result) return false;
  if (result.error) {
    const code = typeof result.error.code === "string" ? result.error.code.toUpperCase() : "";
    if (TRANSIENT_AUDIT_ERROR_CODES.has(code) || TRANSIENT_TEXT_RE.test(String(result.error.message || ""))) {
      return true;
    }
  }
  if (result.signal === "SIGTERM" || result.signal === "SIGKILL") return true;
  if (typeof result.stderr === "string" && TRANSIENT_TEXT_RE.test(result.stderr)) return true;
  return false;
}

function formatAuditReportError(reportError) {
  if (typeof reportError === "string") return `DEPENDENCY_AUDIT_REPORT_ERROR: ${reportError}`;
  const code = reportError?.code !== undefined && reportError?.code !== null ? String(reportError.code).trim() : "";
  const summary = typeof reportError?.summary === "string" ? reportError.summary.trim() : "";
  const detail = [code, summary].filter(Boolean).join(" ");
  return detail ? `DEPENDENCY_AUDIT_REPORT_ERROR: ${detail}` : "DEPENDENCY_AUDIT_REPORT_ERROR";
}

function createAuditError(message, transient = false) {
  return Object.assign(new Error(message), { transient });
}

function parseAuditResult(result) {
  let report = null;
  let parseError = null;
  if (typeof result?.stdout === "string" && result.stdout.trim().length > 0) {
    try { report = JSON.parse(result.stdout); } catch (error) { parseError = error; }
  }
  // Check report.error before summary validation so registry/network errors are
  // never misclassified as DEPENDENCY_AUDIT_SUMMARY_INVALID.
  if (report && typeof report === "object" && report.error) {
    throw createAuditError(formatAuditReportError(report.error), isTransientAuditReportError(report.error));
  }
  if (result?.error || ![0, 1].includes(result?.status)) {
    throw createAuditError("DEPENDENCY_AUDIT_COMMAND_FAILED", isTransientAuditCommandFailure(result));
  }
  if (parseError || !report || typeof report !== "object" || Array.isArray(report)) {
    throw createAuditError("DEPENDENCY_AUDIT_REPORT_INVALID", false);
  }
  const counts = report.metadata?.vulnerabilities;
  if (!counts || !Number.isSafeInteger(counts.total)
    || counts.total !== Object.keys(report.vulnerabilities || {}).length
    || (result.status === 1 && counts.moderate + counts.high + counts.critical === 0)) {
    throw createAuditError("DEPENDENCY_AUDIT_SUMMARY_INVALID", false);
  }
  return report;
}

async function runDependencyAudit({
  root,
  now,
  spawnImpl = spawnSync,
  sleepImpl = (ms) => new Promise(resolve => setTimeout(resolve, ms)),
  maxRetries = DEFAULT_AUDIT_MAX_RETRIES,
  baseDelayMs = DEFAULT_AUDIT_RETRY_BASE_MS,
}) {
  let attempt = 0;
  while (true) {
    const result = spawnImpl("npm", ["audit", "--audit-level=moderate", "--json"], {
      cwd: root, encoding: "utf8", timeout: 120_000, maxBuffer: 16 * 1024 * 1024,
    });
    try {
      const report = parseAuditResult(result);
      const decision = evaluateAudit(report, { root, ...(now !== undefined ? { now } : {}) });
      return { npmExitCode: result.status, report, decision, attempts: attempt + 1 };
    } catch (error) {
      if (!error?.transient || attempt >= maxRetries) throw error;
      const delayMs = baseDelayMs * (2 ** attempt);
      attempt += 1;
      await sleepImpl(delayMs, { attempt, error });
    }
  }
}

if (require.main === module) {
  (async () => {
    try {
      const args = process.argv.slice(2);
      const directory = args.indexOf("--directory");
      const output = args.indexOf("--output");
      if (args.length !== (directory >= 0 ? 2 : 0) + (output >= 0 ? 2 : 0)
        || (directory >= 0 && !args[directory + 1]) || (output >= 0 && !args[output + 1])) {
        throw new Error("Usage: node scripts/dependency-audit-policy.cjs [--directory path] [--output path]");
      }
      const root = path.resolve(directory >= 0 ? args[directory + 1] : ".");
      const { npmExitCode, report, decision } = await runDependencyAudit({ root });
      if (output >= 0) fs.writeFileSync(path.resolve(args[output + 1]),
        JSON.stringify({ npmExitCode, rawReport: report, decision }, null, 2) + "\n");
      console.log(JSON.stringify({ directory: root, rawCounts: report.metadata?.vulnerabilities, ...decision }, null, 2));
      if (!decision.passed) process.exitCode = 1;
    } catch (error) { console.error(error.message); process.exitCode = 1; }
  })();
}

module.exports = {
  evaluateAudit, runDependencyAudit, parseAuditResult, isTransientAuditReportError,
  DEFAULT_AUDIT_MAX_RETRIES, DEFAULT_AUDIT_RETRY_BASE_MS,
  ADVISORY, LEGACY_SOURCES, REVIEW_EXPIRES, PICOMATCH_REVIEW_EXPIRES,
  GLOB_ADVISORY, LEGACY_GLOB_SOURCES, GLOB_REVIEW_EXPIRES,
};
