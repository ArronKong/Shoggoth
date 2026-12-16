"use strict";

const { requestPublic } = require("./web-service");

const MAX_BYTES = 1024 * 1024;
const MAX_DIFF = 6 * 1024;
const sha = (value) => typeof value === "string" && /^[a-f0-9]{40}$/u.test(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const text = (value, limit) =>
  typeof value === "string" &&
  value.isWellFormed() &&
  value.trim().length > 0 &&
  Buffer.byteLength(value) <= limit &&
  // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
  !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u.test(value);

const { fail } = require("./condition-watch-protocol");
const incomplete = () => fail("WATCH_EVIDENCE_INCOMPLETE");
const denied = () => fail("WATCH_SOURCE_DENIED");

function normalizePullSource(source) {
  const keys = ["kind", "owner", "repo", "number", "requiredChecks"];
  if (source && Object.hasOwn(source, "comparePath")) keys.push("comparePath");
  if (
    !source ||
    Object.getPrototypeOf(source) !== Object.prototype ||
    Object.keys(source).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(source, key)) ||
    source.kind !== "github_pr" ||
    typeof source.owner !== "string" ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u.test(source.owner) ||
    typeof source.repo !== "string" ||
    !/^[A-Za-z0-9_.-]{1,100}$/u.test(source.repo) ||
    /^\.+$/u.test(source.repo) ||
    !count(source.number) ||
    !source.number ||
    !Array.isArray(source.requiredChecks) ||
    !source.requiredChecks.length ||
    source.requiredChecks.length > 16
  )
    fail("WATCH_INVALID");
  const requiredChecks = [...source.requiredChecks];
  if (
    requiredChecks.some((name) => !text(name, 128) || name !== name.trim()) ||
    new Set(requiredChecks.map((name) => name.toLowerCase())).size !== requiredChecks.length
  )
    fail("WATCH_INVALID");
  const compare =
    Object.hasOwn(source, "comparePath") &&
    require("./follow-up-file").normalizeFileSource({
      kind: "workspace_file",
      path: source.comparePath,
      mode: "extract",
    });
  return {
    kind: "github_pr",
    owner: source.owner.toLowerCase(),
    repo: source.repo.toLowerCase(),
    number: source.number,
    requiredChecks,
    ...(compare && { comparePath: compare.path }),
  };
}

function pullUrl(source) {
  const { owner, repo, number } = normalizePullSource(source);
  return "https://github.com/" + owner + "/" + repo + "/pull/" + number;
}

function transportError(error, status) {
  if (error?.code === "WEB_RATE_LIMITED" || status === 403 || status === 429)
    fail("WATCH_RATE_LIMITED");
  if (
    ["WEB_REDIRECT_BLOCKED", "WEB_URL_BLOCKED"].includes(error?.code) ||
    (status >= 300 && status < 400) ||
    status === 401 ||
    status === 404
  )
    denied();
  if (error?.code === "WEB_TOO_LARGE" || status === 206) incomplete();
  if (error?.code === "WEB_TIMEOUT") fail("WATCH_TIMEOUT");
  if (error?.code === "WEB_CANCELED") fail("WATCH_CANCELED");
  fail("WATCH_SOURCE_UNAVAILABLE");
}

// Never follow an upstream link, including pagination or a fork's clone URL.
// Charge the caller for each request and return only the projection it needs.
async function read(source, context, tool, path, project) {
  const url = "https://api.github.com/repos/" + source.owner + "/" + source.repo + path;
  const request = context.request ?? requestPublic;
  return context.read(tool, async (signal) => {
    signal.throwIfAborted();
    let response;
    try {
      response = await request(url, {
        method: "GET",
        signal,
        maxBytes: MAX_BYTES,
        allowRedirects: false,
        headers: {
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2026-03-10",
          "Cache-Control": "no-cache",
        },
      });
    } catch (error) {
      signal.throwIfAborted();
      transportError(error, error?.cause?.status);
    }
    signal.throwIfAborted();
    if (response?.status !== 200) transportError(null, response?.status);
    if (response.url !== url) denied();
    const { body, headers } = response;
    if (
      !Buffer.isBuffer(body) ||
      !body.length ||
      body.length > MAX_BYTES ||
      headers?.link ||
      headers?.["content-range"] ||
      !/^application\/(?:[\w.+-]+\+)?json(?:;|$)/iu.test(headers?.["content-type"] ?? "")
    )
      incomplete();
    let data;
    try {
      data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      incomplete();
    }
    if (!data || typeof data !== "object" || Array.isArray(data) || data.truncated) incomplete();
    return project(data);
  });
}

async function readPullHead(input, context) {
  const source = normalizePullSource(input);
  const url = pullUrl(source);
  return read(source, context, "github.head", "/pulls/" + source.number, (data) => {
    const repo = data.base?.repo;
    if (
      data.number !== source.number ||
      repo?.private !== false ||
      typeof repo.full_name !== "string" ||
      repo.full_name.toLowerCase() !== source.owner + "/" + source.repo ||
      (data.html_url !== undefined &&
        (typeof data.html_url !== "string" || data.html_url.toLowerCase() !== url))
    )
      denied();
    if (
      !sha(data.head?.sha) ||
      !sha(data.base.sha) ||
      !["open", "closed"].includes(data.state) ||
      typeof data.merged !== "boolean" ||
      (data.merged && data.state !== "closed") ||
      (data.merged_at !== undefined && (data.merged_at !== null) !== data.merged) ||
      ![data.changed_files, data.additions, data.deletions].every(count)
    )
      incomplete();
    return {
      sha: data.head.sha,
      baseSha: data.base.sha,
      state: data.merged ? "merged" : data.state,
      url,
      changedFiles: data.changed_files,
      additions: data.additions,
      deletions: data.deletions,
    };
  });
}

