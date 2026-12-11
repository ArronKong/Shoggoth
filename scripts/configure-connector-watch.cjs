#!/usr/bin/env node
"use strict";

const { createInterface } = require("node:readline/promises");
const { Writable } = require("node:stream");
const { spawn } = require("node:child_process");
const {
  repoPattern,
  ensureGitHubHook,
  verifyEndpoint,
} = require("../app/agent-service/github-watch-registration");
const { requestService, readClientToken } = require("../app/agent-service/client");
const { resolveCanonicalServicePaths } = require("../app/agent-service/paths");
const {
  SERVICE_PROTOCOL_VERSION: version,
} = require("../app/agent-service/service-protocol-version");
const {
  webhookProviders,
  matchingWatchProviders,
} = require("../app/agent-service/connector-watch-providers");
const { watchSetupCommand } = require("../app/agent-service/condition-watch-protocol");

const usage = watchSetupCommand() + " [--list | --audit | --inspect | --remove]";
const {
  streamKinds: localProviders,
  socketKinds,
  directoryKinds,
} = require("../app/agent-service/connector-event-watch");

function githubApi(path, input) {
  return new Promise((resolve, reject) => {
    const args = [
      "api",
      "--hostname",
      "github.com",
      path,
      ...(input ? ["--method", "POST", "--input", "-"] : []),
    ];
    const child = spawn("gh", args, { stdio: ["pipe", "pipe", "pipe"], timeout: 15_000 });
    let output = "",
      overflow = false;
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part) => {
      output += part;
      if (output.length > 4_000_000) {
        overflow = true;
        child.kill();
      }
    });
    child.stderr.resume();
    child.stdin.on("error", () => {});
    child.on("error", () => reject(new Error("需要已授权 github.com 的 GitHub CLI (gh)")));
    child.on("close", (code) => {
      if (code || overflow)
        return reject(
          new Error("GitHub API 请求未成功。请检查 gh 登录账号和仓库 webhook 管理权限。"),
        );
      try {
        resolve(JSON.parse(output));
      } catch {
        reject(new Error("GitHub 响应无效"));
      }
    });
    child.stdin.end(input ? JSON.stringify(input) : undefined);
  });
}
async function main() {
  const flag = process.argv[2];
  if (
    process.argv.length > 3 ||
    (flag && !["--help", "--list", "--audit", "--inspect", "--remove"].includes(flag))
  )
    throw new Error(usage);
  if (flag === "--help") {
    console.log(usage);
    return;
  }
  if (flag === "--list") {
    for (const [id, spec] of Object.entries(webhookProviders)) console.log(id, spec.docs);
    console.log(localProviders.filter((p) => !webhookProviders[p]).join("\n"));
    return;
  }
  if (!process.stdin.isTTY) throw new Error("请在本机交互终端完成账号和权限设置。");
  const paths = resolveCanonicalServicePaths();
  const ipc = (method, params) =>
    requestService(paths, { token: readClientToken(paths), version, method, params });
  const configure = (params) => ipc("watch.connector.configure", params);
  let hidden = false;
  const rl = createInterface({
    input: process.stdin,
    terminal: true,
    historySize: 0,
    output: new Writable({
      write(chunk, encoding, done) {
        if (!hidden) process.stdout.write(chunk);
        done();
      },
    }),
  });
  const ask = async (label, mask = false) => {
    process.stdout.write(label + " ");
    hidden = mask;
    try {
      return (await rl.question("")).trim();
    } finally {
      hidden = false;
      if (mask) process.stdout.write("\n");
    }
  };
  const choose = async (rows, name) => {
    if (!rows.length) throw new Error("没有符合条件的已连接账号或助理");
    rows.forEach((row, i) => {
      console.log(i + 1 + ".", name(row));
    });
    const n = Number(await ask("请选择序号"));
    if (!Number.isInteger(n) || !rows[n - 1]) throw new Error("序号无效");
    return rows[n - 1];
  };
  try {
    const profiles = [];
    let cursor = null;
    do {
      const page = await ipc("profile.list", {
        backendId: "shoggoth",
        enabledOnly: true,
        cursor,
        limit: 20,
      });
      profiles.push(...page.profiles);
      cursor = page.nextCursor;
    } while (cursor);
    const profileId = (await choose(profiles, (r) => r.name)).id;
    if (flag === "--audit") {
      const servers = (await ipc("connector.mcp.list", {})).servers.filter(
        (s) => s.enabled && s.status === "ready" && !s.disabledProfileIds.includes(profileId),
      );
      for (const server of servers) {
        const direct = matchingWatchProviders(server);
        try {
          const r = await ipc("watch.connector.resources", { profileId, serverId: server.id });
          console.log(
            server.name,
            direct.join(", "),
            r.subscribable ? "resources/subscribe · " + r.resources.length : "未声明 MCP 资源订阅",
          );
        } catch {
          console.log(server.name, direct.join(", "), "本次未能确认 MCP 能力");
        }
      }
      return;
    }
    const alias = await ask("此助理在聊天中使用的事件账号别名（小写英文）");
    if (flag === "--remove") {
      await configure({ remove: { profileId, alias } });
      console.log("已撤销本机事件授权。");
      return;
    }
    if (flag === "--inspect") {
      const r = await configure({ inspect: { profileId, alias } });
      console.log("本机接收路径", r.path);
      if (r.verificationToken) console.log("在 Notion 设置页验证订阅时使用", r.verificationToken);
      return;
    }
    const provider = await ask("服务商 ID（--list 显示可选项）");
    if (!localProviders.includes(provider) && !Object.hasOwn(webhookProviders, provider))
      throw new Error("无法识别服务商");
    const grant = { profileId, alias, provider };
    if (provider === "lark-cli") grant.serverId = "shoggoth-lark-cli";
    else {
      const servers = (await ipc("connector.mcp.list", {})).servers.filter(
        (r) => r.enabled && r.status === "ready" && !r.disabledProfileIds.includes(profileId),
      );
      const choices = servers.filter(
        (r) => provider === "mcp-resource" || matchingWatchProviders(r).includes(provider),
      );
      grant.serverId = (await choose(choices, (r) => r.name + " · " + r.id)).id;
    }
    if (localProviders.includes(provider)) {
      if (directoryKinds.includes(provider)) {
        grant.resource = await ask("此连接器已授权的目录绝对路径");
        if (provider === "obsidian") grant.vault = await ask("该目录所属的 Obsidian 库名");
        await configure({ grant });
        console.log("已绑定目录，只接收文件名与变化类型。");
        return;
      }
      if (socketKinds.includes(provider)) {
        grant.resource = await ask(
          provider === "tessie" ? "授权的车辆 VIN" : "在此 Home Assistant 实例中守望的 entity_id",
        );
        grant.secret = await ask(
          provider === "tessie"
            ? "Tessie API access token"
            : "该实例的 Home Assistant long-lived access token",
          true,
        );
        await configure({ grant });
        console.log("已保存此资源的事件授权。");
        return;
      }
      const question = {
        "agently-mail": "该连接器已授权的完整邮箱地址",
        "mcp-resource": "服务器在 resources/list 中公布的完整 URI",
        "lark-cli": "限定飞书租户 tenant_key（回车使用所选飞书应用的已授权事件）",
      };
      if (provider === "mcp-resource") {
        const r = await ipc("watch.connector.resources", { profileId, serverId: grant.serverId });
        if (!r.subscribable || !r.resources.length) throw new Error("当前账号尚未列出可订阅的资源");
        console.log(r.resources.join("\n"));
      }
      const resource = await ask(question[provider]);
      if (resource) grant.resource = resource;
      await configure({ grant });
      console.log("已授权。在普通聊天中提出守望请求，Service 会核实当前账号可订阅的事件。");
      return;
    }
    const spec = webhookProviders[provider];
    console.log("官方订阅说明", spec.docs);
    const port = Number((await ask("本机回调端口（默认 18819）")) || 18819);
    const target = new URL(
      await ask("转发到此端口的公网 HTTPS 入口，例如 https://events.example.com"),
    );
    if (
      target.protocol !== "https:" ||
      target.pathname !== "/" ||
      target.username ||
      target.password ||
      target.search ||
      target.hash
    )
      throw new Error("需要 HTTPS 域名入口");
    let repo, mode;
    if (provider === "github") {
      repo = await ask("GitHub 仓库 owner/repo");
      if (!repoPattern.test(repo) || repo.split("/").some((s) => [".", ".."].includes(s)))
        throw new Error("仓库名无效");
      mode =
        (await ask("用当前 Shoggoth GitHub 账号为仓库注册 webhook 请按回车，或输入 gh / manual")) ||
        "connector";
      if (!["connector", "gh", "manual"].includes(mode)) throw new Error("注册方式无效");
      if (mode === "connector")
        grant.resource = (
          await ipc("watch.connector.github", { serverId: grant.serverId, profileId, repo })
        ).resource;
      else
        grant.resource =
          mode === "gh"
            ? String((await githubApi("repos/" + repo)).id)
            : await ask("GitHub 仓库的数字 ID");
      grant.events = [
        ...new Set(
          (
            (await ask("要接收的 GitHub 事件，默认 push,issues,pull_request")) ||
            "push,issues,pull_request"
          )
            .split(",")
            .map((x) => x.trim().toUpperCase()),
        ),
      ];
    } else if (["graph", "google"].includes(spec.auth)) {
      if (
        spec.auth === "google" &&
        (await ask(
          "使用 Gmail/Workspace 的 Pub/Sub 推送？输入 y；回车使用 Drive/Calendar channel",
        )) === "y"
      ) {
        grant.resource = await ask("完整 Pub/Sub subscription 资源名");
        grant.principal = await ask("推送服务账号 email");
        grant.audience = await ask("配置到 Pub/Sub authenticated push 的 HTTPS audience");
        if (
          (await ask(
            "订阅 Gmail 收件箱、按新邮件获取摘要并自动续订？输入 y；其他 Workspace 事件直接回车",
          )) === "y"
        ) {
          grant.gmail = {
            email: await ask("完整 Gmail 地址"),
            topic: await ask("已允许 Gmail 投递的完整 Pub/Sub topic 名"),
            clientId: await ask("Gmail OAuth client ID"),
            clientSecret: await ask("Gmail OAuth client secret", true),
            refreshToken: await ask("该邮箱已授权 gmail.readonly 的 refresh token", true),
          };
        }
      } else
        grant.resource = await ask(
          spec.auth === "graph"
            ? "Graph subscription ID，注册前先输入 pending，注册后再运行并填写 ID"
            : "注册 watch 时选择的 channel ID",
        );
      const expiry = await ask("上游订阅到期时间 ISO（长期订阅可留空）");
      if (expiry) grant.expiresAt = Date.parse(expiry);
    } else if (spec.auth === "higgsfield") {
      grant.resource = await ask("Higgsfield 任务 UUID，提交前先填 pending，获得 ID 后再运行一次");
      grant.secret = await ask("核实回调所用的 Higgsfield API key，格式为 ID:SECRET", true);
    } else if (spec.auth === "plaid") {
      grant.principal = await ask("Plaid production client_id");
      grant.resource = await ask("授权的具体 Plaid Item ID");
    } else if (spec.auth === "fal") {
      grant.resource = await ask("授权的 fal 用户 ID，提交任务时填写此回调");
    } else if (["evernote", "withings", "alert-url", "strava", "highlevel"].includes(spec.auth)) {
      grant.resource = await ask(
        "授权的资源 ID（Evernote/Withings 用户、FlightAware alert、Strava athlete 或 HighLevel location）",
      );
    } else {
      const matchField = await ask(
        "需限定账号或资源时填写载荷中的标识字段路径（单一资源订阅可留空）",
      );
      if (matchField) {
        grant.matchField = matchField;
        grant.resource = await ask("只接收该字段等于此值的事件");
      }
    }
    if (
      ![
        "asana",
        "notion",
        "challenge-url",
        "evernote",
        "withings",
        "alert-url",
        "highlevel",
        "fal",
        "canva",
        "higgsfield",
        "private-url",
      ].includes(spec.auth)
    ) {
      const secret = await ask(
        "官方签名密钥或接收凭据（回车沿用或生成。平台签发密钥时须填该实际密钥）",
        true,
      );
      if (secret) grant.secret = secret;
    }
    const saved = await configure({ port, grant });
    const url = new URL(saved.path, target).href;
    console.log("将该路径转发给 127.0.0.1:" + port, saved.path);
    await verifyEndpoint(url, saved.path.split("/").at(-1));
    if (mode === "connector" || mode === "gh") {
      const result =
        mode === "connector"
          ? await ipc("watch.connector.github", {
              serverId: grant.serverId,
              profileId,
              repo,
              alias,
              origin: target.origin,
            })
          : await ensureGitHubHook(
              githubApi,
              repo,
              url,
              grant.events.map((e) => e.toLowerCase()),
              saved.secret,
            );
      console.log("GitHub 已确认仓库 webhook", result.id, result.created ? "（新建）" : "（沿用）");
    } else {
      console.log("在服务商设置中登记回调", url);
      if (
        saved.secret &&
        !grant.secret &&
        !grant.principal &&
        [
          "github",
          "graph",
          "google",
          "bearer",
          "header",
          "passcode",
          "strava",
          "jira",
          "sha256-prefixed",
        ].includes(spec.auth)
      ) {
        console.log("在服务商设置中填写此订阅的接收凭据", saved.secret);
      }
      if (provider === "notion")
        console.log(
          "收到 Notion 验证请求后，请用 --inspect 在本机查看 verification token 并完成验证。",
        );
      console.log(
        "请用已登记的账号和资源完成官方订阅。已验证 HTTPS 转发，首次真实事件可在聊天守望历史查看。",
      );
    }
  } finally {
    rl.close();
  }
}
if (require.main === module)
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
module.exports = { ensureGitHubHook, verifyEndpoint };
