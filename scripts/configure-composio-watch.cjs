#!/usr/bin/env node
"use strict";

const { createInterface } = require("node:readline/promises");
const { Writable } = require("node:stream");
const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { createHmac, randomUUID } = require("node:crypto");
const { readClientToken, requestService } = require("../app/agent-service/client");
const { resolveCanonicalServicePaths } = require("../app/agent-service/paths");
const {
  SERVICE_PROTOCOL_VERSION: version,
} = require("../app/agent-service/service-protocol-version");
const {
  isComposioConnector,
  validateConfig,
  authHeaders,
} = require("../app/agent-service/composio-watch");
const { watchSetupCommand } = require("../app/agent-service/condition-watch-protocol");

const usage =
  watchSetupCommand(true) +
  " [--connect [--profile ID] [--toolkit gmail] [--account ID] | --project | --disable] [--replace]";
const endpoint = "https://backend.composio.dev/api/v3.1/";
const eventType = "composio.trigger.message";

async function verifyReceiver(url, webhookSecret, now = Date.now) {
  const id = randomUUID(),
    timestamp = String(Math.floor(now() / 1000));
  const body = JSON.stringify({ id, type: "shoggoth.watch.probe" });
  const signature = createHmac("sha256", webhookSecret)
    .update(id + "." + timestamp + "." + body)
    .digest("base64");
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
    body,
    headers: {
      "content-type": "application/json",
      "webhook-id": id,
      "webhook-timestamp": timestamp,
      "webhook-signature": "v1," + signature,
    },
  });
  await response.body?.cancel();
  const proof = createHmac("sha256", webhookSecret)
    .update("received:" + id)
    .digest("hex");
  if (response.status !== 204 || response.headers.get("x-shoggoth-watch-proof") !== proof)
    throw new Error("事件接收端点未返回签名确认");
}

async function setupWebhook(api, url) {
  const page = await api("webhook_subscriptions");
  if (!Array.isArray(page.items)) throw new Error("无法确认项目现有的 webhook");
  const subscription = page.items.length
    ? page.items[0]
    : await api("webhook_subscriptions", {
        webhook_url: url,
        version: "V3",
        enabled_events: [eventType],
      });
  if (
    subscription.webhook_url !== url ||
    subscription.version !== "V3" ||
    !subscription.enabled_events?.includes(eventType) ||
    !subscription.secret
  )
    throw new Error("此项目已使用其他地址、事件类型或载荷版本。请在 Composio 中核实当前订阅。");
  return subscription.secret;
}

function pick(rows, value) {
  const indices = [...new Set(value.split(",").map((part) => Number(part.trim()) - 1))];
  if (
    !indices.length ||
    indices.some((index) => !Number.isInteger(index) || index < 0 || index >= rows.length)
  )
    throw new Error("所选序号无效");
  return indices.map((index) => rows[index]);
}

async function allPages(read) {
  const items = [],
    visited = new Set();
  let cursor = null;
  do {
    if (visited.has(cursor)) throw new Error("分页游标无效");
    visited.add(cursor);
    const page = await read(cursor);
    items.push(...page.items);
    cursor = page.cursor;
  } while (cursor);
  return items;
}

