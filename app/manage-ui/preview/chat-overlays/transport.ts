import { FALLBACK_BACKEND_DESCRIPTORS } from "../../src/lib/backends";
import { SLASH_COMMANDS } from "../../src/lib/slashCommands";
import { writeXHighCache } from "../../src/lib/thinkingCapability";
import type { ChatCapabilities, InspirationAgent, InspirationModels } from "../../src/types";
import type { Scene } from "./catalog";
import {
  advanced,
  agentId,
  agents,
  artifacts,
  backendId,
  background,
  bindingId,
  brief,
  cronJobs,
  groupActivity,
  groupId,
  groupSample,
  model,
  notes,
  now,
  picture,
  sessionKey,
  soul,
  usage,
  video,
} from "./sampleData";

function memoryStorage(): Storage {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    key: (index) => Array.from(entries.keys())[index] ?? null,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, String(value));
    },
    removeItem: (key) => {
      entries.delete(key);
    },
    clear: () => {
      entries.clear();
    },
  };
}

const capabilities = {
  slash: true,
  steer: true,
  backgroundTasks: true,
  attachments: { image: { maxBytes: 10_000_000 }, file: { maxBytes: 20_000_000 } },
  permissions: {
    scope: "session",
    apply: "next-turn",
    defaultMode: "ask",
    options: [
      { id: "read-only", label: "Read only", description: "Can read project files.", risk: "safe" },
      {
        id: "ask",
        label: "Ask",
        description: "Prompts before sensitive operations.",
        risk: "standard",
      },
      {
        id: "full-access",
        label: "Full access",
        description: "Can run actions without prompts.",
        risk: "danger",
      },
    ],
  },
} satisfies ChatCapabilities;
const models = [
  { id: model, name: "GPT-5.4", runtime: "codex", provider: "codex", bindingId },
  { id: "gpt-5.4-mini", name: "GPT-5.4 Mini", runtime: "codex", provider: "codex", bindingId },
  {
    id: "claude-sonnet-4-6",
    name: "Claude Sonnet 4.6",
    runtime: "claude-code",
    provider: "claude-code",
    bindingId: "preview-claude",
  },
].map((value) => ({
  ...value,
  backendId,
  reasoning: true,
  fast: value.runtime === "codex",
  thinkingOptions: ["low", "medium", "high", "xhigh"],
  thinkingDefault: "medium",
  isDefault: value.id === model,
}));

const runtimes = [
  { runtime: "codex", bindingId, name: "Codex", available: true, capabilities },
  {
    runtime: "claude-code",
    bindingId: "preview-claude",
    name: "Claude Code",
    available: true,
    capabilities,
  },
];
const inspirationAgents: InspirationAgent[] = agents.map((agent) => ({
  ...agent,
  backendName: "Shoggoth",
  capabilities: { execute: true, session: true, respond: true, cancel: true, reason: null },
}));
const inspirationModels: InspirationModels = {
  defaultModel: model,
  defaultBindingId: bindingId,
  runtimes,
  models: models.map((entry) => ({
    ...entry,
    available: true,
    runtimeName:
      runtimes.find((runtime) => runtime.runtime === entry.runtime)?.name ?? entry.runtime,
  })),
};
const native = (runId: string) => ({ nativeUiVersion: 1, runId });
const user = (id: string, content: string, timestamp: number) => ({
  id,
  role: "user",
  content,
  timestamp,
});
const assistant = (id: string, content: unknown, timestamp: number, runId = id) => ({
  id,
  role: "assistant",
  content,
  timestamp,
  shoggoth: native(runId),
});
const dialogue = [
  ["梳理聊天页上可以展开的入口。", "我先按会话、消息和输入区列出入口。"],
  ["模型与权限菜单放到一起走查。", "可以先看默认选项，再键盘切换一遍。"],
  ["记录弹层在窄窗口的情况。", "我会核对初始位置、滚动和边缘留白。"],
  ["再检查下消息搜索。", "需要包含会话、时间和匹配的消息片段。"],
  ["帮我检查关闭后的焦点。", "关闭时让焦点回到打开浮层的控件。"],
  ["把群组设置也整理进去。", "先加成员管理、群设置和删除确认。"],
  ["把浅色状态留一份，方便对照。", "可以把两种主题用同一摆放方式来检查。"],
  ["最后核对一遍浮层的键盘操作。", "已经把打开、搜索、退出和回到触发按钮列入走查清单。"],
];

