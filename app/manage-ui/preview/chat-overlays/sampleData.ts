import type {
  BackgroundTaskDetail,
  GroupActivity,
  GroupChatMessage,
  GroupChatView,
  SessionAdvancedDescription,
  UnifiedCronJob,
} from "../../src/types.ts";

export const now = Date.now();
export const backendId = "shoggoth";
export const agentId = "preview-studio";
export const sessionKey = `agent:${agentId}:11111111-1111-4111-8111-111111111111`;
export const groupId = "preview-design";
export const ownerScope = "preview-chat-overlays";
export const groupName = "产品设计讨论";
export const imageId = "44444444-4444-4444-8444-444444444444";
export const videoId = "66666666-6666-4666-8666-666666666666";
export const documentId = "55555555-5555-4555-8555-555555555555";
export const model = "gpt-5.4";
export const bindingId = "22222222-2222-4222-8222-222222222222";

export const agents = [
  { id: agentId, name: "设计助理", backendId },
  { id: "preview-writer", name: "文案助理", backendId },
  { id: "preview-reviewer", name: "体验评审", backendId },
  { id: "preview-researcher", name: "用户研究员", backendId },
];

export const usage = {
  runtimeSessionId: "preview-runtime",
  usedTokens: 76_800,
  contextWindow: 128_000,
  quality: "exact" as const,
  source: "runtime_event" as const,
  observedAt: now,
};

export const soul =
  "# 我是设计助理\n\n我和你一起梳理产品问题，把讨论转成可以验证的方案。\n\n## 工作方式\n\n- 先列出用户需要完成的任务\n- 标记决策和待确认的条件\n- 给出可以复查的验收清单";
export const picture = { id: imageId, name: "视觉参考.png", mimeType: "image/png", size: 151_420 };
export const video = { id: videoId, name: "动效参考.mp4", mimeType: "video/mp4", size: 4_820_000 };
export const brief = {
  id: documentId,
  name: "浮层走查清单.md",
  mimeType: "text/markdown",
  size: 4_320,
};

export const cronJobs: UnifiedCronJob[] = [
  {
    id: "preview-cron",
    backendId,
    agentId,
    name: "每周设计走查",
    prompt: "汇总本周涉及聊天交互的变更和待确认项。",
    schedule: { kind: "cron", expr: "0 9 * * 1" },
    scheduleDisplay: "每周一 09:00",
    enabled: true,
    lastRunAt: now - 3_600_000,
    nextRunAt: now + 86_400_000,
    lastStatus: "ok",
  },
  {
    id: "preview-cron-notes",
    backendId,
    agentId,
    name: "灵感回顾",
    prompt: "整理本周记录的灵感便签。",
    schedule: { kind: "cron", expr: "0 18 * * 5" },
    scheduleDisplay: "每周五 18:00",
    enabled: false,
  },
];

export const notes = [
  ["preview-note", "聊天浮层应该能直接定位到对应入口。把常用的浅色和深色状态留在同一组里对照。"],
  ["preview-note-2", "用三条真实任务路径检查键盘操作：搜索、切换会话、关闭当前浮层。"],
].map(([id, body]) => ({
  id,
  body,
  title: null,
  revision: 1,
  favorite: false,
  attachments: [],
  archivedAt: null,
  acceptedAt: null,
  createdAt: now,
  updatedAt: now,
  status: "completed",
  latestExecution: null,
}));

export const artifacts = [
  {
    path: "/preview/workspace/浮层走查清单.md",
    name: brief.name,
    kind: "doc",
    area: "session-output",
    mtimeMs: now,
  },
  {
    path: "/preview/workspace/视觉参考.png",
    name: picture.name,
    kind: "image",
    area: "session-output",
    mtimeMs: now - 120_000,
  },
  {
    path: "/preview/workspace/交互状态表.csv",
    name: "交互状态表.csv",
    kind: "doc",
    area: "session-output",
    mtimeMs: now - 240_000,
  },
];

export const background: BackgroundTaskDetail = {
  task: {
    taskId: "preview-task",
    title: "整理聊天浮层验收清单",
    status: "completed",
    runtime: "codex",
    generation: 1,
    sourceRunId: "preview-background",
    report: "delivered",
    errorCode: null,
    createdAt: now - 75_000,
    updatedAt: now - 15_000,
    finishedAt: now - 15_000,
    startedAt: now - 70_000,
  },
  messages: [
    {
      id: "brief",
      role: "user",
      text: "整理聊天浮层的打开、关闭和键盘操作。",
      at: now - 75_000,
      runId: null,
      activity: false,
    },
    {
      id: "report",
      role: "assistant",
      text: "已经整理了三类操作：定位入口、关闭返回、键盘焦点。详见验收清单。",
      at: now - 15_000,
      runId: "preview-background",
      activity: false,
    },
  ],
  files: [],
  interaction: null,
  queueReason: null,
};

