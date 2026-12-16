"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { DEFAULT_AGENT_PROFILE_ID: profileId } = require("../../app/agent-service/product-store");
const { transcriptEventId } = require("../../app/agent-service/transcript-store");
const { COMPOSITION_VERSION } = require("../../app/agent-service/context-breakdown");
const { nativeResponseMetadata } = require("../../app/chat-response-metadata");

// Synthetic historical turns. The Service owns session binding, journals,
// snapshot hashes, run lookup and all aggregation.
const performanceTurns = [
  ["先记录工作台的冷启动速度。", "首屏可交互耗时 2.8 秒。", 12320, "read_file", "exec_command"],
  ["分解一下每个阶段。", "会话列表和历史记录读取合计 1.6 秒。", 19240, "read_file", "search_files"],
  [
    "定位历史记录的调用入口。",
    "首次挂载和切换助理会分别触发一次读取。",
    28400,
    "search_files",
    "read_file",
  ],
  ["对比空白会话和长对话。", "长对话额外花了 680 毫秒解析历史消息。", 36240, "exec_command"],
  ["展开主线程采样结果。", "发现三段超过 100 毫秒的连续布局。", 50120, "read_file", "exec_command"],
  ["先消除重复请求。", "同一会话正在进行的请求现在可以复用。", 57980, "apply_patch"],
  ["再看滚动性能。", "历史消息过多时，列表会一次挂载全部行。", 74800, "read_file", "search_files"],
  [
    "把首屏改成分批加载。",
    "首批只渲染最近 40 条，向上滚动时再补充。",
    86720,
    "read_file",
    "apply_patch",
  ],
  ["压缩记录后复测冷启动。", "首屏可交互降至 1.3 秒。", 26340, "exec_command"],
  [
    "检查切换会话时的并发请求。",
    "快速切换时，较早返回的历史可能覆盖新会话。",
    35820,
    "search_files",
    "read_file",
  ],
  ["给返回结果加会话校验。", "只接受当前会话的最新请求。", 46120, "apply_patch"],
  [
    "补充快速切换的回归测试。",
    "新增连续切换三个会话的用例，测试通过。",
    64800,
    "apply_patch",
    "exec_command",
  ],
  [
    "用更长的会话检查内存占用。",
    "千条消息场景的峰值内存降低了 24%。",
    72840,
    "exec_command",
    "read_file",
  ],
  [
    "整理优化前后的数据。",
    "首屏从 2.8 秒降至 1.3 秒，长会话峰值内存降低 24%。",
    80640,
    "read_file",
  ],
];
const releaseTurns = [
  ["检查发布清单。", "还需核对版本号和更新说明。", 11040, "read_file"],
  ["对照各端版本号。", "桌面端和管理端的版本号一致。", 15760, "search_files"],
  ["查看冒烟测试结果。", "启动、会话切换和退出检查均已通过。", 23470, "read_file", "exec_command"],
  ["整理需要人工确认的事项。", "发布前还要复核更新说明和签名结果。", 26880, "read_file"],
];

function assertIsolated({ root, paths, service }) {
  const stores = [
    service.productStore,
    service.chatSessionStore,
    service.transcriptStore,
    service.contextSnapshotStore,
  ];
  if (
    !/^shg-insp-[A-Za-z0-9]{6}$/.test(path.basename(root)) ||
    ![fs.realpathSync("/tmp"), fs.realpathSync(os.tmpdir())].includes(path.dirname(root)) ||
    fs.realpathSync(root) !== root ||
    paths.homeDir !== root ||
    paths.trustedRoot !== root ||
    paths.stateDir !== path.join(root, "state") ||
    paths.agentsDir !== path.join(root, "state", "agents") ||
    fs.realpathSync(paths.agentsDir) !== paths.agentsDir ||
    stores.some((store) => store.paths !== paths)
  ) {
    throw new Error("Context samples require startInspirationFixture({ isolatedHome: true })");
  }
}