function sampleHistory(scene: Scene) {
  const id = scene[1];
  const examples = (
    id === "navigator" || id === "jump-latest" ? dialogue : dialogue.slice(-2)
  ).flatMap(([question, answer], index) => [
    user(`user-${index}`, question, now - (20 - 2 * index) * 20_000),
    {
      ...assistant(`reply-${index}`, answer, now - (19 - 2 * index) * 20_000),
      model,
      responseMetadata: { models: [model], modelSource: "reported" },
    },
  ]);
  switch (id) {
    case "lightbox":
    case "immersive-lightbox":
      return [
        ...examples,
        {
          ...user("preview-picture", "这张图作为视觉参考。", now - 120_000),
          shoggoth: { attachments: [picture] },
        },
      ];
    case "video-lightbox":
      return [
        ...examples,
        {
          ...user("preview-video", "看一下这个动效参考。", now - 120_000),
          shoggoth: { attachments: [video] },
        },
      ];
    case "activity":
      return [
        ...examples,
        user("process-user", "检查聊天浮层走查清单。", now - 35_000),
        assistant(
          "process-steps",
          [
            {
              type: "text",
              text: "先对照对应入口和关闭操作。",
              activity: true,
              segmentId: "preview-step",
            },
            { type: "thinking", thinking: "需要覆盖键盘选择、弹层关闭以及焦点返回。" },
            {
              type: "toolCall",
              id: "preview-read",
              name: "read",
              arguments: { path: brief.name, activityTitle: "读取走查清单" },
            },
            {
              type: "toolResult",
              toolCallId: "preview-read",
              name: "read",
              text: "已读取 12 条走查项。",
              durationS: 1.8,
            },
          ],
          now - 25_000,
          "preview-process",
        ),
        {
          ...assistant(
            "process-reply",
            "已经核对了打开方式和焦点回退，剩余项都在清单里。",
            now - 10_000,
            "preview-process",
          ),
          shoggoth: {
            ...native("preview-process"),
            turnTiming: { startedAt: now - 35_000, finishedAt: now - 9_000 },
          },
        },
      ];
    case "context":
      return [
        ...examples,
        user("context-user", "这轮对话用了多少上下文？", now - 15_000),
        {
          ...assistant(
            "context-reply",
            "本轮统计已经更新，可以打开输入区的用量查看分布。",
            now - 10_000,
          ),
          responseMetadata: {
            context: {
              usedTokens: usage.usedTokens,
              windowTokens: usage.contextWindow,
              quality: "exact",
            },
          },
        },
      ];
    case "background-task":
      return [
        ...examples,
        user("background-user", "后台帮我整理一份浮层验收清单。", now - 90_000),
        assistant(
          "background-reply",
          "任务已在后台处理，你可以继续对话。",
          now - 80_000,
          background.task.sourceRunId ?? undefined,
        ),
      ];
    case "page-reader":
      return [
        ...examples,
        user("page-user", "把检查结果整理成一页。", now - 120_000),
        assistant(
          "page-reply",
          [
            { type: "text", text: "我做了一份浮层走查记录。" },
            {
              type: "page_artifact",
              schemaVersion: 1,
              pageId: "preview-checklist",
              revision: 1,
              sourceEventId: "page-reply",
              segmentId: "preview-page-segment",
              title: "聊天浮层走查记录",
              summary: "菜单、对话框和关闭后的焦点。",
              width: "wide",
              lang: "zh-CN",
            },
          ],
          now - 100_000,
          "preview-page",
        ),
      ];
    default:
      return examples;
  }
}