function results(data, head, runs) {
  const rows = runs ? data.check_runs : data.statuses;
  if (
    !Array.isArray(rows) ||
    rows.length > 100 ||
    data.total_count !== rows.length ||
    (!runs && (data.sha !== head.sha || !["success", "failure", "pending"].includes(data.state)))
  )
    incomplete();
  const seen = new Set();
  const passed = new Map();
  for (const row of rows) {
    const name = runs ? row?.name : row?.context;
    if (
      !text(name, 1024) ||
      !count(row.id) ||
      !row.id ||
      seen.has(row.id) ||
      (runs &&
        (row.head_sha !== head.sha ||
          !text(row.status, 64) ||
          (row.status === "completed" && !text(row.conclusion, 64)))) ||
      (!runs &&
        (!["pending", "success", "error", "failure"].includes(row.state) ||
          (row.sha !== undefined && row.sha !== head.sha)))
    )
      incomplete();
    seen.add(row.id);
    const ok = runs
      ? row.status === "completed" && row.conclusion === "success"
      : row.state === "success";
    // The API selects the latest runs/statuses. Several providers may use
    // the same name. Never let response order turn any non-success green.
    passed.set(name, ok && passed.get(name) !== false);
  }
  if (!runs) {
    const combined = rows.some((row) => ["error", "failure"].includes(row.state))
      ? "failure"
      : !rows.length || rows.some((row) => row.state === "pending")
        ? "pending"
        : "success";
    if (combined !== data.state) incomplete();
  }
  return passed;
}

// A patch can be omitted for binary files or cut short for large changes.
// Validate hunk lengths as well as the file and PR totals before any review.
function validatePatch(file) {
  if (
    !text(file?.filename, 1024) ||
    !["added", "removed", "modified", "renamed"].includes(file.status) ||
    (file.status === "renamed" && !text(file.previous_filename, 1024)) ||
    !count(file.additions) ||
    !count(file.deletions) ||
    file.changes !== file.additions + file.deletions ||
    file.truncated ||
    typeof file.patch !== "string" ||
    !file.patch.isWellFormed() ||
    Buffer.byteLength(file.patch) > MAX_DIFF ||
    // biome-ignore lint/suspicious/noControlCharactersInRegex: preserve baseline control-character regex
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(file.patch)
  )
    incomplete();
  let before = 0,
    after = 0,
    additions = 0,
    deletions = 0;
  for (const line of file.patch.replace(/\n$/u, "").split("\n")) {
    const hunk = line.match(/^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/u);
    if (hunk) {
      if (before || after) incomplete();
      before = Number(hunk[1] ?? 1);
      after = Number(hunk[2] ?? 1);
    } else if (line.startsWith("+")) {
      additions++;
      after--;
    } else if (line.startsWith("-")) {
      deletions++;
      before--;
    } else if (line.startsWith(" ")) {
      before--;
      after--;
    } else if (line !== "\\ No newline at end of file") incomplete();
    if (before < 0 || after < 0) incomplete();
  }
  if (
    before ||
    after ||
    !file.changes ||
    additions !== file.additions ||
    deletions !== file.deletions
  )
    incomplete();
  return {
    filename: file.filename,
    status: file.status,
    patch: file.patch,
    ...(file.status === "renamed" && { previousFilename: file.previous_filename }),
  };
}

function comparison(data, head) {
  const { commits, files } = data;
  if (
    data.base_commit?.sha !== head.baseSha ||
    !Array.isArray(commits) ||
    commits.length !== data.total_commits ||
    commits.length > 250 ||
    !commits.every((commit) => sha(commit?.sha)) ||
    commits.at(-1)?.sha !== head.sha ||
    new Set(commits.map((commit) => commit.sha)).size !== commits.length ||
    !Array.isArray(files) ||
    !files.length ||
    files.length !== head.changedFiles ||
    files.length > 300
  )
    incomplete();
  const diff = files.map(validatePatch);
  if (
    new Set(diff.map((file) => file.filename)).size !== files.length ||
    files.reduce((sum, file) => sum + file.additions, 0) !== head.additions ||
    files.reduce((sum, file) => sum + file.deletions, 0) !== head.deletions ||
    Buffer.byteLength(JSON.stringify(diff)) > MAX_DIFF
  )
    incomplete();
  return diff;
}

async function readPullReview(input, snapshot, context) {
  const source = normalizePullSource(input);
  const head = { ...snapshot };
  if (
    head.url !== pullUrl(source) ||
    !sha(head.sha) ||
    !sha(head.baseSha) ||
    !["open", "closed", "merged"].includes(head.state)
  )
    denied();
  if (head.state !== "open") return { ready: false, checks: [], diff: [] };
  const path = "/commits/" + head.sha;
  const runs = await read(
    source,
    context,
    "github.checks",
    path + "/check-runs?filter=latest&per_page=100",
    (data) => results(data, head, true),
  );
  const statuses = await read(
    source,
    context,
    "github.status",
    path + "/status?per_page=100",
    (data) => results(data, head, false),
  );
  const checks = source.requiredChecks.map((name) => ({
    name,
    passed:
      (runs.has(name) || statuses.has(name)) &&
      runs.get(name) !== false &&
      statuses.get(name) !== false,
  }));
  const ready = checks.every((check) => check.passed);
  const diff = ready
    ? await read(
        source,
        context,
        "github.diff",
        "/compare/" + head.baseSha + "..." + head.sha,
        (data) => comparison(data, head),
      )
    : [];
  return { ready, checks, diff };
}

module.exports = { normalizePullSource, pullUrl, readPullHead, readPullReview };
