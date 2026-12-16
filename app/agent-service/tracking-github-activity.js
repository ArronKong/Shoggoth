"use strict";

const { requestPublic } = require("./web-service");

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_PAGES = 20;
const PAGE_SIZE = 100;
const fail = (code) => require("./condition-watch-protocol").fail(code);
const incomplete = () => fail("WATCH_EVIDENCE_INCOMPLETE");
const denied = () => fail("WATCH_SOURCE_DENIED");
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const sha = (s) => typeof s === "string" && /^[a-f0-9]{40}$/u.test(s);
const branchName = (s) =>
  typeof s === "string" &&
  s.length <= 255 &&
  !s.startsWith("-") &&
  !s.includes("..") &&
  s !== "HEAD" &&
  s
    .split("/")
    .every(
      (part) =>
        /^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/u.test(part) &&
        !part.endsWith(".") &&
        !part.endsWith(".lock"),
    );

function normalizeActivitySource(source) {
  if (
    !source ||
    Object.getPrototypeOf(source) !== Object.prototype ||
    !["kind", "owner", "repo"].every((key) => Object.hasOwn(source, key)) ||
    !Reflect.ownKeys(source).every((key) => ["kind", "owner", "repo", "branch"].includes(key)) ||
    source.kind !== "github_activity" ||
    typeof source.owner !== "string" ||
    !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u.test(source.owner) ||
    typeof source.repo !== "string" ||
    !/^[A-Za-z0-9_.-]{1,100}$/u.test(source.repo) ||
    /^\.+$/u.test(source.repo) ||
    (Object.hasOwn(source, "branch") && !branchName(source.branch))
  )
    fail("WATCH_INVALID");
  return {
    kind: source.kind,
    owner: source.owner.toLowerCase(),
    repo: source.repo.toLowerCase(),
    ...(Object.hasOwn(source, "branch") && { branch: source.branch }),
  };
}

function activityUrl(input) {
  const { owner, repo } = normalizeActivitySource(input);
  return "https://github.com/" + owner + "/" + repo;
}

function transportError(error, status) {
  if (error?.code === "WEB_RATE_LIMITED" || status === 403 || status === 429)
    fail("WATCH_RATE_LIMITED");
  if (
    ["WEB_REDIRECT_BLOCKED", "WEB_URL_BLOCKED"].includes(error?.code) ||
    (status >= 300 && status < 400) ||
    [401, 404, 451].includes(status)
  )
    denied();
  if (error?.code === "WEB_TOO_LARGE" || [204, 206, 409, 422].includes(status)) incomplete();
  if (error?.code === "WEB_TIMEOUT") fail("WATCH_TIMEOUT");
  if (error?.code === "WEB_CANCELED") fail("WATCH_CANCELED");
  fail("WATCH_SOURCE_UNAVAILABLE");
}

function checkSignal(signal) {
  if (signal?.aborted)
    fail(
      signal.reason?.name === "TimeoutError" || signal.reason?.code === "WATCH_TIMEOUT"
        ? "WATCH_TIMEOUT"
        : "WATCH_CANCELED",
    );
}

// GitHub reports exhausted primary quota as either 403 or 429. Secondary
// limits may only carry Retry-After. Never schedule earlier than either.
function rateLimited(headers = {}, now) {
  const seconds = (value) =>
    typeof value === "string" && /^\d{1,10}$/u.test(value) ? Number(value) : 0;
  const reset =
    headers["x-ratelimit-remaining"] === "0" ? seconds(headers["x-ratelimit-reset"]) * 1000 : 0;
  const retryAfter = Math.max(
    now + 60_000,
    now + seconds(headers["retry-after"]) * 1000,
    reset + 1000,
  );
  if (retryAfter > now + 24 * 3600_000) incomplete();
  const { serviceError } = require("./security");
  const code = "WATCH_RATE_LIMITED";
  throw Object.assign(serviceError(code, require("./condition-watch-protocol").MESSAGES[code]), {
    retryAfter,
  });
}