export async function installPreviewTransport(scene: Scene) {
  const id = scene[1];
  const prefix = `${scene[0]}-${id}`;
  const scopeBackend = id.endsWith("slash-args") ? "openclaw" : backendId;
  const mockAgents = agents.map((agent) => ({ ...agent, backendId: scopeBackend }));
  const {
    view: group,
    messages: groupMessages,
    result,
    role,
  } = await groupSample(id === "group-jump-latest");
  const sessionRows = [
    { key: sessionKey, agentId, agentName: agents[0].name, label: "聊天体验走查", updatedAt: now },
    {
      key: `agent:${agentId}:33333333-3333-4333-8333-333333333333`,
      agentId,
      agentName: agents[0].name,
      label: "消息布局讨论",
      updatedAt: now - 3_600_000,
    },
    {
      key: `agent:${agentId}:main`,
      agentId,
      agentName: agents[0].name,
      label: "主会话",
      updatedAt: now - 86_400_000,
    },
    ...agents.slice(1).map((agent, index) => ({
      key: `agent:${agent.id}:main`,
      agentId: agent.id,
      agentName: agent.name,
      label: "主会话",
      updatedAt: now - (index + 1) * 8_000_000,
    })),
  ].map((row) => ({
    ...row,
    backendId: scopeBackend,
    model,
    modelProvider: "codex",
    runtime: "codex",
    permissionMode: "ask",
    fastMode: false,
    thinkingLevel: "medium",
    contextUsage: usage,
  }));
  const history = sampleHistory(scene);
  const statuses = [
    {
      id: scopeBackend,
      connected: id !== "connection-notice",
      info: { readyAgentIds: agents.map((agent) => agent.id) },
    },
  ];
  const selection = {
    sessionKey,
    revision: 1,
    bindingId,
    runtime: "codex",
    model,
    canSwitch: true,
    candidates: runtimes.map((runtime) => ({
      bindingId: runtime.bindingId,
      support: { supported: true },
      adjustments: { clearModelOverride: false, permissionMode: "ask" },
    })),
    contextUsage: usage,
  };

  // The same origin may show several scenes. Each iframe has its own draft,
  // preferences and transport, including when it is reloaded from the gallery.
  Object.defineProperties(window, {
    localStorage: { value: memoryStorage() },
    sessionStorage: { value: memoryStorage() },
  });
  localStorage.setItem("shoggoth.chat.sessions.v1", JSON.stringify(sessionRows));
  localStorage.setItem("shoggoth.chat.lastActive.v1", sessionKey);
  localStorage.setItem("shoggoth.chat.immersive.v1", scene[0] === "immersive" ? "1" : "0");
  for (const entry of models) writeXHighCache(`${entry.provider}:${entry.id}`, true);

  class PreviewSocket {
    static OPEN = 1;
    readyState = PreviewSocket.OPEN;
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    constructor() {
      if (id !== "connection-notice") queueMicrotask(() => this.onopen?.());
    }
    send(raw: string) {
      const { id, method, params } = JSON.parse(raw);
      let payload: unknown;
      switch (method) {
        case "sessions.list":
          payload = { sessions: sessionRows, hasMore: false };
          break;
        case "agents.list":
          payload = { agents: mockAgents };
          break;
        case "models.list":
          payload = { models };
          break;
        case "chat.history":
          payload = {
            messages: params?.sessionKey === sessionKey ? history : history.slice(-2),
            hasMore: false,
            nextCursor: null,
            sourceId: prefix,
          };
          break;
        case "sessions.patch": {
          const row = sessionRows.find((row) => row.key === params?.key);
          if (row) Object.assign(row, params);
          payload = { entry: row ?? {}, resolved: { model: row?.model }, scope: "session" };
          break;
        }
        default:
          payload = {};
      }
      queueMicrotask(() =>
        this.onmessage?.({ data: JSON.stringify({ type: "res", id, ok: true, payload }) }),
      );
    }
    close() {
      this.readyState = 3;
    }
  }
  Object.defineProperty(window, "WebSocket", { value: PreviewSocket });

  let connectorResolved = false;
  const secretRequest = {
    requestId: "preview-secret",
    kind: "secret",
    serverId: null,
    registryName: null,
    url: null,
    title: "文档库连接器",
    purpose: "读取示例项目中的设计走查文档。",
    status: "pending",
    continuation: "waiting",
    requiredFields: [{ name: "Authorization", label: "访问令牌", kind: "header" }],
    createdAt: now - 1000,
    updatedAt: now,
    expiresAt: now + 3_600_000,
  };
  const approval = {
    requestId: "preview-approval",
    backendId,
    agentId: agents[1].id,
    sessionId: "other-preview",
    toolName: "documents.create_draft",
    serverId: "preview-docs",
    argumentsPreview: '{ "title": "聊天浮层走查记录" }',
    argumentDigest: "a".repeat(64),
    reason: "为设计走查创建一份示例草稿。",
    createdAt: now,
    expiresAt: null,
  };
  const realFetch = window.fetch.bind(window);
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });
  window.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.origin);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const params = url.searchParams;
    const body = () => JSON.parse(typeof init?.body === "string" ? init.body : "{}");
    const sessionParam = params.get("sessionKey") || sessionKey;
    const agent =
      agents.find((item) => url.pathname.startsWith(`/__api/agents/${item.id}`)) ?? agents[0];

    if (url.protocol === "blob:" || url.protocol === "data:") return realFetch(input, init);
    if (url.origin !== location.origin) return json({ error: "预览仅使用本地示例数据" }, 403);
    if (
      method === "GET" &&
      (url.pathname.startsWith("/avatar/") ||
        url.pathname === "/__immersive/bg-manifest" ||
        url.pathname === "/__api/inspirations/media")
    )
      return realFetch(input, init);
    if (method !== "GET" && method !== "HEAD") {
      if (url.pathname.startsWith("/avatar/")) return json({ ok: true });
      switch (url.pathname) {
        case "/__api/pages/render":
          return json({ ok: true, frameUrl: `/__api/pages/frame?ticket=${"a".repeat(32)}` });
        case "/__api/connectors/mcp/request-complete":
        case "/__api/connectors/mcp/approval-resolve":
          connectorResolved = true;
          return json({ ok: true, resolved: true, ...secretRequest, status: "completed" });
        case "/__api/group-chats/detail":
          if (method === "DELETE") return json({ groupId, status: "deleted" });
          Object.assign(group.group, body().patch);
          return json(group);
        case "/__api/group-chats/members":
          group.members = group.members.filter(
            (member) => !body().removeMemberIds?.includes(member.id),
          );
          return json(group);
        case "/__api/group-chats":
          return json(group);
        default:
          if (url.pathname.endsWith("/runtime-models")) {
            const pick = body();
            const row = sessionRows.find((row) => row.key === sessionParam);
            const candidate = models.find((entry) => entry.id === pick.model);
            if (row && candidate)
              Object.assign(row, {
                model: candidate.id,
                modelProvider: candidate.provider,
                runtime: candidate.runtime,
              });
            Object.assign(selection, { ...pick, revision: selection.revision + 1 });
            return json(selection);
          }
          return json({ error: "该操作只用于界面预览" }, 409);
      }
    }

    if (url.pathname.startsWith("/__api/agents/")) {
      if (url.pathname.endsWith("/runtime-models")) {
        return json({
          selection: { ...selection, sessionKey: sessionParam },
          models,
          runtimes,
          capabilities,
        });
      }
      if (url.pathname.endsWith("/models")) return json({ models, defaultModel: model });
      if (url.pathname.endsWith("/file")) return json({ file: { name: "SOUL.md", content: soul } });
      if (url.pathname.endsWith("/artifacts"))
        return json({ artifacts: { supported: true, total: artifacts.length, items: artifacts } });
      if (url.pathname.endsWith("/context"))
        return json({
          runId: params.get("runId"),
          snapshotId: "preview-snapshot",
          composition: {
            historyDelivered: true,
            toolExposure: "resident",
            rulesTokens: 1800,
            definitionTokens: 3200,
            toolTokens: 4100,
            memoryTokens: 2800,
            skillTokens: 1300,
            historyTokens: 57_000,
            messageTokens: 6600,
            toolCount: 12,
          },
        });
      return json({ agent: { ...agent, files: [{ name: "SOUL.md" }] } });
    }
    switch (url.pathname) {
      case "/__api/status":
        return json({ backends: statuses });
      case "/__api/backends":
        return json({
          backends: FALLBACK_BACKEND_DESCRIPTORS.filter((item) => item.id === scopeBackend),
        });
      case "/__api/agents":
        return json({ agents: mockAgents });
      case "/__api/models":
        return json({ models, catalogRevision: "a".repeat(64) });
      case "/__api/chat/capabilities":
        return json(capabilities);
      case "/__api/chat/cache-scope":
        return json({ backendId: scopeBackend, cacheScope: `overlay-${prefix}` });
      case "/__api/chat/slash":
        return scopeBackend === "openclaw"
          ? json({ supported: false, commands: [] })
          : json({
              supported: true,
              commands: SLASH_COMMANDS.filter((command) =>
                ["think", "model", "status", "help"].includes(command.name),
              ),
            });
      case "/__api/chat/search":
        return json({
          search: {
            query: params.get("q") || "",
            unsupportedAgents: 0,
            failedAgents: 0,
            truncated: false,
            hasMore: false,
            eligibleAgents: agents.length,
            scannedAgents: agents.length,
            nextOffset: null,
            results: [
              {
                backendId,
                agentId,
                key: sessionKey,
                agentName: agents[0].name,
                sessionTitle: "聊天体验走查",
                snippet: "已经把浮层的打开、搜索和退出列入走查清单。",
                ts: now - 120_000,
              },
              ...(params.get("includeGroups")
                ? [
                    {
                      kind: "group",
                      ownerScope: group.ownerScope,
                      groupName: group.group.name,
                      message: groupMessages[1],
                      snippet: groupMessages[1].body,
                      ts: groupMessages[1].createdAt,
                    },
                  ]
                : []),
            ],
          },
        });
      case "/__api/sessions/archive":
        return json({ archive: { supported: false, segments: [] } });
      case "/__api/sessions/describe":
        return json(advanced);
      case "/__api/session-board":
        return json({ supported: false, methods: {}, snapshot: null });
      case "/__api/plugins":
        return json({
          page: { supported: false, items: [], nextCursor: null, catalogRevision: "a".repeat(64) },
        });
      case "/__api/plugins/selection-readiness":
        return json({ version: 1, supported: false });
      case "/__api/background-tasks":
        return json({ supported: true, tasks: id === "background-task" ? [background.task] : [] });
      case "/__api/background-tasks/approvals":
        return json({ approvals: [] });
      case "/__api/background-tasks/detail":
        return json(background);
      case "/__api/group-chats":
        return json({ groups: [group], enabled: true, internalSessions: [] });
      case "/__api/group-chats/detail":
        return json(group);
      case "/__api/group-chats/hosts":
        return json({ members: [] });
      case "/__api/group-chats/members/role":
        return json({
          ok: true,
          ...role,
          exportDigest: role.digest,
          revisionId: "preview-role-v1",
          sourceType: "peer_role_document",
          disclosure: "verbatim",
          truncated: false,
          nextCursor: null,
        });
      case "/__api/group-chats/members/role-history":
        return json({ snapshots: [], hasMore: false, nextCursor: null });
      case "/__api/group-chats/messages":
        return json({
          messages: groupMessages.filter(
            (message) =>
              message.seq > Number(params.get("afterSeq")) &&
              (!params.has("beforeSeq") || message.seq < Number(params.get("beforeSeq"))),
          ),
          hasMore: false,
          revision: 1,
        });
      case "/__api/group-chats/messages/search":
        return json({
          groupId,
          query: params.get("query"),
          upperSeq: groupMessages.length,
          discussionId: params.get("discussionId"),
          authorKind: params.get("authorKind"),
          memberId: params.get("memberId"),
          hits: [
            {
              message: groupMessages[1],
              snippet: groupMessages[1].body,
              snippetOffset: 0,
              partial: false,
            },
          ],
          hasMore: false,
          partial: false,
          nextCursor: null,
        });
      case "/__api/group-chats/messages/read":
        return params.get("part") === "activity"
          ? json({ activity: groupActivity, startedAt: now - 25_000, finishedAt: now - 18_000 })
          : json({ page: result });
      case "/__api/connectors/mcp/requests":
        return json({
          items: id === "connector-secret" && !connectorResolved ? [secretRequest] : [],
        });
      case "/__api/connectors/mcp/approvals":
        return json({
          generation: 1,
          items: id === "connector-approval" && !connectorResolved ? [approval] : [],
        });
      case "/__api/connectors/mcp/list":
        return json({ revision: 1, servers: [] });
      case "/__api/connectors/mcp/watch-connect":
        return json({ items: [] });
      case "/__api/cron/jobs": {
        const job = cronJobs.find((item) => item.id === params.get("id"));
        if (params.get("action") === "detail") return json({ job });
        if (params.get("action") === "delivery")
          return json({
            fullText: "本周的聊天浮层已完成浅色主题走查。",
            status: "ok",
            startedAt: job?.lastRunAt,
            durationMs: 2000,
            source: "transcript",
            model,
          });
        return json({ jobs: cronJobs });
      }
      case "/__api/cron/runs":
        return json({ runs: [], nextOffset: null });
      case "/__api/inspirations":
        return json({ items: notes, total: notes.length, hasMore: false, nextCursor: null });
      case "/__api/inspirations/detail":
        return json({ idea: notes.find((note) => note.id === params.get("id")) });
      case "/__api/inspirations/agents":
        return json({ agents: inspirationAgents });
      case "/__api/inspirations/idle-agents":
        return json({ agents: inspirationAgents, busyAgents: [] });
      case "/__api/inspirations/models":
        return json(inspirationModels);
      case "/__api/inspirations/executions":
        return json({ executions: [], total: 0, hasMore: false, nextCursor: null });
      case "/__api/tasks/boards":
        return json({ boards: [] });
      case "/__api/tasks":
        return json({
          board: {
            columns: [
              {
                id: "doing",
                name: "进行中",
                tasks: [
                  {
                    id: "preview-board-task",
                    title: "走查聊天浮层",
                    agentId,
                    excerpt: "核对模型、权限与消息操作。",
                  },
                ],
              },
              {
                id: "done",
                name: "已完成",
                tasks: [{ id: "preview-board-done", title: "整理对话框文案", agentId }],
              },
            ],
          },
        });
      case "/__api/dashboard/activities":
        return json({
          items: [
            {
              id: "preview-kanban-activity",
              kind: "kanban",
              title: "走查聊天浮层",
              severity: "info",
              backendId,
              agentId,
              occurredAt: now - 12_000,
              kanban: { taskId: "preview-board-task", action: "started" },
            },
          ],
          hasMore: false,
          nextCursor: null,
        });
      default:
        return json({});
    }
  };
  return { group };
}
