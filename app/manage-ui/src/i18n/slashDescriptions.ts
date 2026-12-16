// UI copy for upstream command metadata. Key by meaning, not command name:
// e.g. Codex /stop stops terminals, while Shoggoth /stop cancels the chat turn.
// Keep the English registry text as the key and never mutate the runtime catalog.
// Some SDK commands ship an entire skill trigger prompt as help. Match its
// distinctive opening, not its name, and show translated menu copy. Keep the
// full description available in the tooltip and in English mode.
const CODEX_SKILL_DESCRIPTION = "OpenAI Codex CLI wrapper — three modes.";

export function slashDescriptionDisplayText(source: string): string {
  return source === CODEX_SKILL_DESCRIPTION ? "OpenAI Codex wrapper — three modes." : source;
}

const skillSynopses: Record<string, string> = {
  "Use this skill whenever you are about to create ANY chart, graph, plot, dashboard, or data visualization, in ANY output medium":
    "创建图表、仪表盘或数据可视化；统一配色、标记和交互规则，兼顾可读性、无障碍以及明暗主题。",
  "Use this skill to configure the Claude Code harness via settings.json.":
    "通过 settings.json 配置 Claude Code 的权限、环境变量和钩子；自动行为由运行时钩子执行。主题、模型等简单设置可使用 /config。",
  "Verify that a code change actually does what it's supposed to by exercising it end-to-end and observing behavior":
    "启动应用并实际操作受影响的流程，端到端验证改动效果；必要时建立项目验证技能，不只依赖测试或类型检查。",
  "Review the current diff, or a PR number/branch/path target, for correctness bugs and reuse/simplification/efficiency cleanups":
    "按指定深度审查当前差异或指定 PR、分支、路径中的缺陷及质量问题；--comment 发布 PR 行内评论，--fix 将修复应用到工作区。",
  "Health-check the user's Claude Code setup and fix issues:":
    "检查并修复 Claude Code 安装、配置、扩展和上下文问题；可能调整自动模式及只读命令允许列表，以减少权限提示。",
  "Reference for the Claude API / Anthropic SDK — model ids, pricing, params, streaming, tool use, MCP, agents, caching, token counting, model migration.":
    "查看 Claude API／Anthropic SDK 参考，包括模型、价格、参数、流式响应、工具、MCP、Agent、缓存、Token 统计和模型迁移。",
  // Published extension/skill descriptions can appear under any backend.
  "Fast headless browser for QA testing and site dogfooding.":
    "使用无头浏览器测试网站：页面导航、表单与交互、响应式布局、截图对比，以及问题复现与取证。",
  "Auto-review pipeline — reads the full CEO, design, and eng review skills":
    "自动执行产品、设计和工程计划审查，综合检查方案并给出改进意见。",
  "Performance regression detection using the browse daemon.":
    "检测性能回退，建立基线并对比页面性能变化。",
  "Post-deploy canary monitoring.": "部署后持续检查线上错误、性能和可用性，发现异常时提醒。",
  "Safety guardrails for destructive commands.":
    "对删除、数据库清理、强制推送等破坏性操作发出警告；每次警告均可由用户决定是否继续。",
  [CODEX_SKILL_DESCRIPTION]:
    "使用 Codex 进行独立代码审查、对抗性检查或保留上下文的咨询，获取第二意见。",
  "Launch real Chrome controlled by gstack with the Side Panel extension auto-loaded.":
    "启动由 gstack 控制的 Chrome 并加载侧栏扩展，实时查看浏览器操作。",
  "Chief Security Officer mode. Infrastructure-first security audit:":
    "执行以基础设施为先的安全审计：密钥、依赖供应链、CI/CD、AI 安全、威胁建模和主动验证。",
  "Design consultation: understands your product, researches the landscape, proposes a complete design system":
    "理解产品并调研同类方案，制定视觉、字体、配色、布局和动效设计系统，生成预览及 DESIGN.md。",
  "Designer's eye QA: finds visual inconsistency, spacing issues, hierarchy problems,":
    "检查并修复视觉一致性、间距、层级和交互问题，通过修改前后的截图验证效果。",
  "Post-ship documentation update.":
    "交付后核对代码改动并更新项目文档、更新日志和待办，按需调整版本号。",
  "When you need a browser, read this Skill by default.":
    "使用 Ego 浏览器操作网页、填写表单、截图、提取信息及验证网站交互。",
  "ego-browser (ego-lite) is a Chromium-based browser designed from the ground up":
    "使用 Ego 浏览器操作网页并进行浏览器自动化。",
  "Helps users discover and install agent skills when they ask questions like":
    "查找并安装适合当前需求的 Agent 技能，扩展可用能力。",
  "Create technical architecture, data-flow, process, sequence, or concept diagrams as SVG plus PNG.":
    "绘制技术架构、数据流、流程、时序或概念图，输出 SVG 和 PNG。",
  "Restrict file edits to a specific directory for the session.":
    "将当前会话的文件修改限制在指定目录内，防止改动无关代码。",
  "Build or redesign working frontend components, pages, and applications with a deliberate visual system.":
    "构建或重新设计可运行的前端组件、页面与应用，并建立一致的视觉系统。",
  "Full safety mode: destructive command warnings + directory-scoped edits.":
    "启用完整安全模式：警告破坏性操作，并将文件修改限制在指定目录。",
  "Systematic debugging with root cause investigation.":
    "通过调查、分析、假设验证和实施来系统排查问题；先确定根因，再修复。",
  "Land and deploy workflow.": "合并 PR、等待 CI 与部署完成，并验证线上健康状态。",
  "YC Office Hours — two modes.":
    "通过创业需求验证或设计思维讨论产品想法、缩小范围，并保存设计文档。",
  "CEO/founder-mode plan review.":
    "从创始人视角审查方案，验证前提、产品价值与范围，提出战略改进建议。",
  "Designer's eye plan review — interactive, like CEO and Eng review.":
    "交互式审查设计计划，对各维度评分并提出和落实改进建议。",
  "Eng manager-mode plan review.": "审查架构、数据流、边界情况、测试覆盖和性能，明确工程实施方案。",
  "Systematically QA test a web application and fix bugs found.":
    "系统测试 Web 应用并逐项修复问题，重新验证后提供质量评分、证据和交付就绪结论。",
  "Report-only QA testing.": "仅测试并报告 Web 应用问题，提供评分、截图和复现步骤，不修改代码。",
  "Weekly engineering retrospective.":
    "分析提交历史、工作模式和代码质量，生成工程周复盘并跟踪趋势。",
  "Pre-landing PR review.":
    "在合并前审查 PR 差异，检查 SQL 安全、AI 信任边界、条件副作用等结构性问题。",
  "Import cookies from your real Chromium browser into the headless browse session.":
    "通过选择界面将指定网站的 Chromium 登录 Cookie 导入无头浏览器，用于已登录页面测试。",
  "Configure deployment settings for /land-and-deploy.":
    "识别部署平台、线上地址和健康检查，将 /land-and-deploy 所需配置写入项目指令。",
  "Ship workflow: detect + merge base branch, run tests, review diff, bump VERSION, update CHANGELOG, commit, push, create PR.":
    "执行交付流程：同步基础分支、测试、审查、更新版本和日志、提交、推送并创建 PR。",
  "Clear the freeze boundary set by /freeze, allowing edits to all directories again.":
    "解除 /freeze 设置的目录限制，恢复对所有目录的修改权限。",
  "Upgrade gstack to the latest version.": "识别 gstack 安装方式，升级到最新版并展示更新内容。",
  "Turn an object or character reference image into a quality-gated, animation-ready procedural Three.js model built in code.":
    "根据物体或角色参考图，用代码生成经过质量检查、可用于动画的 Three.js 模型。",
  "Create or revise agent skills, evaluate their outputs, or test and refine trigger descriptions.":
    "创建或修改 Agent 技能，评估输出，并测试和优化触发描述。",
  "Control Tabbit Browser in a task-isolated Playwright workspace; never switch browser backends.":
    "在任务隔离的 Playwright 工作区中操作 Tabbit 浏览器，保持浏览器后端不变。",
  "Query Ondo tokenized US stock data on Binance Web3.":
    "查询 Binance Web3 上的 Ondo 代币化美股，包括资产信息、交易状态、链上行情和公司行动。",
  "Crypto market rankings and leaderboards.":
    "查询加密资产热度、搜索、资金流入、Meme 代币和交易者盈亏等排行榜。",
  "Query Binance fiat payment capabilities — supported countries, currencies, payment methods, limits, and crypto prices":
    "查询 Binance 支持的法币国家、币种、支付方式、限额和加密资产价格；订单与支付历史需要认证。",
  "CLI tool to create and trade meme tokens on four.meme (BSC only).":
    "使用 CLI 在 four.meme 创建或交易 Meme 代币（仅 BSC），查询报价、事件及税费信息。",
  "Meme token fast-trading assistant with two core capabilities:":
    "查看发行平台上的实时 Meme 代币和市场热点，并按资金净流入筛选关联代币。",
  "Binance Onchain Pay enables users to buy cryptocurrency with fiat":
    "通过 Binance Onchain Pay 用法币购买加密资产，或将 Binance 账号中的加密资产直接发送到外部链上钱包。",
  "Binance P2P trading assistant for natural-language queries about P2P/C2C market ads":
    "查询和比较 Binance P2P/C2C 广告、价格与支付方式；查询个人订单历史需要 API 密钥。",
  "Query any on-chain wallet address token balances and positions.":
    "查询指定链上钱包的代币余额和持仓，包括币种、价格、24 小时涨跌幅及数量。",
  "Query token security audit to detect scams, honeypots, and malicious contracts before trading.":
    "交易前检查代币安全，识别骗局、蜜罐和恶意合约，以及合约与交易风险。",
  "Query token details by keyword, contract address, or chain.":
    "按关键词、合约地址或链查询代币详情、社交链接、实时行情、流动性与 K 线。",
  "Post content to Binance Square (Binance social platform for sharing trading insights).":
    "向 Binance Square 发布纯文字内容。",
  "Subscribe and retrieve on-chain Smart Money signals.":
    "订阅和查看链上聪明钱地址的交易信号，包括买卖、触发价格、当前价格、最大涨幅和退出率。",
};