async function get(url, { signal, request, beforeRequest, clock }, list = false) {
  checkSignal(signal);
  await beforeRequest?.();
  checkSignal(signal);
  let response;
  try {
    response = await request(url, {
      method: "GET",
      signal,
      maxBytes: MAX_BYTES,
      allowRedirects: false,
      captureGithubQuota: true,
      headers: {
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2026-03-10",
        "Cache-Control": "no-cache",
      },
    });
  } catch (error) {
    checkSignal(signal);
    transportError(error, error?.cause?.status);
  }
  checkSignal(signal);
  if (response?.status === 429 || response?.status === 403) rateLimited(response.headers, clock());
  if (response?.status !== 200) transportError(null, response?.status);
  if (response.url !== url) denied();
  const { body, headers } = response;
  if (
    !Buffer.isBuffer(body) ||
    !body.length ||
    body.length > MAX_BYTES ||
    headers?.["content-range"] !== undefined ||
    (headers?.["content-length"] !== undefined &&
      Number(headers["content-length"]) !== body.length) ||
    !/^application\/(?:[\w.+-]+\+)?json(?:;|$)/iu.test(headers?.["content-type"] ?? "")
  )
    incomplete();
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
  } catch {
    incomplete();
  }
  if (
    !data ||
    typeof data !== "object" ||
    Array.isArray(data) !== list ||
    data.truncated ||
    (!list && headers.link !== undefined)
  )
    incomplete();
  return { data, link: headers.link };
}

async function snapshot(context, expectedRepoId) {
  const { base, source, commits } = context;
  const { data } = await get(base, context);
  if (
    data.private !== false ||
    (data.visibility !== undefined && data.visibility !== "public") ||
    typeof data.full_name !== "string" ||
    data.full_name.toLowerCase() !== source.owner + "/" + source.repo
  )
    denied();
  if (!positive(data.id)) incomplete();
  if (expectedRepoId != null && expectedRepoId !== data.id) denied();
  if (!commits) return { repoId: data.id, ref: null };
  const branch = source.branch ?? data.default_branch;
  if (!branchName(branch)) incomplete();
  const result = await get(base + "/branches/" + encodeURIComponent(branch), context);
  if (result.data.name !== branch || !sha(result.data.commit?.sha)) incomplete();
  return { repoId: data.id, ref: result.data.commit.sha, branch };
}

// Validate GitHub's named and numeric repository paths, but never fetch a supplied URL.
function pagination(link, url, repoId, page, length) {
  if (link === undefined) {
    if (page !== 1) incomplete();
    return {};
  }
  if (typeof link !== "string") incomplete();
  const links = {};
  const expected = new URL(url);
  const numericPath = "/repositories/" + repoId + "/" + expected.pathname.split("/").at(-1);
  for (const part of link.split(",")) {
    const match = part.trim().match(/^<([^<>\s]+)>;\s*rel="(first|prev|next|last)"$/u);
    if (!match || links[match[2]]) incomplete();
    let target;
    try {
      target = new URL(match[1]);
    } catch {
      incomplete();
    }
    if (
      target.origin !== expected.origin ||
      target.username ||
      target.password ||
      target.hash ||
      ![expected.pathname.toLowerCase(), numericPath].includes(target.pathname.toLowerCase())
    )
      incomplete();
    const params = target.searchParams;
    const n = Number(params.get("page"));
    if (
      !positive(n) ||
      params.get("page") !== String(n) ||
      params.size !== expected.searchParams.size
    )
      incomplete();
    params.set("page", String(page));
    params.sort();
    expected.searchParams.sort();
    if (params.toString() !== expected.searchParams.toString()) incomplete();
    links[match[2]] = n;
  }
  if (
    (links.first && (page === 1 || links.first !== 1)) ||
    links.prev !== (page > 1 ? page - 1 : undefined) ||
    (links.next && (links.next !== page + 1 || length !== PAGE_SIZE)) ||
    (links.last && (!links.next || links.last < links.next)) ||
    (page === 1 && !links.next)
  )
    incomplete();
  return links;
}

function record(row, commits) {
  const id = commits ? row?.sha : row?.id;
  if (
    row?.truncated ||
    (commits
      ? !sha(id)
      : !positive(id) || row.draft !== false || typeof row.prerelease !== "boolean")
  )
    incomplete();
  const date = commits ? row.commit?.committer?.date : row.published_at;
  if (
    typeof date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/u.test(date)
  )
    incomplete();
  const time = Date.parse(date);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== date.slice(0, 19))
    incomplete();
  return [id, time];
}