export const advanced: SessionAdvancedDescription = {
  supported: true,
  methods: {
    "sessions.describe": true,
    "environments.list": false,
    "sessions.branches.list": false,
    "sessions.fork": false,
  },
  session: {
    key: sessionKey,
    agentId,
    label: "聊天体验走查",
    kind: "chat",
    model,
    modelProvider: "codex",
    status: "active",
    createdAt: now - 3_600_000,
    updatedAt: now,
  },
};

export const groupActivity: GroupActivity = {
  groupId,
  discussionId: "preview-discussion",
  memberId: agents[0].id,
  opportunityId: "preview-turn",
  taskId: null,
  attemptId: null,
  runId: "preview-group-run",
  executionGeneration: null,
  phase: "completed",
  title: "梳理浮层与触发入口",
  eventSeq: 3,
  streamGeneration: null,
  observedAt: now - 25_000,
  lastProgressAt: now - 18_000,
  tool: null,
  recentTools: [
    {
      id: "preview-group-tool",
      name: "read",
      title: "读取浮层走查清单",
      input: { path: brief.name },
      output: "已核对菜单、对话框和提示状态。",
      error: null,
      status: "completed",
      startedAt: now - 24_000,
      updatedAt: now - 21_000,
      finishedAt: now - 21_000,
      durationMs: 3000,
    },
  ],
};

const fullText =
  "## 浮层走查记录\n\n- 入口清晰，按键盘 Tab 可以定位。\n- 关闭后焦点回到触发按钮。\n- 长内容支持滚动，主要操作保持可见。\n\n下一轮将在窄窗口再核对一次。";
export async function textPage(text: string) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return {
    text,
    digest: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
      "",
    ),
    totalBytes: data.byteLength,
    offset: 0,
    nextOffset: null,
  };
}

export async function groupSample(longHistory: boolean) {
  const result = await textPage(fullText);
  const message = (
    seq: number,
    author: GroupChatMessage["author"],
    body: string,
    extra?: Partial<GroupChatMessage>,
  ): GroupChatMessage => ({
    id: `preview-group-message-${seq}`,
    groupId,
    seq,
    threadId: "main",
    author,
    body,
    mentions: { memberIds: [], broadcast: false, unresolved: [] },
    createdAt: now - (24 - seq) * 12_000,
    ...extra,
  });
  const messages = [
    message(1, { kind: "user" }, "请一起走查聊天浮层，先核对最常用的入口。"),
    message(
      2,
      { kind: "member", memberId: agents[0].id },
      "我把模型选择、权限和会话切换放进同一组，方便并排对照。",
      {
        fullResult: { bytes: result.totalBytes, digest: result.digest },
        origin: {
          opportunityId: groupActivity.opportunityId!,
          discussionId: groupActivity.discussionId!,
          runId: groupActivity.runId,
        },
      },
    ),
    message(3, { kind: "member", memberId: agents[1].id }, "我补了关闭、返回和键盘操作的验收项。", {
      attachments: [brief, picture],
    }),
    message(4, { kind: "member", memberId: agents[2].id }, "建议最后用深色主题再看一遍对比度。"),
  ];
  if (longHistory) {
    const texts = [
      "准备好消息和示例数据。",
      "系统主题切换已经检查过了。",
      "下一次走查从聊天列表开始。",
      "更新走查结果，记录当前焦点。",
    ];
    messages.unshift(
      ...Array.from({ length: 16 }, (_, index) => ({
        ...message(
          index + 1,
          index % 2 ? { kind: "member", memberId: agentId } : { kind: "user" },
          texts[index % texts.length],
        ),
      })),
    );
    messages.forEach((entry, index) => {
      entry.seq = index + 1;
      entry.id = `preview-group-message-${entry.seq}`;
    });
  }
  const view: GroupChatView = {
    ownerScope,
    currentOwnerId: agentId,
    group: {
      id: groupId,
      name: groupName,
      purpose: "集中走查消息、输入区和聊天顶部的浮层。",
      ownerMemberId: agentId,
      status: "active",
      createdAt: now - 86_400_000,
      updatedAt: now,
      metadataRevision: 1,
      rosterRevision: 1,
      directoryRevision: 1,
      controlEpoch: 0,
      lastSeq: messages.length,
    },
    members: agents.slice(0, 3).map((agent, position) => ({
      id: agent.id,
      agentId: agent.id,
      groupId,
      backendId,
      displayName: agent.name,
      handle: agent.id,
      state: "active",
      position,
      joinedSeq: 0,
      leftSeq: null,
    })),
    round: null,
    activeTurns: [],
    queuedMemberIds: [],
    internalSessionKeys: [],
    pendingInteractions: [],
    lastMessage: messages.at(-1),
  };
  return { view, messages, result, role: await textPage(soul) };
}