function readConnectLogin(homeDir) {
  let fd;
  try {
    fd = fs.openSync(
      path.join(homeDir, ".composio", "user_data.json"),
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
    );
    const stat = fs.fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.uid !== process.getuid() ||
      stat.mode & 0o077 ||
      stat.size > 64 * 1024
    )
      throw new Error("本机 Composio 登录文件的权限异常。");
    const login = JSON.parse(fs.readFileSync(fd, "utf8"));
    if (login.base_url && login.base_url !== "https://backend.composio.dev")
      throw new Error("当前 Composio 登录指向其他环境。");
    return { userApiKey: login.api_key, orgId: login.org_id };
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

async function configureConnect({ login, options, owners, ipc, prompt }) {
  if (!login?.orgId) throw new Error("请用已连接邮箱的 Composio 账号完成官方 CLI 登录。");
  const userApiKey =
    login.userApiKey ?? (await prompt("输入本次 Composio 登录提供的用户密钥", true));
  if (!/^uak_[A-Za-z0-9_-]+$/u.test(userApiKey))
    throw new Error("需要当前 Composio 账号的用户登录授权。");
  const request = async (route, headers, body) => {
    const response = await fetch(endpoint + route, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: { ...headers, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Composio 个人项目请求失败，HTTP " + response.status);
    }
    return response.json();
  };
  const scope = await request(
    "org/consumer/project/resolve",
    { "x-user-api-key": userApiKey, "x-org-id": login.orgId },
    {},
  );
  if (scope.org_id !== login.orgId || !scope.project_nano_id || !scope.consumer_user_id)
    throw new Error("未能确认当前个人项目的账号归属。");
  const project = {
    mode: "connect",
    userApiKey,
    orgId: scope.org_id,
    projectId: scope.project_nano_id,
    userId: scope.consumer_user_id,
  };
  const toolkit = options.toolkit ?? "gmail";
  const available = await allPages(async (cursor) => {
    const params = new URLSearchParams({
      user_ids: project.userId,
      toolkit_slugs: toolkit,
      statuses: "ACTIVE",
      limit: "50",
    });
    if (cursor) params.set("cursor", cursor);
    const page = await request("connected_accounts?" + params, authHeaders(project));
    return {
      items: page.items.filter(
        (a) =>
          a.user_id === project.userId &&
          a.toolkit?.slug === toolkit &&
          a.status === "ACTIVE" &&
          (!options.account || a.id === options.account),
      ),
      cursor: page.next_cursor,
    };
  });
  if (!available.length) throw new Error("当前 Composio 个人项目没有匹配的已连接账号。");
  let selected = available[0];
  if (available.length > 1) {
    available.forEach((a, index) => {
      console.log(index + 1 + ". " + (a.alias ?? a.id) + " · " + a.id);
    });
    const picked = pick(available, await prompt("选择本次使用的一个账号"));
    if (picked.length !== 1) throw new Error("每次选择一个账号。");
    selected = picked[0];
  }
  project.accounts = owners.map((owner) => ({
    profileId: owner.id,
    alias: options.alias ?? toolkit,
    toolkit,
    userId: project.userId,
    connectedAccountId: selected.id,
  }));
  validateConfig(project);
  const result = await ipc("watch.composio.configure", { project, replace: !!options.replace });
  if (!result.receiving) throw new Error("未能确认本机事件通道在线。");
  console.log(
    "已接通 " +
      owners.map((o) => o.name).join("、") +
      " 的 " +
      toolkit +
      " 个人账号，本机实时通道已确认。",
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(usage);
    return;
  }
  const { values: options } = parseArgs({
    args,
    options: {
      connect: { type: "boolean" },
      project: { type: "boolean" },
      replace: { type: "boolean" },
      disable: { type: "boolean" },
      profile: { type: "string" },
      account: { type: "string" },
      alias: { type: "string" },
      toolkit: { type: "string" },
    },
  });
  if ((options.connect && options.project) || (options.disable && args.length !== 1))
    throw new Error(usage);
  const paths = resolveCanonicalServicePaths();
  const ipc = (method, params) =>
    requestService(
      paths,
      { token: readClientToken(paths), version, method, params },
      { timeoutMs: 35_000 },
    );
  if (options.disable) {
    await ipc("watch.composio.configure", { project: null });
    console.log("已关闭本机 Composio 事件接收。");
    return;
  }
  const login = options.project ? null : readConnectLogin(paths.homeDir);
  const personal = options.connect || !!login?.orgId;
  if (!personal && (options.profile || options.account || options.toolkit || options.alias))
    throw new Error(usage);
  if (!process.stdin.isTTY && (!personal || !options.profile))
    throw new Error("请在交互终端中运行，或为 --connect 指定 --profile。");
  let hidden = false;
  const output = new Writable({
    write(chunk, encoding, done) {
      if (!hidden) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 });
  const prompt = async (label, secret = false) => {
    if (!process.stdin.isTTY) throw new Error("需要选择账号或完成本机登录，请在交互终端中运行。");
    process.stdout.write(label + " ");
    hidden = secret;
    try {
      return (await rl.question("")).trim();
    } finally {
      hidden = false;
      if (secret) process.stdout.write("\n");
    }
  };
  try {
    const connectors = (await ipc("connector.mcp.list", {})).servers.filter(
      (server) => isComposioConnector(server) && server.enabled && server.status === "ready",
    );
    const availableProfiles = await allPages(async (cursor) => {
      const page = await ipc("profile.list", {
        backendId: "shoggoth",
        enabledOnly: true,
        cursor,
        limit: 20,
      });
      return { items: page.profiles, cursor: page.nextCursor };
    });
    const profiles = availableProfiles.filter((profile) =>
      connectors.some((server) => !server.disabledProfileIds.includes(profile.id)),
    );
    if (!profiles.length)
      throw new Error("请先在 Shoggoth 启用 Composio 连接器，并给一个原生助理访问权限。");
    if (!options.profile)
      profiles.forEach((item, i) => {
        console.log(i + 1 + ". " + item.name);
      });
    const owners = options.profile
      ? profiles.filter((p) => p.id === options.profile)
      : pick(profiles, await prompt("允许使用事件账号的助理序号（可用逗号分隔）"));
    if (!owners.length) throw new Error("该助理没有现有 Composio 连接权限。");
    if (personal) {
      await configureConnect({ login, options, owners, ipc, prompt });
      return;
    }
    const apiKey = await prompt("Composio 项目 API key", true);
    const api = async (path, body) => {
      const response = await fetch(endpoint + path, {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) throw new Error("Composio 请求失败，HTTP " + response.status);
      return response.json();
    };
    const userId = await prompt("此项目中连接账号的 Composio user ID");
    const available = await allPages(async (cursor) => {
      const params = new URLSearchParams({ user_ids: userId, statuses: "ACTIVE", limit: "50" });
      if (cursor) params.set("cursor", cursor);
      const page = await api("connected_accounts?" + params);
      return {
        items: page.items.filter((item) => item.user_id === userId && item.status === "ACTIVE"),
        cursor: page.next_cursor,
      };
    });
    if (!available.length) throw new Error("此用户在该项目下还没有已连接的个人账号。");
    available.forEach((item, i) => {
      console.log(i + 1 + ". " + item.toolkit.slug + " · " + item.id);
    });
    const accounts = [];
    for (const item of pick(available, await prompt("授权账号序号（可用逗号分隔）"))) {
      const alias = await prompt(
        "为 " + item.id + " 输入聊天中使用的账号名，回车使用 " + item.toolkit.slug,
      );
      for (const owner of owners)
        accounts.push({
          profileId: owner.id,
          alias: alias || item.toolkit.slug,
          toolkit: item.toolkit.slug,
          userId,
          connectedAccountId: item.id,
        });
    }
    const port = Number((await prompt("本机事件接收端口，回车使用 18818")) || 18818);
    // Validate all local grants before registering anything in the remote project.
    validateConfig({ accounts, port, apiKey, webhookSecret: "pending-webhook-secret" });
    const url = await prompt(
      "项目接收事件的公网 HTTPS 地址（可创建订阅），本地 CLI 转发模式直接回车",
    );
    let webhookSecret;
    if (url) {
      const target = new URL(url);
      if (
        target.protocol !== "https:" ||
        target.username ||
        target.password ||
        target.search ||
        target.hash ||
        target.pathname !== "/webhooks/composio"
      )
        throw new Error("需要以 /webhooks/composio 结尾的 HTTPS 地址");
      webhookSecret = await setupWebhook(api, target.href);
    } else {
      webhookSecret = await prompt("本地 Composio 转发器使用的签名密钥", true);
    }
    const project = validateConfig({ accounts, port, apiKey, webhookSecret });
    await ipc("watch.composio.configure", { project, replace: !!options.replace });
    const localUrl = "http://127.0.0.1:" + port + "/webhooks/composio";
    console.log("已配置本机事件接收端点 " + localUrl);
    try {
      await verifyReceiver(url || localUrl, webhookSecret);
    } catch {
      throw new Error("设置已保存，接收链路尚未验证。请核对转发地址和端口后重试。");
    }
    console.log(
      url
        ? "公网地址到当前 Shoggoth Service 的签名探测已通过。"
        : "本机签名探测已通过。接收期间请保持同一项目的官方转发器运行。",
    );
  } finally {
    rl.close();
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
module.exports = { setupWebhook, verifyReceiver };