// The dates of Git ancestors need not be monotonic. Use the API window on
// the pinned SHA, and scan all release pages regardless of creation order.
async function scan(context, { ref, repoId }, preview) {
  const { base, commits, start, at } = context;
  const params = new URLSearchParams();
  if (commits) {
    params.set("sha", ref);
    params.set(
      "since",
      new Date(Math.floor(start / 1000) * 1000 - 1000).toISOString().replace(".000Z", "Z"),
    );
    params.set(
      "until",
      new Date(Math.floor(at / 1000) * 1000 + 1000).toISOString().replace(".000Z", "Z"),
    );
  }
  params.set("per_page", String(PAGE_SIZE));
  const records = new Map();
  let last;
  for (let page = 1; page <= MAX_PAGES; page++) {
    params.set("page", String(page));
    const url = base + (commits ? "/commits?" : "/releases?") + params;
    const { data, link } = await get(url, context, true);
    if (data.length > PAGE_SIZE || (page > 1 && !data.length)) incomplete();
    const links = pagination(link, url, repoId, page, data.length);
    if (links.last && last && links.last !== last) incomplete();
    last ??= links.last;
    if (last && (last < page || Boolean(links.next) !== page < last)) incomplete();
    for (const row of data) {
      const [id, time] = record(row, commits);
      if (records.has(id)) incomplete();
      records.set(id, time);
    }
    if (preview) return;
    if (last > MAX_PAGES) incomplete();
    if (!links.next) {
      // Exactly one full page can legitimately lack Link. Probe for overflow.
      if (page === 1 && data.length === PAGE_SIZE) {
        params.set("page", "2");
        const probe = await get(
          base + (commits ? "/commits?" : "/releases?") + params,
          context,
          true,
        );
        if (probe.data.length) incomplete();
      }
      return records;
    }
  }
  incomplete();
}

async function readActivity(
  definition,
  { signal, request = requestPublic, now, clock = () => now, expectedRepoId, beforeRequest } = {},
) {
  const source = normalizeActivitySource(definition?.source);
  const { op, at, durationMs } = definition.predicate ?? {};
  const commits = op === "no_commits";
  if (
    (!commits && (op !== "no_releases" || source.branch)) ||
    !positive(at) ||
    !positive(durationMs) ||
    durationMs > at ||
    !Number.isSafeInteger(now) ||
    now < 0
  )
    fail("WATCH_INVALID");
  const start = at - durationMs;
  if (commits && (start < 1000 || at >= Date.UTC(2100, 0, 1) - 1000)) incomplete();
  const context = {
    signal,
    request,
    beforeRequest,
    source,
    commits,
    start,
    at,
    clock,
    base: "https://api.github.com/repos/" + source.owner + "/" + source.repo,
  };
  const initial = await snapshot(context, expectedRepoId);
  const result = {
    repoId: initial.repoId,
    observedAt: now,
    ref: initial.ref,
    count: null,
    lastAt: null,
  };
  if (now < at) {
    if (!commits) await scan(context, initial, true);
    return result;
  }
  // Two matching public listings describe the current snapshot only. They
  // cannot attest to deleted releases or commits removed by a force push.
  const first = await scan(context, initial, false);
  const second = await scan(context, initial, false);
  if (first.size !== second.size) incomplete();
  result.count = 0;
  for (const [id, time] of first) {
    if (second.get(id) !== time) incomplete();
    if (time < start || time > at) continue;
    result.count++;
    result.lastAt = result.lastAt === null ? time : Math.max(result.lastAt, time);
  }
  const final = await snapshot(context, initial.repoId);
  if (final.ref !== initial.ref || final.branch !== initial.branch) incomplete();
  if (!commits && !result.count) {
    const latestAt = first.size ? Math.max(...first.values()) : null;
    if (latestAt > now) incomplete();
    result.releaseSummary = { count: first.size, latestAt };
  }
  return result;
}

module.exports = { normalizeActivitySource, activityUrl, readActivity };
