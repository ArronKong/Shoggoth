#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { defaultAgentProfile } = require("../app/agent-service/product-store");
const { BUILTIN_CLI_AGENT_PROFILES } = require("../app/agent-service/builtin-cli-profiles");
const { isRuntimeAvailable } = require("../app/runtime-availability");
const {
  createDefaultDocuments,
  DEFAULT_TEMPLATE_VERSION,
} = require("../app/agent-service/agent-definition-defaults");
const { DEFAULT_TOOL_REGISTRY } = require("../app/agent-service/mcp-product-tool-controller");

const { defaultsFor } = require("../app/agent-service/shoggoth-memory/document-templates.cjs");
const { HEARTBEAT } = require("../app/agent-service/data/agent-document-templates.json");
const locale = process.argv.includes("--locale=zh-CN") ? "zh-CN" : "en";
const memory = defaultsFor(locale);
const root = path.resolve(__dirname, "../docs/native-agent-defaults-v2");
const profiles = [defaultAgentProfile(0), ...BUILTIN_CLI_AGENT_PROFILES].filter((profile) =>
  isRuntimeAvailable(profile.runtime),
);
const previewDirectory = (profile) => (profile.isDefault ? "shoggoth" : profile.runtime);
for (const profile of profiles) {
  const documents = {
    ...createDefaultDocuments(profile.name, locale),
    USER: memory["USER.md"],
    MEMORY: memory["MEMORY.md"],
    HEARTBEAT: HEARTBEAT[locale].join("\n"),
    TOOLS: DEFAULT_TOOL_REGISTRY.toolsMarkdown(),
  };
  const directory = path.join(root, previewDirectory(profile));
  fs.mkdirSync(directory, { recursive: true });
  for (const [kind, content] of Object.entries(documents)) {
    fs.writeFileSync(path.join(directory, `${kind}.md`), content);
    // Keep the original Shoggoth example links working.
    if (profile.isDefault) fs.writeFileSync(path.join(root, `${kind}.md`), content);
  }
}
const kinds = ["IDENTITY", "SOUL", "USER", "AGENTS", "TOOLS", "MEMORY", "HEARTBEAT"];
const readme = [
  `# 原生 Agent 默认设定 v${DEFAULT_TEMPLATE_VERSION}`,
  "",
  `本次预览有 ${profiles.length} 组默认正文，配置文件语言为 ${locale}。App 打包携带模板，Service 为每个 Profile 在自己的数据目录生成文件。`,
  "",
  "| 默认名称 | 后端 | 运行时 | 七份文件 |",
  "|---|---|---|---|",
  ...profiles.map(
    (profile) =>
      `| ${profile.name} | \`${profile.backendId}\` | \`${profile.runtime}\` | ${kinds.map((kind) => `[${kind}](${previewDirectory(profile)}/${kind}.md)`).join(" · ")} |`,
  ),
  "",
  "Shoggoth 与 Codex 共用 Codex 运行时，但 Profile、名称、设定和记忆分别保存。Claude Code 当前在发布配置中停用。",
  "",
  "- IDENTITY 使用该 Profile 的正式名称；新增自定义 Agent 使用用户指定名称，不按后端或模型强行改名。应用名 Shoggoth、工具命名空间、CLI 品牌都不替代 Agent 名字。",
  "- SOUL 和 AGENTS 共用中性的初始原则，各 Profile 后续独立修改；不根据品牌杜撰个性或权限。",
  "- SOUL、USER 和 HEARTBEAT 在创建或首次升级时选用中文或英文。切换界面语言不会更改已保存的文件，后续新建 Agent 使用当时的语言。",
  "- USER 和 MEMORY 提供填写说明。空白字段不算用户资料。开启统一用户认知时，USER 沿用共享资料。",
  "- HEARTBEAT 默认只有标题和注释，没有检查任务。首次升级至模板 v8 时统一替换已有的 HEARTBEAT.md，包括自定义规则。每日灵感回顾独立运行。",
  "- TOOLS 来自同一产品工具注册表；可调用性受实际后端、连接和权限约束。原生 CLI 工具以本轮暴露的能力为准。Codex 专用提示只注入 Codex 运行时。",
  "- 当前后端和运行时由运行上下文提供，实际模型通过 runtime_context_get 查询，不在长期文件中写死。",
  "",
  "OpenClaw/Hermes 通过外部 MCP 连接时保留自己的身份和记忆机制；外部入口不暴露或允许调用原生 Agent 的设定、记忆和 Computer Use 工具。",
  "",
  "除上述心跳文件外，升级会逐份检查旧版出厂原文，保留用户自定义、显式指定、导入和恢复的设定。完成后按模板版本记录，后续 App 更新不会重复替换。根目录保留 Shoggoth 示例。",
  "",
  "在仓库根目录运行 `node scripts/shoggoth-default-templates-preview.cjs` 生成英文示例。加上 `--locale=zh-CN` 可在同一目录生成中文示例。预览不连接已安装 App，不读取真实用户记忆。",
  "",
  "模板职责划分参考 [OpenClaw 官方模板](https://docs.openclaw.ai/reference/templates/AGENTS) 与 [Hermes 官方记忆机制](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory)，正文按 Shoggoth 已实现的能力编写。",
  "",
].join("\n");
fs.writeFileSync(path.join(root, "README.md"), readme);
console.log(`Generated ${profiles.length} native Agent previews in ${root}`);
