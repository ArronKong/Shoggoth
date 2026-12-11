"use strict";

const { randomBytes, createHmac } = require("node:crypto");
const { fail, fields, accountAlias } = require("./condition-watch-protocol");
const { matchesConnector } = require("./connector-watch-providers");
const repoPattern = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u;
async function ensureGitHubHook(api, repo, url, events, secret) {
  if (!repoPattern.test(repo) || repo.split("/").some((s) => [".", ".."].includes(s)))
    throw new Error("仓库名无效");
  const base = "repos/" + repo + "/hooks";
  for (let page = 1; page <= 100; page++) {
    const rows = await api(base + "?per_page=100&page=" + page);
    if (!Array.isArray(rows)) throw new Error("无法核对该仓库已有的 webhook");
    const prior = rows.find((row) => row.config?.url === url);
    if (prior) {
      if (
        !prior.active ||
        prior.config.content_type !== "json" ||
        !events.every((e) => prior.events.includes(e) || prior.events.includes("*"))
      ) {
        throw new Error("该地址已用于不同的事件或配置，请在仓库 Settings → Webhooks 核对。");
      }
      return { id: prior.id, created: false };
    }
    if (rows.length < 100) {
      const hook = await api(base, {
        name: "web",
        active: true,
        events,
        config: { url, content_type: "json", insecure_ssl: "0", secret },
      });
      if (hook.config?.url !== url || !hook.active || !Number.isSafeInteger(hook.id))
        throw new Error("GitHub 尚未确认新建订阅");
      return { id: hook.id, created: true };
    }
  }
  throw new Error("未能遍历当前仓库的 webhook");
}
async function verifyEndpoint(url, key, fetchImpl = fetch) {
  const nonce = randomBytes(16).toString("hex");
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "x-shoggoth-probe": nonce },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  await response.body?.cancel();
  if (
    response.status !== 204 ||
    response.headers.get("x-shoggoth-watch-proof") !==
      createHmac("sha256", key).update(nonce).digest("hex")
  )
    throw new Error("转发地址尚未连到当前 Service，本机授权已保存。");
}

async function registerGitHubWatch(params, { store, oauth, receiver, fetchImpl = fetch }) {
  if (
    !fields(params, ["profileId", "serverId", "repo"], ["alias", "origin"]) ||
    !repoPattern.test(params.repo) ||
    params.repo.split("/").some((x) => x === "." || x === "..") ||
    typeof params.profileId !== "string" ||
    typeof params.serverId !== "string" ||
    (params.origin !== undefined) !== (params.alias !== undefined) ||
    (params.alias !== undefined && !accountAlias(params.alias))
  )
    fail();
  const { serverId, profileId, repo } = params;
  const allowed = () =>
    matchesConnector("github", store.get(serverId)) && store.isAvailable(serverId, profileId);
  if (!allowed()) fail("WATCH_CONNECTOR_SETUP");
  const headers = await oauth.authorization(serverId);
  let row;
  const api = async (path, input) => {
    if (!allowed() || (row && !receiver.config.routes.includes(row))) fail("WATCH_CONNECTOR_SETUP");
    const res = await fetchImpl("https://api.github.com/" + path, {
      method: input ? "POST" : "GET",
      redirect: "error",
      headers: {
        ...headers,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "user-agent": "shoggoth-condition-watch",
      },
      ...(input ? { body: JSON.stringify(input) } : {}),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      fail(
        [401, 403, 404].includes(res.status)
          ? "WATCH_GITHUB_PERMISSION"
          : "WATCH_SOURCE_UNAVAILABLE",
      );
    }
    return res.json();
  };
  const metadata = await api("repos/" + repo);
  if (
    !Number.isSafeInteger(metadata.id) ||
    metadata.full_name?.toLowerCase() !== repo.toLowerCase()
  )
    fail("WATCH_CONNECTOR_EVENT");
  const resource = String(metadata.id);
  if (!params.origin) return { resource };
  const origin = new URL(params.origin);
  if (
    origin.protocol !== "https:" ||
    origin.username ||
    origin.password ||
    origin.search ||
    origin.hash ||
    origin.pathname !== "/"
  )
    fail();
  row = receiver.config.routes.find(
    (r) =>
      r.profileId === profileId &&
      r.alias === params.alias &&
      r.provider === "github" &&
      r.serverId === serverId &&
      r.resource === resource &&
      receiver.authority(r) === r.authority,
  );
  if (!row) fail("WATCH_CONNECTOR_SETUP");
  const url = new URL("/webhooks/connector/" + row.key, origin).href;
  await verifyEndpoint(url, row.key, fetchImpl);
  return ensureGitHubHook(
    api,
    repo,
    url,
    row.events.map((e) => e.toLowerCase()),
    row.secret,
  );
}
module.exports = { repoPattern, ensureGitHubHook, verifyEndpoint, registerGitHubWatch };