const zhCN: Record<string, string> = {
  ...skillSynopses,
  // Shared Shoggoth / OpenClaw controls.
  "Stop the current run.": "停止当前运行。",
  "Reset the current session.": "重置当前会话。",
  "Start a new session; native Agents can set a workspace.":
    "开始新会话；原生 Agent 可指定工作目录。",
  "Compact the session context.": "压缩当前会话的上下文。",
  "Clear chat history": "清空聊天记录",
  "Show or set the model.": "查看或设置模型。",
  "List available models.": "列出可用模型。",
  "Set thinking level.": "设置思考深度。",
  "Toggle verbose mode.": "切换详细输出模式。",
  "Toggle fast mode.": "切换快速模式。",
  "Toggle plugin trace lines.": "切换插件跟踪信息的显示。",
  "Toggle reasoning visibility.": "切换推理过程的显示。",
  "Toggle elevated mode.": "切换提权模式。",
  "Set exec defaults (host security ask node).":
    "设置命令执行的默认主机、安全策略、审批方式和节点。",
  "Show current session status.": "查看当前会话状态。",
  "Show token usage for this session.": "查看当前会话的 Token 用量。",
  "Show available commands.": "查看可用命令。",
  "List all slash commands.": "列出所有斜杠命令。",
  "List thread-bound agents for this session.": "列出当前会话中绑定的 Agent。",
  "List subagent runs for this session.": "列出当前会话的子 Agent 运行记录。",
  "Kill a running subagent (or all).": "终止指定子 Agent 或所有运行中的子 Agent。",
  "Inject a message into the active run.": "向当前运行注入一条消息。",
  "Abort and restart with a new message.": "中止当前运行，并使用新消息重新开始。",
  // Native CLI reference catalogs (including the built-in Agent's bound runtime).
  "Choose model and reasoning effort": "选择模型和推理强度",
  "Manage IDE connections": "管理 IDE 连接",
  "Choose tool approval and sandbox permissions": "选择工具审批方式和沙箱权限",
  "Configure keyboard bindings": "配置键盘快捷键",
  "Toggle Vim input": "切换 Vim 输入模式",
  "Set up the default sandbox": "设置默认沙箱",
  "Configure experimental features": "配置实验性功能",
  "Approve a pending request": "批准待处理的请求",
  "Manage saved memories": "管理已保存的记忆",
  "Browse skills": "浏览技能",
  "Import agent configuration": "导入 Agent 配置",
  "Manage hooks": "管理钩子",
  "Review code changes": "审查代码改动",
  "Review the current code changes": "审查当前代码改动",
  "List or invoke available skills": "列出或调用可用技能",
  "Rename this conversation": "重命名当前会话",
  "Start an empty conversation": "开始空白会话",
  "Archive this conversation": "归档当前会话",
  "Delete this conversation": "删除当前会话",
  "Choose a saved conversation": "选择已保存的会话",
  "Branch this conversation": "为当前会话创建分支",
  "Continue in the desktop app": "在桌面 App 中继续",
  "Create project instructions": "创建项目指令",
  "Compact conversation context": "压缩会话上下文",
  "Compact conversation history": "压缩会话历史",
  "Switch planning mode": "切换规划模式",
  "Manage an autonomous goal": "管理自主执行目标",
  "Manage agents": "管理 Agent",
  "Start a side agent": "启动旁路 Agent",
  "Ask a side question": "提出一个旁支问题",
  "Copy the latest response": "复制最近一条回复",
  "Export this conversation": "导出当前会话",
  "Inspect raw conversation data": "查看会话原始数据",
  "Inspect working-tree changes": "查看工作区改动",
  "Attach a file reference": "附加文件引用",
  "Inspect account and session state": "查看账号与会话状态",
  "Change this conversation’s working directory": "更改当前会话的工作目录",
  "Show the working directory": "显示工作目录",
  "Inspect account usage limits": "查看账号用量限制",
  "Inspect effective configuration": "查看实际生效的配置",
  "Configure terminal titles": "配置终端标题",
  "Configure the terminal status line": "配置终端状态栏",
  "Choose terminal colors": "选择终端配色",
  "Configure the terminal pet": "配置终端宠物",
  "Inspect MCP connections": "查看 MCP 连接",
  "Browse connected apps": "浏览已连接的 App",
  "Manage plugins": "管理插件",
  "Sign out of Codex": "退出 Codex 登录",
  "Leave the terminal session": "退出终端会话",
  "Report an issue": "报告问题",
  "Inspect background terminals": "查看后台终端",
  "Stop background terminals": "停止后台终端",
  "Clear the terminal and start a conversation": "清空终端并开始新会话",
  "Choose response style": "选择回复风格",
  "Inspect subagents": "查看子 Agent",
  "Workspace access": "管理工作目录访问权限",
  "Advisor model": "设置顾问模型",
  "Agent definitions": "管理 Agent 定义",
  "Artifact browser": "浏览生成的产物",
  "Auto-mode setup": "设置自动模式",
  "Compaction threshold": "设置上下文压缩阈值",
  "PR maintenance": "维护拉取请求",
  "Background session": "启动后台会话",
  "Parallel edits": "并行修改",
  "Conversation branch": "创建会话分支",
  "Side question": "提出旁支问题",
  "Issue report": "报告问题",
  "Session directory": "设置会话目录",
  "Chrome integration": "管理 Chrome 集成",
  "API reference": "查看 API 参考",
  "New conversation": "开始新会话",
  "Code review": "审查代码",
  "Prompt color": "设置输入提示颜色",
  "Context compaction": "压缩上下文",
  "CLI settings": "配置 CLI 设置",
  "Context breakdown": "查看上下文构成",
  "Response clipboard": "将回复复制到剪贴板",
  "Chart design": "设计图表",
  "Runtime diagnosis": "诊断运行时问题",
  "Research workflow": "启动研究工作流",
  "Design canvas": "打开设计画布",
  "Design authentication": "登录设计服务",
  "Design-system sync": "同步设计系统",
  "Desktop handoff": "转到桌面 App 继续",
  "Working-tree diff": "查看工作区差异",
  "Setup diagnosis": "诊断安装与配置",
  "Reasoning effort": "设置推理强度",
  "Exit CLI": "退出 CLI",
  "Conversation export": "导出会话",
  "Fast mode": "切换快速模式",
  "Product feedback": "提交产品反馈",
  "Permission tuning": "调整权限提示策略",
  "Focus view": "切换专注视图",
  "Background copy": "在后台创建会话副本",
  "Autonomous goal": "设置自主执行目标",
  "Command reference": "查看命令参考",
  "Hook configuration": "配置钩子",
  "IDE connections": "管理 IDE 连接",
  "Configuration import": "导入配置",
  "Project instructions": "生成项目指令",
  "Session analysis": "分析会话",
  "GitHub integration": "配置 GitHub 集成",
  "Slack integration": "配置 Slack 集成",
  "Keyboard bindings": "配置键盘快捷键",
  "Reachable agents": "查看可连接的 Agent",
  "Account sign-in": "登录账号",
  "Account sign-out": "退出账号登录",
  "Recurring prompt": "设置定期执行的提示词",
  "MCP connections": "管理 MCP 连接",
  "Saved instructions": "管理已保存的指令",
  "Mobile apps": "查看移动 App",
  "Model selection": "选择模型",
  "Guest passes": "管理访客通行证",
  "Tool-access rules": "设置工具访问规则",
  "Planning mode": "切换规划模式",
  "Plugin management": "管理插件",
  "Feature lessons": "学习功能使用方法",
  "Privacy settings": "管理隐私设置",
  "Claude radio": "打开 Claude 电台",
  "Session recap": "回顾会话",
  "Version history": "查看版本历史",
  "Plugin reload": "重新加载插件",
  "Skill reload": "重新加载技能",
  "Remote access": "管理远程访问",
  "Cloud environment": "配置云端环境",
  "Conversation name": "设置会话名称",
  "Saved conversations": "浏览已保存的会话",
  "Conversation checkpoints": "查看或恢复会话检查点",
  "Application verification": "验证应用",
  "Verification setup": "配置验证流程",
  "Execution sandbox": "配置执行沙箱",
  "Cloud routines": "管理云端定时任务",
  "Scrolling speed": "设置滚动速度",
  "Security review": "进行安全审查",
  "Code cleanup": "精简和整理代码",
  "Skill analysis": "分析技能",
  "Skill browser": "浏览技能",
  "Account status": "查看账号状态",
  "Status-line settings": "配置状态栏",
  "Claude stickers": "查看 Claude 贴纸",
  "Stop background session": "停止后台会话",
  "Forked subagent": "创建分支子 Agent",
  "Background work": "查看后台任务",
  "Team guide": "打开团队使用指南",
  "Web-session handoff": "接续网页端会话",
  "Terminal setup": "设置终端",
  "Terminal theme": "设置终端主题",
  "Terminal renderer": "选择终端渲染模式",
  "Cloud review": "启动云端审查",
  "Plan upgrade": "升级订阅套餐",
  "Account usage": "查看账号用量",
  "Usage credits": "管理用量额度",
  "Change verification": "验证改动",
  "Voice dictation": "设置语音输入",
  "Web integration": "配置网页端集成",
  "Workflow reference": "查看工作流参考",
  "Workflow progress": "查看工作流进度",
  "Start an empty session": "开始空白会话",
  "Choose a saved session": "选择已保存的会话",
  "Inspect live sessions": "查看运行中的会话",
  "Compact context": "压缩上下文",
  "Inspect context usage": "查看上下文用量",
  "Inspect session state": "查看会话状态",
  "Branch the conversation": "创建会话分支",
  "Restore an earlier turn": "恢复到此前的轮次",
  "Copy a response": "复制回复",
  "Export the conversation": "导出会话",
  "Leave the CLI": "退出 CLI",
  "Return to the welcome screen": "返回欢迎页面",
  "Delete this session": "删除当前会话",
  "Change the session title": "更改会话标题",
  "Select a model": "选择模型",
  "Choose reasoning effort": "选择推理强度",
  "Toggle approval bypass": "切换跳过审批模式",
  "Toggle automatic approval": "切换自动审批",
  "Toggle multiline input": "切换多行输入",
  "Search previous prompts": "搜索历史提示词",
  "Toggle dense layout": "切换紧凑布局",
  "Toggle Vim navigation": "切换 Vim 导航模式",
  "Edit the prompt externally": "使用外部编辑器编辑提示词",
  "Use scrollback rendering": "使用终端滚动缓冲区渲染",
  "Use fullscreen rendering": "使用全屏渲染",
  "Search conversation text": "搜索会话文本",
  "Jump within scrollback": "跳转到滚动历史中的位置",
  "Browse the timeline": "浏览时间线",
  "Expand a response": "展开回复",
  "Enter planning mode": "进入规划模式",
  "Preview the saved plan": "预览已保存的计划",
  "Manage memories": "管理记忆",
  "Save session knowledge": "保存会话中的知识",
  "Consolidate memories": "整理与合并记忆",
  "Save a note": "保存笔记",
  "Browse plugins": "浏览插件",
  "Generate an image": "生成图片",
  "Generate a video": "生成视频",
  "Schedule recurring prompts": "设置定期执行的提示词",
  "Start a research workflow": "启动研究工作流",
  "Launch or manage a workflow": "启动或管理工作流",
  "Browse saved workflows": "浏览已保存的工作流",
  "Compose feedback": "撰写反馈",
  "Manage MCP servers": "管理 MCP 服务器",
  "Inspect terminal setup": "检查终端配置",
  "Read version changes": "查看版本更新记录",
  "Read product guides": "阅读产品指南",
  "Open the tutorial": "打开使用教程",
  "Import Claude settings": "导入 Claude 设置",
  "Manage agent definitions": "管理 Agent 定义",
  "Manage personas": "管理角色设定",
  "Sign in": "登录",
  "Sign out": "退出登录",
  "Inspect credits": "查看额度",
  "Configure data retention": "配置数据保留策略",
  "Configure the CLI": "配置 CLI",
  "Toggle timestamps": "切换时间戳显示",
  "Open settings": "打开设置",
  "Navigate conversation branches": "浏览会话分支",
  "Choose thinking level": "选择思考深度",
  "Configure model cycling": "配置模型轮换列表",
  "Export HTML or JSONL": "导出为 HTML 或 JSONL",
  "Import a JSONL session": "导入 JSONL 会话",
  "Publish a secret GitHub gist": "发布为 GitHub 隐藏 Gist（持有链接者可访问）",
  "Inspect session statistics": "查看会话统计信息",
  "Inspect keyboard shortcuts": "查看键盘快捷键",
  "Branch at a previous message": "从此前的消息创建分支",
  "Duplicate the current session": "复制当前会话",
  "Configure project trust": "配置项目信任设置",
  "Configure provider credentials": "配置提供商凭证",
  "Remove provider credentials": "移除提供商凭证",
  "Reload session resources": "重新加载会话资源",
  "Agent manager": "管理 Agent",
  "Deep reasoning": "启动深度推理",
  "Artifact review": "审查生成的产物",
  "Account credits": "查看账号额度",
  "Change review": "审查改动",
  "Feedback panel": "打开反馈面板",
  "Conversation fork": "创建会话分支",
  "Active hooks": "查看已启用的钩子",
  "MCP manager": "管理 MCP 服务器",
  "External editor": "在外部编辑器中打开",
  "Tool permissions": "设置工具权限",
  "Conversation checkpoint": "查看或恢复会话检查点",
  "Status-bar settings": "配置状态栏",
  "Collaborative teams": "启动协作团队",
  "Window title": "设置窗口标题",
  "Model quotas": "查看模型配额",
  "Select the session model": "选择会话模型",
  // App-server / RPC command descriptions.
  "Compact the current Codex conversation": "压缩当前 Codex 会话的上下文",
  "Show, set, pause, resume, or clear the current Codex goal":
    "查看、设置、暂停、恢复或清除当前 Codex 目标",
  "List MCP servers and tools available to Codex": "列出 Codex 可用的 MCP 服务器和工具",
  "List or select an available Codex skill": "列出或选择可用的 Codex 技能",
  "Show the current working directory": "显示当前工作目录",
  "Show or set thinking level": "查看或设置思考深度",
  "Show session information and statistics": "查看会话信息和统计数据",
  "Native runtime command": "原生运行时命令",
  "List commands": "列出命令",
  "Show account usage": "查看账号用量",
  "Deep research harness — fan-out web searches, fetch sources, adversarially verify claims, synthesize a cited report. (dynamic workflow)":
    "深度研究：并行搜索网页、获取来源、交叉核查结论，并生成带引用的报告（动态工作流）",
  'Push a React design system to claude.ai/design. This runs a converter that bundles the real component code (from Storybook or a bare package) and uploads it. Use when the user runs /design-sync or says "sync my design system to Claude Design".':
    "将 React 设计系统同步到 claude.ai/design；转换并打包 Storybook 或组件包中的实际代码，然后上传。",
  "Enable debug logging for this session and help diagnose issues":
    "为当前会话启用调试日志并协助诊断问题",
  "Review the changed code for reuse, simplification, efficiency, and altitude cleanups, then apply the fixes. Quality only — it does not hunt for bugs; use /code-review for that.":
    "检查并改进改动代码的复用性、简洁性、效率和抽象层次，然后应用修复；仅改善质量，排查缺陷请使用 /code-review。",
  "Research and plan a large-scale change, then execute it in parallel across 5–30 isolated worktree agents that each open a PR.":
    "调研并规划大规模改动，再由 5–30 个独立工作树中的 Agent 并行实施，各自创建 PR。",
  "Scan your transcripts for common read-only Bash and MCP tool calls, then add a prioritized allowlist to project .claude/settings.json to reduce permission prompts.":
    "扫描会话记录中的常用只读 Bash 和 MCP 调用，并向项目 .claude/settings.json 添加允许列表，以减少权限提示。",
  "Run a prompt or slash command on a recurring interval (e.g. /loop 5m /foo). Omit the interval to let the model self-pace.":
    "按固定间隔运行提示词或斜杠命令（例如 /loop 5m /foo）；省略间隔则由模型自行安排。",
  "Reference for writing a Workflow tool script (script API and gotchas, resume, quality patterns, worked examples). Load before authoring a script for a workflow the user already opted into; it does not itself authorize running one.":
    "查看工作流脚本 API、注意事项、恢复方式、质量模式和示例；仅供编写已获用户同意的工作流参考，本身不授权执行。",
  "Launch and drive this project's app to see a change working. Use when asked to run, start, or screenshot the app, or to confirm a change works in the real app (not just tests). First looks for a project skill that already covers launching the app; otherwise falls back to built-in patterns per project type (CLI, server, TUI, Electron, browser-driven, library).":
    "启动并操作项目应用，验证改动的实际效果；优先使用项目已有的启动技能，否则根据 CLI、服务器、终端界面、Electron、网页或库的类型运行。",
  "Author or improve the run-<unit> skill - a per-project skill that tells agents how to build, launch, and drive this project's app. Use when the user asks to set up the project, get it running, write run instructions, or verify build/run steps work from a clean environment.":
    "编写或改进项目的 run-<unit> 技能，说明如何构建、启动和操作应用，并验证这些步骤可在干净环境中运行。",
  "(removed) Ask Claude to create/manage subagents, or edit .claude/agents/":
    "（已移除）请让 Claude 创建或管理子 Agent，或编辑 .claude/agents/",
  "Teach auto mode about your environment, plus optional rule tweaks":
    "让自动模式了解当前环境，并按需调整规则",
  "Configure the auto-compact window size": "配置自动压缩的上下文窗口大小",
  "Set the prompt bar color for this session": "设置当前会话的输入栏颜色",
  "Free up context by summarizing the conversation so far": "总结已有会话以释放上下文空间",
  "Set a setting by key": "按键名修改设置项",
  "Show current context usage": "查看当前上下文用量",
  "Set effort level for model usage": "设置模型的推理强度",
  "Toggle fast mode (Opus 5)": "切换快速模式（Opus 5）",
  "Dump the JS heap to ~/Desktop": "将 JavaScript 堆快照导出到 ~/Desktop",
  "Initialize a new CLAUDE.md file with codebase documentation":
    "根据代码库文档初始化新的 CLAUDE.md 文件",
  "Run the workflow script delivered in this session environment (server-launched sessions only)":
    "运行当前会话环境提供的工作流脚本（仅限服务器启动的会话）",
  "Execute a server-launched workflow handoff (workflow_launch event sessions only)":
    "执行服务器启动的工作流交接（仅限 workflow_launch 事件会话）",
  "Pick up skills added or changed on disk during this session":
    "加载当前会话期间在磁盘上新增或修改的技能",
  "Complete a security review of the pending changes on the current branch":
    "对当前分支中待提交的改动进行安全审查",
  "Show session cost, plan usage, and what's contributing to your limits":
    "查看会话费用、套餐用量和额度消耗来源",
  "Generate a report analyzing your Claude Code sessions": "生成 Claude Code 会话分析报告",
  "Generate a one-line session recap now": "立即生成一句话会话摘要",
  "Set a goal — keep working until the condition is met": "设置目标——持续执行直到满足条件",
  "Grant or revoke Claude agent access to your Design projects":
    "授予或撤销 Claude Agent 对 Design 项目的访问权限",
  "Grant Claude agent access to your Design projects": "授予 Claude Agent 对 Design 项目的访问权限",
  "Revoke Claude agent access to your Design projects":
    "撤销 Claude Agent 对 Design 项目的访问权限",
  "List subagents, teammates, and other Claude sessions you can message":
    "列出可发送消息的子 Agent、队友和其他 Claude 会话",
  "Help teammates ramp on Claude Code with a guide from your usage":
    "根据你的使用经验生成指南，帮助队友上手 Claude Code",
  "Manage llama.cpp router models": "管理 llama.cpp 路由模型",
  "Compact older conversation history": "压缩较早的会话历史",
  "set or view the goal for a long-running task": "设置或查看长期任务的目标",
  "record feedback about this session": "记录当前会话的反馈",
  "Switch the permission preset (sandbox mode + approval policy)":
    "切换权限预设（沙箱模式和审批策略）",
  "Enter or leave plan mode": "进入或退出规划模式",
  "Show release notes and changes": "查看发布说明和更新内容",
  "Show remaining G1 credits and purchase link": "查看剩余 G1 额度和购买链接",
  "Manage hook configurations for tool events": "管理工具事件的钩子配置",
  "List available skills": "列出可用技能",
  "View model quota usage": "查看模型配额用量",
  "Comprehensive guide and reference for the Antigravity Customization System. Use to explain how customizations work, their loading priority, discovery mechanisms, and to guide the creation of skills, rules, plugins, hooks, and MCP servers.":
    "查看 Antigravity 自定义系统指南，了解加载优先级与发现机制，并创建技能、规则、插件、钩子和 MCP 服务器。",
  "Provides a comprehensive guide, quick reference, and sitemap for Google Antigravity (AGY), including the Antigravity CLI (agy), Antigravity 2.0, Antigravity IDE, Python SDK, slash commands, keybindings, and customizations (skills, rules, MCP, sidecars). Activate this skill when the user asks questions about how to use, configure, or customize Antigravity, AGY, the agy CLI, the Antigravity IDE, or Antigravity 2.0.":
    "查看 Google Antigravity 的指南、速查和站点导航，涵盖 CLI、IDE、Python SDK、斜杠命令、快捷键及技能、规则、MCP 等自定义配置。",
  "How to render rich interactive HTML widgets inline in the chat or as standalone artifacts. Use this skill when you want to show the user diagrams, data visualizations, interactive controls, educational walkthroughs, or any rich visual content beyond plain text and markdown.":
    "在聊天中或独立产物中渲染交互式 HTML 组件，用于图表、数据可视化、交互控件和教学演示。",
  "Automatically migrate legacy workflows to modern skills across global and workspace configurations. Scans for existing workflows, creates target SKILL.md files, and safely archives old workflow files.":
    "将全局与工作区中的旧工作流迁移为技能，创建 SKILL.md 并安全归档旧文件。",
  "Guidelines for interacting with GitHub and request permissions from the user when commands fail due to restrictions in the agent environment.":
    "查看 GitHub 操作指南；命令因 Agent 环境限制失败时，向用户请求所需权限。",
  "Operate email using agently-cli: send, reply, forward, search, read, download attachments, and manage the inbox.":
    "通过 agently-cli 命令行工具操作邮件：发送、回复、转发、搜索、读取、下载附件、管理收件箱。当用户需要进行任何邮件相关操作时使用此 skill。",
  "Binance Algo request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 操作算法交易；需要 API 密钥和 Secret 密钥认证。",
  "Binance Alpha request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 操作 Alpha 功能；需要 API 密钥和 Secret 密钥认证。",
  "Binance Assets request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 管理资产；需要 API 密钥和 Secret 密钥认证。",
  "Binance Convert request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 进行闪兑；需要 API 密钥和 Secret 密钥认证。",
  "Binance Derivatives-trading-coin-futures request using the Binance API. Authentication requires API key and secret key. Supports testnet and mainnet.":
    "通过 Binance API 操作币本位合约；需要 API 密钥和 Secret 密钥，支持测试网与主网。",
  "Binance Derivatives-trading-options request using the Binance API. Authentication requires API key and secret key. Supports testnet and mainnet.":
    "通过 Binance API 操作期权；需要 API 密钥和 Secret 密钥，支持测试网与主网。",
  "Binance Derivatives-trading-portfolio-margin request using the Binance API. Authentication requires API key and secret key. Supports testnet and mainnet.":
    "通过 Binance API 操作统一保证金交易；需要 API 密钥和 Secret 密钥，支持测试网与主网。",
  "Binance Derivatives-trading-portfolio-margin-pro request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 操作专业版统一保证金交易；需要 API 密钥和 Secret 密钥认证。",
  "Binance Derivatives-trading-usds-futures request using the Binance API. Authentication requires API key and secret key. Supports testnet and mainnet.":
    "通过 Binance API 操作 U 本位合约；需要 API 密钥和 Secret 密钥，支持测试网与主网。",
  "Binance Margin-trading request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 操作杠杆交易；需要 API 密钥和 Secret 密钥认证。",
  "Binance Simple-earn request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 操作 Simple Earn 理财；需要 API 密钥和 Secret 密钥认证。",
  "Binance Spot request using the Binance API. Authentication requires API key and secret key. Supports testnet, mainnet, and demo.":
    "通过 Binance API 操作现货交易；需要 API 密钥和 Secret 密钥，支持测试网、主网和模拟环境。",
  "Binance Sub-account request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 管理子账号；需要 API 密钥和 Secret 密钥认证。",
  "Binance Vip-loan request using the Binance API. Authentication requires API key and secret key.":
    "通过 Binance API 操作 VIP 借贷；需要 API 密钥和 Secret 密钥认证。",
  // Hermes COMMAND_REGISTRY. Usage/alias suffixes are formatted separately.
  "Acknowledge platform start pings without a reply": "确认平台启动信号，不发送回复",
  "Start a new session (fresh session ID + history)": "开始新会话（使用新的会话 ID 和聊天记录）",
  "Enable or inspect Telegram DM topic sessions": "启用或查看 Telegram 私聊话题会话",
  "Clear screen and start a new session": "清空屏幕并开始新会话",
  "Force a full UI repaint (recovers from terminal drift)": "强制重绘整个界面（修复终端显示错位）",
  "Show conversation history": "查看会话历史",
  "Export the current conversation (bare /save shows usage)":
    "导出当前会话（仅输入 /save 可查看用法）",
  "Retry the last message (resend to agent)": "重试上一条消息（重新发送给 Agent）",
  "Compose your next prompt in $EDITOR (markdown), then send it":
    "在 $EDITOR 中用 Markdown 编写下一条提示词，然后发送",
  "Back up N user turns and re-prompt (default 1)": "回退 N 个用户轮次并重新提问（默认为 1）",
  "Set a title for the current session": "设置当前会话的标题",
  "Hand off this session to a messaging platform (Telegram, Discord, etc.)":
    "将当前会话交接到消息平台（Telegram、Discord 等）",
  "Branch the current session (explore a different path)": "为当前会话创建分支（探索不同方向）",
  "Show, list, create, or prune isolated git worktrees": "查看、列出、创建或清理独立的 Git 工作树",
  "Compress conversation context (add 'here [N]' to keep recent N turns; --preview shows what would happen)":
    "压缩会话上下文（添加 'here [N]' 保留最近 N 轮；--preview 可预览效果）",
  "List or restore filesystem checkpoints (restores keep your hand-edits; --all overrides)":
    "列出或恢复文件系统检查点（恢复时保留手动修改；--all 会覆盖）",
  "Create or restore state snapshots of Hermes config/state": "创建或恢复 Hermes 配置与状态的快照",
  "Export a profile (config, skills, theme) to a shareable archive":
    "将配置档案（配置、技能、主题）导出为可分享的归档文件",
  "Import a shared profile archive as a new profile": "将共享的配置档案归档导入为新档案",
  "Kill all running background processes": "终止所有运行中的后台进程",
  "Pause new work globally (emergency stop); '/pause off' resumes":
    "全局暂停新任务（紧急停止）；使用 '/pause off' 恢复",
  "Approve a pending dangerous command": "批准待处理的高风险命令",
  "Deny a pending dangerous command (optionally with a reason)":
    "拒绝待处理的高风险命令（可附上原因）",
  "Run a prompt in a separate background session": "在独立的后台会话中运行提示词",
  "Ask a side question about the current conversation without interrupting it":
    "围绕当前会话提出旁支问题，不中断会话",
  "Show active agents and running tasks": "查看活跃 Agent 和运行中的任务",
  "Open the learning journey timeline": "打开学习历程时间线",
  "Queue a prompt for the next turn (doesn't interrupt)":
    "将提示词排入下一轮队列（不中断当前运行）",
  "Inject a message after the next tool call without interrupting":
    "在下一次工具调用后注入消息，不中断当前运行",
  "Set a standing goal Hermes works on across turns until achieved":
    "设置持续目标，让 Hermes 跨轮次执行直至完成",
  "Set a recurring prompt that re-enters this session when idle":
    "设置定期提示词，在会话空闲时重新进入执行",
  "Review this conversation now and save lessons to memory/skills":
    "回顾当前会话，并将经验保存到记忆或技能中",
  "Spawn an independent subagent to review the work just discussed (PR, code, docs)":
    "启动独立子 Agent，审查刚讨论的工作（PR、代码或文档）",
  "Re-run a prompt on a recurring interval in this session": "在当前会话中按固定间隔重复运行提示词",
  "Write a markdown implementation plan to .hermes/plans/ without executing anything":
    "将 Markdown 实施计划写入 .hermes/plans/，不执行任何操作",
  "Run one prompt through the default Mixture of Agents preset, then restore your model":
    "使用默认的多 Agent 协作预设运行一次提示词，然后恢复原模型",
  "Add or manage extra criteria on the active goal": "为当前目标添加或管理额外条件",
  "Show session, model, token, and context info": "查看会话、模型、Token 和上下文信息",
  "Show Docker egress proxy status": "查看 Docker 出站代理状态",
  "Show detailed context window view with usage gauge, category breakdown, compression stats, and throughput":
    "查看上下文窗口详情，包括用量、分类构成、压缩统计和吞吐量",
  "Show your slash command access (admin / user)": "查看斜杠命令访问权限（管理员／用户）",
  "Show active profile name and home directory": "查看当前配置档案名称和主目录",
  "Set this chat as the home channel": "将当前聊天设为主频道",
  "Resume a previously-named session": "恢复已命名的历史会话",
  "Browse and resume previous sessions": "浏览并恢复历史会话",
  "Show current configuration": "查看当前配置",
  "Switch model (session-scoped; --global to persist)":
    "切换模型（仅当前会话；使用 --global 可持久保存）",
  "Toggle codex app-server runtime for OpenAI/Codex models":
    "为 OpenAI/Codex 模型切换 Codex app-server 运行时",
  "Set a predefined personality": "选择预设角色风格",
  "Toggle the context/model status bar": "切换上下文与模型状态栏的显示",
  "Toggle a color-coded battery indicator in the status bar": "切换状态栏中的彩色电量指示器",
  "Toggle [HH:MM] timestamps on messages and /history":
    "切换消息和 /history 中的 [HH:MM] 时间戳显示",
  "Show git changes in the working directory": "查看工作目录中的 Git 改动",
  "Cycle tool progress display: off -> new -> all -> verbose":
    "循环切换工具进度显示：off -> new -> all -> verbose",
  "Toggle focus view — show only your prompt and the final response":
    "切换专注视图——只显示提示词和最终回复",
  "Toggle gateway runtime-metadata footer on final replies": "切换最终回复底部的网关运行信息显示",
  "Toggle YOLO mode (skip all dangerous command approvals)":
    "切换 YOLO 模式（跳过所有高风险命令审批）",
  "Show or set the persistent dangerous-command approval mode":
    "查看或设置持久生效的高风险命令审批模式",
  "Manage reasoning effort and display": "管理推理强度与显示方式",
  "Toggle fast mode — OpenAI Priority Processing / Anthropic Fast Mode (Normal/Fast)":
    "切换快速模式——OpenAI 优先处理／Anthropic 快速模式（普通／快速）",
  "Show or change the display skin/theme": "查看或更改界面皮肤与主题",
  "Pick the TUI busy-indicator style": "选择终端界面的忙碌指示器样式",
  "Toggle voice mode": "切换语音模式",
  "Toggle the 'Hey Hermes' wake word listener": "切换 'Hey Hermes' 唤醒词监听",
  "Control how messages behave while Hermes is working": "设置 Hermes 工作期间收到消息时的处理方式",
  "Manage tools: /tools [list|disable|enable] [name...]":
    "管理工具：/tools [list|disable|enable] [name...]",
  "List available toolsets": "列出可用工具集",
  "Search, install, inspect, or manage skills": "搜索、安装、查看或管理技能",
  "Review pending memory writes / toggle the approval gate": "审查待写入的记忆／切换写入审批",
  "List skill bundles (aliases /<name> for multiple skills)":
    "列出技能组合（通过 /<name> 别名调用多个技能）",
  "Toggle or adopt a petdex mascot (/pet, /pet list, /pet <slug>)":
    "切换或领养 petdex 吉祥物（/pet、/pet list、/pet <slug>）",
  "Generate a new petdex pet from a description": "根据描述生成新的 petdex 宠物",
  "Learn a reusable skill from anything you describe (dirs, URLs, this chat, notes)":
    "从你描述的内容中学习可复用技能（目录、网址、当前聊天或笔记）",
  "Generate or update AGENTS.md project instructions from a repo scan":
    "扫描仓库并生成或更新 AGENTS.md 项目指令",
  "Manage scheduled tasks": "管理定时任务",
  "Review suggested automations (accept/dismiss)": "审阅建议的自动化任务（接受／忽略）",
  "Set up an automation from a blueprint template": "使用蓝图模板创建自动化任务",
  "Background skill maintenance (status, run, pin, archive, list-archived)":
    "后台技能维护（查看状态、运行、固定、归档或列出已归档技能）",
  "Multi-profile collaboration board (tasks, links, comments)":
    "多配置档案协作看板（任务、链接和评论）",
  "Reload .env variables into the running session": "将 .env 变量重新加载到当前运行的会话",
  "Reload MCP servers from config": "根据配置重新加载 MCP 服务器",
  "Re-scan ~/.hermes/skills/ for newly installed or removed skills":
    "重新扫描 ~/.hermes/skills/ 中新增或移除的技能",
  "Connect browser tools to your live Chromium-family browser via CDP, or switch to Browser Use mode":
    "通过 CDP 将浏览器工具连接到正在运行的 Chromium 系浏览器，或切换到 Browser Use 模式",
  "List installed plugins and their status": "列出已安装插件及其状态",
  "Browse all commands and skills (paginated)": "分页浏览所有命令和技能",
  "Show available commands (/help skills lists skill commands, /help <text> filters)":
    "查看可用命令（/help skills 列出技能命令，/help <text> 可筛选）",
  "Open the fuzzy command palette (also Ctrl+P)": "打开模糊搜索命令面板（也可按 Ctrl+P）",
  "Gracefully restart the gateway after draining active runs": "等待当前运行完成后平滑重启网关",
  "Show token usage and rate limits; `reset` redeems a banked Codex limit reset":
    "查看 Token 用量和速率限制；`reset` 使用已持有的 Codex 额度重置次数",
  "View your Nous plan and change it in the browser": "查看 Nous 套餐，并在浏览器中更改",
  "Show your Nous balance and manage billing on the portal": "查看 Nous 余额，并在门户中管理账单",
  "Show usage insights and analytics": "查看用量洞察与分析",
  "Show gateway/messaging platform status": "查看网关与消息平台状态",
  "Pause, resume, or list a failing gateway platform": "暂停、恢复或列出发生故障的网关平台",
  "Copy the last assistant response to clipboard": "将最近一条助手回复复制到剪贴板",
  "Attach clipboard image from your clipboard": "附加剪贴板中的图片",
  "Attach a local image file for your next prompt": "为下一条提示词附加本地图片",
  "Update Hermes Agent to the latest version": "将 Hermes Agent 更新到最新版本",
  "Show Hermes Agent version": "查看 Hermes Agent 版本",
  "Upload debug report (system info + logs) and get shareable links":
    "上传调试报告（系统信息与日志）并获取分享链接",
  "Exit the CLI (use --delete to also remove session history)":
    "退出 CLI（使用 --delete 还会删除会话历史）",
  "Toggle compact display mode": "切换紧凑显示模式",
  "Show recent gateway log lines": "查看最近的网关日志",
  "Set mouse tracking preset [on|off|toggle|wheel|buttons|all]":
    "设置鼠标跟踪预设 [on|off|toggle|wheel|buttons|all]",
  "Switch between live TUI sessions": "切换运行中的终端界面会话",
  // Additional OpenClaw registry descriptions.
  "List available runtime tools.": "列出运行时可用工具。",
  "Run a skill by name.": "按名称运行技能。",
  "Draft a reusable skill from recent work or named sources.":
    "根据近期工作或指定资料起草可复用技能。",
  "Loop a prompt: /loop [interval] <prompt> | /loop status | /loop stop [name]":
    "循环运行提示词：/loop [interval] <prompt> | /loop status | /loop stop [name]",
  "Show current status.": "查看当前状态。",
  "Show or control the current goal.": "查看或管理当前目标。",
  "Explain Gateway diagnostics and Codex feedback upload options.":
    "查看网关诊断和 Codex 反馈上传选项。",
  "Pair Codex login.": "配对 Codex 登录。",
  "Run the OpenClaw setup and repair helper.": "运行 OpenClaw 安装与修复助手。",
  "List background tasks for this session.": "列出当前会话的后台任务。",
  "List/add/remove allowlist entries.": "列出、添加或移除允许列表条目。",
  "Approve or deny exec requests.": "批准或拒绝执行请求。",
  "Explain how context is built and used.": "查看上下文的构建与使用方式。",
  "Ask a side question without changing future session context.":
    "提出旁支问题，不改变后续会话上下文。",
  "Export current session to an owner-only HTML file in the workspace.":
    "将当前会话导出为工作区中仅所有者可访问的 HTML 文件。",
  "Export a JSONL trajectory bundle for the active session.": "导出当前会话的 JSONL 执行轨迹包。",
  "Control text-to-speech (TTS).": "控制文字转语音（TTS）。",
  "Show your sender id.": "查看你的发送者 ID。",
  "Manage conversation bindings and session lifecycle settings.": "管理会话绑定和生命周期设置。",
  "Inspect subagent runs for this session.": "查看当前会话的子 Agent 运行记录。",
  "Manage ACP sessions and runtime options.": "管理 ACP 会话和运行时选项。",
  "Send guidance to the active run in this session.": "向当前会话的运行发送指导消息。",
  "Show or set config values.": "查看或设置配置项。",
  "Show or set OpenClaw MCP servers.": "查看或设置 OpenClaw MCP 服务器。",
  "List, show, enable, or disable plugins.": "列出、查看、启用或禁用插件。",
  "Set runtime debug overrides.": "设置运行时调试覆盖项。",
  "Usage footer or cost summary.": "查看用量页脚或费用摘要。",
  "Restart OpenClaw.": "重启 OpenClaw。",
  "Set group activation mode.": "设置群聊激活模式。",
  "Set send policy.": "设置消息发送策略。",
  "Start a new session.": "开始新会话。",
  "Name or rename the current session.": "设置或更改当前会话名称。",
  "Set exec defaults for this session.": "设置当前会话的默认执行选项。",
  "Show or set the model; use -s, -a, or -g to choose scope.":
    "查看或设置模型；使用 -s、-a 或 -g 选择作用范围。",
  "List model providers/models.": "列出模型提供商与模型。",
  "Adjust queue settings.": "调整队列设置。",
  "Run host shell commands (host-only).": "运行主机 Shell 命令（仅限主机）。",
  // Metadata supplied by extension registries, without guessing their behavior.
  Skill: "技能",
  "Plugin command": "插件命令",
  "quick command": "快捷命令",
  "usage: {{syntax}}": "用法：{{syntax}}",
  "alias for {{syntax}}": "{{syntax}} 的别名",
  "exec: {{syntax}}": "执行：{{syntax}}",
  "alias → {{syntax}}": "别名 → {{syntax}}",
};

export function normalizeSlashDescription(value: string): string {
  return value
    .replace(/\s+/gu, " ")
    .trim()
    .replace(/[’‘]/gu, "'")
    .replace(/[.。]+$/u, "")
    .toLowerCase();
}

export const slashDescriptionKeys = new Map(
  Object.entries(zhCN).flatMap(([en, zh]) => [
    [normalizeSlashDescription(en), en],
    [normalizeSlashDescription(zh), en],
  ]),
);

export const slashDescriptionPrefixes = Object.keys(skillSynopses).map(
  (key) => [normalizeSlashDescription(key), key] as const,
);

export const slashDescriptionResources = {
  "zh-CN": zhCN,
  en: Object.fromEntries(Object.keys(zhCN).map((key) => [key, slashDescriptionDisplayText(key)])),
};