function seedSession({ service, root }, title, turns, model, lastAt) {
  const {
    chatSessionStore: sessions,
    transcriptStore,
    productStore,
    contextSnapshotStore,
  } = service;
  const { sessionKey, id: sessionId } = sessions.createSession({
    profileId,
    workspace: root,
    operationId: randomUUID(),
    createdAt: Date.now(),
  });
  const binding = randomUUID(),
    runtimeSessionId = randomUUID(),
    rename = randomUUID();
  sessions.requestBinding(sessionKey, binding, Date.now());
  sessions.completeBinding(sessionKey, binding, runtimeSessionId);
  sessions.requestRename(sessionKey, title, rename, Date.now());
  sessions.completeRemoteOperation(rename);
  transcriptStore.ensureSession({ profileId, sessionId });
  let runId;
  turns.forEach(([prompt, answer, usedTokens, ...tools], i) => {
    runId = randomUUID();
    const finishedAt = lastAt - (turns.length - 1 - i) * 180_000;
    const startedAt = finishedAt - 24_000;
    const compacted = i > 0 && usedTokens < turns[i - 1][2];
    const outputTokens = 318 + tools.length * 223 + i * 17;
    const inputTokens = usedTokens - outputTokens;
    const cachedInputTokens = i && !compacted ? Math.floor(turns[i - 1][2] * 0.84) : 0;
    const responseMetadata = nativeResponseMetadata({
      records: [
        {
          model,
          inputTokens,
          outputTokens,
          cachedInputTokens,
          cacheWriteInputTokens: 0,
          totalTokens: inputTokens + outputTokens,
        },
      ],
      context: { usedTokens, contextWindow: 128000, quality: "exact" },
    });
    const composition = {
      version: COMPOSITION_VERSION,
      toolExposure: "resident",
      historyDelivered: i > 0,
      toolCount: 24,
      rulesTokens: 2110,
      definitionTokens: 1260,
      toolTokens: 3910,
      memoryTokens: 820,
      skillTokens: 1080,
      messageTokens: prompt.length,
      historyTokens: i ? Math.floor((inputTokens - 9800) * 0.74) : 0,
    };
    const snapshot = contextSnapshotStore.create({
      schemaVersion: 1,
      profileId,
      runId,
      createdAt: startedAt,
      revisions: { transcript: transcriptStore.getRevision(profileId, sessionId) },
      blocks: [],
      developerInstructions: "",
      dynamicContext: "",
      report: { composition },
    });
    productStore.putWorkRun({
      id: runId,
      source: "chat",
      sourceId: sessionKey,
      profileId,
      workspace: root,
      status: "completed",
      idempotencyKey: `context-sample:${runId}`,
      contextSnapshotId: snapshot.id,
      runtimeSessionRef: null,
      runtimeTurnRef: null,
      runtimeAttemptRef: null,
      eventSeq: 1,
      waitingRequestId: null,
      startedAt,
      finishedAt,
      resultSummary: answer,
      errorCode: null,
      retryOf: null,
    });
    const append = (kind, content, occurredAt, id = randomUUID(), contextExcluded = false) =>
      transcriptStore.appendEvent({
        profileId,
        sessionId,
        runId,
        kind,
        content,
        occurredAt,
        id,
        contextExcluded,
      });
    const operationId = randomUUID();
    append(
      "user",
      { text: prompt, operationId },
      startedAt,
      transcriptEventId("chat-user", operationId),
    );
    if (compacted)
      append(
        "status",
        { transcriptType: "context.native.compacted", runtimeSessionId },
        startedAt + 500,
        randomUUID(),
        true,
      );
    tools.forEach((name, j) => {
      const toolCallId = randomUUID(),
        at = startedAt + 1000 + j * 8000;
      append(
        "tool_call",
        { transcriptType: "tool.start", toolCallId, tool: { name, status: "running" } },
        at,
      );
      append(
        "tool_result",
        { transcriptType: "tool.result", toolCallId, tool: { name, status: "completed" } },
        at + 5000,
      );
    });
    append(
      "assistant",
      { transcriptType: "text", phase: "final_answer", text: answer },
      finishedAt - 100,
    );
    append(
      "status",
      { transcriptType: "terminal", status: "completed", responseMetadata },
      finishedAt,
      transcriptEventId("chat-terminal", runId, "completed"),
    );
  });
  return { sessionId, sessionKey, runId };
}

async function seedContextSample(fixture) {
  assertIsolated(fixture);
  const now = Date.now();
  const second = seedSession(
    fixture,
    "示例 · 发布检查",
    releaseTurns,
    "gpt-5.4-mini",
    now - 75 * 60_000,
  );
  const first = seedSession(
    fixture,
    "示例 · 工作台性能分析",
    performanceTurns,
    "gpt-5.4",
    now - 60_000,
  );
  return {
    profileId,
    ...first,
    secondSessionId: second.sessionId,
    secondSessionKey: second.sessionKey,
    secondRunId: second.runId,
  };
}

module.exports = { seedContextSample };
